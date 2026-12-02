@echo off
setlocal enabledelayedexpansion
title FallDetect - Backend

REM ============================================================
REM  PENGATURAN -- ubah bagian ini sesuai komputer & kamera kamu
REM ============================================================

REM ------------------------------------------------------------
REM  PENTING: daftar kamera sekarang disimpan di database, dan
REM  diatur lewat halaman "Daftar Kamera" di dashboard.
REM
REM  Dua baris di bawah HANYA dipakai saat database masih kosong,
REM  yaitu untuk membuat kamera pertama. Setelah ada kamera yang
REM  terdaftar, keduanya DIABAIKAN -- mengubahnya di sini tidak
REM  akan mengganti kamera yang sedang dipakai.
REM
REM  Mau ganti kamera? Buka dashboard -> Daftar Kamera.
REM ------------------------------------------------------------

REM Kamera pertama saat database masih kosong:
REM   "0"                          = webcam laptop
REM   "1"                          = Iriun Camera #1 (tekan Pindai untuk lihat daftarnya)
REM   "http://IP-HP:8080/video"    = kamera HP via aplikasi IP Webcam
REM   "D:\...\fall-01-cam0.mp4"    = file video untuk uji ulang
set "CAMERA_SOURCE=0"

REM Rotasi bawaan untuk kamera pertama itu (0, 90, 180, 270 searah jarum jam).
REM Rotasi tiap kamera bisa diubah per baris di halaman Daftar Kamera.
set "CAMERA_ROTATE=0"

REM Model hasil training tim (EXP-006 / exp006_hybrid_adamw), tampil sebagai
REM "Kotak tubuh - EXP-006" di Pengaturan, Model deteksi. Model bawaan
REM (Kerangka tubuh - YOLO11m-pose) tidak memakainya. File .pt tidak ikut di repo
REM (lihat .gitignore); setiap .pt di folder weights muncul di pilihan model, dan
REM berkas yang jenisnya tidak didukung (mis. 80 kelas COCO) tidak bisa dipilih.
set "MODEL_PATH=%~dp0ml\models\fall_detection\weights\best.pt"

REM Ambang keyakinan POSTUR. Deteksi di bawah ini disembunyikan dari stream dan
REM dibaca "ragu" (timer ditahan). 0.5 cocok untuk mode pose; turunkan ke 0.25
REM hanya kalau memakai mode bbox di kamera yang jauh dari dataset URFD.
REM Postur lying_on_ground punya ambang sendiri yang lebih longgar (TRIGGER_MIN_CONF).
set "CONFIDENCE_THRESHOLD=0.5"

REM Ambang state machine (detik).
set "POSSIBLE_FALL_THRESHOLD=0.5"
set "FALL_DURATION_THRESHOLD=3"

REM Jeda minimal antar alert untuk satu kamera. Bawaannya 60 detik supaya grup
REM perawat tidak dibanjiri saat seseorang tergeletak lama.
REM
REM Diturunkan ke 10 detik di sini karena saat demo wajar diminta mengulang
REM simulasi beberapa kali berturut-turut; dengan 60 detik, tekanan tombol kedua
REM tidak mengirim apa pun dan sistemnya terlihat seperti rusak.
REM Naikkan kembali ke 60 untuk pemakaian sungguhan.
set "ALERT_COOLDOWN_SEC=10"

REM Alamat server backend.
set "HOST=127.0.0.1"
set "PORT=8000"

REM ============================================================
REM  Di bawah ini tidak perlu diubah
REM ============================================================

cd /d "%~dp0"
set "PY=%~dp0.venv\Scripts\python.exe"

echo ============================================================
echo  FallDetect - Backend
echo ============================================================
echo.

if not exist "%PY%" (
    echo [GAGAL] Virtual environment tidak ditemukan di:
    echo         %PY%
    echo.
    echo Buat dulu dengan perintah berikut di folder ini:
    echo         py -3.12 -m venv .venv
    echo         .venv\Scripts\python.exe -m pip install -r backend\requirements.txt
    echo.
    pause
    exit /b 1
)

set "POSE_PT=%~dp0ml\models\fall_detection\weights\yolo11m-pose.pt"
if exist "%POSE_PT%" (
    echo Model pose      : %POSE_PT%
) else (
    echo Model pose      : belum ada, diunduh otomatis saat menyala ^(butuh internet^)
)
if exist "%MODEL_PATH%" (
    echo Model EXP-006   : %MODEL_PATH%
) else (
    echo Model EXP-006   : best.pt belum ada. Model bawaan tidak memakainya;
    echo                   "Kotak tubuh - EXP-006" baru bisa dipilih setelah berkasnya ditaruh.
)
echo Ambang keyakinan: %CONFIDENCE_THRESHOLD%
echo.

REM Akun dashboard: tanpa DEMO_USERNAME dan DEMO_PASSWORD tidak ada yang bisa masuk.
REM Yang dicek hanya ada-tidaknya nilai, isinya tidak ditampilkan.
set "AKUN_ADA=1"
findstr /r /c:"^DEMO_USERNAME=..*" "%~dp0backend\.env" >nul 2>nul || set "AKUN_ADA="
findstr /r /c:"^DEMO_PASSWORD=..*" "%~dp0backend\.env" >nul 2>nul || set "AKUN_ADA="
if defined DEMO_USERNAME if defined DEMO_PASSWORD set "AKUN_ADA=1"
if not defined AKUN_ADA (
    echo [PERHATIAN] Akun dashboard belum diatur. Tanpa akun tidak ada yang bisa masuk.
    echo             Salin backend\.env.example menjadi backend\.env, lalu isi
    echo             DEMO_USERNAME dan DEMO_PASSWORD. Lihat README bagian Menjalankan.
    echo.
    pause
)

set "OPENCV_FFMPEG_CAPTURE_OPTIONS=timeout;5000000"

if exist "%~dp0backend\fall_detection.db" (
    echo Kamera          : diambil dari database yang sudah ada.
    echo                   Untuk melihat atau menggantinya, buka dashboard
    echo                   lalu masuk ke halaman "Daftar Kamera".
    echo.
) else (
    echo Database belum ada. Kamera pertama akan dibuat dari: %CAMERA_SOURCE%
    echo Mengecek apakah kamera itu bisa dibuka...
    "%PY%" "%~dp0tools\check_camera.py" "%CAMERA_SOURCE%" 2>nul
    if errorlevel 1 (
        echo.
        echo Backend tetap dijalankan. Kamera bisa ditambahkan belakangan
        echo lewat halaman "Daftar Kamera" di dashboard.
        echo.
        pause
    )
    echo.
)

echo ============================================================
echo  Setelah server menyala, jalankan run-frontend.bat di terminal lain,
echo  lalu buka dashboard di browser dan masuk dengan akun dari backend\.env:
echo.
echo    Dashboard            : http://localhost:5173
echo    Dokumentasi API      : http://localhost:%PORT%/docs
echo.
echo  Tekan Ctrl+C untuk menghentikan server.
echo ============================================================
echo.

cd backend
"%PY%" -m uvicorn app.main:app --host %HOST% --port %PORT%

echo.
echo Server berhenti.
pause
