import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ChevronRight, Download, FlaskConical, Inbox, Loader2, Plus } from 'lucide-react';
import { api, bacaGalat, PESAN_TERPUTUS, pesanGalat } from '../api';
import { usePengunjung } from '../context/auth';
import { useLive } from '../context/LiveContext';
import { useToast } from '../context/toast';
import DetailInsiden from '../components/DetailInsiden';
import Dialog from '../components/Dialog';
import RingkasanShift from '../components/RingkasanShift';
import { StatusPenanganan, StatusPutusan, StatusTelegram } from '../components/StatusInsiden';
import { PUTUSAN } from '../putusan';
import { durasiTeks, msDari, tanggalJam, useJam, waktuRelatif } from '../waktu';

const RENTANG = [
    { id: '1', label: '24 jam terakhir' },
    { id: '7', label: '7 hari terakhir' },
    { id: '30', label: '30 hari terakhir' },
    { id: 'semua', label: 'Semua waktu' },
];
const PER_HALAMAN = 50;
// Batas baris per permintaan di backend (GET /api/alerts/, limit <= 200). Lebih dari itu
// lewat filter rentang atau ruang, atau Unduh CSV yang memuat semuanya.
const BATAS_API = 200;
// max-w: pilihan ruang tidak selebar nama ruang terpanjang, supaya baris filter tidak pecah.
const SELECT = 'max-w-full sm:max-w-64 pointer-coarse:min-h-11 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
/** Angka dengan pemisah ribuan: 3.033, bukan 3033. */
const angka = (n) => (typeof n === 'number' ? n.toLocaleString('id-ID') : n);

// `bertumpuk`: tanggal di baris kedua, supaya kolom Waktu di tabel tidak memakan
// lebar yang dibutuhkan kolom Penanganan di layar 1024 px.
function Waktu({ iso, sekarang, bertumpuk = false }) {
    const ms = msDari(iso);
    return (
        <time dateTime={iso} className="text-sm tabular-nums whitespace-nowrap">
            <span className="font-medium">{waktuRelatif(ms, sekarang)}</span>
            {bertumpuk
                ? <span className="block text-xs text-slate-500">{tanggalJam(ms)}</span>
                : <span className="text-slate-500"> · {tanggalJam(ms)}</span>}
        </time>
    );
}

// flex-col: isi tombol tidak ditengahkan vertikal, jadi sejajar dengan kartu biasa.
const KARTU = 'flex flex-col text-left min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2.5 shadow-sm';

/**
 * Satu kartu angka. Bila `onPilih` ada, kartunya sekaligus tombol filter. Angkanya netral:
 * merah disimpan untuk alarm yang belum direspons (prinsip 3). `peringatan` menambah ikon
 * untuk masalah teknis, misalnya pesan Telegram yang gagal terkirim. Angka jauh lebih besar
 * dari labelnya supaya dibaca lebih dulu, dan kartu `utama` (Perlu tindakan) paling besar
 * dengan garis lebih tegas: penekanan lewat ukuran, bukan warna.
 */
function Kartu({ judul, nilai, keterangan, onPilih, peringatan = false, utama = false }) {
    const isi = (
        <>
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-300">{judul}</span>
            <span className={`flex items-center gap-1.5 font-bold tabular-nums mt-1 ${utama ? 'text-3xl lg:text-4xl leading-none' : 'text-2xl lg:text-3xl leading-tight'}`}>
                {peringatan && <AlertCircle className="w-4 h-4 shrink-0 text-slate-600 dark:text-slate-300" role="img" aria-label="Perlu diperiksa" />}
                {nilai}
            </span>
            <span className="block text-xs text-slate-500 mt-0.5">{keterangan}</span>
        </>
    );
    const kelas = utama ? `${KARTU} border-slate-400! dark:border-slate-500!` : KARTU;
    return onPilih
        ? <button type="button" onClick={onPilih} className={`${kelas} hover:border-slate-400 dark:hover:border-slate-600`}>{isi}</button>
        : <div className={kelas}>{isi}</div>;
}

/**
 * Empat angka untuk rentang yang dipilih, tanpa latihan. Persen selalu disertai jumlah
 * mutlak, karena dari jumlah kecil persen mudah menyesatkan.
 */
function KartuMetrik({ metrik, perluTindakan, labelRentang, keAntrean, kePalsu }) {
    if (!metrik) return null;
    const dinilai = metrik.jatuh + metrik.palsu + metrik.belum_yakin;
    const persen = dinilai ? Math.round((metrik.palsu / dinilai) * 100) : null;
    return (
        <section aria-label={`Angka ${labelRentang}, tanpa latihan`} className="mb-3">
            <p className="text-xs text-slate-500 mb-1.5">Angka {labelRentang.toLowerCase()}, tanpa latihan.</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 lg:gap-3">
                <Kartu judul="Perlu tindakan" nilai={angka(perluTindakan) ?? '–'} utama
                    keterangan="belum ditangani atau dinilai" onPilih={keAntrean} />
                <Kartu judul="Median waktu respons"
                    nilai={metrik.median_respons_detik != null ? durasiTeks(metrik.median_respons_detik) : '–'}
                    keterangan={metrik.jumlah_respons ? `dari ${angka(metrik.jumlah_respons)} alarm, sampai klaim` : 'belum ada respons'} />
                <Kartu judul="Alarm palsu"
                    nilai={dinilai ? `${angka(metrik.palsu)} dari ${angka(dinilai)}` : '–'}
                    keterangan={dinilai ? `${persen}% dari yang dinilai` : 'belum ada yang dinilai'}
                    onPilih={kePalsu} />
                <Kartu judul="Telegram gagal" nilai={angka(metrik.telegram_gagal)} peringatan={metrik.telegram_gagal > 0}
                    keterangan={`dari ${angka(metrik.total)} alarm`} />
                {/* Recall: jatuh yang memicu alarm dibanding semua jatuh yang diketahui, termasuk yang
                    terlewat dan dicatat manual. Tanpa catatan terlewat, angka ini tidak bisa dihitung. */}
                <Kartu judul="Jatuh terdeteksi"
                    nilai={metrik.jatuh + metrik.terlewat ? `${angka(metrik.jatuh)} dari ${angka(metrik.jatuh + metrik.terlewat)}` : '–'}
                    keterangan={metrik.jatuh + metrik.terlewat
                        ? `${angka(metrik.terlewat)} terlewat, dicatat manual`
                        : 'belum ada jatuh tercatat'} />
            </div>
        </section>
    );
}

// Nama ruang boleh terlipat (juga nama tanpa spasi), supaya kolom Putusan, Telegram, dan
// tombol detail tidak terdorong keluar tabel, dan kartu di HP tidak meluap.
function Ruang({ alert }) {
    return (
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 font-medium min-w-0 wrap-anywhere">
            {alert.camera_name || alert.camera_id}
            {alert.simulated && <FlaskConical className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-label="Latihan" />}
            {alert.terlewat && (
                <span className="text-xs px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200 font-medium">
                    terlewat
                </span>
            )}
        </span>
    );
}

const INPUT = 'w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
const dua = (n) => String(n).padStart(2, '0');

/**
 * Catat jatuh yang tidak memicu alarm, misalnya penghuni ditemukan di lantai. Tanpa catatan
 * ini, jatuh yang terlewat tidak pernah muncul di riwayat dan recall tidak bisa dihitung.
 */
function FormTerlewat({ kamera, galatKamera, onSelesai, onBatal }) {
    const [ruang, setRuang] = useState('');
    const terpilih = ruang || kamera[0]?.[0] || '';     // daftar kamera bisa datang sesudah formulir dibuka
    const [waktu, setWaktu] = useState('');
    const [catatan, setCatatan] = useState('');
    const [sibuk, setSibuk] = useState(false);
    const [galat, setGalat] = useState('');
    // Galat dari server mendapat fokus: tombol Simpan nonaktif selama mengirim, jadi tanpa ini
    // fokus jatuh ke <body>.
    const refGalat = useRef(null);
    useEffect(() => { if (galat) refGalat.current?.focus(); }, [galat]);
    const d = new Date();
    // Kejadian tidak mungkin di masa depan; browser menolak sebelum dikirim.
    const batasWaktu = `${d.getFullYear()}-${dua(d.getMonth() + 1)}-${dua(d.getDate())}T23:59`;

    const isiSekarang = () => {
        const d = new Date();
        setWaktu(`${d.getFullYear()}-${dua(d.getMonth() + 1)}-${dua(d.getDate())}T${dua(d.getHours())}:${dua(d.getMinutes())}`);
    };

    const kirim = async (e) => {
        e.preventDefault();
        setSibuk(true);
        setGalat('');
        try {
            const r = await api('/api/alerts/terlewat', {
                method: 'POST', json: { camera_id: terpilih, waktu: new Date(waktu).toISOString(), catatan },
            });
            if (!r.ok) throw new Error(await bacaGalat(r));
            onSelesai(await r.json());
        } catch (err) {
            setGalat(err instanceof TypeError ? PESAN_TERPUTUS : err.message);
        } finally {
            setSibuk(false);
        }
    };

    return (
        <form onSubmit={kirim} className="space-y-3">
            <div className="grid gap-3">
                {kamera.length ? (
                    <label className="text-sm font-medium">
                        Ruang
                        <select value={terpilih} onChange={(e) => setRuang(e.target.value)} required className={`${INPUT} mt-1`}>
                            {kamera.map(([id, nama]) => <option key={id} value={id}>{nama}</option>)}
                        </select>
                    </label>
                ) : (
                    <p role={galatKamera ? 'alert' : undefined} className="text-sm text-slate-500 self-center">
                        {galatKamera
                            ? 'Daftar ruang tidak bisa dimuat dari server. Tutup formulir ini lalu buka lagi untuk mencoba ulang.'
                            : 'Belum ada kamera terdaftar. Tambahkan dulu di Daftar Kamera.'}
                    </p>
                )}
                {/* Tombol di luar <label>: label tanpa htmlFor menamai elemen pertama di dalamnya,
                    dan itu tombolnya, bukan kolom waktunya. */}
                <div className="text-sm font-medium">
                    <div className="flex items-center justify-between gap-2">
                        <label htmlFor="terlewat-waktu">Perkiraan waktu kejadian</label>
                        <button type="button" onClick={isiSekarang} className="min-h-6 px-1 text-xs font-medium underline underline-offset-2">
                            Isi jam sekarang
                        </button>
                    </div>
                    <input id="terlewat-waktu" type="datetime-local" value={waktu} onChange={(e) => setWaktu(e.target.value)}
                        max={batasWaktu} required className={`${INPUT} mt-1`} />
                </div>
            </div>
            <label className="block text-sm font-medium">
                Catatan
                <textarea value={catatan} onChange={(e) => setCatatan(e.target.value)} rows={2} maxLength={500}
                    placeholder="Mis. ditemukan di lantai kamar mandi, sadar, dibantu duduk" className={`${INPUT} mt-1`} />
            </label>
            {galat && <p ref={refGalat} tabIndex={-1} role="alert" className="text-sm text-red-700 dark:text-red-400 focus:outline-none">{galat}</p>}
            <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={onBatal} className="min-h-10 px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                    Batal
                </button>
                <button type="submit" disabled={sibuk || !terpilih}
                    className="min-h-10 px-4 rounded-lg bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 text-sm font-medium disabled:opacity-60">
                    {sibuk ? 'Menyimpan…' : 'Simpan'}
                </button>
            </div>
        </form>
    );
}

/**
 * Riwayat Insiden sebagai antrean kerja.
 *
 * Tab bawaan "Perlu tindakan" berisi alarm yang belum ditangani dan alarm yang
 * sudah ditangani tetapi belum dinilai. Tab "Semua" untuk menelusuri riwayat,
 * dengan filter ruang, putusan, dan rentang waktu. Detail tiap insiden (foto,
 * linimasa, putusan, catatan, Telegram) dibuka di laci samping.
 */
export default function AlertHistory() {
    const { alerts: alarmAktif, ringkasan, segarkanRingkasan, perbaruiAlert } = useLive();
    const sekarang = useJam(30000);

    const [tab, setTab] = useState('perlu_tindakan');
    const [kameraId, setKameraId] = useState('');
    const [putusan, setPutusan] = useState('');
    const [rentang, setRentang] = useState('30');
    const [latihan, setLatihan] = useState(false);
    const [batas, setBatas] = useState(PER_HALAMAN);

    const [daftar, setDaftar] = useState([]);
    const [adaLagi, setAdaLagi] = useState(false);
    const [mentok, setMentok] = useState(false);     // sudah BATAS_API baris; sisanya lewat filter atau CSV
    const [memuat, setMemuat] = useState(true);
    const [galat, setGalat] = useState('');
    const [kamera, setKamera] = useState([]);
    const [galatKamera, setGalatKamera] = useState(false);
    const [metrik, setMetrik] = useState(null);
    const [formTerlewat, setFormTerlewat] = useState(false);
    const kabari = useToast();
    // Disimpan sebagai objek, bukan id saja: insiden yang baru ditutup keluar dari
    // tab Perlu tindakan, tetapi lacinya tidak boleh ikut tertutup tiba-tiba.
    const [detail, setDetail] = useState(null);

    const pengunjung = usePengunjung();
    const [mengunduh, setMengunduh] = useState(false);

    // Filter yang sama dipakai daftar dan ekspor CSV.
    const saringan = useCallback(() => {
        const q = new URLSearchParams();
        if (kameraId) q.set('camera_id', kameraId);
        if (tab === 'perlu_tindakan') {
            q.set('status', 'perlu_tindakan');
        } else {
            if (putusan) q.set('verdict', putusan);
            if (!latihan) q.set('simulated', 'false');
            if (rentang !== 'semua') q.set('sejak', new Date(Date.now() - Number(rentang) * 86400e3).toISOString());
        }
        return q;
    }, [tab, kameraId, putusan, rentang, latihan]);

    const ambil = useCallback(async () => {
        const q = saringan();
        // Satu baris lebih untuk tahu masih ada lagi, tanpa melewati batas backend (422).
        q.set('limit', String(Math.min(batas + 1, BATAS_API)));
        try {
            const r = await api(`/api/alerts/?${q}`);
            if (!r.ok) throw new Error(`Riwayat tidak bisa dimuat: ${await bacaGalat(r)}`);
            const d = await r.json();
            setDaftar(d.slice(0, batas));
            setAdaLagi(d.length > batas);
            setMentok(batas >= BATAS_API && d.length >= BATAS_API);
            setGalat('');
        } catch (err) {
            setGalat(pesanGalat(err));
        } finally {
            setMemuat(false);
        }
    }, [saringan, batas]);

    // Semua baris yang cocok dengan filter, bukan hanya yang sedang tampil.
    const unduh = async () => {
        setMengunduh(true);
        try {
            const r = await api(`/api/alerts/ekspor?${saringan()}`);
            if (!r.ok) {
                kabari(`CSV gagal diunduh: ${await bacaGalat(r)}`, 'galat');
                return;
            }
            const url = URL.createObjectURL(await r.blob());
            const d = new Date();
            const dua = (n) => String(n).padStart(2, '0');
            const a = document.createElement('a');
            a.href = url;
            a.download = `insiden-falldetect-${d.getFullYear()}${dua(d.getMonth() + 1)}${dua(d.getDate())}-${dua(d.getHours())}${dua(d.getMinutes())}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {
            kabari(`CSV gagal diunduh: ${PESAN_TERPUTUS}`, 'galat');
        } finally {
            setMengunduh(false);
        }
    };

    // Segarkan berkala, dan seketika setiap ada alarm baru atau alarm ditutup.
    useEffect(() => {
        // setState-nya terjadi di callback async setelah fetch selesai, bukan sinkron.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        ambil();
        const t = setInterval(ambil, 5000);
        return () => clearInterval(t);
    }, [ambil, alarmAktif]);

    // Kartu angka mengikuti rentang waktu yang dipilih, dan ikut segar bersama daftar.
    const ambilMetrik = useCallback(async () => {
        const q = new URLSearchParams();
        if (rentang !== 'semua') q.set('sejak', new Date(Date.now() - Number(rentang) * 86400e3).toISOString());
        try {
            const r = await api(`/api/alerts/metrik?${q}`);
            if (r.ok) setMetrik(await r.json());
        } catch { /* kartu tetap menampilkan angka terakhir */ }
    }, [rentang]);

    useEffect(() => {
        // setState-nya terjadi di callback async setelah fetch selesai, bukan sinkron.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        ambilMetrik();
    }, [ambilMetrik, alarmAktif, ringkasan]);

    const ambilKamera = useCallback(() => {
        api('/api/cameras/')
            .then((r) => {
                if (!r.ok) throw new Error(String(r.status));
                return r.json();
            })
            .then((d) => {
                setKamera(d.map((c) => ({ id: c.camera_id, nama: c.name })));
                setGalatKamera(false);
            })
            // Filter ruang tetap berisi ruang dari daftar insiden; formulir Catat jatuh terlewat
            // memberi tahu bahwa daftar ruangnya gagal dimuat, bukan "belum ada kamera".
            .catch(() => setGalatKamera(true));
    }, []);
    useEffect(() => { ambilKamera(); }, [ambilKamera]);

    // Ruang yang kameranya sudah dihapus tetap bisa dipilih, dengan nama saat kejadian.
    const pilihanKamera = useMemo(() => {
        const peta = new Map(kamera.map((k) => [k.id, k.nama]));
        daftar.forEach((a) => { if (!peta.has(a.camera_id)) peta.set(a.camera_id, a.camera_name || a.camera_id); });
        return [...peta.entries()];
    }, [kamera, daftar]);

    const gantiFilter = (setter) => (e) => {
        setter(e.target.type === 'checkbox' ? e.target.checked : e.target.value);
        setBatas(PER_HALAMAN);
    };

    const berubah = (data) => {
        setDetail(data);
        setDaftar((prev) => prev.map((a) => (a.id === data.id ? data : a)));
        perbaruiAlert(data);         // banner di atas ikut berubah tanpa menunggu siaran
        segarkanRingkasan();
        ambil();
    };

    const detailSegar = detail ? (daftar.find((a) => a.id === detail.id) || detail) : null;
    // Tab aktif: garis bawah di latar yang sedikit terangkat, bukan blok terbalik (prinsip 3).
    // Di HP ketiga tab berbagi lebar layar dan labelnya boleh terlipat; di 360 px "Ringkasan
    // shift" sebelumnya terpotong di luar layar.
    const tabKelas = (aktif) => `flex-1 sm:flex-none min-h-9 pointer-coarse:min-h-11 px-2 sm:px-3.5 rounded-lg text-sm font-medium inline-flex flex-wrap items-center justify-center gap-x-2 text-center sm:whitespace-nowrap ${aktif
        ? 'bg-slate-100 text-slate-900 shadow-[inset_0_-2px_0_var(--color-slate-900)] dark:bg-slate-800 dark:text-slate-100 dark:shadow-[inset_0_-2px_0_var(--color-slate-100)]'
        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'}`;
    const tombolKepala = 'min-h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium inline-flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60';
    const muatLagi = () => setBatas((b) => b + PER_HALAMAN);

    return (
        /* Mulai 1024 px halaman ini setinggi layar dikurangi banner alarm (--tinggi-banner,
           diisi AlertBanner) dan tidak menggulir: bagian atas diam, tabel mengisi sisa
           tinggi, dan hanya barisnya yang menggulir di bawah kepala tabel yang menempel.
           Di bawah 1024 px halaman mengalir dan menggulir seperti biasa. Tinggi minimumnya
           menjaga tabel tetap terbaca saat banner alarm tinggi; sisanya digulir halaman. */
        <div className="p-4 md:p-6 lg:px-8 lg:pt-6 lg:pb-5 w-full max-w-full min-w-0 lg:h-[calc(100dvh-var(--tinggi-banner,0px))] lg:min-h-[30rem] lg:flex lg:flex-col lg:overflow-hidden">
            <div className="mb-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="text-xl md:text-2xl font-bold">Riwayat Insiden</h1>
                    <p className="text-xs md:text-sm text-slate-500">
                        Setiap alarm, siapa yang menangani, dan apakah benar jatuh.
                    </p>
                </div>
                {!pengunjung && tab !== 'shift' && (
                    <div className="flex flex-wrap gap-2 shrink-0">
                        <button type="button" aria-haspopup="dialog" className={tombolKepala}
                            onClick={() => { if (galatKamera) ambilKamera(); setFormTerlewat(true); }}>
                            <Plus className="w-4 h-4" aria-hidden="true" /> Catat jatuh terlewat
                        </button>
                        <button type="button" onClick={unduh} disabled={mengunduh}
                            title="Semua insiden sesuai tab dan filter di bawah, untuk laporan"
                            className={tombolKepala}>
                            {mengunduh
                                ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                : <Download className="w-4 h-4" aria-hidden="true" />}
                            Unduh CSV
                        </button>
                    </div>
                )}
            </div>

            {tab !== 'shift' && <KartuMetrik
                metrik={metrik}
                perluTindakan={ringkasan?.perlu_tindakan}
                labelRentang={RENTANG.find((r) => r.id === rentang)?.label || ''}
                keAntrean={() => { setTab('perlu_tindakan'); setBatas(PER_HALAMAN); }}
                kePalsu={() => { setTab('semua'); setPutusan('palsu'); setBatas(PER_HALAMAN); }}
            />}

            <div className="flex flex-wrap items-center gap-2 mb-3">
                {/* Kelompok tombol beralih (aria-pressed), bukan role="tab": pola tab menjanjikan
                    tabpanel dan navigasi panah yang tidak ada di sini. */}
                <div role="group" aria-label="Kelompok insiden" className="flex w-full sm:inline-flex sm:w-auto self-start shrink-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1 gap-1">
                    <button type="button" aria-pressed={tab === 'perlu_tindakan'}
                        onClick={() => { setTab('perlu_tindakan'); setBatas(PER_HALAMAN); }}
                        className={tabKelas(tab === 'perlu_tindakan')}>
                        Perlu tindakan
                        {ringkasan && <span className="tabular-nums font-normal">({angka(ringkasan.perlu_tindakan)})</span>}
                    </button>
                    <button type="button" aria-pressed={tab === 'semua'}
                        onClick={() => { setTab('semua'); setBatas(PER_HALAMAN); }}
                        className={tabKelas(tab === 'semua')}>
                        Semua
                    </button>
                    <button type="button" aria-pressed={tab === 'shift'}
                        onClick={() => setTab('shift')}
                        className={tabKelas(tab === 'shift')}>
                        Ringkasan shift
                    </button>
                </div>

                {tab !== 'shift' && <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
                    <label className="sr-only" htmlFor="filter-ruang">Ruang</label>
                    <select id="filter-ruang" value={kameraId} onChange={gantiFilter(setKameraId)} className={SELECT}>
                        <option value="">Semua ruang</option>
                        {pilihanKamera.map(([id, nama]) => <option key={id} value={id}>{nama}</option>)}
                    </select>
                    {tab === 'semua' && (
                        <>
                            <label className="sr-only" htmlFor="filter-putusan">Putusan</label>
                            <select id="filter-putusan" value={putusan} onChange={gantiFilter(setPutusan)} className={SELECT}>
                                <option value="">Semua putusan</option>
                                <option value="belum_dinilai">Belum dinilai</option>
                                {PUTUSAN.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                            </select>
                            <label className="sr-only" htmlFor="filter-rentang">Rentang waktu</label>
                            <select id="filter-rentang" value={rentang} onChange={gantiFilter(setRentang)} className={SELECT}>
                                {RENTANG.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                            </select>
                            <label className="inline-flex items-center gap-2 text-sm px-2 min-h-10 cursor-pointer">
                                <input type="checkbox" checked={latihan} onChange={gantiFilter(setLatihan)} className="accent-blue-600" />
                                Tampilkan latihan
                            </label>
                        </>
                    )}
                </div>}
            </div>

            {formTerlewat && !pengunjung && (
                <Dialog
                    judul="Catat jatuh yang tidak memicu alarm"
                    keterangan="Misalnya penghuni ditemukan di lantai tanpa ada alarm. Catatan ini langsung berputusan jatuh sungguhan dan tidak dihitung sebagai alarm."
                    onTutup={() => setFormTerlewat(false)}
                >
                    <FormTerlewat
                        // Hanya kamera terdaftar: ruang yang kameranya sudah dihapus tidak bisa dicatat.
                        kamera={kamera.map((k) => [k.id, k.nama])}
                        galatKamera={galatKamera}
                        onBatal={() => setFormTerlewat(false)}
                        onSelesai={(a) => {
                            setFormTerlewat(false);
                            kabari(`Tercatat: jatuh terlewat di ${a.camera_name || a.camera_id}.`);
                            segarkanRingkasan();
                            ambil();
                            ambilMetrik();
                        }}
                    />
                </Dialog>
            )}

            {/* Area isi: di layar lebar mengisi sisa tinggi halaman. */}
            <div className="lg:flex-1 lg:min-h-0 lg:flex lg:flex-col">
                {galat && (
                    <div role="alert" className="mb-3 p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400 text-sm">
                        {galat}
                    </div>
                )}

                {tab === 'shift' ? (
                    <div className="lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain">
                        <RingkasanShift onBuka={setDetail} />
                    </div>
                ) : memuat && !daftar.length ? (
                    <div className="p-10 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Memuat riwayat…
                    </div>
                ) : !daftar.length && !galat ? (
                    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center">
                        <Inbox className="w-8 h-8 mx-auto text-slate-400" aria-hidden="true" />
                        <p className="mt-3 font-semibold">
                            {tab !== 'perlu_tindakan'
                                ? 'Tidak ada insiden pada pilihan ini'
                                : kameraId ? 'Tidak ada yang perlu ditindaklanjuti di ruang ini' : 'Tidak ada yang perlu ditindaklanjuti'}
                        </p>
                        <p className="text-sm text-slate-500 mt-1">
                            {tab !== 'perlu_tindakan'
                                ? 'Ubah filter ruang, putusan, atau rentang waktu.'
                                : kameraId
                                    ? 'Filter ruang masih aktif. Pilih Semua ruang untuk melihat seluruh antrean.'
                                    : 'Semua alarm sudah ditangani dan dinilai.'}
                        </p>
                    </div>
                ) : (
                    <>
                        {/* Layar lebar: tabel di wadah gulirnya sendiri. Kepala tabel menempel, dan
                            scroll-padding menjaga baris yang difokus keyboard tidak tertutup olehnya. */}
                        <div className="hidden lg:flex lg:flex-col lg:flex-1 lg:min-h-0 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm">
                            <div data-gulir-insiden className="lg:flex-1 lg:min-h-0 overflow-y-auto overscroll-contain scroll-pt-10">
                                <table className="w-full text-left border-collapse">
                                    <thead className="sticky top-0 z-10">
                                        <tr className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 text-xs shadow-[inset_0_-1px_0_var(--color-slate-200)] dark:shadow-[inset_0_-1px_0_var(--color-slate-800)]">
                                            <th scope="col" className="px-3 py-2.5 font-semibold">Waktu</th>
                                            <th scope="col" className="px-3 py-2.5 font-semibold">Ruang</th>
                                            <th scope="col" className="px-3 py-2.5 font-semibold">Penanganan</th>
                                            <th scope="col" className="px-3 py-2.5 font-semibold">Putusan</th>
                                            <th scope="col" className="px-3 py-2.5 font-semibold">Telegram</th>
                                            <th scope="col" className="px-3 py-2.5 w-12"><span className="sr-only">Detail</span></th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                                        {daftar.map((a) => (
                                            <tr key={a.id} onClick={() => setDetail(a)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors align-top">
                                                <td className="px-3 py-2"><Waktu iso={a.created_at} sekarang={sekarang} bertumpuk /></td>
                                                <td className="px-3 py-2 text-sm"><Ruang alert={a} /></td>
                                                <td className="px-3 py-2"><StatusPenanganan alert={a} /></td>
                                                <td className="px-3 py-2"><StatusPutusan alert={a} /></td>
                                                <td className="px-3 py-2"><StatusTelegram alert={a} /></td>
                                                <td className="px-2 py-1.5 text-right">
                                                    <button type="button" onClick={(e) => { e.stopPropagation(); setDetail(a); }}
                                                        aria-label={`Detail insiden ${a.camera_name || a.camera_id}, ${tanggalJam(msDari(a.created_at))}`}
                                                        className="inline-flex p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:text-slate-100 dark:hover:bg-slate-800">
                                                        <ChevronRight className="w-5 h-5" aria-hidden="true" />
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                {adaLagi && (
                                    <div className="p-3 text-center border-t border-slate-200 dark:border-slate-800">
                                        <button type="button" onClick={muatLagi}
                                            className="min-h-10 px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                                            Muat lebih banyak
                                        </button>
                                    </div>
                                )}
                                {mentok && (
                                    <p className="p-3 text-center text-sm text-slate-500 border-t border-slate-200 dark:border-slate-800">
                                        Menampilkan {BATAS_API} insiden terbaru. Persempit rentang waktu atau ruang, atau unduh CSV untuk semuanya.
                                    </p>
                                )}
                            </div>
                        </div>

                        {/* HP dan tablet: kartu per insiden, halaman menggulir biasa. */}
                        <ul className="lg:hidden space-y-3">
                            {daftar.map((a) => (
                                <li key={a.id}>
                                    <button type="button" onClick={() => setDetail(a)}
                                        className="w-full text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-2">
                                        <span className="flex items-center justify-between gap-3">
                                            <Ruang alert={a} />
                                            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                                        </span>
                                        <Waktu iso={a.created_at} sekarang={sekarang} />
                                        <span className="flex flex-wrap items-start gap-2">
                                            <StatusPenanganan alert={a} />
                                            <StatusPutusan alert={a} />
                                        </span>
                                        <StatusTelegram alert={a} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                        {adaLagi && (
                            <div className="lg:hidden mt-4 text-center">
                                <button type="button" onClick={muatLagi}
                                    className="min-h-11 px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                                    Muat lebih banyak
                                </button>
                            </div>
                        )}
                        {mentok && (
                            <p className="lg:hidden mt-4 text-center text-sm text-slate-500">
                                Menampilkan {BATAS_API} insiden terbaru. Persempit rentang waktu atau ruang, atau unduh CSV untuk semuanya.
                            </p>
                        )}
                    </>
                )}
            </div>

            {detailSegar && (
                <DetailInsiden alert={detailSegar} onTutup={() => setDetail(null)} onBerubah={berubah} />
            )}
        </div>
    );
}
