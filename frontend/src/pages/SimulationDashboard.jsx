import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Ban, Clock, Eye, EyeOff, FlaskConical, Monitor, Send, Video, VideoOff, VolumeX } from 'lucide-react';
import { api, bacaGalat, PESAN_TERPUTUS } from '../api';
import { API_BASE } from '../config';
import { usePengunjung } from '../context/auth';
import { useLive } from '../context/LiveContext';
import { useToast } from '../context/toast';
import KameraSaya from '../components/KameraSaya';
import MenuKecil from '../components/MenuKecil';
import { aktifkanSuara, bunyikan, useStatusSuara } from '../hooks/useAlarmSound';
import { usePengaturan } from '../hooks/usePengaturan';
import StatusKamera from '../components/StatusKamera';
import GambarLangsung from '../components/GambarLangsung';
import { bacaStatus, jamDari, mmss } from '../statusKamera';
import { msDari, useJam } from '../waktu';

const CHIP = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs whitespace-nowrap';
const CHIP_TENANG = `${CHIP} bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300`;
// Chip yang meminta tindakan (Telegram, suara): garis lebih tegas dan teks lebih gelap
// daripada chip tenang, tanpa warna baru (prinsip 3).
const CHIP_TINDAK = `${CHIP} bg-white dark:bg-slate-900 border border-slate-400 dark:border-slate-500 text-slate-800 dark:text-slate-100 font-medium`;
const PILIHAN_JEDA = [15, 30, 60];

// Rasio video tiap kamera, disimpan di luar komponen supaya kartu langsung berukuran
// benar saat halaman ini dibuka lagi. Tanpa itu kartu melompat begitu video termuat,
// dan "Lihat kamera" bisa berhenti di posisi yang sudah bergeser.
const rasioTersimpan = {};

function bacaDetailAI() {
    try { return localStorage.getItem('detailAI') === '1'; } catch { return false; }
}

export default function SimulationDashboard() {
    const [cameras, setCameras] = useState([]);
    const [kameraLatihanId, setKameraLatihanId] = useState('');
    const [memulai, setMemulai] = useState(false);
    // Galat tampil sebagai toast, bukan kotak yang menyisip di atas grid kamera.
    const kabari = useToast();
    // Nama kelas dan keyakinan model berguna untuk tim, bukan untuk perawat,
    // jadi disembunyikan kecuali dinyalakan.
    const [detailAI, setDetailAI] = useState(bacaDetailAI);
    // Rasio lebar/tinggi video per kamera. Tile mengikutinya supaya tidak ada pita
    // hitam di atas-bawah atau kiri-kanan, termasuk untuk kamera HP yang tegak.
    const [rasio, setRasio] = useState(() => ({ ...rasioTersimpan }));
    // Pilihan "kirim latihan ke Telegram" yang baru diubah di halaman ini; selama
    // belum diubah, nilai dari pengaturan backend yang dipakai.
    const [kirimLatihan, setKirimLatihan] = useState(null);
    // Kamera yang permintaan Mode perawatannya sedang dikirim.
    const [mengubahJeda, setMengubahJeda] = useState('');

    const { cameraData: dataLangsung, alerts, connected } = useLive();
    // Selama WebSocket putus, status terakhirnya basi: yang dipakai hasil polling REST.
    const cameraData = connected ? dataLangsung : null;
    // memuat | siap | galat. Galat bukan "belum ada kamera", dan kamera dari polling terakhir
    // tidak boleh tampil Terpantau selama server tidak menjawab (prinsip 2).
    const [statusDaftar, setStatusDaftar] = useState('memuat');
    const [terakhirOk, setTerakhirOk] = useState(null);
    const tanpaKabar = statusDaftar === 'galat';
    // Pengunjung pameran hanya menonton: tanpa Mode latihan dan tanpa kontrol suara.
    const pengunjung = usePengunjung();
    const suara = useStatusSuara();
    const pengaturan = usePengaturan();
    const lokasi = useLocation();
    const fokusSelesai = useRef(null);

    // Daftar kamera diambil dari backend, jadi kamera yang didaftarkan di halaman
    // "Daftar Kamera" langsung muncul di sini tanpa menyunting kode.
    const ambilDaftar = useCallback(async () => {
        try {
            const r = await api('/api/cameras/');
            if (!r.ok) throw new Error(String(r.status));
            setCameras(await r.json());
            setStatusDaftar('siap');
            setTerakhirOk(Date.now());
        } catch {
            setStatusDaftar('galat');
        }
    }, []);

    const catatRasio = useCallback((id, w, h) => {
        rasioTersimpan[id] = w / h;
        setRasio((r) => (r[id] === w / h ? r : { ...r, [id]: w / h }));
    }, []);

    useEffect(() => {
        // Berlangganan ke sistem luar (backend). setState-nya terjadi di callback async
        // setelah fetch selesai, bukan sinkron -- linter tidak bisa menelusuri ke sana.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        ambilDaftar();
        const t = setInterval(ambilDaftar, 5000);
        return () => clearInterval(t);
    }, [ambilDaftar]);

    // Pilihan awal Mode latihan: kamera pertama yang benar-benar mengalir.
    useEffect(() => {
        if (!kameraLatihanId && cameras.length) {
            // Menyelaraskan pilihan dengan daftar yang baru tiba dari backend.
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setKameraLatihanId((cameras.find((c) => c.is_active) || cameras[0]).camera_id);
        }
    }, [cameras, kameraLatihanId]);

    // "Lihat kamera" di banner membawa id kamera. Gulir ke kartunya begitu daftar kamera ada.
    useEffect(() => {
        const id = lokasi.state?.fokus;
        if (!id || fokusSelesai.current === lokasi.key || !cameras.length) return undefined;
        const el = document.getElementById(`kamera-${id}`);
        if (!el) return undefined;
        fokusSelesai.current = lokasi.key;
        const halus = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        // Berhenti tepat di bawah banner alarm yang menempel di atas layar (di HP
        // ditambah bilah atas), supaya kartu kameranya tidak tertutup banner itu.
        const tujuan = () => {
            const bawahBanner = document.getElementById('banner-alarm')?.getBoundingClientRect().bottom ?? 0;
            return el.getBoundingClientRect().top + window.scrollY - bawahBanner - 12;
        };
        window.scrollTo({ top: tujuan(), behavior: halus ? 'smooth' : 'auto' });

        // Video yang baru termuat bisa mengubah tinggi kartu di atasnya. Selama pengguna
        // belum menggulir sendiri, posisinya disamakan lagi sampai tata letaknya tenang.
        let disentuh = false;
        const sentuh = () => { disentuh = true; };
        const tanda = ['wheel', 'touchstart', 'keydown'];
        tanda.forEach((n) => window.addEventListener(n, sentuh, { passive: true }));
        const timer = [700, 1500, 3000].map((ms) => setTimeout(() => {
            if (!disentuh && Math.abs(tujuan() - window.scrollY) > 8) window.scrollTo({ top: tujuan(), behavior: 'auto' });
        }, ms));
        return () => {
            timer.forEach(clearTimeout);
            tanda.forEach((n) => window.removeEventListener(n, sentuh));
        };
    }, [lokasi.key, lokasi.state, cameras.length]);

    const ubahDetailAI = (nyala) => {
        setDetailAI(nyala);
        try { localStorage.setItem('detailAI', nyala ? '1' : '0'); } catch { /* tanpa penyimpanan */ }
    };

    const tesSuara = async () => {
        if (await aktifkanSuara()) bunyikan();
    };

    const latihanKeTelegram = kirimLatihan ?? Boolean(pengaturan?.telegram?.send_drills);
    const ubahKirimLatihan = async (nyala) => {
        setKirimLatihan(nyala);
        try {
            const r = await api('/api/settings/telegram', { method: 'PUT', json: { send_drills: nyala } });
            if (!r.ok) throw new Error(await bacaGalat(r));
        } catch (err) {
            setKirimLatihan(!nyala);
            kabari(err instanceof TypeError ? PESAN_TERPUTUS : `Pilihan Telegram gagal disimpan: ${err.message}`, 'galat');
        }
    };

    /**
     * Minta backend menganggap satu kamera melaporkan postur pemicu.
     *
     * Yang disimulasikan hanya keluaran detektor. State machine tetap menghitung
     * durasinya sendiri, debounce tetap berlaku, cooldown tetap dihormati, dan
     * alertnya melewati jalur yang sama dengan deteksi sungguhan -- termasuk foto
     * frame kamera saat itu juga dan penanda SIMULASI di riwayat dan Telegram.
     */
    const mulaiLatihan = async (tutup) => {
        if (!kameraLatihanId || memulai) return;
        setMemulai(true);
        try {
            const r = await api(`/api/cameras/${kameraLatihanId}/simulate-fall`, { method: 'POST' });
            if (r.ok) {
                tutup();
            } else {
                kabari(`Latihan gagal dimulai: ${await bacaGalat(r)}`, 'galat');
            }
        } catch {
            kabari(PESAN_TERPUTUS, 'galat');
        } finally {
            setMemulai(false);
        }
    };

    /**
     * Mode perawatan: mulai (atau perpanjang) dengan menit, hentikan dengan menit null.
     * Jawabannya langsung dipakai, supaya kartu berubah tanpa menunggu polling.
     */
    const ubahJeda = async (cam, menit) => {
        setMengubahJeda(cam.camera_id);
        try {
            const r = await api(`/api/cameras/${cam.camera_id}/jeda`,
                menit ? { method: 'POST', json: { menit } } : { method: 'DELETE' });
            if (!r.ok) {
                kabari(`Mode perawatan ${cam.name} gagal diubah: ${await bacaGalat(r)}`, 'galat');
                return;
            }
            const data = await r.json();
            setCameras((prev) => prev.map((c) => (c.camera_id === data.camera_id ? { ...c, ...data } : c)));
        } catch {
            kabari(PESAN_TERPUTUS, 'galat');
        } finally {
            setMengubahJeda('');
        }
    };

    // Status WebSocket lebih baru daripada polling, termasuk saat jeda baru saja habis.
    const jedaSampai = (cam) => {
        const live = cameraData?.[cam.camera_id];
        return msDari(live ? live.dijeda_sampai : cam.dijeda_sampai);
    };
    const jedaOleh = (cam) => cameraData?.[cam.camera_id]?.dijeda_oleh || cam.dijeda_oleh;
    // Hitung mundur per detik hanya selama ada kamera yang dijeda atau video aslinya dibuka.
    const sekarang = useJam(cameras.some((c) => Number.isFinite(jedaSampai(c)) || c.asli_sampai) ? 1000 : 30000);
    const sisaAsli = (cam) => {
        const ms = msDari(cam.asli_sampai);
        return Number.isFinite(ms) ? Math.max(0, (ms - sekarang) / 1000) : 0;
    };

    /** Video asli kamera berprivasi, 15 detik, hanya saat ada alarm di ruang itu. Tercatat di backend. */
    const bukaAsli = async (cam) => {
        try {
            const r = await api(`/api/cameras/${cam.camera_id}/buka-asli`, { method: 'POST' });
            if (!r.ok) {
                kabari(`Video asli ${cam.name} gagal dibuka: ${await bacaGalat(r)}`, 'galat');
                return;
            }
            const data = await r.json();
            setCameras((prev) => prev.map((c) => (c.camera_id === data.camera_id ? { ...c, ...data } : c)));
        } catch {
            kabari(PESAN_TERPUTUS, 'galat');
        }
    };
    const sisaJeda = (cam) => {
        const ms = jedaSampai(cam);
        return Number.isFinite(ms) ? Math.max(0, (ms - sekarang) / 1000) : 0;
    };

    const kameraLatihan = cameras.find((c) => c.camera_id === kameraLatihanId) || cameras[0];
    const jumlahAktif = cameras.filter((c) => c.is_active).length;
    const jumlahTerputus = cameras.length - jumlahAktif;
    const sedangLatihan = cameras.filter((c) => cameraData?.[c.camera_id]?.simulated);
    const jumlahJeda = cameras.filter((c) => c.is_active && sisaJeda(c) > 0).length;
    // Chip jumlah alarm: merah penuh hanya bila ada alarm sungguhan yang belum diklaim, amber
    // tipis bila semuanya sudah ada yang menuju lokasi, biru tipis bila tinggal latihan.
    const alarmSungguhan = alerts.filter((a) => !a.simulated);
    const chipAlarm = alarmSungguhan.some((a) => !a.claimed_by)
        ? `${CHIP} bg-red-600 text-white font-semibold`
        : alarmSungguhan.length
            ? `${CHIP} border border-amber-600 bg-amber-50 text-amber-900 dark:border-amber-400 dark:bg-amber-950 dark:text-amber-100`
            : alerts.length
                ? `${CHIP} border border-blue-500 bg-blue-50 text-blue-900 dark:bg-blue-950 dark:text-blue-100`
                : CHIP_TENANG;

    // Kalimat status: titik pandang pertama halaman. Fakta yang tenang (kamera aktif, 0 alarm,
    // suara aktif) cukup dibaca di sini, jadi chipnya tidak ditampilkan lagi.
    const adaKalimat = statusDaftar === 'siap' && cameras.length > 0;
    // Model tidak bisa dipakai: video tetap tampil, tetapi tidak ada kamera yang terpantau
    // (prinsip 2). Satu model untuk semua kamera, jadi satu alasan cukup.
    const galatDeteksi = cameras.map((c) => (cameraData?.[c.camera_id] ?? c).galat).find(Boolean);
    const kalimatKamera = galatDeteksi ? `Deteksi berhenti: ${galatDeteksi}`
        : jumlahAktif === cameras.length
            ? (cameras.length === 1 ? 'Kamera terpantau' : `Semua ${cameras.length} kamera terpantau`)
            : `${jumlahAktif} dari ${cameras.length} kamera terpantau`;
    const belumDirespons = alarmSungguhan.filter((a) => !a.claimed_by).length;
    let kalimatUtama = kalimatKamera;
    let kalimatSampingan = '';
    if (connected && belumDirespons) {
        kalimatUtama = `${belumDirespons} alarm belum direspons`;
        kalimatSampingan = kalimatKamera;
    } else if (connected && alarmSungguhan.length) {
        kalimatUtama = `${alarmSungguhan.length} alarm sedang ditangani`;
        kalimatSampingan = kalimatKamera;
    } else if (connected && !galatDeteksi) {
        kalimatUtama = `${kalimatKamera}, ${alerts.length ? 'hanya alarm latihan' : 'tidak ada alarm'}`;
    }
    // Satu kamera mengisi lebar halaman, sama seperti kamera yang alarm (prinsip 9).
    const kameraTunggal = !pengunjung && cameras.length === 1;

    return (
        <div className="p-4 md:p-8 w-full max-w-full min-w-0 overflow-x-hidden">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-4">
                <h1 className="text-xl md:text-2xl font-bold">Pemantauan Kamera</h1>
                {!pengunjung && <div className="flex flex-wrap gap-2">
                <Link
                    to="/dinding"
                    target="_blank"
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
                >
                    <Monitor className="w-4 h-4" aria-hidden="true" /> Layar dinding
                </Link>
                {/* Menu kecil yang menempel di tombolnya, bukan panel yang mendorong grid kamera ke bawah. */}
                <MenuKecil
                    judul="Mode latihan"
                    pemicu={(p) => (
                        <button
                            type="button"
                            {...p}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
                        >
                            <FlaskConical className="w-4 h-4" aria-hidden="true" /> Mode latihan
                        </button>
                    )}
                >
                    {(tutup) => (
                        <div className="space-y-3">
                            <p className="paragraf-penuh text-xs text-slate-600 dark:text-slate-400">
                                Menjalankan alur alarm sungguhan di satu kamera: hitungan, banner, Saya ke sana, dan
                                riwayat. Semuanya bertanda latihan dan tidak ikut dihitung.
                            </p>
                            <label className="text-xs font-medium flex flex-col gap-1">
                                Kamera untuk latihan
                                <select
                                    value={kameraLatihanId}
                                    onChange={(e) => setKameraLatihanId(e.target.value)}
                                    className="bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 px-3 min-h-10 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                                >
                                    {cameras.length === 0 && <option value="">Belum ada kamera</option>}
                                    {cameras.map((c) => (
                                        <option key={c.camera_id} value={c.camera_id}>
                                            {c.name}{c.is_active ? '' : ' (terputus)'}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {pengaturan?.telegram_configured && (
                                <label className="flex items-start gap-2 text-xs cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={latihanKeTelegram}
                                        onChange={(e) => ubahKirimLatihan(e.target.checked)}
                                        className="mt-0.5 accent-blue-600"
                                    />
                                    <span>Kirim juga ke grup Telegram, bertanda LATIHAN. Bawaannya mati.</span>
                                </label>
                            )}
                            <button
                                type="button"
                                onClick={() => mulaiLatihan(tutup)}
                                disabled={memulai || !kameraLatihan?.is_active}
                                className="w-full min-h-11 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 rounded-lg text-sm font-medium"
                            >
                                {memulai ? 'Memulai…' : 'Mulai latihan'}
                            </button>
                            {kameraLatihan && !kameraLatihan.is_active && (
                                <p className="text-xs text-slate-500">Kamera ini terputus. Pilih kamera yang sedang mengalir.</p>
                            )}
                        </div>
                    )}
                </MenuKecil>
                </div>}
            </div>

            {tanpaKabar && (
                <div role="alert" className="mb-4 p-3 rounded-xl border border-dashed border-slate-400 dark:border-slate-500 bg-white dark:bg-slate-900 text-sm text-slate-800 dark:text-slate-100">
                    <b className="font-semibold">Tidak ada kabar dari server{terakhirOk ? ` sejak ${jamDari(terakhirOk)}` : ''}.</b>{' '}
                    Status kamera di bawah tidak diketahui dan alarm baru tidak akan tampil. Halaman mencoba lagi setiap 5 detik.
                </div>
            )}

            {/* Ringkasan: perawat tahu keadaan semua kamera tanpa memindai tiap kartu. */}
            {adaKalimat && (
                <p className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="inline-flex items-center gap-2.5 text-lg md:text-xl font-semibold text-slate-800 dark:text-slate-100">
                        {/* Titik merah penuh hanya untuk alarm sungguhan yang belum direspons (prinsip 3). */}
                        <span aria-hidden="true" className={`w-2.5 h-2.5 shrink-0 rounded-full ${connected && belumDirespons ? 'bg-red-600' : 'border-2 border-current'}`} />
                        {kalimatUtama}
                    </span>
                    {kalimatSampingan && <span className="text-sm text-slate-600 dark:text-slate-300">{kalimatSampingan}</span>}
                </p>
            )}
            <div className="flex flex-wrap items-center gap-2 mb-6" aria-label="Ringkasan sistem">
                {!adaKalimat && (
                    <span className={CHIP_TENANG}>
                        <Video className="w-3.5 h-3.5" aria-hidden="true" />
                        {statusDaftar === 'siap'
                            ? <><b className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{jumlahAktif}/{cameras.length}</b> kamera aktif</>
                            : statusDaftar === 'memuat' ? 'Memuat kamera…' : 'Status kamera tidak diketahui'}
                    </span>
                )}
                {jumlahTerputus > 0 && !tanpaKabar && (
                    <span className={`${CHIP} border border-dashed border-slate-400 dark:border-slate-500 text-slate-700 dark:text-slate-200`}>
                        <VideoOff className="w-3.5 h-3.5" aria-hidden="true" />
                        <b className="font-semibold tabular-nums">{jumlahTerputus}</b> terputus
                    </span>
                )}
                {jumlahJeda > 0 && (
                    <span className={`${CHIP} border border-blue-500 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200`}>
                        <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                        <b className="font-semibold tabular-nums">{jumlahJeda}</b> dalam Mode perawatan
                    </span>
                )}
                {/* Chip di baris ringkasan, bukan strip yang menyisip di atas grid. */}
                {sedangLatihan.length > 0 && (
                    <span role="status" className={`${CHIP} border border-blue-500 bg-blue-50 text-blue-900 dark:bg-blue-950 dark:text-blue-100`}>
                        <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
                        Latihan berjalan di {sedangLatihan.map((c) => c.name).join(', ')}
                    </span>
                )}
                {/* Merah penuh hanya bila ada alarm sungguhan yang belum diklaim (prinsip 3). Selama
                    WebSocket putus, angka alarm tidak terbaru, jadi tidak ditulis seolah tenang. */}
                {connected ? (
                    // "0 alarm" sudah terbaca di kalimat status.
                    (alerts.length > 0 || !adaKalimat) && (
                        <span className={chipAlarm}>
                            <b className="font-semibold tabular-nums">{alerts.length}</b> alarm
                        </span>
                    )
                ) : (
                    <span className={`${CHIP} border border-dashed border-slate-400 dark:border-slate-500 text-slate-700 dark:text-slate-200`}>
                        Alarm tidak terpantau
                    </span>
                )}
                {/* Suara dan Telegram hanya tampil bila perlu ditindak. Tes suara tetap ada di Pengaturan. */}
                {!pengunjung && suara !== 'aktif' && <span className={CHIP_TINDAK}>
                    <VolumeX className="w-3.5 h-3.5" aria-hidden="true" /> Suara belum aktif
                    <button
                        type="button"
                        onClick={tesSuara}
                        className="ml-1 inline-flex items-center pointer-coarse:min-h-11 pointer-coarse:-my-3 font-semibold underline underline-offset-2"
                    >
                        Tes suara
                    </button>
                </span>}
                {galatDeteksi && !pengunjung && (
                    <span className={CHIP_TINDAK}>
                        <Ban className="w-3.5 h-3.5" aria-hidden="true" /> Model deteksi tidak bisa dipakai
                        <Link
                            to="/dashboard/settings"
                            className="ml-1 inline-flex items-center pointer-coarse:min-h-11 pointer-coarse:-my-3 font-semibold underline underline-offset-2"
                        >
                            Atur
                        </Link>
                    </span>
                )}
                {pengaturan && !pengunjung && !pengaturan.telegram_configured && (
                    <span className={CHIP_TINDAK}>
                        <Send className="w-3.5 h-3.5" aria-hidden="true" /> Telegram belum dikonfigurasi
                        <Link
                            to="/dashboard/settings"
                            className="ml-1 inline-flex items-center pointer-coarse:min-h-11 pointer-coarse:-my-3 font-semibold underline underline-offset-2"
                        >
                            Atur
                        </Link>
                    </span>
                )}
                <label className={`${CHIP_TENANG} cursor-pointer md:ml-auto`}>
                    <input
                        type="checkbox"
                        checked={detailAI}
                        onChange={(e) => ubahDetailAI(e.target.checked)}
                        className="accent-slate-600"
                    />
                    Tampilkan detail AI
                </label>
            </div>

            {/* Grid kamera. Kamera yang alarm naik ke depan lewat CSS order, bukan
                menyusun ulang DOM, supaya aliran MJPEG-nya tidak terputus. */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 w-full items-start">
                {/* Pengunjung menguji deteksi dengan webcam perangkatnya sendiri. Kartunya
                    selalu paling depan, dan hasilnya hanya untuk pengunjung itu. */}
                {pengunjung && <KameraSaya />}

                {cameras.length === 0 && (
                    <div role={statusDaftar === 'galat' ? 'alert' : 'status'}
                        className="lg:col-span-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center text-sm text-slate-500 shadow-sm">
                        {statusDaftar === 'memuat'
                            ? 'Memuat daftar kamera…'
                            : statusDaftar === 'galat'
                                ? 'Daftar kamera tidak bisa dimuat dari server. Halaman mencoba lagi setiap 5 detik.'
                                : pengunjung
                                    ? 'Belum ada kamera yang terdaftar.'
                                    : <>Belum ada kamera yang terdaftar. Tambahkan di halaman <strong>Daftar Kamera</strong>,
                                        dan kamera itu akan langsung muncul di sini.</>}
                    </div>
                )}

                {cameras.map((cam) => {
                    // Status langsung dari WebSocket kalau ada, kalau tidak dari hasil polling.
                    const live = cameraData?.[cam.camera_id];
                    // Tanpa kabar dari server, gambar terakhir tidak boleh tampil seolah siaran langsung.
                    const aktif = !tanpaKabar && cam.is_active && (live?.is_active ?? true);
                    const state = !aktif ? 'unknown' : (live?.fall_state || cam.fall_state || 'monitoring');
                    const posture = live ? live.current_posture : cam.current_posture;
                    const conf = live?.confidence ?? cam.confidence ?? 0;
                    const durasi = live?.fall_duration ?? cam.fall_duration ?? 0;
                    // Alarm sungguhan di ruang ini menang atas latihan yang masih terbuka, supaya
                    // jatuh sungguhan tidak tampil biru sebagai latihan (prinsip 8).
                    const adaAlarmSungguhan = alerts.some((a) => a.camera_id === cam.camera_id && !a.simulated);
                    const latihan = !adaAlarmSungguhan && (Boolean(live?.simulated)
                        || alerts.some((a) => a.camera_id === cam.camera_id && a.simulated));
                    const sisa = sisaJeda(cam);
                    const dijeda = aktif && sisa > 0;
                    const privasi = cam.privasi || 'utuh';
                    // Video asli hanya untuk akun tim. Pengunjung tetap melihat tampilan privasinya
                    // (backend menolak stream asli untuk pengunjung).
                    const detikAsli = !pengunjung && privasi !== 'utuh' ? sisaAsli(cam) : 0;
                    const bolehBukaAsli = !pengunjung && privasi !== 'utuh' && !detikAsli
                        && alerts.some((a) => a.camera_id === cam.camera_id);
                    const status = bacaStatus({
                        aktif, state, adaOrang: Boolean(posture), durasi,
                        ambang: pengaturan?.fall_duration_threshold, latihan, sisaJeda: sisa, tanpaKabar,
                        galat: live ? live.galat : cam.galat,
                    });

                    const jatuh = state === 'confirmed_fall';
                    const berbaring = state === 'possible_fall';
                    let bingkai = 'border-slate-200 dark:border-slate-800';
                    if (!aktif) bingkai = 'border-dashed border-slate-400 dark:border-slate-600';
                    else if (jatuh) bingkai = latihan ? 'border-2 border-blue-600' : 'border-2 border-red-600';
                    else if (berbaring) bingkai = latihan ? 'border-blue-500' : 'border-amber-400';
                    else if (dijeda) bingkai = 'border-blue-300 dark:border-blue-800';

                    return (
                        <section
                            key={cam.camera_id}
                            id={`kamera-${cam.camera_id}`}
                            aria-label={`${cam.name}: ${status.label}`}
                            style={{ order: jatuh ? -2 : berbaring ? -1 : 0 }}
                            className={`relative scroll-mt-24 bg-white dark:bg-slate-900 rounded-2xl border overflow-hidden shadow-sm ${jatuh || kameraTunggal ? 'lg:col-span-2' : ''} ${bingkai}`}
                        >
                            {/* Hanya tepinya yang berdenyut, tidak lebih cepat dari sekali per detik,
                                dan diam bila pengguna meminta gerak dikurangi. */}
                            {jatuh && !latihan && (
                                <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 rounded-2xl ring-4 ring-red-500/50 motion-safe:animate-pulse" />
                            )}

                            <header className="p-3 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex justify-between items-center gap-3">
                                <span className="font-semibold text-sm flex items-center gap-2 min-w-0">
                                    <Video className="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
                                    <span className="truncate" title={cam.name}>{cam.name}</span>
                                </span>
                                {/* min-h-6 setinggi tombol Jeda, supaya kepala kartu tidak memendek
                                    saat tombol itu hilang selama Mode perawatan. */}
                                <div className="flex items-center gap-2 shrink-0 min-h-6">
                                    <StatusKamera status={status} />
                                    {/* Pilihan Mode perawatan di menu kecil yang menempel di tombol Jeda,
                                        jadi kartu kamera tidak memanjang dan kartu di bawahnya tidak bergeser. */}
                                    {!pengunjung && aktif && !dijeda && (
                                        <MenuKecil
                                            judul={`Mode perawatan untuk ${cam.name}`}
                                            pemicu={(p) => (
                                                <button
                                                    type="button"
                                                    {...p}
                                                    // Diawali kata yang terlihat ("Jeda"), supaya perintah suara
                                                    // "klik Jeda" menemukannya (WCAG 2.5.3).
                                                    aria-label={`Jeda, Mode perawatan untuk ${cam.name}`}
                                                    title="Mode perawatan"
                                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                                                >
                                                    <Clock className="w-4 h-4" aria-hidden="true" />
                                                    <span className="hidden sm:inline">Jeda</span>
                                                </button>
                                            )}
                                        >
                                            {(tutup) => (
                                                <div className="space-y-3">
                                                    <p className="paragraf-penuh text-xs text-slate-600 dark:text-slate-400">
                                                        Deteksi jatuh dan video dijeda, misalnya saat penghuni dimandikan. Selama
                                                        jeda, jatuh di ruang ini tidak terdeteksi. Alarm yang sudah muncul tetap
                                                        harus ditangani.
                                                    </p>
                                                    <div className="grid grid-cols-3 gap-2">
                                                        {PILIHAN_JEDA.map((menit) => (
                                                            <button
                                                                key={menit}
                                                                type="button"
                                                                disabled={mengubahJeda === cam.camera_id}
                                                                onClick={() => { tutup(); ubahJeda(cam, menit); }}
                                                                className="min-h-10 px-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium"
                                                            >
                                                                {menit} menit
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </MenuKecil>
                                    )}
                                </div>
                            </header>

                            {/* Tinggi video dibatasi supaya kamera yang melebar tetap muat di bawah
                                kalimat status dan chip, tanpa harus menggulir. */}
                            <div
                                className="permukaan-gelap bg-slate-950 relative flex items-center justify-center text-slate-300 max-h-[min(75vh,calc(100vh-17rem))] mx-auto"
                                style={{ aspectRatio: (aktif && rasio[cam.camera_id]) || 16 / 9 }}
                            >
                                {dijeda ? (
                                    <div className="px-6 text-center flex flex-col items-center gap-2">
                                        <Clock className="w-8 h-8 text-blue-300" aria-hidden="true" />
                                        <p className="text-sm font-semibold text-slate-100 tabular-nums">
                                            Mode perawatan · {mmss(sisa)} lagi
                                        </p>
                                        <p className="text-xs text-slate-400 max-w-sm">
                                            Deteksi jatuh dan video dijeda sampai {jamDari(jedaSampai(cam))}
                                            {jedaOleh(cam) ? `, dimulai ${jedaOleh(cam)}` : ''}. Jatuh di ruang ini tidak terdeteksi.
                                        </p>
                                        {!pengunjung && (
                                            <div className="mt-1 flex flex-wrap justify-center gap-2">
                                                <button
                                                    type="button"
                                                    disabled={mengubahJeda === cam.camera_id}
                                                    onClick={() => ubahJeda(cam, null)}
                                                    className="min-h-10 px-3 rounded-lg bg-white text-slate-900 hover:bg-slate-200 disabled:opacity-60 text-sm font-medium"
                                                >
                                                    Lanjutkan pemantauan
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={mengubahJeda === cam.camera_id}
                                                    onClick={() => ubahJeda(cam, 15)}
                                                    className="min-h-10 px-3 rounded-lg border border-slate-500 text-slate-100 hover:bg-slate-800 disabled:opacity-60 text-sm font-medium"
                                                >
                                                    +15 mnt
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                ) : aktif ? (
                                    <GambarLangsung
                                        src={`${API_BASE}/api/cameras/${cam.camera_id}/snapshot${detikAsli ? '?asli=true' : ''}`}
                                        alt={`Video ${cam.name}`}
                                        kunci={cam.camera_id}
                                        onUkuran={catatRasio}
                                    />
                                ) : (
                                    // min-w-0 dan wrap-anywhere: nama ruang tanpa spasi terlipat, tidak
                                    // memotong nama dan kalimat bantuannya di kedua sisi.
                                    <div className="px-6 text-center flex flex-col items-center gap-2 min-w-0 max-w-full">
                                        <p className="text-sm font-semibold text-slate-100 wrap-anywhere">
                                            {tanpaKabar ? `${cam.name}: tanpa kabar` : `${cam.name} tidak terpantau`}
                                        </p>
                                        <p className="text-xs text-slate-400 wrap-anywhere">
                                            {tanpaKabar
                                                ? 'Server tidak menjawab, jadi keadaan kamera ini tidak diketahui.'
                                                : 'Kamera tidak mengirim gambar. Periksa daya dan jaringannya.'}
                                        </p>
                                        {/* Daftar Kamera khusus tim; pengunjung akan dipantulkan kembali ke sini. */}
                                        {!pengunjung && !tanpaKabar && (
                                            <Link
                                                to="/dashboard/cameras"
                                                className="mt-1 text-xs font-medium px-3 py-1.5 rounded-lg border border-slate-600 text-slate-200 hover:bg-slate-800"
                                            >
                                                Buka Daftar Kamera
                                            </Link>
                                        )}
                                    </div>
                                )}

                                {aktif && !dijeda && (privasi !== 'utuh' || bolehBukaAsli) && (
                                    <div className="absolute right-3 top-3 flex flex-col items-end gap-2">
                                        {privasi !== 'utuh' && (
                                            <span className="text-xs text-white bg-black/60 px-2 py-1 rounded inline-flex items-center gap-1.5 tabular-nums">
                                                {detikAsli
                                                    ? <><Eye className="w-3.5 h-3.5" aria-hidden="true" /> Video asli · {Math.ceil(detikAsli)} dtk</>
                                                    : <><EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> {privasi === 'buram' ? 'Video buram' : 'Kerangka saja'}</>}
                                            </span>
                                        )}
                                        {bolehBukaAsli && (
                                            <button
                                                type="button"
                                                onClick={() => bukaAsli(cam)}
                                                className="min-h-9 px-3 rounded-lg bg-white text-slate-900 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-slate-200"
                                            >
                                                <Eye className="w-3.5 h-3.5" aria-hidden="true" /> Lihat video asli 15 dtk
                                            </button>
                                        )}
                                    </div>
                                )}

                                {aktif && !dijeda && (status.kode === 'kosong' || detailAI) && (
                                    <div className="absolute left-3 bottom-3 flex flex-col items-start gap-1">
                                        {status.kode === 'kosong' && live?.terakhir_terlihat && (
                                            <span className="text-xs text-white bg-black/60 px-2 py-1 rounded">
                                                Orang terakhir terlihat {jamDari(live.terakhir_terlihat)}
                                            </span>
                                        )}
                                        {detailAI && (
                                            <span className="text-xs text-white font-mono bg-black/60 px-2 py-1 rounded">
                                                {posture ? `${posture} · ${(conf * 100).toFixed(0)}%` : 'tidak ada deteksi'}
                                            </span>
                                        )}
                                    </div>
                                )}
                            </div>
                        </section>
                    );
                })}
            </div>
        </div>
    );
}
