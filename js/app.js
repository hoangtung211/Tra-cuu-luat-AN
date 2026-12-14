// Bộ điều khiển giao diện chính của Webapp Tra cứu Pháp luật Tổ An ninh Công an phường
// Tối ưu cả PC (2 cột, sidebar) lẫn Điện thoại (Bottom Nav), đồng bộ Google Drive thời gian thực.

import {
  CATEGORIES,
  GEMINI_MODELS,
  GROUNDING_MODES,
  MANDATORY_DISCLAIMER,
  SAMPLE_QUESTIONS,
  STATUS_META,
  WATCHLIST_DOCUMENTS,
  getCategoryLabel,
  getTodayViString,
} from './config.js';
import {
  fetchDatabaseFromDrive,
  fetchUrlTextFree,
  pingDriveDatabase,
  pushDatabaseToDrive,
  searchOfficialSourcesFree,
  triggerDailyUpdateOnDrive,
} from './drive.js';
import { parseUploadedFile } from './file-parser.js';
import { normalizeLegalDocument, queryLegalAssistant } from './gemini.js';
import {
  deleteDocument,
  exportDatabaseToJsonFile,
  getDatabaseStats,
  loadDatabase,
  loadHistory,
  loadSettings,
  sanitizeDatabase,
  saveDatabase,
  saveHistory,
  saveSettings,
  upsertDocument,
} from './storage.js';

const AUTO_SYNC_INTERVAL_MS = 60000;

const state = {
  activeTab: 'lookup',
  selectedCategory: 'all',
  consultMode: 'scenario', // 'scenario' | 'quick'
  settings: loadSettings(),
  database: loadDatabase(),
  history: loadHistory(),
  isQuerying: false,
  isSyncingDrive: false,
  serverProxyAvailable: false,
  localOfficialSearchAvailable: false,
  appsScriptHasGeminiKey: false,
  lastRealtimeSyncAt: null,
  pendingIngestFile: null, // { kind, fileType, fileName, mediaType?, mimeType?, base64?, text }
};

// DOM References
const dom = {
  headerTodayDate: document.getElementById('headerTodayDate'),
  sidebarTodayDate: document.getElementById('sidebarTodayDate'),
  mobileSyncBadge: document.getElementById('mobileSyncBadge'),
  sidebarSyncDot: document.getElementById('sidebarSyncDot'),
  sidebarSyncText: document.getElementById('sidebarSyncText'),
  sidebarSyncSub: document.getElementById('sidebarSyncSub'),
  sidebarWatchlistList: document.getElementById('sidebarWatchlistList'),
  sidebarShareLinkBtn: document.getElementById('sidebarShareLinkBtn'),
  sidebarSettingsBtn: document.getElementById('sidebarSettingsBtn'),
  sidebarApiDot: document.getElementById('sidebarApiDot'),
  sideNavLookupBtn: document.getElementById('sideNavLookupBtn'),
  sideNavDatabaseBtn: document.getElementById('sideNavDatabaseBtn'),

  openSettingsBtn: document.getElementById('openSettingsBtn'),
  bannerOpenSettingsBtn: document.getElementById('bannerOpenSettingsBtn'),
  apiKeyStatusDot: document.getElementById('apiKeyStatusDot'),
  apiKeyNoticeBanner: document.getElementById('apiKeyNoticeBanner'),
  appMain: document.querySelector('.app-main'),

  tabLookup: document.getElementById('tabLookup'),
  tabDatabase: document.getElementById('tabDatabase'),
  navLookupBtn: document.getElementById('navLookupBtn'),
  navDatabaseBtn: document.getElementById('navDatabaseBtn'),
  queryForm: document.getElementById('queryForm'),
  queryInput: document.getElementById('queryInput'),
  submitQueryBtn: document.getElementById('submitQueryBtn'),

  categoryChipList: document.getElementById('categoryChipList'),
  modeScenarioBtn: document.getElementById('modeScenarioBtn'),
  modeQuickBtn: document.getElementById('modeQuickBtn'),
  groundingToggle: document.getElementById('groundingToggle'),
  groundingStatePill: document.getElementById('groundingStatePill'),
  groundingModeNote: document.getElementById('groundingModeNote'),
  lookupResultsContainer: document.getElementById('lookupResultsContainer'),
  sampleQuestionsList: document.getElementById('sampleQuestionsList'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
  watchlistCountBadge: document.getElementById('watchlistCountBadge'),
  lookupWatchlistList: document.getElementById('lookupWatchlistList'),

  statTotalDocs: document.getElementById('statTotalDocs'),
  statTotalArticles: document.getElementById('statTotalArticles'),
  statLastSync: document.getElementById('statLastSync'),
  appsScriptUrlInput: document.getElementById('appsScriptUrlInput'),
  pullDriveBtn: document.getElementById('pullDriveBtn'),
  triggerDailyUpdateBtn: document.getElementById('triggerDailyUpdateBtn'),
  pushDriveBtn: document.getElementById('pushDriveBtn'),
  copyShareLinkBtn: document.getElementById('copyShareLinkBtn'),
  exportJsonBtn: document.getElementById('exportJsonBtn'),
  importJsonInput: document.getElementById('importJsonInput'),
  driveSyncStatus: document.getElementById('driveSyncStatus'),

  ingestCategorySelect: document.getElementById('ingestCategorySelect'),
  ingestUrlInput: document.getElementById('ingestUrlInput'),
  ingestFileInput: document.getElementById('ingestFileInput'),
  ingestDropzone: document.getElementById('ingestDropzone'),
  ingestFilePill: document.getElementById('ingestFilePill'),
  ingestFilePillText: document.getElementById('ingestFilePillText'),
  clearIngestFileBtn: document.getElementById('clearIngestFileBtn'),
  ingestTextInput: document.getElementById('ingestTextInput'),
  normalizeSaveBtn: document.getElementById('normalizeSaveBtn'),
  ingestStatusBox: document.getElementById('ingestStatusBox'),

  docFilterInput: document.getElementById('docFilterInput'),
  storedDocsList: document.getElementById('storedDocsList'),
  autoUpdateLogsList: document.getElementById('autoUpdateLogsList'),

  settingsModal: document.getElementById('settingsModal'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  geminiApiKeyInput: document.getElementById('geminiApiKeyInput'),
  toggleApiKeyVisBtn: document.getElementById('toggleApiKeyVisBtn'),
  geminiModelSelect: document.getElementById('geminiModelSelect'),
  groundingModeSelect: document.getElementById('groundingModeSelect'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  toastContainer: document.getElementById('toastContainer'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTimeVi(isoStr) {
  if (!isoStr) return 'Chưa đồng bộ';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function formatTimeShortVi(dateObj) {
  if (!dateObj) return '';
  return dateObj.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

function showToast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : ''}`;
  el.textContent = message;
  dom.toastContainer.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3800);
}

function setStatusBox(el, message, type = 'info') {
  if (!message) {
    el.className = 'sync-status-box hidden';
    el.textContent = '';
    return;
  }
  el.className = `sync-status-box ${type}`;
  el.textContent = message;
}

function hasValidAppsScriptUrl() {
  return /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(
    String(state.settings.appsScriptUrl || '').trim()
  );
}

function hasActiveGeminiAuth() {
  return (
    Boolean(state.settings.geminiApiKey?.trim()) ||
    state.serverProxyAvailable ||
    hasValidAppsScriptUrl()
  );
}

function updateApiKeyIndicators() {
  const ready = hasActiveGeminiAuth();
  dom.apiKeyStatusDot.className = `status-dot ${ready ? 'dot-ok' : 'dot-warn'}`;
  if (dom.sidebarApiDot) {
    dom.sidebarApiDot.className = `inline-dot ${ready ? 'dot-ok' : 'dot-warn'}`;
  }
  dom.apiKeyNoticeBanner.classList.toggle('hidden', ready);
}

function updateDriveSyncIndicators(mode, detailText = '') {
  const docCount = (state.database.documents || []).length;
  if (mode === 'connected') {
    const timeStr = formatTimeShortVi(state.lastRealtimeSyncAt || new Date());
    dom.sidebarSyncDot.className = 'live-dot dot-ok';
    dom.sidebarSyncText.textContent = `Đã đồng bộ Drive • ${timeStr}`;
    dom.sidebarSyncSub.textContent = detailText || `${docCount} văn bản • Tự đồng bộ mỗi 60 giây`;
    dom.mobileSyncBadge.textContent = `Drive ${timeStr}`;
  } else if (mode === 'syncing') {
    dom.sidebarSyncDot.className = 'live-dot dot-warn';
    dom.sidebarSyncText.textContent = 'Đang đồng bộ Google Drive...';
    dom.sidebarSyncSub.textContent = detailText || 'Đang kiểm tra dữ liệu mới nhất';
    dom.mobileSyncBadge.textContent = 'Đang đồng bộ...';
  } else if (mode === 'error') {
    dom.sidebarSyncDot.className = 'live-dot dot-warn';
    dom.sidebarSyncText.textContent = 'Chưa đồng bộ được Drive';
    dom.sidebarSyncSub.textContent = detailText || 'Kiểm tra lại Apps Script Web App URL';
    dom.mobileSyncBadge.textContent = 'Lỗi đồng bộ';
  } else {
    dom.sidebarSyncDot.className = 'live-dot dot-idle';
    dom.sidebarSyncText.textContent = 'Chưa kết nối Google Drive';
    dom.sidebarSyncSub.textContent = 'Nhập Apps Script URL ở Tab Kho dữ liệu';
    dom.mobileSyncBadge.textContent = 'Chưa nối Drive';
  }
}

// Đọc ?drive=<encoded_apps_script_url> khi đồng đội mở link chia sẻ của Tổ
function applySharedDriveUrlFromLocation() {
  try {
    const params = new URLSearchParams(window.location.search);
    const sharedDrive = params.get('drive');
    if (sharedDrive && /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(sharedDrive.trim())) {
      state.settings = saveSettings({ appsScriptUrl: sharedDrive.trim() });
      showToast('Đã tự động kết nối kho Google Drive chung của Tổ An ninh.', 'success');
    }
  } catch {
    // Bỏ qua nếu trình duyệt không hỗ trợ URLSearchParams
  }
}

function buildShareableLink() {
  const driveUrl = String(state.settings.appsScriptUrl || dom.appsScriptUrlInput.value || '').trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(driveUrl)) {
    throw new Error('Vui lòng nhập Apps Script Web App URL hợp lệ trước khi tạo link chia sẻ.');
  }
  state.settings = saveSettings({ appsScriptUrl: driveUrl });
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  return `${baseUrl}?drive=${encodeURIComponent(driveUrl)}`;
}

async function handleCopyShareLink() {
  try {
    const shareUrl = buildShareableLink();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(shareUrl);
    } else {
      window.prompt('Sao chép đường link chia sẻ đồng bộ cho Tổ An ninh:', shareUrl);
    }
    showToast('Đã sao chép đường link chia sẻ đồng bộ Drive cho Tổ!', 'success');
    setStatusBox(
      dom.driveSyncStatus,
      `Đã sao chép link chia sẻ: ${shareUrl.slice(0, 90)}... (Gửi link này vào nhóm — mọi người mở lên là tự đồng bộ Drive ngay!)`,
      'success'
    );
  } catch (err) {
    showToast(err.message, 'error');
    if (state.activeTab !== 'database') {
      switchTab('database');
    }
  }
}

async function detectServerProxy() {
  try {
    const res = await fetch('/api/health', { method: 'GET' });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      state.serverProxyAvailable = Boolean(data?.hasGeminiKey);
      state.localOfficialSearchAvailable = Boolean(data?.freeOfficialSearch);
    }
  } catch {
    state.serverProxyAvailable = false;
    state.localOfficialSearchAvailable = false;
  }
  updateApiKeyIndicators();
}

// Đồng bộ tự động thời gian thực với Google Drive
async function syncWithDriveSilently({ forceFullPull = false, showNotifyOnChange = false } = {}) {
  if (!hasValidAppsScriptUrl() || state.isSyncingDrive) return;
  state.isSyncingDrive = true;
  if (!state.lastRealtimeSyncAt) {
    updateDriveSyncIndicators('syncing');
  }

  try {
    const driveUrl = state.settings.appsScriptUrl.trim();
    let shouldPull = forceFullPull || !state.database.lastUpdated;

    if (!shouldPull) {
      const ping = await pingDriveDatabase(driveUrl);
      state.appsScriptHasGeminiKey = ping.hasServerGeminiKey;
      const localStamp = state.database.lastUpdated || '';
      const remoteStamp = ping.lastUpdated || '';
      if (
        (remoteStamp && remoteStamp !== localStamp) ||
        ping.totalDocuments !== (state.database.documents || []).length
      ) {
        shouldPull = true;
      }
    }

    if (shouldPull) {
      const { database, hasServerGeminiKey } = await fetchDatabaseFromDrive(driveUrl);
      state.appsScriptHasGeminiKey = hasServerGeminiKey;
      const prevStamp = state.database.lastUpdated;
      state.database = saveDatabase(database);
      renderDatabaseTab();
      renderWatchlist();
      if (showNotifyOnChange && prevStamp && prevStamp !== state.database.lastUpdated) {
        showToast(
          `Đã tự động đồng bộ dữ liệu mới nhất từ Google Drive (${state.database.documents.length} văn bản).`,
          'success'
        );
      }
    }

    state.lastRealtimeSyncAt = new Date();
    updateApiKeyIndicators();
    updateDriveSyncIndicators('connected');
  } catch (err) {
    updateDriveSyncIndicators('error', err.message);
  } finally {
    state.isSyncingDrive = false;
  }
}

function startRealtimeDriveSyncLoop() {
  if (hasValidAppsScriptUrl()) {
    syncWithDriveSilently({ forceFullPull: true, showNotifyOnChange: false });
  } else {
    updateDriveSyncIndicators('idle');
  }

  setInterval(() => {
    if (document.visibilityState === 'visible' && hasValidAppsScriptUrl()) {
      syncWithDriveSilently({ forceFullPull: false, showNotifyOnChange: true });
    }
  }, AUTO_SYNC_INTERVAL_MS);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && hasValidAppsScriptUrl()) {
      syncWithDriveSilently({ forceFullPull: false, showNotifyOnChange: true });
    }
  });
}

function switchTab(tabName) {
  state.activeTab = tabName;
  const isLookup = tabName === 'lookup';
  dom.tabLookup.classList.toggle('active', isLookup);
  dom.tabDatabase.classList.toggle('active', !isLookup);

  dom.navLookupBtn.classList.toggle('active', isLookup);
  dom.navDatabaseBtn.classList.toggle('active', !isLookup);
  dom.navLookupBtn.setAttribute('aria-selected', String(isLookup));
  dom.navDatabaseBtn.setAttribute('aria-selected', String(!isLookup));

  if (dom.sideNavLookupBtn && dom.sideNavDatabaseBtn) {
    dom.sideNavLookupBtn.classList.toggle('active', isLookup);
    dom.sideNavDatabaseBtn.classList.toggle('active', !isLookup);
    dom.sideNavLookupBtn.setAttribute('aria-selected', String(isLookup));
    dom.sideNavDatabaseBtn.setAttribute('aria-selected', String(!isLookup));
  }

  dom.queryForm.classList.toggle('hidden', !isLookup);
  dom.appMain.classList.toggle('db-tab-active', !isLookup);
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function setConsultMode(mode) {
  state.consultMode = mode === 'quick' ? 'quick' : 'scenario';
  const isScenario = state.consultMode === 'scenario';
  dom.modeScenarioBtn.classList.toggle('active', isScenario);
  dom.modeQuickBtn.classList.toggle('active', !isScenario);
  dom.modeScenarioBtn.setAttribute('aria-checked', String(isScenario));
  dom.modeQuickBtn.setAttribute('aria-checked', String(!isScenario));
  dom.queryInput.placeholder = isScenario
    ? 'Mô tả tình huống thực tế trên địa bàn để được tư vấn hướng xử lý bám sát văn bản hiện hành...'
    : 'Nhập số hiệu văn bản, hành vi vi phạm hoặc điều luật cần tra cứu nhanh...';
}

function renderCategories() {
  dom.categoryChipList.innerHTML = CATEGORIES.map((cat) => {
    const active = cat.id === state.selectedCategory;
    return `<button
      type="button"
      class="category-chip ${active ? 'active' : ''}"
      data-category="${escapeHtml(cat.id)}"
      role="tab"
      aria-selected="${active}"
    >${escapeHtml(cat.label)}</button>`;
  }).join('');

  dom.categoryChipList.querySelectorAll('.category-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedCategory = btn.dataset.category;
      renderCategories();
      renderSampleQuestions();
      renderWatchlist();
    });
  });
}

function renderGroundingState() {
  const on = Boolean(state.settings.groundingEnabled);
  const isPaid = state.settings.groundingMode === 'paid_grounding';
  dom.groundingToggle.checked = on;
  dom.groundingStatePill.textContent = on ? 'ĐANG BẬT' : 'ĐÃ TẮT';
  dom.groundingStatePill.className = `pill-live ${on ? '' : 'pill-off'}`;
  if (dom.groundingModeNote) {
    dom.groundingModeNote.textContent = isPaid
      ? '(Google Search Grounding — Paid Tier)'
      : '(Miễn phí Free Tier)';
  }
}

function renderSampleQuestions() {
  const filtered =
    state.selectedCategory === 'all'
      ? SAMPLE_QUESTIONS.slice(0, 6)
      : SAMPLE_QUESTIONS.filter((q) => q.category === state.selectedCategory);

  const list = filtered.length > 0 ? filtered : SAMPLE_QUESTIONS.slice(0, 4);

  dom.sampleQuestionsList.innerHTML = list
    .map(
      (q) => `
      <button
        type="button"
        class="sample-q-btn"
        data-question="${escapeHtml(q.text)}"
        data-kind="${escapeHtml(q.kind || 'scenario')}"
      >
        <div class="sample-q-meta">
          <span class="sample-q-tag">${escapeHtml(getCategoryLabel(q.category))}</span>
          <span class="sample-q-tag ${q.kind === 'scenario' ? 'sample-q-tag-scenario' : ''}">
            ${q.kind === 'scenario' ? 'Tình huống thực tế' : 'Tra cứu nhanh'}
          </span>
        </div>
        <span>${escapeHtml(q.text)}</span>
      </button>`
    )
    .join('');

  dom.sampleQuestionsList.querySelectorAll('.sample-q-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setConsultMode(btn.dataset.kind === 'quick' ? 'quick' : 'scenario');
      dom.queryInput.value = btn.dataset.question;
      autoResizeTextarea();
      handleLegalQuery(btn.dataset.question);
    });
  });
}

function renderWatchlist() {
  const allWatchlist = state.database?.watchlist?.length ? state.database.watchlist : WATCHLIST_DOCUMENTS;
  const items =
    state.selectedCategory === 'all'
      ? allWatchlist
      : allWatchlist.filter((w) => w.chuyenDe === state.selectedCategory);

  const displayItems = items.length > 0 ? items : allWatchlist;
  dom.watchlistCountBadge.textContent = `${displayItems.length} văn bản`;

  dom.lookupWatchlistList.innerHTML = displayItems
    .map(
      (w) => `
      <div class="watchlist-item">
        <div class="watchlist-item-top">
          <span class="watchlist-code">${escapeHtml(w.soHieu)}</span>
          <span class="sample-q-tag">${escapeHtml(getCategoryLabel(w.chuyenDe))}</span>
        </div>
        <div class="watchlist-name">${escapeHtml(w.tenVanBan)}</div>
        <div class="watchlist-meta">${escapeHtml(w.coQuanBanHanh)} • ${escapeHtml(w.ghiChuHieuLuc)}</div>
      </div>`
    )
    .join('');

  if (dom.sidebarWatchlistList) {
    dom.sidebarWatchlistList.innerHTML = allWatchlist
      .slice(0, 6)
      .map(
        (w) => `
        <div class="sidebar-watch-chip">
          <strong>${escapeHtml(w.soHieu)}</strong>
          <span>${escapeHtml(w.tenVanBan.slice(0, 72))}${w.tenVanBan.length > 72 ? '...' : ''}</span>
        </div>`
      )
      .join('');
  }
}

function renderResultsHistory() {
  dom.clearHistoryBtn.classList.toggle('hidden', state.history.length === 0);

  if (state.history.length === 0) {
    dom.lookupResultsContainer.innerHTML = '';
    return;
  }

  dom.lookupResultsContainer.innerHTML = state.history.map(renderAnswerCardHtml).join('');

  dom.lookupResultsContainer.querySelectorAll('.excerpt-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('aria-controls');
      const drawer = document.getElementById(targetId);
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!expanded));
      drawer.classList.toggle('hidden', expanded);
    });
  });
}

function renderAnswerCardHtml(item) {
  const drawerId = `drawer_${item.id}`;

  const scenarioBlockHtml =
    item.huongXuLyTinhHuong && item.huongXuLyTinhHuong.length > 0
      ? `
      <div class="block-scenario">
        <div class="block-label">Hướng xử lý tình huống thực tế gợi ý (Tổ An ninh)</div>
        <ol class="scenario-steps-list">
          ${item.huongXuLyTinhHuong.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}
        </ol>
        ${
          item.luuYThucTien
            ? `<div class="scenario-note"><strong>Lưu ý thẩm quyền / nghiệp vụ:</strong> ${escapeHtml(item.luuYThucTien)}</div>`
            : ''
        }
      </div>`
      : item.luuYThucTien
      ? `<div class="block-scenario"><div class="scenario-note" style="margin-top:0;padding-top:0;border-top:none;"><strong>Lưu ý thực tiễn:</strong> ${escapeHtml(item.luuYThucTien)}</div></div>`
      : '';

  const basesHtml =
    item.canCuPhapLy && item.canCuPhapLy.length > 0
      ? `<div class="bases-grid">
          ${item.canCuPhapLy
            .map((basis) => {
              const meta = STATUS_META[basis.trangThaiHieuLuc] || STATUS_META.can_doi_chieu;
              return `
              <div class="legal-basis-card">
                <div class="basis-top-row">
                  <span class="basis-code">${escapeHtml(basis.soHieu)}</span>
                  <span class="status-badge ${meta.badgeClass}">${escapeHtml(meta.label)}</span>
                </div>
                <div class="basis-title">${escapeHtml(basis.tenVanBan)}</div>
                <div class="basis-details-grid">
                  <div><strong>Cơ quan ban hành:</strong> ${escapeHtml(basis.coQuanBanHanh)}</div>
                  <div><strong>Điều / Khoản / Điểm:</strong> <span class="basis-article-highlight">${escapeHtml(basis.dieuKhoanDiem)}</span></div>
                </div>
                ${basis.ghiChuHieuLuc ? `<div class="basis-status-note">${escapeHtml(basis.ghiChuHieuLuc)}</div>` : ''}
              </div>`;
            })
            .join('')}
        </div>`
      : `<div class="empty-state-box">Chưa tìm thấy căn cứ pháp lý xác minh trực tiếp. Cần đối chiếu bản gốc trên CSDLQG về VBPL.</div>`;

  const excerptsHtml =
    item.trichDoanGoc && item.trichDoanGoc.length > 0
      ? item.trichDoanGoc
          .map(
            (ex) => `
          <div>
            <div class="excerpt-subhead">${escapeHtml(ex.tieuDe)} ${ex.nguon ? `• ${escapeHtml(ex.nguon)}` : ''}</div>
            <blockquote class="excerpt-quote">${escapeHtml(ex.noiDung)}</blockquote>
          </div>`
          )
          .join('')
      : `<div class="empty-state-box">Không có trích đoạn toàn văn trực tiếp; vui lòng mở liên kết nguồn chính thống bên dưới để đối chiếu.</div>`;

  const linksHtml =
    item.nguonThamKhao && item.nguonThamKhao.length > 0
      ? `
        <div>
          <div class="excerpt-subhead">Nguồn web chính thống đã đối chiếu (${item.nguonThamKhao.length})</div>
          <div class="source-links-list">
            ${item.nguonThamKhao
              .map(
                (src) =>
                  `<a class="source-link-item" href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.tieuDe || src.url)}</a>`
              )
              .join('')}
          </div>
        </div>`
      : '';

  const queriesHtml =
    item.searchQueries && item.searchQueries.length > 0
      ? `
        <div>
          <div class="excerpt-subhead">Truy vấn Google Search Grounding đã chạy</div>
          <div class="search-queries-list">
            ${item.searchQueries.map((q) => `<span class="search-query-tag">${escapeHtml(q)}</span>`).join('')}
          </div>
        </div>`
      : '';

  return `
    <article class="answer-card" data-answer-id="${escapeHtml(item.id)}">
      <div class="answer-question-header">
        <div class="answer-meta-row">
          <span class="answer-timestamp">
            Đối chiếu ngày ${escapeHtml(item.checkedDate)} • ${escapeHtml(item.categoryLabel)} •
            ${item.consultMode === 'quick' ? 'Tra cứu nhanh' : 'Tư vấn tình huống'}
          </span>
          <span class="source-mode-pill ${item.groundingEnabled ? 'mode-grounding' : 'mode-local'}">
            ${item.groundingEnabled ? 'Nguồn chính thống + Drive' : 'Chỉ kho Drive/cục bộ'}
          </span>
        </div>
        <div class="answer-question-text">${escapeHtml(item.question)}</div>
      </div>

      <!-- Khối 1: Kết luận ngắn gọn -->
      <div class="block-conclusion">
        <div class="block-label">1. Kết luận &amp; Định hướng ngắn gọn</div>
        <p class="conclusion-text">${escapeHtml(item.ketLuanNganGon)}</p>
      </div>

      <!-- Khối tình huống thực tế (linh hoạt theo bối cảnh) -->
      ${scenarioBlockHtml}

      <!-- Khối 2: Danh sách thẻ Căn cứ pháp lý -->
      <div class="block-bases">
        <div class="block-label">2. Căn cứ pháp lý hiện hành (${item.canCuPhapLy?.length || 0})</div>
        ${basesHtml}
      </div>

      <!-- Khối 3: Nút Xem trích đoạn / nguồn đối chiếu -->
      <div class="block-excerpts">
        <button
          type="button"
          class="excerpt-toggle-btn"
          aria-expanded="false"
          aria-controls="${drawerId}"
        >
          <span>3. Xem trích đoạn / nguồn đối chiếu</span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
        <div id="${drawerId}" class="excerpt-drawer hidden">
          ${excerptsHtml}
          ${linksHtml}
          ${queriesHtml}
        </div>
      </div>

      <!-- Khối 4: Lưu ý đối chiếu bắt buộc -->
      <div class="block-disclaimer">
        ${escapeHtml(MANDATORY_DISCLAIMER)}
      </div>
    </article>
  `;
}

async function handleLegalQuery(rawQuestion) {
  const question = String(rawQuestion || '').trim();
  if (!question || state.isQuerying) return;

  if (!hasActiveGeminiAuth()) {
    showToast('Vui lòng nhập Gemini API Key hoặc kết nối Apps Script URL của Tổ trước khi tra cứu.', 'error');
    openSettingsModal();
    return;
  }

  state.isQuerying = true;
  dom.submitQueryBtn.disabled = true;

  const loadingEl = document.createElement('div');
  loadingEl.className = 'loading-card';
  loadingEl.id = 'activeLoadingCard';
  loadingEl.innerHTML = `
    <div class="spinner" aria-hidden="true"></div>
    <div class="loading-text">
      <strong>Đang phân tích ${state.consultMode === 'scenario' ? 'tình huống nghiệp vụ' : 'điều luật'} &amp; đối chiếu hiệu lực (${escapeHtml(getTodayViString())})...</strong><br />
      ${
        state.settings.groundingEnabled
          ? 'Đang đối chiếu dữ liệu Google Drive cập nhật hằng ngày kết hợp nguồn chính thống (vanban.chinhphu.vn, vbpl.vn, bocongan.gov.vn).'
          : 'Đang tra cứu trong kho dữ liệu Google Drive / cục bộ.'
      }
    </div>
  `;
  dom.lookupResultsContainer.prepend(loadingEl);
  window.scrollTo({ top: 0, behavior: 'smooth' });

  try {
    let officialWebItems = [];
    if (state.settings.groundingEnabled && state.settings.groundingMode !== 'paid_grounding') {
      const fetched = await searchOfficialSourcesFree({
        query: question,
        appsScriptUrl: state.settings.appsScriptUrl,
        hasLocalServer: state.localOfficialSearchAvailable,
      });
      officialWebItems = fetched.items || [];
    }

    const result = await queryLegalAssistant({
      question,
      categoryId: state.selectedCategory,
      consultMode: state.consultMode,
      groundingEnabled: state.settings.groundingEnabled,
      groundingMode: state.settings.groundingMode,
      officialWebItems,
      db: state.database,
      apiKey: state.settings.geminiApiKey,
      appsScriptUrl: hasValidAppsScriptUrl() ? state.settings.appsScriptUrl.trim() : '',
      model: state.settings.geminiModel,
      useServerProxy: !state.settings.geminiApiKey && state.serverProxyAvailable,
    });

    loadingEl.remove();
    state.history = saveHistory([result, ...state.history]);
    dom.queryInput.value = '';
    autoResizeTextarea();
    renderResultsHistory();
  } catch (err) {
    loadingEl.remove();
    const errEl = document.createElement('div');
    errEl.className = 'error-card';
    if (err.message === 'CHUA_CO_API_KEY') {
      errEl.textContent =
        'Chưa kết nối Gemini API Key hoặc Apps Script URL. Hãy mở Cài đặt để nhập khóa API hoặc dán link Apps Script của Tổ.';
      openSettingsModal();
    } else {
      errEl.textContent = `Không thể hoàn tất tra cứu: ${err.message}`;
    }
    dom.lookupResultsContainer.prepend(errEl);
    showToast('Tra cứu gặp lỗi. Vui lòng kiểm tra kết nối hoặc hạn mức API.', 'error');
  } finally {
    state.isQuerying = false;
    dom.submitQueryBtn.disabled = false;
  }
}

// ===== TAB 2: KHO DỮ LIỆU & ĐỒNG BỘ GOOGLE DRIVE =====

function renderDatabaseTab() {
  const stats = getDatabaseStats(state.database);
  dom.statTotalDocs.textContent = String(stats.totalDocs);
  dom.statTotalArticles.textContent = String(stats.totalArticles);
  dom.statLastSync.textContent = formatDateTimeVi(stats.lastSync);
  dom.appsScriptUrlInput.value = state.settings.appsScriptUrl || '';

  renderStoredDocumentsList();
  renderAutoUpdateLogs();
}

function renderStoredDocumentsList() {
  const filterText = (dom.docFilterInput.value || '').trim().toLowerCase();
  const docs = state.database.documents || [];

  const filtered = filterText
    ? docs.filter((d) => {
        const blob = `${d.soHieu} ${d.tenVanBan} ${d.coQuanBanHanh} ${d.tomTat} ${(d.dieuKhoan || [])
          .map((a) => `${a.soDieu} ${a.tieuDe} ${a.noiDung}`)
          .join(' ')}`.toLowerCase();
        return blob.includes(filterText);
      })
    : docs;

  if (filtered.length === 0) {
    dom.storedDocsList.innerHTML =
      docs.length === 0
        ? `<div class="empty-state-box">
            <strong>Kho hiện đang trống (0 văn bản).</strong><br />
            Hệ thống tuyệt đối không tự sinh điều luật mẫu. Hãy dán <em>Apps Script Web App URL</em> rồi bấm <em>"Tải dữ liệu mới nhất từ Drive"</em>, <em>"Kích hoạt quét cập nhật văn bản hôm nay ngay"</em> hoặc nạp tài liệu ở khung phía trên.
          </div>`
        : `<div class="empty-state-box">Không tìm thấy văn bản khớp từ khóa "${escapeHtml(filterText)}".</div>`;
    return;
  }

  dom.storedDocsList.innerHTML = filtered
    .map((doc) => {
      const meta = STATUS_META[doc.trangThaiHieuLuc] || STATUS_META.can_doi_chieu;
      const articles = doc.dieuKhoan || [];
      return `
        <article class="stored-doc-item">
          <div class="stored-doc-head">
            <div>
              <div class="basis-code">${escapeHtml(doc.soHieu)}</div>
              <div class="basis-title">${escapeHtml(doc.tenVanBan)}</div>
            </div>
            <span class="status-badge ${meta.badgeClass}">${escapeHtml(meta.label)}</span>
          </div>
          <div class="stored-doc-meta">
            ${escapeHtml(doc.coQuanBanHanh)} • ${escapeHtml(getCategoryLabel(doc.chuyenDe))} • ${articles.length} điều khoản
            ${doc.ngayHieuLuc ? ` • Hiệu lực: ${escapeHtml(doc.ngayHieuLuc)}` : ''}
          </div>
          ${doc.tomTat ? `<div class="watchlist-name">${escapeHtml(doc.tomTat)}</div>` : ''}
          <details>
            <summary class="text-btn" style="padding-left:0;">Xem chi tiết điều khoản (${articles.length})</summary>
            <div class="stored-doc-articles">
              ${
                articles.length > 0
                  ? articles
                      .map(
                        (a) => `
                      <div class="article-snippet">
                        <strong>${escapeHtml(a.soDieu)}${a.tieuDe ? ` — ${escapeHtml(a.tieuDe)}` : ''}</strong>
                        <div>${escapeHtml(a.noiDung)}</div>
                      </div>`
                      )
                      .join('')
                  : '<div class="stored-doc-meta">Chưa có điều khoản chi tiết.</div>'
              }
            </div>
          </details>
          <div style="display:flex; justify-content:flex-end;">
            <button type="button" class="btn-danger-text delete-doc-btn" data-doc-id="${escapeHtml(doc.id)}">
              Xóa khỏi kho cục bộ
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  dom.storedDocsList.querySelectorAll('.delete-doc-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.docId;
      state.database = deleteDocument(state.database, id);
      renderDatabaseTab();
      showToast('Đã xóa văn bản khỏi kho cục bộ (bấm "Đẩy dữ liệu lên Drive" nếu muốn cập nhật lên Drive).');
    });
  });
}

function renderAutoUpdateLogs() {
  const logs = state.database.autoUpdateLogs || [];
  if (logs.length === 0) {
    dom.autoUpdateLogsList.innerHTML =
      '<div class="empty-state-box">Chưa có nhật ký tự động cập nhật từ Google Drive.</div>';
    return;
  }
  dom.autoUpdateLogsList.innerHTML = logs
    .slice(0, 10)
    .map(
      (log) => `
      <div class="log-entry">
        <strong>${escapeHtml(formatDateTimeVi(log.timestamp))}</strong> — ${escapeHtml(log.message || '')}
      </div>`
    )
    .join('');
}

async function handlePullFromDrive() {
  const url = dom.appsScriptUrlInput.value.trim();
  state.settings = saveSettings({ appsScriptUrl: url });
  updateApiKeyIndicators();
  setStatusBox(dom.driveSyncStatus, 'Đang tải law_database.json mới nhất từ Google Drive...', 'info');
  toggleDriveButtons(true);
  try {
    const { database, hasServerGeminiKey, message } = await fetchDatabaseFromDrive(url);
    state.appsScriptHasGeminiKey = hasServerGeminiKey;
    state.database = saveDatabase(database);
    state.lastRealtimeSyncAt = new Date();
    renderDatabaseTab();
    renderWatchlist();
    updateDriveSyncIndicators('connected');
    setStatusBox(dom.driveSyncStatus, message, 'success');
    showToast('Đã tải dữ liệu mới nhất từ Google Drive.', 'success');
  } catch (err) {
    updateDriveSyncIndicators('error', err.message);
    setStatusBox(dom.driveSyncStatus, err.message, 'error');
    showToast(err.message, 'error');
  } finally {
    toggleDriveButtons(false);
  }
}

async function handleTriggerDailyUpdate() {
  const url = dom.appsScriptUrlInput.value.trim();
  state.settings = saveSettings({ appsScriptUrl: url });
  setStatusBox(
    dom.driveSyncStatus,
    'Đang kích hoạt Apps Script quét văn bản QPPL mới hôm nay từ nguồn chính thống (15–40 giây)...',
    'info'
  );
  toggleDriveButtons(true);
  try {
    const { database, message } = await triggerDailyUpdateOnDrive(url);
    state.database = saveDatabase(database);
    state.lastRealtimeSyncAt = new Date();
    renderDatabaseTab();
    renderWatchlist();
    updateDriveSyncIndicators('connected');
    setStatusBox(dom.driveSyncStatus, message, 'success');
    showToast('Đã hoàn tất quét cập nhật văn bản hôm nay.', 'success');
  } catch (err) {
    setStatusBox(dom.driveSyncStatus, err.message, 'error');
    showToast(err.message, 'error');
  } finally {
    toggleDriveButtons(false);
  }
}

async function handlePushToDrive() {
  const url = dom.appsScriptUrlInput.value.trim();
  state.settings = saveSettings({ appsScriptUrl: url });
  setStatusBox(dom.driveSyncStatus, 'Đang đẩy & hợp nhất dữ liệu lên Google Drive...', 'info');
  toggleDriveButtons(true);
  try {
    const payloadDb = { ...state.database, lastUpdated: new Date().toISOString() };
    const { database, message } = await pushDatabaseToDrive(url, payloadDb);
    state.database = saveDatabase(database);
    state.lastRealtimeSyncAt = new Date();
    renderDatabaseTab();
    updateDriveSyncIndicators('connected');
    setStatusBox(dom.driveSyncStatus, message, 'success');
    showToast('Đã đồng bộ dữ liệu lên Google Drive cho cả Tổ.', 'success');
  } catch (err) {
    setStatusBox(dom.driveSyncStatus, err.message, 'error');
    showToast(err.message, 'error');
  } finally {
    toggleDriveButtons(false);
  }
}

function toggleDriveButtons(disabled) {
  dom.pullDriveBtn.disabled = disabled;
  dom.triggerDailyUpdateBtn.disabled = disabled;
  dom.pushDriveBtn.disabled = disabled;
}

async function handleImportJsonFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const mergedDocs = Array.isArray(parsed.documents)
      ? [...parsed.documents, ...state.database.documents]
      : Array.isArray(parsed)
      ? [...parsed, ...state.database.documents]
      : [parsed, ...state.database.documents];

    const nextDb = sanitizeDatabase({
      ...state.database,
      ...(typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}),
      documents: mergedDocs,
      lastUpdated: new Date().toISOString(),
    });
    state.database = saveDatabase(nextDb);
    renderDatabaseTab();
    renderWatchlist();
    setStatusBox(
      dom.driveSyncStatus,
      `Đã nhập thành công tệp ${file.name}. Kho hiện có ${state.database.documents.length} văn bản.`,
      'success'
    );
    showToast('Nhập tệp JSON thành công.', 'success');
  } catch (err) {
    setStatusBox(dom.driveSyncStatus, `Tệp JSON không hợp lệ: ${err.message}`, 'error');
    showToast('Tệp JSON không hợp lệ.', 'error');
  } finally {
    event.target.value = '';
  }
}

function clearPendingIngestFile() {
  state.pendingIngestFile = null;
  dom.ingestFileInput.value = '';
  if (dom.ingestFilePill) dom.ingestFilePill.classList.add('hidden');
  if (dom.ingestFilePillText) dom.ingestFilePillText.textContent = '';
}

async function processSelectedIngestFile(file) {
  if (!file) return;
  dom.normalizeSaveBtn.disabled = true;
  setStatusBox(dom.ingestStatusBox, `Đang đọc tệp "${file.name}"...`, 'info');
  try {
    const parsed = await parseUploadedFile(file, (msg) => {
      setStatusBox(dom.ingestStatusBox, msg, 'info');
    });
    state.pendingIngestFile = parsed;
    if (parsed.text) {
      dom.ingestTextInput.value = parsed.text;
    } else if (parsed.kind === 'multimodal') {
      dom.ingestTextInput.value = '';
    }

    if (dom.ingestFilePill && dom.ingestFilePillText) {
      dom.ingestFilePillText.textContent =
        parsed.kind === 'multimodal'
          ? `📄 ${parsed.fileName} (OCR trực tiếp bằng Gemini)`
          : `📄 ${parsed.fileName} (${parsed.fileType.toUpperCase()})`;
      dom.ingestFilePill.classList.remove('hidden');
    }

    setStatusBox(dom.ingestStatusBox, parsed.summary, 'success');
  } catch (err) {
    clearPendingIngestFile();
    setStatusBox(dom.ingestStatusBox, `Không đọc được tệp: ${err.message}`, 'error');
    showToast(err.message, 'error');
  } finally {
    dom.normalizeSaveBtn.disabled = false;
  }
}

async function handleIngestFileSelect(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  await processSelectedIngestFile(file);
}

async function handleNormalizeAndSave() {
  const rawText = dom.ingestTextInput.value.trim();
  const sourceUrl = dom.ingestUrlInput.value.trim();
  const categoryId = dom.ingestCategorySelect.value || 'noibo';
  const pending = state.pendingIngestFile;
  const hasMultimodal = Boolean(pending && pending.kind === 'multimodal' && pending.base64);

  if (!rawText && !sourceUrl && !hasMultimodal) {
    setStatusBox(
      dom.ingestStatusBox,
      'Vui lòng chọn tệp (PDF, Word .docx, Excel .xlsx, ảnh chụp, TXT...), dán nội dung văn bản hoặc nhập link nguồn.',
      'error'
    );
    return;
  }

  if (!hasActiveGeminiAuth()) {
    showToast('Vui lòng nhập Gemini API Key hoặc kết nối Apps Script URL để chuẩn hóa văn bản.', 'error');
    openSettingsModal();
    return;
  }

  dom.normalizeSaveBtn.disabled = true;
  setStatusBox(
    dom.ingestStatusBox,
    'Đang gọi Gemini API bóc tách cấu trúc Điều/Mục/Bảng biểu (tuyệt đối không bịa nội dung)...',
    'info'
  );

  try {
    let effectiveText = rawText;
    if (!effectiveText && !hasMultimodal && sourceUrl && state.settings.groundingMode !== 'paid_grounding') {
      setStatusBox(dom.ingestStatusBox, 'Đang tải nội dung văn bản từ đường dẫn nguồn (miễn phí)...', 'info');
      effectiveText = await fetchUrlTextFree({
        targetUrl: sourceUrl,
        appsScriptUrl: state.settings.appsScriptUrl,
        hasLocalServer: state.localOfficialSearchAvailable,
      });
      if (!effectiveText) {
        throw new Error(
          'Không thể tự tải nội dung trang web từ đường dẫn này. Hãy copy nội dung văn bản dán trực tiếp vào ô văn bản rồi bấm Chuẩn hóa & Lưu.'
        );
      }
    }

    const normalizedDoc = await normalizeLegalDocument({
      rawText: effectiveText,
      sourceUrl,
      fileName: pending?.fileName || '',
      fileType: pending?.fileType || 'text',
      multimodalPart: hasMultimodal
        ? {
            mediaType: pending.mediaType,
            mimeType: pending.mimeType,
            base64: pending.base64,
          }
        : null,
      categoryId,
      groundingMode: state.settings.groundingMode,
      apiKey: state.settings.geminiApiKey,
      appsScriptUrl: hasValidAppsScriptUrl() ? state.settings.appsScriptUrl.trim() : '',
      model: state.settings.geminiModel,
      useServerProxy: !state.settings.geminiApiKey && state.serverProxyAvailable,
      onProgress: (msg) => setStatusBox(dom.ingestStatusBox, msg, 'info'),
    });

    state.database = upsertDocument(state.database, normalizedDoc);
    renderDatabaseTab();

    let statusMessage = `Đã chuẩn hóa & lưu "${normalizedDoc.soHieu}" (${normalizedDoc.dieuKhoan.length} mục/điều khoản) vào kho cục bộ.`;

    if (hasValidAppsScriptUrl()) {
      try {
        setStatusBox(
          dom.ingestStatusBox,
          `${statusMessage} Đang tự động đồng bộ lên Google Drive cho cả Tổ...`,
          'info'
        );
        const { database } = await pushDatabaseToDrive(state.settings.appsScriptUrl, state.database);
        state.database = saveDatabase(database);
        state.lastRealtimeSyncAt = new Date();
        renderDatabaseTab();
        updateDriveSyncIndicators('connected');
        statusMessage += ' Đã đồng bộ tức thì lên Google Drive — AI đã sẵn sàng dùng tài liệu này để tư vấn!';
      } catch (driveErr) {
        statusMessage += ` (Lưu ý: chưa đẩy được lên Drive — ${driveErr.message})`;
      }
    }

    dom.ingestTextInput.value = '';
    dom.ingestUrlInput.value = '';
    clearPendingIngestFile();
    setStatusBox(dom.ingestStatusBox, statusMessage, 'success');
    showToast('Đã chuẩn hóa và lưu tài liệu vào kho!', 'success');
  } catch (err) {
    setStatusBox(dom.ingestStatusBox, `Lỗi chuẩn hóa tài liệu: ${err.message}`, 'error');
    showToast('Không chuẩn hóa được tài liệu.', 'error');
  } finally {
    dom.normalizeSaveBtn.disabled = false;
  }
}

// ===== SETTINGS MODAL =====

function openSettingsModal() {
  dom.geminiApiKeyInput.value = state.settings.geminiApiKey || '';
  dom.geminiModelSelect.value = state.settings.geminiModel || GEMINI_MODELS[0].id;
  dom.groundingModeSelect.value = state.settings.groundingMode || 'free_official';
  dom.settingsModal.classList.remove('hidden');
}

function closeSettingsModal() {
  dom.settingsModal.classList.add('hidden');
}

function handleSaveSettings() {
  const apiKey = dom.geminiApiKeyInput.value.trim();
  const model = dom.geminiModelSelect.value;
  const groundingMode = dom.groundingModeSelect.value || 'free_official';
  state.settings = saveSettings({ geminiApiKey: apiKey, geminiModel: model, groundingMode });
  updateApiKeyIndicators();
  renderGroundingState();
  closeSettingsModal();
  showToast('Đã lưu cài đặt kết nối cục bộ trên trình duyệt.', 'success');
}

function autoResizeTextarea() {
  dom.queryInput.style.height = 'auto';
  dom.queryInput.style.height = `${Math.min(dom.queryInput.scrollHeight, 120)}px`;
}

// ===== INIT =====

function initSelectOptions() {
  dom.geminiModelSelect.innerHTML = GEMINI_MODELS.map(
    (m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`
  ).join('');

  dom.groundingModeSelect.innerHTML = GROUNDING_MODES.map(
    (m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`
  ).join('');

  dom.ingestCategorySelect.innerHTML = CATEGORIES.filter((c) => c.id !== 'all')
    .map(
      (c) =>
        `<option value="${escapeHtml(c.id)}" ${c.id === 'noibo' ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
    )
    .join('');
}

function bindEvents() {
  dom.navLookupBtn.addEventListener('click', () => switchTab('lookup'));
  dom.navDatabaseBtn.addEventListener('click', () => {
    switchTab('database');
    renderDatabaseTab();
  });

  if (dom.sideNavLookupBtn) {
    dom.sideNavLookupBtn.addEventListener('click', () => switchTab('lookup'));
  }
  if (dom.sideNavDatabaseBtn) {
    dom.sideNavDatabaseBtn.addEventListener('click', () => {
      switchTab('database');
      renderDatabaseTab();
    });
  }

  dom.modeScenarioBtn.addEventListener('click', () => setConsultMode('scenario'));
  dom.modeQuickBtn.addEventListener('click', () => setConsultMode('quick'));

  dom.groundingToggle.addEventListener('change', () => {
    state.settings = saveSettings({ groundingEnabled: dom.groundingToggle.checked });
    renderGroundingState();
    showToast(
      dom.groundingToggle.checked
        ? 'Đã bật Đối chiếu nguồn web thời gian thực.'
        : 'Đã tắt nguồn web — chỉ tra cứu trong kho Google Drive / cục bộ.'
    );
  });

  dom.queryInput.addEventListener('input', autoResizeTextarea);
  dom.queryInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleLegalQuery(dom.queryInput.value);
    }
  });
  dom.queryForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleLegalQuery(dom.queryInput.value);
  });

  dom.clearHistoryBtn.addEventListener('click', () => {
    state.history = saveHistory([]);
    renderResultsHistory();
    showToast('Đã xóa lịch sử tra cứu cục bộ.');
  });

  // Tab 2 & Share events
  dom.appsScriptUrlInput.addEventListener('change', () => {
    state.settings = saveSettings({ appsScriptUrl: dom.appsScriptUrlInput.value.trim() });
    updateApiKeyIndicators();
    if (hasValidAppsScriptUrl()) {
      syncWithDriveSilently({ forceFullPull: true, showNotifyOnChange: true });
    }
  });
  dom.pullDriveBtn.addEventListener('click', handlePullFromDrive);
  dom.triggerDailyUpdateBtn.addEventListener('click', handleTriggerDailyUpdate);
  dom.pushDriveBtn.addEventListener('click', handlePushToDrive);
  dom.copyShareLinkBtn.addEventListener('click', handleCopyShareLink);
  if (dom.sidebarShareLinkBtn) {
    dom.sidebarShareLinkBtn.addEventListener('click', handleCopyShareLink);
  }
  dom.exportJsonBtn.addEventListener('click', () => {
    exportDatabaseToJsonFile(state.database);
    showToast('Đã tải xuống tệp JSON sao lưu.', 'success');
  });
  dom.importJsonInput.addEventListener('change', handleImportJsonFile);
  dom.ingestFileInput.addEventListener('change', handleIngestFileSelect);
  if (dom.clearIngestFileBtn) {
    dom.clearIngestFileBtn.addEventListener('click', () => {
      clearPendingIngestFile();
      setStatusBox(dom.ingestStatusBox, '');
    });
  }
  if (dom.ingestDropzone) {
    dom.ingestDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dom.ingestDropzone.classList.add('drag-over');
    });
    dom.ingestDropzone.addEventListener('dragleave', () => {
      dom.ingestDropzone.classList.remove('drag-over');
    });
    dom.ingestDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dom.ingestDropzone.classList.remove('drag-over');
      const droppedFile = e.dataTransfer?.files?.[0];
      if (droppedFile) {
        processSelectedIngestFile(droppedFile);
      }
    });
  }
  dom.normalizeSaveBtn.addEventListener('click', handleNormalizeAndSave);
  dom.docFilterInput.addEventListener('input', renderStoredDocumentsList);

  // Settings Modal events
  dom.openSettingsBtn.addEventListener('click', openSettingsModal);
  if (dom.sidebarSettingsBtn) {
    dom.sidebarSettingsBtn.addEventListener('click', openSettingsModal);
  }
  dom.bannerOpenSettingsBtn.addEventListener('click', openSettingsModal);
  dom.closeSettingsBtn.addEventListener('click', closeSettingsModal);
  dom.settingsModal.addEventListener('click', (e) => {
    if (e.target === dom.settingsModal) closeSettingsModal();
  });
  dom.toggleApiKeyVisBtn.addEventListener('click', () => {
    const isHidden = dom.geminiApiKeyInput.type === 'password';
    dom.geminiApiKeyInput.type = isHidden ? 'text' : 'password';
    dom.toggleApiKeyVisBtn.textContent = isHidden ? 'Ẩn' : 'Hiện';
  });
  dom.saveSettingsBtn.addEventListener('click', handleSaveSettings);
}

function bootstrap() {
  const todayStr = getTodayViString();
  dom.headerTodayDate.textContent = todayStr;
  if (dom.sidebarTodayDate) {
    dom.sidebarTodayDate.textContent = todayStr;
  }

  applySharedDriveUrlFromLocation();
  initSelectOptions();
  setConsultMode('scenario');
  renderCategories();
  renderGroundingState();
  renderSampleQuestions();
  renderWatchlist();
  renderResultsHistory();
  renderDatabaseTab();
  updateApiKeyIndicators();
  bindEvents();
  detectServerProxy();
  startRealtimeDriveSyncLoop();
}

bootstrap();
