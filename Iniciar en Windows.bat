@echo off
title Drones en vivo - deje esta ventana abierta
cd /d "%~dp0"
where node >nul 2>nul
if not errorlevel 1 goto hayNode
echo Instalando Node.js, que es gratuito. Puede pedirle permiso.
winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>nul
if not errorlevel 1 goto hayNode
echo.
echo No se pudo instalar Node.js. Descarguelo de https://nodejs.org y vuelva a abrir este archivo.
pause
exit /b 1
:hayNode
if exist node_modules\ws goto listo
echo Preparando el programa, solo la primera vez...
call npm ci --omit=dev
if errorlevel 1 goto fallo
:listo
node servidor\computador.js
echo.
pause
exit /b 0
:fallo
echo.
echo No se pudo preparar. Revise su conexion a internet y vuelva a intentarlo.
pause
exit /b 1
