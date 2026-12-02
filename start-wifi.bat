@echo off
rem Starts GrabBox so other devices on your Wi-Fi can open shared pages. Use only on a network you trust.
cd /d "%~dp0"
node server.js --lan --open
pause
