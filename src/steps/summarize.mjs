/**
 * スキャン結果から活動要約（Markdown）と LINE 送信本文を組み立てる。
 *
 * ここで返す lineText は「そのまま送れる完成品」。
 * 呼び出し側（人間・AI問わず）が文面を組み直す必要はない。
 */

// ---------- Web履歴からのトピック抽出 ----------

// AIチャットのタイトルから作業トピックを抽出・集約
function extractAiTopics(entries) {
  const titleCounts = new Map();
  for (const e of entries) {
    let title = e.title || "";
    if (/^(ChatGPT|Claude|New chat|チャットGPT|My GPTs)$/i.test(title.trim())) continue;
    title = title.replace(/\s*[-–]\s*(ChatGPT|Claude).*$/i, "").trim();
    if (!title) continue;
    titleCounts.set(title, (titleCounts.get(title) || 0) + (e.visitCount || 1));
  }

  // 類似タイトルをグループ化（先頭4文字が同じならまとめる）
  const groups = [];
  const used = new Set();
  const titles = [...titleCounts.entries()].sort((a, b) => b[1] - a[1]);

  for (const [title] of titles) {
    if (used.has(title)) continue;
    const prefix = title.substring(0, 4);
    const related = titles.filter(([t]) => !used.has(t) && t.substring(0, 4) === prefix);
    const groupTitles = related.map(([t]) => t);
    groupTitles.forEach((t) => used.add(t));
    const totalCount = related.reduce((s, [, c]) => s + c, 0);
    groups.push({
      summary: `${groupTitles[0]}${groupTitles.length > 1 ? ` 他${groupTitles.length - 1}件` : ""}`,
      count: totalCount,
    });
  }

  return groups.slice(0, 5);
}

// Google検索キーワード＋アクセスサイトから調査テーマを推定
function extractResearchThemes(byTag, excludeTags) {
  const themes = [];

  const googleEntries = byTag["google.com"] || [];
  const searchQueries = [];
  for (const e of googleEntries) {
    const qMatch = e.url?.match(/[?&]q=([^&]+)/);
    if (!qMatch) continue;
    try {
      searchQueries.push({ query: decodeURIComponent(qMatch[1].replace(/\+/g, " ")) });
    } catch {}
  }

  // 検索クエリをキーワードの類似性でグループ化
  const queryGroups = [];
  const usedQueries = new Set();
  for (const sq of searchQueries) {
    if (usedQueries.has(sq.query)) continue;
    const words = sq.query.split(/\s+/).filter((w) => w.length > 1);
    const related = searchQueries.filter((s) => {
      if (usedQueries.has(s.query)) return false;
      const sWords = s.query.split(/\s+/);
      return words.some((w) => sWords.some((sw) => sw.includes(w) || w.includes(sw)));
    });
    related.forEach((r) => usedQueries.add(r.query));
    if (related.length > 0) queryGroups.push({ queries: related.map((r) => r.query), count: related.length });
  }

  for (const g of queryGroups.slice(0, 5)) {
    themes.push({
      summary: `検索「${g.queries[0]}」${g.count > 1 ? ` 他${g.count - 1}件` : ""}`,
      sites: [],
    });
  }

  // 検索以外で2件以上アクセスのあるサイトをテーマ化
  const excludeSet = new Set([...excludeTags, "google.com", "accounts.google.com", "GitHub"]);
  const researchSites = Object.entries(byTag)
    .filter(([tag, entries]) => !excludeSet.has(tag) && entries.length >= 2)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 5);

  for (const [tag, entries] of researchSites) {
    const sampleTitles = entries
      .filter((e) => e.title && !/^\(タイトルなし\)$/.test(e.title))
      .slice(0, 2)
      .map((e) => (e.title.length > 25 ? e.title.substring(0, 25) + "…" : e.title));
    themes.push({
      summary: sampleTitles.length > 0 ? `${tag}（${sampleTitles.join("、")}）` : `${tag}（${entries.length}件）`,
      sites: [tag],
    });
  }

  return themes;
}

// ---------- 活動の推定 ----------

function inferFileActivities(byCategory) {
  const activities = [];

  const catMap = {
    "CAD":          { type: "CAD",       fmt: (n) => `CADファイル操作（${n}）` },
    "設計":         { type: "設計",       fmt: (n) => `設計ファイル操作（${n}）` },
    "測量":         { type: "測量",       fmt: (n) => `測量データ（${n}）` },
    "点群":         { type: "点群",       fmt: (n) => `点群データ（${n}）` },
    "資料作成":     { type: "資料作成",   fmt: (n) => `プレゼン/資料の編集（${n}）` },
    "文書作成":     { type: "文書作成",   fmt: (n) => `文書の作成・編集（${n}）` },
    "文書":         { type: "文書",       fmt: (n) => `PDF/DocuWorks（${n}）` },
    "集計・表計算": { type: "集計作業",   fmt: (n) => `表計算・データ整理（${n}）` },
    "開発":         { type: "開発作業",   fmt: (_, c) => `コード関連ファイル ${c}件` },
    "メール":       { type: "メール対応", fmt: (_, c) => `メールファイル ${c}件` },
  };

  for (const [cat, conf] of Object.entries(catMap)) {
    if (!byCategory[cat]) continue;
    const files = byCategory[cat];
    const names = files.slice(0, 3).map((f) => f.name).join("、");
    const more = files.length > 3 ? `他${files.length - 3}件` : "";
    activities.push({
      type: conf.type,
      detail: conf.fmt(names + (more ? " " + more : ""), files.length),
      priority: 1,
    });
  }

  if (byCategory["画像"]) {
    // スクリーンショットは一時ログのため除外
    const others = byCategory["画像"].filter((f) => !/スクリーンショット|screenshot/i.test(f.name));
    if (others.length > 0) {
      const names = others.slice(0, 3).map((f) => f.name).join("、");
      activities.push({ type: "画像関連", detail: `画像ファイル操作（${names}）`, priority: 3 });
    }
  }

  activities.sort((a, b) => a.priority - b.priority);
  return activities;
}

function inferBrowserActivities(byTag) {
  const activities = [];
  const meetingTags = ["会議 (Google Meet)", "会議 (Zoom)", "会議 (Teams)"];
  // GitHubは一時ログのため除外
  const workTags = ["Google Workspace", "Google Docs", "Gmail", "Google Calendar", "Microsoft 365", "Slack", "Notion"];

  for (const tag of meetingTags) {
    if (byTag[tag]?.length) {
      activities.push({ type: "会議", detail: `${tag.replace("会議 ", "")} ${byTag[tag].length}件のアクセス`, priority: 1 });
    }
  }

  for (const tag of workTags) {
    if (byTag[tag]?.length) {
      activities.push({ type: "Web作業", detail: `${tag}（${byTag[tag].length}件）`, priority: 2 });
    }
  }

  for (const aiTag of ["ChatGPT", "Claude"]) {
    const entries = byTag[aiTag];
    if (!entries?.length) continue;
    const topics = extractAiTopics(entries);
    if (topics.length > 0) {
      for (const t of topics) activities.push({ type: `AI活用（${aiTag}）`, detail: t.summary, priority: 2 });
    } else {
      activities.push({ type: `AI活用（${aiTag}）`, detail: `${entries.length}件のアクセス`, priority: 2 });
    }
  }

  const researchThemes = extractResearchThemes(byTag, [
    ...meetingTags, ...workTags, "YouTube", "Amazon", "ChatGPT", "Claude",
  ]);
  for (const theme of researchThemes) {
    activities.push({ type: "調査・リサーチ", detail: theme.summary, priority: 3 });
  }

  // その他（未分類）
  const knownTags = new Set([
    ...meetingTags, ...workTags, "YouTube", "Amazon", "ChatGPT", "Claude",
    "google.com", "accounts.google.com", "GitHub",
  ]);
  const usedResearchSites = new Set(researchThemes.flatMap((t) => t.sites || []));
  const others = Object.entries(byTag)
    .filter(([tag]) => !knownTags.has(tag) && !usedResearchSites.has(tag))
    .sort((a, b) => b[1].length - a[1].length);

  if (others.length > 0) {
    const summary = others.slice(0, 5).map(([tag, e]) => `${tag}(${e.length}件)`).join("、");
    const total = others.reduce((s, [, e]) => s + e.length, 0);
    activities.push({ type: "その他", detail: `${summary}（計${total}件）`, priority: 9 });
  }

  return activities;
}

// ---------- 空白時間・時間帯 ----------

/** [a,b) から停止区間 offs を引いた残りの区間 */
function subtractIntervals(a, b, offs) {
  let parts = [[a, b]];
  for (const [offFrom, offTo] of offs) {
    parts = parts.flatMap(([s, e]) =>
      offTo <= s || offFrom >= e
        ? [[s, e]]
        : [[s, Math.min(e, offFrom)], [Math.max(s, offTo), e]].filter(([x, y]) => y > x)
    );
  }
  return parts;
}

/** 停止区間(ms)を、その日の 00:00 からの分に変換 */
function powerOffMinutes(powerData, dateStr) {
  if (!powerData?.offIntervals?.length) return [];
  const [y, m, d] = dateStr.split("-").map(Number);
  const dayStart = new Date(y, m - 1, d).getTime();
  return powerData.offIntervals.map((i) => [(i.fromMs - dayStart) / 60000, (i.toMs - dayStart) / 60000]);
}

function detectGaps(files, browserEntries, startHour, endHour, recentEntries = [], offMinutes = []) {
  const timestamps = [];
  for (const r of recentEntries) {
    const m = r.openedAt.match(/(\d+):(\d+):(\d+)/);
    if (m) timestamps.push(parseInt(m[1]) * 60 + parseInt(m[2]));
  }
  for (const f of files) {
    const m = f.modified.match(/(\d+):(\d+):(\d+)/);
    if (m) timestamps.push(parseInt(m[1]) * 60 + parseInt(m[2]));
  }
  for (const e of browserEntries) {
    const m = e.visitedAt.match(/(\d+):(\d+):(\d+)/);
    if (m) timestamps.push(parseInt(m[1]) * 60 + parseInt(m[2]));
  }
  timestamps.sort((a, b) => a - b);

  const startMin = startHour * 60;
  const endMin = endHour * 60;
  const gaps = [];
  const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

  // 操作のない区間から、PCが止まっていた時間（スリープ等）を除いた残りが2時間以上なら空白とみなす
  const addGaps = (a, b) => {
    for (const [s, e] of subtractIntervals(a, b, offMinutes)) {
      const from = Math.round(s);
      const to = Math.round(e);
      if (to - from >= 120) gaps.push({ from: hhmm(from), to: hhmm(to), durationMin: to - from });
    }
  };

  let prev = startMin;
  for (const t of timestamps) {
    if (t < startMin || t > endMin) continue;
    addGaps(prev, t);
    prev = t;
  }
  addGaps(prev, endMin);
  return gaps;
}

function groupByTimeBlock(files, browserEntries) {
  const blocks = {
    "午前 (08-12時)": { files: 0, web: 0 },
    "午後前半 (12-15時)": { files: 0, web: 0 },
    "午後後半 (15-18時)": { files: 0, web: 0 },
    "夜間 (18時以降)": { files: 0, web: 0 },
  };
  const blockOf = (h) =>
    h < 12 ? "午前 (08-12時)" : h < 15 ? "午後前半 (12-15時)" : h < 18 ? "午後後半 (15-18時)" : "夜間 (18時以降)";

  for (const f of files) {
    const m = f.modified.match(/(\d+):/);
    if (m) blocks[blockOf(parseInt(m[1]))].files++;
  }
  for (const e of browserEntries) blocks[blockOf(e.visitedHour)].web++;
  return blocks;
}

// ---------- LINE本文 ----------

const SHORT_NAMES = {
  "資料作成": "資料", "文書作成": "文書", "集計作業": "集計",
  "画像関連": "画像", "設計": "設計", "CAD": "CAD",
  "測量": "測量", "点群": "点群",
  "会議": "Zoom", "Web作業": "Gmail",
  "AI活用（ChatGPT）": "AI", "AI活用（Claude）": "AI",
  "調査・リサーチ": "調査", "その他": "他",
  "開発作業": "開発", "メール対応": "メール",
  "文書": "文書", "動画": "動画",
};

function buildInputTemplate(activities) {
  const seen = new Set();
  const parts = [];
  for (const a of activities) {
    const short = SHORT_NAMES[a.type] || a.type;
    if (seen.has(short)) continue;
    seen.add(short);
    parts.push(`${short}0`);
  }
  return parts.join(" ");
}

/** 同じ type の項目を1行にまとめる（調査が5行並ぶのを防ぐ） */
function mergeByType(activities, maxLines, maxDetailLen) {
  const merged = new Map();
  for (const a of activities) {
    if (!merged.has(a.type)) merged.set(a.type, []);
    merged.get(a.type).push(a.detail);
  }
  const lines = [];
  for (const [type, details] of [...merged.entries()].slice(0, maxLines)) {
    let detail = details.join(" / ");
    if (detail.length > maxDetailLen) detail = detail.substring(0, maxDetailLen) + "…";
    lines.push(`・${type}: ${detail}`);
  }
  return lines;
}

function buildLineText({ dateStr, activities, gaps, fileCount, browserCount, missingDays }) {
  const out = [`【活動ログ ${dateStr}】`];

  if (activities.length === 0) {
    out.push("・検出された活動なし（PC操作が記録されていません）");
  } else {
    out.push(...mergeByType(activities, 7, 60));
  }

  if (gaps.length > 0) {
    out.push("", `⚠ 空白時間 ${gaps.length}件（要確認）`);
    for (const g of gaps) {
      const h = Math.floor(g.durationMin / 60);
      const m = g.durationMin % 60;
      out.push(`  ${g.from}〜${g.to}（${h}時間${m > 0 ? `${m}分` : ""}）`);
    }
  }

  out.push(`（ファイル${fileCount}件 / Web${browserCount}件）`);
  out.push("", "▼ 返信用（コピペして時間を入力）", buildInputTemplate(activities), "場所 作業内容");

  if (missingDays?.length) {
    out.push("");
    for (const d of missingDays) out.push(`⚠ 未処理日: ${d}（要確認）`);
  }

  return out.join("\n");
}

// ---------- 本体 ----------

/**
 * @param {{dateStr: string, fileData: object, browserData: object, missingDays?: string[]}} opts
 * @returns {{markdown: string, lineText: string, activities: Array, gaps: Array}}
 */
export function summarize({ dateStr, fileData, browserData, recentData, powerData, missingDays = [] }) {
  const fileActivities = inferFileActivities(fileData.byCategory);
  const browserActivities = inferBrowserActivities(browserData.byTag);
  const activities = [...fileActivities, ...browserActivities];
  const gaps = detectGaps(fileData.files, browserData.entries, 8, 17, recentData?.entries ?? [], powerOffMinutes(powerData, dateStr));
  const timeBlocks = groupByTimeBlock(fileData.files, browserData.entries);

  const md = [];
  md.push(`# 活動要約 — ${dateStr}`);
  md.push(`\n> ファイル: ${fileData.files.length}件 / Web履歴: ${browserData.entries.length}件 | 自動生成\n`);

  md.push(`## ファイル操作からの推定\n`);
  if (fileActivities.length === 0) md.push(`- ファイル操作が少なく、推定できませんでした\n`);
  else {
    for (const a of fileActivities) md.push(`- **${a.type}**: ${a.detail}`);
    md.push("");
  }

  md.push(`## Web活動からの推定\n`);
  if (browserActivities.length === 0) md.push(`- Web履歴が少なく、推定できませんでした\n`);
  else {
    for (const a of browserActivities) md.push(`- **${a.type}**: ${a.detail}`);
    md.push("");
  }

  md.push(`## 主なアクセスサイト\n`, `| サイト | 件数 |`, `|---|---|`);
  for (const [tag, entries] of Object.entries(browserData.byTag)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 10)) {
    md.push(`| ${tag} | ${entries.length} |`);
  }
  md.push("");

  md.push(`## 時間帯別の動き\n`, `| 時間帯 | ファイル | Web | 状況 |`, `|---|---|---|---|`);
  for (const [block, d] of Object.entries(timeBlocks)) {
    md.push(`| ${block} | ${d.files}件 | ${d.web}件 | ${d.files + d.web === 0 ? "⚠ 操作なし" : "✓"} |`);
  }
  md.push("");

  if (powerData?.offIntervals?.length) {
    md.push(`## PC停止中（スリープ・シャットダウン）\n`);
    const hm = (ms) => new Date(ms).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
    for (const i of powerData.offIntervals) {
      md.push(`- ${hm(i.fromMs)} 〜 ${hm(i.toMs)}（${i.kind === "shutdown" ? "シャットダウン" : "スリープ"}）`);
    }
    md.push("");
  }

  if (gaps.length > 0) {
    md.push(`## ⚠ 空白時間（2時間以上の操作なし）\n`);
    md.push(`以下の時間帯にPC操作（ファイル・Web）が検出されませんでした。`);
    md.push(`現場作業・研修・外出・会議等であれば、内容を追記してください。\n`);
    for (const g of gaps) {
      const h = Math.floor(g.durationMin / 60);
      const m = g.durationMin % 60;
      md.push(`- **${g.from} 〜 ${g.to}**（${h}時間${m > 0 ? `${m}分` : ""}）→ 内容: ____________`);
    }
    md.push("");
  }

  const lineText = buildLineText({
    dateStr,
    activities,
    gaps,
    fileCount: fileData.files.length,
    browserCount: browserData.entries.length,
    missingDays,
  });

  md.push(`---\n`, `## LINE送信本文（送信済みの実文面）\n`, "```", lineText, "```");

  return { markdown: md.join("\n"), lineText, activities, gaps, timeBlocks };
}
