@echo off
setlocal

set "WEB_DIR=%CD%\web"
if not exist "%WEB_DIR%" (
    echo Could not find "%WEB_DIR%"
    exit /b 1
)

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8000"

echo Serving "%WEB_DIR%" at http://127.0.0.1:%PORT%
python -m http.server "%PORT%" --bind 127.0.0.1 --directory "%WEB_DIR%"