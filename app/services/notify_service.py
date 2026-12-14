import asyncio
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any, Optional

from app.config import settings
from app.db import create_notification, get_conn
from app.security import decrypt_secret


def _send_smtp_sync(
    host: str,
    port: int,
    username: str,
    password: str,
    to_email: str,
    subject: str,
    plain_body: str,
    html_body: str,
) -> None:
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = f"Yến Sào FB Studio <{username}>"
    msg["To"] = to_email

    msg.attach(MIMEText(plain_body, "plain", "utf-8"))
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=15) as server:
            server.login(username, password)
            server.sendmail(username, [to_email], msg.as_string())
    else:
        with smtplib.SMTP(host, port, timeout=15) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(username, password)
            server.sendmail(username, [to_email], msg.as_string())


def _build_email_html(title: str, message: str, level: str = "info", cta_url: str = "") -> str:
    accent = {
        "success": "#15803d",
        "warn": "#b45309",
        "error": "#b91c1c",
    }.get(level, "#b57c29")

    url = cta_url or settings.PUBLIC_BASE_URL
    paragraphs = "".join(
        f"<p style='margin:0 0 10px 0;color:#3f3126;line-height:1.6;'>{line}</p>"
        for line in message.splitlines()
        if line.strip()
    )
    return f"""
    <div style="font-family:Arial,sans-serif;background:#faf6f0;padding:24px;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e9dfd0;border-radius:14px;overflow:hidden;">
        <div style="background:{accent};color:#ffffff;padding:16px 20px;">
          <div style="font-size:12px;opacity:0.9;">Yến Sào FB Marketing Studio</div>
          <h2 style="margin:4px 0 0 0;font-size:18px;">{title}</h2>
        </div>
        <div style="padding:20px;">
          {paragraphs}
          <div style="margin-top:18px;">
            <a href="{url}" style="display:inline-block;background:#b57c29;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:bold;font-size:14px;">
              Mở Webapp để xem &amp; duyệt ngay
            </a>
          </div>
        </div>
        <div style="padding:12px 20px;background:#faf6f0;font-size:12px;color:#706053;border-top:1px solid #f0e7d8;">
          Thông báo tự động từ trợ lý đăng bài Yến Sào nội bộ.
        </div>
      </div>
    </div>
    """


def _get_smtp_config(page: dict[str, Any]) -> Optional[dict[str, Any]]:
    if not page.get("email_notifications_enabled", True):
        return None
    user = (page.get("smtp_user") or "").strip()
    raw_pass = page.get("smtp_password_encrypted") or ""
    password = decrypt_secret(raw_pass) if raw_pass else ""
    to_email = (page.get("notify_email_to") or user).strip()
    if not user or not password or not to_email:
        return None
    return {
        "host": (page.get("smtp_host") or "smtp.gmail.com").strip(),
        "port": int(page.get("smtp_port") or 587),
        "user": user,
        "password": password,
        "to_email": to_email,
    }


async def notify_user(
    page: dict[str, Any],
    title: str,
    message: str,
    level: str = "info",
    related_post_id: Optional[str] = None,
    cta_url: str = "",
) -> dict[str, Any]:
    """Always persist an in-app Web notification, and also email via Gmail SMTP when configured."""
    notif = create_notification(
        page_id=page["id"],
        title=title,
        message=message,
        level=level,
        related_post_id=related_post_id,
        email_sent=False,
    )

    smtp_cfg = _get_smtp_config(page)
    if smtp_cfg:
        html_body = _build_email_html(title, message, level=level, cta_url=cta_url)
        try:
            await asyncio.to_thread(
                _send_smtp_sync,
                smtp_cfg["host"],
                smtp_cfg["port"],
                smtp_cfg["user"],
                smtp_cfg["password"],
                smtp_cfg["to_email"],
                f"[Yến Sào Studio] {title}",
                f"{title}\n\n{message}\n\nMở Webapp: {cta_url or settings.PUBLIC_BASE_URL}",
                html_body,
            )
            with get_conn() as conn:
                conn.execute(
                    "UPDATE notifications SET email_sent = 1 WHERE id = ?", (notif["id"],)
                )
            notif["email_sent"] = True
        except Exception:
            # Never break main publish/draft flow if SMTP fails; web notification is already saved
            pass

    return notif


async def send_test_email(page: dict[str, Any]) -> dict[str, Any]:
    smtp_cfg = _get_smtp_config({**page, "email_notifications_enabled": True})
    if not smtp_cfg:
        return {
            "ok": False,
            "message": "Chưa điền đủ Gmail gửi, App Password (16 ký tự) và Email nhận thông báo.",
        }

    title = "Kiểm tra kết nối Email thành công!"
    message = (
        "Xin chào bạn,\n"
        "Webapp Yến Sào FB Marketing Studio đã kết nối Gmail SMTP thành công.\n"
        "Từ nay khi có loạt 4 bài tuần mới chờ duyệt, hoặc khi bài đã tự động đăng lên Page, bạn sẽ nhận thông báo ngay tại đây và trên Webapp."
    )
    try:
        await asyncio.to_thread(
            _send_smtp_sync,
            smtp_cfg["host"],
            smtp_cfg["port"],
            smtp_cfg["user"],
            smtp_cfg["password"],
            smtp_cfg["to_email"],
            f"[Yến Sào Studio] {title}",
            message,
            _build_email_html(title, message, level="success"),
        )
        create_notification(
            page_id=page["id"],
            title=title,
            message=f"Đã gửi thử email tới {smtp_cfg['to_email']} thành công.",
            level="success",
            email_sent=True,
        )
        return {
            "ok": True,
            "message": f"Đã gửi email thử nghiệm thành công tới {smtp_cfg['to_email']}! Hãy kiểm tra hộp thư đến.",
        }
    except smtplib.SMTPAuthenticationError:
        return {
            "ok": False,
            "message": "Sai tài khoản hoặc App Password Gmail. Lưu ý: Google yêu cầu dùng 'Mật khẩu ứng dụng' (16 ký tự tạo trong Google Account > Bảo mật > Xác minh 2 bước), không dùng mật khẩu đăng nhập Gmail thường.",
        }
    except Exception as exc:
        return {"ok": False, "message": f"Lỗi gửi email SMTP: {exc}"}
