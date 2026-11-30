@echo off
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\publicar-apk.ps1"
if errorlevel 1 echo A publicacao nao foi concluida. Confira a mensagem acima.
pause
