// Mô-đun đọc tài liệu đa định dạng trực tiếp trên trình duyệt (100% miễn phí, không cần backend):
// - PDF (tự tách chữ bằng pdf.js; nếu là PDF scan ít chữ thì tự chuyển sang chế độ OCR bằng Gemini Multimodal)
// - Word (.docx) bằng mammoth.js
// - Excel (.xlsx, .xls, .csv) bằng SheetJS (xlsx)
// - Ảnh chụp công văn (.jpg, .jpeg, .png, .webp) -> nén nhẹ gửi Gemini OCR
// - Văn bản thuần (.txt, .md, .json)

const CDN = {
  MAMMOTH: 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js',
  XLSX: 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
  PDFJS_ESM: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs',
  PDFJS_WORKER: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs',
};

const MAX_INLINE_BINARY_BYTES = 8 * 1024 * 1024; // 8 MB an toàn qua Apps Script & Gemini inline

const loadedScripts = new Map();
let pdfjsLibPromise = null;

function loadExternalScript(src) {
  if (loadedScripts.has(src)) return loadedScripts.get(src);
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loadedScripts.delete(src);
      reject(new Error(`Không tải được thư viện đọc tệp (${src}). Vui lòng kiểm tra kết nối mạng.`));
    };
    document.head.appendChild(script);
  });
  loadedScripts.set(src, promise);
  return promise;
}

async function loadPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import(CDN.PDFJS_ESM).then((mod) => {
      if (mod?.GlobalWorkerOptions) {
        mod.GlobalWorkerOptions.workerSrc = CDN.PDFJS_WORKER;
      }
      return mod;
    });
  }
  return pdfjsLibPromise;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function compressImageToBase64(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Không đọc được tệp ảnh.'));
    reader.readAsDataURL(file);
  });

  // Nếu ảnh nhỏ hơn 1.8MB thì gửi thẳng luôn
  if (file.size <= 1.8 * 1024 * 1024) {
    const base64 = String(dataUrl).split(',')[1] || '';
    return { base64, mimeType: file.type || 'image/jpeg' };
  }

  // Nén nhẹ về tối đa 1800px giữ chữ rõ nét cho OCR
  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Không giải mã được hình ảnh.'));
    image.src = dataUrl;
  });

  const maxDim = 1800;
  let { width, height } = img;
  if (width > maxDim || height > maxDim) {
    const ratio = Math.min(maxDim / width, maxDim / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);
  const compressed = canvas.toDataURL('image/jpeg', 0.85);
  return {
    base64: compressed.split(',')[1] || '',
    mimeType: 'image/jpeg',
  };
}

async function parseDocxFile(file) {
  await loadExternalScript(CDN.MAMMOTH);
  if (!window.mammoth) {
    throw new Error('Không khởi tạo được bộ đọc Word (.docx).');
  }
  const arrayBuffer = await file.arrayBuffer();
  const result = await window.mammoth.extractRawText({ arrayBuffer });
  const text = String(result?.value || '').trim();
  if (!text) {
    throw new Error('Tệp Word (.docx) không có nội dung văn bản trích xuất được.');
  }
  return {
    kind: 'text',
    fileType: 'docx',
    fileName: file.name,
    text,
    summary: `Đã đọc Word (.docx) "${file.name}" — ${text.length.toLocaleString('vi-VN')} ký tự.`,
  };
}

async function parseExcelFile(file) {
  await loadExternalScript(CDN.XLSX);
  if (!window.XLSX) {
    throw new Error('Không khởi tạo được bộ đọc Excel (.xlsx/.xls).');
  }
  const arrayBuffer = await file.arrayBuffer();
  const workbook = window.XLSX.read(arrayBuffer, { type: 'array' });
  const sheetBlocks = [];

  for (const sheetName of workbook.SheetNames || []) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    const nonEmptyRows = rows.filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? '').trim() !== ''));
    if (nonEmptyRows.length === 0) continue;

    const lines = nonEmptyRows.map((row) =>
      row
        .map((cell) => String(cell ?? '').replace(/\s+/g, ' ').trim())
        .join(' | ')
    );
    sheetBlocks.push(`=== BẢNG / SHEET: ${sheetName} (${nonEmptyRows.length} dòng) ===\n${lines.join('\n')}`);
  }

  const text = sheetBlocks.join('\n\n').trim();
  if (!text) {
    throw new Error('Tệp Excel không có dữ liệu trong các trang tính.');
  }

  return {
    kind: 'text',
    fileType: 'xlsx',
    fileName: file.name,
    text,
    summary: `Đã đọc Excel "${file.name}" (${sheetBlocks.length} trang tính, ${text.length.toLocaleString('vi-VN')} ký tự).`,
  };
}

async function parsePdfFile(file, onProgress) {
  const arrayBuffer = await file.arrayBuffer();

  // Thử tách văn bản trực tiếp bằng pdf.js trước (nhanh, chịu được cẩm nang hàng chục-trăm trang)
  try {
    if (onProgress) onProgress(`Đang đọc lớp văn bản PDF "${file.name}"...`);
    const pdfjsLib = await loadPdfJs();
    const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer.slice(0) });
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages || 0;
    const pagesText = [];

    for (let p = 1; p <= totalPages; p++) {
      if (onProgress && (p === 1 || p % 5 === 0 || p === totalPages)) {
        onProgress(`Đang đọc PDF "${file.name}" (trang ${p}/${totalPages})...`);
      }
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const pageStr = (content.items || [])
        .map((item) => item.str || '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (pageStr) {
        pagesText.push(`--- Trang ${p} ---\n${pageStr}`);
      }
    }

    const fullText = pagesText.join('\n\n').trim();
    const avgCharsPerPage = totalPages > 0 ? fullText.length / totalPages : 0;

    // Nếu PDF có đủ chữ thực (không phải PDF scan hình ảnh)
    if (fullText.length >= 120 && avgCharsPerPage >= 35) {
      return {
        kind: 'text',
        fileType: 'pdf',
        fileName: file.name,
        text: fullText,
        summary: `Đã đọc PDF văn bản "${file.name}" (${totalPages} trang, ${fullText.length.toLocaleString('vi-VN')} ký tự).`,
      };
    }

    // Nếu ít chữ -> đây là PDF scan (ảnh chụp công văn đóng dấu đỏ) -> chuyển sang Gemini Multimodal OCR
    if (file.size <= MAX_INLINE_BINARY_BYTES) {
      return {
        kind: 'multimodal',
        fileType: 'pdf_scan',
        fileName: file.name,
        mediaType: 'document',
        mimeType: 'application/pdf',
        base64: arrayBufferToBase64(arrayBuffer),
        text: fullText,
        summary: `Phát hiện PDF scan "${file.name}" (${totalPages} trang, ${(file.size / 1024 / 1024).toFixed(2)} MB) — sẽ gửi trực tiếp cho Gemini tự đọc chữ (OCR) và bóc tách mục lục/điều khoản.`,
      };
    }

    if (fullText.length > 0) {
      return {
        kind: 'text',
        fileType: 'pdf',
        fileName: file.name,
        text: fullText,
        summary: `Đã trích xuất một phần chữ từ PDF "${file.name}" (${fullText.length.toLocaleString('vi-VN')} ký tự). File PDF scan > 8MB nên hãy chia nhỏ file nếu thiếu chữ.`,
      };
    }

    throw new Error(
      'Tệp PDF scan này lớn hơn 8MB và không có lớp chữ copy được. Hãy tách PDF thành từng phần nhỏ hơn 8MB rồi tải lên.'
    );
  } catch (pdfErr) {
    // Dự phòng: nếu pdf.js lỗi tải CDN và file <= 8MB thì vẫn cho Gemini đọc trực tiếp PDF!
    if (file.size <= MAX_INLINE_BINARY_BYTES) {
      return {
        kind: 'multimodal',
        fileType: 'pdf',
        fileName: file.name,
        mediaType: 'document',
        mimeType: 'application/pdf',
        base64: arrayBufferToBase64(arrayBuffer),
        text: '',
        summary: `Sẵn sàng gửi trực tiếp PDF "${file.name}" (${(file.size / 1024 / 1024).toFixed(2)} MB) cho Gemini đọc và chuẩn hóa.`,
      };
    }
    throw pdfErr;
  }
}

export async function parseUploadedFile(file, onProgress) {
  if (!file) throw new Error('Chưa chọn tệp nào.');
  const nameLower = String(file.name || '').toLowerCase();

  if (nameLower.endsWith('.pdf') || file.type === 'application/pdf') {
    return parsePdfFile(file, onProgress);
  }

  if (
    nameLower.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    if (onProgress) onProgress(`Đang trích xuất văn bản từ Word "${file.name}"...`);
    return parseDocxFile(file);
  }

  if (nameLower.endsWith('.doc')) {
    throw new Error(
      'Định dạng Word cũ (.doc) chưa đọc trực tiếp trên trình duyệt được. Bạn hãy mở bằng Word → Lưu dưới dạng (Save As) → chọn .docx hoặc .pdf rồi tải lại nhé!'
    );
  }

  if (
    nameLower.endsWith('.xlsx') ||
    nameLower.endsWith('.xls') ||
    nameLower.endsWith('.csv') ||
    file.type.includes('spreadsheet') ||
    file.type.includes('excel')
  ) {
    if (onProgress) onProgress(`Đang đọc các bảng tính Excel "${file.name}"...`);
    return parseExcelFile(file);
  }

  if (
    file.type.startsWith('image/') ||
    /\.(png|jpe?g|webp)$/i.test(nameLower)
  ) {
    if (onProgress) onProgress(`Đang tối ưu hình ảnh "${file.name}" cho Gemini OCR...`);
    const { base64, mimeType } = await compressImageToBase64(file);
    return {
      kind: 'multimodal',
      fileType: 'image',
      fileName: file.name,
      mediaType: 'image',
      mimeType,
      base64,
      text: '',
      summary: `Đã nạp ảnh công văn/tài liệu "${file.name}" — bấm "Chuẩn hóa & Lưu lên Drive" để Gemini đọc chữ (OCR) và lưu vào kho.`,
    };
  }

  // Mặc định: .txt, .md, .json
  const text = await file.text();
  return {
    kind: 'text',
    fileType: nameLower.endsWith('.json') ? 'json' : nameLower.endsWith('.md') ? 'md' : 'txt',
    fileName: file.name,
    text,
    summary: `Đã đọc tệp "${file.name}" (${text.length.toLocaleString('vi-VN')} ký tự).`,
  };
}

// Chia nhỏ văn bản dài (cẩm nang 20–100 trang) theo ranh giới đoạn/trang để AI không bị cắt cụt JSON
export function splitTextIntoChunks(text, maxChunkSize = 14000) {
  const clean = String(text || '').trim();
  if (clean.length <= maxChunkSize) return [clean];

  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    if (start + maxChunkSize >= clean.length) {
      chunks.push(clean.slice(start).trim());
      break;
    }
    const slice = clean.slice(start, start + maxChunkSize);
    let cutAt = slice.lastIndexOf('\n\n');
    if (cutAt < maxChunkSize * 0.5) cutAt = slice.lastIndexOf('\n');
    if (cutAt < maxChunkSize * 0.5) cutAt = maxChunkSize;
    chunks.push(slice.slice(0, cutAt).trim());
    start += cutAt;
  }
  return chunks.filter(Boolean);
}
