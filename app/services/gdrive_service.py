import json
import re
from typing import Any, Optional

import httpx
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2 import service_account

from app.db import get_conn
from app.security import decrypt_secret

DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3"
DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive"]


def extract_folder_id(folder_id_or_url: str) -> str:
    raw = (folder_id_or_url or "").strip()
    if not raw:
        return ""
    match = re.search(r"/folders/([a-zA-Z0-9_-]+)", raw)
    if match:
        return match.group(1)
    match_id = re.search(r"[?&]id=([a-zA-Z0-9_-]+)", raw)
    if match_id:
        return match_id.group(1)
    return raw


def _get_service_account_token(page: dict[str, Any]) -> Optional[str]:
    raw_enc = page.get("gdrive_service_account_encrypted") or ""
    if not raw_enc:
        return None
    raw_json = decrypt_secret(raw_enc)
    if not raw_json:
        return None
    info = json.loads(raw_json)
    creds = service_account.Credentials.from_service_account_info(info, scopes=DRIVE_SCOPES)
    creds.refresh(GoogleAuthRequest())
    return creds.token


def _get_drive_auth(page: dict[str, Any]) -> tuple[dict[str, str], dict[str, str], str]:
    """
    Returns (headers, extra_params, mode) where mode is 'service_account' | 'api_key' | 'none'.
    """
    try:
        token = _get_service_account_token(page)
        if token:
            return ({"Authorization": f"Bearer {token}"}, {}, "service_account")
    except Exception:
        pass

    raw_key = page.get("gdrive_api_key_encrypted") or ""
    api_key = decrypt_secret(raw_key) if raw_key else ""
    if api_key:
        return ({}, {"key": api_key}, "api_key")

    return ({}, {}, "none")


async def test_gdrive_connection(page: dict[str, Any], folder_override: Optional[str] = None) -> dict[str, Any]:
    folder_id = extract_folder_id(folder_override or page.get("gdrive_folder_id") or "")
    if not folder_id:
        return {
            "connected": False,
            "mode": "none",
            "message": "Chưa nhập Link hoặc ID thư mục Google Drive.",
        }

    headers, params, mode = _get_drive_auth(page)
    if mode == "none":
        return {
            "connected": False,
            "mode": "none",
            "message": "Chưa nhập Google Drive API Key (cho thư mục chia sẻ link) hoặc Service Account JSON (cho thư mục riêng tư & tự sao lưu 2 chiều).",
        }

    async with httpx.AsyncClient(timeout=20.0) as client:
        f_resp = await client.get(
            f"{DRIVE_API_BASE}/files/{folder_id}",
            headers=headers,
            params={**params, "fields": "id,name,mimeType"},
        )
        f_data = f_resp.json() if f_resp.content else {}
        if f_resp.status_code >= 400 or "error" in f_data:
            err = f_data.get("error", {}).get("message", f_resp.text)
            return {
                "connected": False,
                "mode": mode,
                "message": f"Không truy cập được thư mục Google Drive: {err}. Kiểm tra lại quyền chia sẻ thư mục.",
            }

        list_resp = await client.get(
            f"{DRIVE_API_BASE}/files",
            headers=headers,
            params={
                **params,
                "q": f"'{folder_id}' in parents and mimeType contains 'image/' and trashed = false",
                "fields": "files(id,name)",
                "pageSize": 50,
            },
        )
        files = list_resp.json().get("files", []) if list_resp.status_code == 200 else []
        mode_label = (
            "Service Account (Đồng bộ 2 chiều + Sao lưu riêng tư)"
            if mode == "service_account"
            else "API Key (Đồng bộ ảnh từ thư mục chia sẻ link)"
        )
        return {
            "connected": True,
            "mode": mode,
            "folder_id": folder_id,
            "folder_name": f_data.get("name", folder_id),
            "image_count": len(files),
            "message": f"Kết nối Google Drive thành công! Thư mục '{f_data.get('name')}' hiện có {len(files)} ảnh ({mode_label}).",
        }


async def sync_images_from_gdrive(
    page: dict[str, Any],
    folder_id_or_url: Optional[str] = None,
    source_type: str = "original",
    product_codes: Optional[list[str]] = None,
    add_watermark: bool = True,
    max_files: int = 20,
) -> dict[str, Any]:
    from app.services.media_service import save_uploaded_media

    folder_id = extract_folder_id(folder_id_or_url or page.get("gdrive_folder_id") or "")
    if not folder_id:
        raise ValueError("Chưa cấu hình Link/ID thư mục Google Drive.")

    headers, params, mode = _get_drive_auth(page)
    if mode == "none":
        raise ValueError(
            "Chưa nhập Google Drive API Key hoặc Service Account JSON trong tab Cài đặt."
        )

    with get_conn() as conn:
        existing_drive_ids = {
            r["gdrive_file_id"]
            for r in conn.execute(
                "SELECT gdrive_file_id FROM media_assets WHERE gdrive_file_id IS NOT NULL AND gdrive_file_id != ''"
            ).fetchall()
        }

    imported = 0
    skipped = 0
    errors: list[str] = []

    async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
        resp = await client.get(
            f"{DRIVE_API_BASE}/files",
            headers=headers,
            params={
                **params,
                "q": f"'{folder_id}' in parents and mimeType contains 'image/' and trashed = false",
                "fields": "files(id,name,mimeType,size)",
                "orderBy": "createdTime desc",
                "pageSize": max_files,
            },
        )
        data = resp.json() if resp.content else {}
        if resp.status_code >= 400 or "error" in data:
            err = data.get("error", {}).get("message", resp.text)
            raise ValueError(f"Không thể đọc thư mục Google Drive: {err}")

        files = data.get("files", [])
        for f in files:
            fid = f["id"]
            fname = f.get("name", f"{fid}.jpg")
            mime = f.get("mimeType", "image/jpeg")
            if fid in existing_drive_ids:
                skipped += 1
                continue
            try:
                dl = await client.get(
                    f"{DRIVE_API_BASE}/files/{fid}",
                    headers=headers,
                    params={**params, "alt": "media"},
                )
                if dl.status_code >= 400 or not dl.content:
                    errors.append(f"{fname}: HTTP {dl.status_code}")
                    continue

                saved = save_uploaded_media(
                    filename=fname,
                    file_bytes=dl.content,
                    content_type=mime,
                    source_type=source_type,
                    source_note=f"Đồng bộ từ Google Drive ({fname})",
                    product_codes=product_codes or [],
                    tags=["google_drive"],
                    add_watermark=add_watermark,
                    gdrive_file_id=fid,
                )
                if saved.get("duplicate"):
                    skipped += 1
                else:
                    imported += 1
            except Exception as exc:
                errors.append(f"{fname}: {exc}")

    return {
        "ok": True,
        "folder_id": folder_id,
        "imported": imported,
        "skipped": skipped,
        "errors": errors,
        "message": f"Đồng bộ Google Drive xong: thêm mới {imported} ảnh chuẩn 4:5, bỏ qua {skipped} ảnh đã có.",
    }


async def download_gdrive_file_bytes(page: dict[str, Any], gdrive_file_id: str) -> Optional[bytes]:
    """Re-download an image from Google Drive on demand (keeps images working on ephemeral free cloud disks)."""
    if not gdrive_file_id:
        return None
    headers, params, mode = _get_drive_auth(page)
    if mode == "none":
        return None
    try:
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            resp = await client.get(
                f"{DRIVE_API_BASE}/files/{gdrive_file_id}",
                headers=headers,
                params={**params, "alt": "media"},
            )
            if resp.status_code == 200 and resp.content:
                return resp.content
    except Exception:
        return None
    return None


async def backup_file_to_gdrive(
    page: dict[str, Any],
    file_bytes: bytes,
    filename: str,
    mime_type: str = "image/jpeg",
) -> Optional[str]:
    """Optional 2-way backup: uploads a newly uploaded media file into the user's Google Drive folder."""
    if not page.get("gdrive_auto_backup", True):
        return None
    folder_id = extract_folder_id(page.get("gdrive_folder_id") or "")
    if not folder_id:
        return None

    headers, _, mode = _get_drive_auth(page)
    if mode != "service_account":
        return None

    metadata = json.dumps({"name": filename, "parents": [folder_id]}).encode("utf-8")
    boundary = "yensao_gdrive_boundary_7f9a"
    body = (
        f"--{boundary}\r\n"
        f"Content-Type: application/json; charset=UTF-8\r\n\r\n"
    ).encode("utf-8") + metadata + (
        f"\r\n--{boundary}\r\n"
        f"Content-Type: {mime_type}\r\n\r\n"
    ).encode("utf-8") + file_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")

    try:
        async with httpx.AsyncClient(timeout=35.0) as client:
            resp = await client.post(
                f"{DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id",
                headers={
                    **headers,
                    "Content-Type": f"multipart/related; boundary={boundary}",
                },
                content=body,
            )
            if resp.status_code < 300:
                return resp.json().get("id")
    except Exception:
        return None
    return None
