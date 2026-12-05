@echo off
cd /d "%~dp0"
title SENTUH https tunnel
node scripts\tunnel.mjs
pause
