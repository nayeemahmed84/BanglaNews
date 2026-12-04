use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use tracing::{error, info, warn};

const GITHUB_OWNER: &str = "nayeemahmed84";
const GITHUB_REPO: &str = "BanglaNews";
const APP_IDENTIFIER: &str = "com.banglanews.desktop";
const USER_AGENT: &str = "BanglaNews-AutoUpdater/1.0";
const CHECK_INTERVAL_SECS: u64 = 4 * 60 * 60; // 4 hours
const INITIAL_CHECK_DELAY_SECS: u64 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallKind {
    NsisInstaller,
    MsiInstaller,
    PortableExe,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallMode {
    Installed,
    Portable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingUpdate {
    pub version: String,
    pub tag_name: String,
    pub asset_id: u64,
    pub asset_name: String,
    pub asset_updated_at: String,
    pub file_path: String,
    pub sha256: String,
    pub install_kind: InstallKind,
    pub release_notes: Option<String>,
    pub downloaded_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdaterState {
    pub applied_version: Option<String>,
    pub applied_tag: Option<String>,
    pub applied_asset_id: Option<u64>,
    pub applied_asset_updated_at: Option<String>,
    pub applied_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub status: String, // "idle" | "checking" | "downloading" | "ready" | "up_to_date" | "error"
    pub current_version: String,
    pub available_version: Option<String>,
    pub tag_name: Option<String>,
    pub progress_percent: Option<u8>,
    pub release_notes: Option<String>,
    pub error: Option<String>,
}

impl Default for UpdateStatus {
    fn default() -> Self {
        Self {
            status: "idle".to_string(),
            current_version: effective_current_version_string(),
            available_version: None,
            tag_name: None,
            progress_percent: None,
            release_notes: None,
            error: None,
        }
    }
}

#[derive(Clone, Default)]
pub struct UpdaterManager {
    status: Arc<Mutex<UpdateStatus>>,
    check_lock: Arc<Mutex<()>>,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Clone, Deserialize)]
struct GitHubAsset {
    id: u64,
    name: String,
    size: u64,
    #[serde(default)]
    updated_at: String,
    browser_download_url: String,
}

/// Returns the directory where downloaded updates and updater state are stored.
/// Matches Tauri's app_local_data_dir on Windows (`%LOCALAPPDATA%\com.banglanews.desktop\updates`).
pub fn updates_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            return Some(
                PathBuf::from(local_app_data)
                    .join(APP_IDENTIFIER)
                    .join("updates"),
            );
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return Some(
                PathBuf::from(home)
                    .join("Library")
                    .join("Application Support")
                    .join(APP_IDENTIFIER)
                    .join("updates"),
            );
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            return Some(PathBuf::from(xdg).join(APP_IDENTIFIER).join("updates"));
        }
        if let Ok(home) = std::env::var("HOME") {
            return Some(
                PathBuf::from(home)
                    .join(".local")
                    .join("share")
                    .join(APP_IDENTIFIER)
                    .join("updates"),
            );
        }
    }
    None
}

fn pending_file_path(dir: &Path) -> PathBuf {
    dir.join("pending_update.json")
}

fn state_file_path(dir: &Path) -> PathBuf {
    dir.join("updater_state.json")
}

fn load_updater_state(dir: &Path) -> UpdaterState {
    let path = state_file_path(dir);
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_updater_state(dir: &Path, state: &UpdaterState) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create updates dir: {e}"))?;
    let path = state_file_path(dir);
    let tmp = dir.join("updater_state.json.tmp");
    let data = serde_json::to_string_pretty(state)
        .map_err(|e| format!("Failed to serialize updater state: {e}"))?;
    fs::write(&tmp, data).map_err(|e| format!("Failed to write updater state tmp: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit updater state: {e}"))?;
    Ok(())
}

fn load_pending_update(dir: &Path) -> Option<PendingUpdate> {
    let path = pending_file_path(dir);
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn save_pending_update(dir: &Path, pending: &PendingUpdate) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create updates dir: {e}"))?;
    let path = pending_file_path(dir);
    let tmp = dir.join("pending_update.json.tmp");
    let data = serde_json::to_string_pretty(pending)
        .map_err(|e| format!("Failed to serialize pending update: {e}"))?;
    fs::write(&tmp, data).map_err(|e| format!("Failed to write pending update tmp: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit pending update: {e}"))?;
    Ok(())
}

/// Extracts `(major, minor, patch)` from tag strings like:
/// `"Version_0.0.4"`, `"v1.2.3"`, `"1.2.3-beta.1"`, `"release-2.1"`.
pub fn parse_version(raw: &str) -> Option<(u64, u64, u64)> {
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            let mut parts: Vec<u64> = Vec::with_capacity(3);
            let mut cursor = start;
            while cursor < bytes.len() && parts.len() < 3 {
                let num_start = cursor;
                while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                    cursor += 1;
                }
                if cursor == num_start {
                    break;
                }
                let num: u64 = raw[num_start..cursor].parse().ok()?;
                parts.push(num);
                if cursor < bytes.len() && bytes[cursor] == b'.' {
                    cursor += 1;
                } else {
                    break;
                }
            }
            if parts.len() >= 2 {
                let major = parts[0];
                let minor = parts[1];
                let patch = parts.get(2).copied().unwrap_or(0);
                return Some((major, minor, patch));
            }
            i = cursor;
        } else {
            i += 1;
        }
    }
    None
}

fn format_version(v: (u64, u64, u64)) -> String {
    format!("{}.{}.{}", v.0, v.1, v.2)
}

fn effective_current_version(state: &UpdaterState) -> (u64, u64, u64) {
    let pkg_ver = parse_version(env!("CARGO_PKG_VERSION")).unwrap_or((0, 0, 0));
    let applied_ver = state
        .applied_version
        .as_deref()
        .and_then(parse_version)
        .unwrap_or((0, 0, 0));
    pkg_ver.max(applied_ver)
}

pub fn effective_current_version_string() -> String {
    let state = updates_dir()
        .map(|d| load_updater_state(&d))
        .unwrap_or_default();
    format_version(effective_current_version(&state))
}

fn is_dev_updater_disabled() -> bool {
    cfg!(debug_assertions)
        && std::env::var("BANGLANEWS_ENABLE_DEV_UPDATER")
            .ok()
            .as_deref()
            != Some("1")
}

/// Detects whether the current executable is an installed copy or a portable standalone `.exe`.
pub fn detect_install_mode(current_exe: &Path) -> InstallMode {
    if let Some(parent) = current_exe.parent() {
        if let Ok(entries) = fs::read_dir(parent) {
            for entry in entries.flatten() {
                if let Some(name) = entry.file_name().to_str() {
                    if name.eq_ignore_ascii_case("uninstall.exe") {
                        return InstallMode::Installed;
                    }
                }
            }
        }
    }

    let lower = current_exe.to_string_lossy().to_ascii_lowercase();
    if lower.contains("\\program files\\")
        || lower.contains("\\program files (x86)\\")
        || lower.contains("\\appdata\\local\\programs\\")
        || lower.contains("\\appdata\\local\\banglanews\\")
    {
        return InstallMode::Installed;
    }

    InstallMode::Portable
}

/// Picks the best Windows asset from a GitHub Release based on whether the user
/// is running an installed version or a portable `.exe`, and the CPU architecture.
fn select_windows_asset<'a>(
    assets: &'a [GitHubAsset],
    mode: InstallMode,
    arch: &str,
) -> Option<(&'a GitHubAsset, InstallKind)> {
    let mut best: Option<(i32, &'a GitHubAsset, InstallKind)> = None;

    for asset in assets {
        let lower = asset.name.to_ascii_lowercase();

        // Only consider Windows executable or MSI installers
        let kind = if lower.ends_with(".msi") {
            InstallKind::MsiInstaller
        } else if lower.ends_with(".exe") {
            if lower.contains("setup") || lower.contains("installer") {
                InstallKind::NsisInstaller
            } else {
                InstallKind::PortableExe
            }
        } else {
            continue;
        };

        let mut score: i32 = match (mode, kind) {
            (InstallMode::Installed, InstallKind::NsisInstaller) => 100,
            (InstallMode::Installed, InstallKind::MsiInstaller) => 90,
            (InstallMode::Installed, InstallKind::PortableExe) => 10,
            (InstallMode::Portable, InstallKind::PortableExe) => {
                if lower.contains("portable") {
                    100
                } else {
                    90
                }
            }
            (InstallMode::Portable, InstallKind::NsisInstaller) => 20,
            (InstallMode::Portable, InstallKind::MsiInstaller) => 10,
        };

        let is_arm_asset = lower.contains("arm64") || lower.contains("aarch64");
        let is_x64_asset =
            lower.contains("x64") || lower.contains("x86_64") || lower.contains("amd64");

        if arch == "aarch64" {
            if is_arm_asset {
                score += 25;
            } else if is_x64_asset {
                score -= 15;
            }
        } else {
            // Default x86_64
            if is_x64_asset {
                score += 25;
            } else if is_arm_asset {
                score -= 40;
            }
        }

        if best.as_ref().map(|(s, _, _)| score > *s).unwrap_or(true) {
            best = Some((score, asset, kind));
        }
    }

    best.map(|(_, asset, kind)| (asset, kind))
}

fn is_allowed_download_url(url: &str) -> bool {
    url.starts_with("https://github.com/")
        || url.starts_with("https://objects.githubusercontent.com/")
        || url.starts_with("https://release-assets.githubusercontent.com/")
        || url.starts_with("https://api.github.com/")
}

fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("Failed to read file for SHA-256: {e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

fn is_release_newer(
    release_ver: (u64, u64, u64),
    release_tag: &str,
    asset: &GitHubAsset,
    state: &UpdaterState,
) -> bool {
    if state.applied_tag.as_deref() == Some(release_tag)
        && state.applied_asset_id == Some(asset.id)
        && state.applied_asset_updated_at.as_deref() == Some(asset.updated_at.as_str())
    {
        return false;
    }

    let current_ver = effective_current_version(state);
    release_ver > current_ver
}

/// Called at the very start of `run()` before any windows or database handles are opened.
/// Returns `true` if an update handoff was launched and the current process should exit immediately.
pub fn apply_pending_update_if_ready() -> bool {
    if is_dev_updater_disabled() {
        return false;
    }

    #[cfg(not(target_os = "windows"))]
    {
        false
    }

    #[cfg(target_os = "windows")]
    {
        apply_pending_update_windows()
    }
}

#[cfg(target_os = "windows")]
fn escape_ps_single_quoted(s: &str) -> String {
    s.replace('\'', "''")
}

#[cfg(target_os = "windows")]
fn apply_pending_update_windows() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let Some(dir) = updates_dir() else {
        return false;
    };
    let Some(pending) = load_pending_update(&dir) else {
        return false;
    };

    let state = load_updater_state(&dir);
    let pending_path = PathBuf::from(&pending.file_path);

    // If the downloaded binary is missing, clean up stale metadata and boot normally.
    if !pending_path.exists() {
        warn!(
            "Pending update file missing at {:?}; clearing metadata",
            pending_path
        );
        let _ = fs::remove_file(pending_file_path(&dir));
        return false;
    }

    // Verify integrity before executing.
    match compute_file_sha256(&pending_path) {
        Ok(actual) if actual.eq_ignore_ascii_case(&pending.sha256) => {}
        Ok(_) => {
            warn!("Pending update SHA-256 mismatch; discarding corrupted file");
            let _ = fs::remove_file(&pending_path);
            let _ = fs::remove_file(pending_file_path(&dir));
            return false;
        }
        Err(e) => {
            warn!("Failed to verify pending update checksum: {e}");
            return false;
        }
    }

    // Check whether we're already running this version or newer.
    if let Some(pending_ver) = parse_version(&pending.version) {
        let pkg_ver = parse_version(env!("CARGO_PKG_VERSION")).unwrap_or((0, 0, 0));
        if pkg_ver >= pending_ver && pkg_ver > (0, 0, 0) {
            info!(
                "Already running version {} (>= pending {}); cleaning up",
                format_version(pkg_ver),
                pending.version
            );
            let _ = fs::remove_file(&pending_path);
            let _ = fs::remove_file(pending_file_path(&dir));
            return false;
        }
        if state.applied_tag.as_deref() == Some(pending.tag_name.as_str())
            && state.applied_asset_id == Some(pending.asset_id)
        {
            info!(
                "Pending update {} was already applied; cleaning up",
                pending.tag_name
            );
            let _ = fs::remove_file(&pending_path);
            let _ = fs::remove_file(pending_file_path(&dir));
            return false;
        }
    }

    let Ok(current_exe) = std::env::current_exe() else {
        error!("Could not determine current executable path for update handoff");
        return false;
    };

    let pid = std::process::id();
    let installer_str = escape_ps_single_quoted(&pending_path.to_string_lossy());
    let current_exe_str = escape_ps_single_quoted(&current_exe.to_string_lossy());

    let apply_body = match pending.install_kind {
        InstallKind::NsisInstaller => format!(
            r#"
$installer = '{installer_str}'
$currentExe = '{current_exe_str}'
Start-Process -FilePath $installer -ArgumentList '/S' -Wait
Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
$relaunch = $currentExe
if (-not (Test-Path -LiteralPath $relaunch)) {{
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'banglanews\banglanews.exe'),
        'C:\Program Files\banglanews\banglanews.exe'
    )
    foreach ($c in $candidates) {{
        if (Test-Path -LiteralPath $c) {{ $relaunch = $c; break }}
    }}
}}
if (Test-Path -LiteralPath $relaunch) {{
    Start-Process -FilePath $relaunch
}}
"#
        ),
        InstallKind::MsiInstaller => format!(
            r#"
$installer = '{installer_str}'
$currentExe = '{current_exe_str}'
Start-Process -FilePath 'msiexec.exe' -ArgumentList '/i', "`"$installer`"", '/passive', '/norestart' -Wait
Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
$relaunch = $currentExe
if (-not (Test-Path -LiteralPath $relaunch)) {{
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'banglanews\banglanews.exe'),
        'C:\Program Files\banglanews\banglanews.exe'
    )
    foreach ($c in $candidates) {{
        if (Test-Path -LiteralPath $c) {{ $relaunch = $c; break }}
    }}
}}
if (Test-Path -LiteralPath $relaunch) {{
    Start-Process -FilePath $relaunch
}}
"#
        ),
        InstallKind::PortableExe => format!(
            r#"
$downloaded = '{installer_str}'
$currentExe = '{current_exe_str}'
$backup = "$currentExe.bak"
$replaced = $false
for ($i = 0; $i -lt 15; $i++) {{
    try {{
        if (Test-Path -LiteralPath $currentExe) {{
            Copy-Item -LiteralPath $currentExe -Destination $backup -Force -ErrorAction Stop
        }}
        Copy-Item -LiteralPath $downloaded -Destination $currentExe -Force -ErrorAction Stop
        $replaced = $true
        break
    }} catch {{
        Start-Sleep -Milliseconds 400
    }}
}}
if ($replaced) {{
    Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $downloaded -Force -ErrorAction SilentlyContinue
}} elseif (Test-Path -LiteralPath $backup) {{
    Copy-Item -LiteralPath $backup -Destination $currentExe -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
}}
if (Test-Path -LiteralPath $currentExe) {{
    Start-Process -FilePath $currentExe
}}
"#
        ),
    };

    let script = format!(
        r#"$ErrorActionPreference = 'SilentlyContinue'
$parentPid = {pid}
for ($w = 0; $w -lt 50; $w++) {{
    if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) {{ break }}
    Start-Sleep -Milliseconds 300
}}
{apply_body}
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
"#
    );

    let script_path = dir.join("apply_update.ps1");
    if let Err(e) = fs::write(&script_path, script) {
        error!("Failed to write update helper script: {e}");
        return false;
    }

    // Record applied state and remove pending_update.json BEFORE launching helper
    // so we never enter a boot loop even if the version in tauri.conf.json wasn't bumped.
    let new_state = UpdaterState {
        applied_version: Some(pending.version.clone()),
        applied_tag: Some(pending.tag_name.clone()),
        applied_asset_id: Some(pending.asset_id),
        applied_asset_updated_at: Some(pending.asset_updated_at.clone()),
        applied_at: Some(Utc::now().to_rfc3339()),
    };
    if let Err(e) = save_updater_state(&dir, &new_state) {
        error!("Failed to save updater state: {e}");
        return false;
    }
    let _ = fs::remove_file(pending_file_path(&dir));

    info!(
        "Launching update helper for {} ({:?})",
        pending.tag_name, pending.install_kind
    );

    let spawn_result = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
            &script_path.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();

    match spawn_result {
        Ok(_) => true,
        Err(e) => {
            error!("Failed to spawn PowerShell updater helper: {e}");
            false
        }
    }
}

async fn emit_status(app: &AppHandle, manager: &UpdaterManager, next: UpdateStatus) {
    {
        let mut guard = manager.status.lock().await;
        *guard = next.clone();
    }
    let _ = app.emit("updater-status", next);
}

/// Checks GitHub Releases for a newer version and automatically downloads it in the background
/// so it is ready to install on the next app launch.
pub async fn check_and_download_update(app: AppHandle, manager: UpdaterManager) -> UpdateStatus {
    let _guard = manager.check_lock.lock().await;

    let Some(dir) = updates_dir() else {
        let st = UpdateStatus {
            status: "error".to_string(),
            error: Some("Could not determine local updates directory".to_string()),
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    };

    let state = load_updater_state(&dir);
    let current_version = format_version(effective_current_version(&state));

    emit_status(
        &app,
        &manager,
        UpdateStatus {
            status: "checking".to_string(),
            current_version: current_version.clone(),
            ..Default::default()
        },
    )
    .await;

    let client = match tauri_plugin_http::reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(std::time::Duration::from_secs(30))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            let st = UpdateStatus {
                status: "error".to_string(),
                current_version,
                error: Some(format!("HTTP client error: {e}")),
                ..Default::default()
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
    };

    let url = format!(
        "https://api.github.com/repos/{}/{}/releases/latest",
        GITHUB_OWNER, GITHUB_REPO
    );

    let response = match client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            warn!("GitHub release check failed (offline or network error): {e}");
            let st = UpdateStatus {
                status: "idle".to_string(),
                current_version,
                ..Default::default()
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
    };

    if !response.status().is_success() {
        warn!("GitHub release check returned HTTP {}", response.status());
        let st = UpdateStatus {
            status: "idle".to_string(),
            current_version,
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    }

    let body_text = match response.text().await {
        Ok(t) => t,
        Err(e) => {
            warn!("Failed to read GitHub release response body: {e}");
            let st = UpdateStatus {
                status: "error".to_string(),
                current_version,
                error: Some(format!("Failed to read release metadata: {e}")),
                ..Default::default()
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
    };

    let release: GitHubRelease = match serde_json::from_str(&body_text) {
        Ok(r) => r,
        Err(e) => {
            warn!("Failed to parse GitHub release JSON: {e}");
            let st = UpdateStatus {
                status: "error".to_string(),
                current_version,
                error: Some(format!("Invalid release metadata: {e}")),
                ..Default::default()
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
    };

    if release.draft || release.prerelease {
        let st = UpdateStatus {
            status: "up_to_date".to_string(),
            current_version,
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    }

    let Some(release_ver) = parse_version(&release.tag_name) else {
        warn!("Could not parse version from tag '{}'", release.tag_name);
        let st = UpdateStatus {
            status: "up_to_date".to_string(),
            current_version,
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    };

    let mode = std::env::current_exe()
        .map(|p| detect_install_mode(&p))
        .unwrap_or(InstallMode::Portable);

    let Some((asset, install_kind)) =
        select_windows_asset(&release.assets, mode, std::env::consts::ARCH)
    else {
        info!(
            "Release {} has no matching Windows .exe/.msi asset",
            release.tag_name
        );
        let st = UpdateStatus {
            status: "up_to_date".to_string(),
            current_version,
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    };

    if !is_release_newer(release_ver, &release.tag_name, asset, &state) {
        let st = UpdateStatus {
            status: "up_to_date".to_string(),
            current_version,
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    }

    let version_str = format_version(release_ver);

    // Check if this exact update is already downloaded and verified on disk.
    if let Some(existing) = load_pending_update(&dir) {
        let existing_path = PathBuf::from(&existing.file_path);
        if existing.tag_name == release.tag_name
            && existing.asset_id == asset.id
            && existing.asset_updated_at == asset.updated_at
            && existing_path.exists()
            && compute_file_sha256(&existing_path)
                .map(|h| h.eq_ignore_ascii_case(&existing.sha256))
                .unwrap_or(false)
        {
            info!(
                "Update {} already downloaded and ready for next launch",
                release.tag_name
            );
            let st = UpdateStatus {
                status: "ready".to_string(),
                current_version,
                available_version: Some(version_str),
                tag_name: Some(release.tag_name),
                progress_percent: Some(100),
                release_notes: existing.release_notes,
                error: None,
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
    }

    if !is_allowed_download_url(&asset.browser_download_url) {
        let st = UpdateStatus {
            status: "error".to_string(),
            current_version,
            error: Some("Refused download from untrusted host".to_string()),
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    }

    info!(
        "Downloading update {} ({}, {} bytes) in background...",
        release.tag_name, asset.name, asset.size
    );

    if let Err(e) = fs::create_dir_all(&dir) {
        let st = UpdateStatus {
            status: "error".to_string(),
            current_version,
            error: Some(format!("Failed to prepare updates folder: {e}")),
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    }

    emit_status(
        &app,
        &manager,
        UpdateStatus {
            status: "downloading".to_string(),
            current_version: current_version.clone(),
            available_version: Some(version_str.clone()),
            tag_name: Some(release.tag_name.clone()),
            progress_percent: Some(0),
            release_notes: release.body.clone(),
            error: None,
        },
    )
    .await;

    let download_client = match tauri_plugin_http::reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(std::time::Duration::from_secs(600))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            let st = UpdateStatus {
                status: "error".to_string(),
                current_version,
                error: Some(format!("Download client error: {e}")),
                ..Default::default()
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
    };

    let mut download_resp = match download_client
        .get(&asset.browser_download_url)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let st = UpdateStatus {
                status: "error".to_string(),
                current_version,
                error: Some(format!("Download failed with HTTP {}", r.status())),
                ..Default::default()
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
        Err(e) => {
            let st = UpdateStatus {
                status: "error".to_string(),
                current_version,
                error: Some(format!("Download failed: {e}")),
                ..Default::default()
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
    };

    // Sanitize asset filename to a single path component.
    let safe_name = Path::new(&asset.name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("banglanews-update.exe");
    let final_path = dir.join(format!("{}_{}", asset.id, safe_name));
    let part_path = dir.join(format!("{}_{}.part", asset.id, safe_name));

    let mut file = match fs::File::create(&part_path) {
        Ok(f) => f,
        Err(e) => {
            let st = UpdateStatus {
                status: "error".to_string(),
                current_version,
                error: Some(format!("Failed to create download file: {e}")),
                ..Default::default()
            };
            emit_status(&app, &manager, st.clone()).await;
            return st;
        }
    };

    let total_bytes = download_resp.content_length().unwrap_or(asset.size);
    let mut downloaded_bytes: u64 = 0;
    let mut last_reported_pct: u8 = 0;
    let mut hasher = Sha256::new();

    loop {
        match download_resp.chunk().await {
            Ok(Some(chunk)) => {
                if let Err(e) = file.write_all(&chunk) {
                    let _ = fs::remove_file(&part_path);
                    let st = UpdateStatus {
                        status: "error".to_string(),
                        current_version,
                        error: Some(format!("Disk write error: {e}")),
                        ..Default::default()
                    };
                    emit_status(&app, &manager, st.clone()).await;
                    return st;
                }
                hasher.update(&chunk);
                downloaded_bytes += chunk.len() as u64;

                if total_bytes > 0 {
                    let pct = ((downloaded_bytes.saturating_mul(100)) / total_bytes).min(99) as u8;
                    if pct >= last_reported_pct.saturating_add(5) {
                        last_reported_pct = pct;
                        emit_status(
                            &app,
                            &manager,
                            UpdateStatus {
                                status: "downloading".to_string(),
                                current_version: current_version.clone(),
                                available_version: Some(version_str.clone()),
                                tag_name: Some(release.tag_name.clone()),
                                progress_percent: Some(pct),
                                release_notes: release.body.clone(),
                                error: None,
                            },
                        )
                        .await;
                    }
                }
            }
            Ok(None) => break,
            Err(e) => {
                let _ = fs::remove_file(&part_path);
                let st = UpdateStatus {
                    status: "error".to_string(),
                    current_version,
                    error: Some(format!("Download interrupted: {e}")),
                    ..Default::default()
                };
                emit_status(&app, &manager, st.clone()).await;
                return st;
            }
        }
    }

    drop(file);

    if downloaded_bytes == 0 || (asset.size > 0 && downloaded_bytes != asset.size) {
        let _ = fs::remove_file(&part_path);
        let st = UpdateStatus {
            status: "error".to_string(),
            current_version,
            error: Some("Downloaded file size mismatch".to_string()),
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    }

    let sha256_hex: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    // Remove any previously downloaded update binary before finalizing the new one.
    if let Some(old) = load_pending_update(&dir) {
        let old_path = PathBuf::from(&old.file_path);
        if old_path != final_path {
            let _ = fs::remove_file(&old_path);
        }
    }

    if let Err(e) = fs::rename(&part_path, &final_path) {
        let _ = fs::remove_file(&part_path);
        let st = UpdateStatus {
            status: "error".to_string(),
            current_version,
            error: Some(format!("Failed to finalize update file: {e}")),
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    }

    let pending = PendingUpdate {
        version: version_str.clone(),
        tag_name: release.tag_name.clone(),
        asset_id: asset.id,
        asset_name: asset.name.clone(),
        asset_updated_at: asset.updated_at.clone(),
        file_path: final_path.to_string_lossy().to_string(),
        sha256: sha256_hex,
        install_kind,
        release_notes: release.body.clone(),
        downloaded_at: Utc::now().to_rfc3339(),
    };

    if let Err(e) = save_pending_update(&dir, &pending) {
        let st = UpdateStatus {
            status: "error".to_string(),
            current_version,
            error: Some(e),
            ..Default::default()
        };
        emit_status(&app, &manager, st.clone()).await;
        return st;
    }

    info!(
        "Update {} downloaded and staged at {:?} — will apply on next launch",
        release.tag_name, final_path
    );

    let ready = UpdateStatus {
        status: "ready".to_string(),
        current_version,
        available_version: Some(version_str),
        tag_name: Some(release.tag_name),
        progress_percent: Some(100),
        release_notes: release.body,
        error: None,
    };
    emit_status(&app, &manager, ready.clone()).await;
    ready
}

/// Starts the background update checker loop (runs shortly after launch, then every 4 hours).
pub fn spawn_background_updater(app: AppHandle, manager: UpdaterManager) {
    if is_dev_updater_disabled() {
        info!("Auto-updater background task skipped in debug build (set BANGLANEWS_ENABLE_DEV_UPDATER=1 to test)");
        return;
    }

    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(INITIAL_CHECK_DELAY_SECS)).await;
        loop {
            let _ = check_and_download_update(app.clone(), manager.clone()).await;
            tokio::time::sleep(std::time::Duration::from_secs(CHECK_INTERVAL_SECS)).await;
        }
    });
}

#[tauri::command]
pub async fn get_update_status(manager: State<'_, UpdaterManager>) -> Result<UpdateStatus, String> {
    let guard = manager.status.lock().await;
    Ok(guard.clone())
}

#[tauri::command]
pub async fn check_for_updates(
    app: AppHandle,
    manager: State<'_, UpdaterManager>,
) -> Result<UpdateStatus, String> {
    Ok(check_and_download_update(app, manager.inner().clone()).await)
}

#[tauri::command]
pub async fn apply_update_now(app: AppHandle) -> Result<bool, String> {
    if apply_pending_update_if_ready() {
        app.exit(0);
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_various_release_tags() {
        assert_eq!(parse_version("Version_0.0.4"), Some((0, 0, 4)));
        assert_eq!(parse_version("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_version("0.1.0-beta.2"), Some((0, 1, 0)));
        assert_eq!(parse_version("release-2.5"), Some((2, 5, 0)));
        assert_eq!(parse_version("no-version-here"), None);
    }

    #[test]
    fn selects_nsis_installer_for_installed_mode() {
        let assets = vec![
            GitHubAsset {
                id: 1,
                name: "BanglaNews-x64-portable.exe".into(),
                size: 100,
                updated_at: "2026-01-01T00:00:00Z".into(),
                browser_download_url: "https://github.com/a/b/releases/download/v1/p.exe".into(),
            },
            GitHubAsset {
                id: 2,
                name: "banglanews_0.0.4_x64-setup.exe".into(),
                size: 200,
                updated_at: "2026-01-01T00:00:00Z".into(),
                browser_download_url: "https://github.com/a/b/releases/download/v1/s.exe".into(),
            },
            GitHubAsset {
                id: 3,
                name: "banglanews_0.0.4_x64_en-US.msi".into(),
                size: 300,
                updated_at: "2026-01-01T00:00:00Z".into(),
                browser_download_url: "https://github.com/a/b/releases/download/v1/s.msi".into(),
            },
        ];

        let (selected, kind) =
            select_windows_asset(&assets, InstallMode::Installed, "x86_64").unwrap();
        assert_eq!(selected.id, 2);
        assert_eq!(kind, InstallKind::NsisInstaller);
    }

    #[test]
    fn selects_portable_exe_for_portable_mode() {
        let assets = vec![
            GitHubAsset {
                id: 1,
                name: "BanglaNews-x64-portable.exe".into(),
                size: 100,
                updated_at: "2026-01-01T00:00:00Z".into(),
                browser_download_url: "https://github.com/a/b/releases/download/v1/p.exe".into(),
            },
            GitHubAsset {
                id: 2,
                name: "banglanews_0.0.4_x64-setup.exe".into(),
                size: 200,
                updated_at: "2026-01-01T00:00:00Z".into(),
                browser_download_url: "https://github.com/a/b/releases/download/v1/s.exe".into(),
            },
        ];

        let (selected, kind) =
            select_windows_asset(&assets, InstallMode::Portable, "x86_64").unwrap();
        assert_eq!(selected.id, 1);
        assert_eq!(kind, InstallKind::PortableExe);
    }

    #[test]
    fn prevents_reapplying_same_tag_and_asset() {
        let asset = GitHubAsset {
            id: 42,
            name: "BanglaNews-x64-portable.exe".into(),
            size: 100,
            updated_at: "2026-01-01T00:00:00Z".into(),
            browser_download_url: "https://github.com/a/b/releases/download/v1/p.exe".into(),
        };
        let state = UpdaterState {
            applied_version: Some("0.0.4".into()),
            applied_tag: Some("Version_0.0.4".into()),
            applied_asset_id: Some(42),
            applied_asset_updated_at: Some("2026-01-01T00:00:00Z".into()),
            applied_at: Some("2026-01-01T00:00:00Z".into()),
        };

        assert!(!is_release_newer(
            (0, 0, 4),
            "Version_0.0.4",
            &asset,
            &state
        ));
        assert!(is_release_newer((0, 0, 5), "Version_0.0.5", &asset, &state));
    }

    #[test]
    fn detects_install_mode_from_path() {
        assert_eq!(
            detect_install_mode(Path::new(r"C:\Program Files\banglanews\banglanews.exe")),
            InstallMode::Installed
        );
        assert_eq!(
            detect_install_mode(Path::new(
                r"C:\Users\alice\Downloads\BanglaNews-x64-portable.exe"
            )),
            InstallMode::Portable
        );
    }
}
