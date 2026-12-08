@echo off
setlocal
title SoConvenient launcher
cd /d "%~dp0"

echo.
echo  SoConvenient - local servers
echo  ============================
echo   Port 5070  Main site         (your local development database, starts empty - no demo data)
echo   Port 5071  Test environment  (separate throwaway database, test payments only)
echo   Port 5072  Stripe test double used by the test environment (no real money)
echo.
echo  Each server opens in its own window so you can watch its output.
echo  Close a window (or press Ctrl+C in it) to stop that server.
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo  Node.js was not found. Install Node.js 22 LTS from https://nodejs.org and run this again.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo  Installing dependencies - first run only, this takes a few minutes...
  call npm install
  if errorlevel 1 (
    echo  npm install failed - see the messages above.
    pause
    exit /b 1
  )
)

echo  Bringing the local database up to date...
set "CI=1"
call node node_modules\wrangler\bin\wrangler.js d1 migrations apply DB --local
if errorlevel 1 (
  echo  The database migrations failed - see the messages above.
  pause
  exit /b 1
)
set "CI="
echo.

call :launch 5070 "SoConvenient site - port 5070" "npm run dev"
call :wait_for 5070
call :launch 5071 "SoConvenient test environment - ports 5071 and 5072" "npm run e2e"
call :wait_for 5071

echo.
echo  Ready.
echo    On this computer:   http://localhost:5070      (test environment: http://localhost:5071)
echo    From other devices on your network use this computer's address with the same ports,
echo    for example http://192.168.x.x:5070. This computer's addresses:
ipconfig | findstr /c:"IPv4"
echo.
echo  If Windows asks whether Node.js may use the network, allow "Private networks" so other devices can connect.
echo.
echo  No account exists yet in a fresh database. To create the first administrator, run in this folder:
echo    npm run admin:create -- your@email.address
echo  and open the one-time link it prints.
echo.
pause
exit /b 0

:launch
netstat -ano | findstr /r /c:":%~1 .*LISTENING" >nul
if not errorlevel 1 (
  echo  Port %~1 is already in use - assuming it is already running, so not starting it again.
  exit /b 0
)
echo  Starting %~2...
start "%~2" cmd /k "%~3"
exit /b 0

:wait_for
echo  Waiting for port %~1 to open...
powershell -NoProfile -Command "$end = (Get-Date).AddMinutes(3); while ((Get-Date) -lt $end) { try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', %~1); $c.Close(); exit 0 } catch { Start-Sleep -Milliseconds 700 } }; exit 1"
if errorlevel 1 echo  Port %~1 did not open within 3 minutes - check that server's window for errors.
exit /b 0
