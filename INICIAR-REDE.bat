@echo off
rem ContMia aberto para a rede local (reinicia se ja estiver rodando)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0REINICIAR-REDE.ps1"
pause
