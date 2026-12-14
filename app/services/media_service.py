import hashlib
import io
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from PIL import Image, ImageDraw, ImageFont, ImageOps

from app.config import settings
from app.db import (
    cosine_similarity,
    get_conn,
    get_primary_context,
    list_media,
    new_uuid,
    now_iso,
)
from app.services.ai_writer import analyze_image_with_vision, embed_text


def _process_image_to_fb_4_5(
    image_bytes: bytes,
    dest_path: Path,
    watermark_text: str = "",
) -> tuple[int, int]:
    """Crop/resize image to 1080x1350 (4:5 optimal Facebook mobile feed ratio) with subtle watermark."""
    img = Image.open(io.BytesIO(image_bytes))
    img = ImageOps.exif_transpose(img)
    orig_w, orig_h = img.size

    if img.mode not in ("RGB", "RGBA"):
        img = img.convert("RGB")

    target_w, target_h = 1080, 1350
    fitted = ImageOps.fit(img.convert("RGBA"), (target_w, target_h), method=Image.Resampling.LANCZOS)

    if watermark_text:
        overlay = Image.new("RGBA", fitted.size, (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)
        font = ImageFont.load_default()
        label = f" {watermark_text} "
        bbox = draw.textbbox((0, 0), label, font=font)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        pad_x, pad_y = 14, 8
        x2 = target_w - 24
        y2 = target_h - 24
        x1 = max(24, x2 - tw - pad_x * 2)
        y1 = max(24, y2 - th - pad_y * 2)
        draw.rounded_rectangle([x1, y1, x2, y2], radius=8, fill=(44, 34, 30, 115))
        draw.text((x1 + pad_x, y1 + pad_y), label, fill=(255, 248, 236, 220), font=font)
        fitted = Image.alpha_composite(fitted, overlay)

    fitted.convert("RGB").save(dest_path, format="JPEG", quality=90, optimize=True)
    return orig_w, orig_h


def save_uploaded_media(
    filename: str,
    file_bytes: bytes,
    content_type: str,
    source_type: str = "original",
    source_note: str = "",
    product_codes: Optional[list[str]] = None,
    tags: Optional[list[str]] = None,
    add_watermark: bool = False,
    gdrive_file_id: str = "",
) -> dict[str, Any]:
    ctx = get_primary_context()
    brand = ctx["brand"]
    products = ctx["products"]

    file_hash = hashlib.sha256(file_bytes).hexdigest()
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM media_assets WHERE file_hash = ?", (file_hash,)
        ).fetchone()
        if existing:
            return {
                "duplicate": True,
                "id": existing["id"],
                "public_url": existing["public_url"],
                "processed_url": existing["processed_url"],
                "message": "Ảnh này đã tồn tại trong Kho Media (đã chặn tải trùng).",
            }

    ext = Path(filename or "photo.jpg").suffix.lower()
    if ext not in (".jpg", ".jpeg", ".png", ".webp"):
        ext = ".jpg"

    asset_id = new_uuid()
    orig_name = f"{asset_id}{ext}"
    proc_name = f"{asset_id}_4x5.jpg"
    orig_path = settings.UPLOADS_DIR / orig_name
    proc_path = settings.PROCESSED_DIR / proc_name

    orig_path.write_bytes(file_bytes)

    watermark = brand["brand_name"] if (add_watermark or source_type == "web_sourced") else ""
    try:
        width, height = _process_image_to_fb_4_5(file_bytes, proc_path, watermark_text=watermark)
        processed_url = f"/uploads/processed/{proc_name}"
    except Exception:
        width, height = 0, 0
        processed_url = f"/uploads/{orig_name}"

    public_url = f"/uploads/{orig_name}"

    # Run AI Vision tagging when Gemini key is available
    vision = analyze_image_with_vision(file_bytes, content_type or "image/jpeg", products)

    merged_products = sorted(set((product_codes or []) + vision.get("product_codes", [])))
    merged_tags = sorted(set((tags or []) + vision.get("tags", [])))
    ai_desc = vision.get("ai_description") or ""
    emb = embed_text(f"{ai_desc} {' '.join(merged_tags)} {' '.join(merged_products)}")

    ts = now_iso()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO media_assets (
                id, brand_id, storage_key, public_url, processed_url, gdrive_file_id, file_hash,
                media_type, source_type, source_note, width, height,
                product_codes, tags, ai_description, embedding,
                usage_count, cooldown_days, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'image', ?, ?, ?, ?, ?, ?, ?, ?, 0, 45, 'active', ?)
            """,
            (
                asset_id,
                brand["id"],
                orig_name,
                public_url,
                processed_url,
                gdrive_file_id or "",
                file_hash,
                source_type if source_type in ("original", "web_sourced") else "original",
                source_note or "",
                width,
                height,
                json.dumps(merged_products, ensure_ascii=False),
                json.dumps(merged_tags, ensure_ascii=False),
                ai_desc,
                json.dumps(emb),
                ts,
            ),
        )

    return {
        "duplicate": False,
        "id": asset_id,
        "public_url": public_url,
        "processed_url": processed_url,
        "gdrive_file_id": gdrive_file_id or "",
        "source_type": source_type,
        "width": width,
        "height": height,
        "product_codes": merged_products,
        "tags": merged_tags,
        "ai_description": ai_desc,
    }


def match_media_for_post(
    product_code: Optional[str],
    keywords: list[str],
    topic: str,
    limit: int = 2,
) -> list[dict[str, Any]]:
    """Select best matching photos: strictly prioritize original photos, honor 45-day cooldown & low usage."""
    assets = list_media()
    if not assets:
        return []

    now = datetime.now(timezone.utc)
    query_text = f"{topic} {' '.join(keywords)} {product_code or ''}".lower()
    query_vec = embed_text(query_text)
    kw_set = {k.lower() for k in keywords if k}

    scored: list[tuple[float, dict[str, Any]]] = []
    for a in assets:
        score = 0.0

        # 1. Strongly prefer self-taken original photos over web-sourced images
        if a.get("source_type") == "original":
            score += 3.0
        else:
            score += 0.5

        # 2. Enforce cooldown penalty so we don't repeat the same photo too soon
        last_used_str = a.get("last_used_at")
        cooldown = int(a.get("cooldown_days") or 45)
        if last_used_str:
            try:
                last_used = datetime.fromisoformat(last_used_str.replace("Z", "+00:00"))
                if last_used.tzinfo is None:
                    last_used = last_used.replace(tzinfo=timezone.utc)
                days_since = (now - last_used).days
                if days_since < cooldown:
                    score -= 4.0  # Strong penalty inside cooldown window
                else:
                    score += 0.5
            except ValueError:
                pass
        else:
            score += 1.2  # Fresh unused photo bonus

        # 3. Prefer lower usage_count
        score -= min(2.0, float(a.get("usage_count") or 0) * 0.35)

        # 4. Product code match
        if product_code and product_code in (a.get("product_codes") or []):
            score += 2.5

        # 5. Tag & description match / vector cosine similarity
        asset_tags = {t.lower() for t in (a.get("tags") or [])}
        overlap = len(kw_set & asset_tags)
        score += overlap * 0.9

        desc_lower = (a.get("ai_description") or "").lower()
        for kw in kw_set:
            if kw in desc_lower:
                score += 0.4

        if query_vec and a.get("embedding"):
            score += cosine_similarity(query_vec, a["embedding"]) * 2.0

        scored.append((score, a))

    scored.sort(key=lambda x: x[0], reverse=True)
    return [item[1] for item in scored[:limit]]


def resolve_local_media_path(asset: dict[str, Any], use_processed: bool = True) -> Optional[Path]:
    if use_processed and asset.get("processed_url"):
        fname = Path(asset["processed_url"]).name
        p = settings.PROCESSED_DIR / fname
        if p.exists():
            return p
    if asset.get("storage_key"):
        p = settings.UPLOADS_DIR / asset["storage_key"]
        if p.exists():
            return p
    return None


async def ensure_local_media_path(
    page: dict[str, Any], asset: dict[str, Any], use_processed: bool = True
) -> Optional[Path]:
    """Return local cached media path; if missing after cloud restart, recover seamlessly from Google Drive."""
    existing = resolve_local_media_path(asset, use_processed=use_processed)
    if existing and existing.exists():
        return existing

    gdrive_fid = asset.get("gdrive_file_id") or ""
    if not gdrive_fid:
        return None

    from app.services.gdrive_service import download_gdrive_file_bytes

    raw_bytes = await download_gdrive_file_bytes(page, gdrive_fid)
    if not raw_bytes:
        return None

    orig_name = asset.get("storage_key") or f"{asset['id']}.jpg"
    orig_path = settings.UPLOADS_DIR / orig_name
    orig_path.write_bytes(raw_bytes)

    if use_processed and asset.get("processed_url"):
        proc_name = Path(asset["processed_url"]).name
        proc_path = settings.PROCESSED_DIR / proc_name
        try:
            _process_image_to_fb_4_5(raw_bytes, proc_path, watermark_text="")
            if proc_path.exists():
                return proc_path
        except Exception:
            pass
    return orig_path
