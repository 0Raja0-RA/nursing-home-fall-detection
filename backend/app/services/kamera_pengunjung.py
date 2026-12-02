"""
kamera_pengunjung.py
====================
Kamera pengunjung: webcam dari browser yang dianalisis server tanpa disimpan.

Pengunjung yang sudah masuk membuka halaman Pemantauan. Browser meminta izin kamera,
lalu mengirim beberapa gambar JPEG per detik lewat /ws/kamera-saya. Server menjalankan
model dan aturan yang sama dengan kamera biasa (run_inference, pilih_observasi,
perbarui_jejak, FallStateMachine), lalu mengirim hasilnya hanya ke pengunjung itu.

Yang sengaja tidak dilakukan, karena ini kamera milik pengunjung, bukan kamera panti:
- tidak ada yang disimpan: tidak ada baris alerts, foto, klip, atau episode berbaring;
- tidak disiarkan ke dashboard lain, dan tidak dikirim ke grup Telegram;
- gambar hanya hidup di memori selama dianalisis.

Telegram hanya terkirim ke chat pribadi pengunjung, setelah ia sendiri menekan Start
lewat tautan t.me/<bot>?start=<kode> milik sesinya.
"""

from __future__ import annotations

import asyncio
import secrets
import time
from dataclasses import dataclass
from typing import Awaitable, Callable, Optional

import cv2
import numpy as np

from app.core.config import get_settings
from app.core.logging import get_logger, utc_now_naive
from app.models.schemas import DetectionResult, Observation
from app.runtime.detection_pipeline import JejakPemicu, perbarui_jejak, pilih_observasi
from app.services import notification_service as ns
from app.services.inference_service import ModelTidakSiap, model_aktif, run_inference
from app.services.overlay import LABEL
from app.services.state_machine import FallStateMachine

log = get_logger("app.services.kamera_pengunjung")

# Gambar yang lebih lebar dari ini diperkecil dulu sebelum dianalisis. Browser kita
# mengirim 640 px; batas ini menjaga dari klien lain yang mengirim gambar besar.
LEBAR_MAKS = 960

Kirim = Callable[[dict], Awaitable[None]]


@dataclass
class SesiKamera:
    """Satu webcam pengunjung yang sedang dianalisis."""
    id: str
    kode_telegram: str
    fsm: FallStateMachine
    kirim: Kirim
    jejak: Optional[JejakPemicu] = None
    chat_telegram: Optional[int] = None
    nama_telegram: str = ""
    terakhir_telegram: float = 0.0
    terakhir_analisis: float = 0.0
    alarm_baru: bool = False


_sesi: dict[str, SesiKamera] = {}


def jumlah_sesi() -> int:
    return len(_sesi)


def buka_sesi(kirim: Kirim) -> Optional[SesiKamera]:
    """Sesi baru, atau None kalau kuota sudah penuh (atau fiturnya dimatikan)."""
    s = get_settings()
    if len(_sesi) >= s.KAMERA_PENGUNJUNG_MAKS:
        return None
    sesi_id = secrets.token_urlsafe(8)
    sesi = SesiKamera(
        id=sesi_id,
        # Karakter token_urlsafe (A-Z, a-z, 0-9, - dan _) sesuai syarat parameter start Telegram.
        kode_telegram=secrets.token_urlsafe(12),
        fsm=FallStateMachine(
            camera_id=f"pengunjung-{sesi_id}",
            fall_duration_threshold=s.FALL_DURATION_THRESHOLD,
            possible_fall_threshold=s.POSSIBLE_FALL_THRESHOLD,
            debounce_frames=s.DEBOUNCE_FRAMES,
            grace_period_sec=s.GRACE_PERIOD_SEC,
            max_dt_sec=s.MAX_FRAME_GAP_SEC,
        ),
        kirim=kirim,
    )
    # Callback dipanggil sekali per kejadian, persis seperti kamera biasa memicu alert.
    sesi.fsm.on_confirmed_fall = lambda _kamera, _durasi: setattr(sesi, "alarm_baru", True)
    _sesi[sesi_id] = sesi
    log.info(f"📷 Kamera pengunjung {sesi_id} tersambung ({len(_sesi)}/{s.KAMERA_PENGUNJUNG_MAKS})")
    return sesi


def tutup_sesi(sesi_id: str) -> None:
    if _sesi.pop(sesi_id, None) is not None:
        log.info(f"📷 Kamera pengunjung {sesi_id} ditutup ({len(_sesi)} tersisa)")


def reset(sesi: SesiKamera) -> None:
    """Pengunjung menutup alarmnya: hitungan mulai lagi dari nol."""
    sesi.fsm.reset()
    sesi.jejak = None


async def info_awal(sesi: SesiKamera) -> dict:
    """Yang perlu diketahui halaman begitu tersambung."""
    s = get_settings()
    nama = await ns.nama_bot() if ns.bot_tersedia() else None
    return {
        "sesi": sesi.id,
        "fps": s.KAMERA_PENGUNJUNG_FPS,
        "lebar": 640,
        "ambang": s.FALL_DURATION_THRESHOLD,
        "telegram": f"https://t.me/{nama}?start={sesi.kode_telegram}" if nama else None,
    }


async def hubungkan_telegram(kode: str, chat_id: int, nama: str) -> Optional[SesiKamera]:
    """Hubungkan chat pribadi ke sesi pemilik kode. None kalau kodenya tidak berlaku."""
    sesi = next((x for x in _sesi.values() if secrets.compare_digest(x.kode_telegram, kode)), None)
    if sesi is None:
        return None
    sesi.chat_telegram = chat_id
    sesi.nama_telegram = nama
    await _kabari(sesi, {"event": "telegram", "data": {"status": "terhubung", "nama": nama}})
    log.info(f"📷 Kamera pengunjung {sesi.id} terhubung ke Telegram")
    return sesi


async def tunggu_giliran(sesi: SesiKamera) -> None:
    """Jaga laju analisis satu sesi, walau kliennya mengirim lebih cepat."""
    jarak = 1.0 / max(get_settings().KAMERA_PENGUNJUNG_FPS, 0.1)
    tunggu = sesi.terakhir_analisis + jarak - time.monotonic()
    if tunggu > 0:
        await asyncio.sleep(tunggu)


def baca_jpeg(jpeg: bytes) -> Optional[np.ndarray]:
    """Decode JPEG dari browser; gambar yang lebih lebar dari LEBAR_MAKS diperkecil dulu.
    Dipakai juga oleh kamera HP (kamera_hp.py)."""
    gambar = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    if gambar is None:
        return None
    tinggi, lebar = gambar.shape[:2]
    if lebar > LEBAR_MAKS:
        skala = LEBAR_MAKS / lebar
        gambar = cv2.resize(gambar, (LEBAR_MAKS, int(tinggi * skala)))
    return gambar


def _deteksi_untuk_halaman(hasil: list[DetectionResult], lebar: int, tinggi: int, s) -> list[dict]:
    """Koordinat dinormalkan ke 0..1, supaya halaman bisa menggambarnya di atas video
    berukuran berapa pun. Aturan "ragu" sama dengan overlay video kamera biasa."""
    keluar = []
    for r in hasil:
        if not r.bbox:
            continue
        yakin = r.confidence >= s.CONFIDENCE_THRESHOLD or (
            r.posture.value in s.TRIGGER_CLASSES and r.confidence >= s.TRIGGER_MIN_CONF)
        x1, y1, x2, y2 = r.bbox
        keluar.append({
            "kata": LABEL.get(r.posture, r.posture.value),
            "postur": r.posture.value,
            "yakin": round(r.confidence, 2),
            "ragu": not yakin,
            "kotak": [round(x1 / lebar, 4), round(y1 / tinggi, 4), round(x2 / lebar, 4), round(y2 / tinggi, 4)],
            "titik": [[round(x / lebar, 4), round(y / tinggi, 4), round(c, 2)] for x, y, c in r.keypoints]
            if r.keypoints else None,
        })
    return keluar


async def analisis(sesi: SesiKamera, jpeg: bytes) -> None:
    """Analisis satu gambar, kirim hasilnya, dan kabarkan alarm bila baru terkonfirmasi."""
    s = get_settings()
    sesi.terakhir_analisis = time.monotonic()
    gambar = await asyncio.to_thread(baca_jpeg, jpeg)
    if gambar is None:
        await _kabari(sesi, {"event": "galat", "data": {"pesan": "Gambar dari kamera tidak terbaca."}})
        return

    awal = time.perf_counter()
    try:
        hasil = await asyncio.to_thread(run_inference, gambar)
    except ModelTidakSiap as e:
        # Bentuk singkat, karena tampil di lencana status; rinciannya di Pengaturan.
        await _kabari(sesi, {"event": "galat", "data": {"pesan": str(e)}})
        return
    ms = round((time.perf_counter() - awal) * 1000)

    # Ambang bisa diubah dari Pengaturan kapan saja; ikuti nilai terbaru.
    sesi.fsm.update_thresholds(fall_duration=s.FALL_DURATION_THRESHOLD)
    sekarang = time.monotonic()
    observasi, wakil = pilih_observasi(hasil, s, sesi.jejak, sekarang)
    state = sesi.fsm.update(observasi)
    sesi.jejak = perbarui_jejak(sesi.jejak, observasi, wakil, sesi.fsm, s, sekarang)

    tinggi, lebar = gambar.shape[:2]
    await _kabari(sesi, {"event": "hasil", "data": {
        "deteksi": _deteksi_untuk_halaman(hasil, lebar, tinggi, s),
        "observasi": observasi.value,
        "fall_state": state.value,
        "fall_duration": round(sesi.fsm.fall_duration, 1),
        "ambang": s.FALL_DURATION_THRESHOLD,
        "ada_orang": bool(hasil),
        "mode": model_aktif(),
        "ms": ms,
    }})

    if sesi.alarm_baru:
        sesi.alarm_baru = False
        durasi = round(sesi.fsm.fall_duration, 1)
        await _kabari(sesi, {"event": "alarm", "data": {"durasi": durasi}})
        if sesi.chat_telegram is not None:
            asyncio.create_task(_kirim_telegram(sesi, jpeg, durasi))


async def _kirim_telegram(sesi: SesiKamera, jpeg: bytes, durasi: float) -> None:
    s = get_settings()
    sekarang = time.monotonic()
    if sesi.terakhir_telegram and sekarang - sesi.terakhir_telegram < s.KAMERA_PENGUNJUNG_JEDA_TELEGRAM:
        await _kabari(sesi, {"event": "telegram", "data": {"status": "ditahan"}})
        return
    sesi.terakhir_telegram = sekarang
    # Foto pengunjung selalu diburamkan. Kalau gagal diburamkan, kirim teks saja.
    foto = await asyncio.to_thread(ns.buramkan, jpeg)
    teks = (
        "🧪 <b>Uji kamera pengunjung FallDetect</b>\n"
        "Kemungkinan jatuh di depan kamera Anda.\n"
        f"Terbaca berbaring {round(durasi)} detik · {ns._jam(utc_now_naive())}\n\n"
        "Ini uji coba dari kamera Anda sendiri, bukan kejadian di panti. "
        "Gambar tidak disimpan di server."
    )
    ok = await ns.kirim_ke_chat(sesi.chat_telegram, teks, foto)
    await _kabari(sesi, {"event": "telegram", "data": {"status": "terkirim" if ok else "gagal"}})


async def _kabari(sesi: SesiKamera, pesan: dict) -> None:
    """Kirim ke halaman pengunjung. Halaman yang sudah ditutup bukan galat."""
    try:
        await sesi.kirim(pesan)
    except Exception:
        pass
