#!/usr/bin/env node
/**
 * 単発でLINEにテキストを送るためのCLI。
 * 日次パイプラインからの送信は daily.mjs が行うので、ここは手動送信専用。
 *
 *   node src/send-line.mjs "送信したいメッセージ"
 */
import { pushText } from "./steps/notify-line.mjs";

const text = process.argv[2];
if (!text) {
  console.error("❌ 送信テキストを引数で指定してください");
  process.exit(1);
}

const result = await pushText(text);
if (result.ok) {
  console.log(`✅ LINE送信成功 messageId=${result.messageId ?? "(不明)"}`);
} else {
  console.error(`❌ LINE送信失敗: ${result.error}`);
  process.exit(1);
}
