// AN-NINH // OPS — Controller Chatbot đối thoại liên tục chuyên sâu Người nước ngoài & An ninh mạng
// Hỗ trợ đa phiên hội thoại, đồng bộ Google Drive thời gian thực & nạp tài liệu đa định dạng.

import {
  CATEGORIES,
  CHAT_FOCUS_AREAS,
  GEMINI_MODELS,
  GROUNDING_MODES,
  MANDATORY_DISCLAIMER,
  STARTER_PROMPTS,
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
  createChatSession,
  deleteDocument,
  exportDatabaseToJsonFile,
  getDatabaseStats,
  loadChatSessions,
  loadDatabase,
  loadSettings,
  sanitizeDatabase,
  saveChatSessions,
  saveDatabase,
  saveSettings,
  upsertDocument,
} from './storage.js';

const AUTO_SYNC_INTERVAL_MS = 60000;

function initSessionsState() {
  const existing = loadChatSessions();
  if (existing.length > 0) {
    return { sessions: existing, activeSessionId: existing[0].id };
  }
  const first = createChatSession('all');
  return { sessions: [first], activeSessionId: first.id };
}

const initialChats = initSessionsState();

const state = {
  activeTab: 'chat', // 'chat' | 'database'
  selectedFocus: 'all',
  settings: loadSettings(),
  database: loadDatabase(),
  sessions: initialChats.sessions,
  activeSessionId: initialChats.activeSessionId,
  isSending: false,
  isSyncingDrive: false,
  serverProxyAvailable: false,
  localOfficialSearchAvailable: false,
  lastRealtimeSyncAt: null,
  pendingIngestFile: null,
};

const dom = {
  sidebar: document.getElementById('appSidebar'),
  sidebarBackdrop: document.getElementById('sidebarBackdrop'),
  openSidebarBtn: document.getElementById('openSidebarBtn'),
  closeSidebarBtn: document.getElementById('closeSidebarBtn'),

  sidebarTodayDate: document.getElementById('sidebarTodayDate'),
  welcomeTodayDate: document.getElementById('welcomeTodayDate'),
  sidebarSyncLabel: document.getElementById('sidebarSyncLabel'),
  mobileSyncBadge: document.getElementById('mobileSyncBadge'),
  sidebarDocCount: document.getElementById('sidebarDocCount'),

  newChatBtn: document.getElementById('newChatBtn'),
  sideNavChatBtn: document.getElementById('sideNavChatBtn'),
  sideNavDatabaseBtn: document.getElementById('sideNavDatabaseBtn'),
  navChatBtn: document.getElementById('navChatBtn'),
  navDatabaseBtn: document.getElementById('navDatabaseBtn'),

  sessionList: document.getElementById('sessionList'),
  clearAllChatsBtn: document.getElementById('clearAllChatsBtn'),
  sidebarShareLinkBtn: document.getElementById('sidebarShareLinkBtn'),
  sidebarSettingsBtn: document.getElementById('sidebarSettingsBtn'),
  sidebarApiDot: document.getElementById('sidebarApiDot'),

  focusPillsBar: document.getElementById('focusPillsBar'),
  groundingToggle: document.getElementById('groundingToggle'),
  groundingStateText: document.getElementById('groundingStateText'),
  openSettingsBtn: document.getElementById('openSettingsBtn'),
  apiKeyStatusDot: document.getElementById('apiKeyStatusDot'),
  apiKeyNoticeBanner: document.getElementById('apiKeyNoticeBanner'),
  bannerOpenSettingsBtn: document.getElementById('bannerOpenSettingsBtn'),

  tabChat: document.getElementById('tabChat'),
  tabDatabase: document.getElementById('tabDatabase'),
  chatScrollArea: document.getElementById('chatScrollArea'),
  chatWelcomeView: document.getElementById('chatWelcomeView'),
  starterPromptsGrid: document.getElementById('starterPromptsGrid'),
  chatMessagesList: document.getElementById('chatMessagesList'),
  queryForm: document.getElementById('queryForm'),
  queryInput: document.getElementById('queryInput'),
  submitQueryBtn: document.getElementById('submitQueryBtn'),
  composerContextStatus: document.getElementById('composerContextStatus'),

  statTotalDocs: document.getElementById('statTotalDocs'),
  statTotalArticles: document.getElementById('statTotalArticles'),
  statLastSync: document.getElementById('statLastSync'),
  appsScriptUrlInput: document.getElementById('appsScriptUrlInput'),
  pullDriveBtn: document.getElementById('pullDriveBtn'),
  pushDriveBtn: document.getElementById('pushDriveBtn'),
  triggerDailyUpdateBtn: document.getElementById('triggerDailyUpdateBtn'),
  copyShareLinkBtn: document.getElementById('copyShareLinkBtn'),
  exportJsonBtn: document.getElementById('exportJsonBtn'),
  importJsonInput: document.getElementById('importJsonInput'),
  driveSyncStatus: document.getElementById('driveSyncStatus'),
  watchlistCountBadge: document.getElementById('watchlistCountBadge'),
  lookupWatchlistList: document.getElementById('lookupWatchlistList'),
  autoUpdateLogsList: document.getElementById('autoUpdateLogsList'),

  ingestCategorySelect: document.getElementById('ingestCategorySelect'),
  ingestUrlInput: document.getElementById('ingestUrlInput'),
  ingestDropzone: document.getElementById('ingestDropzone'),
  ingestFileInput: document.getElementById('ingestFileInput'),
  ingestFilePill: document.getElementById('ingestFilePill'),
  ingestFilePillText: document.getElementById('ingestFilePillText'),
  clearIngestFileBtn: document.getElementById('clearIngestFileBtn'),
  ingestTextInput: document.getElementById('ingestTextInput'),
  normalizeSaveBtn: document.getElementById('normalizeSaveBtn'),
  ingestStatusBox: document.getElementById('ingestStatusBox'),
  docFilterInput: document.getElementById('docFilterInput'),
  storedDocsList: document.getElementById('storedDocsList'),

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
  setTimeout(() => el.remove(), 3500);
}

function setStatusBox(el, message, type = 'info') {
  if (!message) {
    el.className = 'status-toast-inline hidden';
    el.textContent = '';
    return;
  }
  el.className = `status-toast-inline ${type}`;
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

function getActiveSession() {
  let found = state.sessions.find((s) => s.id === state.activeSessionId);
  if (!found) {
    found = createChatSession(state.selectedFocus);
    state.sessions.unshift(found);
    state.activeSessionId = found.id;
    persistSessions();
  }
  return found;
}

function persistSessions() {
  state.sessions = saveChatSessions(state.sessions);
}

function openMobileSidebar() {
  dom.sidebar.classList.add('open');
  dom.sidebarBackdrop.classList.remove('hidden');
}

function closeMobileSidebar() {
  dom.sidebar.classList.remove('open');
  dom.sidebarBackdrop.classList.add('hidden');
}

function updateApiKeyIndicators() {
  const ready = hasActiveGeminiAuth();
  dom.apiKeyStatusDot.className = `led-corner ${ready ? 'led-ok' : 'led-warn'}`;
  dom.sidebarApiDot.className = `status-led ${ready ? 'led-ok' : 'led-warn'}`;
  dom.apiKeyNoticeBanner.classList.toggle('hidden', ready);
}

function updateDriveSyncIndicators(mode) {
  const count = (state.database.documents || []).length;
  dom.sidebarDocCount.textContent = String(count);

  if (mode === 'connected') {
    const t = formatTimeShortVi(state.lastRealtimeSyncAt || new Date());
    dom.sidebarSyncLabel.textContent = `SYNC ${t}`;
    dom.sidebarSyncLabel.className = 'sync-tag sync-ok';
    dom.mobileSyncBadge.textContent = `SYNC ${t}`;
    dom.mobileSyncBadge.className = 'sync-tag sync-ok mono';
  } else if (mode === 'syncing') {
    dom.sidebarSyncLabel.textContent = 'SYNCING...';
    dom.sidebarSyncLabel.className = 'sync-tag sync-busy';
    dom.mobileSyncBadge.textContent = 'SYNCING';
    dom.mobileSyncBadge.className = 'sync-tag sync-busy mono';
  } else if (mode === 'error') {
    dom.sidebarSyncLabel.textContent = 'SYNC ERR';
    dom.sidebarSyncLabel.className = 'sync-tag sync-busy';
    dom.mobileSyncBadge.textContent = 'ERR';
    dom.mobileSyncBadge.className = 'sync-tag sync-busy mono';
  } else {
    dom.sidebarSyncLabel.textContent = 'LOCAL';
    dom.sidebarSyncLabel.className = 'sync-tag sync-idle';
    dom.mobileSyncBadge.textContent = 'LOCAL';
    dom.mobileSyncBadge.className = 'sync-tag sync-idle mono';
  }

  dom.composerContextStatus.textContent = `${
    state.settings.groundingEnabled ? 'WEB LIVE' : 'OFFLINE'
  } • ${count} tài liệu Drive • ${getTodayViString()}`;
}

function applySharedDriveUrlFromLocation() {
  try {
    const params = new URLSearchParams(window.location.search);
    const sharedDrive = params.get('drive');
    if (sharedDrive && /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(sharedDrive.trim())) {
      state.settings = saveSettings({ appsScriptUrl: sharedDrive.trim() });
      showToast('Đã tự động nối kho Google Drive chung của Tổ.', 'success');
    }
  } catch {
    // ignore
  }
}

function buildShareableLink() {
  const driveUrl = String(state.settings.appsScriptUrl || dom.appsScriptUrlInput.value || '').trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(driveUrl)) {
    throw new Error('Vui lòng nhập Apps Script Web App URL ở Tab Kho dữ liệu trước.');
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
      window.prompt('Sao chép link chia sẻ Tổ An ninh:', shareUrl);
    }
    showToast('Đã sao chép đường link dùng chung cho Tổ!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
    switchTab('database');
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

async function syncWithDriveSilently({ forceFullPull = false, showNotifyOnChange = false } = {}) {
  if (!hasValidAppsScriptUrl() || state.isSyncingDrive) return;
  state.isSyncingDrive = true;
  if (!state.lastRealtimeSyncAt) updateDriveSyncIndicators('syncing');

  try {
    const driveUrl = state.settings.appsScriptUrl.trim();
    let shouldPull = forceFullPull || !state.database.lastUpdated;

    if (!shouldPull) {
      const ping = await pingDriveDatabase(driveUrl);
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
      const { database } = await fetchDatabaseFromDrive(driveUrl);
      const prevStamp = state.database.lastUpdated;
      state.database = saveDatabase(database);
      renderDatabaseTab();
      if (showNotifyOnChange && prevStamp && prevStamp !== state.database.lastUpdated) {
        showToast(`Đã đồng bộ dữ liệu mới từ Drive (${state.database.documents.length} văn bản).`, 'success');
      }
    }

    state.lastRealtimeSyncAt = new Date();
    updateApiKeyIndicators();
    updateDriveSyncIndicators('connected');
  } catch {
    updateDriveSyncIndicators('error');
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
  const isChat = tabName === 'chat';
  dom.tabChat.classList.toggle('active', isChat);
  dom.tabDatabase.classList.toggle('active', !isChat);
  dom.focusPillsBar.classList.toggle('hidden', !isChat);

  dom.sideNavChatBtn.classList.toggle('active', isChat);
  dom.sideNavDatabaseBtn.classList.toggle('active', !isChat);
  dom.sideNavChatBtn.setAttribute('aria-selected', String(isChat));
  dom.sideNavDatabaseBtn.setAttribute('aria-selected', String(!isChat));
  dom.navChatBtn.classList.toggle('active', isChat);
  dom.navDatabaseBtn.classList.toggle('active', !isChat);
  dom.navChatBtn.setAttribute('aria-selected', String(isChat));
  dom.navDatabaseBtn.setAttribute('aria-selected', String(!isChat));

  if (!isChat) renderDatabaseTab();
  closeMobileSidebar();
}

function renderFocusPills() {
  dom.focusPillsBar.innerHTML = CHAT_FOCUS_AREAS.map((area) => {
    const active = area.id === state.selectedFocus;
    return `<button
      type="button"
      class="focus-pill ${active ? 'active' : ''}"
      data-focus="${escapeHtml(area.id)}"
      role="tab"
      aria-selected="${active}"
    >${escapeHtml(area.label)}</button>`;
  }).join('');

  dom.focusPillsBar.querySelectorAll('.focus-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedFocus = btn.dataset.focus;
      renderFocusPills();
      renderStarterPrompts();
    });
  });
}

function renderGroundingState() {
  const on = Boolean(state.settings.groundingEnabled);
  dom.groundingToggle.checked = on;
  dom.groundingStateText.textContent = on ? 'WEB LIVE' : 'LOCAL';
  dom.groundingStateText.classList.toggle('off', !on);
  updateDriveSyncIndicators(state.lastRealtimeSyncAt ? 'connected' : 'idle');
}

function renderStarterPrompts() {
  const filtered =
    state.selectedFocus === 'all'
      ? STARTER_PROMPTS
      : STARTER_PROMPTS.filter((p) => p.focus === state.selectedFocus);
  const items = filtered.length > 0 ? filtered : STARTER_PROMPTS;

  dom.starterPromptsGrid.innerHTML = items
    .map(
      (p) => `
      <button type="button" class="starter-card" data-prompt="${escapeHtml(p.text)}" data-focus="${escapeHtml(p.focus)}">
        <span class="starter-tag mono">${escapeHtml(p.tag)}</span>
        <span>${escapeHtml(p.text)}</span>
      </button>`
    )
    .join('');

  dom.starterPromptsGrid.querySelectorAll('.starter-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.focus) {
        state.selectedFocus = btn.dataset.focus;
        renderFocusPills();
      }
      sendChatMessage(btn.dataset.prompt);
    });
  });
}

function renderSessionList() {
  const nonEmptyCount = state.sessions.filter((s) => s.messages.length > 0).length;
  dom.clearAllChatsBtn.classList.toggle('hidden', nonEmptyCount === 0);

  if (state.sessions.length === 0) {
    dom.sessionList.innerHTML = '<div class="session-empty">Chưa có phiên hội thoại nào.</div>';
    return;
  }

  dom.sessionList.innerHTML = state.sessions
    .map((s) => {
      const active = s.id === state.activeSessionId;
      return `
        <div class="session-item ${active ? 'active' : ''}" data-session-id="${escapeHtml(s.id)}">
          <span class="session-title">${escapeHtml(s.title)}</span>
          <button type="button" class="session-del" data-del-id="${escapeHtml(s.id)}" title="Xóa phiên" aria-label="Xóa phiên">×</button>
        </div>`;
    })
    .join('');

  dom.sessionList.querySelectorAll('.session-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('.session-del')) return;
      state.activeSessionId = el.dataset.sessionId;
      const s = getActiveSession();
      state.selectedFocus = s.focusId || 'all';
      renderFocusPills();
      renderSessionList();
      renderActiveConversation();
      switchTab('chat');
    });
  });

  dom.sessionList.querySelectorAll('.session-del').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.delId;
      state.sessions = state.sessions.filter((s) => s.id !== id);
      if (state.sessions.length === 0) {
        const fresh = createChatSession(state.selectedFocus);
        state.sessions = [fresh];
        state.activeSessionId = fresh.id;
      } else if (state.activeSessionId === id) {
        state.activeSessionId = state.sessions[0].id;
      }
      persistSessions();
      renderSessionList();
      renderActiveConversation();
    });
  });
}

function formatBotMessageForCopy(msg) {
  const parts = [];
  if (msg.phanHoiTuVan) parts.push(msg.phanHoiTuVan);
  if (msg.buocXuLy?.length) {
    parts.push('\nCác bước xử lý:\n' + msg.buocXuLy.map((s, i) => `${i + 1}. ${s}`).join('\n'));
  }
  if (msg.canCuPhapLy?.length) {
    parts.push(
      '\nCăn cứ pháp lý:\n' +
        msg.canCuPhapLy
          .map((b) => `- ${b.soHieu} (${b.dieuKhoanDiem}) — ${b.tenVanBan}`)
          .join('\n')
    );
  }
  parts.push(`\n(${MANDATORY_DISCLAIMER})`);
  return parts.join('\n');
}

function renderActiveConversation() {
  const session = getActiveSession();
  const hasMsgs = session.messages.length > 0;
  dom.chatWelcomeView.classList.toggle('hidden', hasMsgs);

  if (!hasMsgs) {
    dom.chatMessagesList.innerHTML = '';
    return;
  }

  const lastIdx = session.messages.length - 1;
  dom.chatMessagesList.innerHTML = session.messages
    .map((msg, idx) => {
      if (msg.role === 'user') {
        return `
          <div class="msg-row user">
            <div class="msg-bubble-user">${escapeHtml(msg.text)}</div>
          </div>`;
      }

      const drawerId = `ex_${msg.id}`;
      const stepsHtml =
        msg.buocXuLy && msg.buocXuLy.length > 0
          ? `<ol class="bot-steps">${msg.buocXuLy.map((st) => `<li>${escapeHtml(st)}</li>`).join('')}</ol>`
          : '';

      const basesHtml =
        msg.canCuPhapLy && msg.canCuPhapLy.length > 0
          ? `
            <div class="bases-section">
              <div class="micro-label mono">Căn cứ pháp lý (${msg.canCuPhapLy.length})</div>
              <div class="basis-chips-wrap">
                ${msg.canCuPhapLy
                  .map((b) => {
                    const meta = STATUS_META[b.trangThaiHieuLuc] || STATUS_META.can_doi_chieu;
                    return `
                      <details class="basis-item">
                        <summary class="basis-summary">
                          <div class="basis-summary-left">
                            <span class="basis-code mono">${escapeHtml(b.soHieu)}</span>
                            <span class="basis-article">${escapeHtml(b.dieuKhoanDiem)}</span>
                          </div>
                          <span class="status-pill ${meta.badgeClass}">${escapeHtml(meta.label)}</span>
                        </summary>
                        <div class="basis-detail">
                          <div><strong>${escapeHtml(b.tenVanBan)}</strong></div>
                          <div>Cơ quan: ${escapeHtml(b.coQuanBanHanh)}</div>
                          ${b.ghiChuHieuLuc ? `<div>${escapeHtml(b.ghiChuHieuLuc)}</div>` : ''}
                        </div>
                      </details>`;
                  })
                  .join('')}
              </div>
            </div>`
          : '';

      const hasSources = (msg.trichDoanGoc?.length || 0) > 0 || (msg.nguonThamKhao?.length || 0) > 0;
      const excerptsHtml = (msg.trichDoanGoc || [])
        .map(
          (ex) => `
            <div>
              <div class="micro-label mono">${escapeHtml(ex.tieuDe)} ${ex.nguon ? `• ${escapeHtml(ex.nguon)}` : ''}</div>
              <blockquote class="excerpt-quote">${escapeHtml(ex.noiDung)}</blockquote>
            </div>`
        )
        .join('');
      const linksHtml = (msg.nguonThamKhao || [])
        .map(
          (s) =>
            `<a class="source-link" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">↗ ${escapeHtml(s.tieuDe || s.url)}</a>`
        )
        .join('');

      const followupsHtml =
        idx === lastIdx && msg.cauHoiGoiYTiep && msg.cauHoiGoiYTiep.length > 0
          ? `
            <div class="followup-chips">
              ${msg.cauHoiGoiYTiep
                .map(
                  (q) =>
                    `<button type="button" class="followup-chip" data-followup="${escapeHtml(q)}">${escapeHtml(q)}</button>`
                )
                .join('')}
            </div>`
          : '';

      return `
        <div class="msg-row bot">
          <div class="msg-avatar" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 2L4 5v6c0 5.25 3.4 10.05 8 11 4.6-.95 8-5.75 8-11V5l-8-3z" />
            </svg>
          </div>
          <div class="msg-bubble-bot">
            <div class="bot-head mono">
              <div class="bot-head-left">
                <strong>AN-NINH AI</strong>
                <span>${escapeHtml(msg.checkedDate || '')}</span>
                <span class="bot-badge ${msg.groundingEnabled ? '' : 'local-only'}">
                  ${msg.groundingEnabled ? 'WEB LIVE + DRIVE' : 'DRIVE ONLY'}
                </span>
              </div>
            </div>

            <p class="bot-reply-text">${escapeHtml(msg.phanHoiTuVan || '')}</p>
            ${stepsHtml}
            ${basesHtml}

            <div class="bot-tools-row">
              <div class="bot-tool-btns">
                ${
                  hasSources
                    ? `<button type="button" class="tool-chip-btn toggle-excerpt-btn" data-target="${drawerId}">Nguồn &amp; Trích đoạn</button>`
                    : ''
                }
                <button type="button" class="tool-chip-btn copy-msg-btn" data-msg-id="${escapeHtml(msg.id)}">Sao chép</button>
              </div>
              <span class="bot-disclaimer">${escapeHtml(MANDATORY_DISCLAIMER)}</span>
            </div>

            ${
              hasSources
                ? `<div id="${drawerId}" class="excerpt-panel hidden">
                    ${excerptsHtml}
                    ${linksHtml}
                  </div>`
                : ''
            }

            ${followupsHtml}
          </div>
        </div>`;
    })
    .join('');

  // Bind dynamic buttons
  dom.chatMessagesList.querySelectorAll('.toggle-excerpt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const panel = document.getElementById(btn.dataset.target);
      if (panel) panel.classList.toggle('hidden');
    });
  });

  dom.chatMessagesList.querySelectorAll('.copy-msg-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const m = session.messages.find((x) => x.id === btn.dataset.msgId);
      if (!m) return;
      const text = formatBotMessageForCopy(m);
      try {
        await navigator.clipboard.writeText(text);
        showToast('Đã sao chép nội dung tư vấn.', 'success');
      } catch {
        showToast('Không thể truy cập clipboard.', 'error');
      }
    });
  });

  dom.chatMessagesList.querySelectorAll('.followup-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendChatMessage(btn.dataset.followup);
    });
  });

  scrollChatToBottom();
}

function scrollChatToBottom() {
  requestAnimationFrame(() => {
    dom.chatScrollArea.scrollTop = dom.chatScrollArea.scrollHeight;
  });
}

async function sendChatMessage(rawText) {
  const text = String(rawText || '').trim();
  if (!text || state.isSending) return;

  if (!hasActiveGeminiAuth()) {
    showToast('Vui lòng kết nối Apps Script URL hoặc nhập Gemini API Key.', 'error');
    openSettingsModal();
    return;
  }

  const session = getActiveSession();
  const priorHistory = [...session.messages];

  // Ghi nhận tin nhắn người dùng ngay lập tức
  if (session.messages.length === 0) {
    session.title = text.length > 44 ? `${text.slice(0, 44)}...` : text;
    session.focusId = state.selectedFocus;
  }
  session.messages.push({
    id: `u_${Date.now()}`,
    role: 'user',
    text,
    createdAt: new Date().toISOString(),
  });
  session.updatedAt = new Date().toISOString();
  persistSessions();

  dom.queryInput.value = '';
  autoResizeTextarea();
  renderSessionList();
  renderActiveConversation();

  state.isSending = true;
  dom.submitQueryBtn.disabled = true;

  // Thêm chỉ báo đang phân tích ở cuối luồng chat
  const typingEl = document.createElement('div');
  typingEl.className = 'msg-row bot';
  typingEl.id = 'activeTypingRow';
  typingEl.innerHTML = `
    <div class="msg-avatar" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 2L4 5v6c0 5.25 3.4 10.05 8 11 4.6-.95 8-5.75 8-11V5l-8-3z" />
      </svg>
    </div>
    <div class="typing-row mono">
      <span class="spinner"></span>
      <span>Đang đối chiếu VBPL (${escapeHtml(getTodayViString())}) &amp; kho nội bộ...</span>
    </div>`;
  dom.chatMessagesList.appendChild(typingEl);
  scrollChatToBottom();

  try {
    let officialWebItems = [];
    if (state.settings.groundingEnabled && state.settings.groundingMode !== 'paid_grounding') {
      const fetched = await searchOfficialSourcesFree({
        query: text,
        appsScriptUrl: state.settings.appsScriptUrl,
        hasLocalServer: state.localOfficialSearchAvailable,
      });
      officialWebItems = fetched.items || [];
    }

    const botReply = await queryLegalAssistant({
      question: text,
      categoryId: state.selectedFocus,
      conversationHistory: priorHistory,
      groundingEnabled: state.settings.groundingEnabled,
      groundingMode: state.settings.groundingMode,
      officialWebItems,
      db: state.database,
      apiKey: state.settings.geminiApiKey,
      appsScriptUrl: hasValidAppsScriptUrl() ? state.settings.appsScriptUrl.trim() : '',
      model: state.settings.geminiModel,
      useServerProxy: !state.settings.geminiApiKey && state.serverProxyAvailable,
    });

    typingEl.remove();
    session.messages.push(botReply);
    session.updatedAt = new Date().toISOString();
    // Đưa phiên vừa trò chuyện lên đầu danh sách
    state.sessions = [session, ...state.sessions.filter((s) => s.id !== session.id)];
    persistSessions();
    renderSessionList();
    renderActiveConversation();
  } catch (err) {
    typingEl.remove();
    const errDiv = document.createElement('div');
    errDiv.className = 'error-inline';
    errDiv.textContent = `Lỗi tư vấn: ${err.message}`;
    dom.chatMessagesList.appendChild(errDiv);
    scrollChatToBottom();
    showToast('Không thể nhận phản hồi AI. Kiểm tra kết nối hoặc hạn mức.', 'error');
  } finally {
    state.isSending = false;
    dom.submitQueryBtn.disabled = false;
  }
}

// ===== TAB 2: KHO DỮ LIỆU & ĐỒNG BỘ =====

function renderDatabaseTab() {
  const stats = getDatabaseStats(state.database);
  dom.statTotalDocs.textContent = String(stats.totalDocs);
  dom.statTotalArticles.textContent = String(stats.totalArticles);
  dom.statLastSync.textContent = formatDateTimeVi(stats.lastSync);
  dom.appsScriptUrlInput.value = state.settings.appsScriptUrl || '';
  dom.sidebarDocCount.textContent = String(stats.totalDocs);

  renderWatchlist();
  renderStoredDocumentsList();
  renderAutoUpdateLogs();
}

function renderWatchlist() {
  const list = state.database?.watchlist?.length ? state.database.watchlist : WATCHLIST_DOCUMENTS;
  dom.watchlistCountBadge.textContent = `${list.length} VB`;
  dom.lookupWatchlistList.innerHTML = list
    .map(
      (w) => `
      <div class="compact-item">
        <strong class="mono">${escapeHtml(w.soHieu)}</strong> — ${escapeHtml(w.tenVanBan)}
      </div>`
    )
    .join('');
}

function renderStoredDocumentsList() {
  const filterText = (dom.docFilterInput.value || '').trim().toLowerCase();
  const docs = state.database.documents || [];
  const filtered = filterText
    ? docs.filter((d) =>
        `${d.soHieu} ${d.tenVanBan} ${d.tenFileGoc || ''} ${d.tomTat} ${(d.dieuKhoan || [])
          .map((a) => `${a.soDieu} ${a.tieuDe} ${a.noiDung}`)
          .join(' ')}`
          .toLowerCase()
          .includes(filterText)
      )
    : docs;

  if (filtered.length === 0) {
    dom.storedDocsList.innerHTML =
      docs.length === 0
        ? '<div class="empty-note">Kho trống (0 văn bản). Tải từ Drive hoặc nạp PDF/Word/Excel ở khung trên.</div>'
        : `<div class="empty-note">Không có kết quả cho "${escapeHtml(filterText)}".</div>`;
    return;
  }

  dom.storedDocsList.innerHTML = filtered
    .map((doc) => {
      const meta = STATUS_META[doc.trangThaiHieuLuc] || STATUS_META.can_doi_chieu;
      const articles = doc.dieuKhoan || [];
      return `
        <div class="stored-doc-item">
          <div class="stored-doc-head">
            <div>
              <span class="basis-code mono">${escapeHtml(doc.soHieu)}</span>
              <div>${escapeHtml(doc.tenVanBan)}</div>
            </div>
            <span class="status-pill ${meta.badgeClass}">${escapeHtml(meta.label)}</span>
          </div>
          <div class="stored-doc-meta mono">
            ${escapeHtml(getCategoryLabel(doc.chuyenDe))} • ${articles.length} mục/điều
            ${doc.tenFileGoc ? ` • ${escapeHtml(doc.tenFileGoc)}` : ''}
          </div>
          <details style="margin-top:6px;">
            <summary class="mini-link" style="padding-left:0;">Xem chi tiết (${articles.length})</summary>
            <div class="stored-doc-articles">
              ${articles
                .map(
                  (a) => `
                  <div class="article-snippet">
                    <strong>${escapeHtml(a.soDieu)}${a.tieuDe ? ` — ${escapeHtml(a.tieuDe)}` : ''}</strong>
                    <div>${escapeHtml(a.noiDung)}</div>
                  </div>`
                )
                .join('')}
            </div>
          </details>
          <div style="text-align:right;margin-top:4px;">
            <button type="button" class="mini-link danger delete-doc-btn" data-doc-id="${escapeHtml(doc.id)}">Xóa</button>
          </div>
        </div>`;
    })
    .join('');

  dom.storedDocsList.querySelectorAll('.delete-doc-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.database = deleteDocument(state.database, btn.dataset.docId);
      renderDatabaseTab();
      showToast('Đã xóa văn bản khỏi kho cục bộ.');
    });
  });
}

function renderAutoUpdateLogs() {
  const logs = state.database.autoUpdateLogs || [];
  if (logs.length === 0) {
    dom.autoUpdateLogsList.innerHTML = '<div class="empty-note">Chưa có nhật ký cập nhật tự động.</div>';
    return;
  }
  dom.autoUpdateLogsList.innerHTML = logs
    .slice(0, 8)
    .map(
      (log) => `
      <div class="compact-item">
        <strong class="mono">${escapeHtml(formatDateTimeVi(log.timestamp))}</strong><br />
        ${escapeHtml(log.message || '')}
      </div>`
    )
    .join('');
}

async function handlePullFromDrive() {
  const url = dom.appsScriptUrlInput.value.trim();
  state.settings = saveSettings({ appsScriptUrl: url });
  updateApiKeyIndicators();
  setStatusBox(dom.driveSyncStatus, 'Đang tải law_database.json từ Google Drive...', 'info');
  toggleDriveButtons(true);
  try {
    const { database, message } = await fetchDatabaseFromDrive(url);
    state.database = saveDatabase(database);
    state.lastRealtimeSyncAt = new Date();
    renderDatabaseTab();
    updateDriveSyncIndicators('connected');
    setStatusBox(dom.driveSyncStatus, message, 'success');
    showToast('Đã tải dữ liệu mới nhất từ Drive.', 'success');
  } catch (err) {
    updateDriveSyncIndicators('error');
    setStatusBox(dom.driveSyncStatus, err.message, 'error');
    showToast(err.message, 'error');
  } finally {
    toggleDriveButtons(false);
  }
}

async function handleTriggerDailyUpdate() {
  const url = dom.appsScriptUrlInput.value.trim();
  state.settings = saveSettings({ appsScriptUrl: url });
  setStatusBox(dom.driveSyncStatus, 'Đang quét văn bản mới hôm nay từ nguồn chính thống (15–40 giây)...', 'info');
  toggleDriveButtons(true);
  try {
    const { database, message } = await triggerDailyUpdateOnDrive(url);
    state.database = saveDatabase(database);
    state.lastRealtimeSyncAt = new Date();
    renderDatabaseTab();
    updateDriveSyncIndicators('connected');
    setStatusBox(dom.driveSyncStatus, message, 'success');
    showToast('Đã quét cập nhật văn bản hôm nay.', 'success');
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
  setStatusBox(dom.driveSyncStatus, 'Đang đồng bộ lên Google Drive...', 'info');
  toggleDriveButtons(true);
  try {
    const payloadDb = { ...state.database, lastUpdated: new Date().toISOString() };
    const { database, message } = await pushDatabaseToDrive(url, payloadDb);
    state.database = saveDatabase(database);
    state.lastRealtimeSyncAt = new Date();
    renderDatabaseTab();
    updateDriveSyncIndicators('connected');
    setStatusBox(dom.driveSyncStatus, message, 'success');
    showToast('Đã đẩy dữ liệu lên Google Drive.', 'success');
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
    const parsed = JSON.parse(await file.text());
    const mergedDocs = Array.isArray(parsed.documents)
      ? [...parsed.documents, ...state.database.documents]
      : Array.isArray(parsed)
      ? [...parsed, ...state.database.documents]
      : [parsed, ...state.database.documents];

    state.database = saveDatabase(
      sanitizeDatabase({
        ...state.database,
        ...(typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}),
        documents: mergedDocs,
        lastUpdated: new Date().toISOString(),
      })
    );
    renderDatabaseTab();
    setStatusBox(dom.driveSyncStatus, `Đã nhập ${file.name} (${state.database.documents.length} văn bản).`, 'success');
    showToast('Nhập JSON thành công.', 'success');
  } catch (err) {
    setStatusBox(dom.driveSyncStatus, `JSON không hợp lệ: ${err.message}`, 'error');
  } finally {
    event.target.value = '';
  }
}

function clearPendingIngestFile() {
  state.pendingIngestFile = null;
  dom.ingestFileInput.value = '';
  dom.ingestFilePill.classList.add('hidden');
  dom.ingestFilePillText.textContent = '';
}

async function processSelectedIngestFile(file) {
  if (!file) return;
  dom.normalizeSaveBtn.disabled = true;
  setStatusBox(dom.ingestStatusBox, `Đang đọc tệp "${file.name}"...`, 'info');
  try {
    const parsed = await parseUploadedFile(file, (msg) => setStatusBox(dom.ingestStatusBox, msg, 'info'));
    state.pendingIngestFile = parsed;
    if (parsed.text) dom.ingestTextInput.value = parsed.text;
    else if (parsed.kind === 'multimodal') dom.ingestTextInput.value = '';

    dom.ingestFilePillText.textContent =
      parsed.kind === 'multimodal'
        ? `${parsed.fileName} [OCR GEMINI]`
        : `${parsed.fileName} [${parsed.fileType.toUpperCase()}]`;
    dom.ingestFilePill.classList.remove('hidden');
    setStatusBox(dom.ingestStatusBox, parsed.summary, 'success');
  } catch (err) {
    clearPendingIngestFile();
    setStatusBox(dom.ingestStatusBox, err.message, 'error');
    showToast(err.message, 'error');
  } finally {
    dom.normalizeSaveBtn.disabled = false;
  }
}

async function handleNormalizeAndSave() {
  const rawText = dom.ingestTextInput.value.trim();
  const sourceUrl = dom.ingestUrlInput.value.trim();
  const categoryId = dom.ingestCategorySelect.value || 'noibo';
  const pending = state.pendingIngestFile;
  const hasMultimodal = Boolean(pending && pending.kind === 'multimodal' && pending.base64);

  if (!rawText && !sourceUrl && !hasMultimodal) {
    setStatusBox(dom.ingestStatusBox, 'Hãy chọn tệp (PDF/Word/Excel/Ảnh), dán chữ hoặc nhập link.', 'error');
    return;
  }
  if (!hasActiveGeminiAuth()) {
    showToast('Cần nối Apps Script URL hoặc nhập Gemini API Key.', 'error');
    openSettingsModal();
    return;
  }

  dom.normalizeSaveBtn.disabled = true;
  setStatusBox(dom.ingestStatusBox, 'Đang chuẩn hóa & bóc tách mục/điều khoản...', 'info');
  try {
    let effectiveText = rawText;
    if (!effectiveText && !hasMultimodal && sourceUrl && state.settings.groundingMode !== 'paid_grounding') {
      effectiveText = await fetchUrlTextFree({
        targetUrl: sourceUrl,
        appsScriptUrl: state.settings.appsScriptUrl,
        hasLocalServer: state.localOfficialSearchAvailable,
      });
      if (!effectiveText) throw new Error('Không tự tải được nội dung URL. Hãy copy chữ dán trực tiếp.');
    }

    const normalizedDoc = await normalizeLegalDocument({
      rawText: effectiveText,
      sourceUrl,
      fileName: pending?.fileName || '',
      fileType: pending?.fileType || 'text',
      multimodalPart: hasMultimodal
        ? { mediaType: pending.mediaType, mimeType: pending.mimeType, base64: pending.base64 }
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

    let statusMsg = `Đã nạp "${normalizedDoc.soHieu}" (${normalizedDoc.dieuKhoan.length} mục/điều).`;
    if (hasValidAppsScriptUrl()) {
      try {
        setStatusBox(dom.ingestStatusBox, `${statusMsg} Đang đồng bộ lên Google Drive...`, 'info');
        const { database } = await pushDatabaseToDrive(state.settings.appsScriptUrl, state.database);
        state.database = saveDatabase(database);
        state.lastRealtimeSyncAt = new Date();
        renderDatabaseTab();
        updateDriveSyncIndicators('connected');
        statusMsg += ' Đã đồng bộ lên Drive — Chatbot dùng được ngay!';
      } catch (e) {
        statusMsg += ` (Chưa đẩy được Drive: ${e.message})`;
      }
    }

    dom.ingestTextInput.value = '';
    dom.ingestUrlInput.value = '';
    clearPendingIngestFile();
    setStatusBox(dom.ingestStatusBox, statusMsg, 'success');
    showToast('Nạp tài liệu thành công!', 'success');
  } catch (err) {
    setStatusBox(dom.ingestStatusBox, `Lỗi: ${err.message}`, 'error');
    showToast('Chuẩn hóa thất bại.', 'error');
  } finally {
    dom.normalizeSaveBtn.disabled = false;
  }
}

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
  state.settings = saveSettings({
    geminiApiKey: dom.geminiApiKeyInput.value.trim(),
    geminiModel: dom.geminiModelSelect.value,
    groundingMode: dom.groundingModeSelect.value || 'free_official',
  });
  updateApiKeyIndicators();
  renderGroundingState();
  closeSettingsModal();
  showToast('Đã lưu cấu hình.', 'success');
}

function autoResizeTextarea() {
  dom.queryInput.style.height = 'auto';
  dom.queryInput.style.height = `${Math.min(dom.queryInput.scrollHeight, 130)}px`;
}

function initSelects() {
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
  dom.openSidebarBtn.addEventListener('click', openMobileSidebar);
  dom.closeSidebarBtn.addEventListener('click', closeMobileSidebar);
  dom.sidebarBackdrop.addEventListener('click', closeMobileSidebar);

  dom.sideNavChatBtn.addEventListener('click', () => switchTab('chat'));
  dom.sideNavDatabaseBtn.addEventListener('click', () => switchTab('database'));
  dom.navChatBtn.addEventListener('click', () => switchTab('chat'));
  dom.navDatabaseBtn.addEventListener('click', () => switchTab('database'));

  dom.newChatBtn.addEventListener('click', () => {
    const active = getActiveSession();
    if (active.messages.length > 0) {
      const fresh = createChatSession(state.selectedFocus);
      state.sessions.unshift(fresh);
      state.activeSessionId = fresh.id;
      persistSessions();
    }
    renderSessionList();
    renderActiveConversation();
    switchTab('chat');
    dom.queryInput.focus();
  });

  dom.clearAllChatsBtn.addEventListener('click', () => {
    const fresh = createChatSession(state.selectedFocus);
    state.sessions = [fresh];
    state.activeSessionId = fresh.id;
    persistSessions();
    renderSessionList();
    renderActiveConversation();
    showToast('Đã xóa lịch sử hội thoại cục bộ.');
  });

  dom.groundingToggle.addEventListener('change', () => {
    state.settings = saveSettings({ groundingEnabled: dom.groundingToggle.checked });
    renderGroundingState();
    showToast(dom.groundingToggle.checked ? 'Bật đối chiếu nguồn Web Live.' : 'Chuyển sang chỉ dùng Kho Drive.');
  });

  dom.queryInput.addEventListener('input', autoResizeTextarea);
  dom.queryInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage(dom.queryInput.value);
    }
  });
  dom.queryForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendChatMessage(dom.queryInput.value);
  });

  dom.appsScriptUrlInput.addEventListener('change', () => {
    state.settings = saveSettings({ appsScriptUrl: dom.appsScriptUrlInput.value.trim() });
    updateApiKeyIndicators();
    if (hasValidAppsScriptUrl()) syncWithDriveSilently({ forceFullPull: true, showNotifyOnChange: true });
  });
  dom.pullDriveBtn.addEventListener('click', handlePullFromDrive);
  dom.pushDriveBtn.addEventListener('click', handlePushToDrive);
  dom.triggerDailyUpdateBtn.addEventListener('click', handleTriggerDailyUpdate);
  dom.copyShareLinkBtn.addEventListener('click', handleCopyShareLink);
  dom.sidebarShareLinkBtn.addEventListener('click', handleCopyShareLink);
  dom.exportJsonBtn.addEventListener('click', () => {
    exportDatabaseToJsonFile(state.database);
    showToast('Đã xuất file JSON sao lưu.', 'success');
  });
  dom.importJsonInput.addEventListener('change', handleImportJsonFile);

  dom.ingestFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) processSelectedIngestFile(file);
  });
  dom.clearIngestFileBtn.addEventListener('click', () => {
    clearPendingIngestFile();
    setStatusBox(dom.ingestStatusBox, '');
  });
  dom.ingestDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dom.ingestDropzone.classList.add('drag-over');
  });
  dom.ingestDropzone.addEventListener('dragleave', () => dom.ingestDropzone.classList.remove('drag-over'));
  dom.ingestDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dom.ingestDropzone.classList.remove('drag-over');
    const f = e.dataTransfer?.files?.[0];
    if (f) processSelectedIngestFile(f);
  });
  dom.normalizeSaveBtn.addEventListener('click', handleNormalizeAndSave);
  dom.docFilterInput.addEventListener('input', renderStoredDocumentsList);

  dom.openSettingsBtn.addEventListener('click', openSettingsModal);
  dom.sidebarSettingsBtn.addEventListener('click', openSettingsModal);
  dom.bannerOpenSettingsBtn.addEventListener('click', openSettingsModal);
  dom.closeSettingsBtn.addEventListener('click', closeSettingsModal);
  dom.settingsModal.addEventListener('click', (e) => {
    if (e.target === dom.settingsModal) closeSettingsModal();
  });
  dom.toggleApiKeyVisBtn.addEventListener('click', () => {
    const hide = dom.geminiApiKeyInput.type === 'password';
    dom.geminiApiKeyInput.type = hide ? 'text' : 'password';
    dom.toggleApiKeyVisBtn.textContent = hide ? 'Ẩn' : 'Hiện';
  });
  dom.saveSettingsBtn.addEventListener('click', handleSaveSettings);
}

function bootstrap() {
  const todayStr = getTodayViString();
  dom.sidebarTodayDate.textContent = todayStr;
  dom.welcomeTodayDate.textContent = todayStr;

  applySharedDriveUrlFromLocation();
  initSelects();
  renderFocusPills();
  renderGroundingState();
  renderStarterPrompts();
  renderSessionList();
  renderActiveConversation();
  renderDatabaseTab();
  updateApiKeyIndicators();
  bindEvents();
  detectServerProxy();
  startRealtimeDriveSyncLoop();
}

bootstrap();
