@echo off
rem ContMia com acesso pela rede interna (outros aparelhos da casa, com login e senha)
cd /d "%~dp0"
set PAINEL_REDE=1
call npm run painel
pause
