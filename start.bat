@echo off
title SENTUH
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Get it from https://nodejs.org then run this again. & pause & exit /b 1)
if not exist node_modules (
  echo Installing packages, first run only...
  call npm install --no-audit --no-fund || (pause & exit /b 1)
)
if not exist .env (
  copy .env.example .env >nul
  echo Created .env - add your Hi3D and Gemini keys to it.
)
start "" http://localhost:3000/studio
node server.js
pause
