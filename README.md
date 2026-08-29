# TaskAnalyzer

日次の活動ログ（ファイル操作・ブラウザ履歴）を収集し、要約して Supabase に保存し、LINE に通知する。

---

## 1. 使い方

```bash
node src/daily.mjs
```

これだけで「抜け日の補完 → スキャン → 要約 → Supabase投入 → LINE送信 → 送信結果の記録」まで完了する。

| コマンド | 用途 |
|---|---|
| `node src/daily.mjs` | 通常実行（定期タスクが呼ぶのはこれ） |
| `node src/daily.mjs --dry-run` | DB投入もLINE送信もせず、送信本文だけ確認する |
| `node src/daily.mjs --no-line` | DBには入れるがLINEは送らない |
| `node src/daily.mjs --date 2026-08-27` | 保存済みJSONから過去日をやり直す（再スキャンはしない） |

実行すると標準出力の末尾に `===RESULT===` ブロックが出る。**結果確認はこのJSONだけ読めばよい。**

```json
{
  "date": "2026-08-28",
  "files": 20,
  "browser": 59,
  "db": "saved (files=20, browser=59)",
  "line": "sent",
  "gaps": ["08:07〜11:38"],
  "missingDays": [],
  "warnings": []
}
```

---

## 2. セットアップ

`.env` に以下を設定する（`.env.example` 参照。`.gitignore` 済み）。

| 変数 | 取得元 |
|---|---|
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE Developers > Messaging API |
| `LINE_DESTINATION_USER_ID` | 送信先ユーザーID |
| `SUPABASE_URL` | `https://jkacguhaabaqtrjaahgl.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase ダッシュボード > Project Settings > API Keys |

`SUPABASE_SERVICE_ROLE_KEY` は RLS を貫通する全権限キーなので、`.env` の外に出さないこと。
未設定でもスキャンと要約は動き、DB投入だけスキップされる（後から `--date` で投入し直せる）。

---

## 3. ファイル構成

```
src/
├── daily.mjs                    # 唯一のエントリポイント
├── send-line.mjs                # 手動でLINEを1通送るCLI
├── lib/
│   ├── paths.mjs                # プロジェクトパス解決
│   ├── env.mjs                  # .env読み込み
│   ├── date.mjs                 # 日付・和暦形式の変換
│   ├── supabase.mjs             # PostgREST 最小クライアント
│   └── parse-time-input.mjs     # LINE返信のパーサ（Edge Function側の参照実装）
└── steps/
    ├── check-missing-days.mjs   # 実行されなかった平日を検出して補完
    ├── scan-files.mjs           # OneDriveの更新ファイル収集
    ├── scan-browser.mjs         # Chrome/Edge/Brave 履歴収集
    ├── summarize.mjs            # 活動推定・要約Markdown・LINE本文の確定
    ├── save-to-db.mjs           # Supabaseへ直接投入
    └── notify-line.mjs          # LINE Messaging API 送信

output/
├── 2026-08/                     # 年月ごと
│   ├── files-2026-08-28.json
│   ├── browser-2026-08-28.json
│   └── summary-2026-08-28.md
└── _archive-sql/                # 旧方式で生成していたSQL（参照用）
```

各 step は純粋な関数として `daily.mjs` から呼ばれる。step 単体を直接 `node` で実行する必要はない。

---

## 4. 設計上の決めごと

1. **DBへは Node から直接書く。** 以前は SQL ファイルを生成し、それを人が Supabase に転記していた。数万文字の転記が毎日発生し、取りこぼしの原因になっていたため廃止した。
2. **LINE本文は `summarize.mjs` が完成品として返す。** 呼び出し側が文面を組み直さない。毎日同じ書式になる。
3. **認証URLはクエリを落として保存する。** ブラウザ履歴には OAuth のトークンや認可コードを含むURLが混ざるため、`scan-browser.mjs` でオリジン＋パスのみに切り詰めてから保存する。
4. **同じ日を何度実行してもよい。** 明細は `scan_id` 単位で入れ直す。`review_status` と LINE 送信記録は上書きしない。
5. **LINE送信やDB投入が失敗しても中断しない。** 収集結果は必ず `output/` に残り、`--date` で復旧できる。

---

## 5. 関連

- レポートサイト: <https://yukiyakitagawa.github.io/task-analyzer/report/>
- Supabase: NAGANO プロジェクト（`jkacguhaabaqtrjaahgl`）
- LINE返信の自動記録: Supabase Edge Function `line-webhook`

---

## まとめ

1. 日次実行は `node src/daily.mjs` の一発。結果は末尾の `===RESULT===` JSON を読む。
2. Supabase への投入は Node から直接行うため、SQL の手動転記は不要。
3. `.env` に `SUPABASE_SERVICE_ROLE_KEY` を入れると DB 投入まで自動になる。未設定でも収集・要約は動く。
4. 失敗しても `output/` にデータが残り、`--date YYYY-MM-DD` でやり直せる。
