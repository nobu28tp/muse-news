# Muse News

Muse のスペース（Space）として動いているニュースリーダー「Muse News」のソースコードです。

公開 RSS / Atom フィードを定期収集し、直近24時間分の記事を時系列の統合タイムラインで表示します。分類はルールベースのみで、AIモデルによる分類・翻訳は行いません（収集処理でトークンは消費されません）。

## 構成

- `client/` — フロントエンド（React + TypeScript）
  - `client/src/App.tsx` — 画面本体（一覧、記事表示、設定、ソース元一覧、カスタムRSS追加・削除、文字サイズ設定、スクロール位置の保持）
  - `client/src/theme.css` — テーマ
- `server/` — サーバー側アクション（TypeScript）
  - `server/src/news.ts` — フィード定義、収集、本文抽出、分類ルール
  - `server/src/actions.ts` — 収集サイクル、一覧取得、設定、カスタムフィード管理
  - `server/src/schema.ts` — DBスキーマ
- `drizzle/` — DBマイグレーション SQL
- `DATA-PLAN.md` — データ設計とフィード採用・不採用の記録
- `AGENTS.md` / `space.json` / `package.json` — スペースの構成情報

## 同期について

このリポジトリは、スペース側のソースのスナップショットです。スペースを修正するたびに、同じ内容へ更新します。
記事データ（DB）、ビルド生成物、`node_modules`、アイコン画像などのバイナリは含みません。
