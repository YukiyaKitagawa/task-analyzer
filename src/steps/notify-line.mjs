/**
 * LINE Messaging API へのテキスト送信（MCP不使用・組み込みfetchのみ）。
 */
import { getEnv } from "../lib/env.mjs";
import { describeFetchError } from "../lib/fetch-error.mjs";

const PUSH_ENDPOINT = "https://api.line.me/v2/bot/message/push";

/**
 * 送信は失敗しても例外を投げない。パイプラインを止めないため。
 * @returns {Promise<{ok: boolean, messageId: string|null, error: string|null}>}
 */
export async function pushText(text) {
  const token = getEnv("LINE_CHANNEL_ACCESS_TOKEN");
  const userId = getEnv("LINE_DESTINATION_USER_ID");

  if (!token || !userId) {
    return { ok: false, messageId: null, error: ".env に LINE_CHANNEL_ACCESS_TOKEN / LINE_DESTINATION_USER_ID がありません" };
  }

  try {
    const res = await fetch(PUSH_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ to: userId, messages: [{ type: "text", text }] }),
    });

    if (!res.ok) {
      return { ok: false, messageId: null, error: `LINE API ${res.status}: ${(await res.text()).slice(0, 300)}` };
    }

    const json = await res.json().catch(() => ({}));
    return { ok: true, messageId: json?.sentMessages?.[0]?.id ?? null, error: null };
  } catch (e) {
    return { ok: false, messageId: null, error: describeFetchError(e) };
  }
}
