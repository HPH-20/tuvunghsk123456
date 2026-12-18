const STORAGE_PROGRESS_KEY = "hsk_studio_progress_v2";
const STORAGE_MAPPING_KEY = "hsk_studio_mapping_v2";

const CANONICAL_FIELDS = [
  { key: "hanzi", label: "Chữ Hán (hanzi)", hints: ["hanzi", "word", "simplified", "chinese", "từ vựng", "chữ hán", "vocab", "term"] },
  { key: "pinyin", label: "Pinyin", hints: ["pinyin", "pronunciation", "phiên âm", "ipa"] },
  { key: "meaning", label: "Nghĩa tiếng Việt", hints: ["meaning", "vietnamese", "definition", "nghĩa", "giải nghĩa", "translation"] },
  { key: "level", label: "Cấp HSK (1-6)", hints: ["level", "hsk", "cấp", "grade", "_sheet"] },
  { key: "pos", label: "Từ loại", hints: ["pos", "part_of_speech", "từ loại", "type"] },
  { key: "radical", label: "Bộ thủ / Gốc từ", hints: ["radical", "root", "bộ thủ", "gốc từ"] },
  { key: "example", label: "Câu ví dụ", hints: ["example", "sentence", "ví dụ", "context"] },
  { key: "topic", label: "Chủ đề / Sheet", hints: ["topic", "category", "chủ đề", "_sheet"] }
];

const state = {
  rawRows: [],
  detectedKeys: [],
  mapping: loadJson(STORAGE_MAPPING_KEY, {}),
  words: [],
  progress: loadJson(STORAGE_PROGRESS_KEY, {}),
  level: "ALL",
  topic: "ALL",
  status: "ALL",
  search: "",
  hidePinyin: false,
  selectedId: null,
  srsMode: "DUE",
  srsQueue: [],
  srsIndex: 0,
  srsRevealed: false,
  clozeList: [],
  clozeIndex: 0
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveProgress() {
  localStorage.setItem(STORAGE_PROGRESS_KEY, JSON.stringify(state.progress));
}

function guessMapping(keys) {
  const lowerMap = new Map(keys.map(k => [k.toLowerCase().trim(), k]));
  const map = {};
  for (const field of CANONICAL_FIELDS) {
    let found = "";
    for (const hint of field.hints) {
      if (lowerMap.has(hint)) {
        found = lowerMap.get(hint);
        break;
      }
      const partial = keys.find(k => k.toLowerCase().includes(hint));
      if (partial) {
        found = partial;
        break;
      }
    }
    map[field.key] = found;
  }
  return map;
}

function parseLevel(val, sheetName) {
  const combined = `${val ?? ""} ${sheetName ?? ""}`;
  const match = combined.match(/[1-6]/);
  return match ? Number(match[0]) : 0;
}

function normalizeRows(rows) {
  const keys = Array.from(new Set(rows.flatMap(r => Object.keys(r || {}))));
  state.detectedKeys = keys;

  const auto = guessMapping(keys);
  state.mapping = { ...auto, ...state.mapping };
  keys.forEach(k => {
    if (Object.values(state.mapping).includes(k)) return;
  });

  const normalized = rows
    .map((row, idx) => {
      const getField = (key) => {
        const col = state.mapping[key];
        if (col && row[col] !== undefined && row[col] !== null && String(row[col]).trim() !== "") {
          return String(row[col]).trim();
        }
        return "";
      };
      const sheet = String(row._sheet || "").trim();
      const hanzi = getField("hanzi") || String(Object.values(row).find(v => /[\u4e00-\u9fff]/.test(String(v || ""))) || "").trim();
      const pinyin = getField("pinyin");
      const meaning = getField("meaning");
      const level = parseLevel(getField("level"), sheet);
      const pos = getField("pos");
      const radical = getField("radical") || (hanzi ? hanzi[0] : "");
      const example = getField("example");
      const topic = getField("topic") || sheet || (level ? `HSK ${level}` : "Chung");
      const id = `${level}_${hanzi || idx}_${idx}`;

      return { id, hanzi, pinyin, meaning, level, pos, radical, example, topic };
    })
    .filter(w => w.hanzi || w.meaning);

  state.words = normalized;
  renderMappingUI();
  populateTopics();
  buildClozeDeck();
  if (!state.selectedId && state.words.length) state.selectedId = state.words[0].id;
  buildSrsQueue();
  renderAll();
}

function getCardProgress(id) {
  if (!state.progress[id]) {
    state.progress[id] = { reps: 0, interval: 0, ease: 2.5, due: 0, lapses: 0 };
  }
  return state.progress[id];
}

function isDue(id) {
  const p = state.progress[id];
  return !p || (p.due || 0) <= Date.now();
}

function isLeech(id) {
  const p = state.progress[id];
  return Boolean(p && p.lapses >= 2);
}

function isMastered(id) {
  const p = state.progress[id];
  return Boolean(p && p.interval >= 21);
}

function reviewCard(id, quality) {
  const p = getCardProgress(id);
  const dayMs = 86400000;

  if (quality < 3) {
    p.reps = 0;
    p.interval = 0;
    p.lapses = (p.lapses || 0) + 1;
    p.due = Date.now() + 10 * 60 * 1000; // ôn lại sau 10 phút
  } else {
    if (p.reps === 0) p.interval = 1;
    else if (p.reps === 1) p.interval = 6;
    else p.interval = Math.round(p.interval * p.ease);
    if (quality === 3) p.interval = Math.max(1, Math.round(p.interval * 0.7));
    if (quality === 5) p.interval = Math.round(p.interval * 1.3);
    p.reps += 1;
    p.due = Date.now() + p.interval * dayMs;
  }

  p.ease = Math.max(1.3, +(p.ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))).toFixed(2));
  saveProgress();
}

function getFilteredWords() {
  const q = state.search.trim().toLowerCase();
  return state.words.filter(w => {
    if (state.level !== "ALL" && w.level !== Number(state.level)) return false;
    if (state.topic !== "ALL" && w.topic !== state.topic) return false;
    if (state.status === "DUE" && !isDue(w.id)) return false;
    if (state.status === "NEW" && state.progress[w.id]?.reps > 0) return false;
    if (state.status === "LEECH" && !isLeech(w.id)) return false;
    if (state.status === "MASTERED" && !isMastered(w.id)) return false;
    if (!q) return true;
    return [w.hanzi, w.pinyin, w.meaning, w.radical, w.example, w.topic]
      .some(v => String(v || "").toLowerCase().includes(q));
  });
}

function speakChinese(text) {
  if (!text || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "zh-CN";
  utter.rate = 0.92;
  window.speechSynthesis.speak(utter);
}

function renderStats() {
  const total = state.words.length;
  let mastered = 0, due = 0, leech = 0;
  for (const w of state.words) {
    if (isMastered(w.id)) mastered++;
    if (isDue(w.id)) due++;
    if (isLeech(w.id)) leech++;
  }
  document.getElementById("statTotal").textContent = total;
  document.getElementById("statMastered").textContent = mastered;
  document.getElementById("statDue").textContent = due;
  document.getElementById("statLeech").textContent = leech;
}

function renderExplore() {
  const listEl = document.getElementById("wordList");
  listEl.classList.toggle("hide-pinyin", state.hidePinyin);
  const filtered = getFilteredWords().slice(0, 250);

  if (!filtered.length) {
    listEl.innerHTML = `<div class="panel-box muted">Không tìm thấy từ phù hợp với bộ lọc hiện tại.</div>`;
    return;
  }

  listEl.innerHTML = filtered.map(w => `
    <div class="word-item ${w.id === state.selectedId ? "active" : ""}" data-id="${w.id}">
      <div>
        <span class="word-hanzi">${escapeHtml(w.hanzi || "—")}</span>
        <span class="word-pinyin">${escapeHtml(w.pinyin || "")}</span>
        <div class="word-meaning">${escapeHtml(w.meaning || "—")}</div>
      </div>
      <span class="badge">${w.level ? `HSK ${w.level}` : escapeHtml(w.topic)}</span>
    </div>
  `).join("");

  listEl.querySelectorAll(".word-item").forEach(el => {
    el.addEventListener("click", () => {
      state.selectedId = el.dataset.id;
      renderExplore();
      renderDetail();
    });
  });
}

function renderDetail() {
  const card = document.getElementById("detailCard");
  const word = state.words.find(w => w.id === state.selectedId);
  if (!word) {
    card.innerHTML = `<p class="muted">Chưa chọn từ nào.</p>`;
    return;
  }

  const charKey = word.hanzi ? word.hanzi[0] : "";
  const family = charKey
    ? state.words.filter(w => w.id !== word.id && w.hanzi.includes(charKey)).slice(0, 12)
    : [];
  const p = getCardProgress(word.id);

  card.innerHTML = `
    <div class="row-between">
      <span class="badge">${word.level ? `HSK ${word.level}` : escapeHtml(word.topic)}</span>
      <button class="btn ghost" id="detailSpeakBtn">🔊 Đọc</button>
    </div>
    <div class="fc-hanzi" style="text-align:left;margin-top:10px">${escapeHtml(word.hanzi)}</div>
    <div class="fc-pinyin" style="text-align:left">${escapeHtml(word.pinyin || "Chưa có pinyin")}</div>
    <p style="font-size:17px;font-weight:600">${escapeHtml(word.meaning || "Chưa có nghĩa")}</p>
    <p class="muted">Từ loại: ${escapeHtml(word.pos || "—")} · Gốc/Bộ gợi ý: ${escapeHtml(word.radical || "—")} · Lần lặp: ${p.reps} · Quên: ${p.lapses}</p>
    ${word.example ? `<div class="panel-box" style="margin-top:12px"><strong>Ví dụ:</strong> ${escapeHtml(word.example)}</div>` : ""}
    <div style="margin-top:16px">
      <strong>Họ từ chứa “${escapeHtml(charKey)}” (${family.length}):</strong>
      <div class="family-tags">
        ${family.map(f => `<button class="family-tag" data-id="${f.id}">${escapeHtml(f.hanzi)} <span class="muted">${escapeHtml(f.pinyin)}</span></button>`).join("") || `<span class="muted">Không có từ liên quan.</span>`}
      </div>
    </div>
  `;

  document.getElementById("detailSpeakBtn")?.addEventListener("click", () => speakChinese(word.hanzi));
  card.querySelectorAll(".family-tag").forEach(btn => {
    btn.addEventListener("click", () => {
      state.selectedId = btn.dataset.id;
      renderExplore();
      renderDetail();
    });
  });
}

function buildSrsQueue(customIds = null) {
  let pool = customIds
    ? state.words.filter(w => customIds.includes(w.id))
    : getFilteredWords();
  if (!pool.length) pool = state.words;

  if (state.srsMode === "DUE") {
    const due = pool.filter(w => isDue(w.id));
    state.srsQueue = (due.length ? due : pool).slice(0, 40);
  } else if (state.srsMode === "LEECH") {
    const leeches = pool.filter(w => isLeech(w.id));
    state.srsQueue = (leeches.length ? leeches : pool).slice(0, 30);
  } else {
    state.srsQueue = [...pool].sort(() => Math.random() - 0.5).slice(0, 30);
  }
  state.srsIndex = 0;
  state.srsRevealed = false;
}

function renderSrs() {
  const card = document.getElementById("flashcard");
  card.classList.toggle("hide-pinyin", state.hidePinyin);
  const total = state.srsQueue.length;
  const word = state.srsQueue[state.srsIndex];
  document.getElementById("srsProgress").textContent = total ? `${state.srsIndex + 1} / ${total}` : "0 / 0";

  if (!word) {
    document.getElementById("fcHanzi").textContent = "✓";
    document.getElementById("fcPinyin").textContent = "Hoàn thành hàng đợi";
    document.getElementById("fcBack").classList.add("hidden");
    return;
  }

  document.getElementById("fcLevel").textContent = word.level ? `HSK ${word.level}` : word.topic;
  document.getElementById("fcMeta").textContent = `Ease ${getCardProgress(word.id).ease} · Quên ${getCardProgress(word.id).lapses}`;
  document.getElementById("fcHanzi").textContent = word.hanzi || "—";
  document.getElementById("fcPinyin").textContent = word.pinyin || "";
  document.getElementById("fcMeaning").textContent = word.meaning || "—";
  document.getElementById("fcExample").textContent = word.example ? `Ví dụ: ${word.example}` : "";
  document.getElementById("fcFamily").textContent = `Gốc/Bộ gợi ý: ${word.radical || "—"}`;
  document.getElementById("fcBack").classList.toggle("hidden", !state.srsRevealed);
}

function buildClozeDeck() {
  const candidates = state.words.filter(w => w.hanzi && w.hanzi.length >= 1 && w.meaning);
  state.clozeList = [...candidates].sort(() => Math.random() - 0.5).slice(0, 100);
  state.clozeIndex = 0;
}

function renderCloze() {
  const item = state.clozeList[state.clozeIndex];
  const fb = document.getElementById("clozeFeedback");
  fb.textContent = "";
  document.getElementById("clozeInput").value = "";

  if (!item) {
    document.getElementById("clozeSentence").textContent = "Chưa đủ dữ liệu để tạo bài điền từ.";
    return;
  }

  const baseSentence = item.example || `今天我们要学习“${item.hanzi}”这个词。`;
  const masked = baseSentence.includes(item.hanzi)
    ? baseSentence.replace(item.hanzi, "【 ____ 】")
    : `【 ____ 】（${item.meaning}）`;

  document.getElementById("clozeBadge").textContent = `${item.level ? `HSK ${item.level}` : item.topic} · Câu ${state.clozeIndex + 1}`;
  document.getElementById("clozeSentence").textContent = masked;
  document.getElementById("clozeHint").textContent = `Gợi ý nghĩa: ${item.meaning} · Độ dài: ${item.hanzi.length} chữ`;
}

function renderMappingUI() {
  const grid = document.getElementById("mappingGrid");
  document.getElementById("detectedKeysInfo").textContent =
    `Phát hiện ${state.detectedKeys.length} cột: ${state.detectedKeys.slice(0, 12).join(", ")}${state.detectedKeys.length > 12 ? "..." : ""}`;

  grid.innerHTML = CANONICAL_FIELDS.map(f => `
    <label class="field">
      <span>${f.label}</span>
      <select data-map-key="${f.key}">
        <option value="">(Tự động / Bỏ qua)</option>
        ${state.detectedKeys.map(k => `<option value="${escapeHtml(k)}" ${state.mapping[f.key] === k ? "selected" : ""}>${escapeHtml(k)}</option>`).join("")}
      </select>
    </label>
  `).join("");
}

function populateTopics() {
  const select = document.getElementById("topicSelect");
  const topics = Array.from(new Set(state.words.map(w => w.topic).filter(Boolean)));
  select.innerHTML = `<option value="ALL">Tất cả nguồn / Sheet</option>` +
    topics.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderAll() {
  renderStats();
  renderExplore();
  renderDetail();
  renderSrs();
  renderCloze();
}

async function loadRemoteJson() {
  try {
    const res = await fetch(`./hsk-data.json?t=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.rawRows = Array.isArray(data) ? data : (data.items || data.data || []);
    normalizeRows(state.rawRows);
  } catch (err) {
    document.getElementById("wordList").innerHTML =
      `<div class="panel-box">Không tải được <code>hsk-data.json</code> (${escapeHtml(err.message)}). Bạn có thể nạp file JSON cục bộ ở tab <strong>Nạp & Ánh xạ dữ liệu</strong>.</div>`;
  }
}

function bindEvents() {
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  document.querySelectorAll("#levelGroup .chip").forEach(chip => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#levelGroup .chip").forEach(c => c.classList.remove("active"));
      chip.classList.add("active");
      state.level = chip.dataset.level;
      renderExplore();
    });
  });

  document.getElementById("topicSelect").addEventListener("change", e => { state.topic = e.target.value; renderExplore(); });
  document.getElementById("statusFilter").addEventListener("change", e => { state.status = e.target.value; renderExplore(); });
  document.getElementById("searchInput").addEventListener("input", e => { state.search = e.target.value; renderExplore(); });

  document.getElementById("togglePinyinBtn").addEventListener("click", () => {
    state.hidePinyin = !state.hidePinyin;
    renderExplore();
    renderSrs();
  });

  document.getElementById("startQueueFromFilterBtn").addEventListener("click", () => {
    const ids = getFilteredWords().map(w => w.id);
    buildSrsQueue(ids);
    renderSrs();
    document.querySelector('.tab-btn[data-tab="srs"]').click();
  });

  document.querySelectorAll(".srs-modes .chip").forEach(chip => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".srs-modes .chip").forEach(c => c.classList.remove("active"));
      chip.classList.add("active");
      state.srsMode = chip.dataset.srsMode;
      buildSrsQueue();
      renderSrs();
    });
  });

  document.getElementById("revealBtn").addEventListener("click", () => {
    state.srsRevealed = true;
    renderSrs();
  });
  document.getElementById("speakBtn").addEventListener("click", () => {
    const w = state.srsQueue[state.srsIndex];
    if (w) speakChinese(w.hanzi);
  });

  document.querySelectorAll("#ratingRow .btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const w = state.srsQueue[state.srsIndex];
      if (!w) return;
      reviewCard(w.id, Number(btn.dataset.quality));
      state.srsIndex = (state.srsIndex + 1) % Math.max(1, state.srsQueue.length);
      state.srsRevealed = false;
      renderStats();
      renderSrs();
    });
  });

  document.getElementById("clozeCheckBtn").addEventListener("click", () => {
    const item = state.clozeList[state.clozeIndex];
    if (!item) return;
    const ans = document.getElementById("clozeInput").value.trim().toLowerCase();
    const ok = ans && (ans === item.hanzi.toLowerCase() || (item.pinyin && ans === item.pinyin.toLowerCase()));
    const fb = document.getElementById("clozeFeedback");
    fb.style.color = ok ? "var(--success)" : "var(--danger)";
    fb.textContent = ok
      ? `Chính xác! ${item.hanzi} (${item.pinyin}) — ${item.meaning}`
      : `Đáp án: ${item.hanzi} (${item.pinyin}) — ${item.meaning}`;
  });
  document.getElementById("clozeNextBtn").addEventListener("click", () => {
    state.clozeIndex = (state.clozeIndex + 1) % Math.max(1, state.clozeList.length);
    renderCloze();
  });
  document.getElementById("clozeSpeakBtn").addEventListener("click", () => {
    const item = state.clozeList[state.clozeIndex];
    if (item) speakChinese(item.example || item.hanzi);
  });

  document.getElementById("buildOutlineBtn").addEventListener("click", () => {
    const topic = document.getElementById("outlineTopic").value.trim() || "Chủ đề tự chọn";
    const kws = document.getElementById("outlineKeywords").value
      .split(/[,，\n\s]+/)
      .map(s => s.trim())
      .filter(Boolean);

    const matched = kws.map(k => {
      const hit = state.words.find(w => w.hanzi.includes(k) || w.meaning.toLowerCase().includes(k.toLowerCase()));
      return hit || { hanzi: k, pinyin: "", meaning: "Chưa khớp trong kho" };
    });

    document.getElementById("outlineOutput").innerHTML = `
      <h3>${escapeHtml(topic)}</h3>
      <p><strong>1. Mở bài (15–20s):</strong> Nêu bối cảnh & quan điểm cốt lõi.</p>
      <p><strong>2. Luận điểm & Từ khóa (90s):</strong></p>
      <ul>
        ${matched.map(m => `<li><strong>${escapeHtml(m.hanzi)}</strong> <span class="muted">${escapeHtml(m.pinyin)}</span> — ${escapeHtml(m.meaning)}</li>`).join("") || "<li>Thêm từ khóa để gợi ý.</li>"}
      </ul>
      <p><strong>3. Kết & Phản biện (30s):</strong> Điều kiện áp dụng / ngoại lệ thực tế.</p>
    `;
  });
  document.getElementById("printOutlineBtn").addEventListener("click", () => window.print());

  document.getElementById("reloadJsonBtn").addEventListener("click", loadRemoteJson);
  document.getElementById("localJsonInput").addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const data = JSON.parse(text);
    state.rawRows = Array.isArray(data) ? data : (data.items || data.data || []);
    normalizeRows(state.rawRows);
  });

  document.getElementById("applyMappingBtn").addEventListener("click", () => {
    document.querySelectorAll("#mappingGrid select").forEach(sel => {
      state.mapping[sel.dataset.mapKey] = sel.value;
    });
    localStorage.setItem(STORAGE_MAPPING_KEY, JSON.stringify(state.mapping));
    normalizeRows(state.rawRows);
  });

  document.getElementById("exportProgressBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state.progress, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hsk-progress.json";
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("resetProgressBtn").addEventListener("click", () => {
    state.progress = {};
    saveProgress();
    buildSrsQueue();
    renderAll();
  });
}

bindEvents();
loadRemoteJson();
