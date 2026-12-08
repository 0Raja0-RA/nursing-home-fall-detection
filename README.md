<p align="center">
  <img src="frontend/public/favicon.svg" width="88" alt="Logo FallDetect">
</p>

<h1 align="center">FallDetect</h1>

<p align="center">
  <b>Pemantauan jatuh real-time untuk panti jompo.</b><br>
  Kamera membaca posisi tubuh penghuni. Saat seseorang terbaca jatuh, dashboard dan grup Telegram perawat langsung diberi tahu.
</p>

<p align="center">
  <a href="#coba-langsung">Coba langsung</a> ·
  <a href="#tautan">Tautan</a> ·
  <a href="#menjalankan">Menjalankan</a> ·
  <a href="#fitur">Fitur</a> ·
  <a href="#cara-kerja">Cara kerja</a> ·
  <a href="#detail-teknis">Detail teknis</a>
</p>

![Dashboard FallDetect saat alarm: pita merah "Kemungkinan jatuh, Kamera Utama" dengan tombol Saya ke sana, dan video kamera yang membaca orang sedang jatuh](docs/assets/dashboard.png)

Model YOLO11-pose membaca kerangka tubuh setiap orang di kamera. Bila seseorang terbaca berbaring di
lantai melewati batas waktu, sistem membunyikan alarm di dashboard, mengirim pesan ke grup Telegram
perawat, dan mencatat insidennya sampai ada yang menangani.

Ini prototipe proyek mahasiswa, bukan alat kesehatan bersertifikat. Sistem bisa melewatkan kejadian
dan bisa memberi alarm palsu, jadi tidak menggantikan pengawasan perawat.

## Fitur

- **Deteksi jatuh real-time.** Kerangka tubuh dibaca dari video; alarm berbunyi bila seseorang
  terbaca berbaring melewati batas waktu yang bisa diatur.
- **Alarm yang sulit terlewat.** Pita merah dan bunyi berulang di dashboard sampai ada yang merespons,
  ditambah pesan ke grup Telegram dengan foto kejadian.
- **Alur penanganan.** Perawat menekan **Saya ke sana**, lalu **Tandai ditangani** dengan putusan:
  jatuh sungguhan atau alarm palsu. Bila belum ada yang merespons, grup diingatkan lagi.
- **Banyak jenis kamera.** Webcam laptop, HP lewat QR tanpa aplikasi, kamera IP atau CCTV, dan berkas
  video, sampai empat kamera.
- **Riwayat insiden.** Antrean yang perlu ditindaklanjuti, angka 30 hari terakhir, foto dan klip
  kejadian, ringkasan per shift, dan unduhan CSV.
- **Privasi per kamera.** Video tampil utuh, diburamkan, atau hanya kerangka tubuh. Foto di Telegram
  bawaannya utuh tetapi tertutup sampai diketuk, dan bisa diganti buram atau tanpa foto.
- **Mode latihan.** Menjalankan alur alarm sungguhan di satu kamera tanpa ikut dihitung sebagai
  insiden.
- **Layar dinding dan akses pengunjung.** Tampilan penuh untuk monitor ruang perawat, dan QR
  lihat-saja untuk pengunjung.

## Coba langsung

Dashboard daring berjalan di Hugging Face Space, dengan kode dari cabang `main` repo ini:
**[yonobengkel-fall-detect.hf.space](https://yonobengkel-fall-detect.hf.space)**.
Akunnya tidak dipublikasikan; penguji mendapatkannya bersama petunjuk di folder pengumpulan.

Masuklah lewat alamat itu, bukan lewat halaman Space di huggingface.co. Halaman itu memuat
dashboard di dalam bingkai situs lain, dan browser tidak menyimpan cookie login di sana, sehingga
Anda langsung keluar lagi setelah masuk.

Space gratis di Hugging Face tidur bila tidak dikunjungi selama 48 jam, dan menyala lagi saat
dikunjungi. Bila alamat di atas belum terbuka, buka
[halaman Space-nya](https://huggingface.co/spaces/YonoBengkel/fall-detect), tunggu sampai
aplikasinya tampil, lalu kembali ke alamat di atas untuk masuk.

## Tautan

| | |
|---|---|
| Kode sumber | [github.com/0Raja0-RA/nursing-home-fall-detection](https://github.com/0Raja0-RA/nursing-home-fall-detection), cabang `main` |
| Aplikasi terdeploy | [yonobengkel-fall-detect.hf.space](https://yonobengkel-fall-detect.hf.space) |
| Halaman Space | [huggingface.co/spaces/YonoBengkel/fall-detect](https://huggingface.co/spaces/YonoBengkel/fall-detect) |
| Docker Hub | Tidak ada. Image dibangun dari `deployment/Dockerfile`; lihat [Docker](#docker). |

## Menjalankan

Butuh Windows, [Python 3.12](https://www.python.org/downloads/), [Node.js 18+](https://nodejs.org),
Git, dan internet saat pertama memasang (unduhannya sekitar 1 GB).

```powershell
git clone https://github.com/0Raja0-RA/nursing-home-fall-detection.git
cd nursing-home-fall-detection
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
copy backend\.env.example backend\.env
```

Buka `backend\.env`, lalu isi `DEMO_USERNAME` dan `DEMO_PASSWORD`. Keduanya menjadi akun untuk masuk
ke dashboard.

```powershell
.\run-backend.bat
```

Di terminal kedua:

```powershell
.\run-frontend.bat
```

Buka **http://localhost:5173**, lalu masuk. Webcam laptop langsung menjadi kamera pertama. Untuk
melihat alarm tanpa harus jatuh, tekan **Mode latihan** di halaman Pemantauan.

> Harus Python **3.12**, karena `ultralytics` belum punya wheel untuk 3.13 ke atas. Saat backend
> pertama menyala, model pose (sekitar 40 MB) diunduh otomatis. Notifikasi Telegram opsional; caranya
> di [Notifikasi Telegram](#notifikasi-telegram).

## Cara kerja

![Arsitektur sistem: kamera, camera service, inference service, state machine, alert service, lalu database, WebSocket, dan Telegram](docs/assets/architecture.png)

Kamera mengirim video ke backend. YOLO11 membaca postur tiap orang per frame (normal, transisi, atau
berbaring). State machine menghitung berapa lama seseorang berbaring, dan bila melewati ambang, alert
disimpan, ditampilkan di dashboard, dan dikirim ke Telegram.

![Animasi alur deteksi jatuh, dari kamera merekam sampai perawat menerima alarm](docs/assets/flow-detection.gif)

Rinciannya ada di [docs/architecture.md](docs/architecture.md).

---

## Detail teknis

Bagian di bawah untuk yang ingin memasang lebih jauh, menjalankannya di Docker, atau membaca kodenya.

### Struktur proyek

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

Pakai branch **`main`** (bawaan saat clone). Branch `integration` dan `frontend` tertinggal dari
`main`, dan branch `backend` hanya memuat sisi backend dengan frontend versi lama.

### Tes

Tes backend tidak butuh model, kamera, maupun internet:

```powershell
.venv\Scripts\python.exe -m pytest backend\tests -q
```

### Model

Bobot `.pt` tidak ikut `git clone`, karena dikecualikan lewat `.gitignore`. Model bawaannya,
**Kerangka tubuh · YOLO11m-pose** (`yolo11m-pose.pt`), adalah rilis standar Ultralytics, bukan hasil
training kita, dan model yang berjalan saat pameran. Bila berkasnya belum ada, backend mengunduhnya
sendiri saat pertama menyala. Supaya demo tidak bergantung pada internet, unduh sekali ke folder yang
dibaca backend:

```powershell
.venv\Scripts\python.exe -c "from ultralytics import YOLO; YOLO('ml/models/fall_detection/weights/yolo11m-pose.pt')"
```

**Model lain.** Halaman **Pengaturan** punya pilihan **Model deteksi** yang berisi setiap berkas `.pt`
di `ml\models\fall_detection\weights\`. Semuanya dimuat di latar saat backend menyala, dan jenisnya
dikenali dari isi berkas:

| Isi berkas | Tampil sebagai |
|---|---|
| Model pose dengan 17 titik sendi | **Kerangka tubuh**: postur dihitung dari sudut tulang belakang antara titik tengah bahu dan titik tengah pinggul |
| Model deteksi dengan tepat tiga kelas `normal`, `transitional`, `lying_on_ground` | **Kotak tubuh**: kelas postur dibaca langsung dari model |
| Lainnya, misalnya bobot COCO 80 kelas | Tampil dengan alasannya, tetapi tidak bisa dipilih |

Dua bobot tim tidak ikut repo: `best.pt` (**Kotak tubuh · EXP-006**) dan
`yolo11n-pose-raja-exp0017.pt` (**Kerangka tubuh · EXP-0017**). Penguji mendapatkannya di folder
pengumpulan. Taruh keduanya di folder di atas, lalu jalankan ulang backend.

Hanya YOLO11m-pose yang diunduh otomatis, dan tidak ada model pengganti. Bila model terpilih tidak
ada atau gagal dimuat, deteksi di semua kamera berhenti: video tetap tampil, lencana kamera menulis
alasannya (misalnya **Model tidak ditemukan**), Pengaturan menampilkan rinciannya, dan Mode latihan
ditolak sampai model lain dipilih.

Satu pilihan berlaku untuk semua kamera, dan tersimpan di database, jadi bertahan setelah backend
di-restart. Database lama yang menyimpan `pose` atau `bbox` tetap terbaca: `pose` menunjuk
`yolo11m-pose.pt`, dan `bbox` menunjuk `best.pt`. Setiap alarm mencatat model yang dipakai.

> **Mana yang lebih baik belum terjawab.** Pada dataset kita, Kotak tubuh (EXP-006) terlihat lebih unggul —
> tapi angka itu tidak bisa dipercaya, karena model itu dilatih pada gambar yang sama dan dataset ini
> cuma punya **12 gambar** berlabel `lying_on_ground` dari sekitar 1.500. Justru ketimpangan itu yang
> menjelaskan kenapa model custom sering membaca orang berbaring sebagai `transitional` di dunia
> nyata. Pembanding yang sah adalah pengujian langsung dengan kamera HP — dan itulah gunanya pilihan
> model ini ada di dashboard.

Nilai bawaannya mengikuti pameran: kamera diproses paling banyak 10 frame per detik (`CAMERA_FPS`),
dan pesan alarm ke Telegram ditunda 10 detik (`TELEGRAM_TUNDA_DETIK`) supaya alarm yang jelas salah
sempat ditutup dari dashboard. Tanpa GPU, YOLO11m-pose butuh sekitar 260 ms per frame di laptop tim
(Ryzen 7 8845HS), jadi satu kamera terproses sekitar 4 frame per detik, dan jumlah itu terbagi ke
semua kamera yang menyala. Timer jatuh tetap mengikuti waktu nyata.

### Akun dan alamat

Setiap kali menyala, backend membuat satu akun demo untuk tim dari `DEMO_USERNAME` dan `DEMO_PASSWORD`
di `backend\.env`; tanpa itu tidak ada yang bisa masuk. Akun dan sandinya tidak ditulis di kode,
karena dashboard pameran bisa dibuka dari internet lewat tunnel. Semua API, video kamera, dan
WebSocket wajib login. Pengunjung pameran masuk lewat QR di stand (lihat
[Pameran](#pameran-dashboard-dari-hp-pengunjung)); mereka hanya bisa melihat.

| Alamat | Isi |
|---|---|
| http://localhost:5173 | Dashboard |
| http://localhost:8000/docs | Dokumentasi API interaktif |

> Buka dashboard dan backend lewat **nama host yang sama**. Sesi disimpan di cookie, dan cookie
> `localhost` tidak terkirim ke `127.0.0.1`. Dashboard di `http://localhost:5173` otomatis memanggil
> backend di `http://localhost:8000`; dari HP di jaringan yang sama, `http://IP-LAPTOP:5173` memanggil
> `http://IP-LAPTOP:8000` (backend harus dijalankan dengan `HOST=0.0.0.0`).

Saat pertama dijalankan, satu kamera dibuat otomatis dari `CAMERA_SOURCE` di `run-backend.bat`
(bawaannya `0`, webcam laptop). Bila `CAMERA_SOURCE` dikosongkan, backend mulai tanpa kamera,
misalnya di server tanpa webcam. Selanjutnya kamera diatur dari dashboard — lihat
[Mengelola Kamera](#mengelola-kamera).

### Notifikasi Telegram

Tanpa langkah ini sistem tetap berjalan penuh; hanya notifikasi ke HP yang tidak dikirim.

Di `backend\.env`, isi `TELEGRAM_BOT_TOKEN` dengan token dari [@BotFather](https://t.me/BotFather),
lalu ambil `chat_id` tujuannya:

```powershell
.venv\Scripts\python.exe tools\get_chat_id.py
.venv\Scripts\python.exe tools\get_chat_id.py --simpan <chat_id>
```

Jalankan ulang backend, masuk ke dashboard, lalu uji lewat **Pengaturan → Telegram → Kirim pesan
uji**.

Saat ada alarm, grup menerima satu pesan per insiden: nama ruang, lama terbaca berbaring, jam, dan
foto kejadian yang utuh tetapi **tertutup sampai diketuk** (bisa diganti buram atau tanpa foto di
**Pengaturan → Privasi**). Pesannya membawa tombol **Saya ke sana** dan **Alarm palsu**; begitu ada
yang menekan, di Telegram atau di dashboard, pesan yang sama disunting supaya seluruh grup melihat
siapa yang menuju lokasi. Bila belum ada yang menekan
**Saya ke sana** setelah beberapa menit (bawaan 2, diatur di **Pengaturan**), grup menerima pengingat
sebagai balasan ke pesan alarm, paling banyak tiga kali. Latihan tidak dikirim ke grup kecuali
dinyalakan di Pengaturan, dan grup juga dikabari bila kamera terputus lebih dari 30 detik atau dijeda
lewat Mode perawatan.

Kegagalan kirim tidak membatalkan alert: statusnya tercatat (`telegram_status: gagal`) dan bisa
dikirim ulang dari detail insiden di Riwayat Insiden.

Tombol **Buka dashboard** di pesan hanya muncul kalau `DASHBOARD_URL` diisi di `backend/.env` dengan
alamat yang bisa dibuka dari HP perawat.

**QR grup untuk HP penerima alarm.** Isi `TELEGRAM_LINK_GRUP` di `backend/.env` dengan tautan undangan
grup itu (bentuknya `https://t.me/+…`). Dialog **Daftar Kamera → Sambungkan HP** lalu menampilkan
QR-nya di langkah **3. Terima alarm di Telegram**: HP yang memindainya diajak masuk grup. Tautannya
harus menuju grup yang sama dengan `TELEGRAM_CHAT_ID`. Siapa pun yang memegang tautan itu bisa masuk
grup, jadi jangan menulisnya di kode, dokumen yang ikut git, foto, atau video, dan pilih tautan yang
butuh persetujuan admin bila QR-nya dilihat orang di luar tim.

**Menjalankan di laptop lain** (misalnya penguji menjalankan repo sendiri): buat bot dan grup sendiri,
jangan meminjam token tim. Satu token bot hanya bisa dilayani satu backend yang menyala; backend kedua
menerima `409` dari Telegram, sehingga tombol di pesan dari salah satu backend tidak bekerja. Memakai
`TELEGRAM_CHAT_ID` tim juga berarti foto kejadian dari laptop itu masuk ke grup tim. Tanpa Telegram,
alarm tetap tampil dan berbunyi di dashboard.

### Mengelola Kamera

Daftar kamera disimpan di database, **bukan** di environment variable, dan diatur lewat halaman
**Daftar Kamera** di dashboard. Alasannya praktis: alamat IP kamera HP berubah setiap kali berpindah
jaringan WiFi, dan mengubahnya tidak boleh berarti menyunting kode lalu me-restart server.

| Jenis sumber | Nilai | Catatan |
| --- | --- | --- |
| Webcam laptop | `0` | |
| Iriun (kamera HP sebagai webcam) | `1`, `2`, `3`, `4` | tekan **Cari kamera** untuk melihat namanya |
| IP Webcam (Android) | `http://IP-HP:8080/video` | jangan lupa `/video` di belakang |
| RTSP / CCTV | `rtsp://IP:554/...` | |
| File video | path ke `.mp4` | untuk uji ulang yang bisa diulang persis |
| HP lewat QR, tanpa aplikasi | `perangkat:hp-xxxxxx` | dibuat oleh **Sambungkan HP**, lihat di bawah |

Hal yang perlu diketahui:

- **Sumber divalidasi sebelum disimpan.** Alamat yang tidak bisa dihubungi, atau yang mengembalikan
  halaman web alih-alih aliran video, ditolak berikut alasannya.
- **Rotasi diatur per kamera**, bukan global — kamera HP sering butuh 90°, webcam tidak. Tombolnya ada
  di panel **Atur** tiap kamera, tepat di bawah pratinjau. Rotasi yang salah membuat orang yang berdiri
  terbaca berbaring dan memicu alarm palsu.
- **Kata sandi kamera** diisi di kolom terpisah dan tidak pernah ditampilkan lagi: API mengembalikan
  alamatnya dengan sandi tersamar (`rtsp://admin:***@...`).
- **Tombol Cari kamera** mencari dua-duanya sekaligus: perangkat lokal dan perangkat di subnet
  jaringan, lalu alamatnya tinggal diklik.
- **Batas 4 kamera** (`MAX_CAMERAS`). Inference berjalan di CPU, jadi tiap kamera menambah beban
  secara linear.
- `CAMERA_SOURCE` di `run-backend.bat` hanya dipakai untuk membuat kamera **pertama** saat database
  masih kosong. Setelah itu diabaikan. Nilai kosong berarti tidak ada kamera pertama.

#### HP sebagai kamera lewat QR

HP di Wi-Fi yang sama bisa menjadi kamera lewat browsernya, tanpa aplikasi. Setiap HP menulis namanya
sendiri, jadi di laptop terlihat jelas mana HP Anda dan mana HP orang lain.

1. Di **Daftar Kamera**, tekan **Sambungkan HP**. Dialog menampilkan QR yang berganti sendiri tiap 10
   menit.
2. Pindai QR itu dengan kamera HP. Halaman di HP meminta nama HP (misalnya "HP Bu Rina"); nama itulah
   yang tampil di laptop.
3. Tekan **Mulai kamera** di HP, lalu izinkan kamera.
4. Di laptop, HP itu muncul di bagian **Pilih HP Anda** dengan nama, jenis HP, dan gambar kecilnya.
   Tekan **Pakai sebagai kamera** pada HP Anda. Kameranya langsung masuk Daftar Kamera dengan video
   utuh (ubah lewat **Atur**), lalu alarm, riwayat, dan Telegram berjalan seperti kamera lain.
5. Bila `TELEGRAM_LINK_GRUP` diisi (lihat [Notifikasi Telegram](#notifikasi-telegram)), dialog yang
   sama menampilkan QR grup Telegram di **Terima alarm di Telegram**. Pindai dengan HP yang ingin
   menerima alarm. QR ini tidak berganti.

Yang perlu diketahui:

- **Peringatan sertifikat.** Browser hanya mau membuka kamera di alamat https, jadi backend menyalakan
  pendengar https kedua di port 8443 dengan sertifikat buatan laptop itu sendiri (disimpan di
  `backend/tls/`, tidak ikut git). HP memperingatkan sekali: di Chrome pilih **Lanjutan**, lalu
  lanjutkan ke alamat itu; di Safari pilih **Tampilkan Detail**, lalu kunjungi situs web ini. Pendengar
  ini hanya melayani halaman HP (`/sambung` dan `/api/hp/*`), bukan dashboard.
- **Izin firewall.** Saat backend pertama menyala, Windows bisa menanyakan izin jaringan untuk Python.
  Izinkan, termasuk jaringan publik bila Wi-Fi rumah tercatat sebagai publik.
- **Wi-Fi kampus atau kantor** sering memblokir sambungan antarperangkat. Nyalakan hotspot di HP,
  sambungkan laptop ke hotspot itu, lalu buat QR baru.
- **Layar HP harus tetap menyala** dengan halaman itu terbuka; HP yang terkunci berhenti mengirim gambar
  dan kameranya terbaca Terputus. Sambungkan HP ke charger.
- **IP laptop berganti** (misalnya pindah jaringan): HP harus memindai QR baru dan tercatat sebagai HP
  baru, yang perlu dipilih lagi dengan **Pakai sebagai kamera**.
- Pengaturan di `backend/.env`, semuanya opsional: `HP_HTTPS_PORT` (bawaan 8443; `0` mematikan
  pendengar https), `ALAMAT_HP` (alamat untuk QR bila IP yang terbaca salah), `HP_FPS` (6 gambar per
  detik), `HP_MAKS` (6 HP terdaftar), `HP_KODE_MENIT` (10).

**HP lewat kabel USB.** Halaman QR butuh jaringan yang sama. Untuk kabel USB, HP harus tampil sebagai
webcam di Windows, lalu dipilih lewat **Cari kamera** seperti webcam biasa (sumber `1`, `2`, ...):

- sebagian HP Android 14 ke atas (misalnya Pixel) punya mode USB **Webcam** bawaan: sambungkan kabel,
  buka notifikasi USB di HP, lalu pilih Webcam;
- HP lain memakai aplikasi seperti Iriun atau DroidCam, yang terpasang di HP dan di laptop dan bisa
  tersambung lewat kabel.

### Pameran (dashboard dari HP pengunjung)

Jalankan `run-pameran.bat`. Launcher ini membangun dashboard, membuka Cloudflare quick tunnel,
menyalakan backend dengan token pengunjung baru, lalu menampilkan QR untuk pengunjung. Dashboard
disajikan oleh backend sendiri, bukan oleh Vercel, supaya cookie login ikut terkirim. Persiapan dan
alasannya ada di [docs/deploy-pameran.md](docs/deploy-pameran.md).

### Docker

Satu container berisi backend dan dashboard hasil build, sama seperti mode pameran, jadi dashboard
dan API berada di satu alamat.

1. Salin `deployment/.env.example` menjadi `deployment/.env`, lalu isi `DEMO_USERNAME` dan
   `DEMO_PASSWORD`. Akun ini dibuat otomatis saat backend menyala.
2. Siapkan sumber kamera. Webcam laptop tidak bisa dibuka dari dalam Docker di Windows, jadi pilih
   salah satu:
   - taruh video di `deployment/video/` dan isi `CAMERA_SOURCE=/app/video/<nama>.mp4`;
   - pakai kamera HP lewat aplikasi IP Webcam: `CAMERA_SOURCE=http://<ip-hp>:8080/video`;
   - setelah container menyala, sambungkan HP atau webcam laptop lewat browser dari
     **Daftar Kamera → Sambungkan HP** (lihat [HP sebagai kamera lewat QR](#hp-sebagai-kamera-lewat-qr)).
     Isi dulu `ALAMAT_HP=<IP-laptop>:8443` di `deployment/.env`, karena container tidak bisa membaca
     IP laptop. Untuk webcam laptop, pakai tautan **Pakai webcam laptop ini lewat browser** di bagian
     "QR tidak terbuka di HP?" dialog itu.
3. Jalankan:

   ```bash
   cd deployment
   docker compose up --build
   ```

4. Buka http://localhost:8000 untuk dashboard, dan http://localhost:8000/docs untuk dokumentasi API.

Catatan:
- Image memakai PyTorch versi CPU, tanpa GPU, dan berukuran sekitar 2,8 GB. Build pertama mengunduh
  Node, Python, dan PyTorch, jadi butuh internet; di koneksi lambat bisa sekitar 30 menit. Build
  berikutnya memakai cache dan jauh lebih cepat.
- Bobot model dibaca dari `ml/models` (lihat [Model](#model)). Bila `yolo11m-pose.pt` tidak ada,
  Ultralytics mengunduh model pose resmi saat frame pertama.
- Database, foto kejadian, dan klip tersimpan di volume `falldetect-data`. `docker compose down`
  mematikan container tanpa menghapus data; tambahkan `-v` untuk ikut menghapus data.

### State machine

![Diagram state machine: MONITORING, POSSIBLE_FALL, CONFIRMED_FALL, dan UNKNOWN beserta syarat tiap perpindahannya](docs/assets/state-machine.png)

| State | Arti |
| --- | --- |
| `MONITORING` | Normal, tidak ada indikasi jatuh |
| `POSSIBLE_FALL` | Postur pemicu terdeteksi, timer berjalan |
| `CONFIRMED_FALL` | Durasi melewati ambang → simpan alert, siarkan ke dashboard, kirim Telegram |
| `UNKNOWN` | Kamera tidak mengirim gambar |

Pipeline tidak hanya mengenal "jatuh" dan "tidak jatuh". Setiap frame diterjemahkan jadi salah satu
observasi berikut, dan perbedaannya penting:

| Observasi | Kapan | Perlakuan terhadap timer |
| --- | --- | --- |
| `TRIGGER_POSTURE` | postur ada di `TRIGGER_CLASSES`, confidence ≥ ambang | maju |
| `NON_TRIGGER_POSTURE` | postur lain, confidence ≥ ambang | mundur ke nol, setelah debounce |
| `UNCERTAIN` | ada deteksi tapi confidence di bawah ambang | berhenti di tempat |
| `PERSON_LOST` | model tidak menemukan siapa pun | bertahan selama grace period |
| `OFFLINE` | kamera tidak mengirim frame | state jadi `UNKNOWN` |

Dua di antaranya menjawab kasus yang justru paling berbahaya. **Orang hilang dari deteksi bukan berarti
orang itu sudah bangun** — lansia yang tergeletak lalu tertutup selimut atau kursi akan membuat
detektor kehilangan dia, dan tanpa grace period timernya kembali ke nol tepat di saat paling gawat.
Begitu pula deteksi ragu-ragu: ia tidak boleh dihitung sebagai "aman".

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

`run-backend.bat` memakai nilai demo yang lebih pendek: ambang jatuh 3 detik dan cooldown 10 detik.

### API

Semua endpoint wajib login, kecuali health check, `/api/auth/status`, `/api/auth/login`,
`/api/auth/pengunjung`, `/api/auth/logout`, serta halaman `/sambung` dan `/api/hp/*` yang dipakai HP
kamera dengan kode QR atau rahasia HP-nya. Pengunjung hanya boleh memakai GET. Daftar endpoint, parameter,
dan contoh jawabannya ada di [docs/api.md](docs/api.md).

Dokumentasi interaktif tersedia di `http://localhost:8000/docs` saat server berjalan. Jalankan
`POST /api/auth/login` di halaman itu dulu; endpoint lain di halaman yang sama lalu ikut memakai
sesinya.

Animasi di bawah menyusun endpoint mengikuti **urutan pemakaian dashboard** — dari halaman dibuka,
mendaftarkan kamera, menonton stream, sampai menindaklanjuti alert — sehingga terlihat endpoint mana
memanggil apa dan respons gagal apa saja yang mungkin muncul.

![Animasi alur endpoint API mengikuti urutan pemakaian dashboard](docs/assets/flow-api.gif)

### Training ulang model

```powershell
.venv\Scripts\python.exe ml\training\train.py --config ml\training\config.yaml
```

Perlu dataset format YOLO di `ml/data/processed/`. Hasilnya tersimpan di lokasi yang sama dengan yang
dicari backend, jadi tidak perlu menyalin apa pun. File `.pt` tidak ikut ter-commit; kirimkan langsung
ke anggota tim lain kalau perlu.

> `ml/data/processed/data.yaml` sengaja memakai `path:` kosong supaya berfungsi di komputer siapa pun.
> **Jangan mengisinya dengan path absolut** — berkas itu akan rusak untuk semua orang selain
> pengisinya.

## Lisensi

[MIT](LICENSE)
