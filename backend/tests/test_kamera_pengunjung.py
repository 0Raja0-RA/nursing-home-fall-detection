"""Kamera pengunjung: webcam dari browser yang dianalisis tanpa disimpan.

Model YOLO diganti tiruan, jadi tes ini menguji jalur WebSocket, state machine, kuota,
dan Telegram pribadi, bukan kemampuan model.
"""
import cv2
import numpy as np
import pytest
from sqlalchemy import func, select
from starlette.websockets import WebSocketDisconnect

from app.core.config import get_settings
from app.db.models import AlertRecord
from app.models.schemas import DetectionResult, PostureClass
from app.services import kamera_pengunjung as kp
from app.services import notification_service as ns
from app.services import telegram_bot
from tests.test_auth import _klien, _masuk, _masuk_pengunjung

JPEG = cv2.imencode(".jpg", np.zeros((480, 640, 3), np.uint8))[1].tobytes()
BERBARING = [DetectionResult(posture=PostureClass.LYING_ON_GROUND, confidence=0.9, bbox=[64, 240, 320, 360])]


@pytest.fixture
def klien(monkeypatch, tmp_path):
    s = get_settings()
    # Ambang pendek dan laju tinggi, supaya alarm terkonfirmasi dalam sepersekian detik.
    monkeypatch.setattr(s, "FALL_DURATION_THRESHOLD", 0.3)
    monkeypatch.setattr(s, "POSSIBLE_FALL_THRESHOLD", 0.1)
    monkeypatch.setattr(s, "KAMERA_PENGUNJUNG_FPS", 20.0)
    monkeypatch.setattr(s, "KAMERA_PENGUNJUNG_MAKS", 3)
    monkeypatch.setattr(kp, "run_inference", lambda _gambar: list(BERBARING))
    kp._sesi.clear()
    yield from _klien(monkeypatch, tmp_path)
    kp._sesi.clear()


def _sampai(ws, event, batas=40):
    """Terima pesan sampai event tertentu muncul. Pesan lain dikumpulkan."""
    lain = []
    for _ in range(batas):
        pesan = ws.receive_json()
        if pesan["event"] == event:
            return pesan, lain
        lain.append(pesan)
    raise AssertionError(f"event {event} tidak muncul; yang datang: {[p['event'] for p in lain]}")


def _kirim_sampai(ws, cocok, batas=40, terlihat=None):
    """Kirim gambar satu per satu sampai ada pesan masuk yang `cocok`.

    Tiap gambar dijawab satu "hasil". Alarm dan kabar Telegram bisa datang di sela-selanya,
    jadi semua pesan dibaca sampai hasil gambar terakhir, supaya tidak ada sisa yang
    terbaca oleh langkah berikutnya. `terlihat` (opsional) menampung semua pesan.
    """
    for _ in range(batas):
        ws.send_bytes(JPEG)
        ketemu = None
        while True:
            pesan = ws.receive_json()
            if terlihat is not None:
                terlihat.append(pesan)
            if ketemu is None and cocok(pesan):
                ketemu = pesan
            if pesan["event"] == "hasil":
                break
        if ketemu is not None:
            return ketemu
    raise AssertionError("pesan yang ditunggu tidak muncul")


def _kirim_sampai_alarm(ws):
    return _kirim_sampai(ws, lambda p: p["event"] == "alarm")


def _jumlah_alert(klien):
    async def hitung():
        async with klien.factory() as db:
            return await db.scalar(select(func.count(AlertRecord.id)))
    return klien.portal.call(hitung)


def test_tanpa_login_ditolak(klien):
    with pytest.raises(WebSocketDisconnect):
        with klien.websocket_connect("/ws/kamera-saya") as ws:
            ws.receive_json()


@pytest.mark.parametrize("masuk", [_masuk, _masuk_pengunjung])
def test_hasil_hanya_untuk_pengirim_dengan_koordinat_relatif(klien, masuk):
    assert masuk(klien).status_code == 200
    with klien.websocket_connect("/ws/kamera-saya") as ws:
        siap = ws.receive_json()
        assert siap["event"] == "siap"
        assert siap["data"]["telegram"] is None          # bot belum diatur di tes
        ws.send_bytes(JPEG)
        hasil, _ = _sampai(ws, "hasil")
        deteksi = hasil["data"]["deteksi"][0]
        assert deteksi["kata"] == "berbaring" and deteksi["ragu"] is False
        assert deteksi["kotak"] == [0.1, 0.5, 0.5, 0.75]  # dibagi 640 x 480
        assert hasil["data"]["observasi"] == "trigger_posture"


def test_alarm_tidak_menyimpan_apa_pun_dan_bisa_ditutup(klien):
    _masuk_pengunjung(klien)
    with klien.websocket_connect("/ws/kamera-saya") as ws:
        ws.receive_json()
        alarm = _kirim_sampai_alarm(ws)
        assert alarm["data"]["durasi"] >= 0.3
        assert _jumlah_alert(klien) == 0                # tidak ada baris di Riwayat

        ws.send_text('{"tipe": "reset"}')
        ws.send_bytes(JPEG)
        hasil, _ = _sampai(ws, "hasil")
        assert hasil["data"]["fall_state"] != "confirmed_fall"
        assert hasil["data"]["fall_duration"] < 0.3


def test_gambar_rusak_dijawab_galat_tanpa_memutus(klien):
    _masuk_pengunjung(klien)
    with klien.websocket_connect("/ws/kamera-saya") as ws:
        ws.receive_json()
        ws.send_bytes(b"bukan gambar")
        galat, _ = _sampai(ws, "galat")
        assert "tidak terbaca" in galat["data"]["pesan"]
        ws.send_bytes(JPEG)
        assert _sampai(ws, "hasil")[0]["event"] == "hasil"


def test_kuota_penuh_ditolak_dan_sesi_dilepas_saat_ditutup(klien, monkeypatch):
    monkeypatch.setattr(get_settings(), "KAMERA_PENGUNJUNG_MAKS", 1)
    _masuk_pengunjung(klien)
    with klien.websocket_connect("/ws/kamera-saya") as pertama:
        pertama.receive_json()
        with klien.websocket_connect("/ws/kamera-saya") as kedua:
            assert kedua.receive_json() == {"event": "penuh", "data": {"maks": 1}}
    # Sesi pertama sudah ditutup, jadi kuotanya kembali.
    assert kp.jumlah_sesi() == 0
    with klien.websocket_connect("/ws/kamera-saya") as lagi:
        assert lagi.receive_json()["event"] == "siap"


def test_telegram_pribadi_lewat_start(klien, monkeypatch):
    terkirim = []

    async def nama_bot():
        return "falldetect_uji_bot"

    async def kirim_ke_chat(chat_id, teks, foto=None):
        terkirim.append((chat_id, teks, foto))
        return True

    monkeypatch.setattr(get_settings(), "TELEGRAM_BOT_TOKEN", "uji")
    monkeypatch.setattr(ns, "nama_bot", nama_bot)
    monkeypatch.setattr(ns, "kirim_ke_chat", kirim_ke_chat)

    _masuk_pengunjung(klien)
    with klien.websocket_connect("/ws/kamera-saya") as ws:
        tautan = ws.receive_json()["data"]["telegram"]
        assert tautan.startswith("https://t.me/falldetect_uji_bot?start=")
        kode = tautan.split("start=")[1]

        pesan = {"chat": {"id": 777, "type": "private"}, "from": {"first_name": "Dosen"}, "text": f"/start {kode}"}
        klien.portal.call(telegram_bot.tangani_pesan, pesan)
        terhubung, _ = _sampai(ws, "telegram")
        assert terhubung["data"] == {"status": "terhubung", "nama": "Dosen"}
        assert terkirim[-1][0] == 777 and "Terhubung" in terkirim[-1][1]

        terlihat = []
        _kirim_sampai(ws, lambda p: p["event"] == "alarm", terlihat=terlihat)
        # Kabar Telegram dikirim di latar, jadi bisa datang bersama alarm atau sesudahnya.
        status = next((p for p in terlihat if p["event"] == "telegram"), None) \
            or _kirim_sampai(ws, lambda p: p["event"] == "telegram")
        assert status["data"]["status"] == "terkirim"
        chat_id, teks, foto = terkirim[-1]
        assert chat_id == 777 and "Kemungkinan jatuh" in teks and "bukan kejadian di panti" in teks
        assert foto is not None                         # foto yang sudah diburamkan

    # Grup tidak tersentuh: tidak ada pesan selain ke chat pribadi tadi.
    assert all(c == 777 for c, _, _ in terkirim)


def test_start_dengan_kode_lama_atau_tanpa_kode(klien, monkeypatch):
    terkirim = []

    async def kirim_ke_chat(chat_id, teks, foto=None):
        terkirim.append(teks)
        return True

    monkeypatch.setattr(ns, "kirim_ke_chat", kirim_ke_chat)
    pribadi = {"chat": {"id": 5, "type": "private"}, "from": {"first_name": "Tamu"}}
    klien.portal.call(telegram_bot.tangani_pesan, {**pribadi, "text": "/start kodelama"})
    klien.portal.call(telegram_bot.tangani_pesan, {**pribadi, "text": "/start"})
    assert "tidak berlaku" in terkirim[0]
    assert "Masuk ke dashboard" in terkirim[1]

    # /start di grup bukan urusan kamera pengunjung.
    klien.portal.call(telegram_bot.tangani_pesan,
                      {"chat": {"id": -100, "type": "group"}, "from": {}, "text": "/start kodelama"})
    assert len(terkirim) == 2
