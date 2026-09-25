@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul

echo ========================================================
echo   TIKDOWNLOADER - GUI FILE APK VAO TELEGRAM BOT
echo ========================================================

set "ENV_FILE=%~dp0.env"
set "APK_FILE=D:\memory\Download tiktok\TikDownloader-v1.0.0.apk"

if not exist "!APK_FILE!" (
    set "APK_FILE=D:\memory\Download tiktok\app\build\outputs\apk\debug\app-debug.apk"
)

if not exist "!APK_FILE!" (
    echo [!] Khong tim thay file APK. Dang build APK moi...
    cd /d "D:\memory\Download tiktok"
    call gradlew.bat assembleDebug
    set "APK_FILE=D:\memory\Download tiktok\app\build\outputs\apk\debug\app-debug.apk"
)

for /f "usebackq tokens=1,* delims==" %%A in ("%ENV_FILE%") do (
    if "%%A"=="BOT_TOKEN" set "BOT_TOKEN=%%B"
    if "%%A"=="ADMIN_CHAT_ID" set "ADMIN_CHAT_ID=%%B"
)

echo [i] Chat ID: !ADMIN_CHAT_ID!
echo [i] Dang upload APK: !APK_FILE!

curl.exe -s -S -X POST "https://api.telegram.org/bot!BOT_TOKEN!/sendDocument" -F "chat_id=!ADMIN_CHAT_ID!" -F "document=@!APK_FILE!" -F "caption=📱 [TikDownloader] Ban APK moi nhat."

if %ERRORLEVEL% equ 0 (
    echo [OK] Da gui thanh cong vao Telegram!
) else (
    echo [X] Loi khi gui qua Telegram Bot.
)

pause
