# TaskAnalyzer — 日次活動ログ要約 & LINE通知

## 概要
毎営業日17:00にローカルの活動ログ（ファイル操作・ブラウザ履歴）を収集し、拡張子分析ベースで要約を作成、Supabaseに保存してLINE通知するシステム。

## 実行方法
```bash
node src/daily.mjs
```
定期タスクが呼ぶのはこれ1本。末尾の `===RESULT===` JSON に実行結果がまとまって出る。
オプションは README.md を参照。

## 技術スタック
- ランタイム: Node.js（依存は better-sqlite3 のみ）
- LINE通知: Messaging API へ fetch で直接POST（MCP不使用）
- Supabase投入: PostgREST へ fetch で直接POST（service_role キー使用、MCP不使用）
- ブラウザ履歴: Chrome/Edge/Brave の SQLite DB を一時コピーして読み取り
- スケジュール: Claude Code scheduled tasks（16:30 本実行）＋ Windows タスクスケジューラ（17:00 `--if-missing` チェック）

## ファイル構成
```
TaskAnalyzer/
├── CLAUDE.md      # 本ファイル（設計・決定事項）
├── README.md      # 使い方・セットアップ・構成
├── PROGRESS.md    # 作業ログ
├── docs/          # 手順書・レポートサイト
├── src/
│   ├── daily.mjs  # 唯一のエントリポイント
│   ├── lib/       # 共通処理（paths / env / date / supabase）
│   └── steps/     # 各処理段（scan / summarize / save-to-db / notify-line ほか）
└── output/YYYY-MM/  # 収集JSONと要約Markdown（年月別）
```

## Supabase（プロジェクト: NAGANO / jkacguhaabaqtrjaahgl）
- `activity_scans`: 日次スキャン実行記録（日付、件数、要約テキスト、gaps、レビュー状態）
- `file_logs`: ファイル操作ログ（scan_id参照、名前、パス、拡張子、カテゴリ、サイズ、更新時刻）
- `browser_logs`: ブラウザ履歴ログ（scan_id参照、ブラウザ名、URL、タイトル、サイトタグ、閲覧時刻）
- LINE送信記録: `line_sent_at`, `line_message_id`, `line_status` (activity_scansに追加)
- LINE返信の反映: `work_location`, `main_task`（Edge Function `line-webhook` が書き込む）
- RLS有効。パイプラインからの投入は service_role キーで PostgREST 経由。

## 決定事項
- 2026-06-24: プロジェクト開始。Node.js ベースで構築。
- 2026-06-24: ログデータはSupabase（NAGANOプロジェクト）に保存。分析はログ蓄積後に詳細設計。
- 2026-06-24: ブラウザはChrome/Edge/Brave 3つを対象。
- 2026-08-13: LINE送信をMCPからHTTP直接呼び出しに変更。
- 2026-08-29: エントリポイントを `src/daily.mjs` 1本に集約。理由は下記。
  - **SQLの手動転記を廃止。** 旧 `export-for-db.mjs` は数万文字の .sql を書き出すだけで、投入は人（またはAI）が全文を転記していた。転記コストが高く、長いURLの取りこぼしも発生していたため、Node から Supabase に直接書き込む方式に変更。
  - **LINE本文を `summarize.mjs` の完成品に固定。** 以前は要約Markdown内の「案」を呼び出し側が組み直しており、日によって書式が揺れていた。
  - **認証URLはクエリを落として保存。** ブラウザ履歴にOAuthのトークン・認可コードが含まれるため、オリジン＋パスのみ保存する。
- 2026-10-07: 活動取得を強化（設計は `docs/activity-capture-plan.md`）。
  - **電源ログで空白を判定。** 操作がない時間のうち、スリープ・シャットダウン中は空白としない（`scan-power.mjs`）。
  - **最近使った項目を追加**（`scan-recent.mjs`）。ウィンドウタイトルは保存しない方針（ロガー導入時はアプリ名＋キーワードのみ、ログ保存先は OneDrive 外）。
  - **日単位スキャンと自動後追い。** 各スキャンに終了時刻を追加し、DBでプレースホルダーのままの平日を再スキャンして埋める。過去日のLINEは送らない。
  - **二重化。** Claude ルーチンを 16:30 に、Windows タスク `TaskAnalyzer-Daily` を 17:00 に設定。後者は送信済みなら何もしない。許可待ちで止まる問題への対策。
  - **再実行安全性。** 同じ日を何度実行しても明細は入れ直され、`review_status` とLINE送信記録は保持される。
- 2026-11-13: **通常実行でも送信済みならLINEを送らない。** Claudeルーチンが16:30に起動できず17:00に遅れて動き、Windowsタスクと重なって二重送信が発生したため。DB更新は行う。意図的な再送は `--force-line`。
- 2026-12-02: **通常実行でも16:30前は後追いのみ。** 前日16:30に動けなかったClaudeルーチンが翌朝8時台に後から起動し、朝の内容で当日分のLINEを送ってしまい、夕方の本実行が「送信済み」で止まっていた（11/26・12/1で発生）。`--if-missing` と同じ時刻判定を通常実行にも適用。16:30前に送りたいときは `--force-line`。
