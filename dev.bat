@echo off
cd /d "%~dp0"
set "PATH=C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\ARM64\bin;%PATH%"
set "CARGO_TARGET_DIR=%~dp0src-tauri\target"
npm run tauri dev
if errorlevel 1 pause
