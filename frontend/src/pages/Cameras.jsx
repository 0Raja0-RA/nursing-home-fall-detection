import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Clock, Info, Loader2, Plug, Plus, Power, QrCode, Radar, RefreshCw, ScanEye, Send, Settings2, Trash2, Usb, VideoOff, X } from 'lucide-react';
import { api, bacaGalat, PESAN_TERPUTUS, pesanGalat } from '../api';
import { API_BASE } from '../config';
import { jamDari } from '../statusKamera';
import { msDari, useJam } from '../waktu';
import { useToast } from '../context/toast';
import Dialog from '../components/Dialog';

const ROTASI = [0, 90, 180, 270];

/** Alamat panjang dipotong di tengah, supaya awal (protokol, host) dan akhir (jalur) tetap terlihat. */
const potongTengah = (s, maks = 40) => (s && s.length > maks ? `${s.slice(0, maks - 16)}…${s.slice(-15)}` : s);
const INPUT = 'w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
const LABEL = 'block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5';
const TOMBOL = 'min-h-11 px-4 rounded-xl text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60';
// Pilihan yang sedang terpilih: garis tepi tebal di latar yang sedikit terangkat, bukan blok
// terbalik (prinsip 3).
const PILIHAN_AKTIF = 'bg-slate-100 text-slate-900 border-slate-900 ring-1 ring-inset ring-slate-900 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-100 dark:ring-slate-100';
const TOMBOL_NETRAL = `${TOMBOL} border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800`;

/** Sisipkan nama pengguna dan kata sandi ke alamat rtsp:// atau http://, kalau diisi. */
function gabungSandi(alamat, pengguna, sandi) {
    if (!pengguna) return alamat;
    const m = alamat.match(/^([a-z][a-z0-9+.-]*:\/\/)(.*)$/i);
    if (!m || m[2].split('/')[0].includes('@')) return alamat;
    const kredensial = encodeURIComponent(pengguna) + (sandi ? `:${encodeURIComponent(sandi)}` : '');
    return `${m[1]}${kredensial}@${m[2]}`;
}

const pakaiJaringan = (alamat) => /^(rtsp|https?):\/\//i.test(alamat.trim());

/** Langkah periksa sesuai jenis alamat, dari yang paling sering terjadi. */
function daftarPeriksa(alamat) {
    const a = alamat.trim();
    if (/^https?:\/\//i.test(a)) {
        return [
            'Aplikasi kamera di HP (mis. IP Webcam) sudah menyala dan server-nya sudah dimulai.',
            'HP dan laptop ada di jaringan yang sama. WiFi kampus atau publik sering memblokir koneksi antarperangkat; pakai hotspot.',
            'Alamatnya sama persis dengan yang tampil di layar HP, termasuk port dan /video.',
            'Coba buka alamat itu di browser laptop. Bila tidak tampil di browser, FallDetect juga tidak bisa membukanya.',
        ];
    }
    if (/^rtsp:\/\//i.test(a)) {
        return [
            'Nama pengguna dan sandi kamera benar.',
            'Port RTSP (biasanya 554) dan jalur stream sesuai manual kamera, mis. /stream1.',
            'Kamera dan laptop ada di jaringan yang sama.',
        ];
    }
    if (/^\d+$/.test(a)) {
        return [
            'Tutup aplikasi lain yang memakai kamera: browser, Zoom, atau aplikasi Kamera.',
            'Kamera kedua atau Iriun biasanya berindeks 1 atau 2.',
        ];
    }
    return ['Periksa jalur berkas video. Jalur dibaca di laptop yang menjalankan backend.'];
}

/** Status kamera beserta alasannya, bukan sekadar Terhubung atau Terputus. */
function StatusKameraDaftar({ cam, tanpaKabar }) {
    const ms = msDari(cam.last_frame_at);
    const jam = Number.isFinite(ms) ? jamDari(ms) : null;
    if (tanpaKabar) {
        return (
            <p className="text-xs text-slate-700 dark:text-slate-300">
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 mr-1.5 rounded border border-dashed border-slate-400 font-medium">
                    <VideoOff className="w-3 h-3" aria-hidden="true" /> Tidak diketahui
                </span>
                Server tidak menjawab.
            </p>
        );
    }
    if (!cam.enabled) {
        return (
            <p className="text-xs text-slate-500">
                <span className="font-medium text-slate-700 dark:text-slate-300">Dimatikan.</span> Ruang ini tidak dipantau.
            </p>
        );
    }
    // Backend hanya mengisi dijeda_sampai selama Mode perawatan masih berjalan.
    const jeda = msDari(cam.dijeda_sampai);
    if (cam.is_active && Number.isFinite(jeda)) {
        return (
            <p className="text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 mr-1.5 rounded border border-blue-500 text-blue-800 dark:text-blue-200 font-medium">
                    <Clock className="w-3 h-3" aria-hidden="true" /> Mode perawatan
                </span>
                sampai {jamDari(jeda)}{cam.dijeda_oleh ? `, oleh ${cam.dijeda_oleh}` : ''}. Deteksi dan video dijeda.
            </p>
        );
    }
    if (cam.is_active) {
        return (
            <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1.5" aria-hidden="true" />
                <span className="font-medium text-slate-800 dark:text-slate-200">Terhubung</span>
                {cam.fps > 0 && ` · ${cam.fps.toFixed(1)} fps`}
                {jam && ` · gambar terakhir ${jam}`}
            </p>
        );
    }
    return (
        <p className="text-xs text-slate-700 dark:text-slate-300">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 mr-1.5 rounded border border-dashed border-slate-400 font-medium">
                <VideoOff className="w-3 h-3" aria-hidden="true" /> Terputus
            </span>
            {jam ? `sejak ${jam}` : 'belum pernah mengirim gambar'}.{' '}
            {(cam.source || '').trim().startsWith('perangkat:')
                ? 'Di HP itu, buka halaman FallDetect lalu tekan Mulai kamera, dan biarkan layarnya menyala.'
                : 'Periksa daya, jaringan, dan alamatnya.'}
        </p>
    );
}

/** Gambar diam terakhir kamera, disegarkan berkala. Bukan stream, supaya daftar ini ringan. */
function GambarMini({ cam, t, tanpaKabar = false }) {
    const src = `${API_BASE}/api/cameras/${cam.camera_id}/snapshot?t=${t}`;
    // Alamat gambar berganti setiap beberapa detik, jadi gambar yang tadi gagal
    // otomatis dicoba lagi: kamera yang tadi mati bisa sudah hidup.
    const [srcGagal, setSrcGagal] = useState(null);
    const kosong = tanpaKabar || !cam.is_active || srcGagal === src;
    return (
        <div className="relative aspect-video bg-slate-950 rounded-xl overflow-hidden">
            {kosong ? (
                <div className="absolute inset-0 flex items-center justify-center text-slate-400">
                    <VideoOff className="w-6 h-6" aria-hidden="true" />
                </div>
            ) : (
                <img
                    src={src}
                    alt={`Gambar terakhir ${cam.name}`}
                    onError={() => setSrcGagal(src)}
                    className="absolute inset-0 w-full h-full object-contain"
                />
            )}
        </div>
    );
}

const PRIVASI = [
    { id: 'utuh', label: 'Utuh', arti: 'Video asli tampil di dashboard, foto kejadian, dan klip.' },
    { id: 'buram', label: 'Buram', arti: 'Wajah dan detail tidak terbaca; postur dan kerangka tetap terlihat. Saat ada alarm, perawat bisa membuka video asli 15 detik, dan pembukaannya tercatat.' },
    { id: 'kerangka', label: 'Kerangka saja', arti: 'Hanya kerangka dan kotak deteksi di latar gelap. Saat ada alarm, video asli bisa dibuka 15 detik dan tercatat.' },
];
const labelPrivasi = (id) => PRIVASI.find((p) => p.id === id)?.label || 'Utuh';

/**
 * Isi laci Atur untuk satu kamera: pratinjau dengan rotasi, tampilan video, letak di denah,
 * nama, alamat, nyala/mati, dan hapus. Kabarnya ditulis di dalam laci, karena toast
 * tertutup selama laci terbuka.
 */
function PanelKamera({ cam, t, onUbah, onHapus, tanpaKabar = false }) {
    const [nama, setNama] = useState(cam.name);
    const [alamat, setAlamat] = useState('');
    const [sibuk, setSibuk] = useState('');
    const [kabar, setKabar] = useState(null);

    const ubah = async (isi, label) => {
        setSibuk(label);
        setKabar(null);
        const hasil = await onUbah(cam.camera_id, isi);
        setSibuk('');
        setKabar(hasil === true ? { ok: true, teks: 'Tersimpan.' } : { ok: false, teks: hasil });
        if (hasil === true && isi.source) setAlamat('');
    };

    return (
        // data-simpan-langsung: tiap pilihan di laci ini tersimpan seketika, dan nama serta alamat
        // punya tombol simpannya sendiri, jadi Dialog tidak menanyakan isian saat laci ditutup.
        <div className="space-y-5" data-simpan-langsung>
            <div>
                <StatusKameraDaftar cam={cam} tanpaKabar={tanpaKabar} />
                <div className="mt-2"><GambarMini cam={cam} t={t} tanpaKabar={tanpaKabar} /></div>
                <fieldset className="mt-2">
                    <legend className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                        Putar gambar (searah jarum jam). Model membaca gambar yang sudah diputar.
                    </legend>
                    <div className="flex gap-2">
                        {ROTASI.map((d) => (
                            <button
                                key={d}
                                type="button"
                                aria-pressed={cam.rotate === d}
                                disabled={Boolean(sibuk)}
                                onClick={() => ubah({ rotate: d }, 'rotasi')}
                                className={`min-h-10 flex-1 rounded-lg text-sm font-medium border tabular-nums ${cam.rotate === d
                                    ? PILIHAN_AKTIF
                                    : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                            >
                                {d}&deg;
                            </button>
                        ))}
                    </div>
                </fieldset>
                <fieldset className="mt-3">
                    <legend className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                        Tampilan video. Model tetap membaca gambar asli.
                    </legend>
                    <div className="flex gap-2">
                        {PRIVASI.map((p) => (
                            <button
                                key={p.id}
                                type="button"
                                aria-pressed={(cam.privasi || 'utuh') === p.id}
                                disabled={Boolean(sibuk)}
                                onClick={() => ubah({ privasi: p.id }, 'privasi')}
                                className={`min-h-10 flex-1 rounded-lg text-sm font-medium border ${(cam.privasi || 'utuh') === p.id
                                    ? PILIHAN_AKTIF
                                    : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                    <p className="text-xs text-slate-500 mt-1.5">
                        {PRIVASI.find((p) => p.id === (cam.privasi || 'utuh'))?.arti} Foto kejadian, klip, dan Telegram
                        mengikuti tampilan ini.
                    </p>
                </fieldset>
                <fieldset className="mt-3">
                    <legend className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                        Letak di denah unit pada layar dinding
                    </legend>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        {[['denah_baris', 'Baris'], ['denah_kolom', 'Kolom']].map(([kunci, label]) => (
                            <label key={kunci} className="inline-flex items-center gap-2">
                                {label}
                                <select
                                    value={cam[kunci] || 0}
                                    disabled={Boolean(sibuk)}
                                    onChange={(e) => ubah({ [kunci]: Number(e.target.value) }, 'denah')}
                                    className="bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1.5"
                                >
                                    <option value={0}>–</option>
                                    {Array.from({ length: 8 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                                </select>
                            </label>
                        ))}
                        <span className="text-xs text-slate-500">Kosongkan salah satunya untuk mengeluarkan ruang ini dari denah.</span>
                    </div>
                </fieldset>
            </div>

            <form onSubmit={(e) => { e.preventDefault(); ubah({ name: nama }, 'nama'); }} className="flex flex-col sm:flex-row gap-2 sm:items-end">
                <label className="flex-1">
                    <span className={LABEL}>Nama ruang</span>
                    <input value={nama} onChange={(e) => setNama(e.target.value)} required maxLength={100} className={INPUT} />
                </label>
                <button type="submit" disabled={Boolean(sibuk) || !nama.trim() || nama === cam.name} className={TOMBOL_NETRAL}>
                    {sibuk === 'nama' ? 'Menyimpan…' : 'Simpan nama'}
                </button>
            </form>

            <form onSubmit={(e) => { e.preventDefault(); ubah({ source: alamat.trim() }, 'alamat'); }} className="flex flex-col sm:flex-row gap-2 sm:items-end">
                <label className="flex-1">
                    <span className={LABEL}>Alamat baru</span>
                    <input value={alamat} onChange={(e) => setAlamat(e.target.value)} placeholder={cam.source}
                        className={`${INPUT} font-mono`} inputMode="url" spellCheck={false} autoCapitalize="none" autoCorrect="off" />
                    <span className="block text-xs text-slate-500 mt-1">Kosongkan bila alamatnya tidak berubah. Alamat diperiksa dulu sebelum disimpan.</span>
                </label>
                <button type="submit" disabled={Boolean(sibuk) || !alamat.trim()} className={TOMBOL_NETRAL}>
                    {sibuk === 'alamat' ? 'Memeriksa…' : 'Ganti alamat'}
                </button>
            </form>

            {kabar && (
                <p role="status" className={`text-sm ${kabar.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                    {kabar.teks}
                </p>
            )}

            <div className="flex flex-wrap gap-2 pt-4 border-t border-slate-200 dark:border-slate-800">
                <button type="button" disabled={Boolean(sibuk)} onClick={() => ubah({ enabled: !cam.enabled }, 'nyala')} className={TOMBOL_NETRAL}>
                    <Power className="w-4 h-4" aria-hidden="true" /> {cam.enabled ? 'Matikan kamera' : 'Nyalakan kamera'}
                </button>
                <button type="button" onClick={() => onHapus(cam.camera_id, cam.name)} className={`${TOMBOL_NETRAL} hover:text-red-700 dark:hover:text-red-400`}>
                    <Trash2 className="w-4 h-4" aria-hidden="true" /> Hapus kamera
                </button>
            </div>
        </div>
    );
}

/**
 * Isi laci Tambah kamera: nama, alamat, Tes koneksi, dan Cari kamera. Hasil tes, hasil
 * pencarian, dan galat tampil di dalam laci, dan tombol Tambah kamera menempel di dasarnya.
 */
function FormTambah({ onSelesai, onSambungHP }) {
    const [nama, setNama] = useState('');
    const [alamat, setAlamat] = useState('');
    const [pengguna, setPengguna] = useState('');
    const [sandi, setSandi] = useState('');
    const [pesan, setPesan] = useState(null);          // { tipe: 'error' | 'info', teks, langkah? }
    const [menambah, setMenambah] = useState(false);
    const [memindai, setMemindai] = useState(false);
    const [kandidat, setKandidat] = useState(null);     // hasil pemindaian jaringan
    const [tes, setTes] = useState(null);               // { memuat } atau { hasil, alamat }

    const tambahKamera = async (e) => {
        e.preventDefault();
        if (menambah) return;
        // `required` meloloskan isian berisi spasi saja; tanpa pesan ini tombolnya tampak mati.
        if (!nama.trim() || !alamat.trim()) {
            setPesan({ tipe: 'error', teks: !nama.trim() ? 'Isi nama ruangnya dulu.' : 'Isi alamat kameranya dulu.' });
            return;
        }
        if (sandi && !pengguna) {
            setPesan({ tipe: 'error', teks: 'Isi nama pengguna kamera juga, atau kosongkan kata sandinya.' });
            return;
        }
        setMenambah(true);
        setPesan(null);
        try {
            const r = await api('/api/cameras/', {
                method: 'POST',
                json: { name: nama.trim(), source: gabungSandi(alamat.trim(), pengguna.trim(), sandi), rotate: 0 },
            });
            if (!r.ok) {
                setPesan({ tipe: 'error', teks: await bacaGalat(r) });
                return;
            }
            // Laci ditutup oleh pemanggil, jadi isian tidak perlu dikosongkan di sini.
            onSelesai(nama.trim());
        } catch {
            setPesan({ tipe: 'error', teks: PESAN_TERPUTUS });
        } finally {
            setMenambah(false);
        }
    };

    // Dua sumber kamera dicari sekaligus:
    //  - perangkat lokal (webcam laptop, Iriun lewat USB/WiFi) yang muncul sebagai indeks
    //  - perangkat di jaringan (IP Webcam di HP), yang alamatnya berubah tiap pindah WiFi
    // Keduanya digabung di satu tombol supaya tidak perlu menebak harus menekan yang mana.
    const pindaiJaringan = async () => {
        setMemindai(true);
        setPesan(null);
        setKandidat(null);
        try {
            const [rLokal, rJaringan] = await Promise.all([
                api('/api/cameras/devices'),
                api('/api/cameras/scan', { method: 'POST' }),
            ]);
            if (!rJaringan.ok) {
                setPesan({ tipe: 'error', teks: await bacaGalat(rJaringan) });
                return;
            }
            const jaringan = await rJaringan.json();
            const lokal = rLokal.ok ? await rLokal.json() : [];
            setKandidat({ lokal, jaringan });

            if (lokal.length === 0 && jaringan.candidates.length === 0) {
                setPesan({
                    tipe: 'info',
                    teks: `Tidak ada kamera ditemukan di ${jaringan.subnets.join(', ') || 'jaringan ini'}, `
                        + 'dan tidak ada kamera yang terpasang di komputer ini.',
                    langkah: [
                        'Aplikasi kamera di HP sudah menyala dan server-nya sudah dimulai.',
                        'HP dan laptop ada di jaringan yang sama. WiFi kampus biasanya memblokir koneksi antarperangkat; nyalakan hotspot di laptop lalu sambungkan HP ke sana.',
                        'Tekan Cari kamera lagi setelah keduanya siap, atau ketik alamat dari layar HP lalu tekan Tes koneksi.',
                    ],
                });
            }
        } catch {
            setPesan({ tipe: 'error', teks: PESAN_TERPUTUS });
        } finally {
            setMemindai(false);
        }
    };

    /** Buka alamat dan tampilkan gambarnya sebelum kamera disimpan. */
    const tesKoneksi = async () => {
        const sumber = gabungSandi(alamat.trim(), pengguna.trim(), sandi);
        if (!alamat.trim()) {
            setPesan({ tipe: 'error', teks: 'Isi alamat kamera dulu, lalu tekan Tes koneksi.' });
            return;
        }
        setPesan(null);
        setTes({ memuat: true });
        try {
            const r = await api('/api/cameras/tes', { method: 'POST', json: { source: sumber } });
            if (!r.ok) throw new Error(await bacaGalat(r));
            setTes({ hasil: await r.json(), alamat: alamat.trim() });
        } catch (err) {
            setTes(null);
            setPesan({ tipe: 'error', teks: err instanceof TypeError ? PESAN_TERPUTUS : err.message });
        }
    };

    const pilihKandidat = (source) => {
        setAlamat(source);
        setKandidat(null);
        setTes(null);
    };

    return (
        <form onSubmit={tambahKamera} className="space-y-4">
            <label className="block">
                <span className={LABEL}>Nama ruang</span>
                <input value={nama} onChange={(e) => setNama(e.target.value)} required maxLength={100} readOnly={menambah}
                    placeholder="Contoh: Kamar 101" className={INPUT} />
            </label>
            <label className="block">
                <span className={LABEL}>Alamat kamera</span>
                <input value={alamat} onChange={(e) => setAlamat(e.target.value)} required readOnly={menambah}
                    placeholder="http://192.168.43.1:8080/video" inputMode="url" spellCheck={false} autoCapitalize="none" autoCorrect="off"
                    className={`${INPUT} font-mono`} />
                <span className="block text-xs text-slate-500 mt-1">
                    Webcam laptop: <code>0</code>. Kamera HP (IP Webcam): <code>http://IP-HP:8080/video</code>.
                    CCTV: <code>rtsp://IP:554/stream1</code>. Tidak tahu alamatnya? Tekan Cari kamera.
                </span>
            </label>

            {pakaiJaringan(alamat) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label>
                        <span className={LABEL}>Nama pengguna kamera <span className="font-normal text-slate-500">(opsional)</span></span>
                        <input value={pengguna} onChange={(e) => setPengguna(e.target.value)} autoComplete="off"
                            spellCheck={false} autoCapitalize="none" autoCorrect="off" className={INPUT} />
                    </label>
                    <label>
                        <span className={LABEL}>Kata sandi kamera <span className="font-normal text-slate-500">(opsional)</span></span>
                        <input type="password" value={sandi} onChange={(e) => setSandi(e.target.value)} autoComplete="new-password" className={INPUT} />
                        <span className="block mt-1 text-xs text-slate-500">Disimpan di server dan tidak ditampilkan lagi.</span>
                    </label>
                </div>
            )}

            <div className="flex flex-wrap gap-2">
                <button type="button" onClick={tesKoneksi} disabled={tes?.memuat} className={TOMBOL_NETRAL}>
                    {tes?.memuat ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Plug className="w-4 h-4" aria-hidden="true" />}
                    Tes koneksi
                </button>
                <button type="button" onClick={pindaiJaringan} disabled={memindai} className={TOMBOL_NETRAL}>
                    {memindai ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Radar className="w-4 h-4" aria-hidden="true" />}
                    {memindai ? 'Mencari…' : 'Cari kamera'}
                </button>
            </div>
            {/* Cari kamera tidak bisa mengenali HP mana milik siapa; Sambungkan HP bisa. */}
            <p className="text-xs text-slate-600 dark:text-slate-400">
                HP tanpa aplikasi kamera?{' '}
                <button type="button" onClick={onSambungHP} className="font-medium text-slate-800 dark:text-slate-200 underline underline-offset-2">
                    Sambungkan HP lewat QR
                </button>
                , lalu pilih HP Anda dari namanya.
            </p>

            {/* Hasil Tes koneksi: gambar pratinjau, atau sebab dan daftar periksa. */}
            {tes?.hasil && (
                <div role="status" className="p-3 rounded-xl border border-slate-300 dark:border-slate-700 text-sm space-y-2">
                    <div className="flex items-start justify-between gap-2">
                        {tes.hasil.ok ? (
                            <p className="font-semibold inline-flex items-center gap-2">
                                <CheckCircle2 className="w-4 h-4 text-emerald-600" aria-hidden="true" /> Terhubung
                            </p>
                        ) : (
                            <p className="font-semibold text-red-700 dark:text-red-400">Belum terhubung: {tes.hasil.pesan}</p>
                        )}
                        <button type="button" onClick={() => setTes(null)} aria-label="Tutup hasil tes" className="p-1 -m-1 rounded hover:bg-black/5 dark:hover:bg-white/10">
                            <X className="w-4 h-4" aria-hidden="true" />
                        </button>
                    </div>
                    {tes.hasil.ok ? (
                        <>
                            <img src={`data:image/jpeg;base64,${tes.hasil.gambar}`} alt="Pratinjau kamera"
                                className="w-full rounded-lg bg-slate-950" />
                            <p className="text-slate-600 dark:text-slate-400 tabular-nums">
                                {tes.hasil.lebar} × {tes.hasil.tinggi} piksel
                                {tes.hasil.fps ? `, sekitar ${String(tes.hasil.fps).replace('.', ',')} gambar per detik` : ''}.
                                Gambar pertama {String(tes.hasil.detik_gambar_pertama).replace('.', ',')} detik.
                            </p>
                            <p className="text-xs text-slate-500">
                                Gambar miring atau terbalik? Tambahkan dulu, lalu atur rotasinya di Atur.
                                {tes.hasil.tinggi > tes.hasil.lebar ? ' Gambar tegak cocok untuk kamera HP yang dipasang berdiri.' : ''}
                            </p>
                        </>
                    ) : (
                        <>
                            <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Periksa:</p>
                            <ol className="list-decimal pl-5 space-y-1 text-slate-700 dark:text-slate-300">
                                {daftarPeriksa(tes.alamat).map((l) => <li key={l}>{l}</li>)}
                            </ol>
                        </>
                    )}
                </div>
            )}

            {/* Cari kamera tidak menemukan apa pun: langkah periksanya. */}
            {pesan?.tipe === 'info' && (
                <div role="status" className="p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-sm text-slate-700 dark:text-slate-300 flex items-start gap-2">
                    <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="flex-1">
                        {pesan.teks}
                        {pesan.langkah && (
                            <ol className="list-decimal pl-5 mt-2 space-y-1">
                                {pesan.langkah.map((l) => <li key={l}>{l}</li>)}
                            </ol>
                        )}
                    </span>
                    <button type="button" onClick={() => setPesan(null)} aria-label="Tutup pesan" className="p-1 -m-1 rounded hover:bg-black/5 dark:hover:bg-white/10">
                        <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                </div>
            )}

            {/* Kamera yang ditemukan: terpasang di komputer ini, dan di jaringan. */}
            {kandidat && (kandidat.lokal.length > 0 || kandidat.jaringan.candidates.length > 0) && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    {kandidat.lokal.length > 0 && (
                        <>
                            <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 font-semibold text-sm flex items-center gap-2">
                                <Usb className="w-4 h-4" aria-hidden="true" />
                                Terpasang di komputer ini
                                <span className="font-normal text-slate-500">(webcam, Iriun)</span>
                            </div>
                            <div className="divide-y divide-slate-200 dark:divide-slate-800">
                                {kandidat.lokal.map((d) => (
                                    <button key={d.source} type="button" disabled={d.in_use} onClick={() => pilihKandidat(d.source)}
                                        className="w-full px-3 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 disabled:opacity-50 disabled:hover:bg-transparent transition-colors text-left">
                                        <span className="min-w-0">
                                            <span className="block font-medium text-sm">
                                                {d.label}
                                                {d.driver && <span className="text-slate-500 font-normal"> · {d.driver}</span>}
                                            </span>
                                            <span className="block text-xs text-slate-500 font-mono break-all">sumber: {d.source} — {d.name}</span>
                                        </span>
                                        <span className="text-xs font-medium underline underline-offset-2 whitespace-nowrap">
                                            {d.in_use ? 'Sudah dipakai' : 'Pakai kamera ini'}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </>
                    )}

                    {kandidat.jaringan.candidates.length > 0 && (
                        <>
                            <div className="px-3 py-2.5 border-y border-slate-200 dark:border-slate-800 font-semibold text-sm flex items-center gap-2">
                                <Radar className="w-4 h-4" aria-hidden="true" />
                                Ditemukan di jaringan
                                <span className="font-normal text-slate-500">
                                    ({kandidat.jaringan.subnets.join(', ')} · {kandidat.jaringan.duration_sec}s)
                                </span>
                            </div>
                            <div className="divide-y divide-slate-200 dark:divide-slate-800">
                                {kandidat.jaringan.candidates.map((k) => (
                                    <button key={`${k.ip}:${k.port}`} type="button" onClick={() => pilihKandidat(k.source)}
                                        className="w-full px-3 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors text-left">
                                        <span className="min-w-0">
                                            <span className="block font-medium text-sm">{k.label}</span>
                                            <span className="block text-xs text-slate-500 font-mono break-all">{k.source}</span>
                                        </span>
                                        <span className="text-xs font-medium underline underline-offset-2 whitespace-nowrap">Pakai alamat ini</span>
                                    </button>
                                ))}
                            </div>
                        </>
                    )}
                </div>
            )}

            <p className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-400">
                <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                Sebelum memasang kamera, beri tahu penghuni dan keluarganya, dan pasang pemberitahuan bahwa ruang itu dipantau kamera.
            </p>

            {/* Menempel di dasar laci, beserta galatnya, supaya tetap terlihat walau hasil
                tes atau pencarian membuat isi laci memanjang. */}
            <div className="sticky bottom-0 -mx-4 -mb-4 px-4 py-3 space-y-2 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                {pesan?.tipe === 'error' && (
                    <p role="alert" className="text-sm text-red-700 dark:text-red-400 wrap-anywhere">{pesan.teks}</p>
                )}
                <button type="submit" disabled={menambah} className={`${TOMBOL} w-full bg-emerald-700 hover:bg-emerald-800 text-white`}>
                    {menambah
                        ? <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Memeriksa alamat…</>
                        : <><Plus className="w-4 h-4" aria-hidden="true" /> Tambah kamera</>}
                </button>
            </div>
        </form>
    );
}

/** Sisa detik menjadi m:dd. */
const menitDetik = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Kapan perangkat terakhir mengirim gambar, dari detik yang lalu. */
function terakhirKirim(detik) {
    if (detik == null) return 'belum pernah mengirim gambar';
    if (detik < 60) return 'terakhir mengirim baru saja';
    if (detik < 3600) return `terakhir mengirim ${Math.floor(detik / 60)} menit lalu`;
    return `terakhir mengirim ${Math.floor(detik / 3600)} jam lalu`;
}

const JENIS_ALAMAT = { lan: 'Wi-Fi yang sama', internet: 'Lewat internet', atur: 'ALAMAT_HP', isian: 'Alamat Anda' };

/** Gambar terakhir sebuah HP, disegarkan setiap daftar perangkat dimuat ulang. */
function GambarHP({ p, putaran }) {
    const src = `${API_BASE}/api/sambung/perangkat/${p.id}/gambar?t=${putaran}`;
    const [srcGagal, setSrcGagal] = useState(null);
    const kosong = !p.tersambung || srcGagal === src;
    return (
        <div className="relative aspect-[3/4] bg-slate-950 rounded-lg overflow-hidden">
            {kosong ? (
                <div className="absolute inset-0 flex items-center justify-center text-slate-400">
                    <VideoOff className="w-5 h-5" aria-hidden="true" />
                </div>
            ) : (
                <img src={src} alt={`Gambar dari ${p.nama}`} onError={() => setSrcGagal(src)}
                    className="absolute inset-0 w-full h-full object-contain" />
            )}
        </div>
    );
}

/**
 * Langkah 3 laci Sambungkan HP: QR undangan grup Telegram dari TELEGRAM_LINK_GRUP, untuk HP
 * yang ingin menerima alarm. Tidak tampil bila tautannya kosong. QR ini tidak berganti.
 */
function BagianTelegram({ grup }) {
    if (!grup || (!grup.tersedia && !grup.catatan)) return null;
    return (
        <section aria-labelledby="judul-telegram-hp" className="space-y-3">
            <div>
                <h3 id="judul-telegram-hp" className="font-semibold">3. Terima alarm di Telegram</h3>
                <p className="text-xs text-slate-500">Pindai dengan HP yang akan menerima alarm, lalu masuk ke grupnya.</p>
            </div>
            {grup.tersedia ? (
                <div className="flex flex-col sm:flex-row gap-4">
                    <img src={grup.qr} alt="QR undangan grup Telegram" width="192" height="192"
                        className="w-48 h-48 shrink-0 rounded-xl bg-white border border-slate-200 dark:border-slate-700" />
                    <div className="min-w-0 space-y-2 text-sm">
                        <p className="text-slate-800 dark:text-slate-200">Semua anggota grup menerima pesan alarm beserta fotonya.</p>
                        <a href={grup.tautan} target="_blank" rel="noopener noreferrer" className={TOMBOL_NETRAL}>
                            <Send className="w-4 h-4" aria-hidden="true" /> Buka di Telegram
                        </a>
                        <p className="text-xs text-slate-500">Untuk dashboard yang dibuka di HP itu sendiri.</p>
                        {!grup.bot_siap && (
                            <p className="p-3 rounded-xl border border-dashed border-slate-400 dark:border-slate-500 text-slate-800 dark:text-slate-100">
                                <b className="font-semibold">Laptop ini belum mengirim alarm ke grup.</b> Isi{' '}
                                <code>TELEGRAM_BOT_TOKEN</code> dan <code>TELEGRAM_CHAT_ID</code> di <code>backend/.env</code>,
                                lalu jalankan ulang backend.
                            </p>
                        )}
                        <p className="text-xs text-slate-500">
                            Siapa pun yang memindai QR ini bisa masuk grup. Jangan tampilkan di foto atau video yang dibagikan.
                        </p>
                    </div>
                </div>
            ) : (
                <p className="p-3 rounded-xl border border-dashed border-slate-400 dark:border-slate-500 text-sm text-slate-800 dark:text-slate-100">
                    {grup.catatan}
                </p>
            )}
        </section>
    );
}

/**
 * Isi laci Sambungkan HP. QR membuka halaman /sambung di HP, tempat pemiliknya menulis nama
 * HP itu dan menyalakan kameranya. HP yang tersambung tampil di bawah dengan nama dan
 * gambarnya, jadi setiap orang memilih HP-nya sendiri, bukan menebak alamat IP. Pakai sebagai
 * kamera mendaftarkannya di Daftar Kamera seperti kamera lain.
 */
function PanelSambungHP({ onKameraBaru }) {
    const [qr, setQr] = useState(null);                 // jawaban POST /api/sambung/kode
    const [berlakuSampai, setBerlakuSampai] = useState(0);
    const [pilihan, setPilihan] = useState(0);          // indeks alamat yang QR-nya tampil
    const [memuatQr, setMemuatQr] = useState(false);
    const [galatQr, setGalatQr] = useState('');
    const [dasar, setDasar] = useState('');             // alamat laptop yang ditulis sendiri
    const [perangkat, setPerangkat] = useState(null);
    const [galatPerangkat, setGalatPerangkat] = useState('');
    const [kabar, setKabar] = useState(null);           // { tipe: 'ok' | 'galat', teks }
    const [sibuk, setSibuk] = useState('');             // id perangkat yang sedang diproses
    const [putaran, setPutaran] = useState(0);          // penyegar gambar HP
    const [grup, setGrup] = useState(null);             // jawaban GET /api/sambung/telegram
    const sekarang = useJam(1000);

    useEffect(() => {
        // QR grup tidak berganti, jadi cukup diambil sekali. Gagal dimuat: bagiannya tidak tampil.
        let batal = false;
        api('/api/sambung/telegram')
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => { if (!batal) setGrup(d); })
            .catch(() => {});
        return () => { batal = true; };
    }, []);

    const buatQr = useCallback(async (alamatDasar) => {
        setMemuatQr(true);
        setGalatQr('');
        try {
            const r = await api('/api/sambung/kode', { method: 'POST', json: alamatDasar ? { dasar: alamatDasar } : {} });
            if (!r.ok) throw new Error(await bacaGalat(r));
            const d = await r.json();
            setQr(d);
            setPilihan(0);
            setBerlakuSampai(Date.now() + d.berlaku_detik * 1000);
        } catch (err) {
            // Tanpa QR, QR baru tidak dibuat sendiri berulang-ulang; tombol Coba lagi yang memintanya.
            setQr(null);
            setGalatQr(pesanGalat(err));
        } finally {
            setMemuatQr(false);
        }
    }, []);

    const ambilPerangkat = useCallback(async () => {
        try {
            const r = await api('/api/sambung/perangkat');
            if (!r.ok) throw new Error(await bacaGalat(r));
            setPerangkat(await r.json());
            setGalatPerangkat('');
            setPutaran((n) => n + 1);
        } catch (err) {
            setGalatPerangkat(pesanGalat(err));
        }
    }, []);

    useEffect(() => {
        // setState-nya terjadi di callback async setelah fetch selesai, bukan sinkron.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        buatQr('');
        ambilPerangkat();
        const timer = setInterval(ambilPerangkat, 1500);
        return () => clearInterval(timer);
    }, [buatQr, ambilPerangkat]);

    // QR yang habis masa berlakunya diganti sendiri selama laci terbuka.
    const sisa = qr ? Math.max(0, Math.round((berlakuSampai - sekarang) / 1000)) : 0;
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        if (qr && sisa === 0 && !memuatQr) buatQr(dasar.trim());
    }, [qr, sisa, memuatQr, buatQr, dasar]);

    const alamat = qr?.alamat || [];
    const terpilih = alamat[pilihan] || alamat[0];

    const pakai = async (p) => {
        setSibuk(p.id);
        setKabar(null);
        try {
            const r = await api('/api/cameras/', { method: 'POST', json: { name: p.nama, source: p.source, rotate: 0 } });
            if (!r.ok) throw new Error(await bacaGalat(r));
            setKabar({ tipe: 'ok', teks: `${p.nama} sekarang kamera di Daftar Kamera. Videonya tampil buram; ubah lewat Atur.` });
            onKameraBaru();
            ambilPerangkat();
        } catch (err) {
            setKabar({ tipe: 'galat', teks: pesanGalat(err) });
        } finally {
            setSibuk('');
        }
    };

    const lupakan = async (p) => {
        if (!window.confirm(`Lupakan ${p.nama}? HP itu harus memindai QR baru untuk menyambung lagi.`)) return;
        setSibuk(p.id);
        setKabar(null);
        try {
            const r = await api(`/api/sambung/perangkat/${p.id}`, { method: 'DELETE' });
            if (!r.ok && r.status !== 204) throw new Error(await bacaGalat(r));
            ambilPerangkat();
        } catch (err) {
            setKabar({ tipe: 'galat', teks: pesanGalat(err) });
        } finally {
            setSibuk('');
        }
    };

    return (
        <>
            <section aria-labelledby="judul-qr-hp" className="space-y-3">
                <h3 id="judul-qr-hp" className="font-semibold">1. Pindai QR ini dengan kamera HP</h3>
                {terpilih ? (
                    <div className="flex flex-col sm:flex-row gap-4">
                        <img src={terpilih.qr} alt="QR halaman sambung untuk HP" width="192" height="192"
                            className="w-48 h-48 shrink-0 rounded-xl bg-white border border-slate-200 dark:border-slate-700" />
                        <div className="min-w-0 space-y-2 text-sm">
                            <p className="text-slate-800 dark:text-slate-200">{terpilih.keterangan}</p>
                            <p className="text-xs text-slate-500 font-mono break-all">{terpilih.url}/sambung</p>
                            <p className="text-xs text-slate-500 tabular-nums">
                                Berlaku {menitDetik(sisa)} lagi, lalu berganti sendiri.
                            </p>
                            {alamat.length > 1 && (
                                <div className="space-y-1.5">
                                    <p className="text-xs font-medium text-slate-600 dark:text-slate-400">HP tidak bisa membukanya? Coba alamat lain:</p>
                                    <div className="flex flex-wrap gap-2">
                                        {alamat.map((a, i) => (
                                            <button key={a.url} type="button" onClick={() => setPilihan(i)} aria-pressed={a === terpilih}
                                                className={`min-h-9 px-3 rounded-lg border text-xs font-medium ${a === terpilih
                                                    ? PILIHAN_AKTIF : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
                                                {JENIS_ALAMAT[a.jenis]} · {a.url.replace(/^https?:\/\//, '')}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                ) : memuatQr ? (
                    <p role="status" className="text-sm text-slate-500 inline-flex items-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Membuat QR…
                    </p>
                ) : null}

                {qr && qr.catatan && (
                    <p className={alamat.length
                        ? 'text-xs text-slate-600 dark:text-slate-400'
                        : 'p-3 rounded-xl border border-dashed border-slate-400 dark:border-slate-500 text-sm text-slate-800 dark:text-slate-100'}>
                        {alamat.length ? 'Wi-Fi yang sama belum bisa dipakai: ' : <b className="font-semibold">Belum ada alamat yang bisa dibuka HP. </b>}
                        {qr.catatan}
                    </p>
                )}
                {galatQr && (
                    <div role="alert" className="p-3 rounded-xl border border-dashed border-slate-400 dark:border-slate-500 text-sm space-y-2">
                        <p><b className="font-semibold">QR belum bisa dibuat.</b> {galatQr}</p>
                        <button type="button" onClick={() => buatQr(dasar.trim())} className={TOMBOL_NETRAL}>
                            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Coba lagi
                        </button>
                    </div>
                )}

                <details className="rounded-xl border border-slate-200 dark:border-slate-800 px-3 text-sm">
                    <summary className="cursor-pointer font-medium min-h-11 flex items-center">QR tidak terbuka di HP?</summary>
                    <ol className="list-decimal pl-5 pb-1 space-y-1.5 text-slate-700 dark:text-slate-300">
                        <li>HP dan laptop harus di Wi-Fi yang sama. Wi-Fi kampus atau kantor sering memblokir sambungan antarperangkat: nyalakan hotspot di HP, sambungkan laptop ke hotspot itu, lalu buat QR baru.</li>
                        <li>HP menampilkan peringatan sertifikat karena sertifikatnya dibuat laptop ini sendiri. Di Chrome pilih Lanjutan, lalu lanjutkan ke alamat itu. Di Safari pilih Tampilkan Detail, lalu kunjungi situs web ini.</li>
                        <li>Saat backend pertama menyala, Windows bisa menanyakan izin firewall untuk Python. Izinkan, termasuk untuk jaringan publik bila Wi-Fi rumah tercatat sebagai jaringan publik.</li>
                        <li>Masih belum terbuka? Tulis alamat IP laptop (lihat <code>ipconfig</code>) beserta port 8443 di bawah.</li>
                    </ol>
                    {/* Alamat ini bukan isian yang perlu disimpan, jadi menutup laci tidak bertanya dulu. */}
                    <form data-simpan-langsung className="py-3 flex gap-2"
                        onSubmit={(e) => { e.preventDefault(); if (dasar.trim()) buatQr(dasar.trim()); }}>
                        <label className="flex-1 min-w-0">
                            <span className="sr-only">Alamat laptop</span>
                            <input value={dasar} onChange={(e) => setDasar(e.target.value)} placeholder="192.168.1.5:8443"
                                inputMode="url" spellCheck={false} autoCapitalize="none" autoCorrect="off" maxLength={200}
                                className={`${INPUT} font-mono`} />
                        </label>
                        <button type="submit" disabled={memuatQr || !dasar.trim()} className={`${TOMBOL_NETRAL} shrink-0`}>
                            <QrCode className="w-4 h-4" aria-hidden="true" /> Buat QR
                        </button>
                    </form>
                    {qr?.kode && (
                        <p className="pb-3 text-xs text-slate-600 dark:text-slate-400">
                            Backend di Docker tidak bisa membuka webcam laptop.{' '}
                            <a href={`${API_BASE}/sambung#k=${qr.kode}`} target="_blank" rel="noopener noreferrer"
                                className="font-medium text-slate-800 dark:text-slate-200 underline underline-offset-2">
                                Pakai webcam laptop ini lewat browser
                            </a>
                            {' '}(terbuka di tab baru; biarkan tab itu terbuka).
                        </p>
                    )}
                </details>
            </section>

            <section aria-labelledby="judul-daftar-hp" className="space-y-3">
                <div>
                    <h3 id="judul-daftar-hp" className="font-semibold">2. Pilih HP Anda</h3>
                    <p className="text-xs text-slate-500">Nama ditulis di HP masing-masing. Pakai hanya HP yang Anda kenali.</p>
                </div>
                {kabar && (
                    <p role={kabar.tipe === 'galat' ? 'alert' : 'status'}
                        className={`text-sm flex items-start gap-2 ${kabar.tipe === 'galat' ? 'text-red-700 dark:text-red-400' : 'text-slate-800 dark:text-slate-200'}`}>
                        {kabar.tipe === 'ok' && <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600" aria-hidden="true" />}
                        <span className="wrap-anywhere">{kabar.teks}</span>
                    </p>
                )}
                {galatPerangkat && (
                    <p role="alert" className="text-sm text-slate-800 dark:text-slate-100">
                        <b className="font-semibold">Daftar HP tidak bisa dimuat.</b> {galatPerangkat}
                    </p>
                )}
                {perangkat === null ? (
                    galatPerangkat ? null : <p role="status" className="text-sm text-slate-500">Memuat daftar HP…</p>
                ) : perangkat.length === 0 ? (
                    <p className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 text-sm text-slate-600 dark:text-slate-400">
                        Belum ada HP yang tersambung. Setelah QR dipindai dan Mulai kamera ditekan di HP, namanya muncul di sini.
                    </p>
                ) : (
                    <ul className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800">
                        {perangkat.map((p) => (
                            <li key={p.id} className="p-3 flex gap-3">
                                <div className="w-20 shrink-0"><GambarHP p={p} putaran={putaran} /></div>
                                <div className="min-w-0 flex-1 space-y-1.5">
                                    <div>
                                        <p className="font-semibold wrap-anywhere">{p.nama}</p>
                                        {p.model && p.model !== p.nama && <p className="text-xs text-slate-500 wrap-anywhere">{p.model}</p>}
                                    </div>
                                    {p.tersambung ? (
                                        <p className="text-xs text-slate-600 dark:text-slate-400">
                                            <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1.5" aria-hidden="true" />
                                            <span className="font-medium text-slate-800 dark:text-slate-200">Tersambung</span>, mengirim gambar
                                        </p>
                                    ) : (
                                        <p className="text-xs text-slate-700 dark:text-slate-300">
                                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 mr-1.5 rounded border border-dashed border-slate-400 font-medium">
                                                <VideoOff className="w-3 h-3" aria-hidden="true" /> Tidak tersambung
                                            </span>
                                            {terakhirKirim(p.detik_terakhir)}
                                        </p>
                                    )}
                                    {p.kamera_id ? (
                                        <p className="text-xs text-slate-700 dark:text-slate-300 inline-flex items-start gap-1.5">
                                            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" aria-hidden="true" />
                                            <span>Dipakai sebagai kamera <b className="font-semibold wrap-anywhere">{p.kamera_nama}</b> ({p.kamera_id})</span>
                                        </p>
                                    ) : (
                                        <div className="flex flex-wrap gap-2 pt-0.5">
                                            <button type="button" onClick={() => pakai(p)} disabled={!p.tersambung || sibuk === p.id}
                                                className={p.tersambung ? `${TOMBOL} bg-emerald-700 hover:bg-emerald-800 text-white` : TOMBOL_NETRAL}>
                                                {sibuk === p.id ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
                                                Pakai sebagai kamera
                                            </button>
                                            <button type="button" onClick={() => lupakan(p)} disabled={sibuk === p.id}
                                                aria-label={`Lupakan ${p.nama}`} title={`Lupakan ${p.nama}`}
                                                className={`${TOMBOL_NETRAL} px-3 hover:text-red-700 dark:hover:text-red-400`}>
                                                <Trash2 className="w-4 h-4" aria-hidden="true" />
                                            </button>
                                        </div>
                                    )}
                                    {!p.kamera_id && !p.tersambung && (
                                        <p className="text-xs text-slate-500">Tekan Mulai kamera di HP itu dulu.</p>
                                    )}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <BagianTelegram grup={grup} />
        </>
    );
}

export default function Cameras() {
    const kabari = useToast();
    const [cameras, setCameras] = useState([]);
    const [tambah, setTambah] = useState(false);        // laci Tambah kamera terbuka
    const [sambung, setSambung] = useState(false);      // laci Sambungkan HP terbuka
    const [atur, setAtur] = useState(null);             // id kamera yang laci Atur-nya terbuka
    // memuat | siap | galat. Galat bukan "belum ada kamera", dan status kartu dari polling
    // terakhir tidak boleh tampil Terhubung selama server tidak menjawab.
    const [statusDaftar, setStatusDaftar] = useState('memuat');
    const [galatDaftar, setGalatDaftar] = useState('');
    const [terakhirOk, setTerakhirOk] = useState(null);
    const tanpaKabar = statusDaftar === 'galat';
    const t = useJam(5000);

    const ambilDaftar = useCallback(async () => {
        try {
            const r = await api('/api/cameras/');
            if (!r.ok) throw new Error(await bacaGalat(r));
            setCameras(await r.json());
            setStatusDaftar('siap');
            setTerakhirOk(Date.now());
        } catch (err) {
            // Daftar disegarkan tiap 3 detik; keadaannya tampil di halaman, bukan toast berulang.
            setStatusDaftar('galat');
            setGalatDaftar(pesanGalat(err));
        }
    }, []);

    // Muat daftar di awal, lalu segarkan berkala supaya status Terhubung/Terputus ikut hidup.
    useEffect(() => {
        // setState-nya terjadi di callback async setelah fetch selesai, bukan sinkron.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        ambilDaftar();
        const timer = setInterval(ambilDaftar, 3000);
        return () => clearInterval(timer);
    }, [ambilDaftar]);

    /** Returns: true kalau berhasil, atau pesan galat. */
    const ubahKamera = async (id, isi) => {
        try {
            const r = await api(`/api/cameras/${id}`, { method: 'PATCH', json: isi });
            if (!r.ok) return bacaGalat(r);
            await ambilDaftar();
            return true;
        } catch {
            return PESAN_TERPUTUS;
        }
    };

    const hapusKamera = async (id, namaKamera) => {
        // Satu klik tidak boleh langsung menghentikan pemantauan sebuah ruangan.
        const setuju = window.confirm(
            `Hapus ${namaKamera}? Kamera berhenti memantau dan dihapus dari daftar. Riwayat insidennya tetap tersimpan.`,
        );
        if (!setuju) return;
        // Laci ditutup dulu, supaya toast hasilnya tidak tertutup laci.
        setAtur(null);
        try {
            const r = await api(`/api/cameras/${id}`, { method: 'DELETE' });
            if (!r.ok && r.status !== 204) kabari(`${namaKamera} gagal dihapus: ${await bacaGalat(r)}`, 'galat');
            else kabari(`${namaKamera} dihapus. Riwayat insidennya tetap tersimpan.`);
            await ambilDaftar();
        } catch {
            kabari(PESAN_TERPUTUS, 'galat');
        }
    };

    const camAtur = cameras.find((c) => c.camera_id === atur);

    return (
        <div className="p-4 md:p-8 w-full max-w-full min-w-0">
            <div className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="text-xl md:text-2xl font-bold">Daftar Kamera</h1>
                    <p className="text-xs md:text-sm text-slate-500">
                        Satu kamera untuk satu ruang.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0 self-start sm:self-auto">
                    <button type="button" onClick={() => setSambung(true)} aria-haspopup="dialog" className={TOMBOL_NETRAL}>
                        <QrCode className="w-4 h-4" aria-hidden="true" /> Sambungkan HP
                    </button>
                    <button type="button" onClick={() => setTambah(true)} aria-haspopup="dialog"
                        className={`${TOMBOL} bg-emerald-700 hover:bg-emerald-800 text-white`}>
                        <Plus className="w-4 h-4" aria-hidden="true" /> Tambah kamera
                    </button>
                </div>
            </div>

            {tanpaKabar && (
                <div role="alert" className="mb-4 p-3 rounded-xl border border-dashed border-slate-400 dark:border-slate-500 bg-white dark:bg-slate-900 text-sm text-slate-800 dark:text-slate-100 wrap-anywhere">
                    <b className="font-semibold">Daftar kamera tidak bisa dimuat{terakhirOk ? `; status di bawah dari ${jamDari(terakhirOk)}` : ''}.</b>{' '}
                    {galatDaftar} Halaman mencoba lagi setiap 3 detik.
                </div>
            )}

            {/* Daftar kamera: kartu di semua lebar layar, supaya status dan tombolnya tetap
                terlihat di HP. Tambah dan Atur membuka laci, jadi kartunya tidak pernah memanjang. */}
            {cameras.length === 0 ? (
                statusDaftar === 'siap' ? (
                    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
                        Belum ada kamera terdaftar. Tekan Tambah kamera untuk memasang yang pertama.
                    </div>
                ) : statusDaftar === 'memuat' ? (
                    <p role="status" className="p-8 text-center text-sm text-slate-500">Memuat daftar kamera…</p>
                ) : null
            ) : (
                <ul className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    {cameras.map((cam) => (
                        <li key={cam.camera_id} className={`bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-sm ${cam.is_active || !cam.enabled
                            ? 'border-slate-200 dark:border-slate-800'
                            : 'border-dashed border-slate-400 dark:border-slate-600'}`}>
                            <div className="flex gap-4">
                                <div className="w-32 sm:w-40 shrink-0">
                                    <GambarMini cam={cam} t={t} tanpaKabar={tanpaKabar} />
                                </div>
                                <div className="min-w-0 flex-1 space-y-1.5">
                                    <div className="flex items-start justify-between gap-2">
                                        {/* Dua baris sebelum dipotong; nama lengkapnya di title dan di laci Atur. */}
                                        <h2 className="font-semibold line-clamp-2 wrap-anywhere" title={cam.name}>{cam.name}</h2>
                                        <span className="text-xs text-slate-500 font-mono shrink-0">{cam.camera_id}</span>
                                    </div>
                                    <StatusKameraDaftar cam={cam} tanpaKabar={tanpaKabar} />
                                    {/* Alamat panjang dipotong di tengah; alamat lengkapnya ada di laci Atur. */}
                                    <p className="text-xs text-slate-500 font-mono break-all" title={cam.source}>
                                        <span className="sr-only">{cam.source}</span>
                                        <span aria-hidden="true">{potongTengah(cam.source)}</span>
                                    </p>
                                    <p className="text-xs text-slate-500 tabular-nums">Rotasi {cam.rotate}&deg; · Video {labelPrivasi(cam.privasi).toLowerCase()}</p>
                                </div>
                            </div>
                            <div className="mt-3 flex gap-2">
                                <Link to={`/dashboard/camera-test?kamera=${cam.camera_id}`} className={TOMBOL_NETRAL}>
                                    <ScanEye className="w-4 h-4" aria-hidden="true" /> Uji
                                </Link>
                                <button type="button" onClick={() => setAtur(cam.camera_id)} aria-haspopup="dialog" className={TOMBOL_NETRAL}>
                                    <Settings2 className="w-4 h-4" aria-hidden="true" /> Atur
                                </button>
                                <button type="button" onClick={() => hapusKamera(cam.camera_id, cam.name)}
                                    aria-label={`Hapus ${cam.name}`} title={`Hapus ${cam.name}`}
                                    className={`${TOMBOL_NETRAL} px-3 hover:text-red-700 dark:hover:text-red-400`}>
                                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                                </button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            {tambah && (
                <Dialog laci judul="Tambah kamera" keterangan="Satu kamera untuk satu ruang." onTutup={() => setTambah(false)}>
                    <FormTambah onSelesai={(namaBaru) => {
                        setTambah(false);
                        kabari(`${namaBaru} ditambahkan. Atur rotasi dan tampilan videonya lewat Atur.`);
                        ambilDaftar();
                    }} onSambungHP={() => { setTambah(false); setSambung(true); }} />
                </Dialog>
            )}

            {sambung && (
                <Dialog laci fokusKolom={false} judul="Sambungkan HP"
                    keterangan="HP di Wi-Fi yang sama menjadi kamera lewat browsernya, tanpa aplikasi."
                    onTutup={() => setSambung(false)}>
                    <PanelSambungHP onKameraBaru={ambilDaftar} />
                </Dialog>
            )}

            {camAtur && (
                <Dialog laci fokusKolom={false} judul={camAtur.name} keterangan={`Pengaturan kamera ${camAtur.camera_id}`}
                    onTutup={() => setAtur(null)}>
                    <PanelKamera key={camAtur.camera_id} cam={camAtur} t={t} onUbah={ubahKamera} onHapus={hapusKamera} tanpaKabar={tanpaKabar} />
                </Dialog>
            )}
        </div>
    );
}
