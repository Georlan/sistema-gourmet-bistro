@echo off
setlocal
chcp 65001 >nul
title Instalador Koma - Impressao Windows
cd /d "%~dp0"

echo.
echo ============================================================
echo   KOMA - INSTALACAO RAPIDA DA IMPRESSAO
echo ============================================================
echo.
echo Use este arquivo para instalar ou atualizar o KOMA Print.
echo As configuracoes existentes sao preservadas na atualizacao.
echo O navegador so abre se precisar autorizar este computador.
echo O Koma nao vai alterar a impressora padrao do Windows.
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0print-agent\install-windows.ps1"
set "KOMA_EXIT=%ERRORLEVEL%"

echo.
if not "%KOMA_EXIT%"=="0" (
  echo [ERRO] O KOMA Print nao foi instalado ou atualizado.
  echo Leia a mensagem acima, corrija o item indicado e tente novamente.
) else (
  echo [OK] KOMA Print pronto. Ele iniciara junto com o Windows.
)
echo.
pause
exit /b %KOMA_EXIT%
