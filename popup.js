// ポップアップ: 設定の読み書き、モード切り替え、「今すぐ整理」ボタン。

const DEFAULTS = {
  mode: "site",
  enabled: true,
  minTabs: 1,
  collapseNew: false,
  ignoreDomains: [],
};

const MODE_DESC = {
  site: "同じサイト(ドメイン)のタブを1つのグループにまとめます。YouTubeのタブはYouTubeグループへ。",
  session:
    "検索(Google等)の結果から開いたページを、その検索ごとにまとめます。新しいタブを開くたびに自動で振り分けるので、検索を繰り返しても入り乱れません。",
};

const els = {
  modes: Array.from(document.querySelectorAll(".mode")),
  modeDesc: document.getElementById("modeDesc"),
  siteOnly: document.querySelector(".site-only"),
  enabled: document.getElementById("enabled"),
  collapseNew: document.getElementById("collapseNew"),
  minTabs: document.getElementById("minTabs"),
  ignoreDomains: document.getElementById("ignoreDomains"),
  groupNow: document.getElementById("groupNow"),
  status: document.getElementById("status"),
};

let currentMode = "site";

function flash(message) {
  els.status.textContent = message;
  clearTimeout(flash._t);
  flash._t = setTimeout(() => (els.status.textContent = ""), 2000);
}

function applyMode(mode) {
  currentMode = mode;
  els.modes.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  els.modeDesc.textContent = MODE_DESC[mode];
  els.siteOnly.classList.toggle("hidden", mode !== "site");
  if (mode === "site") {
    els.groupNow.disabled = false;
    els.groupNow.textContent = "今すぐ全タブをサイト別に整理";
  } else {
    els.groupNow.disabled = true;
    els.groupNow.textContent = "新しいタブを開くと自動でまとまります";
  }
}

async function load() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  applyMode(s.mode || "site");
  els.enabled.checked = s.enabled;
  els.collapseNew.checked = s.collapseNew;
  els.minTabs.value = s.minTabs;
  els.ignoreDomains.value = (s.ignoreDomains || []).join("\n");
}

function parseIgnore(text) {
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
    ignoreDomains: parseIgnore(els.ignoreDomains.value),
  });
  flash("保存しました");
}

els.modes.forEach((btn) =>
  btn.addEventListener("click", () => {
    applyMode(btn.dataset.mode);
    save();
  })
);
els.enabled.addEventListener("change", save);
els.collapseNew.addEventListener("change", save);
els.minTabs.addEventListener("change", save);
els.ignoreDomains.addEventListener("change", save);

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
