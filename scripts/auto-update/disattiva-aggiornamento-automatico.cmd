@echo off
title NotchUI - disattiva aggiornamento automatico
schtasks /Delete /F /TN "NotchUI Aggiornamento automatico" >nul 2>nul
schtasks /Delete /F /TN "NotchUI Aggiornamento all'accesso" >nul 2>nul
echo Aggiornamento automatico disattivato. NotchUI resta installato.
timeout /t 5 >nul
