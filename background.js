// Site Tab Grouper - background service worker (Manifest V3)
//
// 2つのグループ化モードを持つ:
//  - "site"    : 同じサイト(登録可能ドメイン = eTLD+1)のタブをまとめる
//  - "session" : 検索(Google等)の結果から開いた派生タブを、検索ごとにまとめる
//                (タブの親子関係 openerTabId を辿る)
//
// 共通方針:
//  - グループの識別は「タイトル」で行う。サービスワーカーが休止/再起動しても
//    タイトルから現在の状態を復元できるようにするため。
//  - ユーザーが手動で作った/移したグループは尊重し、勝手に触らない。

const DEFAULT_SETTINGS = {
  mode: "site",              // "site" | "session" | "manual"
  enabled: true,             // 自動グループ化のON/OFF (manualモードでは無関係)
  minTabs: 1,                // (siteモード) 何個そろったらグループを作るか
  collapseNew: false,        // 新規グループを折りたたんだ状態で作るか
  filterMode: "blacklist",   // (siteモード) "blacklist" | "whitelist"
  ignoreDomains: [],         // blacklist時: ここに書いたドメインはまとめない
  allowDomains: [],          // whitelist時: ここに書いたドメインだけまとめる
};

// 検索セッションのグループはタイトルにこの接頭辞を付けて識別する。
const SESSION_PREFIX = "🔍 ";

// 手動コマンドで作ったグループの初期タイトル。
const MANUAL_GROUP_TITLE = "新しいグループ";

// タブごとの「直前のサイト」(siteモードの再配置判定に使う)。
const tabDomain = new Map();

const GROUP_COLORS = [
  "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange", "grey",
];

const FRIENDLY_NAMES = {
  "youtube.com": "YouTube",
  "google.com": "Google",
  "github.com": "GitHub",
  "twitter.com": "X (Twitter)",
  "x.com": "X (Twitter)",
  "reddit.com": "Reddit",
  "amazon.com": "Amazon",
  "amazon.co.jp": "Amazon",
  "wikipedia.org": "Wikipedia",
  "stackoverflow.com": "Stack Overflow",
  "netflix.com": "Netflix",
  "notion.so": "Notion",
  "figma.com": "Figma",
  "chatgpt.com": "ChatGPT",
  "claude.ai": "Claude",
  "nicovideo.jp": "ニコニコ動画",
  "yahoo.co.jp": "Yahoo! JAPAN",
};

const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "co.jp", "ne.jp", "or.jp", "go.jp",
  "ac.jp", "ad.jp", "ed.jp", "gr.jp", "lg.jp", "com.au", "net.au", "org.au",
  "co.nz", "co.kr", "com.br", "com.cn", "com.tw", "com.hk", "co.in",
]);

const NONE = chrome.tabGroups.TAB_GROUP_ID_NONE;

// ---- ユーティリティ ------------------------------------------------------

function getSiteDomain(url) {
  if (!url) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;

  let host = u.hostname.toLowerCase();
  if (host.startsWith("www.")) host = host.slice(4);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host;

  const parts = host.split(".");
  if (parts.length <= 2) return host;

  const lastTwo = parts.slice(-2).join(".");
  const lastThree = parts.slice(-3).join(".");
  if (MULTI_PART_TLDS.has(lastTwo)) return lastThree;
  return lastTwo;
}

function friendlyName(domain) {
  if (FRIENDLY_NAMES[domain]) return FRIENDLY_NAMES[domain];
  const base = domain.split(".")[0];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

// siteモードで、このドメインをグループ化してよいか。
function isDomainAllowed(domain, settings) {
  if (settings.filterMode === "whitelist") {
    return (settings.allowDomains || []).includes(domain);
  }
  return !(settings.ignoreDomains || []).includes(domain);
}

function colorForString(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return GROUP_COLORS[h % GROUP_COLORS.length];
}

function truncate(s, n) {
  s = s.replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

// 検索結果ページなら検索語を返す。そうでなければ null。
function searchQuery(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  const path = u.pathname;
  const q = u.searchParams;
  const get = (k) => (q.get(k) || "").trim();

  if (/(^|\.)google\.[a-z.]+$/.test(host) && path === "/search") return get("q") || null;
  if (host === "bing.com" && path === "/search") return get("q") || null;
  if (host === "duckduckgo.com") return get("q") || null;
  if (/(^|\.)yahoo\.[a-z.]+$/.test(host) && (path.startsWith("/search") || q.has("p")))
    return get("p") || get("q") || null;
  if (host === "search.brave.com" && path === "/search") return get("q") || null;
  if (host === "ecosia.org") return get("q") || null;
  if (host === "startpage.com") return get("query") || get("q") || null;
  if (host === "baidu.com") return get("wd") || get("word") || null;
  return null;
}

function sessionTitle(query) {
  return SESSION_PREFIX + truncate(query, 28);
}

async function getSettings() {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

// ---- 直列化: グループ作成の競合を防ぐ ------------------------------------
let queue = Promise.resolve();
function serialize(task) {
  queue = queue.then(task).catch((e) => console.error("[TabGrouper]", e));
  return queue;
}

// ==========================================================================
//  手動グループ (どのモードでも有効)
//
//  ショートカット/ボタンで「新しいグループ付きの新規タブ」を開く。
//  そのグループ内のタブから開いた派生タブは、同じグループに継承される。
//  グループIDは storage.session に記録する(SW再起動に耐え、ブラウザ終了で消える)。
// ==========================================================================

async function getManualGroups() {
  const { manualGroups = [] } = await chrome.storage.session.get("manualGroups");
  return new Set(manualGroups);
}
async function addManualGroup(id) {
  const s = await getManualGroups();
  s.add(id);
  await chrome.storage.session.set({ manualGroups: [...s] });
}
async function removeManualGroup(id) {
  const s = await getManualGroups();
  if (s.delete(id)) await chrome.storage.session.set({ manualGroups: [...s] });
}

// 新しいグループを1つ作り、その中に新規タブを開いてアクティブにする。
async function openTabInNewGroup() {
  const settings = await getSettings();
  const tab = await chrome.tabs.create({ active: true });
  const groups = await getManualGroups();
  const groupId = await chrome.tabs.group({
    createProperties: { windowId: tab.windowId },
    tabIds: tab.id,
  });
  await chrome.tabGroups.update(groupId, {
    title: MANUAL_GROUP_TITLE,
    color: GROUP_COLORS[groups.size % GROUP_COLORS.length],
    collapsed: false,
  });
  await addManualGroup(groupId);
}

// 親タブが手動グループにいるなら、その系譜として同じグループへ入れる。
async function inheritManualLineage(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return false;
  }
  if (tab.pinned || tab.groupId !== NONE || tab.openerTabId == null) return false;

  let opener;
  try {
    opener = await chrome.tabs.get(tab.openerTabId);
  } catch {
    return false;
  }
  if (opener.groupId === NONE) return false;
  const manual = await getManualGroups();
  if (!manual.has(opener.groupId)) return false;

  await chrome.tabs.group({ groupId: opener.groupId, tabIds: tab.id });
  return true;
}

// 手動グループ内で検索したら、まだ初期名のままのグループ名を検索語に付け替える。
async function maybeRenameManualGroup(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return;
  }
  if (tab.groupId === NONE) return;
  const manual = await getManualGroups();
  if (!manual.has(tab.groupId)) return;

  const q = searchQuery(tab.url);
  if (!q) return;
  let g;
  try {
    g = await chrome.tabGroups.get(tab.groupId);
  } catch {
    return;
  }
  if (g.title === MANUAL_GROUP_TITLE || g.title === "") {
    await chrome.tabGroups.update(tab.groupId, { title: truncate(q, 28) });
  }
}

// ==========================================================================
//  site モード
// ==========================================================================

async function findGroupByTitle(windowId, title) {
  const groups = await chrome.tabGroups.query({ windowId });
  return groups.find((g) => g.title === title) || null;
}

async function assignTabToDomainGroup(tab, domain, settings) {
  const windowId = tab.windowId;
  const existing = await findGroupByTitle(windowId, friendlyName(domain));

  if (existing) {
    await chrome.tabs.group({ groupId: existing.id, tabIds: tab.id });
    return existing.id;
  }

  const winTabs = await chrome.tabs.query({ windowId });
  const candidates = winTabs.filter(
    (t) => t.groupId === NONE && getSiteDomain(t.url) === domain
  );
  if (!candidates.some((t) => t.id === tab.id)) candidates.push(tab);
  if (candidates.length < settings.minTabs) return null;

  const tabIds = candidates.map((t) => t.id);
  const groupId = await chrome.tabs.group({ createProperties: { windowId }, tabIds });
  await chrome.tabGroups.update(groupId, {
    title: friendlyName(domain),
    color: colorForString(domain),
    collapsed: settings.collapseNew,
  });
  return groupId;
}

async function considerTabSite(tabId, settings) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return;
  }
  if (tab.pinned) return;

  const domain = getSiteDomain(tab.url);
  if (!domain || !isDomainAllowed(domain, settings)) {
    tabDomain.set(tabId, domain || null);
    return;
  }

  const prevDomain = tabDomain.get(tabId);
  tabDomain.set(tabId, domain);

  if (tab.groupId === NONE) {
    await assignTabToDomainGroup(tab, domain, settings);
    return;
  }

  let group;
  try {
    group = await chrome.tabGroups.get(tab.groupId);
  } catch {
    return;
  }
  if (group.title === friendlyName(domain)) return;

  // 自分が入れたグループ(直前サイトのタイトル)から別サイトへ移動した場合のみ再配置。
  const wasOurGroup = prevDomain && group.title === friendlyName(prevDomain);
  if (wasOurGroup) await assignTabToDomainGroup(tab, domain, settings);
}

// 既存タブをまとめてサイト別に整理(ポップアップの「今すぐ整理」用)。
async function groupAllBySite(settings) {
  const windows = await chrome.windows.getAll({ populate: true });
  for (const win of windows) {
    if (win.type !== "normal") continue;
    const byDomain = new Map();
    for (const tab of win.tabs) {
      if (tab.pinned || tab.groupId !== NONE) continue;
      const domain = getSiteDomain(tab.url);
      if (!domain || !isDomainAllowed(domain, settings)) continue;
      if (!byDomain.has(domain)) byDomain.set(domain, []);
      byDomain.get(domain).push(tab);
    }
    for (const [domain, tabs] of byDomain) {
      const existing = await findGroupByTitle(win.id, friendlyName(domain));
      if (!existing && tabs.length < settings.minTabs) continue;
      const tabIds = tabs.map((t) => t.id);
      if (existing) {
        await chrome.tabs.group({ groupId: existing.id, tabIds });
      } else {
        const groupId = await chrome.tabs.group({
          createProperties: { windowId: win.id },
          tabIds,
        });
        await chrome.tabGroups.update(groupId, {
          title: friendlyName(domain),
          color: colorForString(domain),
          collapsed: settings.collapseNew,
        });
      }
      tabs.forEach((t) => tabDomain.set(t.id, domain));
    }
  }
}

// ==========================================================================
//  session モード (検索セッション別)
// ==========================================================================

// 指定の検索語のセッショングループへタブを入れる(無ければ作る)。
async function ensureSessionGroup(windowId, query, tabIds, settings) {
  const title = sessionTitle(query);
  const existing = await findGroupByTitle(windowId, title);
  if (existing) {
    await chrome.tabs.group({ groupId: existing.id, tabIds });
    return existing.id;
  }
  const groupId = await chrome.tabs.group({ createProperties: { windowId }, tabIds });
  await chrome.tabGroups.update(groupId, {
    title,
    color: colorForString(query),
    collapsed: settings.collapseNew,
  });
  return groupId;
}

// 新しく開かれた(または未グループの)タブを、親タブの系譜に従って振り分ける。
async function considerTabSession(tabId, settings) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return;
  }
  if (tab.pinned) return;
  if (tab.groupId !== NONE) return; // 既にどこかのグループにいる → 尊重
  if (tab.openerTabId == null) return; // 親がいない = 検索派生ではない

  let opener;
  try {
    opener = await chrome.tabs.get(tab.openerTabId);
  } catch {
    return;
  }

  // 親が既にグループにいる場合
  if (opener.groupId !== NONE) {
    let og;
    try {
      og = await chrome.tabGroups.get(opener.groupId);
    } catch {
      return;
    }
    // セッショングループ以外(ユーザーが作ったグループ等)は触らない。
    if (!og.title || !og.title.startsWith(SESSION_PREFIX)) return;

    const q = searchQuery(opener.url);
    if (q && og.title !== sessionTitle(q)) {
      // 親の検索タブが「別の検索」に変わっている → 新しいセッションへ。
      const ids = opener.windowId === tab.windowId ? [opener.id, tab.id] : [tab.id];
      await ensureSessionGroup(tab.windowId, q, ids, settings);
    } else {
      // 同じセッションを継承。
      await chrome.tabs.group({ groupId: og.id, tabIds: tab.id });
    }
    return;
  }

  // 親が未グループ。親が検索結果ページなら、その検索のセッションを作る。
  const q = searchQuery(opener.url);
  if (!q) return;
  const ids =
    !opener.pinned && opener.windowId === tab.windowId
      ? [opener.id, tab.id]
      : [tab.id];
  await ensureSessionGroup(tab.windowId, q, ids, settings);
}

// ==========================================================================
//  イベントのディスパッチ
// ==========================================================================

async function onTabActivity(tabId) {
  // 手動グループの処理はモードに関係なく最優先で行う。
  await maybeRenameManualGroup(tabId);
  if (await inheritManualLineage(tabId)) return;

  const settings = await getSettings();
  if (!settings.enabled) return;
  if (settings.mode === "session") return considerTabSession(tabId, settings);
  if (settings.mode === "site") return considerTabSite(tabId, settings);
  // manual モード: 自動グループ化はしない。
}

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id != null) serialize(() => onTabActivity(tab.id));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    serialize(() => onTabActivity(tabId));
  }
});

chrome.tabs.onAttached.addListener((tabId) => {
  serialize(() => onTabActivity(tabId));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabDomain.delete(tabId);
});

// 手動グループが空になって消えたら記録から外す。
chrome.tabGroups.onRemoved.addListener((group) => {
  serialize(() => removeManualGroup(group.id));
});

// ショートカット: 新しいグループでタブを開く。
chrome.commands.onCommand.addListener((command) => {
  if (command === "open-tab-in-new-group") serialize(openTabInNewGroup);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "groupAll") {
    serialize(async () => {
      const settings = await getSettings();
      await groupAllBySite(settings);
    }).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === "newGroupTab") {
    serialize(openTabInNewGroup).then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  serialize(async () => {
    const settings = await getSettings();
    if (settings.mode === "site") await groupAllBySite(settings);
  });
});
