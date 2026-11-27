"""HP sebagai kamera lewat QR ("Sambungkan HP").

Model YOLO diganti tiruan, jadi tes ini menguji jalur sambung: kode QR, pendaftaran HP,
gambar yang didorong HP, kamera bersumber perangkat:<id>, sertifikat, dan pendengar HTTPS.
"""
import asyncio
import socket
import time

import cv2
import httpx
import numpy as np
import pytest
from cryptography import x509

from app.api import sambung
from app.core.config import get_settings
from app.runtime import camera_manager, server_hp
from app.runtime.registry import registry
from app.services import kamera_hp, notification_service, sertifikat
from app.services.camera_service import tes_koneksi, validasi_sumber
from tests.test_auth import _klien, _masuk, _masuk_pengunjung

JPEG = cv2.imencode(".jpg", np.zeros((480, 640, 3), np.uint8))[1].tobytes()
# Bukan grup sungguhan. Tautan asli hanya ada di backend/.env.
TAUTAN_PALSU = "https://t.me/+UjiPalsu_Bukan-Grup01"


@pytest.fixture(autouse=True)
def bersih(monkeypatch):
    s = get_settings()
    # Tidak ada gambar yang dibuang karena datang terlalu rapat, kecuali tes yang mengujinya.
    monkeypatch.setattr(s, "HP_FPS", 1000.0)
    monkeypatch.setattr(s, "ALAMAT_HP", "")
    monkeypatch.setattr(s, "DASHBOARD_URL", "")
    monkeypatch.setattr(kamera_hp, "ip_lan", lambda: [])
    monkeypatch.setattr("app.runtime.detection_pipeline.run_inference", lambda _gambar: [])
    kamera_hp._perangkat.clear()
    kamera_hp._kode.clear()
    yield
    kamera_hp._perangkat.clear()
    kamera_hp._kode.clear()


@pytest.fixture
def klien(monkeypatch, tmp_path):
    for c in _klien(monkeypatch, tmp_path):
        try:
            yield c
        finally:
            c.portal.call(camera_manager.hentikan_semua)


def _kode(klien, **json):
    assert _masuk(klien).status_code == 200
    r = klien.post("/api/sambung/kode", json=json)
    assert r.status_code == 200, r.text
    return r.json()


def _daftar_hp(klien, nama="HP Bu Rina"):
    kode = _kode(klien)["kode"]
    r = klien.post("/api/hp/daftar", json={"kode": kode, "nama": nama, "model": "SM-A525F"})
    assert r.status_code == 200, r.text
    d = r.json()
    return d, {"X-Perangkat": d["id"], "X-Rahasia": d["rahasia"]}


def _kirim(klien, kepala, data=JPEG):
    return klien.post("/api/hp/bingkai", content=data, headers={**kepala, "Content-Type": "image/jpeg"})


def _perangkat(klien):
    r = klien.get("/api/sambung/perangkat")
    assert r.status_code == 200, r.text
    return {p["id"]: p for p in r.json()}


# ---- Kode QR dan pendaftaran -------------------------------

def test_qr_memuat_alamat_dan_kode(klien, monkeypatch):
    monkeypatch.setattr(get_settings(), "ALAMAT_HP", "192.168.1.5:8443")
    d = _kode(klien)
    assert d["berlaku_detik"] >= 60
    (a,) = d["alamat"]
    assert a["jenis"] == "atur" and a["url"] == "https://192.168.1.5:8443"
    assert a["tautan"] == f"https://192.168.1.5:8443/sambung#k={d['kode']}"
    assert a["qr"].startswith("data:image/svg+xml")


def test_tanpa_alamat_ada_catatan_dan_alamat_salah_ditolak(klien):
    d = _kode(klien)
    assert d["alamat"] == [] and d["catatan"], "tim diberi tahu kenapa belum ada QR"
    assert klien.post("/api/sambung/kode", json={"dasar": "ftp://laptop"}).status_code == 400
    isian = klien.post("/api/sambung/kode", json={"dasar": "192.168.1.7:8443"}).json()["alamat"]
    assert [a["url"] for a in isian] == ["https://192.168.1.7:8443"]


def test_hp_mendaftar_dengan_nama_dari_hp_itu(klien):
    d, _ = _daftar_hp(klien, nama="  HP   Bu Rina ")
    assert d["id"].startswith("hp-") and d["rahasia"] and d["nama"] == "HP Bu Rina"
    p = _perangkat(klien)[d["id"]]
    assert p["nama"] == "HP Bu Rina" and p["model"] == "SM-A525F"
    assert p["source"] == f"perangkat:{d['id']}"
    assert p["tersambung"] is False and p["detik_terakhir"] is None and p["kamera_id"] is None
    assert "rahasia" not in p and "rahasia_hash" not in p


def test_kode_salah_atau_basi_ditolak(klien):
    kode = _kode(klien)["kode"]
    assert klien.post("/api/hp/daftar", json={"kode": "bukan-kode", "nama": "x"}).status_code == 403
    kamera_hp._kode[kode] = time.monotonic() - 1
    r = klien.post("/api/hp/daftar", json={"kode": kode, "nama": "x"})
    assert r.status_code == 403 and "tidak berlaku" in r.json()["detail"]


def test_jumlah_hp_dibatasi(klien, monkeypatch):
    monkeypatch.setattr(get_settings(), "HP_MAKS", 1)
    _daftar_hp(klien)
    kode = _kode(klien)["kode"]
    assert klien.post("/api/hp/daftar", json={"kode": kode, "nama": "HP kedua"}).status_code == 409


def test_qr_dan_daftar_hp_hanya_untuk_tim(klien, monkeypatch):
    monkeypatch.setattr(get_settings(), "TELEGRAM_LINK_GRUP", TAUTAN_PALSU)
    assert klien.post("/api/sambung/kode", json={}).status_code == 401
    assert klien.get("/api/sambung/perangkat").status_code == 401
    assert klien.get("/api/sambung/telegram").status_code == 401
    assert _masuk_pengunjung(klien).status_code == 200
    assert klien.post("/api/sambung/kode", json={}).status_code == 403
    assert klien.get("/api/sambung/perangkat").status_code == 403
    r = klien.get("/api/sambung/telegram")
    assert r.status_code == 403 and TAUTAN_PALSU not in r.text


# ---- QR grup Telegram --------------------------------------

def _grup(klien):
    r = klien.get("/api/sambung/telegram")
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()


def test_qr_grup_telegram_dari_env(klien, monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "TELEGRAM_BOT_TOKEN", "")
    monkeypatch.setattr(s, "TELEGRAM_CHAT_ID", "")
    assert _masuk(klien).status_code == 200

    monkeypatch.setattr(s, "TELEGRAM_LINK_GRUP", "")
    assert _grup(klien) == {"tersedia": False, "tautan": None, "qr": None, "bot_siap": False, "catatan": ""}

    monkeypatch.setattr(s, "TELEGRAM_LINK_GRUP", f"  {TAUTAN_PALSU} ")
    d = _grup(klien)
    assert d["tersedia"] is True and d["tautan"] == TAUTAN_PALSU
    assert d["qr"] == sambung._qr(TAUTAN_PALSU) and d["qr"].startswith("data:image/svg+xml")
    assert d["bot_siap"] is False and d["catatan"] == ""

    monkeypatch.setattr(notification_service, "dikonfigurasi", lambda: True)
    assert _grup(klien)["bot_siap"] is True

    monkeypatch.setattr(s, "TELEGRAM_LINK_GRUP", "https://t.me/joinchat/AbC_12-x")
    assert _grup(klien)["tersedia"] is True, "bentuk lama tautan undangan tetap diterima"


@pytest.mark.parametrize("isian", [
    "t.me/+UjiPalsu01",                    # tanpa https
    "https://t.me/namagrup",               # grup publik, bukan tautan undangan
    "https://contoh.com/+UjiPalsu01",
    "https://t.me/+UjiPalsu01?x=1",
    "https://t.me/+UjiPalsu01 https://t.me/+lain",
])
def test_tautan_grup_yang_salah_tidak_ditampilkan(klien, monkeypatch, isian):
    monkeypatch.setattr(get_settings(), "TELEGRAM_LINK_GRUP", isian)
    assert _masuk(klien).status_code == 200
    d = _grup(klien)
    assert d["tersedia"] is False and d["tautan"] is None and d["qr"] is None
    assert "https://t.me/+" in d["catatan"]
    assert isian not in d["catatan"], "isi .env tidak diulang di jawaban"


# ---- Gambar dari HP ----------------------------------------

def test_gambar_butuh_rahasia_dan_jpeg(klien, monkeypatch):
    d, kepala = _daftar_hp(klien)
    assert _kirim(klien, {}).status_code == 401
    assert _kirim(klien, {**kepala, "X-Rahasia": "salah"}).status_code == 401
    assert _kirim(klien, kepala, b"bukan gambar").status_code == 400
    monkeypatch.setattr(get_settings(), "HP_BYTE_MAKS", 1000)
    assert _kirim(klien, kepala, b"\xff\xd8\xff" + b"0" * 2000).status_code == 413
    monkeypatch.setattr(get_settings(), "HP_BYTE_MAKS", 500_000)

    r = _kirim(klien, kepala)
    assert r.status_code == 200
    assert r.json()["status"] == "menunggu" and r.json()["kamera"] is None and r.json()["nama"] == "HP Bu Rina"
    p = _perangkat(klien)[d["id"]]
    assert p["tersambung"] is True and p["detik_terakhir"] is not None
    g = klien.get(f"/api/sambung/perangkat/{d['id']}/gambar")
    assert g.status_code == 200 and g.headers["content-type"] == "image/jpeg" and g.content == JPEG


def test_hp_mengganti_nama_dan_berhenti(klien):
    d, kepala = _daftar_hp(klien)
    _kirim(klien, kepala)
    r = klien.post("/api/hp/nama", json={"nama": "HP Siti"}, headers=kepala)
    assert r.status_code == 200 and r.json()["nama"] == "HP Siti"
    assert klien.post("/api/hp/putus", headers=kepala).status_code == 204
    p = _perangkat(klien)[d["id"]]
    assert p["nama"] == "HP Siti" and p["tersambung"] is False
    assert p["detik_terakhir"] is not None, "laptop tetap tahu kapan HP terakhir mengirim"


@pytest.mark.asyncio
async def test_gambar_yang_terlalu_rapat_dibuang(monkeypatch):
    monkeypatch.setattr(get_settings(), "HP_FPS", 1.0)
    p = kamera_hp.Perangkat(id="hp-uji", nama="HP", model="", rahasia_hash="", dibuat="")
    kamera_hp._perangkat[p.id] = p
    kedua = cv2.imencode(".jpg", np.full((480, 640, 3), 255, np.uint8))[1].tobytes()
    await kamera_hp.terima(p, JPEG)
    await kamera_hp.terima(p, kedua)
    assert p.jpeg == JPEG, "gambar kedua datang 0 detik kemudian; batasnya 0,5 detik pada HP_FPS 1"


# ---- HP menjadi kamera -------------------------------------

def _tunggu(syarat, batas=3.0):
    akhir = time.monotonic() + batas
    while time.monotonic() < akhir:
        if syarat():
            return True
        time.sleep(0.05)
    return False


def test_hp_dipakai_sebagai_kamera(klien):
    d, kepala = _daftar_hp(klien)
    _kirim(klien, kepala)
    r = klien.post("/api/cameras/", json={"name": "Kamar Bu Rina", "source": f"perangkat:{d['id']}", "rotate": 0})
    assert r.status_code == 201, r.text
    cam = r.json()
    assert cam["is_active"] is True, "gambar terakhir HP langsung dipakai, bukan Terputus dulu"
    kamera = registry.cameras[cam["camera_id"]]
    assert isinstance(kamera, kamera_hp.KameraPerangkat)

    nomor = kamera.nomor_frame
    r = _kirim(klien, kepala)
    assert r.json()["status"] == "dipakai" and r.json()["kamera"] == "Kamar Bu Rina"
    assert kamera.nomor_frame == nomor + 1
    assert _perangkat(klien)[d["id"]]["kamera_id"] == cam["camera_id"]

    # Pratinjau di dialog memakai gambar olahan kamera (tampilan privasinya), bukan gambar mentah.
    assert _tunggu(lambda: registry.frame_seq.get(cam["camera_id"], 0) >= 2), "kedua gambar dianalisis"
    g = klien.get(f"/api/sambung/perangkat/{d['id']}/gambar")
    assert g.status_code == 200 and g.content == registry.latest_jpeg[cam["camera_id"]]

    assert klien.patch(f"/api/cameras/{cam['camera_id']}", json={"name": "Kamar 3"}).status_code == 200
    assert _kirim(klien, kepala).json()["kamera"] == "Kamar 3", "nama baru langsung terlihat di HP"

    r = klien.delete(f"/api/sambung/perangkat/{d['id']}")
    assert r.status_code == 409 and "Kamar 3" in r.json()["detail"]
    assert klien.delete(f"/api/cameras/{cam['camera_id']}").status_code == 204
    assert klien.delete(f"/api/sambung/perangkat/{d['id']}").status_code == 204
    assert _kirim(klien, kepala).status_code == 401, "HP yang dilupakan harus memindai QR baru"


def test_hp_berhenti_kamera_terputus_dengan_jam_yang_benar(klien):
    d, kepala = _daftar_hp(klien)
    _kirim(klien, kepala)
    r = klien.post("/api/cameras/", json={"name": "Kamar", "source": f"perangkat:{d['id']}", "rotate": 0})
    kamera = registry.cameras[r.json()["camera_id"]]
    sebelum = kamera.waktu_frame_terakhir
    assert klien.post("/api/hp/putus", headers=kepala).status_code == 204
    assert kamera.sedang_mengalir is False and kamera.get_latest_frame() is None
    # "Terputus sejak" menunjuk gambar terakhir, bukan saat komputer dinyalakan.
    assert abs((kamera.waktu_frame_terakhir - sebelum).total_seconds()) < 1
    _kirim(klien, kepala)
    assert kamera.sedang_mengalir is True, "HP yang mengirim lagi langsung tersambung"


def test_sumber_perangkat_yang_tidak_terdaftar_ditolak(klien):
    assert _masuk(klien).status_code == 200
    r = klien.post("/api/cameras/", json={"name": "Kamar", "source": "perangkat:hp-tidakada"})
    assert r.status_code == 400 and "belum terdaftar" in r.json()["detail"]


@pytest.mark.asyncio
async def test_validasi_dan_tes_koneksi_sumber_perangkat():
    assert validasi_sumber("perangkat:hp-tidakada")[0] is False
    p = kamera_hp.Perangkat(id="hp-uji", nama="HP Uji", model="", rahasia_hash="", dibuat="")
    kamera_hp._perangkat[p.id] = p
    assert validasi_sumber("perangkat:hp-uji") == (True, "")
    belum = tes_koneksi("perangkat:hp-uji")
    assert belum["ok"] is False and "belum mengirim gambar" in belum["pesan"]
    await kamera_hp.terima(p, JPEG)
    hasil = tes_koneksi("perangkat:hp-uji", rotate=90)
    assert hasil["ok"] is True and (hasil["lebar"], hasil["tinggi"]) == (480, 640)
    assert hasil["jpeg"][:3] == b"\xff\xd8\xff"


@pytest.mark.asyncio
async def test_pipeline_menganalisis_tiap_gambar_sekali(monkeypatch):
    """HP mengirim lebih jarang daripada laju pipeline; gambar yang sama tidak dianalisis ulang."""
    from app.runtime.detection_pipeline import camera_pipeline
    from app.services.state_machine import FallStateMachine

    monkeypatch.setattr(get_settings(), "CAMERA_FPS", 50)
    dianalisis = []
    monkeypatch.setattr("app.runtime.detection_pipeline.run_inference", lambda f: dianalisis.append(1) or [])
    kamera_hp._perangkat["hp-uji"] = kamera_hp.Perangkat(id="hp-uji", nama="HP", model="", rahasia_hash="", dibuat="")
    kamera = kamera_hp.KameraPerangkat(camera_id="cam-hp-uji", source="perangkat:hp-uji", rotate=0)
    kamera.start()
    gambar = np.zeros((48, 64, 3), np.uint8)

    async def dorong():
        for _ in range(3):
            kamera.terima(gambar)
            await asyncio.sleep(0.2)
        kamera.is_active = False

    try:
        await asyncio.gather(camera_pipeline(kamera, FallStateMachine(camera_id="cam-hp-uji")), dorong())
    finally:
        from app.services import klip

        for peta in (registry.latest_status, registry.latest_detection, registry.latest_jpeg,
                     registry.latest_jpeg_asli, registry.frame_seq, registry.diagnostik):
            peta.pop("cam-hp-uji", None)
        klip.penyangga.lupakan("cam-hp-uji")
    assert len(dianalisis) == 3


# ---- Simpan, alamat, halaman -------------------------------

def test_perangkat_bertahan_setelah_backend_menyala_ulang(klien):
    d, kepala = _daftar_hp(klien)
    kamera_hp._perangkat.clear()

    async def muat():
        async with klien.factory() as db:
            await kamera_hp.muat(db)

    klien.portal.call(muat)
    assert kamera_hp.periksa(d["id"], d["rahasia"]) is not None
    assert _kirim(klien, kepala).status_code == 200, "HP yang halamannya masih terbuka menyambung lagi"


def test_urutan_alamat_qr(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "ALAMAT_HP", "10.0.0.9:9443")
    monkeypatch.setattr(s, "DASHBOARD_URL", "https://contoh.trycloudflare.com/dashboard")
    monkeypatch.setattr(s, "HP_HTTPS_PORT", 8443)
    monkeypatch.setattr(server_hp, "berjalan", lambda: True)
    monkeypatch.setattr(kamera_hp, "ip_lan", lambda: ["192.168.1.5"])
    monkeypatch.setattr(kamera_hp, "dalam_docker", lambda: False)
    urutan = [(a["jenis"], a["url"]) for a in kamera_hp.alamat_qr("192.168.1.7:8443")]
    assert urutan == [
        ("isian", "https://192.168.1.7:8443"),
        ("atur", "https://10.0.0.9:9443"),
        ("internet", "https://contoh.trycloudflare.com"),
        ("lan", "https://192.168.1.5:8443"),
    ]
    monkeypatch.setattr(kamera_hp, "dalam_docker", lambda: True)
    assert "lan" not in [a["jenis"] for a in kamera_hp.alamat_qr()], "IP dari dalam Docker tidak bisa dicapai HP"
    assert kamera_hp.normalkan_alamat("http://localhost:8000/x") == "http://localhost:8000"
    assert kamera_hp.normalkan_alamat("ftp://laptop") is None
    assert kamera_hp.normalkan_alamat("") is None


def test_halaman_sambung_tanpa_login(klien):
    r = klien.get("/sambung")
    assert r.status_code == 200 and "Jadikan HP ini kamera" in r.text
    assert r.headers["content-type"].startswith("text/html")
    assert r.headers["cache-control"] == "no-cache" and r.headers["x-content-type-options"] == "nosniff"


def test_sertifikat_dibuat_dan_dipakai_ulang(tmp_path):
    crt, key = sertifikat.siapkan(tmp_path, ["192.168.1.5"])
    san = x509.load_pem_x509_certificate(crt.read_bytes()).extensions.get_extension_for_class(
        x509.SubjectAlternativeName).value
    assert {str(a) for a in san.get_values_for_type(x509.IPAddress)} == {"127.0.0.1", "192.168.1.5"}
    assert san.get_values_for_type(x509.DNSName) == ["localhost"]
    awal = crt.read_bytes()
    assert sertifikat.siapkan(tmp_path, ["192.168.1.5"])[0].read_bytes() == awal, "IP sama: dipakai ulang"
    baru = sertifikat.siapkan(tmp_path, ["10.0.0.3"])[0].read_bytes()
    assert baru != awal, "IP laptop berganti: dibuat ulang"


# ---- Pendengar HTTPS untuk HP ------------------------------

def _port_bebas():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.mark.asyncio
async def test_pendengar_https_hanya_melayani_halaman_hp(monkeypatch, tmp_path):
    from app.main import app

    port = _port_bebas()
    monkeypatch.setattr(server_hp, "HOST", "127.0.0.1")
    monkeypatch.setattr(get_settings(), "HP_TLS_DIR", str(tmp_path / "tls"))
    monkeypatch.setattr(get_settings(), "HP_HTTPS_PORT", port)
    await server_hp.mulai(app)
    try:
        assert server_hp.berjalan() and server_hp.alasan_mati() == ""
        async with httpx.AsyncClient(verify=False, timeout=5) as c:
            r = await c.get(f"https://127.0.0.1:{port}/sambung")
            assert r.status_code == 200 and "Jadikan HP ini kamera" in r.text
            assert (await c.post(f"https://127.0.0.1:{port}/api/hp/bingkai")).status_code == 401
            assert (await c.get(f"https://127.0.0.1:{port}/api/health")).status_code == 404, "dashboard dan API lain tidak terbuka ke jaringan"
            assert (await c.get(f"https://127.0.0.1:{port}/api/cameras/")).status_code == 404
    finally:
        await server_hp.berhenti()
    assert not server_hp.berjalan()


@pytest.mark.asyncio
async def test_port_terpakai_tidak_mematikan_backend(monkeypatch, tmp_path):
    from app.main import app

    monkeypatch.setattr(server_hp, "HOST", "127.0.0.1")
    monkeypatch.setattr(get_settings(), "HP_TLS_DIR", str(tmp_path / "tls"))
    with socket.socket() as penghalang:
        penghalang.bind(("127.0.0.1", 0))
        penghalang.listen()
        monkeypatch.setattr(get_settings(), "HP_HTTPS_PORT", penghalang.getsockname()[1])
        await server_hp.mulai(app)
    assert not server_hp.berjalan() and "sudah dipakai" in server_hp.alasan_mati()
    await server_hp.berhenti()
