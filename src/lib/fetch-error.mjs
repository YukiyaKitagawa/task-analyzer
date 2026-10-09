/** fetch failed の本当の原因（e.cause の code / message）をメッセージに含める */
export function describeFetchError(e) {
  const c = e?.cause;
  const detail = c ? [c.code, c.message].filter(Boolean).join(" ") : "";
  return detail ? `${e.message} (${detail})` : String(e?.message ?? e);
}
