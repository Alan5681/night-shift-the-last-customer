@echo off
setlocal
cd /d "%~dp0"
echo NIGHT SHIFT - LOCAL MULTIPLAYER SERVER
where node >nul 2>nul || (echo Node.js 20 or newer is required. & pause & exit /b 1)
where docker >nul 2>nul || (echo Docker Desktop is required for local PostgreSQL. Use START_SINGLEPLAYER.bat for browser-only play. & pause & exit /b 1)
if not exist .env copy .env.example .env
call npm install || (echo Package installation failed. Check your internet connection and try again. & pause & exit /b 1)
docker compose up -d db || (echo Could not start PostgreSQL. Make sure Docker Desktop is running. & pause & exit /b 1)
call npm run dev
pause
