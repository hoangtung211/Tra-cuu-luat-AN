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

// Tình huống thực tế & câu hỏi gợi ý sát nghiệp vụ Tổ An ninh Công an phường
export const SAMPLE_QUESTIONS = [
  {
    category: 'cutru',
    kind: 'scenario',
    text: 'Tình huống: Kiểm tra đột xuất nhà nghỉ trên địa bàn phường lúc 23h phát hiện 2 khách người nước ngoài không có khai báo tạm trú, chủ cơ sở quanh co không hợp tác. Tổ An ninh cần xử lý từng bước ra sao và viện dẫn căn cứ hiện hành nào?',
  },
  {
    category: 'anm',
    kind: 'scenario',
    text: 'Tình huống: Phát hiện tài khoản Facebook cư trú trên địa bàn phường đăng tin sai sự thật gây hoang mang về công tác giải phóng mặt bằng. Tổ An ninh Công an phường phối hợp xác minh, lập hồ sơ và đề xuất xử lý theo Luật An ninh mạng 2025 (116/2025/QH15) thế nào?',
  },
  {
    category: 'vphc',
    kind: 'quick',
    text: 'Hành vi không khai báo tạm trú cho người nước ngoài tại cơ sở lưu trú bị xử phạt theo điều, khoản nào của Nghị định 282/2025/NĐ-CP hiện hành?',
  },
  {
    category: 'doanhnghiep',
    kind: 'scenario',
    text: 'Tình huống: Cơ sở kinh doanh dịch vụ lưu trú / karaoke hoạt động khi chưa có Giấy chứng nhận đủ điều kiện về ANTT và có dấu hiệu tụ tập phức tạp. Quy trình kiểm tra, lập biên bản và xử lý theo quy định hiện hành?',
  },
  {
    category: 'cutru',
    kind: 'quick',
    text: 'Các điểm mới về đăng ký thường trú, tạm trú và xóa đăng ký cư trú theo Luật Cư trú hợp nhất (VBHN 06/VBHN-VPQH năm 2026 sửa đổi bởi Luật 118/2025/QH15) là gì?',
  },
  {
    category: 'kntc',
    kind: 'scenario',
    text: 'Tình huống: Công dân đến trụ sở Công an phường gửi đơn tố cáo nặc danh kèm chứng cứ về hành vi tụ tập khiếu kiện đông người trái phép. Thẩm quyền tiếp nhận, phân loại và thời hạn xử lý thế nào?',
  },
  {
    category: 'hinhsu',
    kind: 'scenario',
    text: 'Tình huống: Người dân trình báo vụ việc có dấu hiệu lừa đảo chiếm đoạt tài sản qua mạng trên địa bàn phường. Thẩm quyền tiếp nhận, xác minh sơ bộ và chuyển tin báo tội phạm của Công an phường theo BLTTHS hiện hành?',
  },
  {
    category: 'dansu',
    kind: 'scenario',
    text: 'Tình huống: Mâu thuẫn tranh chấp lối đi chung giữa hai hộ dân có nguy cơ dẫn đến xô xát, mất ANTT. Tổ An ninh phối hợp lực lượng bảo vệ ANTT ở cơ sở hòa giải và phòng ngừa thế nào cho đúng thẩm quyền?',
  },
  {
    category: 'noibo',
    kind: 'quick',
    text: 'Rà soát các văn bản, quy trình nội bộ đã nạp trong kho Google Drive của Tổ An ninh liên quan đến công tác quản lý địa bàn.',
  },
];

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
