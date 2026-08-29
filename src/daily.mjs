#!/usr/bin/env node
/**
 * daily.mjs — 日次活動ログの唯一のエントリポイント
 *
 *   node src/daily.mjs                     通常実行（抜け日補完→スキャン→要約→DB投入→LINE送信）
 *   node src/daily.mjs --dry-run           DB投入とLINE送信をせず、本文だけ確認する
 *   node src/daily.mjs --no-line           LINE送信だけ止める（DBには入れる）
 *   node src/daily.mjs --date 2026-08-27   保存済みJSONから過去日をやり直す（再スキャンはしない）
 *
 * 標準出力の末尾に ===RESULT=== ブロックで結果JSONを出す。
 * 実行結果の確認はそれだけ読めばよい。
 */
import fs from "node:fs/promises";
import path from "node:path";

import { outputDirFor, outputRoot } from "./lib/paths.mjs";
import { toDateStr, scanStartOf } from "./lib/date.mjs";
import { loadEnv } from "./lib/env.mjs";
import * as supabase from "./lib/supabase.mjs";

import { scanFiles } from "./steps/scan-files.mjs";
import { scanBrowser } from "./steps/scan-browser.mjs";
import { summarize } from "./steps/summarize.mjs";
import { saveScan, recordLineResult } from "./steps/save-to-db.mjs";
import { checkMissingWeekdays } from "./steps/check-missing-days.mjs";
import { pushText } from "./steps/notify-line.mjs";

loadEnv();

function parseArgs(argv) {
  const opts = { date: toDateStr(), dryRun: false, line: true, db: true, replay: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") { opts.dryRun = true; opts.line = false; opts.db = false; }
    else if (a === "--no-line") opts.line = false;
    else if (a === "--no-db") opts.db = false;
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { date } = opts;
  const dir = outputDirFor(date);
  const filesJson = path.join(dir, `files-${date}.json`);
  const browserJson = path.join(dir, `browser-${date}.json`);

  const result = {
    date,
    mode: opts.replay ? "replay" : opts.dryRun ? "dry-run" : "normal",
    files: 0,
    browser: 0,
    activities: [],
    gaps: [],
    missingDays: [],
    db: "skipped",
    line: "skipped",
    lineMessageId: null,
    warnings: [],
  };

  // 1. 抜けた平日の補完
  if (opts.db && supabase.isConfigured() && !opts.replay) {
    try {
      const { missing } = await checkMissingWeekdays({ today: date });
      result.missingDays = missing;
      log(missing.length ? `▶ 未処理の平日 ${missing.length}件を補完: ${missing.join(", ")}` : "▶ 未処理の平日なし");
    } catch (e) {
      result.warnings.push(`抜け日チェック失敗: ${e.message}`);
      log(`  ⚠ 抜け日チェック失敗: ${e.message}`);
    }
  }

  // 2. 収集（過去日の再実行では保存済みJSONを使う）
  let fileData, browserData;
  if (opts.replay) {
    log(`▶ 保存済みデータを読み込み（${date}）`);
    fileData = await readJsonIfExists(filesJson, path.join(outputRoot, `scan-${date}.json`));
    browserData = await readJsonIfExists(browserJson, path.join(outputRoot, `browser-${date}.json`));
    if (!fileData) throw new Error(`${date} のスキャン結果が output/ に見つかりません`);
    browserData ??= { entries: [], byTag: {}, total: 0 };
  } else {
    const since = scanStartOf(date);
    log(`▶ ファイルスキャン（${date} 08:00〜）`);
    fileData = await scanFiles({ dateStr: date, since });
    log(`  ✅ ${fileData.files.length}件`);

    log("▶ ブラウザ履歴");
    browserData = scanBrowser({ dateStr: date, since });
    result.warnings.push(...browserData.warnings);
    for (const w of browserData.warnings) log(`  ⚠ ${w}`);
    log(`  ✅ ${browserData.total}件（重複排除済み）`);

    await fs.writeFile(filesJson, JSON.stringify(fileData, null, 2), "utf-8");
    await fs.writeFile(browserJson, JSON.stringify(browserData, null, 2), "utf-8");
  }

  result.files = fileData.files.length;
  result.browser = browserData.total ?? browserData.entries.length;

  // 3. 要約とLINE本文の確定
  log("▶ 活動要約");
  const { markdown, lineText, activities, gaps } = summarize({
    dateStr: date,
    fileData,
    browserData,
    missingDays: result.missingDays,
  });
  result.activities = activities.map((a) => `${a.type}: ${a.detail}`);
  result.gaps = gaps.map((g) => `${g.from}〜${g.to}`);

  const summaryPath = path.join(dir, `summary-${date}.md`);
  await fs.writeFile(summaryPath, markdown, "utf-8");
  log(`  ✅ ${summaryPath}`);

  // 4. Supabase投入
  if (!opts.db) {
    log("▶ DB投入: スキップ");
  } else if (!supabase.isConfigured()) {
    result.db = "not_configured";
    result.warnings.push("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 未設定のためDB未投入（後で --date で再実行可）");
    log("▶ DB投入: .env未設定のためスキップ");
  } else {
    try {
      const saved = await saveScan({ dateStr: date, fileData, browserData, summaryMarkdown: markdown, gaps });
      result.db = `saved (files=${saved.files}, browser=${saved.browsers})`;
      log(`  ✅ DB投入完了 scan_id=${saved.scanId}`);
    } catch (e) {
      result.db = "failed";
      result.warnings.push(`DB投入失敗: ${e.message}`);
      log(`  ❌ DB投入失敗: ${e.message}`);
    }
  }

  // 5. LINE送信
  if (!opts.line) {
    log("▶ LINE送信: スキップ");
    log("\n--- 送信予定の本文 ---\n" + lineText);
  } else {
    log("▶ LINE送信");
    const sent = await pushText(lineText);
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

  console.log("\n===RESULT===");
  console.log(JSON.stringify(result, null, 2));
  console.log("===END===");

  // LINE失敗・DB失敗でも収集自体は完了しているので、正常終了扱いにする
}

main().catch((e) => {
  console.error(`\n❌ 中断: ${e.message}`);
  console.log("\n===RESULT===");
  console.log(JSON.stringify({ error: e.message }, null, 2));
  console.log("===END===");
  process.exit(1);
});
