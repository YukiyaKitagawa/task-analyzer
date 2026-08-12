/**
 * send-line.mjs
 * LINE Messaging API に直接HTTPリクエストでテキストメッセージを送信する。
 * MCP不要。Node.js 18以降の組み込みfetchを使用。
 *
 * 使い方:
 *   node src/send-line.mjs "送信したいメッセージ"
 */

import fs from "fs";
import path from "path";

// .envから環境変数を読み込む（dotenvなし）
function loadEnv() {
  const envPath = path.join(path.dirname(new URL(import.meta.url).pathname.substring(1)), "..", ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf-8").split("\n");
  for (const line of lines) {
    const m = line.match(/^([^=]+)=(.*)$/);
    if (m) process.env[m[1].trim()] = m[2].trim();
  }
}

loadEnv();

const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const USER_ID = process.env.LINE_DESTINATION_USER_ID;

if (!TOKEN || !USER_ID) {
  console.error("❌ .env に LINE_CHANNEL_ACCESS_TOKEN / LINE_DESTINATION_USER_ID が設定されていません");
  process.exit(1);
}

const text = process.argv[2];
if (!text) {
  console.error("❌ 送信テキストを引数で指定してください");
  process.exit(1);
}

async function sendLine(message) {
  const res = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({
      to: USER_ID,
      messages: [{ type: "text", text: message }],
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LINE API エラー ${res.status}: ${body}`);
  }

  const json = await res.json();
  return json;
}

try {
  const result = await sendLine(text);
  const msgId = result?.sentMessages?.[0]?.id ?? "(不明)";
  console.log(`✅ LINE送信成功 messageId=${msgId}`);
  process.exit(0);
} catch (e) {
  console.error(`❌ LINE送信失敗: ${e.message}`);
  process.exit(1);
}
