@echo off
rem Starts GrabBox for this computer only and opens it in your browser.
cd /d "%~dp0"
node server.js --open
pause
