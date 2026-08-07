@echo off
set ROOT=%~dp0
start "BRIAM Backend" cmd /k "cd /d %ROOT%briam-backend && npm start"
timeout /t 3 >nul
start "BRIAM Frontend" cmd /k "cd /d %ROOT%briam-frontend && npm start"
