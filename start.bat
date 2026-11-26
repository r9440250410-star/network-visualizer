@echo off
title Oracle Cloud Network Visualizer
cls
color 0F

:: Check Python installation
where python >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo ======================================================================
    echo [ERROR] Python is not found in your system PATH.
    echo Please install Python 3.10+ from https://www.python.org/
    echo ======================================================================
    pause
    exit /b 1
)

:: Run Python silent server
python run.py
