@echo off
cd /d "%~dp0"
set "PATH=C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\ARM64\bin;%PATH%"
set "CARGO_TARGET_DIR=%~dp0src-tauri\target"

node scripts\bump-build-version.mjs prepare arm64
if errorlevel 1 (
    echo.
    echo Failed to update version number!
    pause
    exit /b 1
)

for /f "delims=" %%V in ('node scripts\bump-build-version.mjs version') do set "APP_VERSION=%%V"

echo Building Tauri Windows ARM64 app (v%APP_VERSION%)...
call npm run tauri build
if errorlevel 1 (
    echo.
    echo Build failed!
    pause
    exit /b 1
)

node scripts\bump-build-version.mjs complete arm64
echo.
echo Build completed successfully!
node scripts\bump-build-version.mjs status
pause
