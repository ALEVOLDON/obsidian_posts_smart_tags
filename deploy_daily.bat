@echo off
cd /d "%~dp0"
echo =================================================== >> deploy_history.log
echo [Daily Deploy: %date% %time%] >> deploy_history.log
node src/tools/deploy.js >> deploy_history.log 2>&1
