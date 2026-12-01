@echo off
cd /d "%~dp0"
set "PATH=C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\x64\bin;C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\ARM64\bin;%PATH%"
echo Building x64 portable Windows executable...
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

if defined EXE_SRC (
    copy /y "%EXE_SRC%" "%~dp0BanglaNews-x64-portable.exe" >nul
    echo.
    echo Portable x64 executable saved to: %~dp0BanglaNews-x64-portable.exe
) else (
    echo.
    echo Build succeeded! Check the Cargo output path above for banglanews.exe.
)
pause
