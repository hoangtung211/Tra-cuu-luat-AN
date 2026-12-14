import base64
import hashlib
from cryptography.fernet import Fernet, InvalidToken
from app.config import settings


def _get_fernet() -> Fernet:
    digest = hashlib.sha256(settings.APP_SECRET_KEY.encode("utf-8")).digest()
    key = base64.urlsafe_b64encode(digest)
    return Fernet(key)


def encrypt_secret(plaintext: str) -> str:
    if not plaintext:
        return ""
    token = _get_fernet().encrypt(plaintext.encode("utf-8"))
    return f"enc:{token.decode('utf-8')}"


def decrypt_secret(ciphertext: str) -> str:
    if not ciphertext:
        return ""
    if not ciphertext.startswith("enc:"):
        return ciphertext
    try:
        raw = ciphertext[4:].encode("utf-8")
        return _get_fernet().decrypt(raw).decode("utf-8")
    except InvalidToken:
        return ""


def mask_secret(secret: str) -> str:
    if not secret or secret == "DEMO_TOKEN_NOT_SET":
        return "Chưa kết nối (Đang chạy chế độ mô phỏng an toàn)"
    if len(secret) <= 10:
        return "••••••••"
    return f"{secret[:6]}••••••{secret[-4:]}"
