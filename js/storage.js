// Quản lý kho dữ liệu cục bộ (localStorage), cài đặt người dùng, lịch sử tra cứu và xuất/nhập JSON.
// Không tạo dữ liệu điều luật giả mạo khi khởi tạo.

import { DEFAULT_GEMINI_MODEL, WATCHLIST_DOCUMENTS } from './config.js';

const KEYS = {
  DB: 'an_ninh_law_database_v1',
  SETTINGS: 'an_ninh_settings_v1',
  HISTORY: 'an_ninh_query_history_v1',
  SESSIONS: 'an_ninh_chat_sessions_v2',
};

export function createEmptyDatabase() {
  return {
    schemaVersion: 1,
    lastUpdated: null,
    lastAutoUpdate: null,
    documents: [],
    watchlist: WATCHLIST_DOCUMENTS,
    autoUpdateLogs: [],
  };
}

export function normalizeDocCode(code) {
  return String(code || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(KEYS.SETTINGS);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      geminiApiKey: parsed.geminiApiKey || '',
      geminiModel: parsed.geminiModel || DEFAULT_GEMINI_MODEL,
      appsScriptUrl: parsed.appsScriptUrl || '',
      groundingEnabled: parsed.groundingEnabled !== undefined ? Boolean(parsed.groundingEnabled) : true,
      groundingMode: parsed.groundingMode || 'free_official',
    };
  } catch {
    return {
      geminiApiKey: '',
      geminiModel: DEFAULT_GEMINI_MODEL,
      appsScriptUrl: '',
      groundingEnabled: true,
      groundingMode: 'free_official',
    };
  }
}

export function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  localStorage.setItem(KEYS.SETTINGS, JSON.stringify(next));
  return next;
}

export function loadDatabase() {
  try {
    const raw = localStorage.getItem(KEYS.DB);
    if (!raw) return createEmptyDatabase();
    const parsed = JSON.parse(raw);
    return sanitizeDatabase(parsed);
  } catch {
    return createEmptyDatabase();
  }
}

export function saveDatabase(db) {
  const clean = sanitizeDatabase(db);
  localStorage.setItem(KEYS.DB, JSON.stringify(clean));
  return clean;
}

export function sanitizeDatabase(raw) {
  const base = createEmptyDatabase();
  if (!raw || typeof raw !== 'object') return base;
  const docs = Array.isArray(raw.documents) ? raw.documents.map(sanitizeDocument).filter(Boolean) : [];
  return {
    schemaVersion: raw.schemaVersion || 1,
    lastUpdated: raw.lastUpdated || null,
    lastAutoUpdate: raw.lastAutoUpdate || null,
    documents: deduplicateDocuments(docs),
    watchlist: Array.isArray(raw.watchlist) && raw.watchlist.length > 0 ? raw.watchlist : WATCHLIST_DOCUMENTS,
    autoUpdateLogs: Array.isArray(raw.autoUpdateLogs) ? raw.autoUpdateLogs.slice(0, 30) : [],
  };
}

export function sanitizeDocument(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const soHieu = String(doc.soHieu || '').trim();
  const tenVanBan = String(doc.tenVanBan || '').trim();
  if (!soHieu && !tenVanBan) return null;

  const dieuKhoan = Array.isArray(doc.dieuKhoan)
    ? doc.dieuKhoan
        .filter((item) => item && (item.soDieu || item.noiDung))
        .map((item) => ({
          soDieu: String(item.soDieu || '').trim(),
          tieuDe: String(item.tieuDe || '').trim(),
          noiDung: String(item.noiDung || '').trim(),
        }))
    : [];

  return {
    id: doc.id || `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    soHieu: soHieu || 'Tài liệu nội bộ',
    tenVanBan: tenVanBan || soHieu || 'Văn bản chưa rõ tên',
    coQuanBanHanh: String(doc.coQuanBanHanh || 'Chưa xác định').trim(),
    ngayBanHanh: String(doc.ngayBanHanh || '').trim(),
    ngayHieuLuc: String(doc.ngayHieuLuc || '').trim(),
    trangThaiHieuLuc: normalizeStatus(doc.trangThaiHieuLuc),
    ghiChuHieuLuc: String(doc.ghiChuHieuLuc || '').trim(),
    chuyenDe: String(doc.chuyenDe || 'noibo').trim(),
    nguon: String(doc.nguon || '').trim(),
    tenFileGoc: String(doc.tenFileGoc || '').trim(),
    loaiTaiLieu: String(doc.loaiTaiLieu || '').trim(),
    tomTat: String(doc.tomTat || '').trim(),
    dieuKhoan,
    updatedAt: doc.updatedAt || new Date().toISOString(),
  };
}

export function normalizeStatus(status) {
  const s = String(status || '')
    .trim()
    .toLowerCase();
  if (s === 'dang_co_hieu_luc' || s.includes('đang có hiệu lực') || s === 'active') {
    return 'dang_co_hieu_luc';
  }
  if (s === 'sap_co_hieu_luc' || s.includes('sắp có hiệu lực') || s === 'upcoming') {
    return 'sap_co_hieu_luc';
  }
  if (
    s === 'het_hieu_luc' ||
    s.includes('hết hiệu lực') ||
    s.includes('bị sửa đổi') ||
    s.includes('bị thay thế') ||
    s === 'expired'
  ) {
    return 'het_hieu_luc';
  }
  return 'can_doi_chieu';
}

export function deduplicateDocuments(docs) {
  const map = new Map();
  for (const doc of docs) {
    const key = normalizeDocCode(doc.soHieu) || doc.id;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, doc);
    } else {
      // Giữ bản ghi mới hơn hoặc có nhiều điều khoản hơn
      const mergedArticles =
        doc.dieuKhoan.length >= existing.dieuKhoan.length ? doc.dieuKhoan : existing.dieuKhoan;
      map.set(key, {
        ...existing,
        ...doc,
        dieuKhoan: mergedArticles,
        updatedAt: doc.updatedAt || existing.updatedAt,
      });
    }
  }
  return Array.from(map.values());
}

export function upsertDocument(db, newDoc) {
  const cleanDoc = sanitizeDocument(newDoc);
  if (!cleanDoc) return db;
  const key = normalizeDocCode(cleanDoc.soHieu);
  const nextDocs = [...db.documents];
  const idx = nextDocs.findIndex((d) => normalizeDocCode(d.soHieu) === key && key !== '');
  if (idx >= 0) {
    nextDocs[idx] = { ...nextDocs[idx], ...cleanDoc, id: nextDocs[idx].id, updatedAt: new Date().toISOString() };
  } else {
    nextDocs.unshift(cleanDoc);
  }
  const updated = {
    ...db,
    lastUpdated: new Date().toISOString(),
    documents: nextDocs,
  };
  return saveDatabase(updated);
}

export function deleteDocument(db, docId) {
  const updated = {
    ...db,
    lastUpdated: new Date().toISOString(),
    documents: db.documents.filter((d) => d.id !== docId),
  };
  return saveDatabase(updated);
}

export function getDatabaseStats(db) {
  const totalDocs = db.documents.length;
  const totalArticles = db.documents.reduce(
    (sum, doc) => sum + (Array.isArray(doc.dieuKhoan) ? doc.dieuKhoan.length : 0),
    0
  );
  return {
    totalDocs,
    totalArticles,
    lastSync: db.lastAutoUpdate || db.lastUpdated || null,
  };
}

function stripVietnameseAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

export function searchLocalDocuments(db, query, categoryId) {
  const docs = db.documents || [];
  if (docs.length === 0) return [];

  // Luôn giữ tài liệu nội bộ / cẩm nang trong phạm vi tìm kiếm để AI áp dụng xuyên suốt mọi chuyên đề
  const filteredByCategory =
    categoryId && categoryId !== 'all'
      ? docs.filter((d) => d.chuyenDe === categoryId || d.chuyenDe === 'noibo')
      : docs;

  const rawTokens = String(query || '')
    .toLowerCase()
    .split(/[\s,.;:?!()/"'-]+/)
    .filter((t) => t.length >= 2);

  const normTokens = Array.from(new Set(rawTokens.map(stripVietnameseAccents).filter((t) => t.length >= 2)));

  if (normTokens.length === 0) {
    return filteredByCategory.slice(0, 6).map((doc) => ({
      doc,
      score: 1,
      matchedArticles: (doc.dieuKhoan || []).slice(0, 5),
    }));
  }

  // Tạo thêm cụm 2 từ liên tiếp (bigrams) giúp khớp chính xác thuật ngữ pháp lý/nghiệp vụ
  const bigrams = [];
  for (let i = 0; i < rawTokens.length - 1; i++) {
    bigrams.push(stripVietnameseAccents(`${rawTokens[i]} ${rawTokens[i + 1]}`));
  }

  const scored = filteredByCategory.map((doc) => {
    const headerRaw = `${doc.soHieu} ${doc.tenVanBan} ${doc.tenFileGoc || ''} ${doc.tomTat} ${doc.ghiChuHieuLuc}`;
    const headerNorm = stripVietnameseAccents(headerRaw);
    let score = 0;
    for (const tk of normTokens) {
      if (headerNorm.includes(tk)) score += 3;
    }
    for (const bg of bigrams) {
      if (headerNorm.includes(bg)) score += 5;
    }

    const matchedArticles = (doc.dieuKhoan || [])
      .map((art) => {
        const textNorm = stripVietnameseAccents(`${art.soDieu} ${art.tieuDe} ${art.noiDung}`);
        let artScore = 0;
        for (const tk of normTokens) {
          if (textNorm.includes(tk)) artScore += 2;
        }
        for (const bg of bigrams) {
          if (textNorm.includes(bg)) artScore += 4;
        }
        return { art, artScore };
      })
      .filter((x) => x.artScore > 0)
      .sort((a, b) => b.artScore - a.artScore)
      .slice(0, 8);

    score += matchedArticles.reduce((acc, x) => acc + x.artScore, 0);

    // Ưu tiên nhẹ cho tài liệu nội bộ / cẩm nang tự soạn khi có khớp từ khóa
    if (score > 0 && doc.chuyenDe === 'noibo') {
      score += 4;
    }

    return {
      doc,
      score,
      matchedArticles: matchedArticles.map((x) => x.art),
    };
  });

  const hits = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  // Nếu người dùng đang chọn đúng chuyên đề Tài liệu nội bộ mà từ khóa hỏi chung chung -> vẫn đưa danh mục tài liệu nội bộ vào ngữ cảnh
  if (hits.length === 0 && categoryId === 'noibo') {
    return filteredByCategory.slice(0, 6).map((doc) => ({
      doc,
      score: 1,
      matchedArticles: (doc.dieuKhoan || []).slice(0, 5),
    }));
  }

  return hits;
}

export function loadHistory() {
  try {
    const raw = localStorage.getItem(KEYS.HISTORY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveHistory(items) {
  const trimmed = items.slice(0, 20);
  localStorage.setItem(KEYS.HISTORY, JSON.stringify(trimmed));
  return trimmed;
}

export function createChatSession(focusId = 'all') {
  return {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: 'Phiên tư vấn mới',
    focusId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
  };
}

export function loadChatSessions() {
  try {
    const raw = localStorage.getItem(KEYS.SESSIONS);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s) => s && s.id && Array.isArray(s.messages));
  } catch {
    return [];
  }
}

export function saveChatSessions(sessions) {
  const trimmed = (sessions || []).slice(0, 25);
  localStorage.setItem(KEYS.SESSIONS, JSON.stringify(trimmed));
  return trimmed;
}

export function exportDatabaseToJsonFile(db) {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `law_database_${dateStamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
