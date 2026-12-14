import json
import math
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Generator, Optional

from app.config import settings
from app.security import encrypt_secret

VN_TZ = timezone(timedelta(hours=7))


def is_postgres() -> bool:
    url = (settings.DATABASE_URL or "").strip().lower()
    return url.startswith("postgres://") or url.startswith("postgresql://")


def translate_sql_for_postgres(sql: str) -> str:
    """Convert SQLite-flavored SQL (?, INSERT OR IGNORE) cleanly to PostgreSQL syntax."""
    s = sql
    if re.search(r"INSERT\s+OR\s+IGNORE\s+INTO", s, flags=re.IGNORECASE):
        s = re.sub(r"INSERT\s+OR\s+IGNORE\s+INTO", "INSERT INTO", s, flags=re.IGNORECASE)
        if "ON CONFLICT" not in s.upper():
            s = s.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"

    # Replace ? with %s outside single-quoted literals
    out: list[str] = []
    in_single = False
    i = 0
    while i < len(s):
        ch = s[i]
        if ch == "'":
            if in_single and i + 1 < len(s) and s[i + 1] == "'":
                out.append("''")
                i += 2
                continue
            in_single = not in_single
            out.append(ch)
        elif ch == "?" and not in_single:
            out.append("%s")
        else:
            out.append(ch)
        i += 1
    return "".join(out)


class _PostgresCompatConn:
    """Thin wrapper making psycopg3 connection API-compatible with sqlite3.Connection."""

    def __init__(self, raw_conn: Any):
        self._conn = raw_conn

    def execute(self, sql: str, params: Any = None):
        pg_sql = translate_sql_for_postgres(sql)
        cur = self._conn.cursor()
        if params is None:
            cur.execute(pg_sql)
        else:
            cur.execute(pg_sql, params)
        return cur

    def executemany(self, sql: str, seq_of_params: Any):
        pg_sql = translate_sql_for_postgres(sql)
        cur = self._conn.cursor()
        cur.executemany(pg_sql, seq_of_params)
        return cur

    def executescript(self, script: str):
        for stmt in script.split(";"):
            cleaned = stmt.strip()
            if cleaned and not cleaned.startswith("--"):
                self._conn.execute(cleaned)

    def commit(self):
        self._conn.commit()

    def rollback(self):
        self._conn.rollback()

    def close(self):
        self._conn.close()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_uuid() -> str:
    return str(uuid.uuid4())


def _json_dumps(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False)


def _json_loads(raw: Optional[str], default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return default


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(y * y for y in b))
    if norm_a == 0 or norm_b == 0:
        return 0.0
    return dot / (norm_a * norm_b)


@contextmanager
def get_conn() -> Generator[Any, None, None]:
    if is_postgres():
        import psycopg
        from psycopg.rows import dict_row

        raw = psycopg.connect(
            settings.DATABASE_URL,
            row_factory=dict_row,
            connect_timeout=15,
            prepare_threshold=None,
        )
        conn = _PostgresCompatConn(raw)
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return

    conn = sqlite3.connect(str(settings.DATABASE_PATH), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS fb_pages (
    id TEXT PRIMARY KEY,
    fb_page_id TEXT UNIQUE NOT NULL,
    page_name TEXT NOT NULL,
    access_token_encrypted TEXT NOT NULL,
    token_expires_at TEXT,
    timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    posts_per_week INTEGER NOT NULL DEFAULT 4,
    preferred_time_slots TEXT NOT NULL DEFAULT '["11:30", "20:15"]',
    schedule_jitter_minutes INTEGER NOT NULL DEFAULT 8,
    auto_first_comment INTEGER NOT NULL DEFAULT 1,
    dry_run_mode INTEGER NOT NULL DEFAULT 1,
    smtp_host TEXT NOT NULL DEFAULT 'smtp.gmail.com',
    smtp_port INTEGER NOT NULL DEFAULT 587,
    smtp_user TEXT DEFAULT '',
    smtp_password_encrypted TEXT DEFAULT '',
    notify_email_to TEXT DEFAULT '',
    email_notifications_enabled INTEGER NOT NULL DEFAULT 1,
    gdrive_folder_id TEXT DEFAULT '',
    gdrive_api_key_encrypted TEXT DEFAULT '',
    gdrive_service_account_encrypted TEXT DEFAULT '',
    gdrive_auto_backup INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS brand_profiles (
    id TEXT PRIMARY KEY,
    page_id TEXT NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
    brand_name TEXT NOT NULL,
    target_audience TEXT NOT NULL,
    voice_description TEXT NOT NULL,
    self_pronouns TEXT DEFAULT 'em / nhà em',
    customer_pronouns TEXT DEFAULT 'các mẹ / cả nhà',
    preferred_phrases TEXT DEFAULT '[]',
    banned_ai_phrases TEXT DEFAULT '[]',
    emoji_policy TEXT NOT NULL DEFAULT 'minimal',
    default_first_comment_template TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    brand_id TEXT NOT NULL REFERENCES brand_profiles(id) ON DELETE CASCADE,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    is_flagship INTEGER NOT NULL DEFAULT 0,
    specs TEXT NOT NULL DEFAULT '{}',
    selling_points TEXT NOT NULL DEFAULT '[]',
    usage_notes TEXT DEFAULT '',
    price_range TEXT DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_samples (
    id TEXT PRIMARY KEY,
    brand_id TEXT NOT NULL REFERENCES brand_profiles(id) ON DELETE CASCADE,
    title TEXT,
    content TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'past_post',
    pillar_hint TEXT DEFAULT '',
    performance_score REAL,
    embedding TEXT DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS content_pillars (
    id TEXT PRIMARY KEY,
    page_id TEXT NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    weight_percent INTEGER NOT NULL,
    prompt_instructions TEXT DEFAULT '',
    allow_sales_cta INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(page_id, slug)
);

CREATE TABLE IF NOT EXISTS policy_rules (
    id TEXT PRIMARY KEY,
    brand_id TEXT NOT NULL REFERENCES brand_profiles(id) ON DELETE CASCADE,
    rule_type TEXT NOT NULL,
    pattern TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'warn',
    reason TEXT NOT NULL,
    safe_alternative TEXT DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS media_assets (
    id TEXT PRIMARY KEY,
    brand_id TEXT NOT NULL REFERENCES brand_profiles(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL,
    public_url TEXT NOT NULL,
    processed_url TEXT,
    gdrive_file_id TEXT DEFAULT '',
    file_hash TEXT UNIQUE NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'image',
    source_type TEXT NOT NULL DEFAULT 'original',
    source_note TEXT DEFAULT '',
    width INTEGER DEFAULT 0,
    height INTEGER DEFAULT 0,
    product_codes TEXT DEFAULT '[]',
    tags TEXT DEFAULT '[]',
    ai_description TEXT DEFAULT '',
    embedding TEXT DEFAULT '[]',
    usage_count INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    cooldown_days INTEGER NOT NULL DEFAULT 45,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY,
    page_id TEXT NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
    pillar_id TEXT REFERENCES content_pillars(id) ON DELETE SET NULL,
    product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
    topic TEXT NOT NULL,
    hook_text TEXT DEFAULT '',
    caption TEXT NOT NULL,
    first_comment TEXT DEFAULT '',
    policy_status TEXT NOT NULL DEFAULT 'pass',
    policy_findings TEXT NOT NULL DEFAULT '[]',
    naturalness_score INTEGER DEFAULT 88,
    status TEXT NOT NULL DEFAULT 'pending_approval',
    scheduled_at TEXT,
    approved_at TEXT,
    rejected_reason TEXT DEFAULT '',
    published_at TEXT,
    fb_post_id TEXT,
    fb_permalink_url TEXT,
    fb_first_comment_id TEXT,
    idempotency_key TEXT UNIQUE NOT NULL,
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS post_media (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    media_id TEXT NOT NULL REFERENCES media_assets(id) ON DELETE RESTRICT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    use_processed INTEGER NOT NULL DEFAULT 1,
    fb_media_id TEXT,
    PRIMARY KEY (post_id, media_id)
);

CREATE TABLE IF NOT EXISTS post_insights (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    checkpoint TEXT NOT NULL,
    reach INTEGER NOT NULL DEFAULT 0,
    impressions INTEGER NOT NULL DEFAULT 0,
    reactions_total INTEGER NOT NULL DEFAULT 0,
    comments_count INTEGER NOT NULL DEFAULT 0,
    shares_count INTEGER NOT NULL DEFAULT 0,
    clicks_count INTEGER NOT NULL DEFAULT 0,
    negative_feedback INTEGER NOT NULL DEFAULT 0,
    engagement_rate REAL DEFAULT 0.0,
    performance_label TEXT DEFAULT 'normal',
    fetched_at TEXT NOT NULL,
    UNIQUE(post_id, checkpoint)
);

CREATE TABLE IF NOT EXISTS publish_jobs_log (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    response_payload TEXT DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    page_id TEXT NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
    level TEXT NOT NULL DEFAULT 'info',
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    related_post_id TEXT,
    is_read INTEGER NOT NULL DEFAULT 0,
    email_sent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_posts_status_schedule ON posts (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_media_usage ON media_assets (status, source_type, last_used_at);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (is_read, created_at);
"""


def _ensure_migrations(conn: Any) -> None:
    """Safely migrate existing SQLite or PostgreSQL DBs when new columns are introduced."""
    add_page_cols = [
        ("smtp_host", "TEXT NOT NULL DEFAULT 'smtp.gmail.com'"),
        ("smtp_port", "INTEGER NOT NULL DEFAULT 587"),
        ("smtp_user", "TEXT DEFAULT ''"),
        ("smtp_password_encrypted", "TEXT DEFAULT ''"),
        ("notify_email_to", "TEXT DEFAULT ''"),
        ("email_notifications_enabled", "INTEGER NOT NULL DEFAULT 1"),
        ("gdrive_folder_id", "TEXT DEFAULT ''"),
        ("gdrive_api_key_encrypted", "TEXT DEFAULT ''"),
        ("gdrive_service_account_encrypted", "TEXT DEFAULT ''"),
        ("gdrive_auto_backup", "INTEGER NOT NULL DEFAULT 1"),
    ]
    if is_postgres():
        for col, col_def in add_page_cols:
            conn.execute(f"ALTER TABLE fb_pages ADD COLUMN IF NOT EXISTS {col} {col_def}")
        conn.execute("ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS gdrive_file_id TEXT DEFAULT ''")
        return

    page_cols = {r["name"] for r in conn.execute("PRAGMA table_info(fb_pages)").fetchall()}
    for col, col_def in add_page_cols:
        if col not in page_cols:
            conn.execute(f"ALTER TABLE fb_pages ADD COLUMN {col} {col_def}")

    media_cols = {r["name"] for r in conn.execute("PRAGMA table_info(media_assets)").fetchall()}
    if "gdrive_file_id" not in media_cols:
        conn.execute("ALTER TABLE media_assets ADD COLUMN gdrive_file_id TEXT DEFAULT ''")


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(SCHEMA_SQL)
        _ensure_migrations(conn)
        row = conn.execute("SELECT COUNT(*) AS c FROM fb_pages").fetchone()
        if row["c"] == 0:
            _seed_initial_data(conn)


def _seed_initial_data(conn: sqlite3.Connection) -> None:
    ts = now_iso()
    page_id = new_uuid()
    brand_id = new_uuid()

    fb_page_id = settings.FB_PAGE_ID or "demo_page_yensao"
    fb_token = (
        encrypt_secret(settings.FB_PAGE_ACCESS_TOKEN)
        if settings.FB_PAGE_ACCESS_TOKEN
        else "DEMO_TOKEN_NOT_SET"
    )
    dry_run = 1 if (settings.META_DRY_RUN or not settings.FB_PAGE_ACCESS_TOKEN) else 0
    smtp_pass = (
        encrypt_secret(settings.SMTP_APP_PASSWORD)
        if settings.SMTP_APP_PASSWORD
        else ""
    )
    gdrive_key = (
        encrypt_secret(settings.GDRIVE_API_KEY) if settings.GDRIVE_API_KEY else ""
    )
    gdrive_sa = (
        encrypt_secret(settings.GDRIVE_SERVICE_ACCOUNT_JSON)
        if settings.GDRIVE_SERVICE_ACCOUNT_JSON
        else ""
    )

    conn.execute(
        """
        INSERT INTO fb_pages (
            id, fb_page_id, page_name, access_token_encrypted, posts_per_week,
            preferred_time_slots, schedule_jitter_minutes, auto_first_comment,
            dry_run_mode, smtp_host, smtp_port, smtp_user, smtp_password_encrypted,
            notify_email_to, email_notifications_enabled, gdrive_folder_id,
            gdrive_api_key_encrypted, gdrive_service_account_encrypted, gdrive_auto_backup,
            created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            page_id,
            fb_page_id,
            settings.FB_PAGE_NAME,
            fb_token,
            4,
            _json_dumps(["11:30", "20:15"]),
            8,
            1,
            dry_run,
            settings.SMTP_HOST,
            settings.SMTP_PORT,
            settings.SMTP_USER,
            smtp_pass,
            settings.NOTIFY_EMAIL_TO or settings.SMTP_USER,
            1,
            settings.GDRIVE_FOLDER_ID,
            gdrive_key,
            gdrive_sa,
            1,
            ts,
            ts,
        ),
    )

    banned_phrases = [
        "trong thế giới hiện đại",
        "không thể phủ nhận",
        "hành trình chăm sóc",
        "bảo bối thần kỳ",
        "đừng bỏ lỡ cơ hội",
        "giải pháp hoàn hảo",
        "khám phá ngay",
        "chìa khóa vàng",
        "nâng tầm sức khỏe",
    ]
    preferred_phrases = [
        "chưng mới mỗi sáng",
        "nhà làm nên ăn sao bán vậy",
        "không chất bảo quản",
        "vị thanh nhẹ không ngọt gắt",
        "mẹ nhắn em tư vấn thêm nhé",
    ]

    conn.execute(
        """
        INSERT INTO brand_profiles (
            id, page_id, brand_name, target_audience, voice_description,
            self_pronouns, customer_pronouns, preferred_phrases, banned_ai_phrases,
            emoji_policy, default_first_comment_template, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            brand_id,
            page_id,
            "Yến Sào Nhà Làm",
            "Mẹ bỉm có con nhỏ 1-6 tuổi tìm yến baby an toàn, mẹ bầu và khách mua yến chưng tươi bồi bổ cho bố mẹ lớn tuổi.",
            "Chân thật, ấm áp, mộc mạc như người nhà tâm sự. Câu ngắn, ngắt dòng thoáng dễ đọc trên điện thoại. Không dùng văn quảng cáo hoa mỹ, không phóng đại công dụng như thuốc.",
            "em / nhà em",
            "các mẹ / cả nhà",
            _json_dumps(preferred_phrases),
            _json_dumps(banned_phrases),
            "minimal",
            "Các mẹ cần hỏi thêm vị yến phù hợp theo độ tuổi của bé hoặc đặt hũ chưng mới giao trong ngày cứ nhắn tin trực tiếp cho nhà em nhé!",
            ts,
            ts,
        ),
    )

    # Flagship products
    prod_baby_id = new_uuid()
    prod_chung_id = new_uuid()
    prod_taodo_id = new_uuid()

    products_seed = [
        (
            prod_baby_id,
            brand_id,
            "yen_baby_tu_nhien",
            "Yến Baby Chưng Tươi (Hũ 70ml)",
            "yen_baby",
            1,
            _json_dumps(
                {
                    "volume": "70ml",
                    "age_from": "Bé từ 1 tuổi trở lên",
                    "texture": "Sợi yến vụn mềm nhuyễn dễ nuốt",
                    "shelf_life": "7-10 ngày ngăn mát (không chất bảo quản)",
                }
            ),
            _json_dumps(
                [
                    "Chưng mới mỗi sáng theo đơn, không chất bảo quản",
                    "Sợi yến mềm mịn vừa miệng bé nhỏ, không bị dai cứng",
                    "Vị đường phèn hữu cơ thanh dịu hoặc không đường theo yêu cầu mẹ",
                    "Hũ thủy tinh tiệt trùng kỹ trước khi đóng nắp",
                ]
            ),
            "Cho bé dùng cách ngày (2-3 hũ/tuần), tốt nhất vào buổi sáng trước ăn 20 phút hoặc buổi tối trước ngủ 1 tiếng.",
            "55.000đ - 75.000đ / hũ",
            1,
            ts,
        ),
        (
            prod_chung_id,
            brand_id,
            "yen_chung_duong_phen",
            "Yến Chưng Tươi Đường Phèn Hạt Chia (Hũ 70ml / 100ml)",
            "yen_chung",
            1,
            _json_dumps(
                {
                    "volume": "70ml / 100ml",
                    "nest_content": "Yến tươi nguyên chất đậm sợi",
                    "flavors": "Đường phèn, Hạt chia, Lá dứa, Không đường",
                    "shelf_life": "7-10 ngày ngăn mát",
                }
            ),
            _json_dumps(
                [
                    "Sợi yến thật dài, nở đều, không độn mủ trôm hay rau câu",
                    "Ngọt thanh dễ ăn, không bị gắt cổ",
                    "Mở nắp dùng ngay, tiện lợi cho người bận rộn và mẹ bầu",
                ]
            ),
            "Ngon hơn khi ướp lạnh nhẹ, lắc nhẹ trước khi dùng. Bảo quản ngăn mát tủ lạnh ngay sau khi nhận.",
            "70.000đ - 95.000đ / hũ",
            1,
            ts,
        ),
        (
            prod_taodo_id,
            brand_id,
            "yen_chung_tao_do_hat_sen",
            "Yến Chưng Táo Đỏ Hạt Sen (Hũ 70ml)",
            "yen_chung",
            0,
            _json_dumps(
                {
                    "volume": "70ml",
                    "target": "Mẹ bầu, người lớn tuổi, người mới ốm dậy",
                    "ingredients": "Yến tươi, táo đỏ Tân Cương, hạt sen bở",
                }
            ),
            _json_dumps(
                [
                    "Hạt sen hầm mềm bở, táo đỏ thơm dịu tự nhiên",
                    "Set hộp 6 hũ chỉn chu, rất hợp làm quà thăm hỏi, biếu ông bà",
                ]
            ),
            "Dùng ấm hoặc mát đều ngon, phù hợp buổi tối nhẹ bụng.",
            "75.000đ - 95.000đ / hũ",
            1,
            ts,
        ),
    ]
    conn.executemany(
        """
        INSERT INTO products (
            id, brand_id, code, name, category, is_flagship, specs,
            selling_points, usage_notes, price_range, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        products_seed,
    )

    # 5 Content Pillars
    p_kienthuc = new_uuid()
    p_hautruong = new_uuid()
    p_feedback = new_uuid()
    p_tuongtac = new_uuid()
    p_banhang = new_uuid()

    pillars_seed = [
        (
            p_kienthuc,
            page_id,
            "kien_thuc",
            "Kiến thức chăm bé & dinh dưỡng",
            35,
            "Chia sẻ 1 kinh nghiệm nhỏ, dễ áp dụng về cách cho bé ăn yến baby, thời điểm ăn yến hấp thu tốt, cách bảo quản yến chưng tươi. Không dạy đời, viết như mẹ bỉm chia sẻ thật.",
            0,
            1,
        ),
        (
            p_hautruong,
            page_id,
            "hau_truong",
            "Hậu trường chưng yến chân thật",
            25,
            "Kể lại cảnh sáng sớm nhặt lông, cân từng gram yến tươi, tiệt trùng hũ, chưng cách thủy. Tập trung vào sự sạch sẽ, tỉ mỉ, người thật việc thật.",
            0,
            1,
        ),
        (
            p_feedback,
            page_id,
            "feedback",
            "Câu chuyện & Feedback khách thật",
            20,
            "Kể một câu chuyện ngắn từ tin nhắn thật của mẹ bỉm hoặc khách quen đặt yến chưng/yến baby. Giọng khiêm tốn, biết ơn, tuyệt đối không phóng đại như thuốc.",
            1,
            1,
        ),
        (
            p_tuongtac,
            page_id,
            "tuong_tac",
            "Tâm sự & Hỏi đáp nhẹ nhàng",
            10,
            "Chia sẻ một mẩu chuyện đời thường về nuôi con nhỏ hoặc chăm bố mẹ, kết bằng 1 câu hỏi mở nhẹ nhàng (không câu comment lộ liễu).",
            0,
            1,
        ),
        (
            p_banhang,
            page_id,
            "ban_hang",
            "Giới thiệu Yến chưng / Yến baby",
            10,
            "Giới thiệu mẻ yến chưng mới hôm nay hoặc dòng Yến Baby chủ lực. Nêu rõ vị, độ tươi, đối tượng hợp. Đưa hướng dẫn đặt hàng / giá xuống First Comment.",
            1,
            1,
        ),
    ]
    conn.executemany(
        """
        INSERT INTO content_pillars (
            id, page_id, slug, name, weight_percent, prompt_instructions,
            allow_sales_cta, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        pillars_seed,
    )

    # Policy Rules tailored for Yến sào / Yến baby + Facebook Algorithm
    rules_seed = [
        (
            "health_claim",
            r"trị\s+biếng\s+ăn|chữa\s+biếng\s+ăn|hết\s+biếng\s+ăn",
            "block",
            "Khẳng định chữa/trị biếng ăn vi phạm chính sách Y tế Facebook và dễ bị bóp tương tác.",
            "hỗ trợ bé ăn ngon miệng hơn / giúp bữa phụ của bé đủ chất hơn",
        ),
        (
            "health_claim",
            r"hết\s+ốm\s+vặt|dứt\s+điểm\s+ốm\s+vặt|không\s+còn\s+ốm\s+vặt|chống\s+ốm\s+vặt",
            "block",
            "Tuyên bố ngăn ngừa/chữa khỏi ốm vặt bị Facebook xếp vào nhóm Health Claim rủi ro.",
            "bồi bổ dinh dưỡng nhẹ nhàng cho bé những ngày giao mùa",
        ),
        (
            "health_claim",
            r"chữa\s+ho|trị\s+ho|đặc\s+trị|chữa\s+bệnh|chữa\s+khỏi",
            "block",
            "Yến sào là thực phẩm dinh dưỡng, không dùng từ khẳng định chữa bệnh.",
            "làm dịu cổ họng / bổ sung dưỡng chất dễ tiêu hóa",
        ),
        (
            "health_claim",
            r"cam\s+kết\s+tăng\s+cân|tăng\s+cân\s+thần\s+tốc|tăng\s+đề\s+kháng\s+100%",
            "block",
            "Cam kết hiệu quả sức khỏe tuyệt đối dễ bị hạn chế phân phối hoặc từ chối quảng cáo.",
            "bổ sung đạm và vi chất tự nhiên cho thực đơn hằng ngày của bé",
        ),
        (
            "health_claim",
            r"thần\s+dược|siêu\s+phẩm\s+chữa|100%\s+hiệu\s+quả",
            "block",
            "Ngôn từ phóng đại quá mức làm giảm uy tín và dính bộ lọc chất lượng Facebook.",
            "món bồi bổ lành tính, dễ ăn cho cả nhà",
        ),
        (
            "engagement_bait",
            r"comment\s*['\"]?chấm|cmt\s*['\"]?\.|thả\s+chấm|comment\s+quan\s+tâm",
            "warn",
            "Facebook phạt Engagement Bait (câu bình luận máy móc) bằng cách giảm reach tự nhiên.",
            "Mẹ nào muốn xem bảng vị yến baby nhắn tin em gửi chi tiết nhé",
        ),
        (
            "engagement_bait",
            r"like\s+và\s+share\s+ngay|chia\s+sẻ\s+bài\s+viết\s+này\s+để|tag\s+ngay\s+bạn\s+bè",
            "warn",
            "Kêu gọi like/share/tag trực diện bị thuật toán Facebook giảm phân phối.",
            "Các mẹ lưu lại bài này để cần lúc nào mở ra xem cho tiện nha",
        ),
        (
            "spam",
            r"https?://\S+|shopee\.vn|tiktok\.com|zalo\.me",
            "warn",
            "Chứa link ngoài ngay trong caption sẽ bị Facebook giảm reach rất mạnh.",
            "Chuyển toàn bộ link sang ô Bình luận đầu tiên (First Comment)",
        ),
        (
            "ai_cliche",
            r"trong\s+thế\s+giới\s+hiện\s+đại|không\s+thể\s+phủ\s+nhận|hành\s+trình\s+chăm\s+sóc|bảo\s+bối\s+thần\s+kỳ|giải\s+pháp\s+hoàn\s+hảo|đừng\s+bỏ\s+lỡ\s+cơ\s+hội",
            "warn",
            "Cụm từ mang nặng 'mùi AI', người đọc dễ lướt qua ngay trong 1 giây đầu.",
            "Mở đầu trực diện bằng một tình huống thực tế của mẹ bỉm hoặc chuyện bếp chưng yến",
        ),
    ]
    conn.executemany(
        """
        INSERT INTO policy_rules (
            id, brand_id, rule_type, pattern, severity, reason, safe_alternative, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        """,
        [(new_uuid(), brand_id, *r) for r in rules_seed],
    )

    # Authentic Vietnamese Voice Samples (Few-shot RAG seed)
    voice_seed = [
        (
            "Sáng nay chưng mẻ yến baby sớm",
            "Sáng nay 5h30 nhà em đã đỏ lửa chưng mẻ yến baby đầu tuần rồi các mẹ ạ.\n\nLàm đồ cho mấy bạn nhỏ ăn nên khâu nào nhà em cũng kỹ hơn một chút. Sợi yến phải nhặt sạch từng cọng lông tơ, cắt nhỏ vừa đủ mềm để bé 1-2 tuổi nuốt dễ, không bị lợn cợn.\n\nĐường phèn em chỉ cho chút xíu lấy vị thanh thôi, mẹ nào thích không đường cho bé mới tập ăn cứ dặn trước là em chưng riêng từng hũ.\n\nNhà có con nhỏ nên cứ nghĩ đơn giản: con mình ăn sao thì làm cho khách y vậy là yên tâm nhất.",
            "past_post",
            "hau_truong",
            92.0,
        ),
        (
            "Mấy giờ cho bé ăn yến là hợp nhất?",
            "Nhiều mẹ mới cho bé dùng yến lần đầu hay hỏi em: 'Cho con ăn lúc nào thì tốt hả em?'\n\nKinh nghiệm nhà em hay tư vấn cho các mẹ rất gọn thôi:\n- Tốt nhất là buổi tối trước khi đi ngủ khoảng 1 tiếng (bụng không quá no, bé dễ tiêu và ngủ êm).\n- Hoặc sáng sớm trước ăn sáng 20-30 phút.\n- Không nên cho bé ăn ngay trước bữa cơm chính vì yến hơi ngang bụng, sợ tới bữa bé lại lười ăn cơm.\n\nMỗi tuần chỉ cần đều đặn 2-3 hũ nhỏ 70ml là vừa vặn, không cần ăn dồn nhiều một lúc đâu các mẹ nha.",
            "past_post",
            "kien_thuc",
            95.0,
        ),
        (
            "Tin nhắn vui đầu tuần từ mẹ bé Bắp",
            "Đầu tuần nhận được tin nhắn của mẹ bé Bắp mà mát ruột ghê cả nhà ạ.\n\nMẹ kể trước giờ mua mấy loại đóng sẵn ngoài siêu thị bé cứ lắc đầu không chịu nuốt vì ngọt gắt quá. Tuần trước mẹ đặt thử 3 hũ yến baby ít đường nhà em chưng mới, trộm vía bạn nhỏ múc hết veo nửa hũ ngay lần đầu, tối hôm sau còn tự chỉ tủ lạnh đòi ăn tiếp.\n\nBán đồ ăn uống, nhất là đồ cho trẻ con, chỉ cần nghe khách khen 'dịu vị, dễ ăn' là có động lực dậy sớm chưng yến mỗi ngày rồi.",
            "past_post",
            "feedback",
            91.0,
        ),
        (
            "Phân biệt hũ yến chưng tươi với yến công nghiệp",
            "Hôm qua có chị khách nhắn hỏi: 'Sao yến chưng nhà em chỉ để được 7-10 ngày trong tủ lạnh, còn ngoài tiệm họ để được cả năm?'\n\nThực ra câu trả lời đơn giản lắm cả nhà:\nYến chưng tươi nhà em chỉ có yến thật + nước tinh khiết + chút đường phèn/hạt chia, hoàn toàn không dùng chất bảo quản hay chất ổn định.\n\nVì chưng tươi thủ công nên sợi yến giữ được mùi thơm nhẹ tự nhiên, ăn vào thấy độ mềm dai thật chứ không giòn sần sật kiểu rau câu. Bù lại hạn dùng sẽ ngắn và cần giữ mát ngay khi nhận hàng.\n\nKhách đặt tới đâu nhà em mới chưng tới đó nên hũ nào tới tay cũng là mẻ mới nhất ạ.",
            "past_post",
            "ban_hang",
            89.0,
        ),
    ]
    conn.executemany(
        """
        INSERT INTO voice_samples (
            id, brand_id, title, content, source_type, pillar_hint,
            performance_score, embedding, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 1, ?)
        """,
        [(new_uuid(), brand_id, *v, ts) for v in voice_seed],
    )

    # Seed 1 pending post + 1 published sample post with Insights so dashboard is immediately rich
    tomorrow = (datetime.now(VN_TZ) + timedelta(days=1)).replace(
        hour=20, minute=14, second=0, microsecond=0
    )
    yesterday = (datetime.now(VN_TZ) - timedelta(days=2)).replace(
        hour=11, minute=36, second=0, microsecond=0
    )

    pending_id = new_uuid()
    published_id = new_uuid()

    conn.execute(
        """
        INSERT INTO posts (
            id, page_id, pillar_id, product_id, topic, hook_text, caption,
            first_comment, policy_status, policy_findings, naturalness_score,
            status, scheduled_at, idempotency_key, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            pending_id,
            page_id,
            p_kienthuc,
            prod_baby_id,
            "3 lưu ý nhỏ khi bảo quản hũ yến baby chưng tươi tại nhà",
            "Nhiều mẹ đặt 1 set 6 hũ yến baby cho bé ăn dần trong tuần nhưng hay để nhầm ở cánh cửa tủ lạnh...",
            "Nhiều mẹ đặt 1 set 6 hũ yến baby cho bé ăn dần trong tuần nhưng hay để nhầm ở cánh cửa tủ lạnh.\n\nThực ra cánh cửa tủ mở ra đóng vào liên tục nên nhiệt độ không ổn định, hũ yến tươi không chất bảo quản sẽ nhanh bị loãng nước hơn bình thường.\n\nNhà em chia sẻ nhanh 3 mẹo nhỏ để hũ yến lúc nào cũng thơm ngon tới hũ cuối cùng:\n1. Xếp hũ vào ngăn mát sâu bên trong (nhiệt độ ổn định khoảng 2-4 độ C).\n2. Nếu bé ăn không hết 1 hũ trong một lần, mẹ nhớ dùng thìa sạch múc riêng ra chén trước, phần còn lại đậy kín nắp dùng hết trong 24h nhé.\n3. Trước khi cho bé ăn, mẹ ngâm hũ vào chén nước ấm 3-5 phút cho dịu lạnh, bé ăn sẽ êm bụng hơn.\n\nMẹ nào lần đầu bảo quản yến chưng tươi cứ lưu lại để dùng dần nha.",
            "Mẹ cần tư vấn vị yến baby ít đường hoặc không đường phù hợp độ tuổi bé nhà mình cứ nhắn tin trực tiếp cho nhà em nhé! Nhà em chưng mới mỗi sáng, giao tươi trong ngày ạ.",
            "pass",
            "[]",
            94,
            "pending_approval",
            tomorrow.astimezone(timezone.utc).isoformat(),
            f"seed-{pending_id}",
            ts,
            ts,
        ),
    )

    conn.execute(
        """
        INSERT INTO posts (
            id, page_id, pillar_id, product_id, topic, hook_text, caption,
            first_comment, policy_status, policy_findings, naturalness_score,
            status, scheduled_at, approved_at, published_at, fb_post_id,
            fb_permalink_url, fb_first_comment_id, idempotency_key,
            created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            published_id,
            page_id,
            p_hautruong,
            prod_chung_id,
            "Mẻ yến chưng đường phèn hạt chia sáng sớm",
            "Sáng nay trời mát hơn hẳn, bếp chưng yến nhà em cũng thơm mùi lá dứa từ 6 giờ sáng...",
            "Sáng nay trời mát hơn hẳn, bếp chưng yến nhà em cũng thơm mùi lá dứa từ 6 giờ sáng.\n\nKhách quen hay đùa nhìn hũ yến nhà em là nhận ra ngay vì sợi yến đầy hũ, múc muỗng nào chắc muỗng đó chứ không lỏng bỏng toàn nước đường.\n\nMỗi mẻ nhà em chỉ chưng vừa đủ lượng khách đặt trong ngày để đảm bảo hũ nào tới tay cả nhà cũng còn mới tinh, vị ngọt thanh nhẹ rất dễ ăn.\n\nHôm nay em có dư thêm 5 hũ yến chưng đường phèn hạt chia và 4 hũ yến baby ít đường, chiều nay ship một lượt luôn ạ.",
            "Cả nhà cần đặt mẻ chưng mới chiều nay cứ nhắn tin cho nhà em giữ phần nhé (70ml giá từ 55k-75k tùy dòng ạ).",
            "pass",
            "[]",
            93,
            "published",
            yesterday.astimezone(timezone.utc).isoformat(),
            yesterday.astimezone(timezone.utc).isoformat(),
            yesterday.astimezone(timezone.utc).isoformat(),
            "demo_post_001",
            "https://facebook.com/demo_post_001",
            "demo_comment_001",
            f"seed-{published_id}",
            ts,
            ts,
        ),
    )

    conn.execute(
        """
        INSERT INTO post_insights (
            id, post_id, checkpoint, reach, impressions, reactions_total,
            comments_count, shares_count, clicks_count, negative_feedback,
            engagement_rate, performance_label, fetched_at
        ) VALUES (?, ?, '24h', 1840, 2210, 96, 18, 9, 44, 0, 0.0864, 'win', ?)
        """,
        (new_uuid(), published_id, ts),
    )

    conn.execute(
        """
        INSERT INTO notifications (
            id, page_id, level, title, message, related_post_id, is_read, email_sent, created_at
        ) VALUES (?, ?, 'info', ?, ?, ?, 0, 0, ?)
        """,
        (
            new_uuid(),
            page_id,
            "Chào mừng bạn đến với Yến Sào FB Studio!",
            "Đã có 1 bài viết mẫu về Yến Baby đang chờ bạn xem trước & duyệt. Hệ thống được cài sẵn lịch 4 bài/tuần, lưu ảnh qua Google Drive và gửi thông báo trực tiếp trên Web + Email.",
            pending_id,
            ts,
        ),
    )


def get_primary_context() -> dict[str, Any]:
    with get_conn() as conn:
        page = conn.execute("SELECT * FROM fb_pages WHERE is_active = 1 LIMIT 1").fetchone()
        if not page:
            init_db()
            page = conn.execute("SELECT * FROM fb_pages WHERE is_active = 1 LIMIT 1").fetchone()
        brand = conn.execute(
            "SELECT * FROM brand_profiles WHERE page_id = ? LIMIT 1", (page["id"],)
        ).fetchone()
        pillars = conn.execute(
            "SELECT * FROM content_pillars WHERE page_id = ? AND is_active = 1 ORDER BY weight_percent DESC",
            (page["id"],),
        ).fetchall()
        products = conn.execute(
            "SELECT * FROM products WHERE brand_id = ? AND is_active = 1 ORDER BY is_flagship DESC, created_at ASC",
            (brand["id"],),
        ).fetchall()
        rules = conn.execute(
            "SELECT * FROM policy_rules WHERE brand_id = ? AND is_active = 1",
            (brand["id"],),
        ).fetchall()
        voices = conn.execute(
            "SELECT * FROM voice_samples WHERE brand_id = ? AND is_active = 1 ORDER BY created_at DESC",
            (brand["id"],),
        ).fetchall()

        return {
            "page": _row_to_page(page),
            "brand": _row_to_brand(brand),
            "pillars": [dict(r) for r in pillars],
            "products": [_row_to_product(r) for r in products],
            "rules": [dict(r) for r in rules],
            "voices": [_row_to_voice(r) for r in voices],
        }


def _row_to_page(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["preferred_time_slots"] = _json_loads(d.get("preferred_time_slots"), ["11:30", "20:15"])
    d["auto_first_comment"] = bool(d.get("auto_first_comment", 1))
    d["dry_run_mode"] = bool(d.get("dry_run_mode", 1))
    d["email_notifications_enabled"] = bool(d.get("email_notifications_enabled", 1))
    d["gdrive_auto_backup"] = bool(d.get("gdrive_auto_backup", 1))
    d["is_active"] = bool(d.get("is_active", 1))
    return d


def _row_to_brand(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["preferred_phrases"] = _json_loads(d.get("preferred_phrases"), [])
    d["banned_ai_phrases"] = _json_loads(d.get("banned_ai_phrases"), [])
    return d


def _row_to_product(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["is_flagship"] = bool(d.get("is_flagship", 0))
    d["specs"] = _json_loads(d.get("specs"), {})
    d["selling_points"] = _json_loads(d.get("selling_points"), [])
    return d


def _row_to_voice(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["embedding"] = _json_loads(d.get("embedding"), [])
    d["is_active"] = bool(d.get("is_active", 1))
    return d


def _row_to_media(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["product_codes"] = _json_loads(d.get("product_codes"), [])
    d["tags"] = _json_loads(d.get("tags"), [])
    d["embedding"] = _json_loads(d.get("embedding"), [])
    return d


def _row_to_post(row: sqlite3.Row, conn: sqlite3.Connection) -> dict[str, Any]:
    d = dict(row)
    d["policy_findings"] = _json_loads(d.get("policy_findings"), [])
    media_rows = conn.execute(
        """
        SELECT m.*, pm.sort_order, pm.use_processed, pm.fb_media_id
        FROM post_media pm
        JOIN media_assets m ON m.id = pm.media_id
        WHERE pm.post_id = ?
        ORDER BY pm.sort_order ASC
        """,
        (d["id"],),
    ).fetchall()
    d["media"] = [_row_to_media(mr) for mr in media_rows]

    if d.get("pillar_id"):
        pr = conn.execute(
            "SELECT slug, name FROM content_pillars WHERE id = ?", (d["pillar_id"],)
        ).fetchone()
        d["pillar_name"] = pr["name"] if pr else ""
        d["pillar_slug"] = pr["slug"] if pr else ""
    else:
        d["pillar_name"] = ""
        d["pillar_slug"] = ""

    if d.get("product_id"):
        pdr = conn.execute(
            "SELECT code, name, category FROM products WHERE id = ?", (d["product_id"],)
        ).fetchone()
        d["product_name"] = pdr["name"] if pdr else ""
        d["product_code"] = pdr["code"] if pdr else ""
    else:
        d["product_name"] = ""
        d["product_code"] = ""

    insight = conn.execute(
        "SELECT * FROM post_insights WHERE post_id = ? ORDER BY fetched_at DESC LIMIT 1",
        (d["id"],),
    ).fetchone()
    d["latest_insight"] = dict(insight) if insight else None
    return d


def list_posts(status: Optional[str] = None) -> list[dict[str, Any]]:
    with get_conn() as conn:
        if status and status != "all":
            rows = conn.execute(
                "SELECT * FROM posts WHERE status = ? ORDER BY COALESCE(scheduled_at, created_at) ASC",
                (status,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM posts ORDER BY created_at DESC"
            ).fetchall()
        return [_row_to_post(r, conn) for r in rows]


def get_post(post_id: str) -> Optional[dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        if not row:
            return None
        return _row_to_post(row, conn)


def list_media(source_type: Optional[str] = None, product_code: Optional[str] = None) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM media_assets WHERE status = 'active' ORDER BY created_at DESC"
        ).fetchall()
        items = [_row_to_media(r) for r in rows]
        if source_type and source_type != "all":
            items = [i for i in items if i["source_type"] == source_type]
        if product_code and product_code != "all":
            items = [i for i in items if product_code in i.get("product_codes", [])]
        return items


def create_notification(
    page_id: str,
    title: str,
    message: str,
    level: str = "info",
    related_post_id: Optional[str] = None,
    email_sent: bool = False,
) -> dict[str, Any]:
    nid = new_uuid()
    ts = now_iso()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO notifications (
                id, page_id, level, title, message, related_post_id, is_read, email_sent, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (nid, page_id, level, title, message, related_post_id, 1 if email_sent else 0, ts),
        )
    return {
        "id": nid,
        "page_id": page_id,
        "level": level,
        "title": title,
        "message": message,
        "related_post_id": related_post_id,
        "is_read": False,
        "email_sent": email_sent,
        "created_at": ts,
    }


def list_notifications(limit: int = 25) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["is_read"] = bool(d["is_read"])
            d["email_sent"] = bool(d["email_sent"])
            out.append(d)
        return out


def mark_notifications_read(notification_id: Optional[str] = None) -> None:
    with get_conn() as conn:
        if notification_id:
            conn.execute("UPDATE notifications SET is_read = 1 WHERE id = ?", (notification_id,))
        else:
            conn.execute("UPDATE notifications SET is_read = 1 WHERE is_read = 0")
