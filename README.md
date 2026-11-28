# Fall Detection System — Nursing Home Monitoring

Sistem deteksi jatuh real-time untuk panti jompo menggunakan YOLO11 computer vision, FastAPI backend, dan React dashboard.

---

## Architecture

![Arsitektur sistem: kamera, camera service, inference service, state machine, alert service, lalu database, WebSocket, dan Telegram](docs/assets/architecture.png)

**Flow:** Kamera menangkap video → YOLO11 mendeteksi postur (normal/transitional/lying_on_ground) per frame → State machine menghitung durasi "lying_on_ground" → Jika melebihi threshold → Kirim alert Telegram + tampilkan di dashboard.

### Alur lengkap, langkah demi langkah

![Animasi alur deteksi jatuh, dari kamera merekam sampai perawat menerima alarm](docs/assets/flow-detection.gif)

Lihat detail lengkap di [docs/architecture.md](docs/architecture.md).

---

## Project Structure

```
nursing-home-fall-detection/
├── ml/              # Dataset, training, dan bobot model YOLO11
├── backend/         # FastAPI: REST, WebSocket, pipeline deteksi
├── frontend/        # React + Vite dashboard
├── docs/            # Dokumentasi, sumber flowchart, dan GIF-nya
├── deployment/      # Dockerfile, docker-compose, template .env, video uji
├── tools/           # Skrip bantu (uji kamera, chat_id Telegram, pembuat GIF)
├── run-backend.bat  # Jalankan backend
└── run-frontend.bat # Jalankan dashboard
```

Isi `backend/app/` dipisah menurut siapa yang memiliki state:

| Folder | Isi |
|---|---|
| `api/` | Endpoint REST — hanya **membaca** state, tidak memilikinya |
| `services/` | Komponen murni: YOLO11, state machine, kamera, overlay, Telegram |
| `runtime/` | State yang hidup selama aplikasi berjalan (registry, pipeline, manajer kamera) |
| `db/` | SQLite + SQLAlchemy async; semua query SQL hanya ada di `repository.py` |
| `websocket/` | Broadcast alert ke dashboard |

---

## Quick Start (Development Lokal)

Perintah di bawah untuk **Windows PowerShell**, dijalankan dari **root repo**, dan sudah
diuji pada clone baru.

> Pakai branch **`main`** (bawaan saat clone) kalau ingin menjalankan sistemnya. Branch
> `integration` dan `frontend` tertinggal dari `main`, dan branch `backend` hanya memuat
> sisi backend dengan frontend versi lama.

### Yang harus terpasang lebih dulu

| Kebutuhan | Versi | Cara memastikan |
|---|---|---|
| Python | **3.12** | `py -0p` — harus ada baris `-3.12` |
| Node.js | 18+ | `node --version` |
| Git | — | `git --version` |
| File model | — | tidak ikut repo, tapi mode bawaan mengunduhnya sendiri — lihat [langkah 3](#3-siapkan-file-model) |

> Harus **3.12**. `ultralytics` belum punya wheel untuk 3.13+, pemasangannya akan gagal.

### 1. Clone

```powershell
git clone https://github.com/0Raja0-RA/nursing-home-fall-detection.git
cd nursing-home-fall-detection
```

### 2. Pasang dependensi Python

Virtual environment dibuat di **root repo**, bukan di dalam `backend/` — launcher
mengandalkan letak itu.

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

Unduhannya sekitar 1 GB karena PyTorch ikut terbawa. Tidak perlu `activate`; semua
perintah memanggil `.venv\Scripts\python.exe` langsung.

Pastikan berhasil — tahap ini belum butuh model, kamera, maupun internet:

```powershell
.venv\Scripts\python.exe -m pytest backend\tests -q
```

### 3. Siapkan file model

`git clone` **tidak** memberimu file model, karena bobot `.pt` dikecualikan lewat
`.gitignore`. Mode bawaannya tidak butuh berkas dari tim: **Kerangka tubuh** (mode `pose`)
memakai `yolo11m-pose.pt`, model rilis standar Ultralytics (bukan hasil training kita) dan
model yang berjalan saat pameran. Bila berkasnya belum ada, backend mengunduhnya sendiri
(sekitar 40 MB) saat pertama menyala, dan itu butuh internet. Supaya demo tidak bergantung
pada internet, unduh sekali sekarang ke folder yang dibaca backend:

```powershell
.venv\Scripts\python.exe -c "from ultralytics import YOLO; YOLO('ml/models/fall_detection/weights/yolo11m-pose.pt')"
```

#### Model kedua (opsional): Kotak tubuh

Halaman **Pengaturan** punya pilihan model, ditampilkan sebagai dua kartu: **Kerangka tubuh**
(mode `pose`) dan **Kotak tubuh** (mode `bbox`), masing-masing dengan akibatnya. Mode `bbox`
memakai `best.pt` hasil **EXP-006**. Minta berkasnya ke anggota ML, lalu taruh di:

```
ml\models\fall_detection\weights\best.pt
```

Tanpa berkas itu, mode `bbox` memakai bobot COCO `yolo11n.pt` sebagai pengganti, yang tidak
membaca postur. Mode bawaan tidak terpengaruh.

Periksa file yang kamu terima — bobot COCO bawaan YOLO (`yolo11n.pt`) berukuran mirip dan
mudah tertukar, dan kalau tertukar kelasnya kacau tanpa pesan error:

```powershell
.venv\Scripts\python.exe -c "from ultralytics import YOLO; print(YOLO('ml/models/fall_detection/weights/best.pt').names)"
```

| Yang muncul | Artinya |
|---|---|
| `{0: 'normal', 1: 'transitional', 2: 'lying_on_ground'}` | Benar |
| 80 kelas berisi `person`, `car`, dst. | **Salah** — itu bobot COCO, minta ulang |

Nilai bawaannya mengikuti pameran: kamera diproses paling banyak 10 frame per detik
(`CAMERA_FPS`), dan pesan alarm ke Telegram ditunda 10 detik (`TELEGRAM_TUNDA_DETIK`)
supaya alarm yang jelas salah sempat ditutup dari dashboard. Tanpa GPU, YOLO11m-pose
butuh sekitar 260 ms per frame di laptop tim (Ryzen 7 8845HS), jadi satu kamera terproses
sekitar 4 frame per detik, dan jumlah itu terbagi ke semua kamera yang menyala. Timer
jatuh tetap mengikuti waktu nyata.

Bedanya: mode `bbox` membaca kelas postur langsung dari model custom kita,
sedangkan mode `pose` menghitung postur dari sudut tulang belakang antara titik
tengah bahu dan titik tengah pinggul. Pilihan ini tersimpan di database, jadi
bertahan setelah backend di-restart.

> **Mana yang lebih baik belum terjawab.** Pada dataset kita, mode `bbox` terlihat
> lebih unggul — tapi angka itu tidak bisa dipercaya, karena model itu dilatih
> pada gambar yang sama dan dataset ini cuma punya **12 gambar** berlabel
> `lying_on_ground` dari sekitar 1.500. Justru ketimpangan itu yang menjelaskan
> kenapa model custom sering membaca orang berbaring sebagai `transitional` di
> dunia nyata. Pembanding yang sah adalah pengujian langsung dengan kamera HP —
> dan itulah gunanya pilihan model ini ada di dashboard.

### 4. Buat akun dashboard

Dashboard wajib login, dan akunnya tidak ditulis di kode. Salin contoh pengaturannya:

```powershell
copy backend\.env.example backend\.env
```

Buka `backend\.env`, lalu isi `DEMO_USERNAME` (mis. sebuah email) dan `DEMO_PASSWORD`.
Setiap kali menyala, backend membuat satu akun demo untuk tim dari keduanya; tanpa itu tidak ada yang bisa masuk. Akun dan sandinya tidak ditulis di kode, karena
dashboard pameran bisa dibuka dari internet lewat tunnel. Semua API, video kamera, dan
WebSocket wajib login. Pengunjung pameran masuk lewat QR di stand (lihat
[Pameran](#pameran-dashboard-dari-hp-pengunjung)); mereka hanya bisa melihat.

### 5. Jalankan

```powershell
.\run-backend.bat
```

Di terminal lain:

```powershell
.\run-frontend.bat
```

| Alamat | Isi |
|---|---|
| http://localhost:5173 | Dashboard |
| http://localhost:8000/docs | Dokumentasi API interaktif |

Saat pertama dijalankan, satu kamera dibuat otomatis dari `CAMERA_SOURCE` di
`run-backend.bat` (bawaannya `0`, webcam laptop). Selanjutnya kamera diatur dari
dashboard — lihat [Mengelola Kamera](#mengelola-kamera). Masuk dengan akun dari langkah 4.

> Buka dashboard dan backend lewat **nama host yang sama**. Sesi disimpan di cookie,
> dan cookie `localhost` tidak terkirim ke `127.0.0.1`. Dashboard di
> `http://localhost:5173` otomatis memanggil backend di `http://localhost:8000`; dari HP
> di jaringan yang sama, `http://IP-LAPTOP:5173` memanggil `http://IP-LAPTOP:8000`
> (backend harus dijalankan dengan `HOST=0.0.0.0`).

### 6. (Opsional) Notifikasi Telegram

Tanpa langkah ini sistem tetap berjalan penuh; hanya notifikasi ke HP yang tidak dikirim.

Di `backend\.env` yang sama dari langkah 4, isi `TELEGRAM_BOT_TOKEN` dengan token dari [@BotFather](https://t.me/BotFather), lalu
ambil `chat_id` tujuannya:

```powershell
.venv\Scripts\python.exe tools\get_chat_id.py
.venv\Scripts\python.exe tools\get_chat_id.py --simpan <chat_id>
```

Jalankan ulang backend, masuk ke dashboard, lalu uji lewat **Pengaturan → Telegram →
Kirim pesan uji**.

Saat ada alarm, grup menerima satu pesan per insiden: nama ruang, lama terbaca
berbaring, jam, dan foto kejadian yang **diburamkan** (bisa diganti di **Pengaturan →
Privasi**). Pesannya membawa tombol **Saya ke sana** dan **Alarm palsu**; begitu ada yang
menekan, di Telegram atau di dashboard, pesan yang sama disunting supaya seluruh grup
melihat siapa yang menuju lokasi. Bila belum ada yang menekan **Saya ke sana** setelah
beberapa menit (bawaan 2, diatur di **Pengaturan**), grup menerima pengingat sebagai
balasan ke pesan alarm, paling banyak tiga kali. Latihan tidak dikirim ke grup kecuali
dinyalakan di Pengaturan, dan grup juga dikabari bila kamera terputus lebih dari 30 detik
atau dijeda lewat Mode perawatan.

Kegagalan kirim tidak membatalkan alert: statusnya tercatat (`telegram_status: gagal`)
dan bisa dikirim ulang dari detail insiden di Riwayat Insiden.

Tombol **Buka dashboard** di pesan hanya muncul kalau `DASHBOARD_URL` diisi di
`backend/.env` dengan alamat yang bisa dibuka dari HP perawat.

**QR grup untuk HP penerima alarm.** Isi `TELEGRAM_LINK_GRUP` di `backend/.env` dengan tautan
undangan grup itu (bentuknya `https://t.me/+…`). Dialog **Daftar Kamera → Sambungkan HP** lalu
menampilkan QR-nya di langkah **3. Terima alarm di Telegram**: HP yang memindainya diajak masuk
grup. Tautannya harus menuju grup yang sama dengan `TELEGRAM_CHAT_ID`. Siapa pun yang memegang
tautan itu bisa masuk grup, jadi jangan menulisnya di kode, dokumen yang ikut git, foto, atau
video, dan pilih tautan yang butuh persetujuan admin bila QR-nya dilihat orang di luar tim.

**Menjalankan di laptop lain** (misalnya penguji menjalankan repo sendiri): buat bot dan grup
sendiri, jangan meminjam token tim. Satu token bot hanya bisa dilayani satu backend yang
menyala; backend kedua menerima `409` dari Telegram, sehingga tombol di pesan dari salah satu
backend tidak bekerja. Memakai `TELEGRAM_CHAT_ID` tim juga berarti foto kejadian dari laptop
itu masuk ke grup tim. Tanpa Telegram, alarm tetap tampil dan berbunyi di dashboard.

### 7. (Opsional) Training ulang model

```powershell
.venv\Scripts\python.exe ml\training\train.py --config ml\training\config.yaml
```

Perlu dataset format YOLO di `ml/data/processed/`. Hasilnya tersimpan di lokasi yang sama
dengan yang dicari backend, jadi tidak perlu menyalin apa pun. File `.pt` tidak ikut
ter-commit; kirimkan langsung ke anggota tim lain kalau perlu.

> `ml/data/processed/data.yaml` sengaja memakai `path:` kosong supaya berfungsi di
> komputer siapa pun. **Jangan mengisinya dengan path absolut** — berkas itu akan rusak
> untuk semua orang selain pengisinya.

---


## Pameran (dashboard dari HP pengunjung)

Jalankan `run-pameran.bat`. Launcher ini membangun dashboard, membuka Cloudflare quick tunnel,
menyalakan backend dengan token pengunjung baru, lalu menampilkan QR untuk pengunjung. Dashboard
disajikan oleh backend sendiri, bukan oleh Vercel, supaya cookie login ikut terkirim. Persiapan dan
alasannya ada di [docs/deploy-pameran.md](docs/deploy-pameran.md).

---


## Docker

Satu container berisi backend dan dashboard hasil build, sama seperti mode pameran, jadi
dashboard dan API berada di satu alamat.

1. Salin `deployment/.env.example` menjadi `deployment/.env`, lalu isi `DEMO_USERNAME` dan
   `DEMO_PASSWORD`. Akun ini dibuat otomatis saat backend menyala.
2. Siapkan sumber kamera. Webcam laptop tidak bisa dibuka dari dalam Docker di Windows, jadi
   pilih salah satu:
   - taruh video di `deployment/video/` dan isi `CAMERA_SOURCE=/app/video/<nama>.mp4`;
   - pakai kamera HP lewat aplikasi IP Webcam: `CAMERA_SOURCE=http://<ip-hp>:8080/video`;
   - setelah container menyala, sambungkan HP atau webcam laptop lewat browser dari
     **Daftar Kamera → Sambungkan HP** (lihat [HP sebagai kamera lewat QR](#hp-sebagai-kamera-lewat-qr)).
     Isi dulu `ALAMAT_HP=<IP-laptop>:8443` di `deployment/.env`, karena container tidak bisa
     membaca IP laptop. Untuk webcam laptop, pakai tautan **Pakai webcam laptop ini lewat
     browser** di bagian "QR tidak terbuka di HP?" dialog itu.
3. Jalankan:

   ```bash
   cd deployment
   docker compose up --build
   ```

4. Buka http://localhost:8000 untuk dashboard, dan http://localhost:8000/docs untuk
   dokumentasi API.

Catatan:
- Image memakai PyTorch versi CPU, tanpa GPU, dan berukuran sekitar 2,8 GB. Build pertama
  mengunduh Node, Python, dan PyTorch, jadi butuh internet; di koneksi lambat bisa sekitar
  30 menit. Build berikutnya memakai cache dan jauh lebih cepat.
- Bobot model dibaca dari `ml/models` (langkah 3 Quick Start). Bila `yolo11m-pose.pt` tidak
  ada, Ultralytics mengunduh model pose resmi saat frame pertama.
- Database, foto kejadian, dan klip tersimpan di volume `falldetect-data`.
  `docker compose down` mematikan container tanpa menghapus data; tambahkan `-v` untuk ikut
  menghapus data.

---

## API Endpoints

Semua endpoint wajib login, kecuali health check, `/api/auth/status`, `/api/auth/login`,
`/api/auth/pengunjung`, `/api/auth/logout`, serta halaman `/sambung` dan `/api/hp/*` yang dipakai
HP kamera dengan kode QR atau rahasia HP-nya. Pengunjung hanya boleh memakai GET. Rincian parameter dan contoh jawaban ada di
[docs/api.md](docs/api.md).

| Method | Endpoint                     | Description                                        |
| ------ | ---------------------------- | -------------------------------------------------- |
| GET    | `/api/health`                | Health check                                        |
| GET    | `/api/auth/status`           | Ada akun atau belum, dan akses pengunjung aktif     |
| POST   | `/api/auth/pengunjung`       | Tukar token QR dengan sesi lihat-saja (12 jam)      |
| POST   | `/api/auth/login`            | Masuk; sesi disimpan di cookie HttpOnly             |
| POST   | `/api/auth/logout`           | Keluar dari perangkat ini                           |
| GET    | `/api/auth/me`               | Akun yang sedang masuk                              |
| PUT    | `/api/auth/password`         | Ganti kata sandi sendiri                            |
| GET    | `/api/users/`                | Daftar akun (pengelola; belum dipakai dashboard)    |
| POST   | `/api/users/`                | Tambah akun (pengelola)                             |
| PATCH  | `/api/users/{id}`            | Ubah, nonaktifkan, atau atur ulang sandi (pengelola) |
| GET    | `/api/alerts/`               | Daftar alert, dengan filter antrean                 |
| GET    | `/api/alerts/ringkasan`      | Jumlah per kelompok untuk tab dan lencana           |
| GET    | `/api/alerts/ekspor`         | Unduh CSV insiden sesuai filter (akun tim)          |
| GET    | `/api/alerts/metrik`         | Kartu angka untuk rentang waktu, tanpa latihan      |
| GET    | `/api/alerts/count`          | Hitung total alert                                  |
| GET    | `/api/alerts/{id}`           | Detail satu alert                                   |
| GET    | `/api/alerts/{id}/snapshot`  | Foto kejadian                                       |
| GET    | `/api/alerts/{id}/klip`      | Klip sebelum dan sesudah kejadian                   |
| PUT    | `/api/alerts/{id}/claim`     | "Saya ke sana"                                      |
| PUT    | `/api/alerts/{id}/ack`       | "Tandai Ditangani", dengan putusan dan catatan      |
| PUT    | `/api/alerts/{id}/verdict`   | Isi atau ubah putusan belakangan                    |
| PUT    | `/api/alerts/{id}/note`      | Tambah atau ubah catatan perawat                    |
| POST   | `/api/alerts/{id}/telegram`  | Kirim ulang pesan Telegram yang gagal               |
| GET    | `/api/cameras/`              | Daftar kamera + status runtime-nya                  |
| POST   | `/api/cameras/`              | Daftarkan kamera baru (sumber divalidasi dulu)      |
| GET    | `/api/cameras/{id}`          | Satu kamera                                         |
| PATCH  | `/api/cameras/{id}`          | Ubah nama/sumber/rotasi/enabled, pipeline restart   |
| DELETE | `/api/cameras/{id}`          | Matikan dan hapus kamera                            |
| GET    | `/api/cameras/{id}/stream`   | Video MJPEG dengan bounding box tergambar           |
| POST   | `/api/cameras/{id}/buka-asli` | Video asli 15 detik saat alarm (kamera berprivasi) |
| POST   | `/api/cameras/tes`           | Tes alamat kamera dengan pratinjau sebelum disimpan |
| GET    | `/api/cameras/{id}/diagnostik` | Deteksi mentah, waktu inferensi, laju (Uji Kamera) |
| POST   | `/api/cameras/{id}/uji`      | Mode uji: alarm kamera ini dicatat sebagai latihan  |
| GET    | `/api/cameras/{id}/snapshot` | Satu gambar terakhir, untuk gambar mini             |
| GET    | `/api/cameras/devices`       | Kamera lokal (webcam, Iriun) beserta namanya        |
| POST   | `/api/cameras/scan`          | Pindai subnet lokal untuk mencari kamera IP         |
| POST   | `/api/sambung/kode`          | Kode dan QR untuk menyambungkan HP sebagai kamera   |
| GET    | `/api/sambung/perangkat`     | HP terdaftar, tersambung atau tidak, dan kameranya  |
| GET    | `/api/sambung/perangkat/{id}/gambar` | Gambar terakhir HP, untuk pratinjau        |
| DELETE | `/api/sambung/perangkat/{id}` | Lupakan HP yang tidak dipakai kamera               |
| GET    | `/api/sambung/telegram`      | QR undangan grup Telegram dari `TELEGRAM_LINK_GRUP` |
| POST   | `/api/hp/daftar`, `bingkai`, `nama`, `putus` | Untuk halaman `/sambung` di HP, tanpa login |
| GET    | `/api/settings/`             | Konfigurasi aktif + daftar model yang tersedia      |
| PUT    | `/api/settings/threshold`    | Update threshold durasi (disimpan, diteruskan ke kamera) |
| PUT    | `/api/settings/mode`         | Ganti model detektor (`bbox` / `pose`)              |
| PUT    | `/api/settings/telegram`     | Foto Telegram, kirim latihan, kabar kamera putus    |
| PUT    | `/api/settings/eskalasi`     | Menit tanpa respons sebelum alarm dieskalasi        |
| GET    | `/api/settings/pratinjau-ambang` | Episode berbaring dinilai ulang dengan ambang lain |
| PUT    | `/api/settings/shift`        | Pola shift: 3 shift (07, 14, 21) atau 2 (07, 19)    |
| GET    | `/api/ringkasan-shift/`      | Ringkasan shift untuk serah terima (`geser=-1`)     |
| POST   | `/api/ringkasan-shift/dibaca` | Tandai ringkasan shift yang selesai sudah dibaca   |
| POST   | `/api/cameras/{id}/simulate-fall` | Paksa simulasi jatuh (untuk demo)              |
| POST   | `/api/cameras/{id}/jeda`     | Mode perawatan: jeda atau perpanjang `{menit}`      |
| DELETE | `/api/cameras/{id}/jeda`     | Hentikan Mode perawatan lebih awal                  |
| POST   | `/api/settings/test-telegram`| Kirim notifikasi uji ke Telegram                    |
| WS     | `/ws`                        | WebSocket live updates                              |

Dokumentasi interaktif tersedia di `http://localhost:8000/docs` saat server berjalan.
Jalankan `POST /api/auth/login` di halaman itu dulu; endpoint lain di halaman yang sama
lalu ikut memakai sesinya.

### Kapan tiap endpoint dipanggil

Tabel di atas mengelompokkan endpoint per router. Animasi di bawah menyusunnya ulang
mengikuti **urutan pemakaian dashboard** — dari halaman dibuka, mendaftarkan kamera,
menonton stream, sampai menindaklanjuti alert — sehingga terlihat endpoint mana memanggil
apa dan respons gagal apa saja yang mungkin muncul.

![Animasi alur endpoint API mengikuti urutan pemakaian dashboard](docs/assets/flow-api.gif)

---

## Mengelola Kamera

Daftar kamera disimpan di database, **bukan** di environment variable, dan diatur lewat
halaman **Daftar Kamera** di dashboard. Alasannya praktis: alamat IP kamera HP berubah
setiap kali berpindah jaringan WiFi, dan mengubahnya tidak boleh berarti menyunting kode
lalu me-restart server.

| Jenis sumber | Nilai | Catatan |
| --- | --- | --- |
| Webcam laptop | `0` | |
| Iriun (kamera HP sebagai webcam) | `1`, `2`, `3`, `4` | tekan **Cari kamera** untuk melihat namanya |
| IP Webcam (Android) | `http://IP-HP:8080/video` | jangan lupa `/video` di belakang |
| RTSP / CCTV | `rtsp://IP:554/...` | |
| File video | path ke `.mp4` | untuk uji ulang yang bisa diulang persis |
| HP lewat QR, tanpa aplikasi | `perangkat:hp-xxxxxx` | dibuat oleh **Sambungkan HP**, lihat di bawah |

Hal yang perlu diketahui:

- **Sumber divalidasi sebelum disimpan.** Alamat yang tidak bisa dihubungi, atau yang
  mengembalikan halaman web alih-alih aliran video, ditolak berikut alasannya.
- **Rotasi diatur per kamera**, bukan global — kamera HP sering butuh 90°, webcam tidak.
  Tombolnya ada di panel **Atur** tiap kamera, tepat di bawah pratinjau. Rotasi yang salah
  membuat orang yang berdiri terbaca berbaring dan memicu alarm palsu.
- **Kata sandi kamera** diisi di kolom terpisah dan tidak pernah ditampilkan lagi: API
  mengembalikan alamatnya dengan sandi tersamar (`rtsp://admin:***@...`).
- **Tombol Cari kamera** mencari dua-duanya sekaligus: perangkat lokal dan perangkat di
  subnet jaringan, lalu alamatnya tinggal diklik.
- **Batas 4 kamera** (`MAX_CAMERAS`). Inference berjalan di CPU, jadi tiap kamera menambah
  beban secara linear.
- `CAMERA_SOURCE` di `run-backend.bat` hanya dipakai untuk membuat kamera **pertama** saat
  database masih kosong. Setelah itu diabaikan.

### HP sebagai kamera lewat QR

HP di Wi-Fi yang sama bisa menjadi kamera lewat browsernya, tanpa aplikasi. Setiap HP
menulis namanya sendiri, jadi di laptop terlihat jelas mana HP Anda dan mana HP orang lain.

1. Di **Daftar Kamera**, tekan **Sambungkan HP**. Dialog menampilkan QR yang berganti sendiri
   tiap 10 menit.
2. Pindai QR itu dengan kamera HP. Halaman di HP meminta nama HP (misalnya "HP Bu Rina");
   nama itulah yang tampil di laptop.
3. Tekan **Mulai kamera** di HP, lalu izinkan kamera.
4. Di laptop, HP itu muncul di bagian **Pilih HP Anda** dengan nama, jenis HP, dan gambar
   kecilnya. Tekan **Pakai sebagai kamera** pada HP Anda. Kameranya langsung masuk Daftar
   Kamera dengan video utuh (ubah lewat **Atur**), lalu alarm, riwayat, dan Telegram
   berjalan seperti kamera lain.
5. Bila `TELEGRAM_LINK_GRUP` diisi (lihat [langkah Telegram](#6-opsional-notifikasi-telegram)),
   dialog yang sama menampilkan QR grup Telegram di **Terima alarm di Telegram**. Pindai dengan
   HP yang ingin menerima alarm. QR ini tidak berganti.

Yang perlu diketahui:

- **Peringatan sertifikat.** Browser hanya mau membuka kamera di alamat https, jadi backend
  menyalakan pendengar https kedua di port 8443 dengan sertifikat buatan laptop itu sendiri
  (disimpan di `backend/tls/`, tidak ikut git). HP memperingatkan sekali: di Chrome pilih
  **Lanjutan**, lalu lanjutkan ke alamat itu; di Safari pilih **Tampilkan Detail**, lalu
  kunjungi situs web ini. Pendengar ini hanya melayani halaman HP (`/sambung` dan
  `/api/hp/*`), bukan dashboard.
- **Izin firewall.** Saat backend pertama menyala, Windows bisa menanyakan izin jaringan untuk
  Python. Izinkan, termasuk jaringan publik bila Wi-Fi rumah tercatat sebagai publik.
- **Wi-Fi kampus atau kantor** sering memblokir sambungan antarperangkat. Nyalakan hotspot di
  HP, sambungkan laptop ke hotspot itu, lalu buat QR baru.
- **Layar HP harus tetap menyala** dengan halaman itu terbuka; HP yang terkunci berhenti
  mengirim gambar dan kameranya terbaca Terputus. Sambungkan HP ke charger.
- **IP laptop berganti** (misalnya pindah jaringan): HP harus memindai QR baru dan tercatat
  sebagai HP baru, yang perlu dipilih lagi dengan **Pakai sebagai kamera**.
- Pengaturan di `backend/.env`, semuanya opsional: `HP_HTTPS_PORT` (bawaan 8443; `0`
  mematikan pendengar https), `ALAMAT_HP` (alamat untuk QR bila IP yang terbaca salah),
  `HP_FPS` (6 gambar per detik), `HP_MAKS` (6 HP terdaftar), `HP_KODE_MENIT` (10).

**HP lewat kabel USB.** Halaman QR butuh jaringan yang sama. Untuk kabel USB, HP harus
tampil sebagai webcam di Windows, lalu dipilih lewat **Cari kamera** seperti webcam biasa
(sumber `1`, `2`, ...):

- sebagian HP Android 14 ke atas (misalnya Pixel) punya mode USB **Webcam** bawaan: sambungkan
  kabel, buka notifikasi USB di HP, lalu pilih Webcam;
- HP lain memakai aplikasi seperti Iriun atau DroidCam, yang terpasang di HP dan di laptop dan
  bisa tersambung lewat kabel.

---

## State Machine

![Diagram state machine: MONITORING, POSSIBLE_FALL, CONFIRMED_FALL, dan UNKNOWN beserta syarat tiap perpindahannya](docs/assets/state-machine.png)

| State | Arti |
| --- | --- |
| `MONITORING` | Normal, tidak ada indikasi jatuh |
| `POSSIBLE_FALL` | Postur pemicu terdeteksi, timer berjalan |
| `CONFIRMED_FALL` | Durasi melewati ambang → simpan alert, siarkan ke dashboard, kirim Telegram |
| `UNKNOWN` | Kamera tidak mengirim gambar |

Pipeline tidak hanya mengenal "jatuh" dan "tidak jatuh". Setiap frame diterjemahkan jadi
salah satu observasi berikut, dan perbedaannya penting:

| Observasi | Kapan | Perlakuan terhadap timer |
| --- | --- | --- |
| `TRIGGER_POSTURE` | postur ada di `TRIGGER_CLASSES`, confidence ≥ ambang | maju |
| `NON_TRIGGER_POSTURE` | postur lain, confidence ≥ ambang | mundur ke nol, setelah debounce |
| `UNCERTAIN` | ada deteksi tapi confidence di bawah ambang | berhenti di tempat |
| `PERSON_LOST` | model tidak menemukan siapa pun | bertahan selama grace period |
| `OFFLINE` | kamera tidak mengirim frame | state jadi `UNKNOWN` |

Dua di antaranya menjawab kasus yang justru paling berbahaya. **Orang hilang dari deteksi
bukan berarti orang itu sudah bangun** — lansia yang tergeletak lalu tertutup selimut atau
kursi akan membuat detektor kehilangan dia, dan tanpa grace period timernya kembali ke nol
tepat di saat paling gawat. Begitu pula deteksi ragu-ragu: ia tidak boleh dihitung sebagai
"aman".

Pengaturan yang relevan (semuanya bisa ditimpa lewat environment):

| Setting | Bawaan | Arti |
| --- | --- | --- |
| `TRIGGER_CLASSES` | `["lying_on_ground"]` | postur yang menjalankan timer |
| `FALL_DURATION_THRESHOLD` | `10.0` detik | ambang `CONFIRMED_FALL` |
| `POSSIBLE_FALL_THRESHOLD` | `2.0` detik | ambang masuk `POSSIBLE_FALL` |
| `DEBOUNCE_FRAMES` | `5` | frame berturut-turut sebelum timer direset |
| `GRACE_PERIOD_SEC` | `3.0` | berapa lama timer bertahan saat orang hilang dari deteksi |
| `ALERT_COOLDOWN_SEC` | `60.0` | jeda minimal antar alert untuk satu kamera |
| `CONFIDENCE_THRESHOLD` | `0.5` | ambang deteksi dianggap meyakinkan |
| `MAX_CAMERAS` | `4` | batas jumlah kamera terdaftar |

---

## 📝 License

[MIT](LICENSE)
