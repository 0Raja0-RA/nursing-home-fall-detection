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
7. **Privasi lebih dulu.** Foto di Telegram bawaannya diburamkan dan semua pesan
   dilindungi dari penerusan. Foto dan klip kejadian memakai tampilan privasi kamera yang
   sama dengan videonya dan hanya bisa dibuka setelah masuk, klip tidak pernah dikirim ke
   Telegram, dan foto serta klip dihapus otomatis setelah masa simpannya (bawaan 30 dan 7
   hari, terlihat di Pengaturan).
   Tampilan video diatur per kamera: utuh, buram, atau kerangka saja; kamera baru bawaannya
   buram. Saat ada alarm, perawat yang masuk bisa membuka video asli 15 detik, dan setiap
   pembukaan dicatat. Tidak ada pengenalan wajah. Landing page menjelaskan semua ini kepada
   orang di luar tim, di bagian "Apa yang disimpan, dan siapa yang melihat".
8. **Latihan tidak boleh tertukar dengan kejadian nyata.** Latihan berwarna biru, bernada
   lain, tidak dinilai, tidak ikut dihitung, dan secara bawaan tidak dikirim ke Telegram.
9. **Tombol tidak menggeser tata letak.** Aksi tambahan muncul sebagai lapisan di atas
   halaman: menu kecil yang menempel di tombolnya (di HP, lembar dari bawah), laci samping
   dari kanan (di HP, layar penuh), atau dialog di tengah. Formulir yang sudah berada di
   dalam laci tetap terbuka di lacinya. Pesan sementara tampil sebagai toast di kanan bawah;
   galat yang perlu ditindaklanjuti menunggu ditutup. Yang boleh menggeser hanya alarm:
   kamera yang alarm naik dan melebar, dan banner alarm mendorong isi ke bawah. Riwayat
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
