@echo off
setlocal
cd /d "%~dp0"
echo NIGHT SHIFT - BROWSER-ONLY SINGLEPLAYER
where node >nul 2>nul || (echo Node.js 20 or newer is required. & pause & exit /b 1)
call npm install || (echo Package installation failed. Check your internet connection and try again. & pause & exit /b 1)
call npm run dev:client
pause
