"""
kamera_hp.py
============
HP atau browser laptop sebagai kamera biasa, disambungkan lewat QR ("Sambungkan HP").

Alurnya:
1. Tim menekan Sambungkan HP di Daftar Kamera. Server membuat kode sambung yang berlaku
   HP_KODE_MENIT menit, dan QR-nya berisi <alamat>/sambung#k=<kode>.
2. HP membuka halaman itu, menulis namanya (terisi model HP bila browser memberikannya),
   lalu mendaftar dengan kode tadi. Server membalas id dan rahasia perangkat. Halaman
   menyimpannya di localStorage, jadi HP yang terputus bisa menyambung lagi tanpa QR baru.
3. Halaman mengirim gambar JPEG beberapa kali per detik. Selama perangkat belum dipakai,
   gambarnya hanya jadi pratinjau di dialog tim. Setelah tim menekan Pakai, kamera bersumber
   "perangkat:<id>" menerima gambar itu dan diproses seperti webcam: alarm, riwayat, Telegram.

Nama perangkat datang dari HP itu sendiri. Pemindaian jaringan tidak bisa mengetahui nama HP:
alamat MAC HP diacak, nama dari router jarang tersedia, dan aplikasi kamera tidak menyebutnya.
Pemindaian juga hanya menemukan perangkat yang sedang menyiarkan video, jadi HP orang lain di
rumah yang sama tidak pernah muncul kecuali ia sendiri membuka halaman sambung.

Rahasia perangkat hanya disimpan sebagai hash SHA-256 di app_settings.
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import re
import secrets
import socket
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

import cv2
import numpy as np
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.logging import get_logger, utc_now_naive
from app.db.models import AppSetting
from app.services.camera_service import CameraService
from app.services.kamera_pengunjung import baca_jpeg

log = get_logger("app.services.kamera_hp")

PREFIKS = "perangkat:"
KUNCI_SETELAN = "perangkat_hp"
NAMA_MAKS = 60
# Nama adaptor jaringan virtual yang tidak bisa dicapai HP (WSL, Hyper-V, VirtualBox, ...).
_ADAPTOR_VIRTUAL = ("vethernet", "virtualbox", "vmware", "loopback", "docker", "wsl", "hyper-v", "vbox")


@dataclass
class Perangkat:
    """Satu HP atau browser yang pernah mendaftar dengan kode sambung."""
    id: str
    nama: str
    model: str
    rahasia_hash: str
    dibuat: str
    # Hanya di memori: gambar terakhir untuk pratinjau, kapan gambar itu datang, dan
    # apakah halamannya menekan Berhenti sesudah itu.
    jpeg: Optional[bytes] = None
    terakhir: float = 0.0
    berhenti: bool = False


_perangkat: dict[str, Perangkat] = {}
_kode: dict[str, float] = {}             # kode sambung -> batas berlaku (time.monotonic)


# ---- Kode sambung --------------------------------------------------------------

def _buang_kode_basi() -> None:
    sekarang = time.monotonic()
    for kode in [k for k, batas in _kode.items() if batas <= sekarang]:
        del _kode[kode]


def buat_kode() -> tuple[str, int]:
    """Kode baru untuk QR. Returns: (kode, lama berlakunya dalam detik)."""
    _buang_kode_basi()
    detik = max(60, int(get_settings().HP_KODE_MENIT * 60))
    # Karakter token_urlsafe aman di fragmen URL, jadi QR tidak perlu di-encode lagi.
    kode = secrets.token_urlsafe(12)
    _kode[kode] = time.monotonic() + detik
    return kode, detik


def kode_berlaku(kode: str) -> bool:
    _buang_kode_basi()
    return any(secrets.compare_digest(kode, k) for k in _kode) if kode else False


# ---- Perangkat ----------------------------------------------------------------

def _hash(rahasia: str) -> str:
    return hashlib.sha256(rahasia.encode()).hexdigest()


def nama_bersih(nama: str) -> str:
    """Spasi dirapikan dan panjangnya dibatasi; kosong menjadi "HP tanpa nama"."""
    nama = re.sub(r"\s+", " ", nama or "").strip()[:NAMA_MAKS].strip()
    return nama or "HP tanpa nama"


def daftar_perangkat() -> list[Perangkat]:
    return sorted(_perangkat.values(), key=lambda p: p.dibuat)


def cari(perangkat_id: str) -> Optional[Perangkat]:
    return _perangkat.get(perangkat_id)


def periksa(perangkat_id: str, rahasia: str) -> Optional[Perangkat]:
    """Perangkat bila id dan rahasianya cocok, selain itu None."""
    p = _perangkat.get(perangkat_id or "")
    if p is None or not rahasia:
        return None
    return p if secrets.compare_digest(p.rahasia_hash, _hash(rahasia)) else None


async def daftar(db: AsyncSession, kode: str, nama: str, model: str) -> tuple[Perangkat, str]:
    """Daftarkan perangkat baru dengan kode dari QR.

    Returns: (perangkat, rahasia). Rahasianya hanya dikirim sekali, ke perangkat itu.
    Raises: PermissionError bila kode tidak berlaku, OverflowError bila sudah penuh.
    """
    if not kode_berlaku(kode):
        raise PermissionError("Kode QR ini sudah tidak berlaku. Minta QR baru di laptop: Daftar Kamera, lalu Sambungkan HP.")
    maks = get_settings().HP_MAKS
    if len(_perangkat) >= maks:
        raise OverflowError(f"Sudah ada {maks} perangkat terdaftar. Lupakan perangkat yang tidak dipakai di "
                            "dialog Sambungkan HP, lalu coba lagi.")
    perangkat_id = f"hp-{secrets.token_hex(3)}"
    while perangkat_id in _perangkat:
        perangkat_id = f"hp-{secrets.token_hex(3)}"
    rahasia = secrets.token_urlsafe(24)
    p = Perangkat(id=perangkat_id, nama=nama_bersih(nama), model=(model or "").strip()[:NAMA_MAKS],
                  rahasia_hash=_hash(rahasia), dibuat=utc_now_naive().isoformat(timespec="seconds"))
    _perangkat[p.id] = p
    await simpan(db)
    log.info(f"📱 Perangkat {p.id} ({p.nama}) terdaftar")
    return p, rahasia


async def ganti_nama(db: AsyncSession, p: Perangkat, nama: str) -> None:
    p.nama = nama_bersih(nama)
    await simpan(db)


async def lupakan(db: AsyncSession, perangkat_id: str) -> bool:
    if _perangkat.pop(perangkat_id, None) is None:
        return False
    await simpan(db)
    log.info(f"📱 Perangkat {perangkat_id} dilupakan")
    return True


async def simpan(db: AsyncSession) -> None:
    """Simpan daftar perangkat (tanpa gambar) ke app_settings."""
    isi = json.dumps([
        {"id": p.id, "nama": p.nama, "model": p.model, "rahasia_hash": p.rahasia_hash, "dibuat": p.dibuat}
        for p in daftar_perangkat()
    ])
    baris = await db.get(AppSetting, KUNCI_SETELAN)
    if baris is None:
        db.add(AppSetting(key=KUNCI_SETELAN, value=isi))
    else:
        baris.value = isi
    await db.commit()


async def muat(db: AsyncSession) -> None:
    """Muat daftar perangkat saat backend menyala, supaya HP yang halamannya masih terbuka
    langsung tersambung lagi tanpa memindai QR baru."""
    baris = await db.get(AppSetting, KUNCI_SETELAN)
    try:
        data = json.loads(baris.value) if baris else []
    except ValueError:
        log.info("⚠️  Daftar perangkat HP di database rusak; dimulai kosong")
        data = []
    lama = dict(_perangkat)
    _perangkat.clear()
    for d in data:
        try:
            p = Perangkat(id=d["id"], nama=d["nama"], model=d.get("model", ""),
                          rahasia_hash=d["rahasia_hash"], dibuat=d.get("dibuat", ""))
        except (KeyError, TypeError):
            continue
        if p.id in lama:
            p.jpeg, p.terakhir, p.berhenti = lama[p.id].jpeg, lama[p.id].terakhir, lama[p.id].berhenti
        _perangkat[p.id] = p


# ---- Gambar -------------------------------------------------------------------

def adalah_jpeg(data: bytes) -> bool:
    return len(data) > 3 and data[:3] == b"\xff\xd8\xff"


def tersambung(p: Perangkat) -> bool:
    """True bila perangkat mengirim gambar dalam CAMERA_STALE_SEC terakhir dan belum berhenti."""
    return (bool(p.terakhir) and not p.berhenti
            and time.monotonic() - p.terakhir <= get_settings().CAMERA_STALE_SEC)


def kamera_untuk(perangkat_id: str) -> Optional["KameraPerangkat"]:
    """Kamera yang sedang berjalan dengan sumber perangkat ini, bila ada."""
    from app.runtime.registry import registry

    sumber = PREFIKS + perangkat_id
    for kamera in list(registry.cameras.values()):
        if isinstance(kamera, KameraPerangkat) and kamera.source == sumber:
            return kamera
    return None


async def terima(p: Perangkat, jpeg: bytes) -> Optional["KameraPerangkat"]:
    """Simpan gambar sebagai pratinjau, dan teruskan ke kameranya bila perangkat dipakai.

    Returns: kamera yang menerima gambar, atau None bila perangkat belum dipakai.
    Raises: ValueError bila gambar untuk kamera tidak bisa dibaca.
    """
    sekarang = time.monotonic()
    kamera = kamera_untuk(p.id)
    # Halaman kita mengirim HP_FPS kali per detik. Gambar yang datang jauh lebih rapat
    # dari itu dibuang tanpa di-decode, supaya klien yang salah tidak menghabiskan CPU.
    if not p.berhenti and p.terakhir and sekarang - p.terakhir < 0.5 / max(get_settings().HP_FPS, 0.1):
        return kamera
    p.jpeg = jpeg
    p.terakhir = sekarang
    p.berhenti = False
    if kamera is not None:
        gambar = await asyncio.to_thread(baca_jpeg, jpeg)
        if gambar is None:
            raise ValueError("Gambar dari kamera tidak terbaca.")
        kamera.terima(gambar)
    return kamera


def putus(p: Perangkat) -> None:
    """Halaman berhenti mengirim: tandai terputus sekarang, bukan setelah gambar basi.
    Jam gambar terakhir tidak diubah, supaya laptop tetap bisa menulis kapan HP terakhir mengirim."""
    p.berhenti = True
    kamera = kamera_untuk(p.id)
    if kamera is not None:
        kamera.putus()


# ---- Sumber kamera "perangkat:<id>" ---------------------------------------------

def id_dari_sumber(source: str) -> str:
    return source.strip()[len(PREFIKS):]


def validasi(source: str) -> tuple[bool, str]:
    """Dipanggil validasi_sumber sebelum kamera disimpan."""
    if id_dari_sumber(source) not in _perangkat:
        return False, ("Perangkat itu belum terdaftar. Sambungkan HP-nya dulu lewat tombol "
                       "Sambungkan HP, lalu tekan Pakai di dialog itu.")
    return True, ""


def tes(source: str, rotate: int = 0) -> dict:
    """Pengganti tes_koneksi untuk perangkat: pakai gambar terakhir yang dikirimnya."""
    from app.services.camera_service import _ROTATE_CODES

    p = _perangkat.get(id_dari_sumber(source))
    if p is None:
        return {"ok": False, "pesan": validasi(source)[1]}
    if p.jpeg is None or not tersambung(p):
        return {"ok": False, "pesan": f"{p.nama} belum mengirim gambar. Buka halaman sambung di perangkat itu "
                                      "lalu tekan Mulai kamera."}
    gambar = baca_jpeg(p.jpeg)
    if gambar is None:
        return {"ok": False, "pesan": "Gambar terakhir dari perangkat itu tidak terbaca."}
    if _ROTATE_CODES.get(rotate) is not None:
        gambar = cv2.rotate(gambar, _ROTATE_CODES[rotate])
    tinggi, lebar = gambar.shape[:2]
    _, jpeg = cv2.imencode(".jpg", gambar, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return {"ok": True, "pesan": "", "lebar": lebar, "tinggi": tinggi, "fps": get_settings().HP_FPS,
            "detik_gambar_pertama": 0.0, "jpeg": jpeg.tobytes()}


class KameraPerangkat(CameraService):
    """Kamera yang gambarnya didorong dari halaman /sambung, bukan dibaca OpenCV.

    Tidak punya thread capture. Gambar datang lewat terima(), dan sisanya warisan
    CameraService: gambar basi setelah CAMERA_STALE_SEC membuat kamera terbaca Terputus.
    `nomor_frame` dipakai pipeline supaya gambar yang sama tidak dianalisis berulang,
    karena perangkat mengirim lebih jarang (HP_FPS) daripada laju pipeline (CAMERA_FPS).
    """

    def __init__(self, camera_id: str, source: str, rotate: Optional[int] = None):
        super().__init__(camera_id=camera_id, source=source, rotate=rotate)
        self._is_file = False
        self.nama = camera_id
        self.nomor_frame = 0
        self._jumlah = 0
        self._mulai_hitung = time.monotonic()
        self._berhenti = False

    @property
    def perangkat_id(self) -> str:
        return id_dari_sumber(self.source)

    def start(self) -> bool:
        self.is_active = True
        self._stop_event.clear()
        # Gambar terakhir yang masih segar langsung dipakai, supaya kamera yang baru
        # dipakai tidak sempat terbaca Terputus sebelum gambar berikutnya datang.
        p = _perangkat.get(self.perangkat_id)
        if p is not None and p.jpeg is not None and tersambung(p):
            gambar = baca_jpeg(p.jpeg)
            if gambar is not None:
                self.terima(gambar)
        log.info(f"📷 Camera {self.camera_id} started (perangkat {self.perangkat_id})")
        return True

    def stop(self) -> None:
        self._stop_event.set()
        self.is_active = False
        log.info(f"📷 Camera {self.camera_id} stopped")

    def terima(self, frame: np.ndarray) -> None:
        if self._rotate_code is not None:
            frame = cv2.rotate(frame, self._rotate_code)
        sekarang = time.monotonic()
        with self._lock:
            self._latest_frame = frame
            self._last_frame_at = sekarang
            self._berhenti = False
            self.nomor_frame += 1
        self._jumlah += 1
        if sekarang - self._mulai_hitung >= 1.0:
            self._actual_fps = self._jumlah / (sekarang - self._mulai_hitung)
            self._jumlah = 0
            self._mulai_hitung = sekarang

    def get_latest_frame(self) -> Optional[np.ndarray]:
        if self._berhenti:
            return None
        return super().get_latest_frame()

    @property
    def sedang_mengalir(self) -> bool:
        return not self._berhenti and super().sedang_mengalir

    def putus(self) -> None:
        """HP menekan Berhenti: terbaca Terputus sekarang. Jam gambar terakhir dibiarkan,
        karena "Terputus sejak" dihitung dari situ (mengosongkannya membuat jam itu
        menunjuk saat komputer dinyalakan)."""
        with self._lock:
            self._berhenti = True
        self._actual_fps = 0.0


# ---- Alamat untuk QR ------------------------------------------------------------

def ip_lan() -> list[str]:
    """Alamat IPv4 privat laptop ini yang bisa dicapai HP. Antarmuka ke luar didahulukan."""
    utama = None
    try:
        # connect() pada UDP tidak mengirim paket; ia hanya memilih antarmuka untuk rute itu.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            utama = s.getsockname()[0]
    except OSError:
        pass

    calon: list[str] = []
    try:
        import psutil

        status = psutil.net_if_stats()
        for nama, alamat in psutil.net_if_addrs().items():
            if any(k in nama.lower() for k in _ADAPTOR_VIRTUAL):
                continue
            if nama in status and not status[nama].isup:
                continue
            calon += [a.address for a in alamat if a.family == socket.AF_INET]
    except Exception:
        from app.services.network_scan import alamat_lokal
        calon = alamat_lokal()

    hasil: list[str] = []
    for a in ([utama] if utama else []) + calon:
        try:
            ip = ipaddress.IPv4Address(a)
        except ipaddress.AddressValueError:
            continue
        if ip.is_private and not ip.is_loopback and not ip.is_link_local and a not in hasil:
            hasil.append(a)
    return hasil


def dalam_docker() -> bool:
    return Path("/.dockerenv").exists()


def normalkan_alamat(alamat: str) -> Optional[str]:
    """https://host[:port] dari isian bebas seperti "192.168.1.5:8443". None bila tidak sah."""
    alamat = (alamat or "").strip()
    if not alamat or len(alamat) > 200:
        return None
    if "://" not in alamat:
        alamat = f"https://{alamat}"
    try:
        u = urlparse(alamat)
        port = u.port
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or not u.hostname:
        return None
    host = f"[{u.hostname}]" if ":" in u.hostname else u.hostname
    return f"{u.scheme}://{host}" + (f":{port}" if port else "")


def alamat_qr(tambahan: Optional[str] = None) -> list[dict]:
    """Alamat dasar yang bisa dibuka HP, yang paling disarankan lebih dulu.

    Urutannya: isian tim di dialog, ALAMAT_HP, alamat https DASHBOARD_URL (tunnel pameran,
    tanpa peringatan sertifikat), lalu IP laptop di port HTTPS buatan sendiri.
    """
    from app.runtime import server_hp

    s = get_settings()
    hasil: list[dict] = []

    def tambah(url: Optional[str], jenis: str, keterangan: str) -> None:
        if url and all(a["url"] != url for a in hasil):
            hasil.append({"url": url, "jenis": jenis, "keterangan": keterangan})

    tambah(normalkan_alamat(tambahan or ""), "isian", "Alamat yang Anda tulis.")
    tambah(normalkan_alamat(s.ALAMAT_HP), "atur", "Diatur di ALAMAT_HP.")
    dasbor = urlparse(s.DASHBOARD_URL.strip())
    if dasbor.scheme == "https" and dasbor.netloc:
        tambah(f"https://{dasbor.netloc}", "internet", "Lewat internet. Tanpa peringatan sertifikat, HP boleh di jaringan lain.")
    if server_hp.berjalan() and not dalam_docker():
        for ip in ip_lan():
            tambah(f"https://{ip}:{s.HP_HTTPS_PORT}", "lan",
                   "Jaringan Wi-Fi yang sama. HP menampilkan peringatan sertifikat sekali.")
    return hasil
