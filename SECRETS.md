# Required GitHub Secrets

## For CI/CD
- `CODECOV_TOKEN` - Codecov coverage upload token (optional)
- `SNYK_TOKEN` - Snyk security scanning token (optional)

## For Error Monitoring (Production)
- `VITE_SENTRY_DSN` - Sentry DSN for frontend error monitoring
- `VITE_ANALYTICS_ENDPOINT` - Optional endpoint for Web Vitals reporting

## For Tauri Release
- `GITHUB_TOKEN` - Auto-provided by GitHub Actions
- `TAURI_PRIVATE_KEY` - Tauri updater private key (optional)
- `TAURI_KEY_PASSWORD` - Tauri key password (optional)

## For macOS Signing (optional)
- `APPLE_CERTIFICATE` - Base64 encoded `.p12` certificate
- `APPLE_CERTIFICATE_PASSWORD` - Certificate password
- `APPLE_ID` - Apple ID for notarization
- `APPLE_PASSWORD` - App-specific password
- `APPLE_TEAM_ID` - Apple Developer Team ID

## For Windows Signing (optional)
- `WINDOWS_CERTIFICATE` - Base64 encoded `.pfx` certificate
- `WINDOWS_CERTIFICATE_PASSWORD` - Certificate password
