/**
 * Windows「最近使った項目」から、指定時刻以降に開いたファイルを収集する。
 * 読み取りのみ。ショートカット(.lnk)の更新時刻＝最後に開いた時刻、リンク先＝開いたファイル。
 * 注意: 同じファイルは最後に開いた1回分しか残らない。
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

const RECENT_DIR = path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Recent");

// 活動要約に載せない項目（スクショ・Teams通知など）
const SKIP_NAME = /^(ms-screenclip|msteamssystem)/i;

const PS_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$sh = New-Object -ComObject WScript.Shell
$since = [DateTimeOffset]::FromUnixTimeMilliseconds($env:TA_SINCE_MS).LocalDateTime
$until = [DateTimeOffset]::FromUnixTimeMilliseconds($env:TA_UNTIL_MS).LocalDateTime
$out = foreach ($f in Get-ChildItem -LiteralPath $env:TA_RECENT_DIR -Filter *.lnk -File) {
  if ($f.LastWriteTime -lt $since -or $f.LastWriteTime -ge $until) { continue }
  try { $t = $sh.CreateShortcut($f.FullName).TargetPath } catch { continue }
  if (-not $t) { continue }
  [pscustomobject]@{ name = $f.BaseName; target = $t; ms = [DateTimeOffset]::new($f.LastWriteTime).ToUnixTimeMilliseconds() }
}
@($out) | ConvertTo-Json -Compress
`;

/**
 * @param {{ dateStr: string, since: Date }} opts
 * @returns {{date: string, since: string, entries: Array, total: number, warnings: string[]}}
 */
export function scanRecent({ dateStr, since, until }) {
  const untilMs = until ? until.getTime() : Date.now() + 86_400_000;
  const warnings = [];
  let rows = [];
  try {
    const raw = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PS_SCRIPT],
      {
        encoding: "utf-8",
        env: { ...process.env, TA_SINCE_MS: String(since.getTime()), TA_UNTIL_MS: String(untilMs), TA_RECENT_DIR: RECENT_DIR },
        timeout: 60_000,
      }
    ).trim();
    if (raw && raw !== "null") {
      const parsed = JSON.parse(raw);
      rows = Array.isArray(parsed) ? parsed : [parsed];
    }
  } catch (e) {
    warnings.push(`最近使った項目の取得失敗: ${e.message.split("\n")[0]}`);
  }

  const entries = rows
    .filter((r) => !SKIP_NAME.test(r.name))
    .map((r) => {
      const ext = path.extname(r.target).toLowerCase();
      return {
        name: path.basename(r.target),
        path: r.target,
        ext,
        isDir: ext === "",
        openedAt: new Date(r.ms).toLocaleString("ja-JP"),
        openedMs: r.ms,
      };
    })
    .sort((a, b) => a.openedMs - b.openedMs);

  return { date: dateStr, since: since.toISOString(), entries, total: entries.length, warnings };
}
