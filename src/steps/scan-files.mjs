/**
 * OneDrive配下から、指定時刻以降に更新されたファイルを収集して分類する。
 */
import fs from "node:fs/promises";
import path from "node:path";

export const SCAN_ROOT = "C:\\Users\\yukiy\\OneDrive - 永野建設(株)";

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".venv", "__pycache__", ".cache",
  "$RECYCLE.BIN", "System Volume Information", ".tmp",
]);

// 一時ファイル・作業用バイナリなど、活動要約に載せない拡張子
const SKIP_EXTENSIONS = new Set([
  ".tmp", ".log", ".lock", ".lnk", ".crdownload",
  ".kin", ".kss", ".key", ".nbc", ".nbi", ".tsv",
  ".psd", ".ai", ".fig",
  ".zip", ".rar", ".7z",
]);

const EXT_CATEGORY = {
  ".xlsx": "集計・表計算", ".xls": "集計・表計算", ".xlsm": "集計・表計算",
  ".pptx": "資料作成", ".ppt": "資料作成",
  ".docx": "文書作成", ".doc": "文書作成", ".txt": "文書作成", ".md": "文書作成",
  ".pdf": "文書", ".xdw": "文書",
  ".png": "画像", ".jpg": "画像", ".jpeg": "画像", ".gif": "画像", ".svg": "画像", ".webp": "画像",
  ".mp4": "動画", ".mov": "動画", ".avi": "動画",
  // CAD
  ".sfc": "CAD", ".ant": "CAD", ".dwg": "CAD", ".dxf": "CAD",
  // 設計
  ".step": "設計", ".stl": "設計", ".ifc": "設計", ".rvt": "設計", ".skp": "設計", ".sketch": "設計",
  ".p21": "設計", ".kstr": "設計", ".ksar": "設計", ".ksnx": "設計", ".nxpg": "設計",
  // 測量・点群
  ".las": "測量", ".csv": "測量", ".sim": "測量", ".kspg": "測量", ".kspc": "点群",
  ".js": "開発", ".ts": "開発", ".py": "開発", ".html": "開発", ".css": "開発", ".json": "開発",
  ".eml": "メール", ".msg": "メール",
};

function categorize(ext) {
  return EXT_CATEGORY[ext.toLowerCase()] || "その他";
}

async function walk(dir, sinceMs, untilMs, results) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      await walk(full, sinceMs, untilMs, results);
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (SKIP_EXTENSIONS.has(ext)) continue;

    try {
      const stat = await fs.stat(full);
      if (stat.mtimeMs < sinceMs || stat.mtimeMs >= untilMs) continue;
      results.push({
        name: entry.name,
        path: full,
        ext,
        category: categorize(ext),
        modified: new Date(stat.mtimeMs).toLocaleString("ja-JP"),
        modifiedMs: stat.mtimeMs,
        sizeKB: Math.round(stat.size / 1024),
      });
    } catch {
      // アクセス権なし等は黙って飛ばす
    }
  }
}

/**
 * @param {{ dateStr: string, since: Date, until?: Date }} opts until 省略時は上限なし
 * @returns {Promise<{files: Array, byCategory: Object, scanRoot: string, since: string}>}
 */
export async function scanFiles({ dateStr, since, until }) {
  const files = [];
  await walk(SCAN_ROOT, since.getTime(), until ? until.getTime() : Infinity, files);
  files.sort(
    (a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)
  );

  const byCategory = {};
  for (const f of files) (byCategory[f.category] ??= []).push(f);

  return { date: dateStr, scanRoot: SCAN_ROOT, since: since.toISOString(), files, byCategory };
}
