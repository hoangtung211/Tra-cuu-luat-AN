import random
from pathlib import Path
from typing import Any, Optional

import httpx

from app.config import settings
from app.security import decrypt_secret
from app.services.media_service import ensure_local_media_path


class MetaGraphError(Exception):
    def __init__(self, message: str, status_code: int = 500, payload: Optional[dict[str, Any]] = None):
        super().__init__(message)
        self.status_code = status_code
        self.payload = payload or {}


def _graph_url(path: str) -> str:
    return f"https://graph.facebook.com/{settings.META_GRAPH_API_VERSION}/{path.lstrip('/')}"


def _is_public_url(url: str) -> bool:
    return url.startswith("https://") and "localhost" not in url and "127.0.0.1" not in url


def _get_token(page: dict[str, Any]) -> str:
    raw = page.get("access_token_encrypted") or ""
    if raw == "DEMO_TOKEN_NOT_SET":
        return ""
    return decrypt_secret(raw)


def _should_dry_run(page: dict[str, Any]) -> bool:
    token = _get_token(page)
    return bool(page.get("dry_run_mode", True)) or not token or not page.get("fb_page_id")


async def verify_page_connection(page: dict[str, Any]) -> dict[str, Any]:
    if _should_dry_run(page):
        return {
            "connected": False,
            "mode": "dry_run",
            "message": "Đang bật Chế độ mô phỏng an toàn (Dry-Run) hoặc chưa nhập Page Access Token. Bạn vẫn có thể test toàn bộ quy trình duyệt & tự động đăng mà không đẩy lên Facebook thật.",
        }

    token = _get_token(page)
    fb_page_id = page["fb_page_id"]
    url = _graph_url(fb_page_id)
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            url, params={"fields": "id,name,fan_count,link", "access_token": token}
        )
        data = resp.json() if resp.content else {}
        if resp.status_code >= 400 or "error" in data:
            err = data.get("error", {}).get("message", resp.text)
            return {
                "connected": False,
                "mode": "live",
                "message": f"Lỗi kết nối Meta Graph API: {err}",
                "details": data,
            }
        return {
            "connected": True,
            "mode": "live",
            "page_id": data.get("id"),
            "page_name": data.get("name"),
            "fan_count": data.get("fan_count"),
            "link": data.get("link"),
            "message": f"Kết nối thành công tới Page '{data.get('name')}'!",
        }


async def _upload_single_photo(
    client: httpx.AsyncClient,
    page: dict[str, Any],
    fb_page_id: str,
    token: str,
    asset: dict[str, Any],
    use_processed: bool = True,
    published: bool = False,
    caption: str = "",
) -> dict[str, Any]:
    url = _graph_url(f"{fb_page_id}/photos")
    data: dict[str, Any] = {
        "access_token": token,
        "published": "true" if published else "false",
    }
    if published and caption:
        data["caption"] = caption

    # Prefer direct binary upload (auto-recovers from Google Drive if local cloud disk reset)
    local_path: Optional[Path] = await ensure_local_media_path(
        page, asset, use_processed=use_processed
    )
    if local_path and local_path.exists():
        with local_path.open("rb") as f:
            files = {"source": (local_path.name, f.read(), "image/jpeg")}
        resp = await client.post(url, data=data, files=files)
    else:
        img_url = asset.get("processed_url") if use_processed else asset.get("public_url")
        full_url = img_url if (img_url or "").startswith("http") else f"{settings.PUBLIC_BASE_URL}{img_url}"
        if not _is_public_url(full_url):
            raise MetaGraphError(
                f"Không tìm thấy file ảnh local và URL không công khai: {full_url}", 400
            )
        data["url"] = full_url
        resp = await client.post(url, data=data)

    payload = resp.json() if resp.content else {}
    if resp.status_code >= 400 or "error" in payload:
        msg = payload.get("error", {}).get("message", resp.text)
        raise MetaGraphError(f"Upload ảnh thất bại: {msg}", resp.status_code, payload)
    return payload


async def publish_post_to_facebook(page: dict[str, Any], post: dict[str, Any]) -> dict[str, Any]:
    """Publish text, single-photo, or multi-photo album to Facebook Page via official Graph API."""
    if _should_dry_run(page):
        fake_id = f"{page.get('fb_page_id', 'demo')}_{random.randint(100000000, 999999999)}"
        return {
            "dry_run": True,
            "fb_post_id": fake_id,
            "permalink_url": f"https://facebook.com/{fake_id}",
            "http_status": 200,
            "raw": {"id": fake_id, "simulated": True},
        }

    token = _get_token(page)
    fb_page_id = page["fb_page_id"]
    media_list = post.get("media") or []
    caption = post.get("caption") or ""

    async with httpx.AsyncClient(timeout=45.0) as client:
        if len(media_list) == 0:
            resp = await client.post(
                _graph_url(f"{fb_page_id}/feed"),
                data={"message": caption, "access_token": token},
            )
            payload = resp.json() if resp.content else {}
            if resp.status_code >= 400 or "error" in payload:
                msg = payload.get("error", {}).get("message", resp.text)
                raise MetaGraphError(f"Đăng bài text thất bại: {msg}", resp.status_code, payload)
            fb_post_id = payload.get("id", "")
        elif len(media_list) == 1:
            asset = media_list[0]
            payload = await _upload_single_photo(
                client,
                page,
                fb_page_id,
                token,
                asset,
                use_processed=bool(asset.get("use_processed", 1)),
                published=True,
                caption=caption,
            )
            fb_post_id = payload.get("post_id") or payload.get("id", "")
        else:
            # Multi-photo album: upload each unpublished photo first, then attach to feed post
            attached: list[str] = []
            for asset in media_list[:10]:
                up = await _upload_single_photo(
                    client,
                    page,
                    fb_page_id,
                    token,
                    asset,
                    use_processed=bool(asset.get("use_processed", 1)),
                    published=False,
                )
                if up.get("id"):
                    attached.append(up["id"])

            form_data: dict[str, Any] = {
                "message": caption,
                "access_token": token,
            }
            for idx, mid in enumerate(attached):
                form_data[f"attached_media[{idx}]"] = f'{{"media_fbid":"{mid}"}}'

            resp = await client.post(_graph_url(f"{fb_page_id}/feed"), data=form_data)
            payload = resp.json() if resp.content else {}
            if resp.status_code >= 400 or "error" in payload:
                msg = payload.get("error", {}).get("message", resp.text)
                raise MetaGraphError(f"Đăng bài album thất bại: {msg}", resp.status_code, payload)
            fb_post_id = payload.get("id", "")

        permalink = f"https://facebook.com/{fb_post_id}"
        try:
            p_resp = await client.get(
                _graph_url(fb_post_id),
                params={"fields": "permalink_url", "access_token": token},
            )
            if p_resp.status_code == 200:
                permalink = p_resp.json().get("permalink_url") or permalink
        except Exception:
            pass

        return {
            "dry_run": False,
            "fb_post_id": fb_post_id,
            "permalink_url": permalink,
            "http_status": 200,
            "raw": payload,
        }


async def publish_first_comment(
    page: dict[str, Any], fb_post_id: str, comment_text: str
) -> dict[str, Any]:
    if not comment_text.strip():
        return {"skipped": True}

    if _should_dry_run(page):
        cid = f"{fb_post_id}_cmt_{random.randint(1000, 9999)}"
        return {
            "dry_run": True,
            "fb_comment_id": cid,
            "http_status": 200,
            "raw": {"id": cid, "simulated": True},
        }

    token = _get_token(page)
    async with httpx.AsyncClient(timeout=25.0) as client:
        resp = await client.post(
            _graph_url(f"{fb_post_id}/comments"),
            data={"message": comment_text.strip(), "access_token": token},
        )
        payload = resp.json() if resp.content else {}
        if resp.status_code >= 400 or "error" in payload:
            msg = payload.get("error", {}).get("message", resp.text)
            raise MetaGraphError(f"Đăng First Comment thất bại: {msg}", resp.status_code, payload)
        return {
            "dry_run": False,
            "fb_comment_id": payload.get("id", ""),
            "http_status": resp.status_code,
            "raw": payload,
        }


async def fetch_post_insights_from_meta(
    page: dict[str, Any], fb_post_id: str
) -> dict[str, Any]:
    if _should_dry_run(page):
        reach = random.randint(750, 2400)
        reactions = random.randint(25, 130)
        comments = random.randint(4, 24)
        shares = random.randint(1, 12)
        clicks = random.randint(18, 85)
        eng_rate = round((reactions + comments * 2 + shares * 3) / max(1, reach), 4)
        return {
            "dry_run": True,
            "reach": reach,
            "impressions": int(reach * 1.2),
            "reactions_total": reactions,
            "comments_count": comments,
            "shares_count": shares,
            "clicks_count": clicks,
            "negative_feedback": 0,
            "engagement_rate": eng_rate,
        }

    token = _get_token(page)
    async with httpx.AsyncClient(timeout=25.0) as client:
        post_resp = await client.get(
            _graph_url(fb_post_id),
            params={
                "fields": "shares,reactions.summary(true),comments.summary(true)",
                "access_token": token,
            },
        )
        p_data = post_resp.json() if post_resp.status_code == 200 else {}
        reactions = p_data.get("reactions", {}).get("summary", {}).get("total_count", 0)
        comments = p_data.get("comments", {}).get("summary", {}).get("total_count", 0)
        shares = p_data.get("shares", {}).get("count", 0)

        ins_resp = await client.get(
            _graph_url(f"{fb_post_id}/insights"),
            params={
                "metric": "post_impressions_unique,post_impressions,post_clicks,post_negative_feedback",
                "access_token": token,
            },
        )
        metrics: dict[str, int] = {}
        if ins_resp.status_code == 200:
            for item in ins_resp.json().get("data", []):
                vals = item.get("values") or []
                if vals:
                    v = vals[0].get("value", 0)
                    metrics[item["name"]] = int(v) if isinstance(v, (int, float)) else 0

        reach = metrics.get("post_impressions_unique", 0)
        impressions = metrics.get("post_impressions", reach)
        clicks = metrics.get("post_clicks", 0)
        neg = metrics.get("post_negative_feedback", 0)
        eng_rate = round((reactions + comments * 2 + shares * 3) / max(1, reach), 4) if reach else 0.0

        return {
            "dry_run": False,
            "reach": reach,
            "impressions": impressions,
            "reactions_total": reactions,
            "comments_count": comments,
            "shares_count": shares,
            "clicks_count": clicks,
            "negative_feedback": neg,
            "engagement_rate": eng_rate,
        }
