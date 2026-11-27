"""
server_hp.py
============
Pendengar HTTPS kedua (HP_HTTPS_PORT, bawaan 8443) untuk HP di jaringan yang sama.

Aplikasinya sama dengan server utama, dilayani lewat https dengan sertifikat buatan sendiri,
karena browser HP baru mau membuka kamera di alamat https. Pendengar ini terbuka ke jaringan
(0.0.0.0), jadi hanya halaman /sambung dan /api/hp/* yang dilayaninya. Dashboard dan API
lainnya tetap di server utama, di alamat yang dipilih launcher (run-backend.bat memakai
127.0.0.1:8000, hanya dari laptop itu sendiri).

Dijalankan dari lifespan aplikasi di event loop yang sama:
- lifespan="off", supaya kamera dan pekerja latar tidak dinyalakan dua kali;
- sinyal (Ctrl+C) tetap ditangani server utama;
- socket di-bind sendiri lebih dulu. Uvicorn memanggil sys.exit() bila gagal bind, dan dari
  dalam task itu akan ikut mematikan backend. Port yang sudah dipakai cukup dicatat.
"""

from __future__ import annotations

import asyncio
import contextlib
import socket
import sys
from pathlib import Path
from typing import Optional

import uvicorn

from app.core.config import get_settings
from app.core.logging import get_logger

log = get_logger("app.runtime.server_hp")

# Semua antarmuka, supaya HP di Wi-Fi yang sama bisa menjangkaunya. Tes memakai 127.0.0.1.
HOST = "0.0.0.0"

_server: Optional[uvicorn.Server] = None
_tugas: Optional[asyncio.Task] = None
_alasan_mati = "Pendengar HTTPS untuk HP belum dinyalakan."


class _ServerTanpaSinyal(uvicorn.Server):
    @contextlib.contextmanager
    def capture_signals(self):
        yield


def berjalan() -> bool:
    return _server is not None and _server.started and not _server.should_exit


def alasan_mati() -> str:
    """Kenapa HP di jaringan yang sama belum bisa menyambung; kosong bila berjalan."""
    return "" if berjalan() else _alasan_mati


def _hanya_untuk_hp(app):
    """Lewatkan hanya halaman sambung dan API HP; jalur lain dijawab 404."""
    async def asgi(scope, receive, send):
        jalur = scope.get("path", "")
        if scope["type"] == "http" and (jalur == "/sambung" or jalur.startswith("/api/hp/")):
            return await app(scope, receive, send)
        if scope["type"] == "websocket":
            await receive()
            await send({"type": "websocket.close", "code": 1008})
            return
        isi = "Alamat ini hanya untuk menyambungkan HP sebagai kamera: buka /sambung.".encode()
        await send({"type": "http.response.start", "status": 404,
                    "headers": [(b"content-type", b"text/plain; charset=utf-8"),
                                (b"content-length", str(len(isi)).encode())]})
        await send({"type": "http.response.body", "body": isi})
    return asgi


def folder_tls() -> Path:
    folder = Path(get_settings().HP_TLS_DIR)
    return folder if folder.is_absolute() else Path(__file__).resolve().parents[2] / folder


async def mulai(app) -> None:
    global _server, _tugas, _alasan_mati
    from app.services import kamera_hp, sertifikat

    s = get_settings()
    port = s.HP_HTTPS_PORT
    if port <= 0:
        _alasan_mati = "HP_HTTPS_PORT diisi 0, jadi HP hanya bisa menyambung lewat ALAMAT_HP."
        return
    try:
        crt, key = await asyncio.to_thread(sertifikat.siapkan, folder_tls(), kamera_hp.ip_lan())
    except ImportError:
        _alasan_mati = "Paket cryptography belum terpasang. Jalankan: pip install -r backend/requirements.txt"
        log.info(f"⚠️  {_alasan_mati}")
        return
    except Exception as e:
        _alasan_mati = f"Sertifikat HTTPS gagal dibuat: {e}"
        log.info(f"⚠️  {_alasan_mati}")
        return

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if not sys.platform.startswith("win"):
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.bind((HOST, port))
    except OSError:
        sock.close()
        _alasan_mati = f"Port {port} sudah dipakai program lain. Ganti HP_HTTPS_PORT, lalu nyalakan ulang backend."
        log.info(f"⚠️  {_alasan_mati}")
        return

    config = uvicorn.Config(_hanya_untuk_hp(app), ssl_certfile=str(crt), ssl_keyfile=str(key),
                            lifespan="off", log_config=None, timeout_graceful_shutdown=3)
    server = _ServerTanpaSinyal(config)

    async def jalan() -> None:
        global _alasan_mati
        try:
            await server.serve(sockets=[sock])
        except (Exception, SystemExit) as e:          # jangan sampai mematikan backend
            _alasan_mati = f"Pendengar HTTPS untuk HP berhenti: {e!r}"
            log.info(f"⚠️  {_alasan_mati}")
        finally:
            sock.close()

    _server, _tugas = server, asyncio.create_task(jalan())
    for _ in range(50):
        if server.started or _tugas.done():
            break
        await asyncio.sleep(0.05)
    if berjalan():
        log.info(f"📱 HP di jaringan yang sama: https://<IP laptop>:{port}/sambung")


async def berhenti() -> None:
    global _server, _tugas
    if _server is not None:
        _server.should_exit = True
    if _tugas is not None:
        try:
            await asyncio.wait_for(_tugas, timeout=6)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            _tugas.cancel()
    _server, _tugas = None, None
