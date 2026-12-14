import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")
load_dotenv(BASE_DIR / ".env.local", override=True)


class Settings:
    APP_SECRET_KEY: str = os.getenv(
        "APP_SECRET_KEY", "yensao-internal-dev-secret-key-change-me-32b"
    )
    # Cloud Login Protection (set ADMIN_PASSWORD when deploying to public URL)
    ADMIN_USERNAME: str = os.getenv("ADMIN_USERNAME", "admin").strip()
    ADMIN_PASSWORD: str = os.getenv("ADMIN_PASSWORD", "").strip()
    CRON_SECRET: str = os.getenv("CRON_SECRET", "").strip()
    SESSION_COOKIE_SECURE: bool = os.getenv("SESSION_COOKIE_SECURE", "false").lower() in (
        "1",
        "true",
        "yes",
    )

    GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "").strip()
    GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "gemini-4-hydrogen").strip()
    GEMINI_EMBEDDING_MODEL: str = os.getenv(
        "GEMINI_EMBEDDING_MODEL", "gemini-embedding-001"
    ).strip()

    META_GRAPH_API_VERSION: str = os.getenv("META_GRAPH_API_VERSION", "v21.0").strip()
    META_DRY_RUN: bool = os.getenv("META_DRY_RUN", "true").lower() in (
        "1",
        "true",
        "yes",
    )
    FB_PAGE_ID: str = os.getenv("FB_PAGE_ID", "").strip()
    FB_PAGE_NAME: str = os.getenv(
        "FB_PAGE_NAME", "Yến Sào Nhà Làm - Yến Chưng & Yến Baby"
    ).strip()
    FB_PAGE_ACCESS_TOKEN: str = os.getenv("FB_PAGE_ACCESS_TOKEN", "").strip()

    PUBLIC_BASE_URL: str = os.getenv(
        "PUBLIC_BASE_URL", "http://localhost:8000"
    ).rstrip("/")

    # Database: SQLite locally by default, or Supabase/PostgreSQL when DATABASE_URL is set
    DATABASE_PATH: Path = BASE_DIR / os.getenv("DATABASE_PATH", "data/yensao.db")
    DATABASE_URL: str = os.getenv("DATABASE_URL", "").strip()

    UPLOADS_DIR: Path = BASE_DIR / "data" / "uploads"
    PROCESSED_DIR: Path = BASE_DIR / "data" / "uploads" / "processed"

    # Free Email Notification via Gmail SMTP (App Password)
    SMTP_HOST: str = os.getenv("SMTP_HOST", "smtp.gmail.com").strip()
    SMTP_PORT: int = int(os.getenv("SMTP_PORT", "587"))
    SMTP_USER: str = os.getenv("SMTP_USER", "").strip()
    SMTP_APP_PASSWORD: str = os.getenv("SMTP_APP_PASSWORD", "").strip()
    NOTIFY_EMAIL_TO: str = os.getenv("NOTIFY_EMAIL_TO", "").strip()

    # Free Media Storage / Sync via user's Google Drive
    GDRIVE_FOLDER_ID: str = os.getenv("GDRIVE_FOLDER_ID", "").strip()
    GDRIVE_API_KEY: str = os.getenv("GDRIVE_API_KEY", "").strip()
    GDRIVE_SERVICE_ACCOUNT_JSON: str = os.getenv("GDRIVE_SERVICE_ACCOUNT_JSON", "").strip()

    SCHEDULER_POLL_SECONDS: int = int(os.getenv("SCHEDULER_POLL_SECONDS", "30"))
    WEEKLY_DRAFT_ENABLED: bool = os.getenv("WEEKLY_DRAFT_ENABLED", "true").lower() in (
        "1",
        "true",
        "yes",
    )


settings = Settings()
settings.DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
settings.UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
settings.PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
