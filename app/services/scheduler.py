import asyncio
import json
import random
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from app.config import settings
from app.db import (
    VN_TZ,
    get_conn,
    get_post,
    get_primary_context,
    new_uuid,
    now_iso,
)
from app.services.ai_writer import generate_post_draft
from app.services.media_service import match_media_for_post
from app.services.meta_client import (
    MetaGraphError,
    fetch_post_insights_from_meta,
    publish_first_comment,
    publish_post_to_facebook,
)
from app.services.notify_service import notify_user

_scheduler_task: Optional[asyncio.Task] = None
_stop_event: Optional[asyncio.Event] = None


def compute_smart_slot(
    day_offset: int,
    preferred_slots: list[str],
    jitter_minutes: int = 8,
    base_date: Optional[datetime] = None,
) -> str:
    """Pick optimal VN timezone slot + random natural jitter (±N min) returned in UTC ISO."""
    now_vn = base_date or datetime.now(VN_TZ)
    slot_str = preferred_slots[day_offset % max(1, len(preferred_slots))] if preferred_slots else "20:15"
    try:
        hh, mm = [int(x) for x in slot_str.split(":")[:2]]
    except ValueError:
        hh, mm = 20, 15

    target_vn = (now_vn + timedelta(days=day_offset)).replace(
        hour=hh, minute=mm, second=0, microsecond=0
    )
    if jitter_minutes > 0:
        offset = random.randint(-jitter_minutes, jitter_minutes)
        target_vn = target_vn + timedelta(minutes=offset)

    # Ensure it's in the future
    if target_vn <= datetime.now(VN_TZ) + timedelta(minutes=5):
        target_vn = target_vn + timedelta(days=1)

    return target_vn.astimezone(timezone.utc).isoformat()


def _log_job(
    post_id: str,
    action: str,
    status: str,
    http_status: Optional[int],
    payload: dict[str, Any],
) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO publish_jobs_log (id, post_id, action, status, http_status, response_payload, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                new_uuid(),
                post_id,
                action,
                status,
                http_status,
                json.dumps(payload, ensure_ascii=False),
                now_iso(),
            ),
        )


def _pick_weighted_pillars(pillars: list[dict[str, Any]], count: int) -> list[dict[str, Any]]:
    if not pillars:
        return []
    weights = [max(1, int(p.get("weight_percent") or 10)) for p in pillars]
    chosen: list[dict[str, Any]] = []
    # Guarantee diversity by rotating pillars first when count <= len(pillars)
    pool = sorted(pillars, key=lambda p: p.get("weight_percent", 0), reverse=True)
    for i in range(count):
        if i < len(pool):
            chosen.append(pool[i])
        else:
            chosen.append(random.choices(pillars, weights=weights, k=1)[0])
    return chosen


def create_draft_post(
    pillar_slug: Optional[str] = None,
    product_id: Optional[str] = None,
    custom_topic: Optional[str] = None,
    extra_notes: Optional[str] = None,
    scheduled_at: Optional[str] = None,
    day_offset: int = 1,
) -> dict[str, Any]:
    ctx = get_primary_context()
    page = ctx["page"]
    pillars = ctx["pillars"]
    products = ctx["products"]

    pillar = next((p for p in pillars if p["slug"] == pillar_slug), None)
    if not pillar:
        pillar = _pick_weighted_pillars(pillars, 1)[0]

    product = next((p for p in products if p["id"] == product_id), None)
    if not product and products:
        flagships = [p for p in products if p.get("is_flagship")]
        product = random.choice(flagships or products)

    draft = generate_post_draft(
        ctx=ctx,
        pillar=pillar,
        product=product,
        custom_topic=custom_topic,
        extra_notes=extra_notes,
    )

    matched_media = match_media_for_post(
        product_code=product["code"] if product else None,
        keywords=draft.get("media_keywords") or [pillar["slug"]],
        topic=draft["topic"],
        limit=2,
    )

    slot_iso = scheduled_at or compute_smart_slot(
        day_offset=day_offset,
        preferred_slots=page["preferred_time_slots"],
        jitter_minutes=int(page.get("schedule_jitter_minutes") or 8),
    )

    post_id = new_uuid()
    ts = now_iso()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO posts (
                id, page_id, pillar_id, product_id, topic, hook_text, caption,
                first_comment, policy_status, policy_findings, naturalness_score,
                status, scheduled_at, idempotency_key, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?, ?)
            """,
            (
                post_id,
                page["id"],
                pillar["id"],
                product["id"] if product else None,
                draft["topic"],
                draft["hook_text"],
                draft["caption"],
                draft["first_comment"],
                draft["policy_status"],
                json.dumps(draft["policy_findings"], ensure_ascii=False),
                draft["naturalness_score"],
                slot_iso,
                f"post-{post_id}",
                ts,
                ts,
            ),
        )
        for idx, asset in enumerate(matched_media):
            conn.execute(
                """
                INSERT INTO post_media (post_id, media_id, sort_order, use_processed)
                VALUES (?, ?, ?, 1)
                """,
                (post_id, asset["id"], idx),
            )

    created = get_post(post_id)
    assert created is not None
    created["used_gemini"] = draft["used_gemini"]
    return created


async def generate_weekly_batch(
    count: int = 4, start_date: Optional[str] = None
) -> list[dict[str, Any]]:
    ctx = get_primary_context()
    page = ctx["page"]
    pillars = _pick_weighted_pillars(ctx["pillars"], count)
    products = ctx["products"]
    flagships = [p for p in products if p.get("is_flagship")] or products

    base_dt = datetime.now(VN_TZ)
    if start_date:
        try:
            parsed = datetime.strptime(start_date, "%Y-%m-%d").replace(tzinfo=VN_TZ)
            base_dt = parsed
        except ValueError:
            pass

    # Spread posts evenly across the week (4 posts -> every ~2 days: +1, +3, +5, +7)
    spacing_presets = {
        1: [1],
        2: [1, 4],
        3: [1, 3, 6],
        4: [1, 3, 5, 7],
        5: [1, 2, 4, 5, 7],
        6: [1, 2, 3, 5, 6, 7],
        7: [1, 2, 3, 4, 5, 6, 7],
    }
    day_offsets = spacing_presets.get(count, list(range(1, count + 1)))

    created_posts: list[dict[str, Any]] = []
    for i, pillar in enumerate(pillars):
        product = flagships[i % len(flagships)] if flagships else None
        slot_iso = compute_smart_slot(
            day_offset=day_offsets[i],
            preferred_slots=page["preferred_time_slots"],
            jitter_minutes=int(page.get("schedule_jitter_minutes") or 8),
            base_date=base_dt,
        )
        post = create_draft_post(
            pillar_slug=pillar["slug"],
            product_id=product["id"] if product else None,
            scheduled_at=slot_iso,
        )
        created_posts.append(post)

    topics_summary = "\n".join(f"- {p['topic']}" for p in created_posts)
    await notify_user(
        page,
        title=f"Đã soạn xong {len(created_posts)} bài viết tuần tới chờ bạn duyệt",
        message=(
            f"Hệ thống vừa soạn sẵn {len(created_posts)} bài cho Page Yến sào (Yến chưng & Yến baby), "
            f"đã qua bộ lọc chính sách Y tế Facebook và chọn khung giờ vàng:\n{topics_summary}\n"
            f"Mời bạn mở Hàng chờ duyệt để xem trước và bấm Duyệt (chỉ mất ~5-10 phút)."
        ),
        level="info",
    )
    return created_posts


async def _delayed_first_comment(
    page: dict[str, Any], post_id: str, fb_post_id: str, comment_text: str, delay_seconds: int
) -> None:
    if delay_seconds > 0:
        await asyncio.sleep(delay_seconds)
    try:
        res = await publish_first_comment(page, fb_post_id, comment_text)
        if not res.get("skipped"):
            with get_conn() as conn:
                conn.execute(
                    "UPDATE posts SET fb_first_comment_id = ?, updated_at = ? WHERE id = ?",
                    (res.get("fb_comment_id"), now_iso(), post_id),
                )
            _log_job(post_id, "post_comment", "success", res.get("http_status", 200), res)
    except MetaGraphError as exc:
        _log_job(post_id, "post_comment", "error", exc.status_code, {"error": str(exc)})
    except Exception as exc:
        _log_job(post_id, "post_comment", "error", 500, {"error": str(exc)})


async def execute_publish_post(post_id: str, force_now: bool = False) -> dict[str, Any]:
    """
    Strictly enforces the Human-in-the-Loop safety gate:
    ONLY posts with approved_at IS NOT NULL and status = 'scheduled' can be published.
    """
    ts = now_iso()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        if not row:
            raise ValueError("Không tìm thấy bài viết.")
        if not row["approved_at"]:
            raise ValueError("Bài viết CHƯA được duyệt. Hệ thống chặn tự động đăng để đảm bảo an toàn.")
        if row["status"] not in ("scheduled", "failed"):
            raise ValueError(f"Bài viết đang ở trạng thái '{row['status']}', không thể đăng.")

        # Atomic lock to prevent double-publishing
        cur = conn.execute(
            """
            UPDATE posts
            SET status = 'publishing', updated_at = ?
            WHERE id = ? AND status IN ('scheduled', 'failed') AND approved_at IS NOT NULL
            """,
            (ts, post_id),
        )
        if cur.rowcount == 0:
            raise ValueError("Bài viết đang được tiến trình khác xử lý.")

    post = get_post(post_id)
    assert post is not None
    ctx = get_primary_context()
    page = ctx["page"]

    try:
        result = await publish_post_to_facebook(page, post)
        pub_ts = now_iso()

        with get_conn() as conn:
            conn.execute(
                """
                UPDATE posts
                SET status = 'published', published_at = ?, fb_post_id = ?,
                    fb_permalink_url = ?, last_error = '', updated_at = ?
                WHERE id = ?
                """,
                (
                    pub_ts,
                    result["fb_post_id"],
                    result["permalink_url"],
                    pub_ts,
                    post_id,
                ),
            )
            # Mark attached media as used to honor cooldown
            for asset in post.get("media") or []:
                conn.execute(
                    """
                    UPDATE media_assets
                    SET usage_count = usage_count + 1, last_used_at = ?
                    WHERE id = ?
                    """,
                    (pub_ts, asset["id"]),
                )

        _log_job(post_id, "publish_post", "success", result.get("http_status", 200), result)

        # Schedule First Comment after natural delay (90-150s live; 2s in dry-run)
        if page.get("auto_first_comment") and (post.get("first_comment") or "").strip():
            delay = 2 if result.get("dry_run") else random.randint(90, 150)
            asyncio.create_task(
                _delayed_first_comment(
                    page, post_id, result["fb_post_id"], post["first_comment"], delay
                )
            )

        mode_tag = "[Mô phỏng]" if result.get("dry_run") else "[Đã đăng thật]"
        await notify_user(
            page,
            title=f"{mode_tag} Bài viết đã tự động lên sóng",
            message=(
                f"Chủ đề: {post['topic']}\n"
                f"Liên kết: {result['permalink_url']}\n"
                f"Mẹo chống flop: Hãy tranh thủ trả lời sớm các bình luận đầu tiên trong 60 phút đầu nhé!"
            ),
            level="success",
            related_post_id=post_id,
            cta_url=result["permalink_url"],
        )
        return get_post(post_id) or post

    except Exception as exc:
        err_msg = str(exc)
        status_code = exc.status_code if isinstance(exc, MetaGraphError) else 500
        retry_count = int(post.get("retry_count") or 0) + 1
        next_status = "scheduled" if (not force_now and retry_count < 3) else "failed"
        next_schedule = (
            (datetime.now(timezone.utc) + timedelta(minutes=3 * retry_count)).isoformat()
            if next_status == "scheduled"
            else post.get("scheduled_at")
        )

        with get_conn() as conn:
            conn.execute(
                """
                UPDATE posts
                SET status = ?, retry_count = ?, last_error = ?, scheduled_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (next_status, retry_count, err_msg, next_schedule, now_iso(), post_id),
            )
        _log_job(post_id, "publish_post", "error", status_code, {"error": err_msg})

        if next_status == "failed":
            await notify_user(
                page,
                title=f"Đăng bài thất bại sau {retry_count} lần thử",
                message=f"Chủ đề: {post['topic']}\nLỗi từ Meta API: {err_msg}\nHãy vào tab Lịch đăng bài để kiểm tra và thử đăng lại.",
                level="error",
                related_post_id=post_id,
            )
        raise


async def sync_insights_for_published_posts() -> int:
    ctx = get_primary_context()
    page = ctx["page"]
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, fb_post_id, published_at FROM posts WHERE status = 'published' AND fb_post_id IS NOT NULL"
        ).fetchall()

    updated = 0
    # Compute current average engagement rate for win/flop labeling
    with get_conn() as conn:
        avg_row = conn.execute(
            "SELECT AVG(engagement_rate) AS avg_er FROM post_insights WHERE engagement_rate > 0"
        ).fetchone()
        avg_er = float(avg_row["avg_er"]) if (avg_row and avg_row["avg_er"]) else 0.045

    for r in rows:
        try:
            data = await fetch_post_insights_from_meta(page, r["fb_post_id"])
            er = float(data.get("engagement_rate") or 0.0)
            if er >= avg_er * 1.35:
                label = "win"
            elif er <= avg_er * 0.55 and data.get("reach", 0) > 100:
                label = "flop"
            else:
                label = "normal"

            with get_conn() as conn:
                conn.execute(
                    """
                    INSERT INTO post_insights (
                        id, post_id, checkpoint, reach, impressions, reactions_total,
                        comments_count, shares_count, clicks_count, negative_feedback,
                        engagement_rate, performance_label, fetched_at
                    ) VALUES (?, ?, '24h', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(post_id, checkpoint) DO UPDATE SET
                        reach = excluded.reach,
                        impressions = excluded.impressions,
                        reactions_total = excluded.reactions_total,
                        comments_count = excluded.comments_count,
                        shares_count = excluded.shares_count,
                        clicks_count = excluded.clicks_count,
                        negative_feedback = excluded.negative_feedback,
                        engagement_rate = excluded.engagement_rate,
                        performance_label = excluded.performance_label,
                        fetched_at = excluded.fetched_at
                    """,
                    (
                        new_uuid(),
                        r["id"],
                        data["reach"],
                        data["impressions"],
                        data["reactions_total"],
                        data["comments_count"],
                        data["shares_count"],
                        data["clicks_count"],
                        data["negative_feedback"],
                        er,
                        label,
                        now_iso(),
                    ),
                )
            updated += 1
        except Exception:
            continue
    return updated


async def run_due_publish_tick() -> dict[str, Any]:
    """Process all due approved posts right now (used by both internal loop & external 24/7 Cloud Cron)."""
    now_str = now_iso()
    with get_conn() as conn:
        due_rows = conn.execute(
            """
            SELECT id FROM posts
            WHERE status = 'scheduled'
              AND approved_at IS NOT NULL
              AND scheduled_at IS NOT NULL
              AND scheduled_at <= ?
            ORDER BY scheduled_at ASC
            LIMIT 5
            """,
            (now_str,),
        ).fetchall()

    published_ids: list[str] = []
    errors: list[dict[str, str]] = []
    for row in due_rows:
        try:
            await execute_publish_post(row["id"])
            published_ids.append(row["id"])
        except Exception as exc:
            errors.append({"post_id": row["id"], "error": str(exc)})

    return {
        "ok": True,
        "checked_at": now_str,
        "due_found": len(due_rows),
        "published_count": len(published_ids),
        "published_ids": published_ids,
        "errors": errors,
    }


async def _scheduler_loop(stop_event: asyncio.Event) -> None:
    while not stop_event.is_set():
        try:
            await run_due_publish_tick()
        except Exception:
            pass

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=settings.SCHEDULER_POLL_SECONDS)
        except asyncio.TimeoutError:
            continue


def start_scheduler() -> None:
    global _scheduler_task, _stop_event
    if _scheduler_task and not _scheduler_task.done():
        return
    _stop_event = asyncio.Event()
    _scheduler_task = asyncio.create_task(_scheduler_loop(_stop_event))


async def stop_scheduler() -> None:
    global _scheduler_task, _stop_event
    if _stop_event:
        _stop_event.set()
    if _scheduler_task:
        try:
            await asyncio.wait_for(_scheduler_task, timeout=3.0)
        except Exception:
            _scheduler_task.cancel()
        _scheduler_task = None
