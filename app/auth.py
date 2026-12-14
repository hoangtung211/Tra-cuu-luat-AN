import base64
import hashlib
import hmac
import time
from typing import Optional

from fastapi import Request

from app.config import settings

SESSION_COOKIE_NAME = "yensao_session"
SESSION_TTL_SECONDS = 60 * 60 * 24 * 14  # 14 days


def auth_is_enabled() -> bool:
    return bool(settings.ADMIN_PASSWORD)


def _sign(payload: str) -> str:
    sig = hmac.new(
        settings.APP_SECRET_KEY.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return base64.urlsafe_b64encode(sig).decode("utf-8").rstrip("=")


def create_session_token(username: str) -> str:
    exp = int(time.time()) + SESSION_TTL_SECONDS
    payload = f"{username}|{exp}"
    sig = _sign(payload)
    raw = f"{payload}|{sig}".encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("utf-8")


def verify_session_token(token: str) -> Optional[str]:
    if not token:
        return None
    try:
        decoded = base64.urlsafe_b64decode(token.encode("utf-8")).decode("utf-8")
        username, exp_str, sig = decoded.rsplit("|", 2)
        if int(exp_str) < int(time.time()):
            return None
        expected = _sign(f"{username}|{exp_str}")
        if not hmac.compare_digest(sig, expected):
            return None
        return username
    except Exception:
        return None


def verify_credentials(username: str, password: str) -> bool:
    if not auth_is_enabled():
        return True
    u_ok = hmac.compare_digest(username.strip(), settings.ADMIN_USERNAME)
    p_ok = hmac.compare_digest(password, settings.ADMIN_PASSWORD)
    return u_ok and p_ok


def get_current_user(request: Request) -> Optional[str]:
    if not auth_is_enabled():
        return settings.ADMIN_USERNAME or "local-owner"
    token = request.cookies.get(SESSION_COOKIE_NAME, "")
    return verify_session_token(token)


def verify_cron_secret(request: Request, query_secret: Optional[str] = None) -> bool:
    expected = settings.CRON_SECRET
    if not expected:
        # If CRON_SECRET isn't configured, allow only when auth is disabled (local dev)
        return not auth_is_enabled()
    provided = (
        query_secret
        or request.headers.get("X-Cron-Secret")
        or (request.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
    )
    if not provided:
        return False
    return hmac.compare_digest(provided, expected)
