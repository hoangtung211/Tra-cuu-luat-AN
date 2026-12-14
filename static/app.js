const state = {
  bootstrap: null,
  posts: [],
  media: [],
  activeTab: "approval",
  calendarFilter: "all",
  pickerPostId: null,
  pickerSelectedIds: new Set(),
};

function mediaImgSrc(m) {
  return `/api/media/${encodeURIComponent(m.id)}/image?processed=true`;
}

async function api(path, options = {}) {
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    showLoginOverlay();
    throw new Error(data.detail || "Vui lòng đăng nhập lại.");
  }
  if (!res.ok) {
    throw new Error(data.detail || data.message || `HTTP ${res.status}`);
  }
  return data;
}

function showLoginOverlay() {
  const ov = document.getElementById("loginOverlay");
  if (ov) {
    ov.classList.remove("hidden");
    ov.classList.add("flex");
  }
}

function hideLoginOverlay() {
  const ov = document.getElementById("loginOverlay");
  if (ov) {
    ov.classList.add("hidden");
    ov.classList.remove("flex");
  }
}

function toast(msg, type = "success") {
  const box = document.getElementById("toastBox");
  const el = document.createElement("div");
  const colors = {
    success: "bg-[#261c15] text-white",
    warn: "bg-[#b45309] text-white",
    error: "bg-[#b91c1c] text-white",
  };
  el.className = `toast-enter px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${colors[type] || colors.success}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function esc(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isoToLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatVnDateTime(iso) {
  if (!iso) return "Chưa chọn giờ";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString("vi-VN", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function policyBadgeHtml(status, score) {
  if (status === "fail") {
    return `<span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-red-100 text-red-700">🔴 Vi phạm Y tế/CS (Cần sửa)</span>`;
  }
  if (status === "warn") {
    return `<span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">🟡 Lưu ý nhẹ · Tự nhiên ${score}/100</span>`;
  }
  return `<span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">🟢 An toàn FB · Tự nhiên ${score}/100</span>`;
}

function statusBadgeHtml(status) {
  const map = {
    pending_approval: ["bg-amber-100 text-amber-800", "📝 Chờ duyệt"],
    scheduled: ["bg-blue-100 text-blue-800", "⏰ Đã lên lịch"],
    publishing: ["bg-purple-100 text-purple-800", "🚀 Đang đăng..."],
    published: ["bg-emerald-100 text-emerald-800", "✅ Đã đăng"],
    failed: ["bg-red-100 text-red-700", "⚠️ Lỗi đăng"],
    rejected: ["bg-gray-100 text-gray-600", "🗑️ Đã bỏ qua"],
  };
  const [cls, label] = map[status] || ["bg-gray-100 text-gray-700", status];
  return `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${cls}">${label}</span>`;
}

// ---------------------------------------------------------------------------
// Data Loading
// ---------------------------------------------------------------------------

async function loadAll() {
  const [boot, postsRes, mediaRes] = await Promise.all([
    api("/api/bootstrap"),
    api("/api/posts"),
    api("/api/media"),
  ]);
  state.bootstrap = boot;
  state.posts = postsRes.items || [];
  state.media = mediaRes.items || [];

  renderSidebarBadges();
  renderApprovalQueue();
  renderCalendar();
  renderMediaHub();
  renderBrandBrain();
  populateModals();
  if (state.activeTab === "insights") {
    await loadInsights();
  }
}

function renderSidebarBadges() {
  const { stats, runtime, page } = state.bootstrap;
  document.getElementById("badgePending").textContent = stats.pending_approval;
  document.getElementById("badgeScheduled").textContent = stats.scheduled;
  document.getElementById("badgeMedia").textContent = stats.media_count;

  const badgeNotif = document.getElementById("badgeNotif");
  if (stats.unread_notifications > 0) {
    badgeNotif.textContent = stats.unread_notifications;
    badgeNotif.classList.remove("hidden");
  } else {
    badgeNotif.classList.add("hidden");
  }

  const weeklyBtn = document.getElementById("btnWeeklyBatch");
  if (weeklyBtn && !weeklyBtn.disabled) {
    weeklyBtn.textContent = `✨ Tự soạn lịch ${page.posts_per_week || 4} bài tuần tới`;
  }

  const box = document.getElementById("runtimeBadges");
  box.innerHTML = `
    <span class="px-2 py-0.5 rounded-md ${runtime.db_engine === "postgresql" ? "bg-indigo-100 text-indigo-800" : "bg-gray-100 text-gray-700"}">
      ${runtime.db_engine === "postgresql" ? "☁️ Cloud DB" : "💻 Local DB"}
    </span>
    <span class="px-2 py-0.5 rounded-md ${runtime.gemini_configured ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">
      ${runtime.gemini_configured ? `✨ Gemini` : "⚡ Mẫu nội bộ"}
    </span>
    <span class="px-2 py-0.5 rounded-md ${runtime.meta_connected ? "bg-blue-100 text-blue-800" : "bg-gray-100 text-gray-700"}">
      ${runtime.meta_connected ? "🔌 FB Live" : "🧪 Dry-Run"}
    </span>
    <span class="px-2 py-0.5 rounded-md ${runtime.gdrive_configured ? "bg-emerald-100 text-emerald-800" : "bg-gray-100 text-gray-600"}">
      ${runtime.gdrive_configured ? "☁️ Drive OK" : "☁️ Chưa gắn Drive"}
    </span>
    <span class="px-2 py-0.5 rounded-md ${runtime.email_configured ? "bg-emerald-100 text-emerald-800" : "bg-gray-100 text-gray-600"}">
      ${runtime.email_configured ? "📧 Mail OK" : "📧 Chỉ Web"}
    </span>
  `;

  const logoutBtn = document.getElementById("btnLogout");
  if (logoutBtn) {
    if (runtime.auth_enabled) logoutBtn.classList.remove("hidden");
    else logoutBtn.classList.add("hidden");
  }
  renderNotificationsModal();
}

function renderNotificationsModal() {
  const list = document.getElementById("notifList");
  const items = state.bootstrap?.notifications || [];
  if (!items.length) {
    list.innerHTML = `<div class="text-center text-xs text-[#706053] py-6">Chưa có thông báo nào.</div>`;
    return;
  }
  const iconMap = { success: "✅", warn: "⚠️", error: "❌", info: "📝" };
  list.innerHTML = items
    .map(
      (n) => `
      <div class="p-3 rounded-xl border ${n.is_read ? "border-[#f0e7d8] bg-white" : "border-[#e5c998] bg-[#fdf8ee]"} space-y-1">
        <div class="flex items-start justify-between gap-2">
          <div class="font-semibold text-xs text-[#261c15]">${iconMap[n.level] || "🔔"} ${esc(n.title)}</div>
          <span class="text-[10px] text-[#706053] shrink-0">${formatVnDateTime(n.created_at)}</span>
        </div>
        <div class="text-xs text-[#59493d] whitespace-pre-wrap">${esc(n.message)}</div>
        <div class="flex items-center gap-2 pt-0.5 text-[10px]">
          <span class="px-1.5 py-0.5 rounded bg-[#f3ede2] text-[#705536]">🌐 Web</span>
          ${n.email_sent ? `<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">📧 Đã gửi Email</span>` : ""}
        </div>
      </div>`
    )
    .join("");
}

// ---------------------------------------------------------------------------
// TAB 1: Approval Queue + Realistic Facebook Mobile Preview
// ---------------------------------------------------------------------------

function renderApprovalQueue() {
  const container = document.getElementById("approvalList");
  const pending = state.posts.filter((p) => p.status === "pending_approval");
  const pageName = state.bootstrap?.page?.page_name || "Yến Sào Nhà Làm";

  if (!pending.length) {
    container.innerHTML = `
      <div class="card-warm p-10 text-center space-y-3">
        <div class="text-4xl">✨</div>
        <h3 class="font-bold text-lg text-[#261c15]">Không còn bài nào chờ duyệt!</h3>
        <p class="text-sm text-[#706053] max-w-md mx-auto">Bấm <b>"✨ Tự soạn lịch 5 bài tuần tới"</b> để hệ thống tự lên kế hoạch Yến chưng &amp; Yến baby, lọc chính sách và trình bạn duyệt.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = pending
    .map((post) => {
      const findingsHtml = (post.policy_findings || []).length
        ? `
          <div class="p-3 rounded-xl ${post.policy_status === "fail" ? "bg-red-50 border border-red-200" : "bg-amber-50 border border-amber-200"} space-y-1.5 text-xs">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold ${post.policy_status === "fail" ? "text-red-700" : "text-amber-800"}">Phát hiện cần lưu ý trước khi đăng:</span>
              <button onclick="handleAutofix('${post.id}')" class="px-2.5 py-1 rounded-lg bg-[#261c15] text-white font-semibold hover:opacity-90">
                🪄 Sửa an toàn 1 chạm
              </button>
            </div>
            ${post.policy_findings
              .map(
                (f) => `
                <div class="text-[#3f3126]">
                  • <b>${esc(f.matched_text)}</b>: ${esc(f.reason)}
                  ${f.safe_alternative ? `<br/><span class="text-emerald-700">→ Gợi ý: ${esc(f.safe_alternative)}</span>` : ""}
                </div>`
              )
              .join("")}
          </div>`
        : "";

      const mediaList = post.media || [];
      const hasWebImage = mediaList.some((m) => m.source_type === "web_sourced");
      const mediaThumbsHtml = mediaList.length
        ? mediaList
            .map(
              (m) => `
              <div class="relative w-16 h-20 rounded-lg overflow-hidden border border-[#e2d6c3] shrink-0">
                <img src="${mediaImgSrc(m)}" class="w-full h-full object-cover" />
                <span class="absolute bottom-0 inset-x-0 text-[9px] text-center py-0.5 ${m.source_type === "original" ? "bg-emerald-700/85 text-white" : "bg-amber-600/90 text-white"}">
                  ${m.source_type === "original" ? "Tự chụp" : "Sưu tầm"}
                </span>
              </div>`
            )
            .join("")
        : `<div class="text-xs text-[#706053] italic">Chưa đính kèm ảnh (bấm Chọn ảnh từ Kho để thêm ảnh tự chụp)</div>`;

      const previewMediaHtml =
        mediaList.length === 1
          ? `<div class="fb-media-grid-1"><img src="${mediaImgSrc(mediaList[0])}" /></div>`
          : mediaList.length >= 2
          ? `<div class="fb-media-grid-2">${mediaList
              .slice(0, 4)
              .map((m) => `<img src="${mediaImgSrc(m)}" />`)
              .join("")}</div>`
          : `<div class="mx-3 mb-2 p-4 rounded-xl bg-[#faf6f0] border border-dashed border-[#dcccb3] text-center text-xs text-[#706053]">Bài chữ thuần (hoặc chọn thêm ảnh tự chụp)</div>`;

      const firstCommentPreview = post.first_comment
        ? `
          <div class="px-3 pb-3 pt-1 border-t border-gray-100">
            <div class="text-[11px] text-gray-500 mb-1.5">Bình luận đầu tiên (tự đăng sau 90-150s):</div>
            <div class="flex gap-2 items-start">
              <div class="w-7 h-7 rounded-full bg-[#b57c29] text-white text-xs font-bold flex items-center justify-center shrink-0">Y</div>
              <div class="fb-comment-bubble flex-1">
                <div class="font-semibold text-xs">${esc(pageName)}</div>
                <div id="pv-fc-${post.id}" class="whitespace-pre-wrap">${esc(post.first_comment)}</div>
              </div>
            </div>
          </div>`
        : "";

      return `
        <div class="card-warm p-5 grid grid-cols-1 xl:grid-cols-12 gap-6" id="post-card-${post.id}">
          <!-- Left: Editor & Controls -->
          <div class="xl:col-span-7 space-y-4">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-[#fdf4e3] text-[#936119] border border-[#edd7b0]">
                ${esc(post.pillar_name || "Nội dung")}
              </span>
              ${
                post.product_name
                  ? `<span class="px-2.5 py-1 rounded-full text-xs font-medium bg-[#f3f0eb] text-[#4a3c31]">🍯 ${esc(post.product_name)}</span>`
                  : ""
              }
              <div id="policy-badge-${post.id}">${policyBadgeHtml(post.policy_status, post.naturalness_score || 90)}</div>
            </div>

            <div>
              <label class="block text-xs font-medium text-[#706053] mb-1">Chủ đề bài viết</label>
              <input id="ed-topic-${post.id}" value="${esc(post.topic)}" class="w-full text-sm font-semibold border border-[#e2d6c3] rounded-xl px-3 py-2" />
            </div>

            <div id="findings-box-${post.id}">${findingsHtml}</div>

            <div>
              <div class="flex items-center justify-between mb-1">
                <label class="text-xs font-medium text-[#706053]">Nội dung bài đăng (Caption)</label>
                <button onclick="handleLiveCheck('${post.id}')" class="text-xs text-[#936119] font-medium hover:underline">🔍 Quét kiểm duyệt lại</button>
              </div>
              <textarea id="ed-caption-${post.id}" rows="8" oninput="syncPreview('${post.id}')" class="w-full text-sm leading-relaxed border border-[#e2d6c3] rounded-xl p-3 focus:outline-none focus:border-[#b57c29]">${esc(post.caption)}</textarea>
            </div>

            <div>
              <label class="block text-xs font-medium text-[#706053] mb-1">Bình luận đầu tiên (First Comment — đặt giá/Zalo/link ở đây để không tụt reach)</label>
              <textarea id="ed-fc-${post.id}" rows="2" oninput="syncPreview('${post.id}')" class="w-full text-sm border border-[#e2d6c3] rounded-xl p-2.5 focus:outline-none focus:border-[#b57c29]">${esc(post.first_comment || "")}</textarea>
            </div>

            <!-- Media & Schedule Row -->
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3 p-3.5 rounded-xl bg-[#faf6f0] border border-[#ebe1d1]">
              <div>
                <div class="flex items-center justify-between mb-2">
                  <span class="text-xs font-semibold text-[#261c15]">Ảnh đính kèm (${mediaList.length})</span>
                  <button onclick="openMediaPicker('${post.id}')" class="text-xs text-[#936119] font-semibold hover:underline">📸 Chọn / Đổi ảnh</button>
                </div>
                <div class="flex gap-2 overflow-x-auto pb-1">${mediaThumbsHtml}</div>
                ${hasWebImage ? `<div class="text-[11px] text-amber-700 mt-1">⚠️ Có ảnh sưu tầm mạng — khuyến nghị ưu tiên ảnh tự chụp nếu có.</div>` : ""}
              </div>
              <div>
                <label class="block text-xs font-semibold text-[#261c15] mb-2">⏰ Giờ tự động đăng (đã cộng lệch tự nhiên)</label>
                <input id="ed-time-${post.id}" type="datetime-local" value="${isoToLocalInput(post.scheduled_at)}" class="w-full text-sm border border-[#e2d6c3] rounded-xl p-2 bg-white" />
                <div class="text-[11px] text-[#706053] mt-1">Khung giờ đề xuất: ${formatVnDateTime(post.scheduled_at)}</div>
              </div>
            </div>

            <!-- Regenerate Bar -->
            <div class="flex gap-2">
              <input id="regen-note-${post.id}" placeholder="Muốn sửa giọng? VD: Viết ngắn gọn hơn, thêm chi tiết yến baby không đường..." class="flex-1 text-xs border border-[#e2d6c3] rounded-xl px-3 py-2" />
              <button onclick="handleRegenerate('${post.id}')" class="px-3.5 py-2 rounded-xl border border-[#dcccb3] bg-white text-xs font-semibold hover:bg-[#faf6f0] shrink-0">
                🔄 Viết lại
              </button>
            </div>

            <!-- Action Buttons -->
            <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-[#f0e7d8]">
              <button onclick="handleApprove('${post.id}')" class="btn-gold px-5 py-2.5 rounded-xl text-sm font-semibold">
                ✅ Duyệt &amp; Lên lịch tự động
              </button>
              <button onclick="handleSaveDraft('${post.id}')" class="px-4 py-2.5 rounded-xl border border-[#dcccb3] bg-white text-sm font-medium hover:bg-[#faf6f0]">
                💾 Lưu chỉnh sửa
              </button>
              <button onclick="handleReject('${post.id}')" class="ml-auto px-3.5 py-2.5 rounded-xl text-xs font-medium text-red-600 hover:bg-red-50">
                🗑️ Bỏ qua bài này
              </button>
            </div>
          </div>

          <!-- Right: Facebook Mobile Preview -->
          <div class="xl:col-span-5">
            <div class="text-xs font-semibold text-[#706053] text-center mb-2">📱 Xem trước hiển thị Facebook Mobile</div>
            <div class="fb-phone-frame">
              <div class="fb-post-card">
                <div class="p-3 flex items-center gap-2.5">
                  <div class="w-10 h-10 rounded-full bg-gradient-to-br from-[#c88d36] to-[#8f5c16] text-white font-bold flex items-center justify-center">Y</div>
                  <div>
                    <div class="font-semibold text-sm text-[#050505]">${esc(pageName)}</div>
                    <div class="text-[11px] text-gray-500">${formatVnDateTime(post.scheduled_at)} · 🌐</div>
                  </div>
                </div>
                <div class="px-3 pb-2.5">
                  <div id="pv-caption-${post.id}" class="fb-caption-text">${esc(post.caption)}</div>
                </div>
                ${previewMediaHtml}
                <div class="px-3 py-2 flex items-center justify-between text-xs text-gray-500 border-t border-gray-100">
                  <span>👍 Thích</span>
                  <span>💬 Bình luận</span>
                  <span>↗️ Chia sẻ</span>
                </div>
                ${firstCommentPreview}
              </div>
            </div>
          </div>
        </div>
      `;
    })
    .join("");
}

window.syncPreview = function (postId) {
  const capEl = document.getElementById(`ed-caption-${postId}`);
  const pvCap = document.getElementById(`pv-caption-${postId}`);
  if (capEl && pvCap) pvCap.textContent = capEl.value;

  const fcEl = document.getElementById(`ed-fc-${postId}`);
  const pvFc = document.getElementById(`pv-fc-${postId}`);
  if (fcEl && pvFc) pvFc.textContent = fcEl.value;
};

window.handleLiveCheck = async function (postId) {
  const caption = document.getElementById(`ed-caption-${postId}`).value;
  const first_comment = document.getElementById(`ed-fc-${postId}`).value;
  try {
    const res = await api("/api/policy/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caption, first_comment }),
    });
    document.getElementById(`policy-badge-${postId}`).innerHTML = policyBadgeHtml(
      res.policy_status,
      res.naturalness_score
    );
    toast(
      res.policy_status === "pass"
        ? `Bài đạt chuẩn an toàn! Độ tự nhiên ${res.naturalness_score}/100`
        : `Phát hiện ${res.findings.length} điểm cần lưu ý.`,
      res.policy_status === "pass" ? "success" : "warn"
    );
  } catch (e) {
    toast(e.message, "error");
  }
};

window.handleAutofix = async function (postId) {
  try {
    await handleSaveDraft(postId, true);
    await api(`/api/posts/${postId}/autofix`, { method: "POST" });
    toast("Đã tự động thay thế từ nhạy cảm & tách link sang First Comment!");
    await loadAll();
  } catch (e) {
    toast(e.message, "error");
  }
};

window.handleSaveDraft = async function (postId, silent = false) {
  const topic = document.getElementById(`ed-topic-${postId}`).value;
  const caption = document.getElementById(`ed-caption-${postId}`).value;
  const first_comment = document.getElementById(`ed-fc-${postId}`).value;
  const timeVal = document.getElementById(`ed-time-${postId}`).value;
  const scheduled_at = timeVal ? new Date(timeVal).toISOString() : null;

  await api(`/api/posts/${postId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic, caption, first_comment, scheduled_at }),
  });
  if (!silent) {
    toast("Đã lưu chỉnh sửa & cập nhật kiểm duyệt.");
    await loadAll();
  }
};

window.handleApprove = async function (postId) {
  const caption = document.getElementById(`ed-caption-${postId}`).value;
  const first_comment = document.getElementById(`ed-fc-${postId}`).value;
  const timeVal = document.getElementById(`ed-time-${postId}`).value;
  const scheduled_at = timeVal ? new Date(timeVal).toISOString() : null;

  try {
    await api(`/api/posts/${postId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caption, first_comment, scheduled_at }),
    });
    toast("✅ Đã duyệt! Bài đã vào Lịch tự động đăng đúng giờ.");
    await loadAll();
  } catch (e) {
    toast(e.message, "error");
  }
};

window.handleReject = async function (postId) {
  const reason = prompt("Lý do bỏ qua bài này (tùy chọn để AI rút kinh nghiệm):", "") || "";
  try {
    await api(`/api/posts/${postId}/reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    toast("Đã loại bỏ bài khỏi hàng chờ.");
    await loadAll();
  } catch (e) {
    toast(e.message, "error");
  }
};

window.handleRegenerate = async function (postId) {
  const instruction =
    document.getElementById(`regen-note-${postId}`).value.trim() ||
    "Viết ngắn gọn, tự nhiên và mộc mạc hơn như chủ shop tự gõ";
  try {
    toast("Đang viết lại theo yêu cầu...", "warn");
    await api(`/api/posts/${postId}/regenerate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instruction }),
    });
    toast("✨ Đã cập nhật bản viết lại!");
    await loadAll();
  } catch (e) {
    toast(e.message, "error");
  }
};

// ---------------------------------------------------------------------------
// TAB 2: Content Calendar
// ---------------------------------------------------------------------------

function renderCalendar() {
  const container = document.getElementById("calendarList");
  const filtered = state.posts.filter((p) =>
    state.calendarFilter === "all" ? p.status !== "rejected" : p.status === state.calendarFilter
  );

  if (!filtered.length) {
    container.innerHTML = `<div class="card-warm p-8 text-center text-sm text-[#706053]">Không có bài viết nào trong bộ lọc này.</div>`;
    return;
  }

  container.innerHTML = filtered
    .map((p) => {
      const thumb = p.media?.[0]
        ? `<img src="${mediaImgSrc(p.media[0])}" class="w-16 h-20 rounded-xl object-cover border border-[#e9dfd0] shrink-0" />`
        : `<div class="w-16 h-20 rounded-xl bg-[#faf6f0] border border-[#e9dfd0] flex items-center justify-center text-lg shrink-0">📝</div>`;

      return `
        <div class="card-warm p-4 flex flex-col md:flex-row gap-4 items-start md:items-center justify-between">
          <div class="flex gap-3.5 items-start">
            ${thumb}
            <div class="space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                ${statusBadgeHtml(p.status)}
                <span class="text-xs font-semibold text-[#936119]">⏰ ${formatVnDateTime(p.published_at || p.scheduled_at)}</span>
                <span class="text-xs text-[#706053]">· ${esc(p.pillar_name || "")}</span>
              </div>
              <div class="font-bold text-sm text-[#261c15]">${esc(p.topic)}</div>
              <div class="text-xs text-[#665649] line-clamp-2 max-w-2xl">${esc(p.hook_text || p.caption)}</div>
              ${p.last_error ? `<div class="text-xs text-red-600">❌ Lỗi gần nhất: ${esc(p.last_error)}</div>` : ""}
            </div>
          </div>
          <div class="flex flex-wrap gap-2 shrink-0">
            ${
              p.status === "scheduled" || p.status === "failed"
                ? `<button onclick="handlePublishNow('${p.id}')" class="btn-gold px-3.5 py-2 rounded-xl text-xs font-semibold">🚀 Đăng ngay</button>`
                : ""
            }
            ${
              p.fb_permalink_url
                ? `<a href="${esc(p.fb_permalink_url)}" target="_blank" class="px-3.5 py-2 rounded-xl border border-[#dcccb3] text-xs font-medium hover:bg-[#faf6f0]">🔗 Xem bài FB</a>`
                : ""
            }
          </div>
        </div>
      `;
    })
    .join("");
}

window.handlePublishNow = async function (postId) {
  const isDry = state.bootstrap?.runtime?.dry_run_mode;
  const confirmMsg = isDry
    ? "Đang ở chế độ Mô phỏng an toàn (Dry-Run). Thực hiện giả lập đăng bài + First Comment ngay?"
    : "Xác nhận ĐĂNG THẬT bài này lên Facebook Page ngay bây giờ?";
  if (!confirm(confirmMsg)) return;

  try {
    await api(`/api/posts/${postId}/publish-now`, { method: "POST" });
    toast(isDry ? "✅ Đã giả lập đăng bài & First Comment thành công!" : "✅ Đã đăng bài lên Facebook Page!");
    await loadAll();
  } catch (e) {
    toast(e.message, "error");
  }
};

// ---------------------------------------------------------------------------
// TAB 3: Media Hub & Media Picker
// ---------------------------------------------------------------------------

function renderMediaHub() {
  const grid = document.getElementById("mediaGrid");
  if (!state.media.length) {
    grid.innerHTML = `
      <div class="col-span-full card-warm p-10 text-center space-y-2">
        <div class="text-3xl">📸</div>
        <div class="font-semibold text-[#261c15]">Kho ảnh đang trống</div>
        <p class="text-xs text-[#706053]">Tải lên vài tấm ảnh tự chụp hũ Yến chưng, Yến baby, hậu trường chưng yến ở khung trên. Tool sẽ tự crop chuẩn 4:5 và ghép vào bài viết tuần tới.</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = state.media
    .map(
      (m) => `
      <div class="card-warm overflow-hidden flex flex-col">
        <div class="relative aspect-[4/5] bg-[#f5efe6]">
          <img src="${mediaImgSrc(m)}" class="w-full h-full object-cover" />
          <span class="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[11px] font-semibold ${m.source_type === "original" ? "bg-emerald-700 text-white" : "bg-amber-600 text-white"}">
            ${m.source_type === "original" ? "📸 Tự chụp" : "🌐 Sưu tầm"}
          </span>
          <span class="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[11px] bg-black/65 text-white">
            Dùng ${m.usage_count} lần
          </span>
        </div>
        <div class="p-3 space-y-1.5 flex-1 flex flex-col">
          <div class="text-xs text-[#4a3c31] line-clamp-2">${esc(m.ai_description || "Ảnh kho Media")}</div>
          <div class="flex flex-wrap gap-1">
            ${m.gdrive_file_id ? `<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-medium">☁️ Drive</span>` : ""}
            ${(m.product_codes || []).map((c) => `<span class="px-1.5 py-0.5 rounded bg-[#fdf4e3] text-[#936119] text-[10px] font-medium">${esc(c)}</span>`).join("")}
            ${(m.tags || []).slice(0, 3).map((t) => `<span class="px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 text-[10px]">#${esc(t)}</span>`).join("")}
          </div>
          <div class="pt-2 mt-auto flex items-center justify-between text-[11px] text-[#706053]">
            <span>${m.last_used_at ? "Dùng: " + formatVnDateTime(m.last_used_at) : "✨ Ảnh mới chưa dùng"}</span>
            <button onclick="handleArchiveMedia('${m.id}')" class="text-red-500 hover:underline">Xóa</button>
          </div>
        </div>
      </div>
    `
    )
    .join("");
}

window.handleArchiveMedia = async function (mediaId) {
  if (!confirm("Ẩn ảnh này khỏi kho Media?")) return;
  await api(`/api/media/${mediaId}`, { method: "DELETE" });
  toast("Đã gỡ ảnh khỏi kho.");
  await loadAll();
};

window.openMediaPicker = function (postId) {
  const post = state.posts.find((p) => p.id === postId);
  if (!post) return;
  state.pickerPostId = postId;
  state.pickerSelectedIds = new Set((post.media || []).map((m) => m.id));
  renderMediaPickerGrid();
  const modal = document.getElementById("mediaPickerModal");
  modal.classList.remove("hidden");
  modal.classList.add("flex");
};

function renderMediaPickerGrid() {
  const grid = document.getElementById("mediaPickerGrid");
  if (!state.media.length) {
    grid.innerHTML = `<div class="col-span-full text-center text-sm text-[#706053] py-8">Kho ảnh đang trống. Hãy vào tab <b>📸 Kho ảnh Media</b> để tải ảnh tự chụp lên trước nhé!</div>`;
    return;
  }
  grid.innerHTML = state.media
    .map((m) => {
      const selected = state.pickerSelectedIds.has(m.id);
      return `
        <div onclick="togglePickerMedia('${m.id}')" class="cursor-pointer relative aspect-[4/5] rounded-xl overflow-hidden border-2 ${selected ? "border-[#b57c29] ring-2 ring-[#b57c29]/40" : "border-[#e9dfd0]"}">
          <img src="${mediaImgSrc(m)}" class="w-full h-full object-cover" />
          <div class="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold ${m.source_type === "original" ? "bg-emerald-700 text-white" : "bg-amber-600 text-white"}">
            ${m.source_type === "original" ? "Tự chụp" : "Sưu tầm"}
          </div>
          ${selected ? `<div class="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-[#b57c29] text-white text-xs font-bold flex items-center justify-center">✓</div>` : ""}
        </div>
      `;
    })
    .join("");
}

window.togglePickerMedia = function (mediaId) {
  if (state.pickerSelectedIds.has(mediaId)) {
    state.pickerSelectedIds.delete(mediaId);
  } else {
    if (state.pickerSelectedIds.size >= 4) {
      toast("Tối đa chọn 4 ảnh cho mỗi bài viết.", "warn");
      return;
    }
    state.pickerSelectedIds.add(mediaId);
  }
  renderMediaPickerGrid();
};

// ---------------------------------------------------------------------------
// TAB 4: Brand Brain
// ---------------------------------------------------------------------------

function renderBrandBrain() {
  const { brand, voices, products, rules } = state.bootstrap;
  document.getElementById("bfBrandName").value = brand.brand_name || "";
  document.getElementById("bfEmojiPolicy").value = brand.emoji_policy || "minimal";
  document.getElementById("bfSelfPronouns").value = brand.self_pronouns || "";
  document.getElementById("bfCustPronouns").value = brand.customer_pronouns || "";
  document.getElementById("bfAudience").value = brand.target_audience || "";
  document.getElementById("bfVoiceDesc").value = brand.voice_description || "";
  document.getElementById("bfPreferred").value = (brand.preferred_phrases || []).join("\n");
  document.getElementById("bfBanned").value = (brand.banned_ai_phrases || []).join("\n");
  document.getElementById("bfFirstComment").value = brand.default_first_comment_template || "";

  document.getElementById("voiceSamplesList").innerHTML = voices
    .map(
      (v) => `
      <div class="p-3 rounded-xl border border-[#ebe1d1] bg-white space-y-1">
        <div class="flex items-center justify-between gap-2">
          <div class="font-semibold text-xs text-[#261c15]">${esc(v.title || "Bài mẫu thật")}</div>
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded bg-[#fdf4e3] text-[#936119] text-[10px]">${esc(v.pillar_hint || v.source_type)}</span>
            <button onclick="deleteVoice('${v.id}')" class="text-[11px] text-red-500 hover:underline">Xóa</button>
          </div>
        </div>
        <div class="text-xs text-[#665649] whitespace-pre-wrap line-clamp-4">${esc(v.content)}</div>
      </div>
    `
    )
    .join("");

  document.getElementById("productsList").innerHTML = products
    .map(
      (p) => `
      <div class="p-3 rounded-xl border border-[#ebe1d1] bg-[#faf6f0] space-y-1">
        <div class="flex items-center justify-between">
          <div class="font-bold text-sm text-[#261c15]">${esc(p.name)} ${p.is_flagship ? '<span class="ml-1 px-2 py-0.5 rounded-full bg-[#b57c29] text-white text-[10px]">Chủ lực</span>' : ""}</div>
          <span class="text-xs font-semibold text-[#936119]">${esc(p.price_range)}</span>
        </div>
        <div class="text-xs text-[#665649]">${(p.selling_points || []).map((s) => `• ${esc(s)}`).join("<br/>")}</div>
        ${p.usage_notes ? `<div class="text-[11px] text-[#706053] italic">Cách dùng: ${esc(p.usage_notes)}</div>` : ""}
      </div>
    `
    )
    .join("");

  document.getElementById("policyRulesList").innerHTML = rules
    .map(
      (r) => `
      <div class="p-2.5 rounded-xl border border-[#ebe1d1] bg-white text-xs space-y-0.5">
        <div class="flex items-center justify-between">
          <span class="font-semibold ${r.severity === "block" ? "text-red-700" : "text-amber-700"}">
            ${r.severity === "block" ? "🔴 CHẶN" : "🟡 CẢNH BÁO"} · ${esc(r.rule_type)}
          </span>
          <button onclick="deleteRule('${r.id}')" class="text-red-400 hover:text-red-600 text-[11px]">Xóa</button>
        </div>
        <div class="font-mono text-[11px] text-[#261c15] bg-[#faf6f0] px-2 py-0.5 rounded">${esc(r.pattern)}</div>
        <div class="text-[#665649]">${esc(r.reason)}</div>
        ${r.safe_alternative ? `<div class="text-emerald-700">→ Thay bằng: ${esc(r.safe_alternative)}</div>` : ""}
      </div>
    `
    )
    .join("");
}

window.deleteVoice = async function (id) {
  await api(`/api/voices/${id}`, { method: "DELETE" });
  toast("Đã xóa mẫu văn phong.");
  await loadAll();
};

window.deleteRule = async function (id) {
  await api(`/api/policy/rules/${id}`, { method: "DELETE" });
  toast("Đã xóa quy tắc kiểm duyệt.");
  await loadAll();
};

// ---------------------------------------------------------------------------
// TAB 5: Insights & Meta Settings
// ---------------------------------------------------------------------------

async function loadInsights() {
  const { page } = state.bootstrap;
  document.getElementById("setPageId").value = page.fb_page_id || "";
  document.getElementById("setPageName").value = page.page_name || "";
  document.getElementById("tokenMaskedHint").textContent = `Token hiện tại: ${page.access_token_masked}`;
  document.getElementById("setPostsPerWeek").value = page.posts_per_week || 4;
  document.getElementById("setJitter").value = page.schedule_jitter_minutes ?? 8;
  document.getElementById("setTimeSlots").value = (page.preferred_time_slots || []).join(", ");
  document.getElementById("setAutoComment").checked = !!page.auto_first_comment;
  document.getElementById("setDryRun").checked = !!page.dry_run_mode;

  // Google Drive settings
  document.getElementById("setGdriveFolder").value = page.gdrive_folder_id || "";
  document.getElementById("gdriveKeyHint").textContent = page.has_gdrive_api_key
    ? "✅ Đã lưu API Key (mã hóa)"
    : "Chưa nhập API Key";
  document.getElementById("gdriveSaHint").textContent = page.has_gdrive_service_account
    ? "✅ Đã lưu Service Account JSON (sao lưu 2 chiều)"
    : "Chưa nhập (tùy chọn)";
  document.getElementById("setGdriveAutoBackup").checked = !!page.gdrive_auto_backup;

  // Gmail SMTP settings
  document.getElementById("setSmtpUser").value = page.smtp_user || "";
  document.getElementById("smtpPassHint").textContent = page.has_smtp_password
    ? "✅ Đã lưu App Password Gmail (mã hóa)"
    : "Chưa nhập App Password 16 ký tự";
  document.getElementById("setNotifyEmail").value = page.notify_email_to || page.smtp_user || "";
  document.getElementById("setEmailEnabled").checked = !!page.email_notifications_enabled;

  const data = await api("/api/insights/summary");
  const k = data.kpis;
  document.getElementById("insightsKpis").innerHTML = `
    <div class="card-warm p-4"><div class="text-xs text-[#706053]">Bài đã đăng</div><div class="text-2xl font-bold mt-1">${k.published_count}</div></div>
    <div class="card-warm p-4"><div class="text-xs text-[#706053]">Tổng lượt tiếp cận (Reach)</div><div class="text-2xl font-bold mt-1 text-[#936119]">${k.total_reach.toLocaleString("vi-VN")}</div></div>
    <div class="card-warm p-4"><div class="text-xs text-[#706053]">Tổng tương tác</div><div class="text-2xl font-bold mt-1">${k.total_interactions.toLocaleString("vi-VN")}</div></div>
    <div class="card-warm p-4"><div class="text-xs text-[#706053]">Tỷ lệ tương tác TB</div><div class="text-2xl font-bold mt-1 text-emerald-700">${(k.avg_engagement_rate * 100).toFixed(1)}%</div></div>
  `;

  document.getElementById("insightsPostsList").innerHTML = data.posts.length
    ? data.posts
        .map((p) => {
          const ins = p.latest_insight;
          const labelBadge =
            ins?.performance_label === "win"
              ? `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">🏆 WIN</span>`
              : ins?.performance_label === "flop"
              ? `<span class="px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-bold">📉 FLOP</span>`
              : `<span class="px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 text-[10px]">Ổn định</span>`;

          return `
            <div class="p-3 rounded-xl border border-[#ebe1d1] bg-[#faf6f0] space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <div class="font-semibold text-xs text-[#261c15]">${esc(p.topic)}</div>
                ${labelBadge}
              </div>
              ${
                ins
                  ? `<div class="text-[11px] text-[#665649]">Reach: <b>${ins.reach}</b> · 👍 ${ins.reactions_total} · 💬 ${ins.comments_count} · ↗️ ${ins.shares_count}</div>`
                  : `<div class="text-[11px] text-[#706053] italic">Chưa có dữ liệu Insights — bấm Đồng bộ ở góc trên.</div>`
              }
              <div class="flex gap-2 pt-1">
                <button onclick="promoteVoice('${p.id}')" class="text-[11px] font-semibold text-[#936119] hover:underline">⭐ Thêm vào Kho văn phong để AI học</button>
              </div>
            </div>
          `;
        })
        .join("")
    : `<div class="text-xs text-[#706053]">Chưa có bài viết đã đăng.</div>`;

  document.getElementById("jobLogsList").innerHTML = data.logs.length
    ? data.logs
        .map(
          (l) => `
          <div class="flex items-center justify-between p-2 rounded-lg bg-[#faf6f0] border border-[#f0e7d8]">
            <span><b>${esc(l.action)}</b> · ${esc(l.topic || l.post_id.slice(0, 8))}</span>
            <span class="${l.status === "success" ? "text-emerald-700" : "text-red-600"} font-semibold">${esc(l.status)} (${l.http_status || "-"})</span>
          </div>`
        )
        .join("")
    : `<div class="text-[#706053]">Chưa có nhật ký chạy job.</div>`;
}

window.promoteVoice = async function (postId) {
  await api(`/api/posts/${postId}/promote-voice`, { method: "POST" });
  toast("⭐ Đã lưu bài thắng vào Kho văn phong để AI học theo!");
  await loadAll();
};

function populateModals() {
  const { pillars, products } = state.bootstrap;
  document.getElementById("genPillar").innerHTML = pillars
    .map((p) => `<option value="${esc(p.slug)}">${esc(p.name)} (${p.weight_percent}%)</option>`)
    .join("");
  document.getElementById("genProduct").innerHTML = products
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
    .join("");
  document.getElementById("mediaProductCode").innerHTML =
    `<option value="">-- Tự nhận diện / Chung --</option>` +
    products.map((p) => `<option value="${esc(p.code)}">${esc(p.name)}</option>`).join("");
}

// ---------------------------------------------------------------------------
// Event Listeners
// ---------------------------------------------------------------------------

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const tab = btn.dataset.tab;
    state.activeTab = tab;
    document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    document.getElementById(`tab-${tab}`).classList.remove("hidden");
    if (tab === "insights") await loadInsights();
  });
});

document.querySelectorAll(".cal-filter").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.calendarFilter = btn.dataset.status;
    document.querySelectorAll(".cal-filter").forEach((b) => {
      b.className = "cal-filter px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-[#e5d9c6]";
    });
    btn.className = "cal-filter px-3 py-1.5 rounded-lg text-xs font-medium bg-[#261c15] text-white";
    renderCalendar();
  });
});

document.getElementById("btnWeeklyBatch").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const count = state.bootstrap?.page?.posts_per_week || 4;
  btn.disabled = true;
  btn.textContent = `⏳ Đang soạn ${count} bài tuần tới...`;
  try {
    await api("/api/posts/weekly-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: Math.min(7, Math.max(1, count)) }),
    });
    toast(`✨ Đã soạn xong ${count} bài theo đúng trụ cột Yến sào & gửi thông báo!`);
    await loadAll();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = `✨ Tự soạn lịch ${count} bài tuần tới`;
  }
});

// Notification Bell Modal
const notifModal = document.getElementById("notifModal");
document.getElementById("btnNotifBell").addEventListener("click", () => {
  renderNotificationsModal();
  notifModal.classList.remove("hidden");
  notifModal.classList.add("flex");
});
document.getElementById("btnCloseNotifModal").addEventListener("click", () => {
  notifModal.classList.add("hidden");
  notifModal.classList.remove("flex");
});
document.getElementById("btnMarkAllRead").addEventListener("click", async () => {
  await api("/api/notifications/read", { method: "POST" });
  toast("Đã đánh dấu tất cả thông báo là đã đọc.");
  await loadAll();
});

// Google Drive Quick Sync inside Media Hub
document.getElementById("btnGoDriveSettings").addEventListener("click", () => {
  document.querySelector('[data-tab="insights"]').click();
});
document.getElementById("btnSyncGdrive").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "⏳ Đang kéo ảnh Drive...";
  try {
    const res = await api("/api/media/sync-gdrive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        folder_id_or_url: document.getElementById("driveSyncFolderInput").value.trim() || null,
        source_type: document.getElementById("driveSyncSourceType").value,
        add_watermark: document.getElementById("mediaWatermark").checked,
      }),
    });
    toast(res.message);
    await loadAll();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "☁️ Đồng bộ từ Drive";
  }
});

// Single draft modal
const singleModal = document.getElementById("singleDraftModal");
document.getElementById("btnOpenSingleModal").addEventListener("click", () => {
  singleModal.classList.remove("hidden");
  singleModal.classList.add("flex");
});
["btnCloseSingleModal", "btnCancelSingleModal"].forEach((id) =>
  document.getElementById(id).addEventListener("click", () => {
    singleModal.classList.add("hidden");
    singleModal.classList.remove("flex");
  })
);
document.getElementById("singleDraftForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btnSubmitSingleDraft");
  btn.disabled = true;
  btn.textContent = "⏳ Đang viết bài...";
  try {
    await api("/api/posts/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pillar_slug: document.getElementById("genPillar").value,
        product_id: document.getElementById("genProduct").value,
        custom_topic: document.getElementById("genTopic").value.trim() || null,
        extra_notes: document.getElementById("genNotes").value.trim() || null,
      }),
    });
    singleModal.classList.add("hidden");
    singleModal.classList.remove("flex");
    document.getElementById("genTopic").value = "";
    document.getElementById("genNotes").value = "";
    toast("✨ Đã soạn bài mới & đưa vào Hàng chờ duyệt!");
    await loadAll();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Soạn bài & Đưa vào Hàng chờ duyệt";
  }
});

// Media picker modal
const pickerModal = document.getElementById("mediaPickerModal");
["btnCloseMediaPicker", "btnCancelMediaPicker"].forEach((id) =>
  document.getElementById(id).addEventListener("click", () => {
    pickerModal.classList.add("hidden");
    pickerModal.classList.remove("flex");
  })
);
document.getElementById("btnConfirmMediaPicker").addEventListener("click", async () => {
  if (!state.pickerPostId) return;
  await api(`/api/posts/${state.pickerPostId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ media_ids: Array.from(state.pickerSelectedIds) }),
  });
  pickerModal.classList.add("hidden");
  pickerModal.classList.remove("flex");
  toast("Đã cập nhật ảnh đính kèm cho bài viết.");
  await loadAll();
});

// Media Upload
document.getElementById("mediaUploadForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const files = document.getElementById("mediaFilesInput").files;
  if (!files.length) return;
  const btn = document.getElementById("btnUploadMedia");
  btn.disabled = true;
  btn.textContent = "⏳ Đang xử lý 4:5...";
  let uploaded = 0;
  let dupes = 0;
  try {
    for (const file of files) {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("source_type", document.getElementById("mediaSourceType").value);
      fd.append("product_codes", document.getElementById("mediaProductCode").value);
      fd.append("tags", document.getElementById("mediaTagsInput").value);
      fd.append("add_watermark", document.getElementById("mediaWatermark").checked ? "true" : "false");
      const res = await api("/api/media/upload", { method: "POST", body: fd });
      if (res.duplicate) dupes++;
      else uploaded++;
    }
    document.getElementById("mediaFilesInput").value = "";
    toast(`Đã tải ${uploaded} ảnh chuẩn 4:5${dupes ? ` (bỏ qua ${dupes} ảnh trùng)` : ""}!`);
    await loadAll();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "⬆️ Tải lên & Xử lý 4:5";
  }
});

// Save Brand Brain
document.getElementById("btnSaveBrand").addEventListener("click", async () => {
  const splitLines = (id) =>
    document
      .getElementById(id)
      .value.split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  await api("/api/brand", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      brand_name: document.getElementById("bfBrandName").value,
      emoji_policy: document.getElementById("bfEmojiPolicy").value,
      self_pronouns: document.getElementById("bfSelfPronouns").value,
      customer_pronouns: document.getElementById("bfCustPronouns").value,
      target_audience: document.getElementById("bfAudience").value,
      voice_description: document.getElementById("bfVoiceDesc").value,
      preferred_phrases: splitLines("bfPreferred"),
      banned_ai_phrases: splitLines("bfBanned"),
      default_first_comment_template: document.getElementById("bfFirstComment").value,
    }),
  });
  toast("💾 Đã lưu Hồ sơ Giọng văn!");
  await loadAll();
});

// Add Voice Sample
document.getElementById("voiceSampleForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  await api("/api/voices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: document.getElementById("vsTitle").value,
      pillar_hint: document.getElementById("vsPillar").value,
      content: document.getElementById("vsContent").value,
      source_type: "manual_note",
    }),
  });
  document.getElementById("vsTitle").value = "";
  document.getElementById("vsContent").value = "";
  toast("✨ Đã thêm mẫu văn phong thật cho AI học!");
  await loadAll();
});

// Policy Quick Tester
document.getElementById("btnTestPolicy").addEventListener("click", async () => {
  const caption = document.getElementById("policyTestInput").value;
  const res = await api("/api/policy/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ caption }),
  });
  const out = document.getElementById("policyTestResult");
  if (!res.findings.length) {
    out.innerHTML = `<div class="p-2 rounded bg-emerald-50 text-emerald-800">🟢 Hoàn toàn an toàn! Độ tự nhiên: <b>${res.naturalness_score}/100</b></div>`;
  } else {
    out.innerHTML = `<div class="p-2 rounded bg-red-50 text-red-800 space-y-1">
      <div><b>Trạng thái: ${res.policy_status.toUpperCase()}</b> · Độ tự nhiên: ${res.naturalness_score}/100</div>
      ${res.findings.map((f) => `<div>• <b>${esc(f.matched_text)}</b>: ${esc(f.reason)}</div>`).join("")}
    </div>`;
  }
});

async function saveAllSettingsInternal() {
  const slots = document
    .getElementById("setTimeSlots")
    .value.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const rawSa = document.getElementById("setGdriveSaJson").value.trim();
  const saToSend = rawSa && rawSa.startsWith("{") ? rawSa : null;
  if (rawSa && !rawSa.startsWith("{")) {
    throw new Error("Ô Service Account JSON không hợp lệ (hãy để trống nếu bạn đang dùng Google Drive API Key).");
  }

  await api("/api/settings/page", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fb_page_id: document.getElementById("setPageId").value,
      page_name: document.getElementById("setPageName").value,
      access_token: document.getElementById("setPageToken").value.trim() || null,
      posts_per_week: parseInt(document.getElementById("setPostsPerWeek").value, 10) || 4,
      schedule_jitter_minutes: parseInt(document.getElementById("setJitter").value, 10) || 8,
      preferred_time_slots: slots.length ? slots : ["11:30", "20:15"],
      auto_first_comment: document.getElementById("setAutoComment").checked,
      dry_run_mode: document.getElementById("setDryRun").checked,
      gdrive_folder_id: document.getElementById("setGdriveFolder").value.trim(),
      gdrive_api_key: document.getElementById("setGdriveApiKey").value.trim() || null,
      gdrive_service_account_json: saToSend,
      gdrive_auto_backup: document.getElementById("setGdriveAutoBackup").checked,
      smtp_user: document.getElementById("setSmtpUser").value.trim(),
      smtp_password: document.getElementById("setSmtpPass").value.trim() || null,
      notify_email_to: document.getElementById("setNotifyEmail").value.trim(),
      email_notifications_enabled: document.getElementById("setEmailEnabled").checked,
    }),
  });
  document.getElementById("setPageToken").value = "";
  document.getElementById("setGdriveApiKey").value = "";
  document.getElementById("setGdriveSaJson").value = "";
  document.getElementById("setSmtpPass").value = "";
  await loadAll();
  await loadInsights();
}

// Save Settings
document.getElementById("btnSaveSettings").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const statusEl = document.getElementById("settingsSaveStatus");
  btn.disabled = true;
  btn.textContent = "⏳ Đang lưu...";
  statusEl.classList.add("hidden");
  try {
    await saveAllSettingsInternal();
    statusEl.textContent = "✅ Đã lưu thành công vào Database!";
    statusEl.className = "text-xs px-3 py-2 rounded-xl font-medium bg-emerald-50 text-emerald-800 border border-emerald-200";
    statusEl.classList.remove("hidden");
    toast("💾 Đã lưu cấu hình Meta, Google Drive & Gmail!");
  } catch (err) {
    statusEl.textContent = `❌ Lưu thất bại: ${err.message}`;
    statusEl.className = "text-xs px-3 py-2 rounded-xl font-medium bg-red-50 text-red-700 border border-red-200";
    statusEl.classList.remove("hidden");
    toast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 Lưu toàn bộ Cài đặt";
  }
});

document.getElementById("btnTestMeta").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const box = document.getElementById("metaTestResult");
  btn.disabled = true;
  box.classList.remove("hidden");
  box.className = "text-xs p-3 rounded-xl bg-gray-50 text-gray-700 border border-gray-200";
  box.textContent = "⏳ Đang lưu & kiểm tra kết nối Facebook Page...";
  try {
    await saveAllSettingsInternal();
    const res = await api("/api/settings/test-meta", { method: "POST" });
    box.className = `text-xs p-3 rounded-xl ${res.connected ? "bg-emerald-50 text-emerald-800 border border-emerald-200" : "bg-amber-50 text-amber-800 border border-amber-200"}`;
    box.textContent = res.message;
  } catch (err) {
    box.className = "text-xs p-3 rounded-xl bg-red-50 text-red-700 border border-red-200";
    box.textContent = `❌ Lỗi: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btnTestGdrive").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const box = document.getElementById("gdriveTestResult");
  btn.disabled = true;
  box.classList.remove("hidden");
  box.className = "text-xs p-3 rounded-xl bg-gray-50 text-gray-700 border border-gray-200";
  box.textContent = "⏳ Đang lưu & kiểm tra kết nối Google Drive...";
  try {
    await saveAllSettingsInternal();
    const res = await api("/api/settings/test-gdrive", { method: "POST" });
    box.className = `text-xs p-3 rounded-xl ${res.connected ? "bg-emerald-50 text-emerald-800 border border-emerald-200" : "bg-amber-50 text-amber-800 border border-amber-200"}`;
    box.textContent = res.message;
  } catch (err) {
    box.className = "text-xs p-3 rounded-xl bg-red-50 text-red-700 border border-red-200";
    box.textContent = `❌ Lỗi: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btnTestEmail").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const box = document.getElementById("emailTestResult");
  btn.disabled = true;
  box.classList.remove("hidden");
  box.className = "text-xs p-3 rounded-xl bg-gray-50 text-gray-700 border border-gray-200";
  box.textContent = "⏳ Đang lưu & gửi Email thử nghiệm...";
  try {
    await saveAllSettingsInternal();
    const res = await api("/api/settings/test-email", { method: "POST" });
    box.className = `text-xs p-3 rounded-xl ${res.ok ? "bg-emerald-50 text-emerald-800 border border-emerald-200" : "bg-red-50 text-red-700 border border-red-200"}`;
    box.textContent = res.message;
  } catch (err) {
    box.className = "text-xs p-3 rounded-xl bg-red-50 text-red-700 border border-red-200";
    box.textContent = `❌ Lỗi: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btnSyncInsights").addEventListener("click", async () => {
  const res = await api("/api/insights/sync", { method: "POST" });
  toast(`🔄 Đã đồng bộ Insights cho ${res.synced_posts} bài viết.`);
  await loadInsights();
});

// Login / Logout handlers
document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("loginError");
  errEl.classList.add("hidden");
  try {
    await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: document.getElementById("loginUsername").value,
        password: document.getElementById("loginPassword").value,
      }),
    });
    document.getElementById("loginPassword").value = "";
    hideLoginOverlay();
    toast("🔐 Đăng nhập thành công!");
    await loadAll();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  }
});

document.getElementById("btnLogout").addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST" });
  showLoginOverlay();
  toast("Đã đăng xuất an toàn.");
});

async function initApp() {
  try {
    const auth = await api("/api/auth/status");
    if (auth.auth_enabled && !auth.authenticated) {
      showLoginOverlay();
      return;
    }
    hideLoginOverlay();
    await loadAll();
  } catch (err) {
    toast(`Lỗi khởi động: ${err.message}`, "error");
  }
}

initApp();
