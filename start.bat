@echo off
setlocal
chcp 65001 >nul
title FlowC - C/C++ Flowchart & Diagnostics
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [FlowC] 未找到 Node.js。请先安装 Node.js 18 或更高版本：https://nodejs.org/
  echo.
  pause
  exit /b 1
)

node server.mjs %*
if errorlevel 1 (
  echo.
  pause
)
endlocal
