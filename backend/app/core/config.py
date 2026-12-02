"""
config.py
=========
Konfigurasi aplikasi menggunakan pydantic-settings.

Semua environment variable didefinisikan di sini dan bisa
di-override melalui file .env atau env var langsung.
"""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings

# Folder bobot model. Berkas .pt tidak ikut git; letaknya dijelaskan di README.
_FOLDER_BOBOT = Path(__file__).resolve().parents[3] / "ml" / "models" / "fall_detection" / "weights"


class Settings(BaseSettings):
    """Application settings — diambil dari environment variables."""

    # ---- General -------------------------------------------
    ENVIRONMENT: str = "development"
    DEBUG: bool = True

    # ---- Server --------------------------------------------
    HOST: str = "0.0.0.0"
    PORT: int = 8000

    # ---- Database ------------------------------------------
    DATABASE_URL: str = "sqlite+aiosqlite:///./fall_detection.db"

    # ---- Model ---------------------------------------------
    # Setiap berkas .pt di folder ini dimuat saat backend menyala dan tampil di pilihan
    # Model deteksi di Pengaturan. Jenisnya dikenali dari isi berkas (pose 17 titik sendi,
    # atau deteksi tiga kelas normal/transitional/lying_on_ground).
    MODEL_DIR: str = str(_FOLDER_BOBOT)
    # Model bawaan: YOLO11m-pose rilis standar Ultralytics, yang berjalan saat pameran
    # (konfirmasi Raja, 2026-11-27). Satu-satunya model yang diunduh otomatis bila
    # berkasnya belum ada, ke path ini juga. Jangan tulis nama telanjang
    # "yolo11m-pose.pt" di kode -- Ultralytics akan meresolusinya relatif ke working
    # directory dan mengunduh salinan baru ke sana, bukan memakai berkas yang sudah ada.
    POSE_MODEL_PATH: str = str(_FOLDER_BOBOT / "yolo11m-pose.pt")
    # Model custom tim (EXP-006). Nilai tersimpan lama "bbox" menunjuk berkas ini, dan
    # nilai lama "pose" menunjuk POSE_MODEL_PATH.
    MODEL_PATH: str = str(_FOLDER_BOBOT / "best.pt")
    # Model terpilih saat database masih kosong: nama berkas di MODEL_DIR, atau "pose" /
    # "bbox" seperti dulu. Pilihan dari Pengaturan disimpan di tabel app_settings.
    DETECTION_MODE: str = "pose"

    CONFIDENCE_THRESHOLD: float = 0.5
    # Gambar juga kotak abu-abu "(ragu)" di stream? Hanya memengaruhi tampilan:
    # deteksi ragu tetap menjadi UNCERTAIN di state machine (timer ditahan, bukan
    # direset). Nyalakan hanya untuk diagnosa.
    SHOW_UNCERTAIN_BOXES: bool = False
    # Batas bawah agar deteksi lemah tetap dikembalikan model (untuk digambar & didiagnosa).
    # Keputusan dipercaya atau tidak tetap memakai CONFIDENCE_THRESHOLD di pipeline.
    DETECTION_MIN_CONF: float = 0.05
    # Kotak dengan keyakinan "ini orang" di bawah ini dibuang sama sekali: tidak
    # digambar dan tidak ikut menentukan keputusan. Berbeda dengan
    # CONFIDENCE_THRESHOLD, yang menilai keyakinan POSTUR dan menghasilkan
    # UNCERTAIN. Tanpa saringan ini, colokan atau kursi yang sekilas mirip orang
    # dibaca UNCERTAIN dan menahan timer di semua kamera. Naikkan kalau masih ada
    # benda yang terbaca sebagai orang.
    PERSON_MIN_CONF: float = 0.50
    # Kotak yang lebih kecil dari ini (pecahan luas frame) dibuang. Orang yang
    # terlihat, bahkan dari jauh, jauh lebih besar daripada colokan atau stiker.
    MIN_BOX_AREA_FRAC: float = 0.01
    # Postur pemicu (lying_on_ground) adalah yang HARUS sampai ke state machine.
    # Orang yang tergeletak justru yang keyakinannya paling rendah dan sendinya
    # paling sering tertutup, jadi saringan di atas dilonggarkan untuknya:
    #  - postur pemicu dengan keyakinan >= TRIGGER_MIN_CONF dihitung sebagai
    #    pemicu walau di bawah CONFIDENCE_THRESHOLD, dan selalu digambar;
    #  - kotak yang melebar (mirip orang berbaring) memakai TRIGGER_MIN_CONF
    #    sebagai batas bawah keyakinan, dan cukup MIN_KEYPOINTS_PEMICU sendi.
    # Harga yang dibayar: kasur atau sofa yang melebar bisa memicu timer.
    TRIGGER_MIN_CONF: float = 0.25
    MIN_KEYPOINTS_PEMICU: int = 4
    # Khusus mode pose: minimal berapa dari 17 sendi yang harus terbaca (keyakinan
    # >= 0.3) agar sebuah kotak dianggap manusia. Kursi dan colokan tidak punya
    # sendi yang masuk akal. Dibuat longgar (bukan semua sendi) supaya orang yang
    # tergeletak dengan sebagian tubuh tertutup tetap lolos. 0 = matikan.
    MIN_VISIBLE_KEYPOINTS: int = 7

    # ---- Fall Detection State Machine ----------------------
    FALL_DURATION_THRESHOLD: float = 10.0  # detik
    POSSIBLE_FALL_THRESHOLD: float = 2.0   # detik sebelum mulai hitung
    DEBOUNCE_FRAMES: int = 5
    GRACE_PERIOD_SEC: float = 3.0
    # Batas waktu yang boleh dihitung dari satu observasi. Melindungi timer dari
    # jeda pipeline (pemuatan model, inference tersendat, kamera menyambung ulang)
    # yang kalau tidak dibatasi akan terhitung sebagai durasi tergeletak.
    MAX_FRAME_GAP_SEC: float = 1.0
    TRIGGER_CLASSES: list[str] = ["lying_on_ground"]
    # Postur yang MENAHAN timer (tidak memajukan, tidak mereset). Model sering
    # menukar lying_on_ground dan transitional dari frame ke frame untuk orang
    # yang sama-sama tergeletak; kalau transitional dihitung "sudah bangun",
    # timer terus direset dan alarm tidak pernah berbunyi. Hanya postur lain
    # (normal) yang mereset.
    PAUSE_CLASSES: list[str] = ["transitional"]
    # Berapa lama sesudah lying_on_ground terakhir terlihat, postur PAUSE_CLASSES
    # masih dianggap "orang yang sama sedang berkedip" dan menahan timer. Lewat
    # dari ini, ia dibaca seperti postur biasa. Tanpa batas waktu, orang yang
    # duduk (terbaca transitional) menahan timer selamanya: kamera tersangkut di
    # CONFIRMED_FALL, jatuh berikutnya tidak berbunyi, dan salah-baca lying yang
    # tercecer berjam-jam terus terakumulasi sampai menembus ambang.
    PAUSE_WINDOW_SEC: float = 3.0
    ALERT_COOLDOWN_SEC: float = 60.0

    # ---- Camera --------------------------------------------
    # Dipakai sebagai kamera bawaan saat tabel `cameras` masih kosong. Setelah ada
    # kamera terdaftar, sumbernya diambil dari database (bisa diatur dari dashboard).
    # Kosong = mulai tanpa kamera, misalnya di server tanpa webcam.
    CAMERA_SOURCE: str = "0"  # "0" = webcam, atau URL RTSP
    # 10, sama dengan pameran. Di CPU tanpa GPU, YOLO11m-pose sendiri hanya sanggup
    # sekitar 4 frame per detik; timer tetap mengikuti waktu nyata (MAX_FRAME_GAP_SEC).
    CAMERA_FPS: int = 10
    # Batas jumlah kamera. Inference berjalan di CPU, jadi tiap kamera menambah
    # beban secara linear -- batas ini mencegah sistem melambat diam-diam.
    MAX_CAMERAS: int = 4
    # Rotasi searah jarum jam: 0, 90, 180, 270. Kamera HP sering mengirim gambar miring (90 atau 270).
    CAMERA_ROTATE: int = 0
    # Frame yang lebih tua dari ini dianggap basi, dan kamera dilaporkan OFFLINE.
    CAMERA_STALE_SEC: float = 3.0

    # ---- Telegram Notification -----------------------------
    TELEGRAM_BOT_TOKEN: str = ""
    TELEGRAM_CHAT_ID: str = ""
    # Alamat dashboard untuk tombol "Buka dashboard" di pesan alarm, mis.
    # http://192.168.1.10:5173/dashboard. Kosong = tombolnya tidak ditampilkan.
    # Alamat yang ditolak Telegram tidak menggagalkan alarm: tombolnya dibuang.
    DASHBOARD_URL: str = ""
    # Kamera dianggap terputus dan dikabarkan ke grup setelah selama ini tanpa gambar.
    CAMERA_OFFLINE_NOTIFY_SEC: float = 30.0
    # Tunda pengiriman pesan alarm ke Telegram sekian detik sesudah dashboard berbunyi,
    # supaya pengamat dashboard sempat menekan tombol silang pada alarm yang jelas salah
    # dan grup tidak ikut terganggu. 0 = langsung terkirim (perilaku lama). Harga yang
    # dibayar: jatuh sungguhan sampai ke HP perawat selambat ini. Bawaan 10, sama
    # dengan pameran.
    TELEGRAM_TUNDA_DETIK: float = 10.0
    # Tautan undangan grup (https://t.me/+...). Bila diisi, dialog Sambungkan HP menampilkan
    # QR-nya supaya HP lain bisa masuk grup penerima alarm. Siapa pun yang memegang tautan ini
    # bisa masuk grup, jadi isi hanya di backend/.env, jangan di kode: repo ini publik.
    # Kosong = QR grup tidak ditampilkan.
    TELEGRAM_LINK_GRUP: str = ""

    # ---- Klip kejadian --------------------------------------
    # Beberapa detik sebelum dan sesudah alarm, disimpan sebagai bukti di Riwayat
    # Insiden dan dihapus otomatis setelah sekian hari. 0 = tidak merekam klip, dan
    # klip yang sudah ada ikut dihapus. Klip tidak pernah dikirim ke Telegram.
    KLIP_MASA_SIMPAN_HARI: int = 7
    # Foto kejadian (satu per alert) dihapus otomatis setelah sekian hari. 0 = foto tidak
    # disimpan di riwayat (Telegram tetap menerima fotonya) dan foto yang ada ikut dihapus.
    FOTO_MASA_SIMPAN_HARI: int = 30
    # Folder klip. Path relatif dihitung dari folder backend.
    KLIP_DIR: str = "klip"

    # ---- CORS ----------------------------------------------
    ALLOWED_ORIGINS: str = "http://localhost:5173,http://localhost:3000"

    # ---- Dashboard disajikan backend (pameran) -------------
    # Folder hasil `npm run build`. Kalau berisi index.html, backend ikut menyajikan
    # dashboard, sehingga dashboard dan API berada di satu host. Itu syarat cookie
    # sesi (SameSite=Lax) tetap terkirim saat dibuka lewat tunnel. Path relatif
    # dihitung dari folder backend. Kosong = tidak menyajikan dashboard.
    FRONTEND_DIST: str = "../frontend/dist"

    # Token akses lihat-saja untuk pengunjung yang scan QR di stand. Dibuat baru oleh
    # run-pameran.bat setiap kali dijalankan. Kosong = akses pengunjung mati.
    VISITOR_TOKEN: str = ""

    # ---- Akun demo -----------------------------------------
    # Satu akun untuk tim, dibuat (atau disamakan) otomatis setiap backend menyala,
    # berperan pengelola. Isi di backend/.env, jangan di kode: dashboard pameran bisa
    # dibuka dari internet lewat tunnel, dan isi kode frontend terbaca semua orang.
    # Kosong = tidak ada akun yang dibuat; halaman Login menjelaskan cara mengisinya.
    DEMO_USERNAME: str = ""
    DEMO_PASSWORD: str = ""
    DEMO_NAME: str = "Tim FallDetect"

    # ---- Kamera pengunjung (webcam dari browser) -----------
    # Pengunjung yang sudah masuk bisa menguji deteksi dengan webcam perangkatnya sendiri.
    # Browser mengirim gambar ke /ws/kamera-saya, server menjalankan model dan state
    # machine yang sama, dan hasilnya hanya kembali ke pengunjung itu. Tidak ada yang
    # disimpan. Semua sesi berbagi antrean model dengan kamera biasa, jadi jumlahnya
    # dibatasi supaya kamera yang sungguhan tidak ikut melambat. 0 = fitur mati.
    KAMERA_PENGUNJUNG_MAKS: int = 3
    # Batas analisis per sesi. Browser sendiri mengirim paling cepat sekian gambar per detik.
    KAMERA_PENGUNJUNG_FPS: float = 5.0
    # Gambar yang lebih besar dari ini ditolak: browser mengirim JPEG selebar 640 px.
    KAMERA_PENGUNJUNG_BYTE_MAKS: int = 500_000
    # Sesi tanpa gambar selama ini ditutup, misalnya tab yang disembunyikan.
    KAMERA_PENGUNJUNG_DIAM_DETIK: float = 30.0
    # Jarak minimal antarpesan Telegram dari satu sesi, supaya chat tidak dibanjiri.
    KAMERA_PENGUNJUNG_JEDA_TELEGRAM: float = 30.0

    # ---- Kamera HP lewat QR ("Sambungkan HP") --------------
    # HP atau browser laptop menjadi kamera biasa: halaman /sambung mengirim gambar JPEG,
    # dan kamera bersumber "perangkat:<id>" memprosesnya seperti webcam (alarm, riwayat,
    # Telegram). Browser hanya membuka kamera di https atau localhost, jadi HP di jaringan
    # yang sama dilayani di port HTTPS ini dengan sertifikat buatan sendiri. 0 = mati.
    HP_HTTPS_PORT: int = 8443
    # Folder sertifikat itu. Path relatif dihitung dari folder backend. Isinya kunci privat,
    # jadi folder ini tidak ikut git.
    HP_TLS_DIR: str = "tls"
    # Alamat dasar di QR, mis. https://192.168.1.5:8443. Kosong = dipilih otomatis: alamat
    # https dari DASHBOARD_URL (tunnel pameran) dulu, lalu IP laptop di HP_HTTPS_PORT.
    ALAMAT_HP: str = ""
    # Gambar per detik dari tiap perangkat. Pipeline tetap memproses paling banyak CAMERA_FPS.
    HP_FPS: float = 6.0
    HP_BYTE_MAKS: int = 500_000
    # Kode di QR berlaku sekian menit. Perangkat yang sudah tersambung tidak terpengaruh.
    HP_KODE_MENIT: int = 10
    # Jumlah perangkat yang boleh terdaftar sekaligus.
    HP_MAKS: int = 6

    model_config = {
        "env_file": ".env",
        "env_file_encoding": "utf-8",
        "case_sensitive": True,
    }


@lru_cache
def get_settings() -> Settings:
    """Cached singleton settings instance."""
    return Settings()
