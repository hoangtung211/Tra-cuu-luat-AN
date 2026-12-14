import base64
import json
import random
import re
from typing import Any, Optional

from app.config import settings
from app.db import cosine_similarity
from app.services.policy_engine import evaluate_post, extract_hook, move_links_to_first_comment


def _get_genai_client():
    if not settings.GEMINI_API_KEY:
        return None
    try:
        from google import genai

        return genai.Client(api_key=settings.GEMINI_API_KEY)
    except Exception:
        return None


def embed_text(text: str) -> list[float]:
    """Generate vector embedding using gemini-embedding-001 when API key is configured."""
    client = _get_genai_client()
    if not client or not text.strip():
        return []
    try:
        resp = client.models.embed_content(
            model=settings.GEMINI_EMBEDDING_MODEL,
            contents=text[:3000],
        )
        if getattr(resp, "embeddings", None):
            values = getattr(resp.embeddings[0], "values", None)
            if values:
                return list(values)
    except Exception:
        pass
    return []


def select_voice_samples(
    voices: list[dict[str, Any]],
    pillar_slug: str,
    topic: str = "",
    limit: int = 3,
) -> list[dict[str, Any]]:
    if not voices:
        return []

    query_vec = embed_text(f"{pillar_slug} {topic}") if topic else []

    scored: list[tuple[float, dict[str, Any]]] = []
    for v in voices:
        score = 0.0
        if v.get("pillar_hint") == pillar_slug:
            score += 0.45
        if v.get("performance_score"):
            score += min(0.25, float(v["performance_score"]) / 400.0)
        v_emb = v.get("embedding") or []
        if query_vec and v_emb:
            score += cosine_similarity(query_vec, v_emb)
        else:
            # Lightweight lexical overlap fallback
            words = set(re.findall(r"\w+", (topic or "").lower()))
            content_words = set(re.findall(r"\w+", (v.get("content") or "").lower()))
            if words:
                score += 0.3 * (len(words & content_words) / max(1, len(words)))
        scored.append((score, v))

    scored.sort(key=lambda x: x[0], reverse=True)
    return [item[1] for item in scored[:limit]]


def _extract_json_block(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    if not text:
        return {}
    # Strip markdown fences if model wrapped JSON
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.DOTALL)
    if fenced:
        text = fenced.group(1)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        brace_match = re.search(r"\{.*\}", text, flags=re.DOTALL)
        if brace_match:
            try:
                return json.loads(brace_match.group(0))
            except json.JSONDecodeError:
                return {}
        return {}


def _build_writer_prompt(
    brand: dict[str, Any],
    pillar: dict[str, Any],
    product: Optional[dict[str, Any]],
    samples: list[dict[str, Any]],
    custom_topic: Optional[str] = None,
    extra_notes: Optional[str] = None,
) -> str:
    samples_text = "\n\n---\n\n".join(
        f"[Bài mẫu {i+1} - {s.get('title') or 'Bài thật'}]\n{s.get('content', '')}"
        for i, s in enumerate(samples)
    )
    if not samples_text:
        samples_text = "(Chưa có bài mẫu — hãy viết mộc mạc, gần gũi như chủ shop gia đình chia sẻ thật)"

    product_block = "Không cố định sản phẩm cụ thể, xoay quanh Yến chưng tươi / Yến baby của nhà làm."
    if product:
        product_block = (
            f"- Tên sản phẩm: {product['name']} (nhóm: {product['category']})\n"
            f"- Thông số: {json.dumps(product.get('specs', {}), ensure_ascii=False)}\n"
            f"- Điểm nổi bật thật: {'; '.join(product.get('selling_points', []))}\n"
            f"- Cách dùng/bảo quản: {product.get('usage_notes', '')}\n"
            f"- Mức giá tham khảo: {product.get('price_range', '')}"
        )

    banned_str = ", ".join(brand.get("banned_ai_phrases", []))
    preferred_str = ", ".join(brand.get("preferred_phrases", []))

    return f"""Bạn là trợ lý viết bài Facebook nội bộ cho thương hiệu: {brand['brand_name']}.
Nhiệm vụ của bạn là viết 1 bài đăng Facebook tự nhiên 100% giống CHÍNH CHỦ PAGE TỰ GÕ BẰNG ĐIỆN THOẠI, tuyệt đối KHÔNG mang mùi AI, KHÔNG văn mẫu quảng cáo.

1. THÔNG TIN THƯƠNG HIỆU & VĂN PHONG:
- Tệp khách hàng: {brand['target_audience']}
- Giọng văn: {brand['voice_description']}
- Xưng hô: tự xưng "{brand['self_pronouns']}", gọi khách là "{brand['customer_pronouns']}"
- Cụm từ hay dùng tự nhiên: {preferred_str}
- TUYỆT ĐỐI CẤM dùng các cụm từ mùi AI: {banned_str}
- Quy tắc Emoji: {brand.get('emoji_policy', 'minimal')} (tối đa 0-2 emoji nhẹ hoặc không dùng emoji nếu không cần thiết).

2. HỌC ĐÚNG NHỊP ĐIỆU TỪ BÀI VIẾT THẬT CỦA CHỦ PAGE:
{samples_text}

3. YÊU CẦU BÀI VIẾT LẦN NÀY:
- Trụ cột nội dung: {pillar['name']} ({pillar['slug']})
- Hướng dẫn trụ cột: {pillar.get('prompt_instructions', '')}
- Sản phẩm trọng tâm:
{product_block}
- Chủ đề cụ thể (nếu có): {custom_topic or 'Tự chọn 1 góc nhìn đời thường, mới mẻ và hữu ích với mẹ bỉm / khách mua yến'}
- Ghi chú thêm từ chủ Page: {extra_notes or 'Không có'}

4. LUẬT CHỐNG FLOP & CHÍNH SÁCH FACEBOOK (BẮT BUỘC):
- KHÔNG khẳng định chữa bệnh / cam kết y tế (CẤM: trị biếng ăn, chữa ho, hết ốm vặt, cam kết tăng cân, thần dược, 100% hiệu quả). Chỉ nói về dinh dưỡng nhẹ nhàng, dễ ăn, vị thanh, chưng tươi không chất bảo quản.
- KHÔNG câu tương tác thô thiển (CẤM: "comment chấm", "like share ngay", "tag bạn bè").
- KHÔNG chèn link web/Shopee/Zalo vào caption chính. Nếu cần lời mời tư vấn, bảng giá hoặc hướng dẫn đặt hàng, hãy đưa sang trường "first_comment".
- 2 dòng đầu tiên (Hook) phải trực diện, gần gũi, tạo tò mò nhẹ để khách bấm "Xem thêm".
- Ngắt đoạn ngắn 2-3 câu mỗi đoạn, thoáng mắt trên điện thoại. Độ dài 120-230 từ. Dùng tối đa 0-2 hashtag (hoặc không cần).

Trả về DUY NHẤT một JSON hợp lệ với đúng 4 khóa:
{{
  "topic": "Tiêu đề tóm tắt ngắn gọn dưới 80 ký tự",
  "caption": "Toàn bộ nội dung bài đăng Facebook đã ngắt đoạn sạch sẽ",
  "first_comment": "Nội dung bình luận đầu tiên tự nhiên (để trống nếu bài không cần CTA)",
  "media_keywords": ["2-4 từ khóa tiếng Việt mô tả ảnh phù hợp nhất với bài này"]
}}"""


def _call_gemini_json(prompt: str) -> Optional[dict[str, Any]]:
    client = _get_genai_client()
    if not client:
        return None
    schema = {
        "type": "object",
        "properties": {
            "topic": {"type": "string"},
            "caption": {"type": "string"},
            "first_comment": {"type": "string"},
            "media_keywords": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["topic", "caption", "first_comment", "media_keywords"],
    }
    try:
        interaction = client.interactions.create(
            model=settings.GEMINI_MODEL,
            input=prompt,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": schema,
            },
        )
        raw = getattr(interaction, "output_text", None) or ""
        parsed = _extract_json_block(raw)
        if parsed.get("caption"):
            return parsed
    except Exception:
        # Retry once without strict schema enforcement in case SDK/model rejects schema field
        try:
            interaction = client.interactions.create(
                model=settings.GEMINI_MODEL,
                input=prompt,
            )
            raw = getattr(interaction, "output_text", None) or ""
            parsed = _extract_json_block(raw)
            if parsed.get("caption"):
                return parsed
        except Exception:
            return None
    return None


def _fallback_yensao_draft(
    brand: dict[str, Any],
    pillar: dict[str, Any],
    product: Optional[dict[str, Any]],
    custom_topic: Optional[str] = None,
    extra_notes: Optional[str] = None,
) -> dict[str, Any]:
    """Natural Vietnamese drafts tailored for Yến Chưng & Yến Baby when GEMINI_API_KEY is not set."""
    slug = pillar.get("slug", "kien_thuc")
    prod_name = product["name"] if product else "Yến Baby Chưng Tươi"
    prod_cat = product["category"] if product else "yen_baby"
    default_fc = brand.get(
        "default_first_comment_template",
        "Các mẹ cần tư vấn vị yến phù hợp cho bé hoặc đặt hũ chưng mới cứ nhắn tin trực tiếp cho nhà em nhé!",
    )

    library: dict[str, list[dict[str, Any]]] = {
        "kien_thuc": [
            {
                "topic": "Bé mấy tuổi bắt đầu dùng được Yến Baby chưng tươi?",
                "caption": (
                    "Câu hỏi nhà em nhận được nhiều nhất tuần này từ các mẹ có con nhỏ: 'Bé nhà chị 10 tháng ăn yến được chưa em?'\n\n"
                    "Thực ra nhà em luôn tư vấn rất kỹ chứ không khuyên các mẹ mua vội đâu ạ:\n"
                    "- Bé dưới 1 tuổi hệ tiêu hóa còn non, sữa vẫn là nguồn dinh dưỡng chính nên các mẹ chưa cần cho dùng yến nhé.\n"
                    "- Từ 1 tuổi trở lên, mẹ có thể tập cho bé làm quen dần bằng Yến Baby sợi mềm nhuyễn, mỗi lần nửa hũ 70ml (tuần 2-3 lần) để xem bé hợp vị không.\n"
                    "- Nên chọn vị không đường hoặc đường phèn thật nhạt để giữ nguyên vị giác tự nhiên cho con.\n\n"
                    "Mẹ nào đang chuẩn bị tập cho bé ăn yến lần đầu cứ lưu lại mốc này cho yên tâm nha."
                ),
                "first_comment": default_fc,
                "media_keywords": ["yen_baby", "be_an", "hu_yen"],
            },
            {
                "topic": "Vì sao không nên cho bé ăn yến ngay sát bữa cơm chính?",
                "caption": (
                    "Có mẹ nhắn kể với em: 'Sao hôm qua cho bé ăn hũ yến lúc 5h chiều, tới 6h tối bạn ấy lại bỏ cơm em ơi?'\n\n"
                    "Đúng luôn các mẹ ạ, yến tuy nhẹ bụng nhưng khá giàu đạm nên ăn sát bữa chính rất dễ làm bé có cảm giác ngang bụng.\n\n"
                    "Kinh nghiệm nhà em hay dặn các mẹ chọn 1 trong 2 khung giờ này:\n"
                    "1. Buổi tối sau bữa cơm ít nhất 1.5 tiếng, trước khi đi ngủ khoảng 1 tiếng.\n"
                    "2. Buổi sáng sau khi ngủ dậy, trước bữa sáng 20-30 phút.\n\n"
                    "Ăn đúng giờ vừa giúp bé không bị bỏ bữa chính, vừa để cơ thể hấp thu trọn vẹn hũ yến hơn."
                ),
                "first_comment": "Nhà em có sẵn Yến Baby hũ 70ml sợi mềm mịn, vị đường phèn thanh nhẹ hoặc không đường. Mẹ cần tư vấn nhắn tin em nhé!",
                "media_keywords": ["yen_baby", "kien_thuc", "hu_70ml"],
            },
            {
                "topic": "Cách phân biệt hũ yến chưng thật sợi với yến pha loãng",
                "caption": (
                    "Nhiều khách lần đầu mở hũ yến chưng tươi nhà em hay ngạc nhiên hỏi sao nhìn đặc sợi vậy.\n\n"
                    "Thực ra cả nhà có thể kiểm tra rất dễ ngay tại nhà khi mở nắp bất kỳ hũ yến nào:\n"
                    "- Múc muỗng lên thấy sợi yến tơi mềm, có độ đàn hồi nhẹ chứ không cứng giòn sần sật như rau câu hay mủ trôm.\n"
                    "- Mùi thơm rất dịu (hơi thoang thoảng mùi lòng trắng trứng nhẹ đặc trưng của yến thật), không nồng mùi hương liệu.\n"
                    "- Nước yến trong, ngọt thanh nhẹ ở cổ họng chứ không ngọt khé.\n\n"
                    "Mua yến cho con hay biếu ông bà, cứ để ý 3 điểm nhỏ này là chọn chuẩn ngay ạ."
                ),
                "first_comment": default_fc,
                "media_keywords": ["yen_chung", "soi_yen", "can_canh"],
            },
        ],
        "hau_truong": [
            {
                "topic": "6h sáng ở góc bếp chưng yến tươi gửi khách",
                "caption": (
                    "6h sáng nay cả nhà dậy chưa, chứ bếp nhà em đã thơm lừng mùi táo đỏ với lá dứa rồi ạ.\n\n"
                    "Làm yến chưng thủ công cực nhất là khâu nhặt sạch lông tơ với tiệt trùng từng hũ thủy tinh, nhưng nhìn mẻ yến chín tới, sợi nở đều tăm tắp trong veo là thấy xứng đáng liền.\n\n"
                    "Nhà em giữ đúng nguyên tắc cũ: khách đặt tới đâu mới cân yến chưng tới đó, tuyệt đối không làm sẵn để đông rồi hâm lại. Nhờ vậy hũ yến giao tới tay các mẹ lúc nào cũng còn ấm nhẹ hoặc vừa kịp mát.\n\n"
                    "Chúc cả nhà một ngày mới thật nhẹ nhàng và nhiều năng lượng nhé."
                ),
                "first_comment": "Hôm nay bếp em có dư 6 hũ Yến chưng đường phèn hạt chia và 5 hũ Yến baby ít đường giao chiều nay, cả nhà nhắn tin em giữ phần nha!",
                "media_keywords": ["quy_trinh", "chung_yen", "yen_chung"],
            },
            {
                "topic": "Chưng riêng từng hũ Yến Baby không đường theo lời dặn của mẹ",
                "caption": (
                    "Sáng nay có đơn 6 hũ Yến Baby mà mẹ dặn kỹ: 'Em ơi bé nhà chị mới 14 tháng, em chưng không đường và cắt sợi mềm thêm chút giúp chị nha'.\n\n"
                    "Làm hàng thủ công có cái thích nhất là chiều được đúng khẩu vị từng bé như vậy đó các mẹ.\n\n"
                    "Mỗi hũ cho bé nhỏ nhà em đều cân chuẩn lượng yến, lọc kỹ từng cọng tơ nhỏ rồi dán nhãn ghi rõ ngày chưng trên nắp để mẹ dễ theo dõi trong tủ lạnh.\n\n"
                    "Nhà mình cũng có con nhỏ nên cứ làm kỹ y như làm cho con mình ăn vậy thôi."
                ),
                "first_comment": default_fc,
                "media_keywords": ["yen_baby", "quy_trinh", "dong_goi"],
            },
        ],
        "feedback": [
            {
                "topic": "Mẹ bé Sóc quay lại đặt set Yến Baby thứ 3 trong tháng",
                "caption": (
                    "Vui nhất khi làm đồ ăn uống là nhìn thấy khách quen quay lại nhắn đúng một câu gọn lỏn: 'Em ơi mai chưng cho chị thêm 6 hũ yến baby ít đường như cũ nha'.\n\n"
                    "Chị khách kể trước đây mua yến đóng hũ sẵn ngoài tiệm ngọt quá nên bé chỉ nếm một thìa rồi lắc đầu. Đổi sang hũ yến chưng tươi nhà em vị thanh dịu hơn, sợi lại mềm dễ nuốt nên tối nào tới giờ ăn phụ bạn nhỏ cũng hợp tác rất ngoan.\n\n"
                    "Cảm ơn các mẹ đã luôn tin tưởng gian bếp nhỏ của nhà em suốt thời gian qua ạ."
                ),
                "first_comment": default_fc,
                "media_keywords": ["feedback", "yen_baby", "hu_yen"],
            },
        ],
        "tuong_tac": [
            {
                "topic": "Các mẹ hay chọn vị yến nào cho bé nhỏ dễ ăn nhất?",
                "caption": (
                    "Sáng nay đứng cân nguyên liệu chưng mẻ mới, em chợt để ý gu ăn yến của mấy bạn nhỏ cũng thú vị lắm các mẹ ạ.\n\n"
                    "Có bé chỉ mê vị đường phèn thanh nhẹ truyền thống, có bé lại thích thêm chút hạt chia nhai lách tách vui miệng, còn mấy bạn mới hơn 1 tuổi thì các mẹ hay chọn vị mộc không đường.\n\n"
                    "Không biết bé nhà các mẹ đang thích ăn vị nào nhất, hay các mẹ hay chưng kèm táo đỏ/hạt sen cho con?"
                ),
                "first_comment": "",
                "media_keywords": ["yen_baby", "yen_chung", "hu_yen"],
            },
        ],
        "ban_hang": [
            {
                "topic": f"Mẻ {prod_name} chưng mới hôm nay sẵn sàng giao nóng",
                "caption": (
                    f"Hôm nay nhà em lên lịch chưng mẻ mới cho 2 dòng được các mẹ đặt nhiều nhất tuần này: Yến Baby sợi mềm cho bé và {prod_name} cho cả nhà.\n\n"
                    "Điểm khách quen ưng nhất ở bếp nhà em vẫn là:\n"
                    "- Yến thật đậm sợi, chưng mới hoàn toàn trong ngày.\n"
                    "- Không chất bảo quản, không pha độn rau câu hay mủ trôm.\n"
                    "- Tùy chỉnh độ ngọt (ít đường / không đường) riêng cho bé nhỏ và người lớn tuổi.\n\n"
                    "Set 6 hũ có kèm hộp quai xách gọn gàng, cả nhà mua để tủ lạnh ăn dần trong tuần hay mang biếu ông bà đều rất lịch sự và yên tâm."
                ),
                "first_comment": f"Bảng giá & vị chưng hôm nay ({product.get('price_range', '55.000đ - 95.000đ/hũ') if product else '55.000đ - 95.000đ/hũ'}): Cả nhà nhắn tin trực tiếp cho Page để em lên đơn chưng nóng giao trong ngày nhé!",
                "media_keywords": [prod_cat, "hu_yen", "qua_bieu"],
            },
        ],
    }

    candidates = library.get(slug, library["kien_thuc"])
    chosen = dict(random.choice(candidates))
    if custom_topic:
        chosen["topic"] = custom_topic
        chosen["caption"] = f"{custom_topic}\n\n" + chosen["caption"]
    if extra_notes:
        chosen["caption"] = chosen["caption"] + f"\n\n(Ghi chú thêm: {extra_notes})"
    return chosen


def generate_post_draft(
    ctx: dict[str, Any],
    pillar: dict[str, Any],
    product: Optional[dict[str, Any]] = None,
    custom_topic: Optional[str] = None,
    extra_notes: Optional[str] = None,
) -> dict[str, Any]:
    brand = ctx["brand"]
    rules = ctx["rules"]
    voices = ctx["voices"]

    samples = select_voice_samples(voices, pillar["slug"], custom_topic or pillar["name"], limit=3)
    prompt = _build_writer_prompt(brand, pillar, product, samples, custom_topic, extra_notes)

    generated = _call_gemini_json(prompt)
    used_ai = generated is not None
    if not generated:
        generated = _fallback_yensao_draft(brand, pillar, product, custom_topic, extra_notes)

    caption = (generated.get("caption") or "").strip()
    first_comment = (generated.get("first_comment") or "").strip()
    caption, first_comment, _ = move_links_to_first_comment(caption, first_comment)

    policy_res = evaluate_post(caption, first_comment, rules, brand)

    # Second-pass automatic De-AI / Policy rewrite if Gemini produced any 'fail' finding
    if used_ai and policy_res["policy_status"] == "fail":
        issues_desc = "\n".join(
            f"- Tránh '{f['matched_text']}': {f['reason']} -> Thay bằng: {f['safe_alternative']}"
            for f in policy_res["findings"]
        )
        rewrite_prompt = (
            f"Hãy viết lại bài Facebook sau để xử lý triệt để các lỗi chính sách/mùi AI bên dưới, "
            f"nhưng vẫn giữ nguyên văn phong tự nhiên mộc mạc của {brand['brand_name']}.\n\n"
            f"LỖI CẦN SỬA:\n{issues_desc}\n\n"
            f"BÀI CŨ:\n{caption}\n\n"
            f"FIRST COMMENT:\n{first_comment}\n\n"
            f"Trả về JSON gồm: topic, caption, first_comment, media_keywords."
        )
        rewritten = _call_gemini_json(rewrite_prompt)
        if rewritten and rewritten.get("caption"):
            caption = rewritten["caption"].strip()
            first_comment = (rewritten.get("first_comment") or first_comment).strip()
            caption, first_comment, _ = move_links_to_first_comment(caption, first_comment)
            policy_res = evaluate_post(caption, first_comment, rules, brand)

    return {
        "topic": (generated.get("topic") or custom_topic or pillar["name"])[:240],
        "hook_text": extract_hook(caption),
        "caption": caption,
        "first_comment": first_comment,
        "media_keywords": generated.get("media_keywords") or [pillar["slug"]],
        "policy_status": policy_res["policy_status"],
        "policy_findings": policy_res["findings"],
        "naturalness_score": policy_res["naturalness_score"],
        "used_gemini": used_ai,
    }


def regenerate_post_draft(
    ctx: dict[str, Any],
    post: dict[str, Any],
    instruction: str,
) -> dict[str, Any]:
    brand = ctx["brand"]
    rules = ctx["rules"]
    samples = select_voice_samples(
        ctx["voices"], post.get("pillar_slug") or "kien_thuc", post.get("topic") or "", limit=2
    )
    samples_block = "\n\n".join(s["content"] for s in samples)

    prompt = f"""Bạn đang chỉnh sửa lại 1 bài đăng Facebook cho Page {brand['brand_name']} (chuyên Yến chưng & Yến baby).
YÊU CẦU CHỈNH SỬA TỪ CHỦ PAGE: {instruction}

VĂN PHONG MẪU THẬT CỦA CHỦ PAGE:
{samples_block}

BÀI HIỆN TẠI:
Tiêu đề: {post.get('topic', '')}
Caption:
{post.get('caption', '')}
First Comment:
{post.get('first_comment', '')}

QUY TẮC BẮT BUỘC:
- Giữ giọng tự nhiên, không mùi AI, không cam kết chữa bệnh (trị biếng ăn, hết ốm vặt, chữa ho).
- Không chèn link ngoài vào caption chính.
- Trả về JSON gồm 4 khóa: topic, caption, first_comment, media_keywords."""

    rewritten = _call_gemini_json(prompt)
    if rewritten and rewritten.get("caption"):
        caption = rewritten["caption"].strip()
        first_comment = (rewritten.get("first_comment") or post.get("first_comment") or "").strip()
        topic = (rewritten.get("topic") or post.get("topic") or "").strip()
        used_ai = True
    else:
        # Clean local rewrite fallback when Gemini API key is not configured
        lines = [ln.strip() for ln in (post.get("caption") or "").splitlines() if ln.strip()]
        if "ngắn" in instruction.lower() and len(lines) > 3:
            caption = "\n\n".join(lines[:3] + [lines[-1]])
        else:
            caption = (post.get("caption") or "").strip()
            if instruction and instruction.lower() not in caption.lower():
                caption = f"{caption}\n\n(Gợi ý chỉnh tay — thêm GEMINI_API_KEY để AI viết lại tự động theo lệnh: '{instruction}')"
        first_comment = post.get("first_comment") or ""
        topic = post.get("topic") or ""
        used_ai = False

    caption, first_comment, _ = move_links_to_first_comment(caption, first_comment)
    policy_res = evaluate_post(caption, first_comment, rules, brand)

    return {
        "topic": topic[:240],
        "hook_text": extract_hook(caption),
        "caption": caption,
        "first_comment": first_comment,
        "policy_status": policy_res["policy_status"],
        "policy_findings": policy_res["findings"],
        "naturalness_score": policy_res["naturalness_score"],
        "used_gemini": used_ai,
    }


def analyze_image_with_vision(
    image_bytes: bytes,
    mime_type: str,
    products: list[dict[str, Any]],
) -> dict[str, Any]:
    """Use Gemini multimodal Interactions API to describe and auto-tag uploaded bird's nest photos."""
    client = _get_genai_client()
    product_codes = [p["code"] for p in products]
    if not client:
        return {
            "ai_description": "Ảnh sản phẩm Yến sào / Yến chưng nhà làm (chưa bật GEMINI_API_KEY để AI tự mô tả ảnh).",
            "tags": ["yen_sao", "anh_san_pham"],
            "product_codes": [],
        }

    b64 = base64.b64encode(image_bytes).decode("utf-8")
    prompt = (
        "Mô tả ngắn gọn bức ảnh này cho kho ảnh Marketing của shop Yến sào (Yến chưng & Yến baby). "
        f"Các mã sản phẩm hiện có: {', '.join(product_codes)}. "
        "Trả về JSON hợp lệ gồm: "
        '{"ai_description": "mô tả 1-2 câu tiếng Việt về nội dung ảnh", '
        '"tags": ["3-5 tag tiếng Việt không dấu dạng snake_case như hu_yen, soi_yen, be_an, dong_goi, feedback, quy_trinh"], '
        '"product_codes": ["chọn các mã sản phẩm phù hợp từ danh sách trên hoặc mảng rỗng"]}'
    )
    try:
        interaction = client.interactions.create(
            model=settings.GEMINI_MODEL,
            input=[
                {"type": "image", "mime_type": mime_type, "data": b64},
                {"type": "text", "text": prompt},
            ],
        )
        parsed = _extract_json_block(getattr(interaction, "output_text", "") or "")
        return {
            "ai_description": parsed.get("ai_description") or "Ảnh kho Media Yến sào",
            "tags": parsed.get("tags") if isinstance(parsed.get("tags"), list) else ["yen_sao"],
            "product_codes": [
                c for c in (parsed.get("product_codes") or []) if c in product_codes
            ],
        }
    except Exception:
        return {
            "ai_description": "Ảnh kho Media Yến sào",
            "tags": ["yen_sao"],
            "product_codes": [],
        }
