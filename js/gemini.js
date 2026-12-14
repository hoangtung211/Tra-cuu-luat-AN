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
import { normalizeStatus, searchLocalDocuments } from './storage.js';

const GEMINI_INTERACTIONS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';

const LEGAL_ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    ketLuanNganGon: {
      type: 'string',
      description:
        'Kết luận & định hướng xử lý ngắn gọn 2 đến 4 câu đi thẳng vào câu hỏi hoặc tình huống nghiệp vụ. Nếu chưa đủ căn cứ xác minh thì nêu rõ cần đối chiếu thêm, tuyệt đối không bịa điều luật hay mức phạt.',
    },
    huongXuLyTinhHuong: {
      type: 'array',
      description:
        'Danh sách các bước xử lý thực tế linh hoạt, sát thẩm quyền Tổ An ninh Công an phường (ví dụ: kiểm tra giấy tờ/chứng cứ, lập biên bản, phối hợp lực lượng, đề xuất chuyển thẩm quyền nếu vượt cấp). Để mảng rỗng [] nếu chỉ là câu hỏi tra cứu đơn thuần không cần quy trình xử lý.',
      items: { type: 'string' },
    },
    luuYThucTien: {
      type: 'string',
      description:
        'Lưu ý nghiệp vụ thực tế ngắn gọn về giới hạn thẩm quyền Công an phường, thời hiệu/thời hạn hoặc điểm dễ sai sót khi xử lý (rỗng nếu không có).',
    },
    canCuPhapLy: {
      type: 'array',
      description: 'Danh sách các văn bản và điều/khoản/điểm căn cứ pháp lý liên quan trực tiếp.',
      items: {
        type: 'object',
        properties: {
          soHieu: { type: 'string', description: 'Số hiệu văn bản (ví dụ: 282/2025/NĐ-CP, 116/2025/QH15).' },
          tenVanBan: { type: 'string', description: 'Tên đầy đủ của văn bản quy phạm pháp luật.' },
          coQuanBanHanh: { type: 'string', description: 'Cơ quan ban hành (Quốc hội, Chính phủ, Bộ Công an...).' },
          dieuKhoanDiem: {
            type: 'string',
            description:
              'Điều, khoản, điểm cụ thể. Nếu không xác minh được chính xác điều/khoản thì ghi: "Cần đối chiếu trực tiếp văn bản gốc".',
          },
          trangThaiHieuLuc: {
            type: 'string',
            enum: ['dang_co_hieu_luc', 'sap_co_hieu_luc', 'het_hieu_luc', 'can_doi_chieu'],
            description: 'Tình trạng hiệu lực tính đến ngày hiện tại của hệ thống.',
          },
          ghiChuHieuLuc: {
            type: 'string',
            description: 'Ghi chú ngắn về ngày hiệu lực hoặc văn bản bị thay thế/sửa đổi.',
          },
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
          tieuDe: { type: 'string', description: 'Tên văn bản và số điều/khoản được trích.' },
          noiDung: { type: 'string', description: 'Nội dung trích đoạn chính xác, không tự bịa.' },
          nguon: { type: 'string', description: 'Nguồn trích xuất (Kho nội bộ / vanban.chinhphu.vn / vbpl.vn...).' },
        },
        required: ['tieuDe', 'noiDung', 'nguon'],
      },
    },
    nguonThamKhao: {
      type: 'array',
      description: 'Danh sách liên kết chính thống đã đối chiếu (nếu có).',
      items: {
        type: 'object',
        properties: {
          tieuDe: { type: 'string' },
          url: { type: 'string' },
        },
        required: ['tieuDe', 'url'],
      },
    },
  },
  required: [
    'ketLuanNganGon',
    'huongXuLyTinhHuong',
    'luuYThucTien',
    'canCuPhapLy',
    'trichDoanGoc',
    'nguonThamKhao',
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
      const articlesText =
        matchedArticles.length > 0
          ? matchedArticles
              .map((a) => `  - ${a.soDieu} (${a.tieuDe}): ${a.noiDung.slice(0, 700)}`)
              .join('\n')
          : (doc.dieuKhoan || [])
              .slice(0, 3)
              .map((a) => `  - ${a.soDieu} (${a.tieuDe}): ${a.noiDung.slice(0, 450)}`)
              .join('\n');

      return [
        `[Văn bản trong kho] Số hiệu: ${doc.soHieu} | Tên: ${doc.tenVanBan} | Cơ quan: ${doc.coQuanBanHanh} | Trạng thái: ${doc.trangThaiHieuLuc} | Nguồn: ${doc.nguon || 'Kho nội bộ'}`,
        doc.tomTat ? `  Tóm tắt: ${doc.tomTat}` : '',
        articlesText || '  (Chưa có chi tiết điều khoản)',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
}

export async function queryLegalAssistant({
  question,
  categoryId,
  consultMode = 'scenario',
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
  const localContext = buildLocalContextSnippet(db, question, categoryId);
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
    ? `BẮT BUỘC sử dụng công cụ google_search để kiểm chứng hiệu lực và nội dung điều luật mới nhất, ưu tiên các nguồn chính thống: ${OFFICIAL_LEGAL_DOMAINS.join(', ')}.`
    : groundingEnabled
    ? `Đang chạy chế độ ĐỐI CHIẾU NGUỒN CHÍNH THỐNG MIỄN PHÍ (Free Tier). Hãy ưu tiên đối chiếu các bản tin/văn bản chính thống vừa tải trực tiếp từ cổng thông tin Chính phủ/VBPL/Bộ Công an và Kho dữ liệu Google Drive cập nhật hằng ngày bên dưới. Nếu tài liệu cung cấp chưa nêu chi tiết số Điều/Khoản/mức phạt cụ thể, BẮT BUỘC ghi rõ "Cần đối chiếu trực tiếp văn bản gốc" và đặt trangThaiHieuLuc = "can_doi_chieu", tuyệt đối KHÔNG bịa số điều hoặc mức tiền phạt.`
    : `Đang ở chế độ KHÔNG bật đối chiếu web. CHỈ trả lời dựa trên Kho dữ liệu cục bộ/Google Drive được cung cấp bên dưới. Nếu kho chưa có điều luật chứng minh, BẮT BUỘC trả lời rõ là kho chưa có dữ liệu và đánh dấu trangThaiHieuLuc = "can_doi_chieu", khuyên người dùng bật "Đối chiếu nguồn web thời gian thực" hoặc nạp văn bản vào kho.`;

  const consultStyleInstruction =
    consultMode === 'scenario'
      ? `CHẾ ĐỘ TƯ VẤN TÌNH HUỐNG THỰC TẾ: Phân tích linh hoạt theo đúng diễn biến tình huống thực tế trên địa bàn mà cán bộ nêu; đưa ra 3–5 bước xử lý tuần tự trong mảng huongXuLyTinhHuong (nêu rõ nghiệp vụ tại chỗ, lập biên bản/xác minh, phối hợp, ranh giới thẩm quyền Công an phường và khi nào phải báo cáo/chuyển cấp trên), đồng thời gắn chặt mỗi hành động với văn bản hiện hành có căn cứ.`
      : `CHẾ ĐỘ TRA CỨU ĐIỀU LUẬT NHANH: Đi thẳng vào quy định pháp lý, số hiệu văn bản, điều/khoản hiện hành; chỉ điền huongXuLyTinhHuong nếu câu hỏi có yêu cầu quy trình xử lý.`;

  const systemInstruction = [
    `Bạn là Trợ lý Pháp lý & Tư vấn Nghiệp vụ chuyên sâu phục vụ Công an nhân dân, trọng tâm Tổ An ninh Công an phường.`,
    `NGÀY HIỆN TẠI THỰC TẾ CỦA HỆ THỐNG: ${todayVi}.`,
    `Mọi nhận định về hiệu lực văn bản quy phạm pháp luật BẮT BUỘC tính tại mốc ngày ${todayVi}.`,
    consultStyleInstruction,
    `NGUYÊN TẮC BẮT BUỘC CHỐNG BỊA ĐIỀU LUẬT:`,
    `1. Tuyệt đối KHÔNG tự bịa số hiệu văn bản, số điều/khoản/điểm, mức phạt tiền hoặc nội dung điều luật từ trí nhớ mơ hồ.`,
    `2. Đặc biệt lưu ý kiểm chứng các văn bản đã bị thay thế/sửa đổi (ví dụ: Nghị định 282/2025/NĐ-CP thay thế Nghị định 144/2021/NĐ-CP; Luật An ninh mạng 2025 số 116/2025/QH15 thay thế Luật An ninh mạng 2018; Luật Cư trú 2020 VBHN 06/VBHN-VPQH năm 2026 sửa đổi bởi Luật 118/2025/QH15). Không áp dụng nhầm văn bản đã hết hiệu lực.`,
    `3. ${modeInstruction}`,
    `4. Nếu không xác minh chắc chắn số điều/khoản hoặc hiệu lực hiện tại, phải đặt trangThaiHieuLuc = "can_doi_chieu" và ghi rõ "Cần đối chiếu trực tiếp văn bản gốc".`,
    `5. Toàn bộ câu trả lời bằng tiếng Việt chuẩn mực hành chính - pháp lý, thực chiến, dễ đọc nhanh cả trên PC lẫn điện thoại.`,
  ].join('\n');

  const userPrompt = [
    `Chuyên đề đang lọc: ${categoryLabel}`,
    `Chế độ hỗ trợ: ${consultMode === 'scenario' ? 'Tư vấn tình huống thực tế' : 'Tra cứu điều luật nhanh'}`,
    `Nội dung cần hỗ trợ: ${question}`,
    ``,
    `--- DANH MỤC VĂN BẢN TRỌNG TÂM ĐANG THEO DÕI (để đối chiếu hiệu lực) ---`,
    watchlistText,
    ``,
    `--- KHO DỮ LIỆU GOOGLE DRIVE (ĐỒNG BỘ HẰNG NGÀY) HIỆN CÓ ---`,
    localContext,
    hasFreeWebContext
      ? `\n--- KẾT QUẢ ĐỐI CHIẾU TRỰC TIẾP TỪ CỔNG THÔNG TIN CHÍNH THỐNG (${todayVi}) ---\n${officialFeedText}`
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
    throw new Error('Không phân tích được phản hồi JSON từ Gemini API. Vui lòng thử tra cứu lại.');
  }

  const canCuPhapLy = Array.isArray(parsed.canCuPhapLy)
    ? parsed.canCuPhapLy.map((item) => ({
        soHieu: String(item.soHieu || 'Chưa rõ số hiệu').trim(),
        tenVanBan: String(item.tenVanBan || '').trim(),
        coQuanBanHanh: String(item.coQuanBanHanh || 'Chưa xác định').trim(),
        dieuKhoanDiem: String(item.dieuKhoanDiem || 'Cần đối chiếu trực tiếp văn bản gốc').trim(),
        trangThaiHieuLuc: normalizeStatus(item.trangThaiHieuLuc),
        ghiChuHieuLuc: String(item.ghiChuHieuLuc || '').trim(),
      }))
    : [];

  const huongXuLyTinhHuong = Array.isArray(parsed.huongXuLyTinhHuong)
    ? parsed.huongXuLyTinhHuong.map((s) => String(s || '').trim()).filter(Boolean)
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
    id: `ans_${Date.now()}`,
    question,
    categoryId,
    categoryLabel,
    consultMode,
    groundingEnabled: Boolean(groundingEnabled),
    groundingMode,
    checkedDate: todayVi,
    createdAt: new Date().toISOString(),
    ketLuanNganGon: String(parsed.ketLuanNganGon || '').trim(),
    huongXuLyTinhHuong,
    luuYThucTien: String(parsed.luuYThucTien || '').trim(),
    canCuPhapLy,
    trichDoanGoc,
    nguonThamKhao,
    searchQueries,
  };
}

export async function normalizeLegalDocument({
  rawText,
  sourceUrl,
  categoryId,
  groundingMode = 'free_official',
  apiKey,
  appsScriptUrl = '',
  model = DEFAULT_GEMINI_MODEL,
  useServerProxy = false,
}) {
  const todayVi = getTodayViString();
  const categoryLabel = getCategoryLabel(categoryId);

  const systemInstruction = [
    `Bạn là chuyên viên chuẩn hóa cơ sở dữ liệu văn bản quy phạm pháp luật Việt Nam.`,
    `NGÀY HIỆN TẠI THỰC TẾ CỦA HỆ THỐNG: ${todayVi}.`,
    `NHIỆM VỤ: Bóc tách và chuẩn hóa tài liệu người dùng cung cấp (văn bản dán trực tiếp hoặc nội dung tải từ đường dẫn nguồn) thành cấu trúc JSON chuẩn theo từng Điều/Khoản.`,
    `NGUYÊN TẮC NGHIÊM NGẶT:`,
    `1. Tuyệt đối KHÔNG tự bịa thêm Điều/Khoản/mức phạt không có trong tài liệu được cung cấp.`,
    `2. Giữ nguyên tính chính xác về số hiệu văn bản, tên văn bản, cơ quan ban hành, số Điều và nội dung cốt lõi từng khoản/điểm.`,
    `3. Đánh giá trangThaiHieuLuc tính đến ngày ${todayVi}; nếu là tài liệu nội bộ không rõ ngày hết hiệu lực thì ghi "dang_co_hieu_luc" hoặc "can_doi_chieu" kèm ghi chú rõ.`,
  ].join('\n');

  const inputParts = [
    `Chuyên đề phân loại: ${categoryLabel}`,
    sourceUrl ? `Link nguồn tham khảo: ${sourceUrl}` : '',
    rawText
      ? `Nội dung tài liệu cần bóc tách:\n${rawText}`
      : `Người dùng chỉ cung cấp link nguồn ở trên. Hãy đọc nội dung từ link và bóc tách các thông tin chính xác có trên trang, tuyệt đối không bịa thêm.`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const payload = {
    model: model || DEFAULT_GEMINI_MODEL,
    system_instruction: systemInstruction,
    input: inputParts,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: NORMALIZE_DOC_SCHEMA,
    },
  };

  if (sourceUrl && groundingMode === 'paid_grounding') {
    payload.tools = [{ type: 'url_context' }, { type: 'google_search' }];
  }

  const rawData = await callGeminiInteractions({ apiKey, useServerProxy, appsScriptUrl, payload });
  const { combinedText } = extractInteractionOutput(rawData);
  const parsed = parseJsonSafely(combinedText);

  if (!parsed) {
    throw new Error('Không thể chuẩn hóa văn bản sang JSON. Vui lòng kiểm tra lại nội dung đầu vào.');
  }

  return {
    soHieu: String(parsed.soHieu || 'TL-NOI-BO').trim(),
    tenVanBan: String(parsed.tenVanBan || 'Tài liệu chưa rõ tên').trim(),
    coQuanBanHanh: String(parsed.coQuanBanHanh || 'Chưa xác định').trim(),
    ngayBanHanh: String(parsed.ngayBanHanh || '').trim(),
    ngayHieuLuc: String(parsed.ngayHieuLuc || '').trim(),
    trangThaiHieuLuc: normalizeStatus(parsed.trangThaiHieuLuc),
    ghiChuHieuLuc: String(parsed.ghiChuHieuLuc || '').trim(),
    chuyenDe: categoryId || 'noibo',
    nguon: sourceUrl || 'Tài liệu nạp thủ công / nội bộ',
    tomTat: String(parsed.tomTat || '').trim(),
    dieuKhoan: Array.isArray(parsed.dieuKhoan) ? parsed.dieuKhoan : [],
    updatedAt: new Date().toISOString(),
  };
}
