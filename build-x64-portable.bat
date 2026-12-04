@echo off
cd /d "%~dp0"
set "PATH=C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\x64\bin;C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\ARM64\bin;%PATH%"
set "CARGO_TARGET_DIR=%~dp0src-tauri\target"

node scripts\bump-build-version.mjs prepare x64
if errorlevel 1 (
    echo.
    echo Failed to update version number!
    pause
    exit /b 1
)

for /f "delims=" %%V in ('node scripts\bump-build-version.mjs version') do set "APP_VERSION=%%V"

echo Building x64 portable Windows executable (v%APP_VERSION%)...
call npm run tauri build -- --target x86_64-pc-windows-msvc --no-bundle
if errorlevel 1 (
    echo.
    echo Build failed!
    pause
    exit /b 1
)

set "EXE_SRC="
if defined CARGO_TARGET_DIR if exist "%CARGO_TARGET_DIR%\x86_64-pc-windows-msvc\release\banglanews.exe" (
    set "EXE_SRC=%CARGO_TARGET_DIR%\x86_64-pc-windows-msvc\release\banglanews.exe"
)
if not defined EXE_SRC if exist "%~dp0src-tauri\target\x86_64-pc-windows-msvc\release\banglanews.exe" (
    set "EXE_SRC=%~dp0src-tauri\target\x86_64-pc-windows-msvc\release\banglanews.exe"
)
if not defined EXE_SRC if exist "C:\Users\naiem\AppData\Local\Temp\cargo-installERV6k6\x86_64-pc-windows-msvc\release\banglanews.exe" (
    set "EXE_SRC=C:\Users\naiem\AppData\Local\Temp\cargo-installERV6k6\x86_64-pc-windows-msvc\release\banglanews.exe"
)

set "OUT_NAME=banglanews_%APP_VERSION%_x64-portable.exe"
if defined EXE_SRC (
    copy /y "%EXE_SRC%" "%~dp0%OUT_NAME%" >nul
    echo.
    echo Portable x64 executable saved to: %~dp0%OUT_NAME%
) else (
    echo.
    echo Build succeeded! Check the Cargo output path above for banglanews.exe.
)

node scripts\bump-build-version.mjs complete x64
node scripts\bump-build-version.mjs status
pause
