"""
sertifikat.py
=============
Sertifikat HTTPS buatan sendiri untuk HP di jaringan yang sama.

Browser hanya memberi akses kamera di alamat https atau localhost. HP yang membuka
https://<IP laptop>:8443 tidak bisa memakai sertifikat resmi (alamatnya IP lokal), jadi
sertifikatnya dibuat sendiri dan HP menampilkan peringatan sekali. Sertifikat dibuat ulang
bila IP laptop berganti atau masa berlakunya tinggal kurang dari 30 hari.

Butuh paket `cryptography` (ada di requirements.txt). Kunci privatnya tidak ikut git.
"""

from __future__ import annotations

import ipaddress
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

NAMA_CRT = "falldetect-hp.crt"
NAMA_KEY = "falldetect-hp.key"
MASA_BERLAKU = timedelta(days=365)
PERBARUI_SEBELUM = timedelta(days=30)


def _masih_cocok(crt: Path, ips: list[str]) -> bool:
    from cryptography import x509

    try:
        cert = x509.load_pem_x509_certificate(crt.read_bytes())
        san = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    except Exception:
        return False
    if cert.not_valid_after_utc - datetime.now(timezone.utc) < PERBARUI_SEBELUM:
        return False
    ada = {str(a) for a in san.get_values_for_type(x509.IPAddress)}
    return set(ips) <= ada


def siapkan(folder: Path, ips: list[str]) -> tuple[Path, Path]:
    """Pastikan sertifikat dan kuncinya ada dan mencakup `ips`. Returns: (crt, key)."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    crt, key = folder / NAMA_CRT, folder / NAMA_KEY
    if crt.is_file() and key.is_file() and _masih_cocok(crt, ips):
        return crt, key

    folder.mkdir(parents=True, exist_ok=True)
    kunci = ec.generate_private_key(ec.SECP256R1())
    nama = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "FallDetect di jaringan lokal")])
    sekarang = datetime.now(timezone.utc)
    alamat = [x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    alamat += [x509.IPAddress(ipaddress.ip_address(ip)) for ip in dict.fromkeys(ips) if ip != "127.0.0.1"]
    cert = (
        x509.CertificateBuilder()
        .subject_name(nama)
        .issuer_name(nama)
        .public_key(kunci.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(sekarang - timedelta(days=1))
        .not_valid_after(sekarang + MASA_BERLAKU)
        .add_extension(x509.SubjectAlternativeName(alamat), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .sign(kunci, hashes.SHA256())
    )
    key.write_bytes(kunci.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                        serialization.NoEncryption()))
    try:
        os.chmod(key, 0o600)        # di Windows hanya menandai baca-saja; tetap tidak masalah
    except OSError:
        pass
    crt.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return crt, key
