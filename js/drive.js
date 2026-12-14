// Giao tiếp với Google Drive thông qua Google Apps Script Web App URL.
// Dùng Content-Type: text/plain;charset=utf-8 khi gọi POST để tránh lỗi CORS preflight.

import { sanitizeDatabase } from './storage.js';

function validateWebAppUrl(url) {
  const cleaned = String(url || '').trim();
  if (!cleaned) {
    throw new Error('Vui lòng nhập Apps Script Web App URL trước khi đồng bộ.');
  }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(cleaned)) {
    throw new Error(
      'URL không đúng định dạng Google Apps Script Web App (phải có dạng https://script.google.com/macros/s/.../exec).'
    );
  }
  return cleaned;
}

function appendQueryParam(url, key, value) {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

async function parseJsonResponse(response) {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Google Apps Script trả về lỗi HTTP ${response.status}.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      'Phản hồi từ Apps Script không phải JSON hợp lệ. Hãy kiểm tra quyền truy cập Web App ("Bất kỳ ai" / Anyone) và đã triển khai bản mới nhất.'
    );
  }
}

export async function fetchDatabaseFromDrive(webAppUrl) {
  const url = validateWebAppUrl(webAppUrl);
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
  });
  const payload = await parseJsonResponse(res);
  if (payload?.ok === false) {
    throw new Error(payload.error || 'Không đọc được dữ liệu từ Google Drive.');
  }
  const rawDb = payload?.database || payload;
  return {
    database: sanitizeDatabase(rawDb),
    hasServerGeminiKey: Boolean(payload?.hasServerGeminiKey),
    message: payload?.message || 'Đã tải dữ liệu mới nhất từ Google Drive.',
  };
}

export async function pingDriveDatabase(webAppUrl) {
  const url = validateWebAppUrl(webAppUrl);
  const targetUrl = appendQueryParam(url, 'action', 'ping');
  const res = await fetch(targetUrl, {
    method: 'GET',
    redirect: 'follow',
  });
  const payload = await parseJsonResponse(res);
  if (payload?.ok === false) {
    throw new Error(payload.error || 'Không kiểm tra được trạng thái Drive.');
  }
  return {
    lastUpdated: payload?.lastUpdated || null,
    lastAutoUpdate: payload?.lastAutoUpdate || null,
    totalDocuments: Number(payload?.totalDocuments || 0),
    hasServerGeminiKey: Boolean(payload?.hasServerGeminiKey),
  };
}

export async function callGeminiViaAppsScript(webAppUrl, geminiPayload) {
  const url = validateWebAppUrl(webAppUrl);
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify({
      action: 'geminiProxy',
      geminiPayload,
    }),
  });
  const payload = await parseJsonResponse(res);
  if (payload?.ok === false) {
    throw new Error(payload.error || 'Lỗi gọi Gemini qua Apps Script.');
  }
  return payload?.data || payload;
}

export async function triggerDailyUpdateOnDrive(webAppUrl) {
  const url = validateWebAppUrl(webAppUrl);
  const targetUrl = appendQueryParam(url, 'action', 'runDailyUpdate');
  const res = await fetch(targetUrl, {
    method: 'GET',
    redirect: 'follow',
  });
  const payload = await parseJsonResponse(res);
  if (payload?.ok === false) {
    throw new Error(payload.error || 'Không thể chạy quét cập nhật văn bản hôm nay.');
  }
  const rawDb = payload?.database || payload;
  return {
    database: sanitizeDatabase(rawDb),
    summary: payload?.summary || null,
    message: payload?.message || 'Đã hoàn tất quét cập nhật văn bản pháp luật hôm nay.',
  };
}

export async function pushDatabaseToDrive(webAppUrl, database) {
  const url = validateWebAppUrl(webAppUrl);
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify({
      action: 'saveDatabase',
      database,
    }),
  });
  const payload = await parseJsonResponse(res);
  if (payload?.ok === false) {
    throw new Error(payload.error || 'Không thể lưu dữ liệu lên Google Drive.');
  }
  const rawDb = payload?.database || database;
  return {
    database: sanitizeDatabase(rawDb),
    message: payload?.message || 'Đã đẩy toàn bộ kho dữ liệu lên Google Drive.',
  };
}

export async function searchOfficialSourcesFree({ query, appsScriptUrl, hasLocalServer }) {
  // Ưu tiên gọi Apps Script Web App URL nếu đã cấu hình (chạy được cả khi deploy tĩnh)
  const cleanUrl = String(appsScriptUrl || '').trim();
  if (/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(cleanUrl)) {
    try {
      const target = appendQueryParam(appendQueryParam(cleanUrl, 'action', 'searchOfficial'), 'q', query);
      const res = await fetch(target, { method: 'GET', redirect: 'follow' });
      const data = await parseJsonResponse(res);
      if (data?.ok && Array.isArray(data.items)) {
        return { items: data.items, via: 'Apps Script (Miễn phí)' };
      }
    } catch {
      // Rơi xuống máy chủ cục bộ nếu có
    }
  }

  // Dự phòng: gọi endpoint miễn phí của server.py cục bộ
  if (hasLocalServer) {
    try {
      const res = await fetch(`/api/official-search?q=${encodeURIComponent(query)}`, { method: 'GET' });
      const data = await res.json().catch(() => null);
      if (data?.ok && Array.isArray(data.items)) {
        return { items: data.items, via: 'Nguồn chính thống cục bộ (Miễn phí)' };
      }
    } catch {
      // Bỏ qua lỗi mạng
    }
  }

  return { items: [], via: 'Không kết nối được nguồn RSS chính thống' };
}

export async function fetchUrlTextFree({ targetUrl, appsScriptUrl, hasLocalServer }) {
  const cleanScript = String(appsScriptUrl || '').trim();
  if (/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(cleanScript)) {
    try {
      const url = appendQueryParam(appendQueryParam(cleanScript, 'action', 'fetchUrl'), 'url', targetUrl);
      const res = await fetch(url, { method: 'GET', redirect: 'follow' });
      const data = await parseJsonResponse(res);
      if (data?.ok && data.text) return data.text;
    } catch {
      // Dự phòng máy chủ cục bộ
    }
  }

  if (hasLocalServer) {
    const res = await fetch(`/api/fetch-url?url=${encodeURIComponent(targetUrl)}`, { method: 'GET' });
    const data = await res.json().catch(() => null);
    if (data?.ok && data.text) return data.text;
  }

  return '';
}

