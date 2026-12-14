from typing import Any, Optional
from pydantic import BaseModel, Field


class PageSettingsUpdate(BaseModel):
    fb_page_id: Optional[str] = None
    page_name: Optional[str] = None
    access_token: Optional[str] = None
    posts_per_week: Optional[int] = Field(default=None, ge=1, le=14)
    preferred_time_slots: Optional[list[str]] = None
    schedule_jitter_minutes: Optional[int] = Field(default=None, ge=0, le=30)
    auto_first_comment: Optional[bool] = None
    dry_run_mode: Optional[bool] = None
    # Gmail SMTP Email Notifications
    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = None
    smtp_user: Optional[str] = None
    smtp_password: Optional[str] = None
    notify_email_to: Optional[str] = None
    email_notifications_enabled: Optional[bool] = None
    # Google Drive Media Storage & Sync
    gdrive_folder_id: Optional[str] = None
    gdrive_api_key: Optional[str] = None
    gdrive_service_account_json: Optional[str] = None
    gdrive_auto_backup: Optional[bool] = None


class BrandProfileUpdate(BaseModel):
    brand_name: Optional[str] = None
    target_audience: Optional[str] = None
    voice_description: Optional[str] = None
    self_pronouns: Optional[str] = None
    customer_pronouns: Optional[str] = None
    preferred_phrases: Optional[list[str]] = None
    banned_ai_phrases: Optional[list[str]] = None
    emoji_policy: Optional[str] = None
    default_first_comment_template: Optional[str] = None


class ProductCreate(BaseModel):
    code: str
    name: str
    category: str = "yen_chung"
    is_flagship: bool = True
    specs: dict[str, Any] = Field(default_factory=dict)
    selling_points: list[str] = Field(default_factory=list)
    usage_notes: str = ""
    price_range: str = ""


class VoiceSampleCreate(BaseModel):
    title: str
    content: str
    source_type: str = "manual_note"
    pillar_hint: str = "kien_thuc"


class PolicyRuleCreate(BaseModel):
    rule_type: str = "health_claim"
    pattern: str
    severity: str = "warn"
    reason: str
    safe_alternative: str = ""


class GenerateDraftRequest(BaseModel):
    pillar_slug: Optional[str] = None
    product_id: Optional[str] = None
    custom_topic: Optional[str] = None
    extra_notes: Optional[str] = None
    scheduled_at: Optional[str] = None


class WeeklyPlanRequest(BaseModel):
    count: int = Field(default=4, ge=1, le=7)
    start_date: Optional[str] = None


class PostUpdateRequest(BaseModel):
    topic: Optional[str] = None
    caption: Optional[str] = None
    first_comment: Optional[str] = None
    scheduled_at: Optional[str] = None
    media_ids: Optional[list[str]] = None


class PostApproveRequest(BaseModel):
    scheduled_at: Optional[str] = None
    caption: Optional[str] = None
    first_comment: Optional[str] = None
    media_ids: Optional[list[str]] = None


class PostRejectRequest(BaseModel):
    reason: str = ""


class PostRegenerateRequest(BaseModel):
    instruction: str = "Viết ngắn gọn, tự nhiên và gần gũi hơn như người thật gõ điện thoại"


class PolicyCheckRequest(BaseModel):
    caption: str
    first_comment: str = ""


class GoogleDriveSyncRequest(BaseModel):
    folder_id_or_url: Optional[str] = None
    source_type: str = "original"
    product_codes: list[str] = Field(default_factory=list)
    add_watermark: bool = True
    max_files: int = Field(default=20, ge=1, le=50)
