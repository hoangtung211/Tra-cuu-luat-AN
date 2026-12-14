import json
from contextlib import asynccontextmanager
from typing import Any, Optional

from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.auth import (
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    auth_is_enabled,
    create_session_token,
    get_current_user,
    verify_credentials,
    verify_cron_secret,
)
from app.config import BASE_DIR, settings
from app.db import (
    get_conn,
    get_post,
    get_primary_context,
    init_db,
    is_postgres,
    list_media,
    list_notifications,
    list_posts,
    mark_notifications_read,
    new_uuid,
    now_iso,
)
from app.models import (
    BrandProfileUpdate,
    GenerateDraftRequest,
    GoogleDriveSyncRequest,
    PageSettingsUpdate,
    PolicyCheckRequest,
    PolicyRuleCreate,
    PostApproveRequest,
    PostRegenerateRequest,
    PostRejectRequest,
    PostUpdateRequest,
    ProductCreate,
    VoiceSampleCreate,
    WeeklyPlanRequest,
)
from app.security import encrypt_secret, mask_secret
from app.services.ai_writer import embed_text, regenerate_post_draft
from app.services.gdrive_service import (
    backup_file_to_gdrive,
    extract_folder_id,
    sync_images_from_gdrive,
    test_gdrive_connection,
)
from app.services.media_service import ensure_local_media_path, save_uploaded_media
from app.services.meta_client import verify_page_connection
from app.services.notify_service import notify_user, send_test_email
from app.services.policy_engine import apply_safe_autofix, evaluate_post, extract_hook
from app.services.scheduler import (
    create_draft_post,
    execute_publish_post,
    generate_weekly_batch,
    run_due_publish_tick,
    start_scheduler,
    stop_scheduler,
    sync_insights_for_published_posts,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    start_scheduler()
    yield
    await stop_scheduler()


app = FastAPI(
    title="Yến Sào FB Marketing Studio",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def require_login_middleware(request: Request, call_next):
    path = request.url.path
    public_prefixes = ("/api/health", "/api/auth/", "/api/cron/")
    if path.startswith("/api/") and not path.startswith(public_prefixes):
        if auth_is_enabled() and not get_current_user(request):
            return JSONResponse(
                status_code=401,
                content={"detail": "Vui lòng đăng nhập để sử dụng Yến Sào Studio."},
            )
    return await call_next(request)


STATIC_DIR = BASE_DIR / "static"
STATIC_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/uploads", StaticFiles(directory=str(settings.UPLOADS_DIR)), name="uploads")


class LoginRequest(BaseModel):
    username: str
    password: str


@app.get("/", include_in_schema=False)
async def serve_index():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "db_engine": "postgresql" if is_postgres() else "sqlite",
        "auth_enabled": auth_is_enabled(),
        "time": now_iso(),
    }


@app.get("/api/auth/status")
async def auth_status(request: Request):
    user = get_current_user(request)
    return {
        "auth_enabled": auth_is_enabled(),
        "authenticated": bool(user),
        "username": user,
    }


@app.post("/api/auth/login")
async def auth_login(payload: LoginRequest, response: Response):
    if not verify_credentials(payload.username, payload.password):
        raise HTTPException(status_code=401, detail="Sai tên đăng nhập hoặc mật khẩu.")
    token = create_session_token(payload.username.strip() or settings.ADMIN_USERNAME)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=settings.SESSION_COOKIE_SECURE,
        path="/",
    )
    return {"ok": True, "username": payload.username.strip() or settings.ADMIN_USERNAME}


@app.post("/api/auth/logout")
async def auth_logout(response: Response):
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"ok": True}


@app.api_route("/api/cron/tick", methods=["GET", "POST"])
async def cron_tick(request: Request, secret: Optional[str] = None):
    """24/7 Cloud Cron hook (call every 5 minutes from cron-job.org to keep free Render awake & publish on time)."""
    if not verify_cron_secret(request, query_secret=secret):
        raise HTTPException(status_code=401, detail="Sai mã bảo mật CRON_SECRET.")
    return await run_due_publish_tick()


@app.get("/api/media/{media_id}/image")
async def serve_media_with_drive_recovery(media_id: str, processed: bool = True):
    """Serve local cached image or auto-recover seamlessly from Google Drive after cloud restarts."""
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM media_assets WHERE id = ?", (media_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy ảnh.")
    ctx = get_primary_context()
    path = await ensure_local_media_path(ctx["page"], dict(row), use_processed=processed)
    if not path or not path.exists():
        raise HTTPException(status_code=404, detail="File ảnh chưa có sẵn trên máy chủ.")
    return FileResponse(str(path))


@app.get("/api/bootstrap")
async def bootstrap():
    ctx = get_primary_context()
    page = dict(ctx["page"])
    raw_token = page.pop("access_token_encrypted", "")
    raw_smtp_pass = page.pop("smtp_password_encrypted", "")
    raw_drive_key = page.pop("gdrive_api_key_encrypted", "")
    raw_drive_sa = page.pop("gdrive_service_account_encrypted", "")
    page.pop("telegram_bot_token_encrypted", None)

    page["access_token_masked"] = mask_secret(raw_token)
    page["has_meta_token"] = bool(raw_token and raw_token != "DEMO_TOKEN_NOT_SET")
    page["has_smtp_password"] = bool(raw_smtp_pass)
    page["has_gdrive_api_key"] = bool(raw_drive_key)
    page["has_gdrive_service_account"] = bool(raw_drive_sa)

    with get_conn() as conn:
        counts_rows = conn.execute(
            "SELECT status, COUNT(*) AS c FROM posts GROUP BY status"
        ).fetchall()
        status_counts = {r["status"]: r["c"] for r in counts_rows}
        media_count = conn.execute(
            "SELECT COUNT(*) AS c FROM media_assets WHERE status = 'active'"
        ).fetchone()["c"]
        unread_notifs = conn.execute(
            "SELECT COUNT(*) AS c FROM notifications WHERE is_read = 0"
        ).fetchone()["c"]

    notifications = list_notifications(limit=20)
    email_configured = bool(
        page.get("smtp_user") and page["has_smtp_password"] and page.get("notify_email_to")
    )
    gdrive_configured = bool(
        page.get("gdrive_folder_id")
        and (page["has_gdrive_api_key"] or page["has_gdrive_service_account"])
    )

    return {
        "page": page,
        "brand": ctx["brand"],
        "pillars": ctx["pillars"],
        "products": ctx["products"],
        "rules": ctx["rules"],
        "voices": ctx["voices"],
        "notifications": notifications,
        "stats": {
            "pending_approval": status_counts.get("pending_approval", 0),
            "scheduled": status_counts.get("scheduled", 0),
            "published": status_counts.get("published", 0),
            "failed": status_counts.get("failed", 0),
            "media_count": media_count,
            "unread_notifications": unread_notifs,
        },
        "runtime": {
            "gemini_configured": bool(settings.GEMINI_API_KEY),
            "gemini_model": settings.GEMINI_MODEL,
            "dry_run_mode": page["dry_run_mode"],
            "meta_connected": page["has_meta_token"] and not page["dry_run_mode"],
            "email_configured": email_configured,
            "gdrive_configured": gdrive_configured,
            "db_engine": "postgresql" if is_postgres() else "sqlite",
            "auth_enabled": auth_is_enabled(),
        },
    }


# ---------------------------------------------------------------------------
# Notifications (Web + Email)
# ---------------------------------------------------------------------------

@app.get("/api/notifications")
async def get_notifications():
    items = list_notifications(limit=30)
    unread = sum(1 for i in items if not i["is_read"])
    return {"items": items, "unread": unread}


@app.post("/api/notifications/read")
async def mark_read(notification_id: Optional[str] = None):
    mark_notifications_read(notification_id=notification_id)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Settings, Meta Graph API, Email SMTP & Google Drive
# ---------------------------------------------------------------------------

@app.put("/api/settings/page")
async def update_page_settings(payload: PageSettingsUpdate):
    ctx = get_primary_context()
    page = ctx["page"]
    updates: dict[str, Any] = {"updated_at": now_iso()}

    if payload.fb_page_id is not None:
        updates["fb_page_id"] = payload.fb_page_id.strip() or page["fb_page_id"]
    if payload.page_name is not None:
        updates["page_name"] = payload.page_name.strip() or page["page_name"]
    if payload.access_token is not None and payload.access_token.strip():
        updates["access_token_encrypted"] = encrypt_secret(payload.access_token.strip())
    if payload.posts_per_week is not None:
        updates["posts_per_week"] = payload.posts_per_week
    if payload.preferred_time_slots is not None:
        updates["preferred_time_slots"] = json.dumps(payload.preferred_time_slots)
    if payload.schedule_jitter_minutes is not None:
        updates["schedule_jitter_minutes"] = payload.schedule_jitter_minutes
    if payload.auto_first_comment is not None:
        updates["auto_first_comment"] = 1 if payload.auto_first_comment else 0
    if payload.dry_run_mode is not None:
        updates["dry_run_mode"] = 1 if payload.dry_run_mode else 0

    # Gmail SMTP
    if payload.smtp_host is not None:
        updates["smtp_host"] = payload.smtp_host.strip() or "smtp.gmail.com"
    if payload.smtp_port is not None:
        updates["smtp_port"] = payload.smtp_port
    if payload.smtp_user is not None:
        updates["smtp_user"] = payload.smtp_user.strip()
    if payload.smtp_password is not None and payload.smtp_password.strip():
        updates["smtp_password_encrypted"] = encrypt_secret(payload.smtp_password.strip())
    if payload.notify_email_to is not None:
        updates["notify_email_to"] = payload.notify_email_to.strip()
    if payload.email_notifications_enabled is not None:
        updates["email_notifications_enabled"] = 1 if payload.email_notifications_enabled else 0

    # Google Drive Media Storage & Sync
    if payload.gdrive_folder_id is not None:
        updates["gdrive_folder_id"] = extract_folder_id(payload.gdrive_folder_id)
    if payload.gdrive_api_key is not None and payload.gdrive_api_key.strip():
        updates["gdrive_api_key_encrypted"] = encrypt_secret(payload.gdrive_api_key.strip())
    if payload.gdrive_service_account_json is not None and payload.gdrive_service_account_json.strip():
        raw_sa = payload.gdrive_service_account_json.strip()
        try:
            json.loads(raw_sa)
        except json.JSONDecodeError:
            raise HTTPException(status_code=400, detail="Service Account JSON không hợp lệ.")
        updates["gdrive_service_account_encrypted"] = encrypt_secret(raw_sa)
    if payload.gdrive_auto_backup is not None:
        updates["gdrive_auto_backup"] = 1 if payload.gdrive_auto_backup else 0

    set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
    try:
        with get_conn() as conn:
            conn.execute(
                f"UPDATE fb_pages SET {set_clause} WHERE id = ?",
                [*updates.values(), page["id"]],
            )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Lỗi lưu cài đặt vào Database: {exc}")
    return await bootstrap()


@app.post("/api/settings/test-meta")
async def test_meta_connection():
    ctx = get_primary_context()
    return await verify_page_connection(ctx["page"])


@app.post("/api/settings/test-email")
async def test_email_connection():
    ctx = get_primary_context()
    return await send_test_email(ctx["page"])


@app.post("/api/settings/test-gdrive")
async def test_drive_connection():
    ctx = get_primary_context()
    return await test_gdrive_connection(ctx["page"])


# ---------------------------------------------------------------------------
# Brand Brain, Products, Voice Samples, Policy Rules
# ---------------------------------------------------------------------------

@app.put("/api/brand")
async def update_brand_profile(payload: BrandProfileUpdate):
    ctx = get_primary_context()
    brand = ctx["brand"]
    updates: dict[str, Any] = {"updated_at": now_iso()}

    for field in (
        "brand_name",
        "target_audience",
        "voice_description",
        "self_pronouns",
        "customer_pronouns",
        "emoji_policy",
        "default_first_comment_template",
    ):
        val = getattr(payload, field)
        if val is not None:
            updates[field] = val

    if payload.preferred_phrases is not None:
        updates["preferred_phrases"] = json.dumps(payload.preferred_phrases, ensure_ascii=False)
    if payload.banned_ai_phrases is not None:
        updates["banned_ai_phrases"] = json.dumps(payload.banned_ai_phrases, ensure_ascii=False)

    set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
    with get_conn() as conn:
        conn.execute(
            f"UPDATE brand_profiles SET {set_clause} WHERE id = ?",
            [*updates.values(), brand["id"]],
        )
    return {"ok": True, "brand": get_primary_context()["brand"]}


@app.post("/api/products")
async def create_product(payload: ProductCreate):
    ctx = get_primary_context()
    brand = ctx["brand"]
    prod_id = new_uuid()
    try:
        with get_conn() as conn:
            conn.execute(
                """
                INSERT INTO products (
                    id, brand_id, code, name, category, is_flagship, specs,
                    selling_points, usage_notes, price_range, is_active, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
                """,
                (
                    prod_id,
                    brand["id"],
                    payload.code.strip().lower().replace(" ", "_"),
                    payload.name.strip(),
                    payload.category,
                    1 if payload.is_flagship else 0,
                    json.dumps(payload.specs, ensure_ascii=False),
                    json.dumps(payload.selling_points, ensure_ascii=False),
                    payload.usage_notes,
                    payload.price_range,
                    now_iso(),
                ),
            )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Không thể thêm sản phẩm (mã bị trùng?): {exc}")
    return {"ok": True, "id": prod_id}


@app.delete("/api/products/{product_id}")
async def delete_product(product_id: str):
    with get_conn() as conn:
        conn.execute("UPDATE products SET is_active = 0 WHERE id = ?", (product_id,))
    return {"ok": True}


@app.post("/api/voices")
async def add_voice_sample(payload: VoiceSampleCreate):
    ctx = get_primary_context()
    brand = ctx["brand"]
    vid = new_uuid()
    emb = embed_text(payload.content)
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO voice_samples (
                id, brand_id, title, content, source_type, pillar_hint,
                embedding, is_active, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (
                vid,
                brand["id"],
                payload.title.strip(),
                payload.content.strip(),
                payload.source_type,
                payload.pillar_hint,
                json.dumps(emb),
                now_iso(),
            ),
        )
    return {"ok": True, "id": vid}


@app.delete("/api/voices/{voice_id}")
async def delete_voice_sample(voice_id: str):
    with get_conn() as conn:
        conn.execute("UPDATE voice_samples SET is_active = 0 WHERE id = ?", (voice_id,))
    return {"ok": True}


@app.post("/api/policy/rules")
async def add_policy_rule(payload: PolicyRuleCreate):
    ctx = get_primary_context()
    rid = new_uuid()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO policy_rules (
                id, brand_id, rule_type, pattern, severity, reason, safe_alternative, is_active
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                rid,
                ctx["brand"]["id"],
                payload.rule_type,
                payload.pattern.strip(),
                payload.severity,
                payload.reason.strip(),
                payload.safe_alternative.strip(),
            ),
        )
    return {"ok": True, "id": rid}


@app.delete("/api/policy/rules/{rule_id}")
async def delete_policy_rule(rule_id: str):
    with get_conn() as conn:
        conn.execute("UPDATE policy_rules SET is_active = 0 WHERE id = ?", (rule_id,))
    return {"ok": True}


@app.post("/api/policy/check")
async def live_policy_check(payload: PolicyCheckRequest):
    ctx = get_primary_context()
    return evaluate_post(payload.caption, payload.first_comment, ctx["rules"], ctx["brand"])


# ---------------------------------------------------------------------------
# Media Hub
# ---------------------------------------------------------------------------

@app.get("/api/media")
async def get_media_list(source_type: Optional[str] = None, product_code: Optional[str] = None):
    return {"items": list_media(source_type=source_type, product_code=product_code)}


@app.post("/api/media/upload")
async def upload_media(
    file: UploadFile = File(...),
    source_type: str = Form("original"),
    source_note: str = Form(""),
    product_codes: str = Form(""),
    tags: str = Form(""),
    add_watermark: bool = Form(False),
):
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="File rỗng.")
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Ảnh vượt quá giới hạn 15MB.")

    p_codes = [c.strip() for c in product_codes.split(",") if c.strip()]
    tag_list = [t.strip() for t in tags.split(",") if t.strip()]

    ctx = get_primary_context()
    gdrive_fid = await backup_file_to_gdrive(
        ctx["page"], data, file.filename or "upload.jpg", file.content_type or "image/jpeg"
    )

    result = save_uploaded_media(
        filename=file.filename or "upload.jpg",
        file_bytes=data,
        content_type=file.content_type or "image/jpeg",
        source_type=source_type,
        source_note=source_note,
        product_codes=p_codes,
        tags=tag_list,
        add_watermark=add_watermark,
        gdrive_file_id=gdrive_fid or "",
    )
    result["backed_up_to_gdrive"] = bool(gdrive_fid)
    return result


@app.post("/api/media/sync-gdrive")
async def sync_media_from_drive(payload: GoogleDriveSyncRequest):
    ctx = get_primary_context()
    page = ctx["page"]
    try:
        res = await sync_images_from_gdrive(
            page=page,
            folder_id_or_url=payload.folder_id_or_url,
            source_type=payload.source_type,
            product_codes=payload.product_codes,
            add_watermark=payload.add_watermark,
            max_files=payload.max_files,
        )
        if res["imported"] > 0:
            await notify_user(
                page,
                title=f"Đã đồng bộ {res['imported']} ảnh mới từ Google Drive",
                message=res["message"],
                level="success",
            )
        return res
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Lỗi đồng bộ Google Drive: {exc}")


@app.delete("/api/media/{media_id}")
async def archive_media(media_id: str):
    with get_conn() as conn:
        conn.execute("UPDATE media_assets SET status = 'archived' WHERE id = ?", (media_id,))
    return {"ok": True}


# ---------------------------------------------------------------------------
# Posts, AI Generation, Approval Queue & Publishing
# ---------------------------------------------------------------------------

@app.get("/api/posts")
async def get_posts_list(status: Optional[str] = None):
    return {"items": list_posts(status=status)}


@app.post("/api/posts/generate")
async def generate_single_post(payload: GenerateDraftRequest):
    post = create_draft_post(
        pillar_slug=payload.pillar_slug,
        product_id=payload.product_id,
        custom_topic=payload.custom_topic,
        extra_notes=payload.extra_notes,
        scheduled_at=payload.scheduled_at,
    )
    return {"ok": True, "post": post}


@app.post("/api/posts/weekly-batch")
async def generate_weekly_plan(payload: WeeklyPlanRequest):
    posts = await generate_weekly_batch(count=payload.count, start_date=payload.start_date)
    return {"ok": True, "count": len(posts), "posts": posts}


@app.put("/api/posts/{post_id}")
async def update_post(post_id: str, payload: PostUpdateRequest):
    existing = get_post(post_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài viết.")

    ctx = get_primary_context()
    caption = payload.caption if payload.caption is not None else existing["caption"]
    first_comment = (
        payload.first_comment if payload.first_comment is not None else existing["first_comment"]
    )
    topic = payload.topic if payload.topic is not None else existing["topic"]
    scheduled_at = (
        payload.scheduled_at if payload.scheduled_at is not None else existing["scheduled_at"]
    )

    policy_res = evaluate_post(caption, first_comment, ctx["rules"], ctx["brand"])

    with get_conn() as conn:
        conn.execute(
            """
            UPDATE posts
            SET topic = ?, hook_text = ?, caption = ?, first_comment = ?,
                scheduled_at = ?, policy_status = ?, policy_findings = ?,
                naturalness_score = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                topic,
                extract_hook(caption),
                caption,
                first_comment,
                scheduled_at,
                policy_res["policy_status"],
                json.dumps(policy_res["findings"], ensure_ascii=False),
                policy_res["naturalness_score"],
                now_iso(),
                post_id,
            ),
        )
        if payload.media_ids is not None:
            conn.execute("DELETE FROM post_media WHERE post_id = ?", (post_id,))
            for idx, mid in enumerate(payload.media_ids):
                conn.execute(
                    """
                    INSERT OR IGNORE INTO post_media (post_id, media_id, sort_order, use_processed)
                    VALUES (?, ?, ?, 1)
                    """,
                    (post_id, mid, idx),
                )

    return {"ok": True, "post": get_post(post_id)}


@app.post("/api/posts/{post_id}/autofix")
async def autofix_post(post_id: str):
    existing = get_post(post_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài viết.")
    ctx = get_primary_context()
    fixed_caption, fixed_comment = apply_safe_autofix(
        existing["caption"], existing["first_comment"], ctx["rules"], ctx["brand"]
    )
    policy_res = evaluate_post(fixed_caption, fixed_comment, ctx["rules"], ctx["brand"])
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE posts
            SET caption = ?, hook_text = ?, first_comment = ?,
                policy_status = ?, policy_findings = ?, naturalness_score = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                fixed_caption,
                extract_hook(fixed_caption),
                fixed_comment,
                policy_res["policy_status"],
                json.dumps(policy_res["findings"], ensure_ascii=False),
                policy_res["naturalness_score"],
                now_iso(),
                post_id,
            ),
        )
    return {"ok": True, "post": get_post(post_id)}


@app.post("/api/posts/{post_id}/regenerate")
async def regenerate_post(post_id: str, payload: PostRegenerateRequest):
    existing = get_post(post_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài viết.")
    ctx = get_primary_context()
    res = regenerate_post_draft(ctx, existing, payload.instruction)
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE posts
            SET topic = ?, hook_text = ?, caption = ?, first_comment = ?,
                policy_status = ?, policy_findings = ?, naturalness_score = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                res["topic"],
                res["hook_text"],
                res["caption"],
                res["first_comment"],
                res["policy_status"],
                json.dumps(res["policy_findings"], ensure_ascii=False),
                res["naturalness_score"],
                now_iso(),
                post_id,
            ),
        )
    return {"ok": True, "used_gemini": res["used_gemini"], "post": get_post(post_id)}


@app.post("/api/posts/{post_id}/approve")
async def approve_post(post_id: str, payload: PostApproveRequest):
    existing = get_post(post_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài viết.")

    ctx = get_primary_context()
    caption = payload.caption if payload.caption is not None else existing["caption"]
    first_comment = (
        payload.first_comment if payload.first_comment is not None else existing["first_comment"]
    )
    scheduled_at = payload.scheduled_at or existing["scheduled_at"] or now_iso()

    policy_res = evaluate_post(caption, first_comment, ctx["rules"], ctx["brand"])
    if policy_res["policy_status"] == "fail":
        raise HTTPException(
            status_code=400,
            detail="Bài viết đang chứa từ vi phạm chính sách Y tế Facebook (mức Chặn). Hãy bấm 'Sửa an toàn tự động' hoặc chỉnh lại trước khi duyệt.",
        )

    ts = now_iso()
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE posts
            SET caption = ?, hook_text = ?, first_comment = ?,
                policy_status = ?, policy_findings = ?, naturalness_score = ?,
                status = 'scheduled', scheduled_at = ?, approved_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                caption,
                extract_hook(caption),
                first_comment,
                policy_res["policy_status"],
                json.dumps(policy_res["findings"], ensure_ascii=False),
                policy_res["naturalness_score"],
                scheduled_at,
                ts,
                ts,
                post_id,
            ),
        )
        if payload.media_ids is not None:
            conn.execute("DELETE FROM post_media WHERE post_id = ?", (post_id,))
            for idx, mid in enumerate(payload.media_ids):
                conn.execute(
                    """
                    INSERT OR IGNORE INTO post_media (post_id, media_id, sort_order, use_processed)
                    VALUES (?, ?, ?, 1)
                    """,
                    (post_id, mid, idx),
                )

    return {"ok": True, "post": get_post(post_id)}


@app.post("/api/posts/{post_id}/reject")
async def reject_post(post_id: str, payload: PostRejectRequest):
    existing = get_post(post_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài viết.")
    with get_conn() as conn:
        conn.execute(
            "UPDATE posts SET status = 'rejected', rejected_reason = ?, updated_at = ? WHERE id = ?",
            (payload.reason.strip(), now_iso(), post_id),
        )
    return {"ok": True}


@app.post("/api/posts/{post_id}/publish-now")
async def publish_now(post_id: str):
    try:
        updated = await execute_publish_post(post_id, force_now=True)
        return {"ok": True, "post": updated}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Đăng bài thất bại: {exc}")


@app.post("/api/posts/{post_id}/promote-voice")
async def promote_post_to_voice_sample(post_id: str):
    post = get_post(post_id)
    if not post:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài viết.")
    ctx = get_primary_context()
    vid = new_uuid()
    emb = embed_text(post["caption"])
    score = 90.0
    if post.get("latest_insight") and post["latest_insight"].get("engagement_rate"):
        score = min(100.0, round(float(post["latest_insight"]["engagement_rate"]) * 1000, 1))
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO voice_samples (
                id, brand_id, title, content, source_type, pillar_hint,
                performance_score, embedding, is_active, created_at
            ) VALUES (?, ?, ?, ?, 'winning_post', ?, ?, ?, 1, ?)
            """,
            (
                vid,
                ctx["brand"]["id"],
                post["topic"],
                post["caption"],
                post.get("pillar_slug") or "kien_thuc",
                score,
                json.dumps(emb),
                now_iso(),
            ),
        )
    return {"ok": True, "voice_id": vid}


# ---------------------------------------------------------------------------
# Insights & Logs
# ---------------------------------------------------------------------------

@app.post("/api/insights/sync")
async def sync_insights():
    count = await sync_insights_for_published_posts()
    return {"ok": True, "synced_posts": count}


@app.get("/api/insights/summary")
async def insights_summary():
    published = list_posts(status="published")
    total_reach = 0
    total_reactions = 0
    total_comments = 0
    total_shares = 0
    win_count = 0
    flop_count = 0
    er_list: list[float] = []

    for p in published:
        ins = p.get("latest_insight")
        if ins:
            total_reach += int(ins.get("reach") or 0)
            total_reactions += int(ins.get("reactions_total") or 0)
            total_comments += int(ins.get("comments_count") or 0)
            total_shares += int(ins.get("shares_count") or 0)
            if ins.get("engagement_rate"):
                er_list.append(float(ins["engagement_rate"]))
            if ins.get("performance_label") == "win":
                win_count += 1
            elif ins.get("performance_label") == "flop":
                flop_count += 1

    with get_conn() as conn:
        logs = [
            dict(r)
            for r in conn.execute(
                """
                SELECT l.*, p.topic
                FROM publish_jobs_log l
                LEFT JOIN posts p ON p.id = l.post_id
                ORDER BY l.created_at DESC
                LIMIT 20
                """
            ).fetchall()
        ]

    avg_er = round(sum(er_list) / len(er_list), 4) if er_list else 0.0
    return {
        "kpis": {
            "published_count": len(published),
            "total_reach": total_reach,
            "total_interactions": total_reactions + total_comments + total_shares,
            "avg_engagement_rate": avg_er,
            "win_count": win_count,
            "flop_count": flop_count,
        },
        "posts": published,
        "logs": logs,
    }
