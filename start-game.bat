@echo off
setlocal
cd /d "%~dp0"

set "PORT=4173"
set "URL=http://127.0.0.1:%PORT%"
set "FORCE_REBUILD=0"
if /I "%~1"=="--rebuild" set "FORCE_REBUILD=1"

echo ========================================================
echo   Paper Land: Egypt Conquest - Local Offline Launcher
echo ========================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js was not found on PATH.
    echo Please install Node.js LTS from https://nodejs.org/ and try again.
    echo.
    pause
    exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm was not found on PATH.
    echo Please reinstall Node.js LTS from https://nodejs.org/ and try again.
    echo.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [INFO] Installing dependencies ^(first-time setup^)...
    call npm install
    if errorlevel 1 (
        echo.
        echo [ERROR] npm install failed. Check the messages above.
        pause
        exit /b 1
    )
)

if "%FORCE_REBUILD%"=="1" (
    echo [INFO] Rebuilding production bundle ^(--rebuild^)...
    call npm run build
    if errorlevel 1 (
        echo.
        echo [ERROR] Production build failed. Check the messages above.
        pause
        exit /b 1
    )
) else if not exist "dist\index.html" (
    echo [INFO] Building production bundle ^(dist\index.html not found^)...
    call npm run build
    if errorlevel 1 (
        echo.
        echo [ERROR] Production build failed. Check the messages above.
        pause
        exit /b 1
    )
)

node -e "fetch('http://127.0.0.1:4173').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >nul 2>nul
if not errorlevel 1 (
    echo [INFO] Game server is already running at %URL%.
    echo [INFO] Opening your browser...
    start "" "%URL%"
    exit /b 0
)

echo [INFO] Starting local game server at %URL% ...
echo [INFO] Your browser will open automatically once ready.
echo [INFO] Press Ctrl+C to stop the game server.
echo.

start "" /b node -e "const {exec}=require('child_process');(async()=>{for(let i=0;i<60;i++){try{const r=await fetch('http://127.0.0.1:4173');if(r.ok){exec('start \"\" \"http://127.0.0.1:4173\"');return;}}catch{}await new Promise(r=>setTimeout(r,250));}})();"

call npx vite preview --host 127.0.0.1 --port %PORT% --strictPort
if errorlevel 1 (
    echo.
    echo [ERROR] Game server stopped with an error.
    pause
    exit /b 1
)

endlocal
