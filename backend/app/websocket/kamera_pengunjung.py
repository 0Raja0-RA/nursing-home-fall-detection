"""
WebSocket /ws/kamera-saya: gambar webcam dari browser masuk, hasil analisis keluar.

Protokol:
- Klien mengirim gambar JPEG sebagai pesan biner, satu gambar per pesan. Halaman
  kita menunggu hasil gambar sebelumnya dulu, jadi antrean tidak menumpuk.
- Klien mengirim teks JSON untuk perintah: {"tipe": "reset"} menutup alarm.
- Server mengirim JSON: siap (sekali di awal), hasil (tiap gambar), alarm, telegram,
  galat, dan penuh (kuota habis, lalu koneksi ditutup).

Kode penutupan: 4401 belum masuk, 4429 kuota penuh, 4408 terlalu lama tanpa gambar.
"""

import asyncio
import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.core.config import get_settings
from app.services import kamera_pengunjung as kp

router = APIRouter()


@router.websocket("/ws/kamera-saya")
async def kamera_saya(websocket: WebSocket):
    """Kamera pengunjung. Wajib login (tim atau pengunjung), seperti /ws."""
    from app.api.auth import pengguna_dari_kuki

    s = get_settings()
    if await pengguna_dari_kuki(websocket.cookies) is None:
        await websocket.close(code=4401)
        return
    await websocket.accept()

    sesi = kp.buka_sesi(websocket.send_json)
    if sesi is None:
        await websocket.send_json({"event": "penuh", "data": {"maks": s.KAMERA_PENGUNJUNG_MAKS}})
        await websocket.close(code=4429)
        return

    try:
        await websocket.send_json({"event": "siap", "data": await kp.info_awal(sesi)})
        while True:
            try:
                pesan = await asyncio.wait_for(websocket.receive(), timeout=s.KAMERA_PENGUNJUNG_DIAM_DETIK)
            except asyncio.TimeoutError:
                await websocket.close(code=4408)
                break
            if pesan["type"] == "websocket.disconnect":
                break
            data = pesan.get("bytes")
            if data is not None:
                if len(data) > s.KAMERA_PENGUNJUNG_BYTE_MAKS:
                    await websocket.send_json({"event": "galat", "data": {"pesan": "Gambar terlalu besar."}})
                    continue
                await kp.tunggu_giliran(sesi)
                await kp.analisis(sesi, data)
                continue
            try:
                perintah = json.loads(pesan.get("text") or "{}")
            except ValueError:
                continue
            if isinstance(perintah, dict) and perintah.get("tipe") == "reset":
                kp.reset(sesi)
    except WebSocketDisconnect:
        pass
    finally:
        kp.tutup_sesi(sesi.id)
