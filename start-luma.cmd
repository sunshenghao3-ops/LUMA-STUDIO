@echo off
setlocal
title LUMA STUDIO 15.0 Local
cd /d "%~dp0"
set "NODE_EXE=%~dp0runtime\node.exe"
if not exist "%NODE_EXE%" (echo [ERROR] runtime\node.exe is missing.& pause& exit /b 1)
echo Starting LUMA STUDIO 15.0...
"%NODE_EXE%" "%~dp0server.cjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (echo [ERROR] LUMA STUDIO could not start. Error code: %EXIT_CODE%& pause)
exit /b %EXIT_CODE%
