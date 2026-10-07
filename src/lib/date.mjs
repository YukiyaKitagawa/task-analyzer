/** Date → "YYYY-MM-DD"（ローカル時刻基準） */
export function toDateStr(d = new Date()) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

/** "YYYY-MM-DD" → Date（ローカル 00:00） */
export function fromDateStr(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** その日の 08:00（スキャン開始時刻） */
export function scanStartOf(dateStr) {
  const d = fromDateStr(dateStr);
  d.setHours(8, 0, 0, 0);
  return d;
}

/** その日の終わり＝翌日 00:00（この時刻は含まない） */
export function scanEndOf(dateStr) {
  const d = fromDateStr(dateStr);
  d.setDate(d.getDate() + 1);
  return d;
}

/** 土日なら false */
export function isWeekday(dateStr) {
  const day = fromDateStr(dateStr).getDay();
  return day >= 1 && day <= 5;
}

/** from（含まない）〜 to（含まない）の日付文字列を列挙 */
export function datesBetweenExclusive(fromStr, toStr) {
  const out = [];
  const cur = fromDateStr(fromStr);
  const end = fromDateStr(toStr);
  cur.setDate(cur.getDate() + 1);
  while (cur < end) {
    out.push(toDateStr(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

/**
 * toLocaleString("ja-JP") 形式 "2026/8/28 13:30:27" を
 * ISO8601（+09:00）に変換する。パースできなければ null。
 */
export function jaDateToIso(ja) {
  const m = String(ja).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\D+(\d{1,2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return (
    `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}` +
    `T${h.padStart(2, "0")}:${mi}:${s}+09:00`
  );
}
