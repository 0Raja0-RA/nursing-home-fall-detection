# API Documentation

Dokumentasi endpoint REST API dan WebSocket untuk backend FallDetect. Dokumentasi
interaktif yang selalu sesuai kode ada di `http://localhost:8000/docs` saat backend berjalan.

Base URL: `http://localhost:8000`

---

## Login dan sesi

Semua endpoint wajib login, kecuali `GET /api/health`, `GET /api/auth/status`,
`POST /api/auth/login`, `POST /api/auth/pengunjung`, dan `POST /api/auth/logout`, serta
halaman `GET /sambung` dan `/api/hp/*` untuk HP kamera (lihat [Kamera HP](#kamera-hp-sambungkan-hp)).
Tanpa sesi yang sah, jawabannya `401`. Ini juga berlaku untuk video MJPEG dan WebSocket.

Sesi disimpan di cookie `falldetect_sesi` (HttpOnly, SameSite=Lax, 30 hari). Cookie
dipakai, bukan header `Authorization`, karena video dimuat lewat `<img>` dan siaran
langsung lewat WebSocket, dan keduanya tidak bisa membawa header. Akibatnya dashboard
dan backend harus dibuka lewat **host yang sama**: dashboard di `localhost` dengan
backend di `127.0.0.1` akan selalu dianggap belum masuk.

**Akun tim:** satu akun demo, dibuat atau disamakan setiap backend menyala dari
`DEMO_USERNAME` dan `DEMO_PASSWORD` di `backend/.env`, berperan `pengelola`. Tidak ada
akun di kode dan tidak ada formulir pembuat akun pertama, karena lewat tunnel pameran
siapa pun bisa membuka alamatnya.

**Pengunjung pameran:** QR di stand berisi `https://<alamat-tunnel>/lihat#t=<VISITOR_TOKEN>`.
Token ada di fragmen (`#`), jadi tidak pernah sampai ke log server. Halaman `/lihat`
menukarnya lewat `POST /api/auth/pengunjung` dengan cookie `falldetect_pengunjung`
(HMAC dengan `VISITOR_TOKEN`, 12 jam). Pengunjung boleh semua `GET` kecuali `/api/users`;
metode lain dijawab `403` "Pengunjung hanya bisa melihat." Launcher pameran membuat
token baru setiap dijalankan, sehingga cookie pengunjung lama ikut tidak berlaku.
`VISITOR_TOKEN` kosong berarti akses pengunjung mati.

Mencoba API dari halaman `/docs`: jalankan `POST /api/auth/login` di halaman itu,
lalu endpoint lain di halaman yang sama ikut memakai sesinya.

### Auth

| Method | Endpoint | Keterangan |
|---|---|---|
| GET | `/api/auth/status` | `{"ada_akun": true, "pengunjung_aktif": true}` |
| POST | `/api/auth/login` | `{"username", "password"}`. Salah: `401`; akun nonaktif: `403`; 5 kali gagal dalam 5 menit: `429` selama 1 menit |
| POST | `/api/auth/pengunjung` | `{"token"}` dari QR. Salah: `403`; akses mati: `404`; tebakan beruntun: `429` |
| POST | `/api/auth/logout` | Keluar dari perangkat ini, sebagai tim maupun pengunjung |
| GET | `/api/auth/me` | Akun yang sedang masuk, atau `{"role": "pengunjung"}` |
| PUT | `/api/auth/password` | `{"password_lama", "password_baru"}`. Perangkat lain ikut dikeluarkan. Untuk akun demo, `backend/.env` kembali berlaku saat backend menyala lagi |

### Akun (khusus pengelola, belum dipakai dashboard)

| Method | Endpoint | Keterangan |
|---|---|---|
| GET | `/api/users/` | Daftar akun |
| POST | `/api/users/` | `{"display_name", "username", "password", "role"}`; `role` = `pengelola` atau `perawat` |
| PATCH | `/api/users/{id}` | Ubah `display_name`, `role`, `active`, atau atur ulang `password`. Menonaktifkan atau mengganti sandi mengeluarkan akun itu dari semua perangkat. Pengelola aktif terakhir tidak bisa dinonaktifkan atau diturunkan |

`username`: 3 sampai 32 karakter, huruf kecil, angka, titik, garis bawah, atau tanda
hubung. Kata sandi minimal 8 karakter, disimpan sebagai hash scrypt.

---

## Health Check

### `GET /api/health`

```json
{ "status": "ok", "service": "fall-detection-backend" }
```

Bila backend menyajikan build dashboard (`FRONTEND_DIST`), `GET /` adalah landing page. Tanpa
build, `GET /` menjawab sama dengan health check.

Untuk pengunjung (sesi QR), `source` di `GET /api/cameras/` dan `camera_source` di
`GET /api/settings/` dikosongkan, dan `GET /api/cameras/devices` ditolak `403`. Untuk tim,
kata sandi di alamat kamera disamarkan menjadi `***`.

---

## Alerts (insiden)

Penanganan dan putusan adalah dua hal terpisah. Penanganan menjawab "sudah ada yang
menolong?", putusan menjawab "apakah ini benar jatuh?". Alarm yang ditutup tanpa putusan
tetap di antrean Perlu tindakan sampai dinilai.

| Method | Endpoint | Keterangan |
|---|---|---|
| GET | `/api/alerts/` | Daftar alert, terbaru dulu. Filter di bawah |
| GET | `/api/alerts/ringkasan` | Jumlah per kelompok, untuk tab dan lencana menu |
| GET | `/api/alerts/metrik` | Kartu angka Riwayat Insiden, `sejak` opsional: `total`, `jatuh`, `palsu`, `belum_yakin`, `belum_dinilai`, `belum_ditangani`, `median_respons_detik` (sampai klaim, atau penutupan bila tidak diklaim; alarm palsu ikut), `jumlah_respons`, `telegram_gagal`, `terlewat` (jatuh yang dicatat manual dan putusannya tetap `jatuh`; tidak termasuk `total`). Latihan tidak dihitung |
| GET | `/api/alerts/ekspor` | Unduh CSV, filter sama dengan daftar tanpa `skip`/`limit`, urut dari yang terlama. Akun tim saja, pengunjung `403`. Kolomnya di bawah |
| GET | `/api/alerts/count` | Hitung total alert, filter `acknowledged` opsional |
| GET | `/api/alerts/{id}` | Detail satu alert |
| GET | `/api/alerts/{id}/snapshot` | Foto kejadian (JPEG, tanpa diburamkan, `Cache-Control: no-store`). `404` beserta sebabnya: tidak tersimpan, sudah lewat `FOTO_MASA_SIMPAN_HARI`, masa simpannya 0, atau jatuh yang dicatat manual. Fotonya dalam tampilan privasi kamera, sama dengan videonya |
| GET | `/api/alerts/{id}/klip` | Klip sebelum dan sesudah kejadian: `{detik_tergeletak, dihapus_pada, frame: [{t, jpeg}]}`, dengan `t` detik relatif terhadap alarm dan `jpeg` base64 (`Cache-Control: no-store`). `404` beserta sebabnya bila tidak ada; keadaannya ada di `klip_status` alert. Klipnya dalam tampilan privasi kamera |
| PUT | `/api/alerts/{id}/claim` | "Saya ke sana". Klaim oleh orang lain ditolak `409` beserta nama dan jamnya |
| PUT | `/api/alerts/{id}/ack` | "Tandai Ditangani". Body opsional `{"verdict", "reason", "note"}` |
| PUT | `/api/alerts/{id}/verdict` | Isi atau ubah putusan belakangan. `409` bila belum ditangani |
| PUT | `/api/alerts/{id}/note` | Tambah atau ubah catatan perawat; teks kosong menghapusnya |
| POST | `/api/alerts/{id}/telegram` | Kirim ulang pesan Telegram yang gagal (`202`); hasilnya terlihat di `telegram_status` |
| POST | `/api/alerts/terlewat` | Catat jatuh yang tidak memicu alarm (`201`): `{"camera_id", "waktu", "catatan"}`, dengan `waktu` perkiraan kejadian (tanpa zona dibaca UTC). Tersimpan sebagai alert `terlewat` yang langsung ditangani dan berputusan `jatuh` atas nama pencatat. Waktu di masa depan `422`, kamera tidak dikenal `404`, pengunjung `403` |

Filter `GET /api/alerts/`:

| Parameter | Nilai |
|---|---|
| `status` | `terbuka` (belum ditangani), `perlu_tindakan` (belum ditangani atau belum dinilai), `selesai`, `semua` |
| `camera_id` | mis. `cam-02` |
| `verdict` | `jatuh`, `palsu`, `belum_yakin`, `belum_dinilai` |
| `simulated` | `true` hanya latihan, `false` tanpa latihan |
| `sejak`, `sampai` | waktu ISO; tanpa zona dibaca UTC |
| `skip`, `limit` | pagination, `limit` 1 sampai 200 |

CSV `GET /api/alerts/ekspor` berawalan BOM UTF-8 supaya terbaca Excel. Waktu ditulis dalam
zona waktu komputer backend. `detik_sampai_respons` dihitung sampai klaim, atau sampai
penutupan bila tidak ada yang mengklaim. Sel yang diawali `=`, `+`, `-`, atau `@` diberi
tanda kutip tunggal supaya tidak dijalankan sebagai rumus. Kolom: `id`, `waktu_alarm`,
`ruang`, `kamera_id`, `latihan`, `terlewat`, `mode_deteksi`, `ambang_detik`, `lama_tergeletak_detik`,
`diklaim_oleh`, `waktu_klaim`, `ditangani_oleh`, `waktu_ditangani`, `detik_sampai_respons`,
`detik_sampai_ditangani`, `putusan`, `alasan_palsu`, `dinilai_oleh`, `waktu_dinilai`,
`telegram`, `catatan`. Pada baris `terlewat`, kedua kolom detik dikosongkan, karena tidak ada
alarm yang direspons. Dipakai untuk [uji mini](uji-mini.md).
| `acknowledged` | `true` / `false` (lama, tetap didukung) |

Putusan (`verdict`): `jatuh`, `palsu`, `belum_yakin`, atau `null` (belum dinilai).
Bila `palsu`, `reason` wajib salah satu dari `berbaring_sengaja`, `duduk_membungkuk`,
`bukan_orang`, `orang_lain`, `lainnya`; selain itu `reason` diabaikan.

Contoh alert:

```json
{
  "id": 12,
  "camera_id": "cam-02",
  "camera_name": "Kamar 102",
  "severity": "critical",
  "message": "Terdeteksi jatuh pada Kamar 102 selama 5.2 detik.",
  "fall_duration": 5.2,
  "simulated": false,
  "created_at": "2026-11-12T08:19:04",
  "claimed_by": "Siti Aminah",
  "claimed_at": "2026-11-12T08:19:40",
  "acknowledged": true,
  "acknowledged_by": "Siti Aminah",
  "acknowledged_at": "2026-11-12T08:22:10",
  "verdict": "palsu",
  "verdict_reason": "bukan_orang",
  "verdict_by": "Siti Aminah",
  "verdict_at": "2026-11-12T08:22:10",
  "caregiver_note": "Bayangan tirai terbaca sebagai orang.",
  "threshold_sec": 3.0,
  "detection_mode": "yolo11m-pose.pt",
  "detection_mode_label": "Kerangka tubuh · YOLO11m-pose",
  "notified": true,
  "telegram_status": "terkirim",
  "klip_status": "tersimpan",
  "klip_detik": 12.7,
  "eskalasi_ke": null,
  "eskalasi_terakhir": null,
  "terlewat": false
}
```

`camera_name` disalin saat kejadian (kosong pada alert lama; pakai `camera_id`).
Nama penangan lewat Telegram berakhiran `(Telegram)`. `telegram_status`: `mengirim`,
`terkirim`, `gagal`, `mati` (Telegram belum diatur), `dilewati` (latihan tidak dikirim),
atau kosong pada alert lama (lihat `notified`). `klip_status`: `merekam`, `tersimpan`,
`kosong`, `gagal`, `dihapus`, atau kosong bila tidak direkam. `eskalasi_ke`: berapa pengingat
Telegram yang sudah terkirim karena belum ada yang merespons (paling banyak 3), dengan jam
pengingat terakhir di `eskalasi_terakhir`. `terlewat`: jatuh yang tidak memicu alarm dan dicatat
manual; `created_at`-nya perkiraan waktu kejadian, dan tidak ada foto, klip, atau pesan Telegram.
`detection_mode`: nama berkas model saat kejadian (alert lama berisi `pose` atau `bbox`);
`detection_mode_label`: nama tampilannya, ditulis server, juga untuk nilai lama dan berkas yang
sudah tidak ada. Waktu disimpan UTC tanpa zona.

---

## Cameras

| Method | Endpoint | Keterangan |
|---|---|---|
| GET | `/api/cameras/` | Kamera terdaftar beserta status runtime-nya |
| POST | `/api/cameras/` | Daftarkan kamera baru; sumbernya diperiksa dulu |
| GET | `/api/cameras/{id}` | Satu kamera |
| PATCH | `/api/cameras/{id}` | Ubah `name`, `source`, `rotate`, `enabled`, `denah_baris`/`denah_kolom` (1-8, `0` mengeluarkan dari denah), `privasi` (`utuh`, `buram`, `kerangka`); kamera dinyalakan ulang bila perlu, `privasi` berlaku seketika |
| DELETE | `/api/cameras/{id}` | Matikan dan hapus kamera. Nomornya tidak dipakai lagi |
| GET | `/api/cameras/{id}/stream` | Video MJPEG dengan kotak deteksi, dalam tampilan privasi kamera. `?asli=true` memakai video asli selama sedang dibuka; pengunjung `403`. Dashboard tidak lagi memakainya: lewat proxy, gambar yang belum terunduh mengantre di sambungan ini sehingga video makin tertinggal. Dashboard memakai `snapshot?setelah=` |
| POST | `/api/cameras/{id}/buka-asli` | Video asli kamera berprivasi selama 15 detik, hanya saat ada alarm yang belum ditangani di ruang itu (`409` bila tidak). Akun tim saja; setiap pembukaan dicatat di `akses_video`. Waktu habisnya di `asli_sampai` |
| GET | `/api/cameras/{id}/snapshot` | Satu gambar terakhir (JPEG), dalam tampilan privasi kamera. Tanpa parameter: gambar mini, `404` bila belum ada. `?setelah=<nomor>`: video dashboard, diminta satu per satu. Jawaban ditahan sampai ada gambar dengan nomor lain (header `X-Nomor-Gambar`), paling lama 2 detik, lalu `204`. Kamera tidak ada: `404`. `?asli=true` seperti stream; pengunjung `403` |
| GET | `/api/cameras/devices` | Kamera yang terpasang di komputer ini (webcam, Iriun) |
| POST | `/api/cameras/scan` | Pindai subnet lokal untuk mencari kamera IP |
| POST | `/api/cameras/tes` | Tes alamat sebelum disimpan. Body `{"source", "rotate"}`. Selalu `200`: `{ok, pesan, lebar, tinggi, fps, detik_gambar_pertama, gambar}` dengan `gambar` pratinjau JPEG base64 (lebar paling besar 480 px). Alamat yang sudah dipakai kamera lain tidak dibuka |
| GET | `/api/cameras/{id}/diagnostik` | Untuk halaman Uji Kamera, akun tim saja: `deteksi` (postur, keyakinan, kotak), `inferensi_ms`, `fps_tangkap`, `fps_analisis`, `uji_sampai` |
| POST | `/api/cameras/{id}/uji` | Mode uji `{"menit": 1-30}` (bawaan 10): deteksi tetap sungguhan, tetapi alarm dari kamera ini dicatat sebagai latihan sampai habis. `DELETE` mengakhirinya |
| POST | `/api/cameras/{id}/simulate-fall` | Mode latihan: paksa observasi pemicu beberapa detik. `409` selama Mode perawatan, dan selama deteksi berhenti karena model terpilih tidak bisa dipakai |
| POST | `/api/cameras/{id}/jeda` | Mode perawatan. Body `{"menit": 1-120}`: mulai jeda, atau perpanjang jeda yang berjalan (sisa paling lama 120 menit). `409` bila kamera mati |
| DELETE | `/api/cameras/{id}/jeda` | Hentikan Mode perawatan lebih awal. Aman dipanggil bila tidak sedang dijeda |

Kata sandi di `source` disamarkan dalam jawaban (`rtsp://admin:***@10.0.0.5/s`).
Mengirim balik alamat tersamar itu lewat PATCH dianggap "tidak diubah".
`last_frame_at` adalah jam frame terakhir yang benar-benar diterima, jadi kamera yang
terputus menunjukkan sejak kapan ia buta.

---

## Kamera HP (Sambungkan HP)

HP menjadi kamera lewat halaman `/sambung`. Alurnya ada di
[architecture.md](architecture.md#kamera-hp-lewat-qr-sambungkan-hp).

Untuk dashboard, akun tim saja (pengunjung `403`):

| Method | Endpoint | Keterangan |
|---|---|---|
| POST | `/api/sambung/kode` | Body `{"dasar"}` opsional, misalnya `"192.168.1.5:8443"`. Jawaban: `kode`, `berlaku_detik`, `alamat` (tiap alamat: `url`, `jenis` = `isian`/`atur`/`internet`/`lan`, `keterangan`, `tautan`, `qr` berupa SVG data URI), `https_lan` (pendengar https menyala), dan `catatan` bila belum ada QR jaringan lokal. Alamat yang tidak bisa dipakai: `400` |
| GET | `/api/sambung/perangkat` | `id`, `nama`, `model`, `source` (`perangkat:<id>`), `tersambung`, `detik_terakhir`, `kamera_id`, `kamera_nama` |
| GET | `/api/sambung/perangkat/{id}/gambar` | JPEG terakhir. HP yang sudah menjadi kamera memakai gambar olahan kamera itu (tampilan privasinya). Belum ada gambar: `404` |
| DELETE | `/api/sambung/perangkat/{id}` | Lupakan HP; halaman di HP itu harus memindai QR baru. Masih dipakai kamera: `409` |
| GET | `/api/sambung/telegram` | QR undangan grup dari `TELEGRAM_LINK_GRUP`: `tersedia`, `tautan`, `qr` (SVG data URI), `bot_siap` (`TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID` terisi), dan `catatan` bila isinya bukan tautan undangan `https://t.me/+…` (bentuk lama `https://t.me/joinchat/…` juga diterima). `tautan` dan `qr` hanya dikirim bila `tersedia`; isian yang salah tidak diulang. Jawabannya `Cache-Control: no-store` |

Untuk halaman di HP, tanpa login. Setelah mendaftar, setiap permintaan membawa header
`X-Perangkat` dan `X-Rahasia`; yang salah atau sudah dilupakan dijawab `401`.

| Method | Endpoint | Keterangan |
|---|---|---|
| POST | `/api/hp/daftar` | `{"kode", "nama", "model"}`. Jawaban `{id, rahasia, nama, fps}`; rahasia hanya dikirim sekali. Kode tidak berlaku: `403`; sudah `HP_MAKS` HP: `409` |
| POST | `/api/hp/bingkai` | Badan permintaan berupa JPEG apa adanya, paling besar `HP_BYTE_MAKS` (`413`). Bukan JPEG: `400`. Jawaban `{status: menunggu/dipakai, kamera, nama, fps}` |
| POST | `/api/hp/nama` | `{"nama"}`: ganti nama dari HP |
| POST | `/api/hp/putus` | HP berhenti mengirim; kameranya langsung terbaca Terputus (`204`) |

---

## Settings

| Method | Endpoint | Keterangan |
|---|---|---|
| GET | `/api/settings/` | Konfigurasi aktif (`detection_mode` berisi nama berkas model), pilihan model (`available_modes`, satu per berkas `.pt` di folder bobot: `id` nama berkas, `label`, `description` berisi akibatnya, `teknis`, `recommended`, `status` `siap`/`memuat`/`belum`/`galat`, dan `reason` bila belum siap), pengaturan Telegram, daftar putusan dan alasan, serta masa simpan `foto_masa_simpan_hari` dan `klip_masa_simpan_hari` (hanya dibaca; diatur di `backend/.env`) |
| PUT | `/api/settings/threshold` | `{"fall_duration_threshold": 3}` (lebih dari 0, paling besar 60) |
| PUT | `/api/settings/mode` | `{"detection_mode": "yolo11m-pose.pt"}`: nama berkas yang berstatus `siap`, atau nilai lama `pose`/`bbox`. `400` beserta alasannya bila model belum siap; mereset hitungan semua kamera |
| PUT | `/api/settings/telegram` | `{"photo_mode", "send_drills", "camera_offline"}`, semuanya opsional |
| GET | `/api/settings/pratinjau-ambang` | `?ambang=5&hari=30`: episode berbaring sungguhan dinilai ulang dengan ambang lain. `berbunyi`, `hilang` (alarm yang tidak lagi berbunyi, per putusan), `belum_tentu` (alarm yang ditutup sebelum ambang itu), `tambahan` (episode yang dulu tidak berbunyi, belum pernah dinilai) |
| PUT | `/api/settings/shift` | `{"pola_shift": "3"}` (shift 07, 14, 21) atau `"2"` (07, 19), jam setempat komputer backend |
| PUT | `/api/settings/eskalasi` | `{"eskalasi_menit": 1-30}`: menit tanpa "Saya ke sana" sebelum banner menulis lamanya dan grup Telegram menerima pengingat. Bawaan 2; ikut dikembalikan `GET /api/settings/` |
| GET | `/api/settings/riwayat` | `?limit=20` (1 sampai 200): perubahan pengaturan, terbaru dulu, berisi `waktu`, `oleh`, `kunci`, `label`, `nilai_lama`, `nilai_baru`. Hanya perubahan yang benar-benar mengganti nilai yang dicatat. Akun tim saja, pengunjung `403` |
| POST | `/api/settings/test-telegram` | Kirim pesan uji ke grup |

`photo_mode`: `utuh` (bawaan, tertutup sampai diketuk), `buram`, atau `tanpa`.
`send_drills` (bawaan `false`): latihan ikut dikirim ke Telegram. `camera_offline`
(bawaan `true`): kabari grup saat kamera terputus lebih dari 30 detik dan saat pulih.
Token bot dan ID grup hanya bisa diatur di `backend/.env`.

---

## Ringkasan shift

Untuk serah terima antarshift. Batas shift memakai jam setempat komputer backend dan pola
di Pengaturan.

| Method | Endpoint | Keterangan |
|---|---|---|
| GET | `/api/ringkasan-shift/?geser=-1` | Shift berjalan (`0`), sebelumnya (`-1`), dan seterusnya sampai `-90`. Isinya `nama`, `mulai`, `selesai`, `berjalan`, `metrik` (sama dengan `/api/alerts/metrik`), `latihan`, `perlu_tindakan` dan `catatan` (alert), `jeda` (Mode perawatan yang beririsan), `kamera_terputus` (hanya shift berjalan), `dibaca_oleh`, `dibaca_pada` |
| POST | `/api/ringkasan-shift/dibaca?geser=-1` | Tanda sudah dibaca untuk shift yang sudah selesai. Pembaca pertama yang dicatat |

---

## WebSocket

### `WS /ws`

Wajib login: cookie sesi ikut terkirim saat jabat tangan. Tanpa sesi yang sah,
koneksi ditolak sebelum diterima.

| Event | Isi `data` | Kapan |
|---|---|---|
| `status_update` | status satu kamera (`camera_id`, `is_active`, `current_posture`, `fall_state`, `fall_duration`, `confidence`, `fps`, `last_frame_at`, `simulated`, `dijeda_sampai`, `dijeda_oleh`, dan `galat`: alasan singkat bila deteksi berhenti, misalnya `Model tidak ditemukan`, kosong bila berjalan) | setiap frame diproses; selama Mode perawatan tiap setengah detik |
| `alert` | alert baru, bentuk sama dengan `GET /api/alerts/{id}` | jatuh terkonfirmasi atau latihan |
| `alert_update` | alert lengkap | ada yang menekan "Saya ke sana" atau mengubah putusan, dari dashboard atau Telegram |
| `alert_ack` | alert lengkap | alert ditandai ditangani; banner hilang di semua dashboard |
| `heartbeat` | `{"status": "pong"}` | jawaban untuk pesan `"ping"` dari klien |

Alert lama tidak dikirim ulang lewat WebSocket. Dashboard mengambil alarm yang belum
ditangani dalam 24 jam terakhir lewat `GET /api/alerts/?status=terbuka` setiap kali
tersambung, jadi banner tidak hilang saat halaman dimuat ulang.

---

## Tombol Telegram

Pesan alarm membawa tombol `Saya ke sana` dan `Alarm palsu`; setelah ada yang menuju
lokasi, tombolnya menjadi `Jatuh sungguhan`, `Alarm palsu`, dan `Belum yakin`.
`Alarm palsu` menampilkan pilihan alasan dulu. Backend menerima tekanan tombol lewat
long polling `getUpdates`, karena laptop tidak punya alamat publik untuk webhook,
dan hanya melayani tombol dari grup di `TELEGRAM_CHAT_ID`. Satu token bot hanya bisa
dilayani satu backend; backend kedua menerima `409` dari Telegram dan menunggu.

Balasan (reply) ke pesan alarm di grup ditambahkan ke `caregiver_note` sebagai satu baris
`Nama (Telegram): isi`, lalu disiarkan sebagai `alert_update` dan ditandai reaksi 👍 (atau
balasan teks bila grup tidak mengizinkan reaksi itu). Balasan ke pesan lain, perintah
`/...`, dan pesan dari grup lain diabaikan. Bila catatan gabungannya melebihi 500 huruf,
tidak ada yang disimpan dan pengirim diberi tahu lewat balasan. Bot dalam privacy mode tetap
menerima balasan ke pesannya sendiri, jadi tidak perlu dijadikan admin grup.
