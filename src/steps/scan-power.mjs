/**
 * Windows イベントログ(System)から、PCが止まっていた区間（スリープ・シャットダウン）を求める。
 * 読み取りのみ・管理者権限不要。操作がない時間が「離席」か「PC停止」かの区別に使う。
 *
 *   停止の開始: Kernel-Power 42（スリープ）/ Kernel-General 13（シャットダウン）
 *   稼働の再開: Power-Troubleshooter 1（スリープ復帰）/ Kernel-General 12（起動）
 */
import { execFileSync } from "node:child_process";

const LOOKBACK_MS = 3 * 86_400_000; // 日をまたいで停止していた場合に備え、前日以前から読む

const PS_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$from = [DateTimeOffset]::FromUnixTimeMilliseconds($env:TA_FROM_MS).LocalDateTime
$to = [DateTimeOffset]::FromUnixTimeMilliseconds($env:TA_TO_MS).LocalDateTime
$ev = Get-WinEvent -FilterHashtable @{
  LogName='System'; StartTime=$from; EndTime=$to
  ProviderName='Microsoft-Windows-Kernel-Power','Microsoft-Windows-Power-Troubleshooter','Microsoft-Windows-Kernel-General'
  Id=1,12,13,42
} -ErrorAction SilentlyContinue
$out = foreach ($e in $ev) {
  $kind = $null
  if ($e.ProviderName -eq 'Microsoft-Windows-Kernel-Power' -and $e.Id -eq 42) { $kind = 'sleep' }
  elseif ($e.ProviderName -eq 'Microsoft-Windows-Kernel-General' -and $e.Id -eq 13) { $kind = 'shutdown' }
  elseif ($e.ProviderName -eq 'Microsoft-Windows-Power-Troubleshooter' -and $e.Id -eq 1) { $kind = 'resume' }
  elseif ($e.ProviderName -eq 'Microsoft-Windows-Kernel-General' -and $e.Id -eq 12) { $kind = 'boot' }
  if ($kind) { [pscustomobject]@{ kind = $kind; ms = [DateTimeOffset]::new($e.TimeCreated).ToUnixTimeMilliseconds() } }
}
@($out) | ConvertTo-Json -Compress
`;

/** 停止開始/再開イベントを時刻順に並べ、停止区間 [from,to) に変換する */
export function pairOffIntervals(events, windowStartMs, windowEndMs) {
  const sorted = [...events].sort((a, b) => a.ms - b.ms);
  const intervals = [];
  let offAt = null;
  let offKind = null;
  for (const e of sorted) {
    if (e.kind === "sleep" || e.kind === "shutdown") {
      if (offAt === null) { offAt = e.ms; offKind = e.kind; }
    } else if (offAt !== null) {
      intervals.push({ fromMs: offAt, toMs: e.ms, kind: offKind });
      offAt = null;
    }
  }
  if (offAt !== null) intervals.push({ fromMs: offAt, toMs: windowEndMs, kind: offKind });

  // 対象日に重なる部分だけにクリップ
  return intervals
    .filter((i) => i.toMs > windowStartMs && i.fromMs < windowEndMs)
    .map((i) => ({
      kind: i.kind,
      fromMs: Math.max(i.fromMs, windowStartMs),
      toMs: Math.min(i.toMs, windowEndMs),
    }));
}

/**
 * @param {{ dateStr: string, since: Date, until: Date }} opts since/until はその日の 00:00 〜 翌 00:00 を渡す
 * @returns {{date: string, offIntervals: Array, total: number, warnings: string[]}}
 */
export function scanPower({ dateStr, since, until }) {
  const warnings = [];
  let events = [];
  try {
    const raw = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PS_SCRIPT],
      {
        encoding: "utf-8",
        env: {
          ...process.env,
          TA_FROM_MS: String(since.getTime() - LOOKBACK_MS),
          TA_TO_MS: String(until.getTime()),
        },
        timeout: 60_000,
      }
    ).trim();
    if (raw && raw !== "null") {
      const parsed = JSON.parse(raw);
      events = Array.isArray(parsed) ? parsed : [parsed];
    }
  } catch (e) {
    warnings.push(`電源ログの取得失敗: ${e.message.split("\n")[0]}`);
  }

  const offIntervals = pairOffIntervals(events, since.getTime(), until.getTime()).map((i) => ({
    ...i,
    from: new Date(i.fromMs).toLocaleString("ja-JP"),
    to: new Date(i.toMs).toLocaleString("ja-JP"),
  }));

  return { date: dateStr, offIntervals, total: offIntervals.length, warnings };
}
