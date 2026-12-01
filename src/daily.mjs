#!/usr/bin/env node
/**
 * daily.mjs — 日次活動ログの唯一のエントリポイント
 *
 *   node src/daily.mjs                     通常実行（抜け日の後追い→スキャン→要約→DB投入→LINE送信）
 *                                          16:30前の実行（前日分の遅延起動など）は後追いのみで、本日分とLINEは飛ばす
 *   node src/daily.mjs --dry-run           DB投入とLINE送信をせず、本文だけ確認する
 *   node src/daily.mjs --no-line           LINE送信だけ止める（DBには入れる）
 *   node src/daily.mjs --no-backfill       抜け日の自動後追いをしない
 *   node src/daily.mjs --if-missing        チェック実行。本日分が送信済みなら何もしない（Windowsタスク用）。
 *                                          16:30前の実行（スリープ復帰後の遅延起動など）は後追いのみで、本日分とLINEは飛ばす
 *   node src/daily.mjs --force-line        本日分が送信済みでもLINEを送り直す（通常は送信済みなら送らない）
 *   node src/daily.mjs --date 2026-08-27   過去日をやり直す（保存済みJSONがあれば再生、なければ再スキャン）
 *   node src/daily.mjs --date 2026-08-27 --rescan   保存済みJSONがあっても再スキャンする
 *
 * 標準出力の末尾に ===RESULT=== ブロックで結果JSONを出す。
 * 実行結果の確認はそれだけ読めばよい。
 */
import fs from "node:fs/promises";
import path from "node:path";

import { outputDirFor, outputRoot } from "./lib/paths.mjs";
import { toDateStr, scanStartOf, scanEndOf, fromDateStr } from "./lib/date.mjs";
import { loadEnv } from "./lib/env.mjs";
import * as supabase from "./lib/supabase.mjs";

import { scanFiles } from "./steps/scan-files.mjs";
import { scanBrowser } from "./steps/scan-browser.mjs";
import { scanRecent } from "./steps/scan-recent.mjs";
import { scanPower } from "./steps/scan-power.mjs";
import { summarize } from "./steps/summarize.mjs";
import { saveScan, recordLineResult } from "./steps/save-to-db.mjs";
import { checkMissingWeekdays } from "./steps/check-missing-days.mjs";
import { pushText } from "./steps/notify-line.mjs";

loadEnv();

const MAX_BACKFILL_DAYS = 14;

function parseArgs(argv) {
  const opts = {
    date: toDateStr(), dryRun: false, line: true, db: true, replay: false, rescan: false, backfill: true,
    ifMissing: false, forceLine: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") { opts.dryRun = true; opts.line = false; opts.db = false; }
    else if (a === "--no-line") opts.line = false;
    else if (a === "--no-db") opts.db = false;
    else if (a === "--no-backfill") opts.backfill = false;
    else if (a === "--rescan") opts.rescan = true;
    else if (a === "--if-missing") opts.ifMissing = true;
    else if (a === "--force-line") opts.forceLine = true;
    else if (a === "--date") {
      const v = argv[++i];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v || "")) throw new Error("--date は YYYY-MM-DD 形式で指定してください");
      opts.date = v;
    }
  }
  opts.replay = opts.date !== toDateStr();
  return opts;
}

const log = (msg) => console.log(msg);

async function readJsonIfExists(...candidates) {
  for (const p of candidates) {
    try {
      return JSON.parse(await fs.readFile(p, "utf-8"));
    } catch {}
  }
  return null;
}

/**
 * 1日分のデータを集める。
 * 過去日は保存済みJSONがあれば再生し、なければ（または rescan 指定なら）その日の範囲で再スキャンする。
 */
async function collectDay(date, { rescan, warnings }) {
  const dir = outputDirFor(date);
  const jf = {
    files: path.join(dir, `files-${date}.json`),
    browser: path.join(dir, `browser-${date}.json`),
    recent: path.join(dir, `recent-${date}.json`),
    power: path.join(dir, `power-${date}.json`),
  };
  const isPast = date !== toDateStr();

  if (isPast && !rescan) {
    const fileData = await readJsonIfExists(jf.files, path.join(outputRoot, `scan-${date}.json`));
    if (fileData) {
      log(`▶ 保存済みデータを読み込み（${date}）`);
      const browserData =
        (await readJsonIfExists(jf.browser, path.join(outputRoot, `browser-${date}.json`))) ??
        { entries: [], byTag: {}, total: 0 };
      const recentData = await readJsonIfExists(jf.recent);
      const powerData = await readJsonIfExists(jf.power);
      return { fileData, browserData, recentData, powerData, source: "saved" };
    }
    log(`▶ ${date} の保存済みデータなし。その日の範囲で再スキャンします`);
  }

  const since = scanStartOf(date);
  const until = scanEndOf(date);
  const dayStart = fromDateStr(date);

  log(`▶ ファイルスキャン（${date} 08:00〜24:00）`);
  const fileData = await scanFiles({ dateStr: date, since, until });
  log(`  ✅ ${fileData.files.length}件`);

  log("▶ ブラウザ履歴");
  const browserData = scanBrowser({ dateStr: date, since, until });
  for (const w of browserData.warnings) { warnings.push(w); log(`  ⚠ ${w}`); }
  log(`  ✅ ${browserData.total}件（重複排除済み）`);

  log("▶ 最近使った項目");
  const recentData = scanRecent({ dateStr: date, since, until });
  for (const w of recentData.warnings) { warnings.push(w); log(`  ⚠ ${w}`); }
  log(`  ✅ ${recentData.total}件${isPast ? "（最後に開いた1回分のみ残るため、過去日は欠けることがあります）" : ""}`);

  log("▶ PC停止区間（電源ログ）");
  const powerData = scanPower({ dateStr: date, since: dayStart, until });
  for (const w of powerData.warnings) { warnings.push(w); log(`  ⚠ ${w}`); }
  log(`  ✅ ${powerData.total}区間`);

  const write = (p, v) => fs.writeFile(p, JSON.stringify(v, null, 2), "utf-8");
  await Promise.all([
    write(jf.files, fileData), write(jf.browser, browserData),
    write(jf.recent, recentData), write(jf.power, powerData),
  ]);
  return { fileData, browserData, recentData, powerData, source: "scanned" };
}

/** 収集→要約→保存（md）→DB投入。LINE送信は呼び出し側で行う。 */
async function processDay(date, { rescan, db, missingDays = [], warnings }) {
  const data = await collectDay(date, { rescan, warnings });
  const { fileData, browserData, recentData, powerData } = data;

  log("▶ 活動要約");
  const out = summarize({ dateStr: date, fileData, browserData, recentData, powerData, missingDays });
  const summaryPath = path.join(outputDirFor(date), `summary-${date}.md`);
  await fs.writeFile(summaryPath, out.markdown, "utf-8");
  log(`  ✅ ${summaryPath}`);

  let dbStatus = "skipped";
  if (!db) {
    log("▶ DB投入: スキップ");
  } else if (!supabase.isConfigured()) {
    dbStatus = "not_configured";
    warnings.push("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 未設定のためDB未投入（後で --date で再実行可）");
    log("▶ DB投入: .env未設定のためスキップ");
  } else {
    try {
      const saved = await saveScan({
        dateStr: date, fileData, browserData, summaryMarkdown: out.markdown, gaps: out.gaps,
      });
      dbStatus = `saved (files=${saved.files}, browser=${saved.browsers})`;
      log(`  ✅ DB投入完了 scan_id=${saved.scanId}`);
    } catch (e) {
      dbStatus = "failed";
      warnings.push(`DB投入失敗(${date}): ${e.message}`);
      log(`  ❌ DB投入失敗: ${e.message}`);
    }
  }
  return { ...data, ...out, dbStatus };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { date } = opts;

  const result = {
    date,
    mode: opts.replay ? "replay" : opts.dryRun ? "dry-run" : "normal",
    files: 0,
    browser: 0,
    recent: 0,
    powerOff: 0,
    activities: [],
    gaps: [],
    missingDays: [],
    backfilled: [],
    db: "skipped",
    line: "skipped",
    lineMessageId: null,
    warnings: [],
  };

  // 1. 抜けた平日の検出と後追い（今日の通常実行時のみ）
  let backfillDates = [];
  const canUseDb = opts.db && supabase.isConfigured() && !opts.replay;
  if (canUseDb || (opts.dryRun && supabase.isConfigured() && !opts.replay)) {
    try {
      // dry-run ではプレースホルダーを書き込まないよう、検出だけに留める
      const { missing, placeholders } = opts.dryRun
        ? await peekMissing(date)
        : await checkMissingWeekdays({ today: date });
      result.missingDays = missing;
      backfillDates = [...new Set([...missing, ...placeholders])].sort().slice(-MAX_BACKFILL_DAYS);
      log(missing.length ? `▶ 未処理の平日 ${missing.length}件: ${missing.join(", ")}` : "▶ 未処理の平日なし");
    } catch (e) {
      result.warnings.push(`抜け日チェック失敗: ${e.message}`);
      log(`  ⚠ 抜け日チェック失敗: ${e.message}`);
    }
  }

  if (backfillDates.length && opts.backfill) {
    if (opts.dryRun) {
      log(`▶ 後追い対象（dry-runのため実行しない）: ${backfillDates.join(", ")}`);
      result.backfilled = backfillDates.map((d) => ({ date: d, status: "pending (dry-run)" }));
    } else {
      for (const d of backfillDates) {
        log(`\n▶▶ 後追い: ${d}`);
        try {
          const r = await processDay(d, { rescan: true, db: true, warnings: result.warnings });
          result.backfilled.push({
            date: d, files: r.fileData.files.length, browser: r.browserData.total, gaps: r.gaps.length, db: r.dbStatus,
          });
        } catch (e) {
          result.warnings.push(`後追い失敗(${d}): ${e.message}`);
          result.backfilled.push({ date: d, status: "failed" });
          log(`  ❌ 後追い失敗: ${e.message}`);
        }
      }
      log("\n▶▶ 後追い完了。本日分へ");
    }
  }

  // 16:30前は本日分を作らない（作業途中の報告を防ぐ）。
  // 前日に動けなかったClaudeルーチンが翌朝に後から起動し、朝の内容で当日分のLINEを送ってしまったため、
  // チェック実行だけでなく通常実行にも適用する（2026-12-02）。手動で送りたいときは --force-line。
  const now = new Date();
  const beforeCutoff = now.getHours() * 60 + now.getMinutes() < 16 * 60 + 30;
  if (!opts.replay && beforeCutoff && (opts.ifMissing || (opts.line && !opts.forceLine))) {
    result.mode = "early";
    log("▶ 16:30前のため後追いのみ。本日分とLINEは飛ばします（送る場合は --force-line）");
    return finish(result);
  }

  // チェック実行: 本日分が送信済みなら何もしない
  if (opts.ifMissing && !opts.replay) {
    if (supabase.isConfigured()) {
      try {
        const rows = await supabase.select("activity_scans", `select=line_status&scan_date=eq.${date}`);
        if (rows?.[0]?.line_status === "sent") {
          result.mode = "check-ok";
          result.line = "already_sent";
          log("▶ チェック実行: 本日分は送信済み。何もしません");
          return finish(result);
        }
        log("▶ チェック実行: 本日分が未送信のため、本実行します");
      } catch (e) {
        result.warnings.push(`送信済み確認に失敗（本実行に進む）: ${e.message}`);
      }
    }
  }

  // 2〜4. 対象日の収集・要約・DB投入
  const day = await processDay(date, {
    rescan: opts.rescan,
    db: opts.db,
    missingDays: result.missingDays,
    warnings: result.warnings,
  });
  result.files = day.fileData.files.length;
  result.browser = day.browserData.total ?? day.browserData.entries.length;
  result.recent = day.recentData?.total ?? 0;
  result.powerOff = day.powerData?.total ?? 0;
  result.activities = day.activities.map((a) => `${a.type}: ${a.detail}`);
  result.gaps = day.gaps.map((g) => `${g.from}〜${g.to}`);
  result.db = day.dbStatus;

  // 5. LINE送信（後追い分は送らない）
  // 本日分が送信済みなら送らない。Claudeルーチンが遅れて17:00のWindowsタスクと重なると二重送信になるため（2026-11-13）。
  // 送信直前に確認するので、データの入れ直し（DB更新）は行われる。
  let alreadySent = false;
  if (opts.line && !opts.replay && !opts.forceLine && supabase.isConfigured()) {
    try {
      const rows = await supabase.select("activity_scans", `select=line_status&scan_date=eq.${date}`);
      alreadySent = rows?.[0]?.line_status === "sent";
    } catch (e) {
      result.warnings.push(`送信済み確認に失敗（送信に進む）: ${e.message}`);
    }
  }

  if (alreadySent) {
    result.line = "already_sent";
    log("▶ LINE送信: 本日分は送信済みのため送りません（再送する場合は --force-line）");
  } else if (!opts.line) {
    log("▶ LINE送信: スキップ");
    log("\n--- 送信予定の本文 ---\n" + day.lineText);
  } else {
    log("▶ LINE送信");
    const sent = await pushText(day.lineText);
    result.line = sent.ok ? "sent" : "failed";
    result.lineMessageId = sent.messageId;
    if (sent.ok) log(`  ✅ 送信成功 messageId=${sent.messageId}`);
    else {
      result.warnings.push(`LINE送信失敗: ${sent.error}`);
      log(`  ❌ 送信失敗: ${sent.error}`);
    }

    // 送信結果をDBに記録（DB投入が成功している場合のみ）
    if (supabase.isConfigured() && result.db.startsWith("saved")) {
      try {
        await recordLineResult({ dateStr: date, ok: sent.ok, messageId: sent.messageId });
      } catch (e) {
        result.warnings.push(`LINE送信結果の記録失敗: ${e.message}`);
      }
    }
  }

  finish(result);
  // LINE失敗・DB失敗でも収集自体は完了しているので、正常終了扱いにする
}

function finish(result) {
  console.log("\n===RESULT===");
  console.log(JSON.stringify(result, null, 2));
  console.log("===END===");
}

/** dry-run 用: DBに書き込まずに抜け日・プレースホルダー日を調べる */
async function peekMissing(today) {
  const { datesBetweenExclusive, isWeekday } = await import("./lib/date.mjs");
  const rows = await supabase.select("activity_scans", "select=scan_date,summary_text&order=scan_date.desc&limit=14");
  if (!rows?.length) return { missing: [], placeholders: [] };
  const known = new Set(rows.map((r) => r.scan_date));
  const placeholders = rows
    .filter((r) => r.scan_date < today && isWeekday(r.scan_date) && r.summary_text?.startsWith("PC未稼働のため自動収集なし"))
    .map((r) => r.scan_date);
  const missing = datesBetweenExclusive(rows[0].scan_date, today).filter((d) => isWeekday(d) && !known.has(d));
  return { missing, placeholders };
}

main().catch((e) => {
  console.error(`\n❌ 中断: ${e.message}`);
  console.log("\n===RESULT===");
  console.log(JSON.stringify({ error: e.message }, null, 2));
  console.log("===END===");
  process.exit(1);
});
