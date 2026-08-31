// ポップアップ: 設定の読み書きと「今すぐ整理」ボタン。

const DEFAULTS = {
  enabled: true,
  minTabs: 1,
  collapseNew: false,
  ignoreDomains: [],
};

const els = {
  enabled: document.getElementById("enabled"),
  collapseNew: document.getElementById("collapseNew"),
  minTabs: document.getElementById("minTabs"),
  ignoreDomains: document.getElementById("ignoreDomains"),
  groupNow: document.getElementById("groupNow"),
  status: document.getElementById("status"),
};

function flash(message) {
  els.status.textContent = message;
  clearTimeout(flash._t);
  flash._t = setTimeout(() => (els.status.textContent = ""), 2000);
}

async function load() {
  const s = await chrome.storage.sync.get(DEFAULTS);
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
    enabled: els.enabled.checked,
    collapseNew: els.collapseNew.checked,
    minTabs,
    ignoreDomains: parseIgnore(els.ignoreDomains.value),
  });
  flash("保存しました");
}

els.enabled.addEventListener("change", save);
els.collapseNew.addEventListener("change", save);
els.minTabs.addEventListener("change", save);
els.ignoreDomains.addEventListener("change", save);

els.groupNow.addEventListener("click", async () => {
  await save();
  els.groupNow.disabled = true;
  flash("整理中…");
  try {
    await chrome.runtime.sendMessage({ type: "groupAll" });
    flash("整理しました");
  } catch (e) {
    flash("エラーが発生しました");
  } finally {
    els.groupNow.disabled = false;
  }
});

load();
