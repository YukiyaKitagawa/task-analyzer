import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

export const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);

export const outputRoot = path.join(projectRoot, "output");

/** output/2026-08/ のように年月フォルダに分けて保存する */
export function outputDirFor(dateStr) {
  const dir = path.join(outputRoot, dateStr.slice(0, 7));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function outputPath(dateStr, fileName) {
  return path.join(outputDirFor(dateStr), fileName);
}
