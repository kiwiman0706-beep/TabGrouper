// Site Tab Grouper - background service worker (Manifest V3)
//
// 役割:
//  - 同じサイト(登録可能ドメイン = eTLD+1)のタブを自動でタブグループにまとめる
//  - グループの識別は「タイトル」で行う。サービスワーカーが休止/再起動しても
//    状態(タイトル)から復元できるようにするため。
//  - ユーザーが手動で別グループへ移したタブは尊重し、勝手に戻さない。

const DEFAULT_SETTINGS = {
  enabled: true,        // 自動グループ化のON/OFF
  minTabs: 1,           // 何個そろったらグループを作るか(1で即グループ化)
  collapseNew: false,   // 新規グループを折りたたんだ状態で作るか
  ignoreDomains: [],    // グループ化から除外するドメイン(例: "example.com")
};

// タブごとの「直前のサイト」。同一タブ内でサイトが変わったときの再配置判定に使う。
// (メモリ上のみ。失われても安全側=再配置しないだけ)
const tabDomain = new Map();

// タブグループの色。ドメインから決定的に選ぶ。
const GROUP_COLORS = [
  "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange", "grey",
];

// よく使うサイトの見やすい表示名。無ければドメインから生成する。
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

// 一部の2段階TLD。eTLD+1 を求めるための簡易リスト(公式PSLの代替)。
const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "co.jp", "ne.jp", "or.jp", "go.jp",
  "ac.jp", "ad.jp", "ed.jp", "gr.jp", "lg.jp", "com.au", "net.au", "org.au",
  "co.nz", "co.kr", "com.br", "com.cn", "com.tw", "com.hk", "co.in",
]);

// ---- ユーティリティ ------------------------------------------------------

// URL からグループ化に使うサイト(登録可能ドメイン)を求める。
// 対象外(chrome:// や newtab、拡張ページなど)は null を返す。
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

  // IP アドレスはそのまま扱う。
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host;

  const parts = host.split(".");
  if (parts.length <= 2) return host;

  const lastTwo = parts.slice(-2).join(".");
  const lastThree = parts.slice(-3).join(".");
  // co.jp などは3ラベルを登録単位にする。
  if (MULTI_PART_TLDS.has(lastTwo)) return lastThree;
  return lastTwo;
}

// グループの表示名(タイトル)。
function friendlyName(domain) {
  if (FRIENDLY_NAMES[domain]) return FRIENDLY_NAMES[domain];
  // "example.com" -> "Example"
  const base = domain.split(".")[0];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

// ドメインから決定的に色を選ぶ。
function colorForDomain(domain) {
  let h = 0;
  for (let i = 0; i < domain.length; i++) {
    h = (h * 31 + domain.charCodeAt(i)) >>> 0;
  }
  return GROUP_COLORS[h % GROUP_COLORS.length];
}

async function getSettings() {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

// ---- 直列化: 同時に複数タブが読み込まれてもグループ作成が競合しないように ----
let queue = Promise.resolve();
function serialize(task) {
  queue = queue.then(task).catch((e) => console.error("[TabGrouper]", e));
  return queue;
}

// 指定ウィンドウ内で、指定サイトの自動グループを探す(タイトル一致)。無ければ null。
async function findGroupForDomain(windowId, domain) {
  const title = friendlyName(domain);
  const groups = await chrome.tabGroups.query({ windowId });
  return groups.find((g) => g.title === title) || null;
}

// あるグループのタイトルが「自動生成された見た目」かどうかの判定に使う。
// = そのタイトルが、いずれかのサイトの friendlyName と一致するか。
// (ユーザーが独自に名付けたグループを誤って触らないための保護)
function looksLikeAutoTitle(title, domainHint) {
  if (!title) return false;
  if (domainHint && title === friendlyName(domainHint)) return true;
  // 既知の表示名か、"Xxxx" 形式(ドメイン先頭ラベル由来)を許容。
  const known = Object.values(FRIENDLY_NAMES).includes(title);
  const derived = /^[A-Z0-9][\w .!()-]*$/.test(title);
  return known || derived;
}

// タブを、指定サイトのグループへ入れる(無ければ作る)。
async function assignTabToDomainGroup(tab, domain, settings) {
  const windowId = tab.windowId;
  const existing = await findGroupForDomain(windowId, domain);

  if (existing) {
    await chrome.tabs.group({ groupId: existing.id, tabIds: tab.id });
    return existing.id;
  }

  // 新規グループを作る場合は minTabs を尊重する。
  // 同ウィンドウ内の「同サイト かつ 未グループ」なタブを集める。
  const winTabs = await chrome.tabs.query({ windowId });
  const candidates = winTabs.filter(
    (t) => t.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE &&
           getSiteDomain(t.url) === domain
  );
  // 呼び出し元のタブは必ず含める。
  if (!candidates.some((t) => t.id === tab.id)) candidates.push(tab);

  if (candidates.length < settings.minTabs) {
    return null; // まだ数がそろっていない。待つ。
  }

  const tabIds = candidates.map((t) => t.id);
  const groupId = await chrome.tabs.group({ createProperties: { windowId }, tabIds });
  await chrome.tabGroups.update(groupId, {
    title: friendlyName(domain),
    color: colorForDomain(domain),
    collapsed: settings.collapseNew,
  });
  return groupId;
}

// タブ1つを見て、必要ならグループ化/再配置する。
async function considerTab(tabId) {
  const settings = await getSettings();
  if (!settings.enabled) return;

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return; // 既に閉じられた
  }
  if (tab.pinned) return; // 固定タブは触らない

  const domain = getSiteDomain(tab.url);
  if (!domain || settings.ignoreDomains.includes(domain)) {
    tabDomain.set(tabId, domain || null);
    return;
  }

  const prevDomain = tabDomain.get(tabId);
  tabDomain.set(tabId, domain);

  // 未グループ -> グループへ入れる
  if (tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
    await assignTabToDomainGroup(tab, domain, settings);
    return;
  }

  // 既にグループ内。今のグループが正しいサイトなら何もしない。
  let group;
  try {
    group = await chrome.tabGroups.get(tab.groupId);
  } catch {
    return;
  }
  if (group.title === friendlyName(domain)) return;

  // サイトが変わったタブの再配置は、以下を両方満たすときだけ行う:
  //  1) 直前のサイトが分かっていて、今のグループがその自動グループである
  //  2) つまり「自分が入れた」グループから、タブがよそのサイトへ移動した場合
  // それ以外(ユーザーが手動で入れたグループ)は尊重して触らない。
  const wasOurGroup =
    prevDomain && group.title === friendlyName(prevDomain);
  if (wasOurGroup && looksLikeAutoTitle(group.title, prevDomain)) {
    await assignTabToDomainGroup(tab, domain, settings);
  }
}

// 全タブを走査してまとめてグループ化する(ポップアップの「今すぐ整理」用)。
async function groupAll() {
  const settings = await getSettings();
  const windows = await chrome.windows.getAll({ populate: true });
  for (const win of windows) {
    if (win.type !== "normal") continue;
    // ドメインごとに未グループのタブをまとめる
    const byDomain = new Map();
    for (const tab of win.tabs) {
      if (tab.pinned) continue;
      if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) continue;
      const domain = getSiteDomain(tab.url);
      if (!domain || settings.ignoreDomains.includes(domain)) continue;
      if (!byDomain.has(domain)) byDomain.set(domain, []);
      byDomain.get(domain).push(tab);
    }
    for (const [domain, tabs] of byDomain) {
      const existing = await findGroupForDomain(win.id, domain);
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
          color: colorForDomain(domain),
          collapsed: settings.collapseNew,
        });
      }
      tabs.forEach((t) => tabDomain.set(t.id, domain));
    }
  }
}

// 空になったグループを片付ける(タブが手動で全部抜けたときなど)。
// Chrome は空グループを自動で消すので基本不要だが、保険として何もしない。

// ---- イベント登録 --------------------------------------------------------

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // URL が変わった、または読み込み完了時に判定する。
  if (changeInfo.url || changeInfo.status === "complete") {
    serialize(() => considerTab(tabId));
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id != null) serialize(() => considerTab(tab.id));
});

// 別ウィンドウへドラッグされた等。新しいウィンドウのコンテキストで再判定。
chrome.tabs.onAttached.addListener((tabId) => {
  serialize(() => considerTab(tabId));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabDomain.delete(tabId);
});

// ポップアップからのメッセージ。
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "groupAll") {
    serialize(() => groupAll()).then(() => sendResponse({ ok: true }));
    return true; // 非同期応答
  }
  return false;
});

// インストール時に既定値を用意し、既存タブを整理する。
chrome.runtime.onInstalled.addListener(() => {
  serialize(() => groupAll());
});
