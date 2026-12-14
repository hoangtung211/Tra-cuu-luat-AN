import re
from typing import Any

URL_REGEX = re.compile(r"(https?://\S+|www\.\S+|shopee\.vn/\S+|zalo\.me/\S+)", re.IGNORECASE)
EMOJI_REGEX = re.compile(
    "["
    "\U0001F300-\U0001F9FF"
    "\U00002600-\U000027BF"
    "\U0001FA70-\U0001FAFF"
    "]",
    flags=re.UNICODE,
)


def extract_hook(caption: str, max_chars: int = 180) -> str:
    lines = [ln.strip() for ln in (caption or "").splitlines() if ln.strip()]
    if not lines:
        return ""
    hook = lines[0]
    if len(hook) < 60 and len(lines) > 1:
        hook = f"{hook}\n{lines[1]}"
    if len(hook) > max_chars:
        hook = hook[: max_chars - 3].rstrip() + "..."
    return hook


def move_links_to_first_comment(caption: str, first_comment: str = "") -> tuple[str, str, list[str]]:
    found_links = URL_REGEX.findall(caption or "")
    if not found_links:
        return caption, first_comment, []

    cleaned_caption = URL_REGEX.sub("", caption).strip()
    cleaned_caption = re.sub(r"[ \t]{2,}", " ", cleaned_caption)
    cleaned_caption = re.sub(r"\n{3,}", "\n\n", cleaned_caption)

    updated_comment = (first_comment or "").strip()
    for link in found_links:
        if link not in updated_comment:
            updated_comment = f"{updated_comment}\n{link}".strip()

    return cleaned_caption, updated_comment, found_links


def evaluate_post(
    caption: str,
    first_comment: str,
    rules: list[dict[str, Any]],
    brand: dict[str, Any],
) -> dict[str, Any]:
    """Check caption against Facebook Yến sào health claims, engagement bait, links & AI clichés."""
    text = caption or ""
    findings: list[dict[str, Any]] = []
    naturalness = 95

    # 1. Database policy rules (health_claim, engagement_bait, spam, ai_cliche)
    for rule in rules:
        if not rule.get("is_active", 1):
            continue
        pattern = rule.get("pattern", "")
        if not pattern:
            continue
        try:
            matches = list(re.finditer(pattern, text, flags=re.IGNORECASE))
        except re.error:
            continue
        if matches:
            matched_samples = sorted({m.group(0) for m in matches})
            severity = rule.get("severity", "warn")
            findings.append(
                {
                    "rule_id": rule.get("id"),
                    "rule_type": rule.get("rule_type", "warn"),
                    "severity": severity,
                    "matched_text": ", ".join(matched_samples[:3]),
                    "reason": rule.get("reason", ""),
                    "safe_alternative": rule.get("safe_alternative", ""),
                    "pattern": pattern,
                }
            )
            if severity == "block":
                naturalness -= 18
            elif rule.get("rule_type") == "ai_cliche":
                naturalness -= 15
            else:
                naturalness -= 10

    # 2. Brand banned AI phrases
    existing_matches_lower = {f["matched_text"].lower() for f in findings}
    for phrase in brand.get("banned_ai_phrases", []):
        p = (phrase or "").strip()
        if not p:
            continue
        if p.lower() in text.lower() and p.lower() not in existing_matches_lower:
            findings.append(
                {
                    "rule_id": None,
                    "rule_type": "ai_cliche",
                    "severity": "warn",
                    "matched_text": p,
                    "reason": "Cụm từ nằm trong danh sách từ 'mùi AI' bạn muốn tránh.",
                    "safe_alternative": "Viết lại bằng câu nói chuyện tự nhiên hàng ngày",
                    "pattern": re.escape(p),
                }
            )
            naturalness -= 12

    # 3. Emoji density check (chống mùi AI spam icon)
    emojis = EMOJI_REGEX.findall(text)
    emoji_policy = brand.get("emoji_policy", "minimal")
    max_emojis = 0 if emoji_policy == "none" else (4 if emoji_policy == "minimal" else 8)
    if len(emojis) > max_emojis:
        findings.append(
            {
                "rule_id": None,
                "rule_type": "ai_cliche",
                "severity": "warn",
                "matched_text": f"{len(emojis)} emoji",
                "reason": f"Bài dùng {len(emojis)} emoji (giới hạn khuyến nghị: ≤ {max_emojis}) dễ tạo cảm giác bài viết công nghiệp/AI.",
                "safe_alternative": "Giữ tối đa 1-3 icon nhẹ nhàng hoặc bỏ bớt icon đầu dòng",
                "pattern": "",
            }
        )
        naturalness -= min(18, (len(emojis) - max_emojis) * 3)

    # 4. Formatting readability check (wall of text hurts dwell time on mobile)
    paragraphs = [p for p in text.split("\n\n") if p.strip()]
    if len(text) > 350 and len(paragraphs) <= 1:
        findings.append(
            {
                "rule_id": None,
                "rule_type": "readability",
                "severity": "warn",
                "matched_text": "Đoạn văn dài chưa ngắt dòng",
                "reason": "Bài viết trên 350 ký tự nhưng chưa tách đoạn dễ làm người dùng điện thoại lướt qua.",
                "safe_alternative": "Tách mỗi 2-3 câu thành một đoạn ngắn thoáng mắt",
                "pattern": "",
            }
        )
        naturalness -= 8

    # 5. Hashtag spam check (Facebook penalizes > 3-5 spammy hashtags)
    hashtags = re.findall(r"#\w+", text)
    if len(hashtags) > 4:
        findings.append(
            {
                "rule_id": None,
                "rule_type": "spam",
                "severity": "warn",
                "matched_text": f"{len(hashtags)} hashtag",
                "reason": "Quá nhiều hashtag làm bài giống spam; Facebook chỉ nên dùng 0-3 hashtag tự nhiên.",
                "safe_alternative": "Giữ tối đa 2-3 hashtag liên quan (#yenchungtuoi #yenbaby) hoặc bỏ hẳn",
                "pattern": "",
            }
        )
        naturalness -= 8

    # 6. Auto-suggest moving links to First Comment
    suggested_caption, suggested_comment, moved_links = move_links_to_first_comment(
        text, first_comment
    )
    if moved_links:
        has_link_rule = any(f["rule_type"] == "spam" and "link" in f["reason"].lower() for f in findings)
        if not has_link_rule:
            findings.append(
                {
                    "rule_id": None,
                    "rule_type": "spam",
                    "severity": "warn",
                    "matched_text": ", ".join(moved_links[:2]),
                    "reason": "Đặt link ngoài ngay trong caption sẽ bị Facebook giảm reach tự nhiên.",
                    "safe_alternative": "Tự động chuyển link xuống Bình luận đầu tiên (First Comment)",
                    "pattern": "",
                }
            )
            naturalness -= 10

    has_block = any(f["severity"] == "block" for f in findings)
    has_warn = any(f["severity"] == "warn" for f in findings)
    policy_status = "fail" if has_block else ("warn" if has_warn else "pass")
    naturalness = max(35, min(99, naturalness))

    return {
        "policy_status": policy_status,
        "naturalness_score": naturalness,
        "hook_text": extract_hook(text),
        "findings": findings,
        "suggested_caption": suggested_caption,
        "suggested_first_comment": suggested_comment,
    }


def apply_safe_autofix(
    caption: str,
    first_comment: str,
    rules: list[dict[str, Any]],
    brand: dict[str, Any],
) -> tuple[str, str]:
    """One-click safe replacement for flagged health claims, links, and excessive emojis."""
    fixed_caption, fixed_comment, _ = move_links_to_first_comment(caption, first_comment)

    for rule in rules:
        if not rule.get("is_active", 1):
            continue
        pattern = rule.get("pattern", "")
        alt = (rule.get("safe_alternative") or "").strip()
        if not pattern or not alt or rule.get("rule_type") == "spam":
            continue
        # Only auto-substitute short concrete phrase replacements (split by '/')
        replacement = alt.split("/")[0].strip()
        if rule.get("rule_type") == "health_claim":
            try:
                fixed_caption = re.sub(pattern, replacement, fixed_caption, flags=re.IGNORECASE)
            except re.error:
                pass

    # Trim excessive emojis if over minimal policy
    if brand.get("emoji_policy", "minimal") == "minimal":
        emojis = list(EMOJI_REGEX.finditer(fixed_caption))
        if len(emojis) > 3:
            # Keep only first 2 emojis
            chars = list(fixed_caption)
            for match in reversed(emojis[2:]):
                del chars[match.start() : match.end()]
            fixed_caption = "".join(chars)
            fixed_caption = re.sub(r"[ \t]{2,}", " ", fixed_caption)

    return fixed_caption.strip(), fixed_comment.strip()
