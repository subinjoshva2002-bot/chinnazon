@echo off
title Chinnazon Dynamic E-Commerce Server (Port 8090)
echo Starting Chinnazon Server on http://localhost:8090/ ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 8090
pause
