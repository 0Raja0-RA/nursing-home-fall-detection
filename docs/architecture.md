# Architecture Overview

Dokumentasi arsitektur sistem Fall Detection untuk panti jompo.

## System Overview

```
┌─────────────┐     ┌──────────────────────────────────────────────────────┐
│  IP Camera  │     │                    BACKEND (FastAPI)                  │
│  / Webcam   │────▶│                                                      │
│  (RTSP)     │     │  ┌────────────┐  ┌──────────────┐  ┌─────────────┐  │
└─────────────┘     │  │  Camera    │  │  Inference   │  │   State     │  │
                    │  │  Service   │──│  Service     │──│   Machine   │  │
                    │  │ (capture)  │  │ (YOLO11 .pt) │  │  (per cam)  │  │
                    │  └────────────┘  └──────────────┘  └──────┬──────┘  │
                    │                                           │         │
                    │                    ┌──────────────────────┤         │
                    │                    ▼                      ▼         │
                    │  ┌─────────────────────┐  ┌────────────────────┐   │
                    │  │  Notification       │  │   WebSocket        │   │
                    │  │  Service (Telegram) │  │   Manager          │   │
                    │  └─────────────────────┘  └────────┬───────────┘   │
                    │                                    │               │
                    │  ┌─────────────────────┐           │               │
                    │  │  SQLite Database    │           │               │
                    │  │  (alert history)    │           │               │
                    │  └─────────────────────┘           │               │
                    │                                    │               │
                    │  ┌─────────────────────┐           │               │
                    │  │  REST API           │           │               │
                    │  │  /api/alerts        │           │               │
                    │  │  /api/cameras       │           │               │
                    │  │  /api/settings      │           │               │
                    │  └─────────┬───────────┘           │               │
                    └────────────┼────────────────────────┼───────────────┘
                                 │                        │
                    ┌────────────┼────────────────────────┼───────────────┐
                    │            ▼          FRONTEND      ▼               │
                    │  ┌─────────────────┐  ┌────────────────────┐       │
                    │  │  API Client     │  │  WebSocket Client  │       │
                    │  │  (axios)        │  │  (auto-reconnect)  │       │
                    │  └────────┬────────┘  └────────┬───────────┘       │
                    │           │                     │                   │
                    │  ┌────────┴─────────────────────┴───────────┐      │
                    │  │              React Dashboard              │      │
                    │  │  ┌───────────┐ ┌──────────┐ ┌─────────┐ │      │
                    │  │  │ Dashboard │ │  Alert   │ │Settings │ │      │
                    │  │  │ (live)    │ │ History  │ │(thresh) │ │      │
                    │  │  └───────────┘ └──────────┘ └─────────┘ │      │
                    │  └──────────────────────────────────────────┘      │
                    └───────────────────────────────────────────────────┘
```

## Development Phase

```mermaid
graph LR
    A[Collect Video] --> B[Extract Frames]
    B --> C[Label Dataset]
    C --> D[Train YOLO11]
    D --> E[Export best.pt]
    E --> F[Integrate with Backend]
```

1. **Data Collection**: Download UR Fall Detection Dataset.
2. **Frame Extraction**: `ml/scripts/extract_frames.py` → frame individual.
3. **Dedup**: `ml/scripts/dedup_check.py` → hapus frame redundan.
4. **Label Conversion**: Convert UR Fall labels (-1/0/1) ke YOLO format (0/1/2).
5. **Training**: `ml/training/train.py` dengan config di `config.yaml`.
6. **Export**: Model `best.pt` tersimpan di `ml/models/`.

## Real-Time Deployment Phase

```mermaid
graph TD
    CAM[Camera/RTSP] --> CS[Camera Service]
    CS -->|frame| IS[Inference Service]
    IS -->|posture + confidence| SM[State Machine]
    SM -->|CONFIRMED_FALL| NS[Notification Service]
    SM -->|status_update| WS[WebSocket Manager]
    NS -->|alert| TG[Telegram Bot]
    WS -->|real-time| FE[Frontend Dashboard]
    SM -->|alert record| DB[(SQLite)]
```

### Model deteksi

- Setiap berkas `.pt` di `MODEL_DIR` (`ml/models/fall_detection/weights/`) dimuat di thread latar
  `muat-model` sesaat setelah backend menyala, model terpilih lebih dulu
  (`app/services/inference_service.py`).
- Jenisnya dikenali dari isi berkas: model pose 17 titik sendi menjadi Kerangka tubuh, dan model
  deteksi dengan tepat tiga kelas `normal`, `transitional`, `lying_on_ground` menjadi Kotak tubuh.
  Berkas lain tampil di Pengaturan dengan alasannya, tetapi tidak bisa dipilih.
- Satu pilihan untuk semua kamera, disimpan di `app_settings` sebagai nama berkas. Nilai lama
  `pose` dan `bbox` menunjuk `POSE_MODEL_PATH` dan `MODEL_PATH`.
- Tidak ada model pengganti. Hanya YOLO11m-pose (`POSE_MODEL_PATH`) yang diunduh bila berkasnya
  tidak ada. Bila model terpilih tidak bisa dipakai, pipeline tetap mengirim video, tetapi
  `run_inference` menolak dengan `ModelTidakSiap`: state machine tidak diperbarui, `status_update`
  membawa `galat` berisi alasan singkatnya, dan Mode latihan ditolak `409`.

### Kamera pengunjung (webcam dari browser)

Pengunjung yang sudah masuk bisa menguji deteksi dengan webcam perangkatnya sendiri, tanpa
kamera yang terpasang di server. Kartu "Kamera Anda" di halaman Pemantauan meminta izin
kamera begitu tampil, lalu mengirim gambar JPEG selebar 640 px ke `/ws/kamera-saya`. Gambar
berikutnya baru dikirim setelah hasil gambar sebelumnya datang.

```mermaid
graph LR
    BR[Browser pengunjung] -->|JPEG, maks. 5 per detik| WSK[/ws/kamera-saya]
    WSK --> IS2[run_inference]
    IS2 --> PO[pilih_observasi + state machine]
    PO -->|hasil, alarm| BR
    PO -.->|bila pengunjung menekan Start| TGP[Telegram, chat pribadi]
```

- Model, pemilihan observasi, jejak pemicu, dan state machine sama dengan kamera biasa
  (`app/services/kamera_pengunjung.py`).
- Tidak ada yang disimpan dan tidak ada yang disiarkan: tidak ada baris `alerts`, foto, klip,
  atau episode, dan hasilnya hanya kembali ke pengunjung itu. Gambar hanya ada di memori
  selama dianalisis.
- Telegram hanya ke chat pribadi. Tombol "Kirim alarm ke Telegram saya" membuka
  `t.me/<bot>?start=<kode>`. Kode itu milik satu sesi, dan bot menghubungkan chat-nya saat
  pengunjung menekan Start. Untuk ini cukup token bot; grup tidak wajib.
- Batasnya ada di `config.py`:
  - `KAMERA_PENGUNJUNG_MAKS` (bawaan 3 sesi; 0 mematikan fitur);
  - `KAMERA_PENGUNJUNG_FPS` (5);
  - `KAMERA_PENGUNJUNG_BYTE_MAKS`;
  - sesi tanpa gambar selama `KAMERA_PENGUNJUNG_DIAM_DETIK` ditutup;
  - pesan Telegram paling sering sekali tiap `KAMERA_PENGUNJUNG_JEDA_TELEGRAM` detik.

  Semua sesi berbagi antrean model dengan kamera biasa, jadi setiap sesi tambahan
  menurunkan laju analisis semua kamera.
- Browser hanya membuka kamera di alamat https atau localhost.

### Kamera HP lewat QR (Sambungkan HP)

HP di jaringan yang sama menjadi kamera biasa lewat browsernya. Bedanya dengan kamera
pengunjung: gambarnya masuk pipeline yang sama dengan kamera lain, jadi alarm, riwayat, klip,
dan Telegram berjalan seperti biasa.

```mermaid
graph LR
    TIM[Dialog Sambungkan HP] -->|POST /api/sambung/kode| QR["QR: alamat/sambung#k=kode"]
    QR --> HP[Halaman /sambung di HP]
    HP -->|POST /api/hp/daftar: kode, nama| ID[id + rahasia, di localStorage HP]
    HP -->|POST /api/hp/bingkai: JPEG, maks. HP_FPS per detik| KP[KameraPerangkat]
    TIM -->|Pakai sebagai kamera: kamera bersumber perangkat:id| KP
    KP --> PL[camera_pipeline, sama dengan kamera lain]
```

- Kodenya di `app/services/kamera_hp.py` (pendaftaran, gambar, `KameraPerangkat`),
  `app/api/sambung.py` (endpoint), `app/runtime/server_hp.py` (pendengar https),
  `app/services/sertifikat.py`, dan `app/static/sambung.html` (halaman HP, tanpa build).
- **Nama datang dari HP itu sendiri.** Pemindaian jaringan tidak bisa mengetahui nama HP,
  karena alamat MAC HP diacak dan aplikasi kamera tidak menyebut namanya. HP orang lain tidak
  pernah muncul kecuali ia sendiri memindai QR.
- **Kode dan rahasia.** Kode QR berlaku `HP_KODE_MENIT` menit untuk beberapa HP, dan ada di
  fragmen URL (`#k=`), jadi tidak tercatat di log server. HP yang mendaftar mendapat id dan
  rahasia acak; server hanya menyimpan hash SHA-256 rahasianya di `app_settings`
  (`perangkat_hp`). Gambar dikirim dengan header `X-Perangkat` dan `X-Rahasia`, lewat POST
  biasa, karena Safari sering menolak WebSocket ke alamat bersertifikat buatan sendiri.
- **Pendengar https kedua.** `server_hp` menjalankan uvicorn kedua di event loop yang sama, di
  `HP_HTTPS_PORT` (8443), dengan sertifikat EC buatan sendiri. Sertifikat dibuat ulang bila IP
  laptop berubah atau masa berlakunya tinggal 30 hari. Filter ASGI hanya meneruskan
  `/sambung` dan `/api/hp/*`, jadi API dashboard tidak terbuka ke jaringan lewat port ini.
  Port yang terpakai atau paket `cryptography` yang tidak ada tidak mematikan backend;
  alasannya tampil di dialog.
- **Alamat di QR**, berurutan: alamat yang diketik di dialog, `ALAMAT_HP`, origin https dari
  `DASHBOARD_URL`, lalu IP LAN laptop di `HP_HTTPS_PORT` (hanya bila pendengar https menyala
  dan backend tidak di Docker).
- **Gambar masuk pipeline.** Sumber `perangkat:<id>` membuat `KameraPerangkat`, turunan
  `CameraService` tanpa thread capture. Gambar yang datang lebih rapat dari setengah selang
  `HP_FPS` dibuang sebelum di-decode, dan `nomor_frame` mencegah pipeline menganalisis gambar
  yang sama dua kali. Gambar basi setelah `CAMERA_STALE_SEC`, atau tombol Berhenti di HP,
  membuat kamera terbaca Terputus; jam gambar terakhir tetap dipakai untuk "Terputus sejak".
- **Privasi.** Pratinjau di dialog untuk HP yang sudah menjadi kamera memakai gambar olahan
  kamera itu (sesuai tampilan privasinya, kosong selama Mode perawatan), bukan gambar mentah.
  Sebelum dipakai, pratinjaunya gambar mentah, hanya untuk akun tim.
- Batas: `HP_MAKS` HP terdaftar (6), `HP_BYTE_MAKS` per gambar (500 KB), `HP_FPS` (6).
- **QR grup Telegram.** Bila `TELEGRAM_LINK_GRUP` berisi tautan undangan grup, dialog
  menampilkan QR-nya di langkah 3 untuk HP penerima alarm. QR ini tidak berganti, dan hanya
  memasukkan orang ke grup: alarm tetap dikirim bot `TELEGRAM_BOT_TOKEN` ke `TELEGRAM_CHAT_ID`.
  Tautannya hanya ada di `backend/.env` dan hanya dikirim ke akun tim
  (`GET /api/sambung/telegram`, `Cache-Control: no-store`), karena repo ini publik dan siapa pun
  yang memegangnya bisa masuk grup.

## State Machine Diagram

```mermaid
stateDiagram-v2
    [*] --> MONITORING
    MONITORING --> POSSIBLE_FALL : lying_on_ground detected
    POSSIBLE_FALL --> CONFIRMED_FALL : duration >= threshold
    POSSIBLE_FALL --> MONITORING : posture = normal / transitional
    CONFIRMED_FALL --> MONITORING : acknowledged / reset
```

## Tech Stack

| Layer     | Technology             |
|-----------|------------------------|
| ML        | YOLO11 (ultralytics)   |
| Backend   | FastAPI + uvicorn      |
| Database  | SQLite (aiosqlite)     |
| Frontend  | React + Vite           |
| Notif     | Telegram Bot API       |
| Deploy    | Docker Compose         |

## Filosofi alarm dan tabel status

Acuan bersama tim untuk semua layar dan pesan yang berkaitan dengan alarm. Alasannya
berasal dari riset referensi UI/UX proyek ini (audit 41 temuan, rencana Tahap 1 dan 2).

### Prinsip

1. **Alarm berarti kemungkinan, bukan kepastian.** Model membaca postur berbaring,
   bukan kejadian jatuh. Kata yang dipakai: "Kemungkinan jatuh" dan "terbaca
   berbaring N detik", tidak pernah "Terdeteksi jatuh" atau "tidak bergerak".
2. **Tidak ada rasa aman palsu.** Kamera yang tidak menemukan orang tidak disebut
   Normal, dan kamera yang buta selalu terlihat sebagai Terputus, di layar dan di grup.
   Kamera yang deteksinya berhenti karena model tidak bisa dipakai tidak disebut Terpantau;
   lencananya menulis alasannya.
3. **Satu warna, satu arti.** Merah hanya untuk alarm yang belum direspons. Amber untuk
   hitungan berbaring dan untuk alarm yang sudah ada yang menuju lokasi. Biru untuk
   latihan dan info. Abu-abu untuk hal teknis dan keterangan. Hijau hanya untuk logo,
   tombol utama, dan tanda selesai. Setiap status juga punya ikon dan kata, tidak
   mengandalkan warna saja. Di video, kotak dan kerangka bertepi hitam supaya terlihat di
   latar terang, dan labelnya kata ("berbaring"), tanpa nama kelas model atau angka
   keyakinan; keduanya hanya di Uji Kamera dan "Tampilkan detail AI".
   Intensitasnya bertingkat. Isian berwarna penuh hanya untuk yang harus ditindak sekarang:
   banner alarm yang belum direspons dan status di ubin kamera. Yang sedang berjalan (alarm
   yang sudah diklaim, latihan, Mode perawatan) memakai latar tipis atau garis tepi. Yang
   normal atau sudah lewat (putusan, angka di kartu, isi riwayat) cukup teks biasa. Lencana
   jumlah di menu dan chip jumlah alarm merah penuh hanya bila ada alarm sungguhan yang belum
   diklaim, dan amber bila semuanya sudah diklaim. Menu, tab, dan pilihan yang aktif ditandai
   garis netral di latar yang sedikit terangkat, bukan blok terbalik. Huruf tebal hanya untuk
   judul, angka kunci, dan alarm. Ubin alarm di Layar dinding tetap berisi penuh, karena
   dibaca dari seberang ruangan.
   Karena warna dihemat, halaman yang tenang diberi titik fokus lewat ukuran, tebal, dan
   letak (2026-11-28). Pemantauan dibuka dengan satu kalimat status, misalnya "Kamera
   terpantau, tidak ada alarm", atau "2 alarm belum direspons" dengan titik merah. Fakta
   yang tenang (kamera aktif, 0 alarm, suara aktif, Telegram aktif) cukup dibaca di kalimat
   itu, jadi chip hanya tampil untuk yang perlu ditindak, dengan garis lebih tegas dan
   tautan atur. Angka kartu Riwayat jauh lebih besar dari labelnya, dan "Perlu tindakan"
   paling besar. Di Pengaturan, tombol simpan hanya tampil saat ada perubahan.
4. **Penanganan dua langkah, terlihat semua orang.** "Saya ke sana" mencatat nama,
   menghentikan bunyi di semua dashboard, dan menyunting pesan Telegram. "Tandai
   Ditangani" dilakukan setelah penghuni ditolong. Catatan bisa menyusul dari HP: membalas
   pesan alarm di grup Telegram menambah satu baris catatan atas nama pengirimnya.
5. **Penanganan dan putusan dipisah.** Putusan (jatuh sungguhan, alarm palsu dengan
   alasan, belum yakin) menjawab seberapa sering alarmnya salah. Alarm tanpa putusan
   tetap di antrean Perlu tindakan.
6. **Tidak ada yang menutup alarm diam-diam.** Tidak ada penutupan otomatis, penutupan
   massal, atau bisu tanpa jejak. Bisu hanya 5 menit dan hanya untuk alarm yang sedang
   tampil; alarm baru tetap berbunyi. Menjeda deteksi juga tidak pernah otomatis: Mode
   perawatan dimulai manusia per kamera, paling lama 2 jam, berhitung mundur, tercatat,
   dan dikabarkan ke grup. Alarm yang sudah terbuka tidak ikut tertutup.
7. **Privasi lebih dulu.** Foto di Telegram bawaannya utuh tetapi tertutup sampai diketuk
   sejak 2026-12-02 (sebelumnya buram); buram atau tanpa foto dipilih di Pengaturan. Semua
   pesan dilindungi dari penerusan. Foto dan klip kejadian memakai tampilan privasi kamera yang
   sama dengan videonya dan hanya bisa dibuka setelah masuk, klip tidak pernah dikirim ke
   Telegram, dan foto serta klip dihapus otomatis setelah masa simpannya (bawaan 30 dan 7
   hari, terlihat di Pengaturan).
   Tampilan video diatur per kamera: utuh, buram, atau kerangka saja; kamera baru bawaannya
   utuh sejak 2026-11-27 (sebelumnya buram), dan buram atau kerangka dipilih lewat Atur. Saat
   ada alarm, perawat yang masuk bisa membuka video asli 15 detik, dan setiap
   pembukaan dicatat. Tidak ada pengenalan wajah. Landing page menjelaskan semua ini kepada
   orang di luar tim, di bagian "Apa yang disimpan, dan siapa yang melihat".
8. **Latihan tidak boleh tertukar dengan kejadian nyata.** Latihan berwarna biru, bernada
   lain, tidak dinilai, tidak ikut dihitung, dan secara bawaan tidak dikirim ke Telegram.
9. **Tombol tidak menggeser tata letak.** Aksi tambahan muncul sebagai lapisan di atas
   halaman: menu kecil yang menempel di tombolnya (di HP, lembar dari bawah), laci samping
   dari kanan (di HP, layar penuh), atau dialog di tengah. Formulir yang sudah berada di
   dalam laci tetap terbuka di lacinya. Pesan sementara tampil sebagai toast di kanan bawah;
   galat yang perlu ditindaklanjuti menunggu ditutup. Yang boleh menggeser hanya alarm:
   kamera yang alarm naik dan melebar, dan banner alarm mendorong isi ke bawah. Bila hanya
   ada satu kamera, kamera itu selebar halaman sejak awal, dan tinggi videonya dibatasi
   supaya muat di layar selama tidak ada banner alarm. Riwayat
   Insiden mulai lebar 1024 px dan Pengaturan mulai 1280 px setinggi layar tanpa gulir
   halaman. Di bawah 1280 px ketiga kolom Pengaturan terlalu sempit, jadi kartunya disusun
   menurun. Acuan ujinya area 1536 × 730 dan 1536 × 834 px. Penjelasan panjang di Pengaturan
   ada di ikon ⓘ, berupa menu kecil.
10. **Teks terbaca di kedua tema.** Semua teks memenuhi kontras minimal 4,5:1 (WCAG AA) dan
   APCA Lc 60, di tema terang maupun gelap. Tema gelap memakai latar, kartu, dan judul slate
   bawaan, tetapi `index.css` menerangkan dua abu-abu teks sekunder: di tema gelap
   `text-slate-500` dan `text-slate-400` menjadi #b0bfd5 dan #b6c5db (9,6:1 dan 10,2:1 di
   slate-900), jadi `text-slate-500` yang lupa diberi pasangan `dark:` tetap terbaca. Bagian
   yang selalu gelap atau selalu putih, apa pun temanya, memakai kelas `permukaan-gelap` atau
   `permukaan-terang` supaya ikut nilai yang benar; di dalam `permukaan-gelap` (Layar dinding,
   ubin video) gaya `dark:` juga berlaku di tema terang. Di tema terang slate-500 sedikit
   digelapkan (6,0:1 di putih), dan isian hijau di bawah teks putih memakai emerald-700
   (5,36:1). Font-nya Inter, berkasnya ikut aplikasi lewat `@fontsource-variable/inter`
   sehingga tetap tampil tanpa internet. Huruf terkecil 13 px: `text-xs` diubah dari 12 ke
   13 px di `index.css`, dan ukuran tetap seperti `text-[11px]` tidak dipakai. "Teks besar"
   (14 dan 16 px) bisa dinyalakan per perangkat lewat tombol di samping tombol tema; saat
   menyala, kolom Pengaturan boleh menggulir di dalam kolomnya. Teks rata kiri
   dengan `text-wrap: pretty`. Paragraf penjelasan tiga baris atau lebih diberi kelas
   `paragraf-penuh`: rata kiri-kanan hanya di layar minimal 640 px dan di kotak minimal 360 px
   (wadahnya berkelas `@container`, misalnya isi ⓘ yang lebarnya 400 px), dengan pemenggalan
   kata bila browser mendukung. Ini pengecualian yang disengaja dari WCAG 1.4.8 (tingkat AAA,
   bukan syarat AA). Deskripsi di kartu atau di bawah setelan paling banyak dua kalimat
   pendek; penjelasan lanjutnya di ikon ⓘ.

### Status kamera (tile di Pemantauan)

| Status | Bentuk | Arti | Yang perlu dilakukan |
|---|---|---|---|
| Terpantau | lingkaran, abu-abu | model melihat orang dan posturnya bukan berbaring | tidak ada |
| AI tidak menemukan orang | mata tercoret, abu-abu | ruang kosong, atau model gagal membaca orangnya | lihat videonya bila seharusnya ada orang; jam orang terakhir terlihat ditampilkan |
| Berbaring 00:02 dari 00:03 | belah ketupat, amber | hitungan berjalan, alarm belum berbunyi | pantau |
| Kemungkinan jatuh | segitiga, merah | ambang terlewati, alarm berbunyi; tile naik ke depan | tangani lewat banner |
| Latihan | labu kimia, biru | Mode latihan berjalan | ikuti alur seperti alarm sungguhan |
| Mode perawatan 09:32 | jam, biru bergaris | deteksi dan video dijeda manual, dengan hitung mundur; jatuh di ruang ini tidak terdeteksi | lanjutkan pemantauan setelah perawatan selesai, atau biarkan habis sendiri |
| Terputus | kamera tercoret, garis putus-putus | kamera tidak mengirim gambar; jatuh di ruang ini tidak terdeteksi | periksa daya, jaringan, dan alamat di Daftar Kamera |
| Model tidak ditemukan (atau alasan lain dari backend) | lingkaran tercoret, garis putus-putus | model terpilih tidak ada atau tidak bisa dipakai; video tetap tampil, tetapi deteksi di semua kamera berhenti | pilih model lain di Pengaturan, atau taruh berkasnya lalu jalankan ulang backend |

### Status insiden (banner dan Riwayat Insiden)

| Status | Warna banner | Bunyi | Siapa yang mengubah |
|---|---|---|---|
| Belum direspons | merah | berulang tiap 4 detik | muncul saat ambang terlewati |
| Belum ada yang merespons · 2 mnt | merah, lama ditulis tebal | berulang | tidak ada klaim setelah N menit (Pengaturan, bawaan 2); grup Telegram menerima pengingat sebagai balasan ke pesan alarm, tiap N menit, paling banyak 3 kali |
| Menuju lokasi | amber, dengan nama penangan | berhenti di semua dashboard | "Saya ke sana" di dashboard atau Telegram |
| Ditangani | banner hilang | tidak | "Tandai Ditangani", atau tombol putusan di Telegram |
| Putusan: jatuh sungguhan, alarm palsu (alasan wajib), belum yakin | | | saat menutup, atau belakangan di Riwayat Insiden |
| Belum dinilai | | | ditutup tanpa putusan; tetap di antrean Perlu tindakan |

Bila tab FallDetect tidak sedang dilihat, alarm yang belum direspons juga muncul sebagai
notifikasi browser (izin per perangkat di Pengaturan, hanya lewat HTTPS atau localhost), juga
saat tab ditinggalkan ketika alarm masih berbunyi. Isinya nama ruang dan lama berbaring tanpa
foto; notifikasi alarm sungguhan menetap sampai ada yang menuju lokasi, lalu ditutup sendiri.
Pengunjung pameran tidak menerima notifikasi. Fitur ini untuk komputer jaga; Chrome Android dan
Safari iOS menolak notifikasi dari halaman web biasa, jadi di HP perawat mengandalkan Telegram.

Banyak alarm sekaligus tampil sebagai satu banner berisi "1 dari 3" dan daftar alarm lain,
bukan tumpukan banner. Urutannya: alarm sungguhan yang belum direspons, lalu yang sudah ada
yang ke sana, lalu latihan; di tiap kelompok yang terlama lebih dulu. Alarm yang baru diklaim
tetap tampil di layar penekannya, supaya Tandai Ditangani ada di tempat yang sama.

Bukti di laci detail Riwayat Insiden: foto saat alarm, dan klip dari sekitar 5 detik
sebelum orangnya terbaca berbaring sampai 5 detik sesudah alarm. Pipeline menitipkan
4 gambar per detik (lebar 640 px) dari 45 detik terakhir di memori, dan klip dipotong
dari situ saat alarm. Bila kamera tidak mengirim gambar, laci menulis bahwa klipnya
tidak ada, bukan menampilkan ruang kosong.

### Aturan angka

Waktu respons dihitung juga untuk alarm palsu, karena perawat tidak tahu statusnya
sebelum memeriksa. Latihan keluar dari semua angka. Persentase selalu disertai jumlah
absolut, misalnya "3 dari 12". Jatuh yang tidak memicu alarm tidak pernah muncul sendiri di
daftar, jadi perawat mencatatnya manual lewat "Catat jatuh terlewat" di Riwayat Insiden. Catatan
itu tidak dihitung sebagai alarm, tetapi menjadi penyebut recall: "Jatuh terdeteksi 9 dari 10".

Riwayat Insiden menampilkan lima kartu untuk rentang yang dipilih: perlu tindakan, median
waktu respons, alarm palsu dari yang dinilai, Telegram gagal, dan jatuh terdeteksi. Setiap
perubahan pengaturan dicatat dengan nama pengubah dan nilai lama serta barunya, dan tampil di
Pengaturan, supaya angka sebelum dan sesudah perubahan ambang atau model tidak tercampur. Pratinjau ambang di
Pengaturan menilai ulang episode berbaring 30 hari terakhir: bila ambang dinaikkan, ia
menyebut alarm yang hilang beserta putusannya, termasuk jatuh sungguhan; bila diturunkan, ia
menyebut alarm tambahan yang belum pernah dinilai.

Layar dinding (`/dinding`, dibuka dari Pemantauan) untuk layar besar di ruang jaga: baca saja,
semua kamera sekaligus tanpa rotasi halaman, kamera yang alarm di depan, paling banyak empat
pita alarm dengan siapa yang menuju lokasi, dan denah unit berwarna per ruang bila letaknya
sudah diatur di Daftar Kamera.

Tab Ringkasan shift di Riwayat Insiden menyiapkan serah terima: angka alarm shift itu, alarm
yang masih perlu ditindaklanjuti shift berikutnya, catatan perawat, ruang yang tidak terpantau
karena Mode perawatan atau kamera terputus, dan tanda sudah dibaca. Bawaannya shift sebelumnya.
