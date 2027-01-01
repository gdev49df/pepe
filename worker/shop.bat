@echo off
cd /d "%~dp0"
where npx >nul 2>nul || (echo Install Node.js LTS from nodejs.org and run this file again. & pause & exit /b 1)
call npx.cmd --yes wrangler@4 login || (pause & exit /b 1)
call npx.cmd --yes wrangler@4 deploy || (pause & exit /b 1)
echo.
echo Paste the API key of the payment terminal and press Enter.
call npx.cmd --yes wrangler@4 secret put PAY_API_KEY
echo.
echo Paste the signing secret of the payment terminal and press Enter.
call npx.cmd --yes wrangler@4 secret put PAY_SECRET
echo.
echo Callback URL for the terminal settings:
echo https://pepe-ai.wsmp.workers.dev/shop/webhook
pause
