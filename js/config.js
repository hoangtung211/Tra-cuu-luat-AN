// Cấu hình chuyên đề, danh mục văn bản theo dõi, câu hỏi mẫu và trạng thái hiệu lực
// Tuyệt đối KHÔNG chứa nội dung điều/khoản/mức phạt mẫu tự sinh từ trí nhớ.

export const APP_VERSION = '1.0.0';
export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

export const GEMINI_MODELS = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Miễn phí Free Tier - Khuyên dùng)',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite (Siêu nhanh, tiết kiệm hạn mức Free)',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon (Phân tích sâu)',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon (Chuyên sâu — Paid Tier)',
  },
];

export const GROUNDING_MODES = [
  {
    id: 'free_official',
    label: 'Miễn phí 100% (Nguồn chính thống qua Apps Script / Server — Free Tier)',
  },
  {
    id: 'paid_grounding',
    label: 'Google Search Grounding trực tiếp của Gemini (Cần bật Paid Tier)',
  },
];

export const OFFICIAL_LEGAL_DOMAINS = [
  'vanban.chinhphu.vn',
  'vbpl.vn',
  'dulieuphapluat.vn',
  'congbao.chinhphu.vn',
  'bocongan.gov.vn',
];

// 4 trọng tâm gọn trên thanh HUD của Chatbot
export const CHAT_FOCUS_AREAS = [
  { id: 'all', label: 'Tất cả' },
  { id: 'cutru', label: 'Người nước ngoài' },
  { id: 'anm', label: 'An ninh mạng' },
  { id: 'vphc', label: 'VPHC & Nghiệp vụ' },
];

export const CATEGORIES = [
  { id: 'all', label: 'Tất cả' },
  { id: 'vphc', label: 'Xử phạt VPHC' },
  { id: 'anm', label: 'An ninh mạng' },
  { id: 'cutru', label: 'Cư trú & Người nước ngoài' },
  { id: 'doanhnghiep', label: 'Doanh nghiệp & KD có ĐK' },
  { id: 'kntc', label: 'Khiếu nại, tố cáo' },
  { id: 'hinhsu', label: 'Hình sự & TTHS' },
  { id: 'dansu', label: 'Dân sự & Nghiệp vụ' },
  { id: 'noibo', label: 'Tài liệu nội bộ' },
];

export const STATUS_META = {
  dang_co_hieu_luc: {
    label: 'Đang có hiệu lực',
    badgeClass: 'badge-active',
  },
  sap_co_hieu_luc: {
    label: 'Sắp có hiệu lực',
    badgeClass: 'badge-upcoming',
  },
  het_hieu_luc: {
    label: 'Hết hiệu lực / Đã bị sửa đổi',
    badgeClass: 'badge-expired',
  },
  can_doi_chieu: {
    label: 'Cần đối chiếu thêm',
    badgeClass: 'badge-verify',
  },
};

// Danh mục theo dõi các văn bản trọng tâm hiện hành để đối chiếu qua Google Search Grounding.
// KHÔNG chứa điều khoản trích sẵn — mọi nội dung điều luật phải đến từ kho đã nạp hoặc nguồn web kiểm chứng.
export const WATCHLIST_DOCUMENTS = [
  {
    soHieu: '282/2025/NĐ-CP',
    tenVanBan: 'Nghị định quy định xử phạt vi phạm hành chính trong lĩnh vực an ninh, trật tự, an toàn xã hội; phòng, chống tệ nạn xã hội; phòng, chống bạo lực gia đình',
    coQuanBanHanh: 'Chính phủ',
    chuyenDe: 'vphc',
    ghiChuHieuLuc: 'Thay thế Nghị định 144/2021/NĐ-CP — đối chiếu hiệu lực trực tiếp qua Grounding',
  },
  {
    soHieu: '116/2025/QH15',
    tenVanBan: 'Luật An ninh mạng 2025',
    coQuanBanHanh: 'Quốc hội',
    chuyenDe: 'anm',
    ghiChuHieuLuc: 'Thay thế Luật An ninh mạng 2018 — đối chiếu hiệu lực trực tiếp qua Grounding',
  },
  {
    soHieu: '06/VBHN-VPQH',
    tenVanBan: 'Luật Cư trú 2020 (Văn bản hợp nhất năm 2026, sửa đổi bởi Luật 118/2025/QH15)',
    coQuanBanHanh: 'Văn phòng Quốc hội',
    chuyenDe: 'cutru',
    ghiChuHieuLuc: 'Hợp nhất Luật Cư trú 2020 và Luật sửa đổi 118/2025/QH15',
  },
  {
    soHieu: 'VBHN Luật XNC Người nước ngoài',
    tenVanBan: 'Luật Nhập cảnh, xuất cảnh, quá cảnh, cư trú của người nước ngoài tại Việt Nam (hiện hành)',
    coQuanBanHanh: 'Quốc hội',
    chuyenDe: 'cutru',
    ghiChuHieuLuc: 'Theo dõi văn bản hợp nhất và các nghị định hướng dẫn khai báo tạm trú mới nhất',
  },
  {
    soHieu: '96/2016/NĐ-CP & 56/2023/NĐ-CP',
    tenVanBan: 'Quy định điều kiện về an ninh, trật tự đối với một số ngành, nghề đầu tư kinh doanh có điều kiện',
    coQuanBanHanh: 'Chính phủ',
    chuyenDe: 'doanhnghiep',
    ghiChuHieuLuc: 'Theo dõi sửa đổi, bổ sung và thẩm quyền cấp/kiểm tra GCN đủ điều kiện ANTT',
  },
  {
    soHieu: 'Luật Khiếu nại & Luật Tố cáo',
    tenVanBan: 'Luật Khiếu nại, Luật Tố cáo, Luật Tiếp công dân và các văn bản hướng dẫn thi hành',
    coQuanBanHanh: 'Quốc hội / Chính phủ',
    chuyenDe: 'kntc',
    ghiChuHieuLuc: 'Đối chiếu quy trình, thời hạn tiếp nhận và giải quyết đơn thư tại cơ sở',
  },
  {
    soHieu: 'BLHS & BLTTHS (hiện hành)',
    tenVanBan: 'Bộ luật Hình sự và Bộ luật Tố tụng hình sự cùng các luật sửa đổi, bổ sung',
    coQuanBanHanh: 'Quốc hội',
    chuyenDe: 'hinhsu',
    ghiChuHieuLuc: 'Đối chiếu thẩm quyền tiếp nhận, xác minh sơ bộ tin báo, tố giác tội phạm của Công an cấp xã/phường',
  },
];

// 4 tình huống khởi đầu gọn gàng, đi thẳng trọng tâm Người nước ngoài & An ninh mạng
export const STARTER_PROMPTS = [
  {
    focus: 'cutru',
    tag: 'Người nước ngoài',
    text: 'Khách nước ngoài quá hạn tạm trú, chỉ đưa ảnh chụp hộ chiếu trên điện thoại → xử lý ban đầu thế nào?',
  },
  {
    focus: 'anm',
    tag: 'An ninh mạng',
    text: 'Phát hiện tài khoản Facebook trên địa bàn đăng tin sai sự thật → quy trình xác minh & thu chứng cứ số?',
  },
  {
    focus: 'cutru',
    tag: 'Lưu trú • NĐ 282/2025',
    text: 'Nhà nghỉ không khai báo tạm trú cho 2 khách nước ngoài, chủ cơ sở quanh co → lập biên bản và xử phạt ra sao?',
  },
  {
    focus: 'anm',
    tag: 'Lừa đảo công nghệ cao',
    text: 'Dân đến trình báo bị lừa chuyển tiền qua mạng → Công an phường tiếp nhận, phong tỏa & chuyển hồ sơ thế nào?',
  },
];

export const SAMPLE_QUESTIONS = STARTER_PROMPTS;

export const MANDATORY_DISCLAIMER =
  'Thông tin hỗ trợ tra cứu nhanh; cần đối chiếu bản gốc trên Công báo / CSDLQG về VBPL trước khi áp dụng.';

export function getTodayViString() {
  return new Date().toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function getCategoryLabel(categoryId) {
  const found = CATEGORIES.find((c) => c.id === categoryId);
  return found ? found.label : 'Khác';
}
