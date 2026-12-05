import { useEffect, useRef } from 'react';

// Paling banyak sekitar 12 gambar per detik, sedikit di atas laju pipeline (CAMERA_FPS 10).
const JEDA_MIN_MS = 80;
// Setelah galat (jaringan, 401, 404), coba lagi tiap detik.
const JEDA_GAGAL_MS = 1000;

/**
 * Video kamera dari backend, diminta satu gambar per permintaan.
 *
 * Gambar berikutnya baru diminta setelah gambar sebelumnya tampil, dengan nomor gambar
 * terakhir di `?setelah=`. Backend menahan jawabannya sampai ada gambar baru (lihat
 * GET /api/cameras/{id}/snapshot). Jadi paling banyak satu gambar sedang di jalan, dan
 * gambar yang tampil selalu yang terbaru saat diminta. Dulu dipakai stream MJPEG, tetapi
 * lewat proxy Hugging Face gambar yang belum terunduh mengantre di sambungan itu: video
 * makin lama makin tertinggal, sementara lencana status lewat WebSocket tetap seketika.
 *
 * `src` adalah alamat snapshot tanpa `setelah`. onMuat dipanggil tiap gambar tampil, dan
 * onGagal saat permintaan gagal; keduanya opsional.
 */
export default function GambarLangsung({ src, alt, kunci, onUkuran, onMuat, onGagal, className, style }) {
    const ref = useRef(null);
    // Callback lewat ref, supaya fungsi baru di tiap render tidak memulai ulang permintaan.
    const panggil = useRef({});
    useEffect(() => { panggil.current = { onUkuran, onMuat, onGagal }; });

    useEffect(() => {
        const el = ref.current;
        if (!el || !src) return undefined;
        let hidup = true;
        let nomor = -1;
        let urlTampil = null;
        let pewaktu = null;
        let ukuran = '';
        const pengendali = new AbortController();
        const sambung = src.includes('?') ? '&' : '?';

        const tarik = async () => {
            const mulai = performance.now();
            let jeda = JEDA_MIN_MS;
            try {
                const r = await fetch(`${src}${sambung}setelah=${nomor}`, {
                    credentials: 'include', cache: 'no-store', signal: pengendali.signal,
                });
                if (r.status === 200) {
                    const blob = await r.blob();
                    const baru = URL.createObjectURL(blob);
                    // Di-decode dulu di luar layar, supaya gambar lama tetap tampil sampai
                    // gambar baru siap, tanpa kedip.
                    const muat = new Image();
                    muat.src = baru;
                    let terbaca = true;
                    try { await muat.decode(); } catch { terbaca = false; }
                    nomor = Number(r.headers.get('X-Nomor-Gambar') ?? nomor);
                    // JPEG rusak dilewati; gambar sebelumnya tetap tampil.
                    if (!hidup || !terbaca) {
                        URL.revokeObjectURL(baru);
                        if (!hidup) return;
                        pewaktu = setTimeout(tarik, jeda);
                        return;
                    }
                    el.src = baru;
                    if (urlTampil) URL.revokeObjectURL(urlTampil);
                    urlTampil = baru;
                    const w = muat.naturalWidth;
                    const h = muat.naturalHeight;
                    if (w && h && `${w}x${h}` !== ukuran) {
                        ukuran = `${w}x${h}`;
                        panggil.current.onUkuran?.(kunci, w, h);
                    }
                    panggil.current.onMuat?.();
                } else if (r.status === 204) {
                    jeda = 0; // belum ada gambar baru: langsung minta lagi
                } else {
                    jeda = JEDA_GAGAL_MS;
                    panggil.current.onGagal?.(r.status);
                }
            } catch {
                if (!hidup) return;
                jeda = JEDA_GAGAL_MS;
                panggil.current.onGagal?.(0);
            }
            if (!hidup) return;
            pewaktu = setTimeout(tarik, Math.max(0, jeda - (performance.now() - mulai)));
        };
        tarik();

        return () => {
            hidup = false;
            pengendali.abort();
            clearTimeout(pewaktu);
            el.removeAttribute('src');
            if (urlTampil) URL.revokeObjectURL(urlTampil);
        };
    }, [src, kunci]);

    return (
        <img
            ref={ref}
            alt={alt}
            style={style}
            className={className ?? 'absolute inset-0 w-full h-full object-contain'}
        />
    );
}
