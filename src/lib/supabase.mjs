/**
 * Supabase (PostgREST) への最小クライアント。
 * SQLファイルを人手で転記する必要をなくすためのもの。
 *
 * .env に以下が必要:
 *   SUPABASE_URL=https://xxxx.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY=eyJ...
 */
import { getEnv } from "./env.mjs";
import { describeFetchError } from "./fetch-error.mjs";

const CHUNK_SIZE = 200;

export function isConfigured() {
  return Boolean(getEnv("SUPABASE_URL") && getEnv("SUPABASE_SERVICE_ROLE_KEY"));
}

function credentials() {
  const url = getEnv("SUPABASE_URL");
  const key = getEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new Error(
      ".env に SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定です（README.md 参照）"
    );
  }
  return { url: url.replace(/\/+$/, ""), key };
}

async function request(method, pathAndQuery, { body, prefer } = {}) {
  const { url, key } = credentials();
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
  if (prefer) headers.Prefer = prefer;

  const res = await fetch(`${url}/rest/v1/${pathAndQuery}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch((e) => {
    throw new Error(describeFetchError(e), { cause: e });
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Supabase ${method} ${pathAndQuery} → ${res.status}: ${text.slice(0, 500)}`);
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function select(table, query = "") {
  return request("GET", `${table}${query ? `?${query}` : ""}`);
}

/** 単一行を upsert して、確定した行を返す */
export async function upsertOne(table, row, onConflict) {
  const rows = await request("POST", `${table}?on_conflict=${onConflict}`, {
    body: [row],
    prefer: "resolution=merge-duplicates,return=representation",
  });
  return rows?.[0] ?? null;
}

/** 競合時は何もしない挿入。挿入された行のみ返る */
export async function insertIgnore(table, rows, onConflict) {
  if (rows.length === 0) return [];
  const out = await request("POST", `${table}?on_conflict=${onConflict}`, {
    body: rows,
    prefer: "resolution=ignore-duplicates,return=representation",
  });
  return out ?? [];
}

/** 大量行を分割して挿入する */
export async function insertMany(table, rows) {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    await request("POST", table, { body: chunk, prefer: "return=minimal" });
    inserted += chunk.length;
  }
  return inserted;
}

export function update(table, query, patch) {
  return request("PATCH", `${table}?${query}`, {
    body: patch,
    prefer: "return=representation",
  });
}

export function remove(table, query) {
  return request("DELETE", `${table}?${query}`, { prefer: "return=minimal" });
}
