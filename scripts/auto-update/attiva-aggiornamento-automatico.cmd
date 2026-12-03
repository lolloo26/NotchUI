@echo off
setlocal
title NotchUI - attiva aggiornamento automatico
set "TARGET=%LOCALAPPDATA%\NotchUI-updater"
if not exist "%TARGET%" mkdir "%TARGET%"
copy /Y "%~dp0notchui-updater.ps1" "%TARGET%\" >nul
copy /Y "%~dp0avvia-nascosto.vbs" "%TARGET%\" >nul

echo Registro l'attivita' pianificata (controllo ogni 10 minuti e all'accesso)...
schtasks /Create /F /TN "NotchUI Aggiornamento automatico" /SC MINUTE /MO 10 /TR "wscript.exe \"%TARGET%\avvia-nascosto.vbs\"" >nul
if errorlevel 1 (
  echo Impossibile creare l'attivita' pianificata.
  pause
  exit /b 1
)
schtasks /Create /F /TN "NotchUI Aggiornamento all'accesso" /SC ONLOGON /TR "wscript.exe \"%TARGET%\avvia-nascosto.vbs\"" >nul 2>nul

echo Installo subito l'ultima versione di NotchUI...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TARGET%\notchui-updater.ps1" -Interactive -Force
echo.
echo Fatto. Il registro e' in %TARGET%\updater.log
timeout /t 8 >nul
