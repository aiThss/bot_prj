@echo off
chcp 65001 >nul
echo ========================================================
echo   TIKDOWNLOADER - GỬI FILE APK VÀO TELEGRAM BOT
echo ========================================================

set "ENV_FILE=%~dp0.env"
set "APK_FILE=D:\memory\Download tiktok\TikDownloader-v1.0.0.apk"

if not exist "%APK_FILE%" (
    set "APK_FILE=D:\memory\Download tiktok\app\build\outputs\apk\debug\app-debug.apk"
)

if not exist "%APK_FILE%" (
    echo [!] Không tìm thấy file APK. Đang tiến hành biên dịch APK mới...
    pushd "D:\memory\Download tiktok"
    call gradlew.bat assembleDebug
    popd
    set "APK_FILE=D:\memory\Download tiktok\app\build\outputs\apk\debug\app-debug.apk"
)

if not exist "%APK_FILE%" (
    echo [X] Lỗi: Không thể tìm thấy hoặc build file APK!
    pause
    exit /b 1
)

for /f "usebackq tokens=1,* delims==" %%A in ("%ENV_FILE%") do (
    if "%%A"=="BOT_TOKEN" set "BOT_TOKEN=%%B"
    if "%%A"=="ADMIN_CHAT_ID" set "ADMIN_CHAT_ID=%%B"
)

if "%BOT_TOKEN%"=="" (
    echo [X] Lỗi: Không tìm thấy BOT_TOKEN trong %ENV_FILE%
    pause
    exit /b 1
)

if "%ADMIN_CHAT_ID%"=="" (
    echo [X] Lỗi: Không tìm thấy ADMIN_CHAT_ID trong %ENV_FILE%
    pause
    exit /b 1
)

for %%F in ("%APK_FILE%") do set "FILE_SIZE=%%~zF"
set /a FILE_SIZE_MB=%FILE_SIZE% / 1048576

echo [i] Đang gửi APK đến Chat ID: %ADMIN_CHAT_ID%
echo [i] File: %APK_FILE% (%FILE_SIZE_MB% MB)
echo [i] Vui lòng chờ...

curl.exe -s -S -X POST "https://api.telegram.org/bot%BOT_TOKEN%/sendDocument" ^
    -F "chat_id=%ADMIN_CHAT_ID%" ^
    -F "document=@%APK_FILE%" ^
    -F "caption=📱 [TikDownloader] Bản APK mới nhất (%FILE_SIZE_MB% MB). Tải về và cài đặt trực tiếp trên điện thoại!"

if %ERRORLEVEL% equ 0 (
    echo.
    echo [OK] Đã gửi APK thành công vào Telegram của bạn! Hãy mở Telegram trên điện thoại để tải xuống và cài đặt.
) else (
    echo.
    echo [X] Có lỗi khi gửi qua Telegram Bot.
)

echo.
timeout /t 5
