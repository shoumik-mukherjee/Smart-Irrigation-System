@echo off
rem Smart Irrigation dashboard - serves the dashboard folder on this laptop only
rem and opens it in Chrome (or Edge). Web Serial needs http://localhost (a secure context).
setlocal
set PORT=8000
cd /d "%~dp0dashboard"

where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found. Install Python 3 and try again.
  pause
  exit /b 1
)

echo Starting local server on http://localhost:%PORT%/  (close this window to stop it)
start "Smart Irrigation server" /min python -m http.server %PORT% --bind 127.0.0.1
timeout /t 2 /nobreak >nul

set URL=http://localhost:%PORT%/index.html
set CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe
set EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe

if exist "%CHROME%" (
  start "" "%CHROME%" --new-window "%URL%"
) else if exist "%EDGE%" (
  start "" "%EDGE%" --new-window "%URL%"
) else (
  echo Chrome/Edge not found - opening the default browser. Web Serial needs Chrome or Edge.
  start "" "%URL%"
)
echo.
echo Dashboard: %URL%
echo The server keeps running in the minimised "Smart Irrigation server" window.
endlocal
