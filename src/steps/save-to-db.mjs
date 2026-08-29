/**
 * スキャン結果を Supabase に直接投入する。
 * （旧 export-for-db.mjs は .sql を書き出すだけで、人が中身を転記する必要があった）
 */
import { upsertOne, insertMany, remove, update } from "../lib/supabase.mjs";
import { jaDateToIso } from "../lib/date.mjs";
import { sanitizeUrl } from "./scan-browser.mjs";

const BROWSER_LOG_LIMIT = 200;

export async function saveScan({ dateStr, fileData, browserData, summaryMarkdown, gaps }) {
  const scan = await upsertOne(
    "activity_scans",
    {
      scan_date: dateStr,
      file_count: fileData.files.length,
      browser_count: browserData.total,
      summary_text: summaryMarkdown.slice(0, 10000),
      gaps: gaps ?? [],
      // review_status は payload に入れない。
      // 入れると再実行のたびにレビュー済みの日が draft に戻ってしまう。
      // 新規挿入時は列のデフォルト 'draft' が入る。
    },
    "scan_date"
  );

  if (!scan?.id) throw new Error("activity_scans の upsert に失敗しました");
  const scanId = scan.id;

  // 同じ日を再実行しても重複しないよう、明細は入れ直す
  await remove("file_logs", `scan_id=eq.${scanId}`);
  await remove("browser_logs", `scan_id=eq.${scanId}`);

  const fileRows = fileData.files
    .map((f) => ({
      scan_id: scanId,
      file_name: f.name,
      file_path: f.path,
      extension: f.ext,
      category: f.category,
      size_kb: f.sizeKB,
      modified_at: jaDateToIso(f.modified),
    }))
    .filter((r) => r.modified_at);

  const browserRows = browserData.entries
    .slice(0, BROWSER_LOG_LIMIT)
    .map((e) => ({
      scan_id: scanId,
      browser: e.browser,
      // 保存済みJSONを --date で再投入する場合、スキャン時の無害化を経ていない
      // 認証URLが混ざりうるので、書き込み直前にもう一度落とす
      url: sanitizeUrl(e.url),
      title: e.title,
      site_tag: e.siteTag || "",
      visit_count: e.visitCount || 1,
      visited_at: jaDateToIso(e.visitedAt),
    }))
    .filter((r) => r.visited_at);

  const files = await insertMany("file_logs", fileRows);
  const browsers = await insertMany("browser_logs", browserRows);

  return { scanId, files, browsers };
}

export async function recordLineResult({ dateStr, ok, messageId }) {
  const patch = ok
    ? { line_status: "sent", line_sent_at: new Date().toISOString(), line_message_id: messageId ?? null }
    : { line_status: "failed" };
  await update("activity_scans", `scan_date=eq.${dateStr}`, patch);
  return patch.line_status;
}
