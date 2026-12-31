@echo off
cd /d "%~dp0"
where npx >nul 2>nul || (echo Install Node.js LTS from nodejs.org and run this file again. & pause & exit /b 1)
call npx.cmd --yes wrangler@4 login || (pause & exit /b 1)
call npx.cmd --yes wrangler@4 deploy || (pause & exit /b 1)
echo.
echo Now type the password for the admin page and press Enter.
call npx.cmd --yes wrangler@4 secret put ADMIN_PASSWORD
echo.
echo Admin page: add /panel to the address of your worker shown above.
pause
