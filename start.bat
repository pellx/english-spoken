@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js 18 or newer is required. Install it from https://nodejs.org/
    pause
    exit /b 1
)
if not exist node_modules\node-edge-tts (
    echo Installing Edge TTS dependency...
    call npm install --ignore-scripts --no-audit --no-fund
    if errorlevel 1 (
        echo Setup failed. Make sure Node.js is installed and connected to the internet.
        pause
        exit /b 1
    )
)
node -e "fetch('http://127.0.0.1:8768/',{signal:AbortSignal.timeout(1500)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >nul 2>&1
if errorlevel 1 start "English Spoken" cmd /k node server.js
for %%E in ("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" "%LocalAppData%\Microsoft\Edge\Application\msedge.exe") do (
    if exist "%%~E" (
        start "" "%%~E" "http://127.0.0.1:8768"
        exit /b 0
    )
)
echo Microsoft Edge was not found. Open http://127.0.0.1:8768 in your browser.
pause
