@echo off
cd /d "%~dp0"
set "PATH=C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\ARM64\bin;%PATH%"
echo Building Tauri Windows app...
call npm run tauri build
if errorlevel 1 (
    echo.
    echo Build failed!
    pause
    exit /b 1
)
echo.
echo Build completed successfully!
pause
