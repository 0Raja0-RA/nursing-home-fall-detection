import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraOff, Check, RefreshCw, Send, SwitchCamera, TriangleAlert, Video, VideoOff } from 'lucide-react';
import { WS_KAMERA_URL } from '../config';
import { bunyikan } from '../hooks/useAlarmSound';
import { bacaStatus, jamDari } from '../statusKamera';
import StatusKamera from './StatusKamera';

/*
 * Kartu "Kamera Anda": webcam perangkat pengunjung dianalisis oleh server.
 *
 * Browser meminta izin kamera begitu kartu tampil. Gambar dikirim ke /ws/kamera-saya
 * (JPEG selebar 640 px, paling cepat sesuai fps dari server), dan gambar berikutnya baru
 * dikirim setelah hasil gambar sebelumnya datang, supaya antrean di server tidak menumpuk.
 * Server menjalankan model dan state machine yang sama dengan kamera biasa, tetapi tidak
 * menyimpan apa pun, dan hasilnya hanya kembali ke halaman ini.
 *
 * Kotak dan kerangka digambar di kanvas di atas video lokal, memakai warna dan kata yang
 * sama dengan overlay kamera biasa (prinsip 3 docs/architecture.md).
 */

const LEBAR_KIRIM = 640;
const ULANG_BUNYI_MS = 4000;
// Sesudah server menolak gambar, gambar berikutnya dikirim lebih jarang, supaya pulih
// sendiri bila masalahnya selesai (misalnya model lain dipilih) tanpa membanjiri server.
const ULANG_GALAT_MS = 3000;
const SENDI_MIN_CONF = 0.3;
// Sama dengan overlay.py: hijau tegak, oranye transisi, merah berbaring, abu-abu ragu.
const WARNA = { normal: '#50c850', transitional: '#ffa500', lying_on_ground: '#e63c3c' };
const ABU = '#969696';
const TULANG = [
    [5, 6], [11, 12], [5, 11], [6, 12],
    [5, 7], [7, 9], [6, 8], [8, 10],
    [11, 13], [13, 15], [12, 14], [14, 16],
    [0, 1], [0, 2], [1, 3], [2, 4],
];

const PESAN_TAHAP = {
    meminta: 'Menunggu izin kamera dari browser…',
    menyambung: 'Menyambung ke server…',
    ditolak: 'Izin kamera ditolak. Izinkan kamera untuk situs ini lewat ikon gembok di bilah alamat, lalu tekan Coba lagi.',
    'tanpa-kamera': 'Tidak ada kamera yang bisa dipakai di perangkat ini, atau kamera sedang dipakai aplikasi lain.',
    'tidak-aman': 'Browser hanya membuka kamera di alamat https. Buka dashboard ini lewat alamat https.',
    penuh: 'Server sedang melayani kamera pengunjung lain sampai batasnya. Coba lagi sebentar lagi.',
    mati: 'Kamera pengunjung tidak diaktifkan di server ini.',
    diam: 'Analisis dijeda karena tab ini lama tidak terlihat.',
    terputus: 'Sambungan ke server terputus.',
    galat: 'Kamera tidak bisa dibuka.',
    berhenti: 'Kamera Anda dimatikan.',
};

function gambarHasil(kanvas, video, deteksi) {
    const kotakVideo = video.getBoundingClientRect();
    const rasio = window.devicePixelRatio || 1;
    const kanvasLebar = Math.round(kotakVideo.width * rasio);
    const kanvasTinggi = Math.round(kotakVideo.height * rasio);
    if (kanvas.width !== kanvasLebar || kanvas.height !== kanvasTinggi) {
        kanvas.width = kanvasLebar;
        kanvas.height = kanvasTinggi;
    }
    const ctx = kanvas.getContext('2d');
    ctx.clearRect(0, 0, kanvasLebar, kanvasTinggi);
    if (!video.videoWidth || !video.videoHeight) return;
    // Video memakai object-contain, jadi gambarnya bisa berpita di kiri-kanan atau atas-bawah.
    // Koordinat dari server relatif terhadap gambar itu, bukan terhadap kotak elemennya.
    const skala = Math.min(kanvasLebar / video.videoWidth, kanvasTinggi / video.videoHeight);
    const lebar = video.videoWidth * skala;
    const tinggi = video.videoHeight * skala;
    ctx.save();
    ctx.translate((kanvasLebar - lebar) / 2, (kanvasTinggi - tinggi) / 2);
    ctx.lineJoin = 'round';
    for (const d of deteksi) {
        const warna = d.ragu ? ABU : (WARNA[d.postur] || ABU);
        if (d.titik) {
            for (const [a, b] of TULANG) {
                const p = d.titik[a];
                const q = d.titik[b];
                if (!p || !q || p[2] < SENDI_MIN_CONF || q[2] < SENDI_MIN_CONF) continue;
                for (const [garis, w] of [['#000', 5], [warna, 3]]) {
                    ctx.strokeStyle = garis;
                    ctx.lineWidth = w * rasio;
                    ctx.beginPath();
                    ctx.moveTo(p[0] * lebar, p[1] * tinggi);
                    ctx.lineTo(q[0] * lebar, q[1] * tinggi);
                    ctx.stroke();
                }
            }
        }
        const [x1, y1, x2, y2] = d.kotak;
        for (const [garis, w] of [['#000', 5], [warna, 3]]) {
            ctx.strokeStyle = garis;
            ctx.lineWidth = w * rasio;
            ctx.strokeRect(x1 * lebar, y1 * tinggi, (x2 - x1) * lebar, (y2 - y1) * tinggi);
        }
        const teks = d.ragu ? `${d.kata} (ragu)` : d.kata;
        ctx.font = `600 ${14 * rasio}px Inter, system-ui, sans-serif`;
        const tLebar = ctx.measureText(teks).width + 10 * rasio;
        const tTinggi = 22 * rasio;
        const atas = Math.max(y1 * tinggi - tTinggi, 0);
        ctx.fillStyle = warna;
        ctx.fillRect(x1 * lebar, atas, tLebar, tTinggi);
        ctx.fillStyle = '#000';
        ctx.fillText(teks, x1 * lebar + 5 * rasio, atas + 16 * rasio);
    }
    ctx.restore();
}

export default function KameraSaya() {
    const videoRef = useRef(null);
    const kanvasRef = useRef(null);
    const kirimRef = useRef(null);
    const sesiRef = useRef({ ws: null, stream: null, timer: null, menunggu: false, interval: 200 });
    const [tahap, setTahap] = useState('meminta');
    const [hasil, setHasil] = useState(null);
    const [galat, setGalat] = useState(null);        // alasan singkat bila server menolak gambar
    const [alarm, setAlarm] = useState(null);        // { durasi, sejak }
    const [telegram, setTelegram] = useState({ tautan: null, status: null, nama: '' });
    const [hadap, setHadap] = useState('user');
    const [bisaGanti, setBisaGanti] = useState(false);
    const [rasio, setRasio] = useState(4 / 3);

    const hentikan = useCallback(() => {
        const s = sesiRef.current;
        clearTimeout(s.timer);
        s.timer = null;
        s.menunggu = false;
        if (s.ws) {
            s.ws.onclose = null;
            s.ws.close();
            s.ws = null;
        }
        s.stream?.getTracks().forEach((t) => t.stop());
        s.stream = null;
    }, []);

    // Kirim satu gambar, lalu tunggu hasilnya sebelum mengirim lagi.
    const kirimGambar = useCallback(() => {
        const s = sesiRef.current;
        const video = videoRef.current;
        s.timer = null;
        if (!s.ws || s.ws.readyState !== WebSocket.OPEN || s.menunggu) return;
        if (document.visibilityState !== 'visible' || !video || video.readyState < 2) {
            s.timer = setTimeout(() => kirimRef.current?.(), 500);
            return;
        }
        const skala = Math.min(1, LEBAR_KIRIM / video.videoWidth);
        const kanvas = document.createElement('canvas');
        kanvas.width = Math.round(video.videoWidth * skala);
        kanvas.height = Math.round(video.videoHeight * skala);
        kanvas.getContext('2d').drawImage(video, 0, 0, kanvas.width, kanvas.height);
        s.menunggu = true;
        s.dikirim = performance.now();
        kanvas.toBlob((blob) => {
            if (blob && s.ws?.readyState === WebSocket.OPEN) s.ws.send(blob);
            else s.menunggu = false;
        }, 'image/jpeg', 0.7);
    }, []);

    useEffect(() => {
        kirimRef.current = kirimGambar;
    }, [kirimGambar]);

    const mulai = useCallback(async (arah) => {
        hentikan();
        setHasil(null);
        setGalat(null);
        if (!navigator.mediaDevices?.getUserMedia) {
            setTahap('tidak-aman');
            return;
        }
        setTahap('meminta');
        let stream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({
                video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: arah },
                audio: false,
            });
        } catch (err) {
            setTahap(err?.name === 'NotAllowedError' || err?.name === 'SecurityError' ? 'ditolak'
                : ['NotFoundError', 'OverconstrainedError', 'NotReadableError'].includes(err?.name) ? 'tanpa-kamera'
                    : 'galat');
            return;
        }
        const s = sesiRef.current;
        s.stream = stream;
        const video = videoRef.current;
        if (video) {
            video.srcObject = stream;
            video.onloadedmetadata = () => {
                if (video.videoWidth && video.videoHeight) setRasio(video.videoWidth / video.videoHeight);
            };
        }
        navigator.mediaDevices.enumerateDevices?.()
            .then((daftar) => setBisaGanti(daftar.filter((d) => d.kind === 'videoinput').length > 1))
            .catch(() => {});

        setTahap('menyambung');
        const ws = new WebSocket(WS_KAMERA_URL);
        s.ws = ws;
        ws.onmessage = (e) => {
            let pesan;
            try { pesan = JSON.parse(e.data); } catch { return; }
            const { event, data } = pesan;
            if (event === 'siap') {
                s.interval = 1000 / (data.fps || 5);
                setTelegram((t) => ({ ...t, tautan: data.telegram }));
                setTahap('berjalan');
                kirimRef.current?.();
            } else if (event === 'hasil') {
                s.menunggu = false;
                setGalat(null);
                setHasil(data);
                if (kanvasRef.current && videoRef.current) gambarHasil(kanvasRef.current, videoRef.current, data.deteksi);
                const sisa = Math.max(0, s.interval - (performance.now() - (s.dikirim || 0)));
                s.timer = setTimeout(() => kirimRef.current?.(), sisa);
            } else if (event === 'alarm') {
                setAlarm({ durasi: data.durasi, sejak: Date.now() });
            } else if (event === 'telegram') {
                setTelegram((t) => ({ ...t, status: data.status, nama: data.nama ?? t.nama }));
            } else if (event === 'galat') {
                s.menunggu = false;
                setGalat(data.pesan || 'Deteksi berhenti');
                s.timer = setTimeout(() => kirimRef.current?.(), ULANG_GALAT_MS);
            } else if (event === 'penuh') {
                setTahap(data.maks ? 'penuh' : 'mati');
            }
        };
        ws.onclose = (e) => {
            s.ws = null;
            clearTimeout(s.timer);
            s.stream?.getTracks().forEach((t) => t.stop());
            s.stream = null;
            setTahap((lama) => (lama === 'penuh' || lama === 'mati' ? lama : e.code === 4408 ? 'diam' : 'terputus'));
        };
    }, [hentikan]);

    // Izin kamera diminta begitu kartu tampil, dan semuanya dilepas saat halaman ditinggalkan.
    useEffect(() => {
        // Menyalakan kamera memang tugas effect ini: ia menyambung ke sistem di luar React
        // (kamera dan WebSocket), dan setState-nya mencatat kemajuan sambungan itu.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        mulai('user');
        return hentikan;
    }, [mulai, hentikan]);

    // Bunyi berulang sampai pengunjung menekan Selesai, seperti alarm sungguhan.
    useEffect(() => {
        if (!alarm) return undefined;
        bunyikan(false);
        const t = setInterval(() => bunyikan(false), ULANG_BUNYI_MS);
        return () => clearInterval(t);
    }, [alarm]);

    const selesai = () => {
        setAlarm(null);
        const ws = sesiRef.current.ws;
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ tipe: 'reset' }));
    };

    const gantiKamera = () => {
        const arah = hadap === 'user' ? 'environment' : 'user';
        setHadap(arah);
        mulai(arah);
    };

    const berjalan = tahap === 'berjalan';
    const status = berjalan && (hasil || galat)
        ? bacaStatus({
            aktif: true, state: hasil?.fall_state, adaOrang: hasil?.ada_orang,
            durasi: hasil?.fall_duration, ambang: hasil?.ambang, galat,
        })
        : bacaStatus({ aktif: false });
    const bingkai = alarm ? 'border-2 border-red-600'
        : hasil?.fall_state === 'possible_fall' && berjalan ? 'border-amber-400'
            : !berjalan ? 'border-dashed border-slate-400 dark:border-slate-600'
                : 'border-slate-200 dark:border-slate-800';
    const bisaUlang = ['ditolak', 'tanpa-kamera', 'penuh', 'diam', 'terputus', 'galat'].includes(tahap);

    return (
        <section
            aria-label={`Kamera Anda: ${alarm ? 'Kemungkinan jatuh' : status.label}`}
            style={{ order: -3 }}
            className={`relative bg-white dark:bg-slate-900 rounded-2xl border overflow-hidden shadow-sm ${bingkai}`}
        >
            <header className="p-3 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex justify-between items-center gap-3">
                <span className="font-semibold text-sm flex items-center gap-2 min-w-0">
                    <Video className="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <span className="truncate">Kamera Anda</span>
                </span>
                <div className="flex items-center gap-2 shrink-0 min-h-6">
                    <StatusKamera status={status} />
                    {berjalan && bisaGanti && (
                        <button
                            type="button"
                            onClick={gantiKamera}
                            aria-label="Ganti kamera depan atau belakang"
                            title="Ganti kamera"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                        >
                            <SwitchCamera className="w-4 h-4" aria-hidden="true" />
                        </button>
                    )}
                </div>
            </header>

            <div
                className="permukaan-gelap bg-slate-950 relative flex items-center justify-center text-slate-300 max-h-[75vh] mx-auto"
                style={{ aspectRatio: rasio }}
            >
                <video
                    ref={videoRef}
                    autoPlay
                    muted
                    playsInline
                    aria-label="Video dari kamera Anda"
                    className={`absolute inset-0 w-full h-full object-contain ${berjalan ? '' : 'invisible'}`}
                />
                <canvas ref={kanvasRef} aria-hidden="true" className={`absolute inset-0 w-full h-full pointer-events-none ${berjalan ? '' : 'invisible'}`} />
                {!berjalan && (
                    <div className="relative px-6 text-center flex flex-col items-center gap-3 max-w-sm" role="status">
                        {tahap === 'meminta' || tahap === 'menyambung'
                            ? <Video className="w-8 h-8 text-slate-400" aria-hidden="true" />
                            : <CameraOff className="w-8 h-8 text-slate-400" aria-hidden="true" />}
                        <p className="text-sm text-slate-100">{PESAN_TAHAP[tahap]}</p>
                        {bisaUlang && (
                            <button
                                type="button"
                                onClick={() => mulai(hadap)}
                                className="min-h-10 px-4 rounded-lg bg-white text-slate-900 hover:bg-slate-200 text-sm font-semibold inline-flex items-center gap-2"
                            >
                                <RefreshCw className="w-4 h-4" aria-hidden="true" /> {tahap === 'diam' ? 'Lanjutkan' : 'Coba lagi'}
                            </button>
                        )}
                    </div>
                )}
            </div>

            {alarm && (
                <div role="alert" className="bg-red-700 text-white px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                        <TriangleAlert className="w-6 h-6 shrink-0 mt-0.5" aria-hidden="true" />
                        <div className="min-w-0">
                            <p className="font-semibold text-base">Kemungkinan jatuh di depan kamera Anda</p>
                            <p className="text-sm text-white/90 tabular-nums">
                                Terbaca berbaring {Math.round(alarm.durasi)} detik · {jamDari(alarm.sejak)}.
                                Uji coba ini tidak masuk Riwayat Insiden dan tidak dikirim ke grup.
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={selesai}
                        className="min-h-11 px-4 rounded-lg bg-white text-red-800 hover:bg-slate-100 text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                        <Check className="w-4 h-4" aria-hidden="true" /> Selesai
                    </button>
                </div>
            )}

            <div className="p-3 space-y-2 text-xs text-slate-600 dark:text-slate-400">
                <p className="paragraf-penuh">
                    Coba berbaring di depan kamera selama beberapa detik. Gambar dikirim ke server untuk
                    dianalisis lalu dibuang: tidak disimpan, tidak masuk Riwayat, dan hanya Anda yang melihat hasilnya.
                </p>
                {berjalan && telegram.tautan && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {telegram.status === null || telegram.status === 'menunggu' ? (
                            <a
                                href={telegram.tautan}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => setTelegram((t) => ({ ...t, status: 'menunggu' }))}
                                className="inline-flex items-center gap-1.5 min-h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium"
                            >
                                <Send className="w-4 h-4" aria-hidden="true" /> Kirim alarm ke Telegram saya
                            </a>
                        ) : (
                            <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                                <Send className="w-4 h-4" aria-hidden="true" />
                                Telegram terhubung{telegram.nama ? ` (${telegram.nama})` : ''}
                            </span>
                        )}
                        <span role="status">
                            {telegram.status === 'menunggu' && 'Tekan Start di Telegram untuk menghubungkan.'}
                            {telegram.status === 'terkirim' && 'Alarm terakhir sudah dikirim ke Telegram Anda.'}
                            {telegram.status === 'ditahan' && 'Pesan Telegram ditahan: paling sering satu pesan tiap 30 detik.'}
                            {telegram.status === 'gagal' && 'Pesan Telegram gagal terkirim. Coba lagi nanti.'}
                        </span>
                    </div>
                )}
                {berjalan && (
                    <button
                        type="button"
                        onClick={() => { hentikan(); setAlarm(null); setTahap('berhenti'); }}
                        className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 hover:underline underline-offset-2"
                    >
                        <VideoOff className="w-4 h-4" aria-hidden="true" /> Matikan kamera saya
                    </button>
                )}
                {tahap === 'berhenti' && (
                    <button
                        type="button"
                        onClick={() => mulai(hadap)}
                        className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200 hover:underline underline-offset-2 font-medium"
                    >
                        <Video className="w-4 h-4" aria-hidden="true" /> Nyalakan lagi
                    </button>
                )}
            </div>
        </section>
    );
}
