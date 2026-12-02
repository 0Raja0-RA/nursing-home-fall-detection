"""
inference_service.py
====================
Menjalankan inference pada frame video untuk menentukan postur
(normal / transitional / lying_on_ground).

Model dipilih dari halaman Pengaturan. Setiap berkas .pt di folder bobot
(MODEL_DIR) dimuat saat backend menyala, lalu jenisnya dikenali dari isinya:

    pose  — Kerangka tubuh. Model pose 17 keypoint COCO (mis. YOLO11m-pose);
            posturnya DIHITUNG dari sudut tulang belakang (EXP-009).
    bbox  — Kotak tubuh. Model deteksi tiga kelas (mis. EXP-006, best.pt);
            kelas postur dibaca langsung dari keluaran model, lewat nama kelasnya:
            normal, transitional, lying_on_ground (UR Fall Detection Dataset).

Berkas jenis lain tetap tercantum, tetapi tidak bisa dipilih. Keduanya
mengembalikan DetectionResult yang sama, jadi state machine, timer, debounce,
dan cooldown tidak perlu tahu model mana yang sedang aktif.

Tidak ada model pengganti diam-diam (keputusan 2026-12-02): kalau model terpilih
tidak ada atau gagal dimuat, run_inference melempar ModelTidakSiap dan deteksi
berhenti dengan galat yang terlihat. Satu-satunya yang diunduh otomatis adalah
YOLO11m-pose (POSE_MODEL_PATH), rilis standar Ultralytics.
"""

import math
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import numpy as np

from app.core.config import get_settings
from app.models.schemas import DetectionResult, PostureClass

from app.core.logging import get_logger
log = get_logger("app.services.inference_service")


# ---- Jenis model -------------------------------------------
# Dikenali dari isi berkas saat dimuat (lihat _kenali), bukan dari namanya.
JENIS_POSE = "pose"
JENIS_BBOX = "bbox"

# Nama jenis dan akibatnya ditulis untuk perawat, paling banyak dua kalimat pendek (sekitar
# 100 huruf); penjelasan lanjutnya di ikon ⓘ Deteksi di Pengaturan, bersama "teknis".
JENIS_INFO = {
    JENIS_POSE: {
        "label": "Kerangka tubuh",
        "description": "Membaca sudut bahu ke pinggul, jadi kasur dan sofa tidak terbaca jatuh. "
                       "Bahu dan pinggul harus terlihat.",
        "teknis": "model pose 17 titik sendi; postur dihitung dari sudut bahu ke pinggul "
                  "dengan ambang dari eksperimen tim.",
    },
    JENIS_BBOX: {
        "label": "Kotak tubuh",
        "description": "Membaca postur langsung dari kotak orang, tanpa titik sendi.",
        "teknis": "model deteksi tiga kelas: normal, transitional, lying_on_ground.",
    },
}

# Berkas yang dikenal tim mendapat nama pendek; berkas lain tampil dengan nama berkasnya.
# Urutannya menjadi urutan di pilihan Pengaturan, sebelum berkas lain.
_DIKENAL = {
    "yolo11m-pose.pt": {
        "jenis": JENIS_POSE, "nama": "YOLO11m-pose",
        "teknis": "YOLO11m-pose rilis standar Ultralytics, model yang berjalan saat pameran.",
    },
    "yolo11n-pose-raja-exp0017.pt": {
        "jenis": JENIS_POSE, "nama": "EXP-0017",
        "teknis": "YOLO11n-pose hasil eksperimen EXP-0017 tim ML.",
    },
    "best.pt": {
        "jenis": JENIS_BBOX, "nama": "EXP-006",
        "description": "Model buatan tim dengan sedikit contoh orang berbaring. "
                       "Alarm bisa terlambat atau tidak berbunyi.",
        "teknis": "Model custom EXP-006, dilatih pada UR Fall Detection: 12 gambar berlabel "
                  "lying_on_ground dari sekitar 1.500.",
    },
}

# Alarm dan log pengaturan dari sebelum ada pemilih model hanya mencatat jenisnya.
_LABEL_LAMA = {JENIS_POSE: "Kerangka tubuh (YOLO11-Pose)", JENIS_BBOX: "Kotak tubuh (model custom)"}


class ModelTidakSiap(RuntimeError):
    """Model terpilih tidak bisa dipakai, jadi deteksi berhenti. Tidak ada model pengganti.

    str(e) pendek, untuk lencana kamera. `rinci` menyebut berkasnya, untuk Pengaturan.
    """

    def __init__(self, pendek: str, rinci: str):
        super().__init__(pendek)
        self.rinci = rinci


@dataclass
class _Muatan:
    """Model yang sudah dimuat, beserta cara membaca keluarannya."""
    model: object
    jenis: str
    kelas: dict      # khusus Kotak tubuh: indeks kelas model -> PostureClass


# Model siap pakai dan model yang tidak bisa dipakai, per id (nama berkas). Sekali dimuat
# model tetap di cache, supaya berganti model saat demo tidak memuat ulang berkasnya.
_models: dict[str, _Muatan] = {}
_masalah: dict[str, tuple[str, str]] = {}     # id -> (pendek, rinci)
_aktif: Optional[str] = None
_pemuat: Optional[threading.Thread] = None

# Setiap kamera menjalankan inference lewat asyncio.to_thread, jadi beberapa thread
# bisa masuk ke sini bersamaan begitu ada lebih dari satu kamera.
#
# _load_lock mencegah model dimuat berkali-kali. Tanpa ini, empat kamera yang
# menyala bersamaan sama-sama lolos pengecekan "belum ada di cache" dan
# masing-masing membuat salinan YOLO sendiri -- terbukti di log: "Model loaded"
# lima kali.
#
# _infer_lock membuat pemanggilan model berurutan. Objek YOLO milik ultralytics
# menyimpan state internal (predictor) yang dipakai ulang antar panggilan, jadi
# memanggilnya dari beberapa thread sekaligus tidak aman. Lagi pula inference
# berjalan di CPU: menjalankan empat sekaligus hanya memperebutkan core yang sama.
_load_lock = threading.Lock()
_infer_lock = threading.Lock()


# ---- Model terpilih ----------------------------------------

def id_model(nilai: str) -> str:
    """Id model (nama berkas). Nilai lama "pose" dan "bbox", dari sebelum ada pemilih
    model, menunjuk POSE_MODEL_PATH dan MODEL_PATH."""
    s = get_settings()
    lama = {JENIS_POSE: s.POSE_MODEL_PATH, JENIS_BBOX: s.MODEL_PATH}
    return Path(lama[nilai]).name if nilai in lama else nilai


def _bawaan() -> str:
    return Path(get_settings().POSE_MODEL_PATH).name


def model_aktif() -> str:
    """Nama berkas model yang sedang dipakai. Jatuh ke DETECTION_MODE kalau belum dipilih."""
    global _aktif
    if _aktif is None:
        _aktif = id_model(get_settings().DETECTION_MODE)
    return _aktif


def set_model(nilai: str) -> None:
    """Tandai model terpilih. Tidak memuat apa pun dan tidak memeriksa berkasnya: model
    tersimpan yang berkasnya hilang tetap terpilih, supaya galatnya terlihat."""
    global _aktif
    id = id_model(nilai)
    if _aktif != id:
        _aktif = id
        log.info(f"🔀 Model deteksi: {id}")


def label_model(id: Optional[str]) -> Optional[str]:
    """Nama model untuk manusia, mis. "Kerangka tubuh · YOLO11m-pose"."""
    if not id:
        return None
    if id in _LABEL_LAMA:
        return _LABEL_LAMA[id]
    dikenal = _DIKENAL.get(id, {})
    muatan = _models.get(id)
    jenis = muatan.jenis if muatan else dikenal.get("jenis")
    nama = dikenal.get("nama", id)
    return f"{JENIS_INFO[jenis]['label']} · {nama}" if jenis else nama


def masalah_aktif() -> Optional[str]:
    """Kenapa model terpilih tidak bisa dipakai, atau None."""
    masalah = _masalah.get(model_aktif())
    return masalah[1] if masalah else None


# ---- Pemuatan model ----------------------------------------

def _path(id: str) -> Path:
    s = get_settings()
    for p in (s.POSE_MODEL_PATH, s.MODEL_PATH):
        if Path(p).name == id:
            return Path(p)
    return Path(s.MODEL_DIR) / Path(id).name


def _kenali(model) -> tuple[Optional[str], dict, str]:
    """Jenis model dari isinya: (jenis, peta kelas, alasan bila tidak didukung)."""
    tugas = getattr(model, "task", None)
    nama = dict(getattr(model, "names", None) or {})
    if tugas == "pose":
        titik = list(getattr(getattr(model, "model", None), "kpt_shape", None) or [])
        if titik[:1] == [17]:
            return JENIS_POSE, {}, ""
        return None, {}, f"model pose dengan {titik[0] if titik else '?'} titik sendi, bukan 17 titik COCO."
    if tugas == "detect":
        postur = {p.value: p for p in PostureClass}
        peta = {int(i): postur[str(n)] for i, n in nama.items() if str(n) in postur}
        if len(peta) == len(nama) and set(peta.values()) == set(PostureClass):
            return JENIS_BBOX, peta, ""
        return None, {}, (f"model deteksi {len(nama)} kelas, bukan tiga kelas "
                          "normal, transitional, lying_on_ground.")
    return None, {}, f"tugas '{tugas}' tidak didukung; yang didukung pose dan deteksi tiga kelas postur."


def pasang_model(id: str, model) -> None:
    """Daftarkan model yang sudah dimuat, setelah jenisnya dikenali dari isinya."""
    jenis, kelas, alasan = _kenali(model)
    if jenis is None:
        _masalah[id] = ("Model tidak didukung", f"{id}: {alasan}")
        log.warning(f"⚠️ {id} tidak bisa dipilih: {alasan}")
        return
    _masalah.pop(id, None)
    _models[id] = _Muatan(model, jenis, kelas)
    log.info(f"✅ Model {id} dimuat ({JENIS_INFO[jenis]['label']})")


def _coba_muat(id: str) -> None:
    """Muat satu berkas. Dipanggil di dalam _load_lock; hasilnya di _models atau _masalah."""
    path = _path(id)
    ada = path.exists()
    # Hanya YOLO11m-pose yang boleh diunduh, karena rilis standar Ultralytics. Model lain
    # yang hilang tidak diganti apa pun: dulu Kotak tubuh diam-diam memakai yolo11n.pt
    # COCO, sehingga yang berjalan bukan model yang dikira sedang dipakai.
    if not ada and id != _bawaan():
        _masalah[id] = ("Model tidak ditemukan", f"Model {id} tidak ditemukan di folder bobot.")
        log.warning(f"⚠️ Model {id} tidak ditemukan di {path.parent}")
        return
    if not ada:
        # Dicatat supaya kalau ini terjadi saat demo tanpa internet, sebab gagalnya terlihat.
        log.info(f"⬇️ {id} belum ada; diunduh dari rilis Ultralytics ke {path.parent} (butuh internet).")
    try:
        from ultralytics import YOLO
        model = YOLO(str(path))
    except Exception as e:  # berkas rusak, versi tidak cocok, atau unduhan gagal
        sebab = "gagal dimuat" if ada else "tidak ada dan gagal diunduh"
        _masalah[id] = ("Model gagal dimuat" if ada else "Model tidak ditemukan",
                        f"Model {id} {sebab} ({type(e).__name__}).")
        log.warning(f"⚠️ Model {id} {sebab}: {e}")
        return
    pasang_model(id, model)


def _muat(id: str) -> _Muatan:
    """Model siap pakai untuk id ini, dimuat dari berkas kalau belum. Tanpa model pengganti."""
    muatan = _models.get(id)
    if muatan is None:
        with _load_lock:
            # Diperiksa ulang di dalam lock: thread lain bisa saja sudah memuatnya
            # selagi kita menunggu giliran.
            if id not in _models and id not in _masalah:
                _coba_muat(id)
        muatan = _models.get(id)
    if muatan is None:
        pendek, rinci = _masalah[id]
        raise ModelTidakSiap(pendek, rinci)
    return muatan


def _daftar_id() -> list[str]:
    """Berkas .pt di folder bobot, ditambah model bawaan dan model terpilih walau berkasnya tidak ada."""
    folder = Path(get_settings().MODEL_DIR)
    ids = {p.name for p in folder.glob("*.pt")} if folder.is_dir() else set()
    ids |= {_bawaan(), model_aktif()}
    urutan = list(_DIKENAL)
    return sorted(ids, key=lambda i: (urutan.index(i) if i in urutan else len(urutan), i))


def muat_semua() -> None:
    """Muat semua model di daftar, model terpilih lebih dulu, supaya berganti model dari
    Pengaturan tidak menunggu. Yang gagal hanya dicatat di _masalah."""
    aktif = model_aktif()
    for id in sorted(_daftar_id(), key=lambda i: i != aktif):
        try:
            _muat(id)
        except ModelTidakSiap:
            pass


def mulai_muat_latar() -> None:
    """Jalankan muat_semua di thread latar. Dipanggil sekali saat backend menyala."""
    global _pemuat
    _pemuat = threading.Thread(target=muat_semua, name="muat-model", daemon=True)
    _pemuat.start()


def daftar_model() -> list[dict]:
    """Pilihan Model deteksi untuk Pengaturan, beserta status muatnya."""
    memuat = _pemuat is not None and _pemuat.is_alive()
    hasil = []
    for id in _daftar_id():
        dikenal = _DIKENAL.get(id, {})
        muatan = _models.get(id)
        if muatan:
            status, alasan = "siap", ""
        elif id in _masalah:
            status, alasan = "galat", _masalah[id][1]
        elif memuat:
            status, alasan = "memuat", "Sedang dimuat."
        else:
            status, alasan = "belum", "Belum dimuat. Mulai ulang backend untuk memuatnya."
        jenis = muatan.jenis if muatan else dikenal.get("jenis")
        info = JENIS_INFO.get(jenis, {}) if status != "galat" else {}
        hasil.append({
            "id": id,
            "label": label_model(id),
            "description": dikenal.get("description", info.get("description", "")) if info else "",
            # Nama berkas sudah ada di label, jadi tidak diulang di sini.
            "teknis": dikenal.get("teknis") or info.get("teknis", ""),
            "recommended": id == _bawaan(),
            "status": status,
            "reason": alasan,
        })
    return hasil


# ---- Kinematika pose (EXP-009) -----------------------------

# Indeks keypoint COCO yang dipakai.
_KP_BAHU_KIRI, _KP_BAHU_KANAN = 5, 6
_KP_PINGGUL_KIRI, _KP_PINGGUL_KANAN = 11, 12

# Di bawah ini sendi dianggap tidak terbaca, dan sudut tulang belakang tidak
# bisa dipercaya.
_KP_MIN_CONF = 0.25

# Sendi dihitung "terlihat" untuk saringan manusia di atas ambang ini.
_KP_TERLIHAT = 0.3

# Ambang hasil kalibrasi EXP-009, dalam derajat terhadap lantai
# (0 = rebah mendatar, 90 = tegak berdiri).
_SUDUT_REBAH = 20.0
_SUDUT_REBAH_LONGGAR = 32.0   # dipakai kalau kotaknya jelas melebar
_SUDUT_TRANSISI = 60.0
_AR_REBAH = 1.15
# Saat sendi tidak terbaca dan hanya bentuk kotak yang tersisa, "berbaring" baru
# dipercaya kalau kotaknya sangat pipih. Orang duduk dengan kaki lurus ke depan
# berkotak melebar sekitar 1,2-1,6; yang benar-benar tergeletak jauh lebih pipih.
_AR_TEBAKAN_REBAH = 1.8
_AR_TRANSISI = 0.95


def calculate_spine_angle(kpts: np.ndarray) -> float:
    """Sudut tulang belakang terhadap lantai: 0 derajat rebah, 90 derajat tegak."""
    bahu_kiri, bahu_kanan = kpts[_KP_BAHU_KIRI][:2], kpts[_KP_BAHU_KANAN][:2]
    pinggul_kiri, pinggul_kanan = kpts[_KP_PINGGUL_KIRI][:2], kpts[_KP_PINGGUL_KANAN][:2]

    mid_bahu = ((bahu_kiri[0] + bahu_kanan[0]) / 2, (bahu_kiri[1] + bahu_kanan[1]) / 2)
    mid_pinggul = ((pinggul_kiri[0] + pinggul_kanan[0]) / 2, (pinggul_kiri[1] + pinggul_kanan[1]) / 2)

    dx = mid_bahu[0] - mid_pinggul[0]
    dy = mid_bahu[1] - mid_pinggul[1]
    return math.degrees(math.atan2(abs(dy), abs(dx)))


def _titik_rata(kpts: np.ndarray, indeks: tuple[int, ...]):
    """Titik tengah dari sendi yang terbaca, atau None kalau tidak ada satu pun."""
    terbaca = [kpts[i][:2] for i in indeks if kpts[i][2] >= _KP_TERLIHAT]
    if not terbaca:
        return None
    return (sum(t[0] for t in terbaca) / len(terbaca), sum(t[1] for t in terbaca) / len(terbaca))


def _sudut_kepala_pinggul(kpts: np.ndarray) -> Optional[float]:
    """Sudut garis kepala-ke-pinggul terhadap lantai, kalau keduanya terbaca.

    Pengganti sudut tulang belakang saat bahu atau pinggul tidak terbaca: orang
    yang duduk kepalanya tegak di atas pinggul, sedangkan orang yang tergeletak
    kepalanya sejajar pinggul.
    """
    atas = _titik_rata(kpts, (_KP_BAHU_KIRI, _KP_BAHU_KANAN)) or _titik_rata(kpts, (0, 1, 2, 3, 4))
    bawah = _titik_rata(kpts, (_KP_PINGGUL_KIRI, _KP_PINGGUL_KANAN))
    if atas is None or bawah is None:
        return None
    return math.degrees(math.atan2(abs(atas[1] - bawah[1]), abs(atas[0] - bawah[0])))


def _postur_dari_pose(kpts: np.ndarray, aspect_ratio: float) -> tuple[PostureClass, float]:
    """Terjemahkan keypoint jadi postur, beserta seberapa bisa dipercaya hasilnya.

    Nilai kedua BUKAN keyakinan "ini orang", melainkan keyakinan POSTUR. Bedanya
    menentukan: pipeline memakai angka ini untuk memutuskan Observation.UNCERTAIN,
    dan pada mode pose, keyakinan kotak selalu tinggi untuk orang yang terlihat
    jelas -- berdiri maupun tergeletak. Kalau yang dilaporkan keyakinan kotak,
    cabang UNCERTAIN tidak akan pernah menyala di mode ini.
    """
    conf_bahu = (kpts[_KP_BAHU_KIRI][2] + kpts[_KP_BAHU_KANAN][2]) / 2
    conf_pinggul = (kpts[_KP_PINGGUL_KIRI][2] + kpts[_KP_PINGGUL_KANAN][2]) / 2
    mutu = float(min(conf_bahu, conf_pinggul))

    if mutu >= _KP_MIN_CONF:
        sudut = calculate_spine_angle(kpts)
    else:
        # Bahu atau pinggul tidak terbaca. Coba kepala-ke-pinggul dulu; kalau itu
        # juga tidak ada, sudutnya ditebak dari bentuk kotak.
        #
        # `mutu` sengaja tidak dinaikkan di sini, jadi postur non-berbaring hasil
        # tebakan tetap dibaca pipeline sebagai UNCERTAIN (timer ditahan, bukan
        # direset). Postur dihitung supaya kotaknya tetap bisa digambar.
        sudut = _sudut_kepala_pinggul(kpts)
        if sudut is None:
            # Fallback kasus dada ke atas (close-up webcam / duduk di meja)
            conf_kepala = max(kpts[0][2], (kpts[1][2] + kpts[2][2]) / 2)
            if conf_bahu >= _KP_MIN_CONF and conf_kepala >= _KP_MIN_CONF:
                mid_bahu_x = (kpts[_KP_BAHU_KIRI][0] + kpts[_KP_BAHU_KANAN][0]) / 2
                mid_bahu_y = (kpts[_KP_BAHU_KIRI][1] + kpts[_KP_BAHU_KANAN][1]) / 2
                head_pt = kpts[0][:2] if kpts[0][2] >= _KP_MIN_CONF else ((kpts[1][:2] + kpts[2][:2]) / 2)
                dx = head_pt[0] - mid_bahu_x
                dy = mid_bahu_y - head_pt[1]  # Positif jika kepala di atas bahu
                if dy > 0:
                    sudut = math.degrees(math.atan2(dy, abs(dx)))
                    mutu = float(min(conf_bahu, conf_kepala))
                else:
                    sudut = 20.0
                    mutu = float(conf_bahu)
            else:
                if aspect_ratio < 0.8:
                    sudut = 90.0
                elif aspect_ratio > _AR_TEBAKAN_REBAH:
                    sudut = 20.0
                else:
                    sudut = 50.0

    if sudut < _SUDUT_REBAH or (aspect_ratio > _AR_REBAH and sudut < _SUDUT_REBAH_LONGGAR):
        postur = PostureClass.LYING_ON_GROUND
    elif sudut < _SUDUT_TRANSISI or aspect_ratio > _AR_TRANSISI:
        postur = PostureClass.TRANSITIONAL
    else:
        postur = PostureClass.NORMAL

    return postur, mutu


# ---- Inference ---------------------------------------------

def run_inference(frame: np.ndarray) -> list[DetectionResult]:
    """Jalankan inference pada satu frame, memakai model yang sedang dipilih.

    Args:
        frame: Frame video dalam format numpy array (BGR, dari OpenCV).

    Returns:
        Satu DetectionResult per orang yang terdeteksi, urut dari confidence
        tertinggi. List kosong jika model benar-benar tidak menemukan siapa pun.

    Raises:
        ModelTidakSiap: model terpilih tidak ada, gagal dimuat, atau jenisnya tidak didukung.

    Semua kotak dikembalikan, bukan hanya yang paling yakin. Dulu hanya kotak
    ber-confidence tertinggi yang dipakai, sehingga orang yang berdiri jelas
    menutupi orang yang tergeletak di frame yang sama: yang jatuh tidak pernah
    sampai ke state machine. Memilih mana yang menentukan keputusan adalah tugas
    detection_pipeline.

    Catatan: penyaringan memakai DETECTION_MIN_CONF (sangat rendah), BUKAN
    CONFIDENCE_THRESHOLD. Keputusan "cukup yakin atau tidak" dibuat di
    detection_pipeline supaya cabang UNCERTAIN benar-benar berfungsi, dan supaya
    deteksi berkeyakinan rendah tetap bisa digambar di stream untuk diagnosa.
    """
    muatan = _muat(model_aktif())
    pose = muatan.jenis == JENIS_POSE
    settings = get_settings()

    with _infer_lock:
        results = muatan.model(frame, verbose=False, conf=settings.DETECTION_MIN_CONF)

    if not results or len(results[0].boxes) == 0:
        return []

    # Ambil deteksi dengan confidence tertinggi
    boxes = results[0].boxes
    urutan = sorted(range(len(boxes)), key=lambda i: float(boxes.conf[i].item()), reverse=True)

    keypoints = None
    if pose:
        keypoints = getattr(results[0], "keypoints", None)
        if keypoints is None or keypoints.data is None:
            # Bukan model pose, atau keypoint-nya tidak keluar.
            return []

    luas_frame = float(frame.shape[0] * frame.shape[1])

    hasil: list[DetectionResult] = []
    for idx in urutan:
        confidence = float(boxes.conf[idx].item())
        bbox = boxes.xyxy[idx].tolist()

        x1, y1, x2, y2 = bbox
        aspect_ratio = max(1.0, x2 - x1) / max(1.0, y2 - y1)
        # Kotak melebar = calon orang berbaring, yang tidak boleh ikut tersaring.
        melebar = aspect_ratio > _AR_REBAH

        # Saring benda yang bukan orang: terlalu tidak yakin, atau terlalu kecil.
        batas_yakin = min(settings.PERSON_MIN_CONF, settings.TRIGGER_MIN_CONF) if melebar             else settings.PERSON_MIN_CONF
        if confidence < batas_yakin:
            continue
        luas_kotak = max(0.0, x2 - x1) * max(0.0, y2 - y1)
        if luas_kotak / luas_frame < settings.MIN_BOX_AREA_FRAC:
            continue

        if pose:
            if len(keypoints.data) <= idx:
                continue
            kpts = keypoints.data[idx].cpu().numpy()

            # Tanpa cukup sendi yang terbaca, ini bukan manusia (kursi, colokan).
            terlihat = int((kpts[:, 2] >= _KP_TERLIHAT).sum())
            butuh = min(settings.MIN_VISIBLE_KEYPOINTS, settings.MIN_KEYPOINTS_PEMICU)                 if melebar else settings.MIN_VISIBLE_KEYPOINTS
            if terlihat < butuh:
                continue

            postur, mutu = _postur_dari_pose(kpts, aspect_ratio)
            # Yang dilaporkan adalah yang paling lemah di antara "ini benar orang"
            # dan "posturnya terbaca jelas" -- KECUALI untuk berbaring.
            #
            # Orang yang tergeletak justru yang bahu dan pinggulnya paling sulit
            # terbaca (tertutup, miring, menghadap kamera), jadi `mutu` mendekati
            # nol padahal kotaknya terdeteksi baik. Kalau mutu ikut dilaporkan,
            # postur pemicu selalu jatuh ke UNCERTAIN, timer tidak pernah maju, dan
            # alarm yang menjadi tujuan utama sistem tidak pernah berbunyi. Untuk
            # berbaring, yang dipercaya adalah keyakinan bahwa kotak itu orang.
            if postur == PostureClass.LYING_ON_GROUND and mutu < _KP_MIN_CONF:
                dilaporkan = confidence
            else:
                dilaporkan = min(confidence, mutu)
            hasil.append(DetectionResult(
                posture=postur,
                confidence=dilaporkan,
                bbox=bbox,
                keypoints=kpts.tolist(),
            ))
        else:
            cls_id = int(boxes.cls[idx].item())
            hasil.append(DetectionResult(
                posture=muatan.kelas.get(cls_id, PostureClass.NORMAL),
                confidence=confidence,
                bbox=bbox,
            ))

    return hasil


def unload_model() -> None:
    """Unload semua model dari memori (untuk cleanup).

    Model terpilih dan catatan galat ikut dilupakan, supaya pemanggilan berikutnya
    membacanya ulang dari settings -- penting agar pengujian tidak saling mewarisi.
    """
    global _aktif
    with _load_lock:
        _models.clear()
        _masalah.clear()
        _aktif = None
