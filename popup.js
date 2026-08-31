// ポップアップ: 設定の読み書き、モード切り替え、各アクション。

const DEFAULTS = {
  mode: "site",
  enabled: true,
  minTabs: 1,
  collapseNew: false,
  filterMode: "blacklist",
  ignoreDomains: [],
  allowDomains: [],
};

const MODE_DESC = {
  site: "同じサイト(ドメイン)のタブを1つのグループにまとめます。YouTubeのタブはYouTubeグループへ。",
  session:
    "検索(Google等)の結果から開いたページを、その検索ごとに自動でまとめます。検索を繰り返しても入り乱れません。",
  manual:
    "自動ではまとめません。下のボタン(またはショートカット)で「新しいグループ付きの新規タブ」を開き、そこから開いたタブがそのグループにまとまります。",
};

const els = {
  modes: Array.from(document.querySelectorAll(".mode")),
  modeDesc: document.getElementById("modeDesc"),
  autoOnly: document.querySelector(".auto-only"),
  siteOnly: document.querySelector(".site-only"),
  newGroupBtn: document.getElementById("newGroupBtn"),
  shortcut: document.getElementById("shortcut"),
  editShortcut: document.getElementById("editShortcut"),
  enabled: document.getElementById("enabled"),
  collapseNew: document.getElementById("collapseNew"),
  minTabs: document.getElementById("minTabs"),
  ignoreDomains: document.getElementById("ignoreDomains"),
  allowDomains: document.getElementById("allowDomains"),
  subtabs: Array.from(document.querySelectorAll(".subtab")),
  filterPanes: Array.from(document.querySelectorAll(".filter-pane")),
  groupNow: document.getElementById("groupNow"),
  status: document.getElementById("status"),
};

let currentMode = "site";
let currentFilter = "blacklist";

function flash(message) {
  els.status.textContent = message;
  clearTimeout(flash._t);
  flash._t = setTimeout(() => (els.status.textContent = ""), 2000);
}

function applyMode(mode) {
  currentMode = mode;
  els.modes.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  els.modeDesc.textContent = MODE_DESC[mode];
  els.autoOnly.classList.toggle("hidden", mode === "manual");
  els.siteOnly.classList.toggle("hidden", mode !== "site");
  els.groupNow.disabled = mode !== "site";
  els.groupNow.textContent =
    mode === "site" ? "今すぐ全タブをサイト別に整理" : "今すぐ整理(サイト別モード用)";
}

function applyFilter(filter) {
  currentFilter = filter;
  els.subtabs.forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));
  els.filterPanes.forEach((p) => (p.hidden = p.dataset.filterPane !== filter));
}

async function showShortcut() {
  try {
    const cmds = await chrome.commands.getAll();
    const c = cmds.find((x) => x.name === "open-tab-in-new-group");
    els.shortcut.textContent = c && c.shortcut ? c.shortcut : "未設定";
  } catch {
    els.shortcut.textContent = "未設定";
  }
}

async function load() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  applyMode(s.mode || "site");
  applyFilter(s.filterMode || "blacklist");
  els.enabled.checked = s.enabled;
  els.collapseNew.checked = s.collapseNew;
  els.minTabs.value = s.minTabs;
  els.ignoreDomains.value = (s.ignoreDomains || []).join("\n");
  els.allowDomains.value = (s.allowDomains || []).join("\n");
  showShortcut();
}

function parseDomains(text) {
  return text
    .split("\n")
    .map((line) => line.trim().toLowerCase().replace(/^www\./, ""))
    .filter(Boolean);
}

async function save() {
  let minTabs = parseInt(els.minTabs.value, 10);
  if (!Number.isFinite(minTabs) || minTabs < 1) minTabs = 1;
  if (minTabs > 20) minTabs = 20;
  els.minTabs.value = minTabs;

  await chrome.storage.sync.set({
    mode: currentMode,
    enabled: els.enabled.checked,
    collapseNew: els.collapseNew.checked,
    minTabs,
    filterMode: currentFilter,
    ignoreDomains: parseDomains(els.ignoreDomains.value),
    allowDomains: parseDomains(els.allowDomains.value),
  });
  flash("保存しました");
}

els.modes.forEach((btn) =>
  btn.addEventListener("click", () => {
    applyMode(btn.dataset.mode);
    save();
  })
);
els.subtabs.forEach((btn) =>
  btn.addEventListener("click", () => {
    applyFilter(btn.dataset.filter);
    save();
  })
);
els.enabled.addEventListener("change", save);
els.collapseNew.addEventListener("change", save);
els.minTabs.addEventListener("change", save);
els.ignoreDomains.addEventListener("change", save);
els.allowDomains.addEventListener("change", save);

els.newGroupBtn.addEventListener("click", async () => {
  try {
    await chrome.runtime.sendMessage({ type: "newGroupTab" });
    window.close();
  } catch {
    flash("エラーが発生しました");
  }
});

els.editShortcut.addEventListener("click", (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  window.close();
});

els.groupNow.addEventListener("click", async () => {
  if (els.groupNow.disabled) return;
  await save();
  els.groupNow.disabled = true;
  flash("整理中…");
  try {
    await chrome.runtime.sendMessage({ type: "groupAll" });
    flash("整理しました");
  } catch {
    flash("エラーが発生しました");
  } finally {
    els.groupNow.disabled = currentMode !== "site";
  }
});

load();
