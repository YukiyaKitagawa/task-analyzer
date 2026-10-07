/**
 * Chrome / Edge / Brave の履歴DB（SQLite）を直接読み、当日分の閲覧履歴を集める。
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const BROWSERS = [
  { name: "Chrome", dbPath: path.join(os.homedir(), "AppData/Local/Google/Chrome/User Data/Default/History") },
  { name: "Edge",   dbPath: path.join(os.homedir(), "AppData/Local/Microsoft/Edge/User Data/Default/History") },
  { name: "Brave",  dbPath: path.join(os.homedir(), "AppData/Local/BraveSoftware/Brave-Browser/User Data/Default/History") },
];

// Chromium epoch: 1601-01-01 からのマイクロ秒
const CHROMIUM_EPOCH_OFFSET = 11644473600000000n;

function chromiumTimeToDate(microseconds) {
  return new Date(Number((BigInt(microseconds) - CHROMIUM_EPOCH_OFFSET) / 1000n));
}

// 業務系サイトのタグ付け
const SITE_TAGS = [
  { pattern: /google\.com\/(spreadsheets|document|presentation|drive)/i, tag: "Google Workspace" },
  { pattern: /docs\.google\.com/i, tag: "Google Docs" },
  { pattern: /mail\.google\.com/i, tag: "Gmail" },
  { pattern: /calendar\.google\.com/i, tag: "Google Calendar" },
  { pattern: /meet\.google\.com/i, tag: "会議 (Google Meet)" },
  { pattern: /zoom\.us/i, tag: "会議 (Zoom)" },
  { pattern: /teams\.microsoft\.com|teams\.live\.com/i, tag: "会議 (Teams)" },
  { pattern: /slack\.com/i, tag: "Slack" },
  { pattern: /notion\.so/i, tag: "Notion" },
  { pattern: /github\.com/i, tag: "GitHub" },
  { pattern: /chatgpt\.com|chat\.openai\.com/i, tag: "ChatGPT" },
  { pattern: /claude\.ai/i, tag: "Claude" },
  { pattern: /office\.com|sharepoint\.com|onedrive\.live\.com/i, tag: "Microsoft 365" },
  { pattern: /youtube\.com/i, tag: "YouTube" },
  { pattern: /amazon\.co\.jp|amazon\.com/i, tag: "Amazon" },
];

function tagSite(url) {
  for (const { pattern, tag } of SITE_TAGS) {
    if (pattern.test(url)) return tag;
  }
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "不明";
  }
}

/**
 * 認証URLはトークン・認可コードを含むため、クエリを落としてから保存する。
 * （URL全体をDBに残すと、履歴テーブルが実質的な資格情報の保管庫になってしまう）
 */
const SENSITIVE_URL = /\/(oauth|auth|login|signin|callback|consent|token)\b|[?&](code|access_token|id_token|state|login_challenge|consent_challenge|login_verifier|consent_verifier)=/i;

export function sanitizeUrl(url) {
  if (!SENSITIVE_URL.test(url)) return url;
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url.split("?")[0];
  }
}

function readHistory(browser, since, until, warnings) {
  if (!fs.existsSync(browser.dbPath)) return [];

  // ブラウザがDBをロック中の場合があるので、一時コピーして読む
  const tmpPath = path.join(os.tmpdir(), `history_${browser.name}_${process.pid}_${since.getTime()}.db`);
  try {
    fs.copyFileSync(browser.dbPath, tmpPath);
  } catch {
    warnings.push(`${browser.name}: 履歴DBのコピーに失敗（ブラウザ使用中の可能性）`);
    return [];
  }

  const results = [];
  try {
    const db = new Database(tmpPath, { readonly: true, fileMustExist: true });
    const toChromium = (ms) => (BigInt(ms) * 1000n + CHROMIUM_EPOCH_OFFSET).toString();
    const untilMs = until ? until.getTime() : Date.now() + 86_400_000;
    // urls.last_visit_time だと後日再訪したURLが過去日から消えるので、訪問ごとの visits を使う
    const rows = db
      .prepare(
        `SELECT u.url AS url, u.title AS title, COUNT(*) AS visit_count, MAX(v.visit_time) AS last_visit_time
         FROM visits v JOIN urls u ON u.id = v.url
         WHERE v.visit_time >= ? AND v.visit_time < ?
         GROUP BY u.id
         ORDER BY last_visit_time DESC`
      )
      .all(toChromium(since.getTime()), toChromium(untilMs));

    for (const row of rows) {
      const visited = chromiumTimeToDate(row.last_visit_time);
      results.push({
        browser: browser.name,
        url: row.url,
        title: row.title || "(タイトルなし)",
        visitCount: row.visit_count,
        visitedAt: visited.toLocaleString("ja-JP"),
        visitedHour: visited.getHours(),
      });
    }
    db.close();
  } catch (e) {
    warnings.push(`${browser.name}: 履歴の読み取りに失敗 (${e.message})`);
  } finally {
    try { fs.unlinkSync(tmpPath); } catch {}
  }
  return results;
}

/**
 * @param {{ dateStr: string, since: Date, until?: Date }} opts
 * @returns {{entries: Array, byTag: Object, total: number, perBrowser: Object, warnings: string[]}}
 */
export function scanBrowser({ dateStr, since, until }) {
  const warnings = [];
  const perBrowser = {};
  const all = [];

  for (const browser of BROWSERS) {
    const entries = readHistory(browser, since, until, warnings);
    perBrowser[browser.name] = entries.length;
    all.push(...entries);
  }

  // URL重複排除（同じURLは最新のものを残す）
  const urlMap = new Map();
  for (const entry of all) {
    const existing = urlMap.get(entry.url);
    if (!existing || entry.visitedAt > existing.visitedAt) urlMap.set(entry.url, entry);
  }

  // chrome:// 等の内部URLを除外し、タグ付け＋認証URLの無害化
  const entries = [...urlMap.values()]
    .filter((e) => /^https?:\/\//i.test(e.url))
    .map((e) => ({ ...e, siteTag: tagSite(e.url), url: sanitizeUrl(e.url) }));

  const byTag = {};
  for (const e of entries) (byTag[e.siteTag] ??= []).push(e);

  return { date: dateStr, total: entries.length, entries, byTag, perBrowser, warnings };
}
