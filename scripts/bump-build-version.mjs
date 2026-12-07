#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const statePath = path.join(rootDir, '.build-version.json');
const pkgPath = path.join(rootDir, 'package.json');
const tauriPath = path.join(rootDir, 'src-tauri', 'tauri.conf.json');
const cargoPath = path.join(rootDir, 'src-tauri', 'Cargo.toml');

const VALID_TARGETS = new Set(['arm64', 'x64']);

function parseSemver(version) {
  const match = String(version || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function bumpPatch(version) {
  let [major, minor, patch] = parseSemver(version);
  patch += 1;
  if (patch >= 100) {
    patch = 0;
    minor += 1;
  }
  if (minor >= 100) {
    minor = 0;
    major += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function formatTag(version) {
  return `Version_${version}`;
}

function readState() {
  if (fs.existsSync(statePath)) {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const version = raw.version || '0.0.4';
    const builtTargets = Array.isArray(raw.builtTargets) ? raw.builtTargets : [];
    return {
      version,
      tag: formatTag(version),
      builtTargets,
    };
  }

  let version = '0.0.4';
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (pkg.version && pkg.version !== '0.0.0') {
      version = pkg.version;
    }
  }
  return {
    version,
    tag: formatTag(version),
    builtTargets: ['arm64', 'x64'],
  };
}

function writeState(state) {
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function syncProjectVersion(version) {
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (pkg.version !== version) {
      pkg.version = version;
      fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    }
  }

  if (fs.existsSync(tauriPath)) {
    const tauri = JSON.parse(fs.readFileSync(tauriPath, 'utf8'));
    if (tauri.version !== version) {
      tauri.version = version;
      fs.writeFileSync(tauriPath, `${JSON.stringify(tauri, null, 2)}\n`, 'utf8');
    }
  }

  if (fs.existsSync(cargoPath)) {
    const cargo = fs.readFileSync(cargoPath, 'utf8');
    const updated = cargo.replace(/^version = ".*"/m, `version = "${version}"`);
    if (updated !== cargo) {
      fs.writeFileSync(cargoPath, updated, 'utf8');
    }
  }
}

function cleanupOldBuilds(target, currentVersion) {
  const removed = [];

  if (target === 'x64') {
    const keepName = `banglanews_${currentVersion}_x64-portable.exe`.toLowerCase();
    for (const entry of fs.readdirSync(rootDir)) {
      const lower = entry.toLowerCase();
      const isOldPortable =
        lower === 'banglanews-x64-portable.exe' ||
        (lower.startsWith('banglanews_') && lower.endsWith('_x64-portable.exe'));
      if (isOldPortable && lower !== keepName) {
        const fullPath = path.join(rootDir, entry);
        try {
          fs.rmSync(fullPath, { force: true });
          removed.push(entry);
        } catch {
          // Ignore locked files
        }
      }
    }
  } else if (target === 'arm64') {
    const targetRoots = [
      path.join(rootDir, 'src-tauri', 'target'),
      process.env.CARGO_TARGET_DIR || '',
      'C:\\Users\\naiem\\AppData\\Local\\Temp\\cargo-installERV6k6',
    ].filter(Boolean);

    const bundleSubdirs = [
      path.join('release', 'bundle', 'nsis'),
      path.join('release', 'bundle', 'msi'),
      path.join('aarch64-pc-windows-msvc', 'release', 'bundle', 'nsis'),
      path.join('aarch64-pc-windows-msvc', 'release', 'bundle', 'msi'),
    ];

    const versionToken = `_${currentVersion}_`.toLowerCase();
    const visitedDirs = new Set();

    for (const targetRoot of targetRoots) {
      for (const sub of bundleSubdirs) {
        const dir = path.join(targetRoot, sub);
        const normDir = path.resolve(dir).toLowerCase();
        if (visitedDirs.has(normDir) || !fs.existsSync(dir)) continue;
        visitedDirs.add(normDir);

        for (const entry of fs.readdirSync(dir)) {
          const lower = entry.toLowerCase();
          if ((lower.endsWith('.exe') || lower.endsWith('.msi')) && !lower.includes(versionToken)) {
            const fullPath = path.join(dir, entry);
            try {
              fs.rmSync(fullPath, { force: true });
              removed.push(fullPath);
            } catch {
              // Ignore locked files
            }
          }
        }
      }
    }
  }

  if (removed.length > 0) {
    console.log(`[cleanup] Removed ${removed.length} old ${target} build file(s):`);
    for (const file of removed) {
      console.log(`  - ${file}`);
    }
  }
}

const [, , command, target] = process.argv;

if (command === 'version') {
  const state = readState();
  console.log(state.version);
  process.exit(0);
}

if (command === 'status') {
  const state = readState();
  console.log(`${state.tag} (${state.version}) | built: ${state.builtTargets.join(', ') || 'none'}`);
  process.exit(0);
}

if ((command !== 'prepare' && command !== 'complete') || !VALID_TARGETS.has(target)) {
  console.error('Usage: node scripts/bump-build-version.mjs <prepare|complete|status|version> [arm64|x64]');
  process.exit(1);
}

const state = readState();

if (command === 'prepare') {
  if (state.builtTargets.includes(target)) {
    const nextVersion = bumpPatch(state.version);
    const nextState = {
      version: nextVersion,
      tag: formatTag(nextVersion),
      builtTargets: [],
    };
    syncProjectVersion(nextVersion);
    writeState(nextState);
    console.log(`[version] Bumped ${state.tag} -> ${nextState.tag} for ${target} build`);
  } else {
    syncProjectVersion(state.version);
    writeState(state);
    console.log(`[version] Matching latest ${state.tag} for ${target} build`);
  }
} else if (command === 'complete') {
  if (!state.builtTargets.includes(target)) {
    state.builtTargets.push(target);
  }
  writeState(state);
  cleanupOldBuilds(target, state.version);
  console.log(`[version] Recorded ${target} build complete for ${state.tag}`);
}
