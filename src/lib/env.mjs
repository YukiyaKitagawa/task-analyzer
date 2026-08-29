import fs from "node:fs";
import path from "node:path";
import { projectRoot } from "./paths.mjs";

let loaded = false;

/** .env を読み込む（dotenv不使用）。既存の環境変数は上書きしない。 */
export function loadEnv() {
  if (loaded) return;
  loaded = true;

  const envPath = path.join(projectRoot, ".env");
  if (!fs.existsSync(envPath)) return;

  for (const line of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/);
    if (!m) continue;

    let value = m[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

export function getEnv(name) {
  loadEnv();
  const v = process.env[name];
  return v && v.trim() ? v.trim() : null;
}

export function requireEnv(name, hint = "") {
  const v = getEnv(name);
  if (!v) {
    throw new Error(`.env に ${name} が設定されていません${hint ? `。${hint}` : ""}`);
  }
  return v;
}
