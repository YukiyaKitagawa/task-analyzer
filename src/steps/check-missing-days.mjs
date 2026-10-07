/**
 * PC未稼働などでスケジュールタスクが動かなかった平日を検出し、
 * 「要確認」の draft レコードを補完する。
 */
import { select, insertIgnore } from "../lib/supabase.mjs";
import { datesBetweenExclusive, isWeekday } from "../lib/date.mjs";

const PLACEHOLDER = "PC未稼働のため自動収集なし。手動で作業内容を確認してください。";

/**
 * @param {{ today: string }} opts 今日の日付（今日自身は対象外）
 * @returns {Promise<{missing: string[], inserted: string[], placeholders: string[]}>}
 *   placeholders: 過去にプレースホルダーのまま残っている平日（後追いスキャンの対象）
 */
export async function checkMissingWeekdays({ today }) {
  const rows = await select("activity_scans", "select=scan_date,summary_text&order=scan_date.desc&limit=14");
  if (!rows?.length) return { missing: [], inserted: [], placeholders: [] };

  const known = new Set(rows.map((r) => r.scan_date));
  const latest = rows[0].scan_date;
  const placeholders = rows
    .filter((r) => r.scan_date < today && isWeekday(r.scan_date) && r.summary_text === PLACEHOLDER)
    .map((r) => r.scan_date);

  // 直近の記録日の翌日 〜 昨日 のうち、平日でレコードがない日
  const missing = datesBetweenExclusive(latest, today).filter(
    (d) => isWeekday(d) && !known.has(d)
  );

  if (missing.length === 0) return { missing: [], inserted: [], placeholders };

  const inserted = await insertIgnore(
    "activity_scans",
    missing.map((scan_date) => ({
      scan_date,
      file_count: 0,
      browser_count: 0,
      summary_text: PLACEHOLDER,
      review_status: "draft",
    })),
    "scan_date"
  );

  return { missing, inserted: inserted.map((r) => r.scan_date), placeholders };
}
