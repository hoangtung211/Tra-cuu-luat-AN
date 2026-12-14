// Tích hợp Gemini Interactions API (v1beta/interactions) hỗ trợ Google Search Grounding
// và Structured JSON Output phục vụ tra cứu pháp luật & chuẩn hóa tài liệu.

import {
  DEFAULT_GEMINI_MODEL,
  OFFICIAL_LEGAL_DOMAINS,
  WATCHLIST_DOCUMENTS,
  getCategoryLabel,
  getTodayViString,
} from './config.js';
import { callGeminiViaAppsScript } from './drive.js';
import { splitTextIntoChunks } from './file-parser.js';
import { normalizeStatus, searchLocalDocuments } from './storage.js';

const GEMINI_INTERACTIONS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';

const LEGAL_ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    phanHoiTuVan: {
      type: 'string',
      description:
        'Câu trả lời đối thoại tự nhiên, sắc sảo, súc tích như một cán bộ Công an chuyên ngành An ninh (chuyên sâu Người nước ngoài & An ninh mạng) đang trao đổi trực tiếp với đồng đội. Nối tiếp mạch hội thoại trước đó; nếu cần thêm tình tiết (như số ngày quá hạn, loại thị thực, số tiền thiệt hại...) để kết luận chính xác thì hỏi ngắn ở cuối. Tuyệt đối không bịa điều luật hay mức phạt.',
    },
    buocXuLy: {
      type: 'array',
      description:
        'Tối đa 3-5 bước xử lý nghiệp vụ thực chiến, gọn rõ từng ý (lập biên bản gì, xác minh gì, phối hợp PA08/PA05/cấp trên thế nào). Để mảng rỗng [] nếu câu hỏi không cần danh sách bước.',
      items: { type: 'string' },
    },
    canCuPhapLy: {
      type: 'array',
      description: 'Danh sách các văn bản QPPL hoặc tài liệu nội bộ làm căn cứ trực tiếp.',
      items: {
        type: 'object',
        properties: {
          soHieu: { type: 'string', description: 'Số hiệu văn bản hoặc mã tài liệu nội bộ (VD: 282/2025/NĐ-CP, 116/2025/QH15).' },
          tenVanBan: { type: 'string', description: 'Tên văn bản hoặc tên cẩm nang nội bộ.' },
          coQuanBanHanh: { type: 'string', description: 'Cơ quan ban hành / Đơn vị soạn thảo.' },
          dieuKhoanDiem: {
            type: 'string',
            description:
              'Điều, khoản, điểm hoặc mục cụ thể. Nếu chưa xác minh được chính xác thì ghi: "Cần đối chiếu bản gốc".',
          },
          trangThaiHieuLuc: {
            type: 'string',
            enum: ['dang_co_hieu_luc', 'sap_co_hieu_luc', 'het_hieu_luc', 'can_doi_chieu'],
          },
          ghiChuHieuLuc: { type: 'string', description: 'Ghi chú ngắn về hiệu lực hoặc văn bản bị thay thế.' },
        },
        required: [
          'soHieu',
          'tenVanBan',
          'coQuanBanHanh',
          'dieuKhoanDiem',
          'trangThaiHieuLuc',
          'ghiChuHieuLuc',
        ],
      },
    },
    trichDoanGoc: {
      type: 'array',
      description: 'Các trích đoạn nội dung điều/khoản xác minh được từ kho dữ liệu hoặc nguồn chính thống.',
      items: {
        type: 'object',
        properties: {
          tieuDe: { type: 'string' },
          noiDung: { type: 'string' },
          nguon: { type: 'string' },
        },
        required: ['tieuDe', 'noiDung', 'nguon'],
      },
    },
    nguonThamKhao: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tieuDe: { type: 'string' },
          url: { type: 'string' },
        },
        required: ['tieuDe', 'url'],
      },
    },
    cauHoiGoiYTiep: {
      type: 'array',
      description:
        '2 đến 3 gợi ý câu hỏi nối tiếp cực ngắn (dưới 12 từ mỗi câu) sát tình huống đang trao đổi để cán bộ bấm hỏi tiếp ngay (VD: "Nếu họ không hợp tác về trụ sở thì sao?", "Soạn mẫu biên bản làm việc ban đầu").',
      items: { type: 'string' },
    },
  },
  required: [
    'phanHoiTuVan',
    'buocXuLy',
    'canCuPhapLy',
    'trichDoanGoc',
    'nguonThamKhao',
    'cauHoiGoiYTiep',
  ],
};

const NORMALIZE_DOC_SCHEMA = {
  type: 'object',
  properties: {
    soHieu: { type: 'string', description: 'Số hiệu văn bản đúng như bản gốc (nếu nội bộ không có số hiệu ghi rõ mã/tên).' },
    tenVanBan: { type: 'string', description: 'Tên đầy đủ của văn bản.' },
    coQuanBanHanh: { type: 'string', description: 'Cơ quan ban hành.' },
    ngayBanHanh: { type: 'string', description: 'Ngày ban hành (DD/MM/YYYY hoặc rỗng nếu không có trong nguồn).' },
    ngayHieuLuc: { type: 'string', description: 'Ngày có hiệu lực (DD/MM/YYYY hoặc rỗng nếu không có trong nguồn).' },
    trangThaiHieuLuc: {
      type: 'string',
      enum: ['dang_co_hieu_luc', 'sap_co_hieu_luc', 'het_hieu_luc', 'can_doi_chieu'],
    },
    ghiChuHieuLuc: { type: 'string', description: 'Ghi chú hiệu lực / văn bản bị sửa đổi hoặc thay thế.' },
    tomTat: { type: 'string', description: 'Tóm tắt 2-3 câu về phạm vi điều chỉnh của văn bản.' },
    dieuKhoan: {
      type: 'array',
      description: 'Danh sách các Điều/Khoản tách trực tiếp từ tài liệu gốc, tuyệt đối không bịa thêm.',
      items: {
        type: 'object',
        properties: {
          soDieu: { type: 'string', description: 'Ví dụ: Điều 1, Điều 2, Mục I...' },
          tieuDe: { type: 'string', description: 'Tiêu đề ngắn của điều/mục.' },
          noiDung: { type: 'string', description: 'Nội dung nguyên văn hoặc tóm lược sát từng khoản/điểm có trong tài liệu.' },
        },
        required: ['soDieu', 'tieuDe', 'noiDung'],
      },
    },
  },
  required: [
    'soHieu',
    'tenVanBan',
    'coQuanBanHanh',
    'ngayBanHanh',
    'ngayHieuLuc',
    'trangThaiHieuLuc',
    'ghiChuHieuLuc',
    'tomTat',
    'dieuKhoan',
  ],
};

async function callGeminiInteractions({ apiKey, useServerProxy, appsScriptUrl, payload }) {
  // Ưu tiên 1: Nếu người dùng nhập API key cá nhân thì gọi trực tiếp
  // Ưu tiên 2: Nếu máy chủ cục bộ có GEMINI_API_KEY thì qua /api/gemini/interactions
  // Ưu tiên 3: Dùng chung khóa an toàn qua Apps Script Web App URL (dành cho nhóm dùng chung link)
  if (!apiKey && !useServerProxy && appsScriptUrl) {
    return callGeminiViaAppsScript(appsScriptUrl, payload);
  }

  const endpoint = useServerProxy ? '/api/gemini/interactions' : GEMINI_INTERACTIONS_ENDPOINT;
  const headers = {
    'Content-Type': 'application/json',
    'Api-Revision': API_REVISION,
  };
  if (!useServerProxy) {
    if (!apiKey) {
      throw new Error('CHUA_CO_API_KEY');
    }
    headers['x-goog-api-key'] = apiKey;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 429) {
      throw new Error(
        'Vượt hạn mức Gemini API (HTTP 429). Nếu bạn dùng gói Free Tier, hãy để Chế độ đối chiếu = "Miễn phí 100%" (không dùng Google Search Grounding Paid Tier) hoặc đợi 1 phút rồi thử lại.'
      );
    }
    const errMsg =
      data?.error?.message ||
      data?.message ||
      `Lỗi kết nối Gemini API (HTTP ${response.status}).`;
    throw new Error(errMsg);
  }
  return data;
}

function extractInteractionOutput(data) {
  let combinedText = '';
  const urlCitations = [];
  const searchQueries = [];

  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    combinedText = data.output_text;
  }

  const steps = Array.isArray(data?.steps) ? data.steps : [];
  for (const step of steps) {
    if (step?.type === 'google_search_call' && Array.isArray(step?.arguments?.queries)) {
      for (const q of step.arguments.queries) {
        if (q && !searchQueries.includes(q)) searchQueries.push(q);
      }
    }
    if (step?.type === 'model_output' && Array.isArray(step?.content)) {
      for (const block of step.content) {
        if (block?.type === 'text') {
          if (!combinedText && block.text) {
            combinedText += block.text;
          }
          if (Array.isArray(block.annotations)) {
            for (const ann of block.annotations) {
              if (ann?.type === 'url_citation' && ann.url) {
                urlCitations.push({
                  tieuDe: ann.title || ann.url,
                  url: ann.url,
                });
              }
            }
          }
        }
      }
    }
  }

  // Trường hợp nhiều text block trên model_output cuối
  if (!combinedText && steps.length > 0) {
    const modelTexts = steps
      .filter((s) => s?.type === 'model_output')
      .flatMap((s) => (s.content || []).filter((c) => c?.type === 'text').map((c) => c.text || ''));
    combinedText = modelTexts.join('\n').trim();
  }

  return { combinedText, urlCitations, searchQueries };
}

function parseJsonSafely(text) {
  if (!text) return null;
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (match) {
      try {
        return JSON.parse(match[1].trim());
      } catch {
        return null;
      }
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function mergeUniqueUrls(listA = [], listB = []) {
  const seen = new Set();
  const out = [];
  for (const item of [...listA, ...listB]) {
    const url = String(item?.url || '').trim();
    if (!url || !/^https?:\/\//i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({
      tieuDe: String(item?.tieuDe || item?.title || url).trim(),
      url,
    });
  }
  return out;
}

export function buildLocalContextSnippet(db, query, categoryId) {
  const matches = searchLocalDocuments(db, query, categoryId);
  if (matches.length === 0) {
    return 'Kho dữ liệu cục bộ/Google Drive hiện chưa có điều khoản khớp trực tiếp với truy vấn này.';
  }

  return matches
    .map(({ doc, matchedArticles }) => {
      const tag =
        doc.chuyenDe === 'noibo' ? '[TÀI LIỆU NỘI BỘ / CẨM NANG CỦA TỔ]' : '[VĂN BẢN QPPL TRONG KHO DRIVE]';
      const articlesText =
        matchedArticles.length > 0
          ? matchedArticles
              .map((a) => `  - ${a.soDieu}${a.tieuDe ? ` (${a.tieuDe})` : ''}: ${a.noiDung.slice(0, 1200)}`)
              .join('\n')
          : (doc.dieuKhoan || [])
              .slice(0, 4)
              .map((a) => `  - ${a.soDieu}${a.tieuDe ? ` (${a.tieuDe})` : ''}: ${a.noiDung.slice(0, 700)}`)
              .join('\n');

      return [
        `${tag} Số hiệu/Mã: ${doc.soHieu} | Tên: ${doc.tenVanBan} | Cơ quan/Đơn vị: ${doc.coQuanBanHanh} | Trạng thái: ${doc.trangThaiHieuLuc} | Nguồn: ${doc.tenFileGoc || doc.nguon || 'Kho nội bộ'}`,
        doc.tomTat ? `  Tóm tắt: ${doc.tomTat}` : '',
        articlesText || '  (Chưa có chi tiết mục/điều khoản)',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
}

function formatConversationTranscript(messages = []) {
  const recent = (messages || []).slice(-10); // Giữ 10 tin nhắn gần nhất để đối thoại liền mạch
  if (recent.length === 0) return '';
  return recent
    .map((m) => {
      if (m.role === 'user') {
        return `[Cán bộ]: ${m.text}`;
      }
      const basesBrief =
        Array.isArray(m.canCuPhapLy) && m.canCuPhapLy.length > 0
          ? ` (Căn cứ đã nêu: ${m.canCuPhapLy.map((b) => `${b.soHieu} ${b.dieuKhoanDiem}`).join('; ')})`
          : '';
      const stepsBrief =
        Array.isArray(m.buocXuLy) && m.buocXuLy.length > 0
          ? `\n  Các bước đã gợi ý: ${m.buocXuLy.join(' | ')}`
          : '';
      return `[Trợ lý]: ${m.phanHoiTuVan || m.ketLuanNganGon || ''}${stepsBrief}${basesBrief}`;
    })
    .join('\n\n');
}

export async function queryLegalAssistant({
  question,
  categoryId,
  conversationHistory = [],
  groundingEnabled,
  groundingMode = 'free_official',
  officialWebItems = [],
  db,
  apiKey,
  appsScriptUrl = '',
  model = DEFAULT_GEMINI_MODEL,
  useServerProxy = false,
}) {
  const todayVi = getTodayViString();
  const categoryLabel = getCategoryLabel(categoryId);

  // Ghép từ khóa câu trước + câu hiện tại để tìm kho nội bộ không bị mất ngữ cảnh khi hỏi nối tiếp ("Vậy mức phạt sao?")
  const prevUserText =
    conversationHistory
      .filter((m) => m.role === 'user')
      .slice(-2)
      .map((m) => m.text)
      .join(' ') || '';
  const searchQueryForLocal = `${question} ${prevUserText}`.trim();

  const localContext = buildLocalContextSnippet(db, searchQueryForLocal, categoryId);
  const watchlistText = (db?.watchlist || WATCHLIST_DOCUMENTS)
    .map((w) => `- ${w.soHieu}: ${w.tenVanBan} (${w.ghiChuHieuLuc})`)
    .join('\n');

  const usePaidGoogleTool = Boolean(groundingEnabled) && groundingMode === 'paid_grounding';
  const hasFreeWebContext = Boolean(groundingEnabled) && !usePaidGoogleTool && officialWebItems.length > 0;

  const officialFeedText = hasFreeWebContext
    ? officialWebItems
        .map(
          (it, idx) =>
            `${idx + 1}. [${it.source || 'Nguồn chính thống'}] ${it.title}\n   Ngày đăng: ${it.pubDate || 'Không rõ'}\n   Link: ${it.url}${it.snippet ? `\n   Tóm lược: ${it.snippet}` : ''}`
        )
        .join('\n\n')
    : '';

  const modeInstruction = usePaidGoogleTool
    ? `BẮT BUỘC dùng công cụ google_search kiểm chứng hiệu lực và điều luật mới nhất, ưu tiên: ${OFFICIAL_LEGAL_DOMAINS.join(', ')}.`
    : groundingEnabled
    ? `Đang dùng chế độ ĐỐI CHIẾU NGUỒN CHÍNH THỐNG MIỄN PHÍ (Free Tier). Ưu tiên đối chiếu Kho Google Drive (bao gồm cẩm nang nội bộ PDF/Word/Excel) + kết quả mới từ cổng Chính phủ/VBPL/Bộ Công an bên dưới. Nếu chưa xác minh chính xác được số Điều/Khoản/mức tiền phạt cụ thể, ghi rõ "Cần đối chiếu bản gốc" và trangThaiHieuLuc = "can_doi_chieu", tuyệt đối KHÔNG bịa số điều hoặc mức phạt.`
    : `Đang TẮT đối chiếu web — chỉ bám sát Kho Google Drive / tài liệu nội bộ cung cấp bên dưới. Thiếu căn cứ thì nói thẳng và đặt trangThaiHieuLuc = "can_doi_chieu".`;

  const systemInstruction = [
    `Bạn là Trợ lý Chatbot Pháp luật & Nghiệp vụ chuyên sâu — đóng vai một cán bộ Công an dày dạn kinh nghiệm thuộc Tổ An ninh Công an phường, trao đổi đối thoại trực tiếp, thẳng thắn, thực chiến với đồng đội.`,
    `CHUYÊN MÔN MŨI NHỌN:`,
    `- Quản lý Người nước ngoài: Luật XNC, khai báo tạm trú, quá hạn tạm trú, nhập cảnh/lao động sai mục đích, kiểm tra cơ sở lưu trú, lập biên bản ban đầu, phối hợp Phòng QLXNC (PA08) và xử phạt theo NĐ 282/2025/NĐ-CP.`,
    `- An ninh mạng & Công nghệ cao: Luật An ninh mạng 2025 (116/2025/QH15), xử lý tin giả/xuyên tạc trên MXH, bảo toàn thu thập chứng cứ điện tử, tiếp nhận xác minh sơ bộ lừa đảo chiếm đoạt tài sản qua mạng, phối hợp Phòng ANM (PA05).`,
    `- Nghiệp vụ Tổ An ninh Công an phường: thẩm quyền lập biên bản, xử phạt VPHC, cơ sở kinh doanh có điều kiện về ANTT, đơn thư KNTC, tiếp nhận tin báo tội phạm.`,
    `NGÀY HIỆN TẠI THỰC TẾ: ${todayVi}. Mọi đánh giá hiệu lực văn bản bắt buộc tính tại ngày ${todayVi}.`,
    `PHONG CÁCH ĐỐI THOẠI:`,
    `- Trả lời ngắn gọn, sắc bén, đúng trọng tâm, KHÔNG viết lan man rườm rà. Đọc kỹ lịch sử hội thoại để nối tiếp tự nhiên (nếu cán bộ hỏi tiếp kiểu "còn nếu họ không hợp tác?", "soạn giúp biên bản", "thẩm quyền phạt bao nhiêu?" thì giải quyết thẳng đúng bối cảnh vừa trao đổi).`,
    `- Có thể hỏi ngược 1 câu ngắn nếu thiếu tình tiết quyết định thẩm quyền/mức xử lý (VD: quá hạn bao nhiêu ngày, có dấu hiệu hình sự không).`,
    `NGUYÊN TẮC CHỐNG BỊA ĐIỀU LUẬT & KẾT HỢP TÀI LIỆU NỘI BỘ:`,
    `1. Tuyệt đối KHÔNG tự bịa số hiệu văn bản, số điều/khoản/điểm, mức phạt tiền hay nội dung điều luật. Không áp dụng nhầm văn bản hết hiệu lực (NĐ 144/2021 → đã thay bởi NĐ 282/2025/NĐ-CP; Luật ANM 2018 → đã thay bởi Luật ANM 2025 số 116/2025/QH15; Luật Cư trú 2020 → VBHN 06/VBHN-VPQH năm 2026 sửa bởi Luật 118/2025/QH15).`,
    `2. Ưu tiên đọc & áp dụng [TÀI LIỆU NỘI BỘ / CẨM NANG CỦA TỔ] và [VĂN BẢN QPPL TRONG KHO DRIVE] đã nạp bên dưới; trích rõ tên cẩm nang/mục khi áp dụng (và cảnh báo nếu văn bản QPPL mới hơn đã thay đổi quy định trong cẩm nang cũ).`,
    `3. ${modeInstruction}`,
    `4. Luôn đề xuất 2-3 câu hỏi nối tiếp cực ngắn trong cauHoiGoiYTiep để duy trì mạch đối thoại tự nhiên.`,
  ].join('\n');

  const historyTranscript = formatConversationTranscript(conversationHistory);

  const userPrompt = [
    `Trọng tâm đang chọn: ${categoryLabel}`,
    historyTranscript ? `\n=== LỊCH SỬ HỘI THOẠI TRONG PHIÊN NÀY ===\n${historyTranscript}` : '',
    `\n=== TIN NHẮN MỚI NHẤT CỦA CÁN BỘ ===\n${question}`,
    `\n--- VĂN BẢN TRỌNG TÂM ĐANG THEO DÕI ---\n${watchlistText}`,
    `\n--- KHO GOOGLE DRIVE & TÀI LIỆU NỘI BỘ HIỆN CÓ ---\n${localContext}`,
    hasFreeWebContext
      ? `\n--- NGUỒN CHÍNH THỐNG ĐỐI CHIẾU NGÀY ${todayVi} ---\n${officialFeedText}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const payload = {
    model: model || DEFAULT_GEMINI_MODEL,
    system_instruction: systemInstruction,
    input: userPrompt,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: LEGAL_ANSWER_SCHEMA,
    },
  };

  if (usePaidGoogleTool) {
    payload.tools = [{ type: 'google_search' }];
  }

  const rawData = await callGeminiInteractions({ apiKey, useServerProxy, appsScriptUrl, payload });
  const { combinedText, urlCitations, searchQueries } = extractInteractionOutput(rawData);
  const parsed = parseJsonSafely(combinedText);

  if (!parsed) {
    throw new Error('Không phân tích được phản hồi JSON từ Gemini API. Vui lòng thử gửi lại.');
  }

  const canCuPhapLy = Array.isArray(parsed.canCuPhapLy)
    ? parsed.canCuPhapLy.map((item) => ({
        soHieu: String(item.soHieu || 'Chưa rõ số hiệu').trim(),
        tenVanBan: String(item.tenVanBan || '').trim(),
        coQuanBanHanh: String(item.coQuanBanHanh || 'Chưa xác định').trim(),
        dieuKhoanDiem: String(item.dieuKhoanDiem || 'Cần đối chiếu bản gốc').trim(),
        trangThaiHieuLuc: normalizeStatus(item.trangThaiHieuLuc),
        ghiChuHieuLuc: String(item.ghiChuHieuLuc || '').trim(),
      }))
    : [];

  const buocXuLy = Array.isArray(parsed.buocXuLy)
    ? parsed.buocXuLy.map((s) => String(s || '').trim()).filter(Boolean)
    : [];

  const cauHoiGoiYTiep = Array.isArray(parsed.cauHoiGoiYTiep)
    ? parsed.cauHoiGoiYTiep.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 3)
    : [];

  const trichDoanGoc = Array.isArray(parsed.trichDoanGoc)
    ? parsed.trichDoanGoc.map((item) => ({
        tieuDe: String(item.tieuDe || 'Trích đoạn').trim(),
        noiDung: String(item.noiDung || '').trim(),
        nguon: String(item.nguon || '').trim(),
      }))
    : [];

  const freeCitations = officialWebItems.map((it) => ({
    tieuDe: `${it.source ? `[${it.source}] ` : ''}${it.title}`,
    url: it.url,
  }));
  const nguonThamKhao = mergeUniqueUrls([...urlCitations, ...freeCitations], parsed.nguonThamKhao || []);

  return {
    id: `msg_${Date.now()}`,
    role: 'assistant',
    checkedDate: todayVi,
    createdAt: new Date().toISOString(),
    groundingEnabled: Boolean(groundingEnabled),
    phanHoiTuVan: String(parsed.phanHoiTuVan || '').trim(),
    buocXuLy,
    canCuPhapLy,
    trichDoanGoc,
    nguonThamKhao,
    searchQueries,
    cauHoiGoiYTiep,
  };
}

export async function normalizeLegalDocument({
  rawText,
  sourceUrl,
  fileName = '',
  fileType = '',
  multimodalPart = null,
  categoryId,
  groundingMode = 'free_official',
  apiKey,
  appsScriptUrl = '',
  model = DEFAULT_GEMINI_MODEL,
  useServerProxy = false,
  onProgress = null,
}) {
  const todayVi = getTodayViString();
  const categoryLabel = getCategoryLabel(categoryId);

  const systemInstruction = [
    `Bạn là chuyên viên chuẩn hóa cơ sở dữ liệu văn bản quy phạm pháp luật & cẩm nang nghiệp vụ Công an Việt Nam.`,
    `NGÀY HIỆN TẠI THỰC TẾ CỦA HỆ THỐNG: ${todayVi}.`,
    `NHIỆM VỤ: Bóc tách và chuẩn hóa tài liệu người dùng cung cấp (văn bản QPPL, cẩm nang tự soạn PDF/Word, bảng biểu Excel, công văn scan hoặc đường dẫn) thành cấu trúc JSON chuẩn theo từng Điều / Mục / Bảng biểu để AI tra cứu và tư vấn chính xác về sau.`,
    `NGUYÊN TẮC NGHIÊM NGẶT:`,
    `1. Tuyệt đối KHÔNG tự bịa thêm Điều/Khoản/mức phạt hoặc số liệu không có trong tài liệu được cung cấp.`,
    `2. Giữ nguyên tính chính xác về số hiệu văn bản (nếu là cẩm nang tự soạn không có số hiệu, tạo mã rõ ràng từ tên tài liệu ví dụ: CAM-NANG-CU-TRU), tên tài liệu, cơ quan/đơn vị soạn thảo, và giữ ĐẦY ĐỦ từng Mục / Điều / Dòng bảng biểu quan trọng trong mảng dieuKhoan.`,
    `3. Với bảng biểu Excel hoặc bảng mức phạt, trình bày nội dung từng nhóm/hành vi rõ ràng, giữ đúng con số, mức phạt, thời hạn, thẩm quyền.`,
    `4. Đánh giá trangThaiHieuLuc tính đến ngày ${todayVi}; với cẩm nang/tài liệu nội bộ đang sử dụng ghi "dang_co_hieu_luc".`,
  ].join('\n');

  async function runSingleNormalization(inputContent, extraTools = []) {
    const payload = {
      model: model || DEFAULT_GEMINI_MODEL,
      system_instruction: systemInstruction,
      input: inputContent,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: NORMALIZE_DOC_SCHEMA,
      },
    };
    if (extraTools.length > 0) {
      payload.tools = extraTools;
    }
    const rawData = await callGeminiInteractions({ apiKey, useServerProxy, appsScriptUrl, payload });
    const { combinedText } = extractInteractionOutput(rawData);
    const parsed = parseJsonSafely(combinedText);
    if (!parsed) {
      throw new Error('Không thể chuẩn hóa văn bản sang JSON. Vui lòng kiểm tra lại nội dung đầu vào.');
    }
    return parsed;
  }

  // Trường hợp 1: Tệp PDF scan hoặc Ảnh chụp công văn (Multimodal OCR trực tiếp bằng Gemini)
  if (multimodalPart && multimodalPart.base64) {
    if (onProgress) {
      onProgress(`Đang gửi tệp "${fileName || 'tài liệu scan'}" cho Gemini đọc chữ (OCR) và tách cấu trúc...`);
    }
    const promptText = [
      `Chuyên đề phân loại: ${categoryLabel}`,
      fileName ? `Tên tệp gốc: ${fileName}` : '',
      sourceUrl ? `Link nguồn tham khảo: ${sourceUrl}` : '',
      rawText ? `Ghi chú / văn bản bổ sung:\n${rawText}` : '',
      `Hãy đọc kỹ toàn bộ nội dung trong tệp đính kèm (OCR chính xác tiếng Việt có dấu, bảng biểu, số hiệu, điều khoản) và chuẩn hóa sang JSON theo đúng cấu trúc yêu cầu, tuyệt đối không bịa thêm.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const inputArray = [
      {
        type: multimodalPart.mediaType === 'image' ? 'image' : 'document',
        mime_type: multimodalPart.mimeType,
        data: multimodalPart.base64,
      },
      { type: 'text', text: promptText },
    ];

    const parsed = await runSingleNormalization(inputArray);
    return buildNormalizedDocObject(parsed, { categoryId, sourceUrl, fileName, fileType });
  }

  // Trường hợp 2: Văn bản trích từ Word / Excel / PDF text / Dán trực tiếp (hỗ trợ tự chia phần nếu dài!)
  const chunks = rawText ? splitTextIntoChunks(rawText, 14000) : [''];
  const extraTools = sourceUrl && groundingMode === 'paid_grounding' ? [{ type: 'url_context' }, { type: 'google_search' }] : [];

  let mergedHeader = null;
  const allArticles = [];

  for (let idx = 0; idx < chunks.length; idx++) {
    if (onProgress) {
      onProgress(
        chunks.length > 1
          ? `Đang bóc tách tài liệu dài "${fileName || 'văn bản'}" — phần ${idx + 1}/${chunks.length}...`
          : `Đang gọi Gemini bóc tách cấu trúc Điều/Mục cho "${fileName || 'văn bản'}"...`
      );
    }

    const chunkPrompt = [
      `Chuyên đề phân loại: ${categoryLabel}`,
      fileName ? `Tên tệp gốc: ${fileName}` : '',
      sourceUrl ? `Link nguồn tham khảo: ${sourceUrl}` : '',
      chunks.length > 1 ? `Đây là PHẦN ${idx + 1}/${chunks.length} của cùng một tài liệu dài.` : '',
      chunks[idx]
        ? `Nội dung cần bóc tách:\n${chunks[idx]}`
        : `Người dùng chỉ cung cấp link nguồn ở trên. Hãy đọc nội dung từ link và bóc tách các thông tin chính xác có trên trang, tuyệt đối không bịa thêm.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const parsed = await runSingleNormalization(chunkPrompt, extraTools);
    if (!mergedHeader) {
      mergedHeader = parsed;
    } else if (parsed.tomTat && !mergedHeader.tomTat) {
      mergedHeader.tomTat = parsed.tomTat;
    }

    if (Array.isArray(parsed.dieuKhoan)) {
      for (const art of parsed.dieuKhoan) {
        if (art && (art.soDieu || art.noiDung)) {
          allArticles.push(art);
        }
      }
    }
  }

  return buildNormalizedDocObject(
    { ...(mergedHeader || {}), dieuKhoan: allArticles },
    { categoryId, sourceUrl, fileName, fileType }
  );
}

function buildNormalizedDocObject(parsed, { categoryId, sourceUrl, fileName, fileType }) {
  const fallbackCode = fileName
    ? fileName.replace(/\.[^.]+$/, '').slice(0, 40)
    : 'TL-NOI-BO';
  return {
    soHieu: String(parsed.soHieu || fallbackCode).trim(),
    tenVanBan: String(parsed.tenVanBan || fileName || 'Tài liệu nội bộ').trim(),
    coQuanBanHanh: String(parsed.coQuanBanHanh || 'Tài liệu nội bộ / Tự soạn').trim(),
    ngayBanHanh: String(parsed.ngayBanHanh || '').trim(),
    ngayHieuLuc: String(parsed.ngayHieuLuc || '').trim(),
    trangThaiHieuLuc: normalizeStatus(parsed.trangThaiHieuLuc),
    ghiChuHieuLuc: String(parsed.ghiChuHieuLuc || '').trim(),
    chuyenDe: categoryId || 'noibo',
    nguon: sourceUrl || (fileName ? `Tệp tải lên: ${fileName}` : 'Tài liệu nạp thủ công / nội bộ'),
    tenFileGoc: fileName || '',
    loaiTaiLieu: fileType || 'text',
    tomTat: String(parsed.tomTat || '').trim(),
    dieuKhoan: Array.isArray(parsed.dieuKhoan) ? parsed.dieuKhoan : [],
    updatedAt: new Date().toISOString(),
  };
}
