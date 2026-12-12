@echo off
rem xdzf backend launcher (ASCII-only; %USERPROFILE% avoids non-ASCII path bytes in batch)
rem code from this folder's site\, content/data stay at workspace root (5.5G media, no copy)
setlocal
set FC_PORT=8765
set FC_SECRET=xdzf-local-dev-secret
set FC_ADMIN_PASSWORD=xdzf-admin
set FC_CONTENT=E:\work space deepseek\xdzf-content
set FC_DATA=E:\work space deepseek\xdzf-data
set PYTHONIOENCODING=utf-8
"%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe" "%~dp0site\server.py" >> "E:\work space deepseek\xdzf-server.log" 2>&1
