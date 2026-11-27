"""
sambung.py
==========
HP (atau browser laptop) sebagai kamera, disambungkan lewat QR. Alurnya di services/kamera_hp.py.

Endpoints tim (login, bukan pengunjung):
    POST   /api/sambung/kode                   — Kode sambung baru beserta QR tiap alamat
    GET    /api/sambung/perangkat              — Perangkat terdaftar, tersambung atau tidak, dan kameranya
    GET    /api/sambung/perangkat/{id}/gambar  — Gambar terakhir perangkat (JPEG) untuk pratinjau
    DELETE /api/sambung/perangkat/{id}         — Lupakan perangkat yang tidak dipakai kamera
    GET    /api/sambung/telegram               — QR undangan grup Telegram dari TELEGRAM_LINK_GRUP

Endpoints HP (tanpa login: kode dari QR, lalu id dan rahasia perangkat di header
X-Perangkat dan X-Rahasia):
    POST /api/hp/daftar   — Daftar dengan kode sambung
    POST /api/hp/bingkai  — Satu gambar JPEG (badan permintaan apa adanya)
    POST /api/hp/nama     — Ganti nama dari HP
    POST /api/hp/putus    — Berhenti mengirim

Gambar dikirim lewat POST biasa, bukan WebSocket: Safari di iPhone sering menolak
WebSocket ke alamat bersertifikat buatan sendiri walau halamannya sudah diizinkan.
"""

import re
import time

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.database import get_db
from app.db.repository import CameraRepository
from app.models.schemas import (
    AlamatSambung,
    DaftarHPRequest,
    DaftarHPResponse,
    GrupTelegramResponse,
    KeadaanHP,
    KodeSambungRequest,
    KodeSambungResponse,
    NamaHPRequest,
    PerangkatInfo,
)
from app.runtime import server_hp
from app.runtime.registry import registry
from app.services import kamera_hp, notification_service

router_tim = APIRouter()
router_hp = APIRouter()


def _qr(tautan: str) -> str:
    import segno

    return segno.make(tautan, error="m").svg_data_uri(scale=6, border=2, dark="#0f172a", light="#ffffff")


def _catatan(ada_lan: bool) -> str:
    """Kenapa QR jaringan lokal belum ada, dengan langkah perbaikannya."""
    if ada_lan:
        return ""
    if kamera_hp.dalam_docker():
        return ("Backend berjalan di Docker, jadi alamat laptop tidak terbaca dari dalam. Tulis alamat laptop "
                f"beserta port {get_settings().HP_HTTPS_PORT} di kolom alamat, misalnya 192.168.1.5:"
                f"{get_settings().HP_HTTPS_PORT}.")
    if not server_hp.berjalan():
        return server_hp.alasan_mati()
    return ("Laptop ini belum tersambung ke Wi-Fi atau hotspot. Sambungkan laptop dan HP ke jaringan "
            "yang sama, lalu buat QR baru.")


async def _kamera_per_sumber(db: AsyncSession) -> dict:
    return {r.source.strip(): r for r in await CameraRepository(db).list_cameras()
            if r.source.strip().startswith(kamera_hp.PREFIKS)}


@router_tim.post("/kode", response_model=KodeSambungResponse)
async def kode_sambung(payload: KodeSambungRequest):
    """Kode sambung baru. Setiap alamat yang mungkin dibuka HP mendapat QR sendiri."""
    if payload.dasar and kamera_hp.normalkan_alamat(payload.dasar) is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Alamat itu tidak bisa dipakai. Contoh yang benar: 192.168.1.5:8443")
    kode, detik = kamera_hp.buat_kode()
    alamat = []
    for a in kamera_hp.alamat_qr(payload.dasar):
        tautan = f"{a['url']}/sambung#k={kode}"
        alamat.append(AlamatSambung(**a, tautan=tautan, qr=_qr(tautan)))
    return KodeSambungResponse(kode=kode, berlaku_detik=detik, alamat=alamat, https_lan=server_hp.berjalan(),
                               catatan=_catatan(any(a.jenis == "lan" for a in alamat)))


@router_tim.get("/perangkat", response_model=list[PerangkatInfo])
async def daftar_perangkat(db: AsyncSession = Depends(get_db)):
    kamera = await _kamera_per_sumber(db)
    sekarang = time.monotonic()
    hasil = []
    for p in kamera_hp.daftar_perangkat():
        sumber = kamera_hp.PREFIKS + p.id
        r = kamera.get(sumber)
        hasil.append(PerangkatInfo(
            id=p.id, nama=p.nama, model=p.model, source=sumber, tersambung=kamera_hp.tersambung(p),
            detik_terakhir=round(sekarang - p.terakhir, 1) if p.terakhir else None,
            kamera_id=r.id if r else None, kamera_nama=r.name if r else None,
        ))
    return hasil


@router_tim.get("/perangkat/{perangkat_id}/gambar")
async def gambar_perangkat(perangkat_id: str):
    """Gambar terakhir perangkat. Perangkat yang sudah menjadi kamera memakai gambar olahan
    kamera itu, jadi tampilan privasinya (buram, kerangka) dan Mode perawatan tetap berlaku."""
    p = kamera_hp.cari(perangkat_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Perangkat tidak ditemukan.")
    kamera = kamera_hp.kamera_untuk(p.id)
    if kamera is not None:
        jpeg = registry.latest_jpeg.get(kamera.camera_id)
    else:
        jpeg = p.jpeg if kamera_hp.tersambung(p) else None
    if jpeg is None:
        raise HTTPException(status_code=404, detail="Perangkat ini belum mengirim gambar.")
    return Response(content=jpeg, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router_tim.delete("/perangkat/{perangkat_id}", status_code=status.HTTP_204_NO_CONTENT)
async def lupakan_perangkat(perangkat_id: str, db: AsyncSession = Depends(get_db)):
    """Lupakan perangkat. Halaman di HP itu harus memindai QR baru untuk menyambung lagi."""
    if kamera_hp.cari(perangkat_id) is None:
        raise HTTPException(status_code=404, detail="Perangkat tidak ditemukan.")
    r = (await _kamera_per_sumber(db)).get(kamera_hp.PREFIKS + perangkat_id)
    if r is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                            detail=f'Perangkat ini masih dipakai kamera "{r.name}". Hapus kamera itu dulu di Daftar Kamera.')
    await kamera_hp.lupakan(db, perangkat_id)
    return None


# Tautan undangan grup: https://t.me/+<kode>, atau bentuk lama https://t.me/joinchat/<kode>.
_POLA_UNDANGAN = re.compile(r"https://t\.me/(\+|joinchat/)[A-Za-z0-9_-]+")


@router_tim.get("/telegram", response_model=GrupTelegramResponse)
async def grup_telegram(response: Response):
    """QR undangan grup Telegram dari TELEGRAM_LINK_GRUP, untuk HP yang ingin menerima alarm.
    Hanya untuk tim, dan tidak disimpan browser: siapa pun yang memegang tautannya bisa masuk grup."""
    response.headers["Cache-Control"] = "no-store"
    tautan = get_settings().TELEGRAM_LINK_GRUP.strip()
    bot_siap = notification_service.dikonfigurasi()
    if not tautan:
        return GrupTelegramResponse(tersedia=False, bot_siap=bot_siap)
    if not _POLA_UNDANGAN.fullmatch(tautan):
        # Isinya tidak diulang di jawaban: bisa saja tautan asli yang salah salin.
        return GrupTelegramResponse(tersedia=False, bot_siap=bot_siap, catatan=(
            "TELEGRAM_LINK_GRUP di backend/.env bukan tautan undangan grup. Salin tautan undangan "
            "dari grup itu di Telegram (bentuknya https://t.me/+…), lalu jalankan ulang backend."))
    return GrupTelegramResponse(tersedia=True, tautan=tautan, qr=_qr(tautan), bot_siap=bot_siap)


# ---- Untuk halaman di HP ----------------------------------------------------------

def _perangkat_dari_header(x_perangkat: str = Header(""), x_rahasia: str = Header("")) -> kamera_hp.Perangkat:
    p = kamera_hp.periksa(x_perangkat, x_rahasia)
    if p is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED,
                            detail="HP ini belum terdaftar, atau sudah dilupakan di laptop. Pindai QR baru dari laptop.")
    return p


def _keadaan(p: kamera_hp.Perangkat, kamera=None) -> KeadaanHP:
    return KeadaanHP(status="dipakai" if kamera is not None else "menunggu",
                     kamera=getattr(kamera, "nama", None) if kamera is not None else None,
                     nama=p.nama, fps=get_settings().HP_FPS)


@router_hp.post("/daftar", response_model=DaftarHPResponse)
async def daftar_hp(payload: DaftarHPRequest, db: AsyncSession = Depends(get_db)):
    try:
        p, rahasia = await kamera_hp.daftar(db, payload.kode, payload.nama, payload.model)
    except PermissionError as e:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(e))
    except OverflowError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    return DaftarHPResponse(id=p.id, rahasia=rahasia, nama=p.nama, fps=get_settings().HP_FPS)


@router_hp.post("/bingkai", response_model=KeadaanHP)
async def bingkai_hp(request: Request, p: kamera_hp.Perangkat = Depends(_perangkat_dari_header)):
    batas = get_settings().HP_BYTE_MAKS

    def terlalu_besar() -> HTTPException:
        # 413 ditulis sebagai angka: nama konstantanya berbeda di versi Starlette lama dan baru.
        return HTTPException(status_code=413, detail=f"Gambar lebih besar dari {batas // 1000} KB.")

    panjang = request.headers.get("content-length", "")
    if panjang.isdigit() and int(panjang) > batas:
        raise terlalu_besar()
    data = bytearray()
    async for potong in request.stream():
        data += potong
        if len(data) > batas:
            raise terlalu_besar()
    if not kamera_hp.adalah_jpeg(bytes(data[:4])):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Yang dikirim bukan gambar JPEG.")
    try:
        kamera = await kamera_hp.terima(p, bytes(data))
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    return _keadaan(p, kamera)


@router_hp.post("/nama", response_model=KeadaanHP)
async def nama_hp(payload: NamaHPRequest, p: kamera_hp.Perangkat = Depends(_perangkat_dari_header),
                  db: AsyncSession = Depends(get_db)):
    await kamera_hp.ganti_nama(db, p, payload.nama)
    return _keadaan(p, kamera_hp.kamera_untuk(p.id))


@router_hp.post("/putus", status_code=status.HTTP_204_NO_CONTENT)
async def putus_hp(p: kamera_hp.Perangkat = Depends(_perangkat_dari_header)):
    kamera_hp.putus(p)
    return None
