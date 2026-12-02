"""
test_detection_mode.py
======================
Uji untuk pemilihan model deteksi dari halaman Pengaturan: model dari folder bobot,
jenisnya yang dikenali dari isi berkas, tanpa model pengganti, kinematika pose, arti
confidence di Kerangka tubuh, penyimpanan pilihan ke database, dan efek pergantian
model terhadap state machine yang sedang berjalan.

Tidak memuat model YOLO sungguhan dan tidak membuka kamera, jadi bisa dijalankan
di mana saja.
"""

import sys
import types
from pathlib import Path

import numpy as np
import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker

from app.api import settings as api_settings
from app.db.models import Base
from app.db.repository import SettingRepository
from app.models.schemas import ModeUpdate, PostureClass, ThresholdUpdate
from app.services import inference_service
from app.services.inference_service import (
    JENIS_BBOX,
    JENIS_POSE,
    ModelTidakSiap,
    _postur_dari_pose,
    calculate_spine_angle,
)
from app.services.state_machine import FallState, FallStateMachine, Observation


class Tiruan:
    """Tiruan objek YOLO. Jenisnya dibaca dari task, names, dan kpt_shape, seperti aslinya."""

    def __init__(self, task="detect", names=None, kpt=None, hasil=None):
        self.task = task
        self.names = names if names is not None else {0: "normal", 1: "transitional", 2: "lying_on_ground"}
        self.model = types.SimpleNamespace(kpt_shape=kpt)
        self.hasil = hasil or []

    def __call__(self, *a, **k):
        return self.hasil


POSE = {"task": "pose", "names": {0: "person"}, "kpt": [17, 3]}
COCO = {"names": {i: f"kelas{i}" for i in range(80)}}


def kpts(bahu_xy, pinggul_xy, conf=0.9) -> np.ndarray:
    """Rangka 17 keypoint COCO, hanya bahu (5,6) dan pinggul (11,12) yang diisi."""
    a = np.zeros((17, 3), dtype=float)
    for i in (5, 6):
        a[i] = [bahu_xy[0], bahu_xy[1], conf]
    for i in (11, 12):
        a[i] = [pinggul_xy[0], pinggul_xy[1], conf]
    return a


# ---- Kinematika --------------------------------------------

def test_sudut_tulang_belakang_tegak_dan_rebah():
    # Bahu tepat di atas pinggul -> 90 derajat (tegak).
    tegak = calculate_spine_angle(kpts((100, 100), (100, 200)))
    assert tegak == pytest.approx(90.0)

    # Bahu dan pinggul sejajar mendatar -> 0 derajat (rebah).
    rebah = calculate_spine_angle(kpts((100, 150), (200, 150)))
    assert rebah == pytest.approx(0.0)


def test_orang_berdiri_terbaca_normal():
    # Kotak lebih tinggi daripada lebar, skeleton tegak.
    postur, mutu = _postur_dari_pose(kpts((100, 100), (100, 200)), aspect_ratio=0.5)
    assert postur == PostureClass.NORMAL
    assert mutu == pytest.approx(0.9)


def test_orang_tergeletak_terbaca_lying():
    postur, mutu = _postur_dari_pose(kpts((100, 150), (200, 150)), aspect_ratio=1.8)
    assert postur == PostureClass.LYING_ON_GROUND
    assert mutu == pytest.approx(0.9)


def test_pose_setengah_bangkit_terbaca_transitional():
    # Kemiringan 45 derajat: di bawah ambang transisi (60), di atas ambang rebah.
    postur, _ = _postur_dari_pose(kpts((100, 100), (200, 200)), aspect_ratio=0.9)
    assert postur == PostureClass.TRANSITIONAL


# ---- Arti confidence di mode pose --------------------------

def test_sendi_tak_terbaca_dilaporkan_tidak_yakin():
    """Tebakan dari bentuk kotak tidak boleh menyamar sebagai pembacaan pasti.

    Di mode pose, confidence kotak berarti "ini memang orang" dan hampir selalu
    tinggi -- termasuk untuk orang yang berdiri jelas. Kalau angka itu yang
    dilaporkan, cabang UNCERTAIN di pipeline tidak akan pernah menyala, dan
    sistem memperlakukan tebakan kasar seolah-olah pembacaan yang meyakinkan.
    """
    from app.core.config import get_settings

    _, mutu = _postur_dari_pose(
        kpts((100, 150), (200, 150), conf=0.05), aspect_ratio=1.8
    )
    assert mutu < get_settings().CONFIDENCE_THRESHOLD, (
        "sendi yang tidak terbaca harus jatuh ke UNCERTAIN, bukan dianggap pasti"
    )


def test_mutu_diambil_dari_sendi_terlemah():
    """Pinggul yang kabur membuat sudut tulang belakang tidak bisa dipercaya,
    sekalipun bahunya terbaca jelas."""
    a = kpts((100, 150), (200, 150), conf=0.95)
    a[11][2] = a[12][2] = 0.30          # pinggul remang-remang
    _, mutu = _postur_dari_pose(a, aspect_ratio=1.8)
    assert mutu == pytest.approx(0.30)


# ---- Pemilihan model ---------------------------------------

def test_memilih_model_tidak_memuat_apa_pun():
    """set_model hanya menandai pilihan, supaya permintaan dari dashboard tidak menggantung
    menunggu berkas .pt. Semua model sudah dimuat di latar saat backend menyala."""
    inference_service.unload_model()
    try:
        inference_service.set_model("best.pt")
        assert inference_service.model_aktif() == "best.pt"
        inference_service.set_model("yolo11m-pose.pt")
        assert inference_service.model_aktif() == "yolo11m-pose.pt"
        assert inference_service._models == {}, "tidak ada model yang boleh dimuat"
    finally:
        inference_service.unload_model()


def test_jenis_model_dikenali_dari_isinya():
    kenali = inference_service._kenali
    assert kenali(Tiruan(**POSE))[0] == JENIS_POSE
    # Kelas Kotak tubuh dipetakan lewat namanya, bukan urutannya.
    jenis, peta, _ = kenali(Tiruan(names={0: "lying_on_ground", 1: "normal", 2: "transitional"}))
    assert jenis == JENIS_BBOX and peta[0] == PostureClass.LYING_ON_GROUND
    for lain in (Tiruan(**COCO), Tiruan(task="pose", names={0: "person"}, kpt=[21, 3]), Tiruan(task="segment")):
        jenis, _, alasan = kenali(lain)
        assert jenis is None and alasan, "jenis lain tampil tetapi tidak bisa dipilih, dengan alasan"


@pytest.fixture
def folder_bobot(monkeypatch, tmp_path):
    """Folder bobot sementara. ultralytics diganti tiruan yang mencatat berkas yang dimuat,
    jadi tidak ada unduhan sungguhan."""
    from app.core.config import get_settings

    s = get_settings()
    monkeypatch.setattr(s, "MODEL_DIR", str(tmp_path))
    monkeypatch.setattr(s, "POSE_MODEL_PATH", str(tmp_path / "yolo11m-pose.pt"))
    monkeypatch.setattr(s, "MODEL_PATH", str(tmp_path / "best.pt"))
    monkeypatch.setattr(s, "DETECTION_MODE", "pose")
    dimuat: list[Path] = []

    def yolo(path):
        dimuat.append(Path(path))
        nama = Path(path).name
        return Tiruan(**POSE) if "pose" in nama else Tiruan(**COCO) if nama == "coco.pt" else Tiruan()

    modul = types.ModuleType("ultralytics")
    modul.YOLO = yolo
    monkeypatch.setitem(sys.modules, "ultralytics", modul)
    inference_service.unload_model()
    yield tmp_path, dimuat
    inference_service.unload_model()


def test_semua_berkas_di_folder_tampil_dan_jenis_lain_tidak_bisa_dipilih(folder_bobot):
    folder, dimuat = folder_bobot
    for nama in ("best.pt", "yolo11n-pose-raja-exp0017.pt", "coco.pt"):
        (folder / nama).write_bytes(b"bobot tiruan")

    inference_service.muat_semua()
    pilihan = {m["id"]: m for m in inference_service.daftar_model()}

    assert list(pilihan) == ["yolo11m-pose.pt", "yolo11n-pose-raja-exp0017.pt", "best.pt", "coco.pt"]
    assert [pilihan[i]["label"] for i in list(pilihan)[:3]] == [
        "Kerangka tubuh · YOLO11m-pose", "Kerangka tubuh · EXP-0017", "Kotak tubuh · EXP-006"]
    assert pilihan["yolo11m-pose.pt"]["recommended"] and not pilihan["best.pt"]["recommended"]
    assert all(pilihan[i]["status"] == "siap" for i in list(pilihan)[:3])
    assert pilihan["coco.pt"]["status"] == "galat" and "80 kelas" in pilihan["coco.pt"]["reason"]
    # Model terpilih dimuat lebih dulu. Yang belum ada diunduh ke folder bobot, bukan ke
    # working directory.
    assert dimuat[0] == folder / "yolo11m-pose.pt"


def test_model_terpilih_yang_hilang_menghentikan_deteksi_tanpa_pengganti(folder_bobot, monkeypatch):
    """Dulu Kotak tubuh tanpa best.pt diam-diam memakai yolo11n.pt COCO (ponsel = jatuh)."""
    import asyncio

    from app.api.cameras import simulasi_jatuh
    from app.runtime.registry import registry

    _, dimuat = folder_bobot
    inference_service.set_model("bbox")             # nilai tersimpan lama
    assert inference_service.model_aktif() == "best.pt"

    with pytest.raises(ModelTidakSiap) as e:
        inference_service.run_inference(np.zeros((48, 64, 3), np.uint8))
    assert str(e.value) == "Model tidak ditemukan" and "best.pt" in e.value.rinci
    assert dimuat == [], "berkas yang hilang tidak boleh diunduh atau diganti model lain"
    assert inference_service.model_aktif() == "best.pt", "tidak boleh pindah model diam-diam"
    assert inference_service.masalah_aktif() == e.value.rinci

    # Mode latihan ditolak dengan alasan yang sama, bukan berjalan tanpa deteksi.
    monkeypatch.setitem(registry.cameras, "cam-uji", object())
    with pytest.raises(HTTPException) as tolak:
        asyncio.run(simulasi_jatuh("cam-uji"))
    assert tolak.value.status_code == 409 and e.value.rinci in tolak.value.detail
    assert "cam-uji" not in registry.simulasi_sampai


def test_unduhan_yolo11m_pose_yang_gagal_tetap_gagal(folder_bobot, monkeypatch):
    def tanpa_internet(path):
        raise ConnectionError("tanpa internet")

    monkeypatch.setattr(sys.modules["ultralytics"], "YOLO", tanpa_internet)
    with pytest.raises(ModelTidakSiap) as e:
        inference_service.run_inference(np.zeros((48, 64, 3), np.uint8))
    assert "gagal diunduh" in e.value.rinci


# ---- Penyimpanan ke database -------------------------------

PENGELOLA = types.SimpleNamespace(display_name="Pengelola Uji", role="pengelola")

@pytest_asyncio.fixture
async def sesi() -> AsyncSession:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as s:
        yield s
    await engine.dispose()


@pytest.mark.asyncio
async def test_pengaturan_tersimpan_dan_terbaca_ulang(sesi: AsyncSession):
    repo = SettingRepository(sesi)
    assert await repo.ambil("detection_mode") is None

    await repo.simpan("detection_mode", "best.pt")
    assert await repo.ambil("detection_mode") == "best.pt"

    # Menyimpan ulang kunci yang sama menimpa, bukan menambah baris.
    await repo.simpan("detection_mode", "yolo11m-pose.pt")
    assert await repo.ambil("detection_mode") == "yolo11m-pose.pt"
    assert await repo.semua() == {"detection_mode": "yolo11m-pose.pt"}


@pytest.mark.asyncio
async def test_model_bertahan_setelah_restart(sesi: AsyncSession):
    """Inilah alasan pilihannya disimpan di database, bukan hanya di memori:
    tanpa ini, satu kali restart mengembalikannya ke bawaan tanpa pemberitahuan."""
    await SettingRepository(sesi).simpan("detection_mode", "yolo11n-pose-raja-exp0017.pt")

    inference_service.unload_model()        # tiru proses yang baru mulai
    try:
        await api_settings.muat_dari_db(sesi)
        assert inference_service.model_aktif() == "yolo11n-pose-raja-exp0017.pt"
    finally:
        inference_service.unload_model()


@pytest.mark.asyncio
async def test_pilihan_lama_pose_dan_bbox_menunjuk_berkasnya(sesi: AsyncSession):
    """Database dari sebelum ada pemilih model menyimpan "pose" atau "bbox"."""
    try:
        for lama, berkas in (("bbox", "best.pt"), ("pose", "yolo11m-pose.pt")):
            await SettingRepository(sesi).simpan("detection_mode", lama)
            inference_service.unload_model()
            await api_settings.muat_dari_db(sesi)
            assert inference_service.model_aktif() == berkas
            assert inference_service.label_model(lama) in ("Kotak tubuh (model custom)", "Kerangka tubuh (YOLO11-Pose)")
    finally:
        inference_service.unload_model()


@pytest.mark.asyncio
async def test_model_yang_tidak_siap_tidak_bisa_dipilih(folder_bobot, sesi: AsyncSession):
    folder, _ = folder_bobot
    (folder / "coco.pt").write_bytes(b"bobot tiruan")
    inference_service.muat_semua()

    for nilai in ("coco.pt", "tidak-ada.pt", "../luar.pt"):
        with pytest.raises(HTTPException) as e:
            await api_settings.update_mode(ModeUpdate(detection_mode=nilai), user=PENGELOLA, db=sesi)
        assert e.value.status_code == 400
    assert inference_service.model_aktif() == "yolo11m-pose.pt"
    assert await SettingRepository(sesi).ambil("detection_mode") is None


@pytest.mark.asyncio
async def test_threshold_bertahan_setelah_restart(sesi: AsyncSession):
    from app.core.config import get_settings

    semula = get_settings().FALL_DURATION_THRESHOLD
    try:
        await SettingRepository(sesi).simpan("fall_duration_threshold", "7.5")
        await api_settings.muat_dari_db(sesi)
        assert get_settings().FALL_DURATION_THRESHOLD == pytest.approx(7.5)
    finally:
        get_settings().FALL_DURATION_THRESHOLD = semula


# ---- Efek ke state machine yang sedang berjalan ------------

@pytest.mark.asyncio
async def test_ganti_model_mereset_timer_yang_sedang_berjalan(sesi: AsyncSession):
    """Timer yang separuh terkumpul di bawah satu model lalu dinilai model lain
    tidak bermakna -- dan alarm yang lahir darinya tidak bisa dipertanggung-
    jawabkan ke model mana pun."""
    from app.runtime.registry import registry

    fsm = FallStateMachine(camera_id="cam-uji", fall_duration_threshold=10.0,
                           possible_fall_threshold=0.0)
    fsm.update(Observation.TRIGGER_POSTURE)
    fsm.update(Observation.TRIGGER_POSTURE)
    assert fsm.state == FallState.POSSIBLE_FALL

    registry.state_machines["cam-uji"] = fsm
    inference_service.unload_model()
    inference_service.pasang_model("best.pt", Tiruan())
    try:
        await api_settings.update_mode(ModeUpdate(detection_mode="best.pt"), user=PENGELOLA, db=sesi)
        assert fsm.state == FallState.MONITORING
        assert fsm.fall_duration == 0.0
    finally:
        registry.state_machines.pop("cam-uji", None)
        inference_service.unload_model()


@pytest.mark.asyncio
async def test_threshold_baru_diteruskan_ke_kamera_yang_menyala(sesi: AsyncSession):
    """Tanpa penerusan ini, kamera yang sudah berjalan tetap memakai angka lama
    sampai di-restart: pengaturannya terlihat tersimpan padahal tidak berefek."""
    from app.core.config import get_settings
    from app.runtime.registry import registry

    semula = get_settings().FALL_DURATION_THRESHOLD
    fsm = FallStateMachine(camera_id="cam-uji", fall_duration_threshold=10.0)
    registry.state_machines["cam-uji"] = fsm
    try:
        await api_settings.update_threshold(
            ThresholdUpdate(fall_duration_threshold=4.0), user=PENGELOLA, db=sesi
        )
        assert fsm.fall_duration_threshold == pytest.approx(4.0)
        assert await SettingRepository(sesi).ambil("fall_duration_threshold") == "4.0"
    finally:
        registry.state_machines.pop("cam-uji", None)
        get_settings().FALL_DURATION_THRESHOLD = semula


# ---- Skeleton di stream ------------------------------------

def test_skeleton_tergambar_di_mode_pose_dan_sendi_samar_dilewati():
    """Mode pose harus menampilkan skeleton, bukan hanya kotak -- tapi sendi
    yang tidak terbaca tidak boleh digambar, karena koordinatnya tebakan dan
    membuat skeleton mencuat ke tempat yang tidak masuk akal."""
    from app.models.schemas import DetectionResult
    from app.services.overlay import gambar_deteksi

    k = kpts((100, 100), (100, 200), conf=0.9).tolist()
    k[15] = [40.0, 280.0, 0.05]      # pergelangan kaki kiri: tidak terbaca

    hasil = DetectionResult(posture=PostureClass.NORMAL, confidence=0.9,
                            bbox=[60, 60, 160, 300], keypoints=k)
    frame = gambar_deteksi(np.zeros((320, 320, 3), np.uint8), hasil, ambang=0.5)

    assert frame[150, 100].any(), "garis bahu-pinggul harus tergambar"
    assert not frame[280, 40].any(), "sendi berkeyakinan rendah tidak boleh digambar"


def test_mode_bbox_tetap_hanya_kotak():
    from app.models.schemas import DetectionResult
    from app.services.overlay import gambar_deteksi

    hasil = DetectionResult(posture=PostureClass.NORMAL, confidence=0.9,
                            bbox=[60, 60, 160, 300])
    frame = gambar_deteksi(np.zeros((320, 320, 3), np.uint8), hasil, ambang=0.5)
    assert not frame[150, 110].any(), "tanpa keypoint, bagian dalam kotak harus kosong"


# ---- Saringan benda yang bukan orang -----------------------

def test_kotak_sampah_dibuang_sebelum_menentukan_keputusan(monkeypatch):
    """Colokan (kecil) dan kursi (yakinnya rendah) tidak boleh lolos sebagai orang.

    Kalau lolos, mereka dibaca UNCERTAIN dan menahan timer terus-menerus.
    """
    import types

    class Tensor:
        def __init__(self, v): self.v = v
        def item(self): return self.v
        def tolist(self): return self.v

    # (conf, kelas, kotak): orang jelas, kursi yakin rendah, colokan kecil
    data = [
        (0.90, 0, [100, 50, 300, 450]),
        (0.12, 0, [350, 200, 500, 450]),
        (0.80, 0, [10, 10, 30, 30]),
    ]

    class Boxes:
        conf = [Tensor(c) for c, _, _ in data]
        cls = [Tensor(k) for _, k, _ in data]
        xyxy = [Tensor(b) for _, _, b in data]
        def __len__(self): return len(data)

    inference_service.unload_model()
    inference_service.pasang_model("best.pt", Tiruan(hasil=[types.SimpleNamespace(boxes=Boxes())]))
    inference_service.set_model("best.pt")
    try:
        hasil = inference_service.run_inference(np.zeros((480, 640, 3), np.uint8))
        assert len(hasil) == 1
        assert hasil[0].confidence == pytest.approx(0.90)
    finally:
        inference_service.unload_model()


def test_mode_pose_membuang_kotak_tanpa_sendi_terbaca():
    """Kursi bisa lolos sebagai kotak 'orang', tapi sendinya tidak terbaca."""
    import types
    import torch

    class Tensor:
        def __init__(self, v): self.v = v
        def item(self): return self.v
        def tolist(self): return self.v

    orang = np.zeros((17, 3)); orang[:, 2] = 0.9           # 17 sendi jelas
    kursi = np.zeros((17, 3)); kursi[:, 2] = 0.05          # tak satu pun terbaca
    kursi[0, 2] = 0.9                                      # satu saja kebetulan yakin

    class Kp:
        data = [torch.tensor(orang), torch.tensor(kursi)]

    class Boxes:
        conf = [Tensor(0.9), Tensor(0.8)]
        cls = [Tensor(0), Tensor(0)]
        xyxy = [Tensor([100, 50, 300, 450]), Tensor([350, 200, 550, 450])]
        def __len__(self): return 2

    inference_service.unload_model()
    inference_service.pasang_model("yolo11m-pose.pt", Tiruan(**POSE, hasil=[types.SimpleNamespace(boxes=Boxes(), keypoints=Kp())]))
    inference_service.set_model("yolo11m-pose.pt")
    try:
        hasil = inference_service.run_inference(np.zeros((480, 640, 3), np.uint8))
        assert len(hasil) == 1
        assert hasil[0].bbox[0] == 100
    finally:
        inference_service.unload_model()


def test_label_video_berupa_kata_tanpa_angka(monkeypatch):
    """Nama kelas model dan angka keyakinan hanya untuk diagnostik, bukan di video perawat."""
    from app.models.schemas import DetectionResult
    from app.services import overlay

    teks = []
    monkeypatch.setattr(overlay.cv2, "putText", lambda gambar, t, *a, **k: teks.append(t))
    for postur, conf in ((PostureClass.LYING_ON_GROUND, 0.9), (PostureClass.NORMAL, 0.2)):
        overlay.gambar_deteksi(np.zeros((320, 320, 3), np.uint8),
                               DetectionResult(posture=postur, confidence=conf, bbox=[60, 60, 160, 300]), 0.5)
    assert teks == ["berbaring", "tegak (ragu)"]


def test_kotak_dan_kerangka_bertepi_gelap_di_latar_terang():
    """Garis berwarna diberi tepi gelap supaya tetap terlihat di dinding atau lantai terang."""
    from app.models.schemas import DetectionResult
    from app.services.overlay import gambar_deteksi

    k = kpts((100, 100), (100, 200), conf=0.9).tolist()
    hasil = DetectionResult(posture=PostureClass.LYING_ON_GROUND, confidence=0.9,
                            bbox=[60, 60, 160, 300], keypoints=k)
    frame = gambar_deteksi(np.full((320, 320, 3), 255, np.uint8), hasil, ambang=0.5)

    assert tuple(frame[200, 160]) == (60, 60, 230), "garis kotak tetap merah"
    assert frame[200, 157].max() < 60 and frame[200, 163].max() < 60, "tepi gelap di kedua sisi garis kotak"
    assert tuple(frame[150, 100]) == (60, 60, 230), "garis bahu-pinggul tetap berwarna"
    assert frame[150, 97].max() < 60 and frame[150, 103].max() < 60, "tepi gelap di kedua sisi garis kerangka"


def test_kotak_ragu_bisa_disembunyikan_dari_stream():
    from app.models.schemas import DetectionResult
    from app.services.overlay import gambar_deteksi

    ragu = DetectionResult(posture=PostureClass.NORMAL, confidence=0.2, bbox=[60, 60, 160, 300])
    kosong = gambar_deteksi(np.zeros((320, 320, 3), np.uint8), ragu, 0.5, tampilkan_ragu=False)
    assert not kosong.any(), "kotak ragu tidak boleh tergambar"

    ada = gambar_deteksi(np.zeros((320, 320, 3), np.uint8), ragu, 0.5, tampilkan_ragu=True)
    assert ada.any()


def test_berbaring_dengan_sendi_kabur_tetap_dilaporkan_yakin():
    """Bahu dan pinggul orang tergeletak sulit terbaca, tapi kotaknya jelas.

    Kalau yang dilaporkan keyakinan sendi (~0), postur pemicu selalu UNCERTAIN
    dan alarm tidak pernah bisa berbunyi.
    """
    import types
    import torch

    class Tensor:
        def __init__(self, v): self.v = v
        def item(self): return self.v
        def tolist(self): return self.v

    k = np.zeros((17, 3))
    k[[0, 1, 2, 3], 2] = 0.5        # kepala terbaca (cukup untuk lolos saringan)
    k[[5, 6, 11, 12], 2] = 0.03     # bahu dan pinggul kabur

    class Kp:
        data = [torch.tensor(k)]

    class Boxes:
        conf = [Tensor(0.6)]
        cls = [Tensor(0)]
        xyxy = [Tensor([50, 300, 550, 400])]    # melebar: rasio 5
        def __len__(self): return 1

    inference_service.unload_model()
    inference_service.pasang_model("yolo11m-pose.pt", Tiruan(**POSE, hasil=[types.SimpleNamespace(boxes=Boxes(), keypoints=Kp())]))
    inference_service.set_model("yolo11m-pose.pt")
    try:
        (hasil,) = inference_service.run_inference(np.zeros((480, 640, 3), np.uint8))
        assert hasil.posture == PostureClass.LYING_ON_GROUND
        assert hasil.confidence == pytest.approx(0.6)
    finally:
        inference_service.unload_model()


# ---- Orang duduk tidak boleh terbaca berbaring --------------

def test_duduk_kaki_lurus_dengan_sendi_kabur_bukan_berbaring():
    """Kotak melebar (kaki lurus ke depan) dan bahu/pinggul tak terbaca.

    Dulu rasio > 1,3 saja sudah dibaca berbaring, sehingga orang duduk memicu timer.
    """
    a = np.zeros((17, 3))
    a[0] = [100, 100, 0.8]       # hidung, jelas
    a[11] = a[12] = [100, 200, 0.2]   # pinggul remang-remang (di bawah ambang mutu)
    a[5] = a[6] = [100, 140, 0.2]
    # Kepala tegak 100 piksel di atas pinggul -> bukan berbaring.
    postur, _ = _postur_dari_pose(a, aspect_ratio=1.5)
    assert postur != PostureClass.LYING_ON_GROUND


def test_hanya_kotak_rasio_sedang_tidak_cukup_untuk_berbaring():
    a = np.zeros((17, 3))
    postur, _ = _postur_dari_pose(a, aspect_ratio=1.5)
    assert postur != PostureClass.LYING_ON_GROUND


def test_kotak_sangat_pipih_tanpa_sendi_tetap_dibaca_berbaring():
    a = np.zeros((17, 3))
    postur, _ = _postur_dari_pose(a, aspect_ratio=2.5)
    assert postur == PostureClass.LYING_ON_GROUND


def test_kepala_sejajar_pinggul_dibaca_berbaring():
    a = np.zeros((17, 3))
    a[0] = [300, 200, 0.8]            # kepala di samping
    a[11] = a[12] = [100, 205, 0.5]   # pinggul, hampir sejajar
    a[5] = a[6] = [100, 205, 0.1]     # bahu tak terbaca
    postur, _ = _postur_dari_pose(a, aspect_ratio=2.0)
    assert postur == PostureClass.LYING_ON_GROUND
