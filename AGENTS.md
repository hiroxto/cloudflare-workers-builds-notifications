# cloudflare-workers-builds-notifications

## 概要

Cloudflare Workers Builds のビルドイベントを Queue のイベントサブスクリプションで受け取り、Slack の Block Kit 形式のメッセージを Webhook に送る Cloudflare Workers。
`fetch` ハンドラーはなく、`queue` ハンドラーだけを持つ。

通知先は Slack と Discord を想定している。
Discord は Webhook URL の末尾に `/slack` を付けると Slack 形式のペイロードを受け付けるので、どちらにも同じ Slack 形式のペイロードを送る。

## コマンド

Node.js と npm のバージョンは mise で管理している（`.node-version` と `package.json` の `packageManager`）。
開発で使うコマンドは `mise.toml` に mise のタスクとして定義している。

```sh
# .dev.vars.example を .dev.vars にコピーし（既にあればコピーしない）、npm ci を実行する
mise run init
# ローカルで Worker を起動する
mise run dev
# テストをすべて実行する
mise run test
# Biome で lint と整形を検査する
mise run check
# Biome の指摘を自動で修正する
mise run check:fix
# 型検査
mise run tsc
# Worker の型定義（.cloudflare/types/index.d.ts）を生成する
mise run cf-typegen
```

## テスト

テストは `@cloudflare/vitest-plugin` で Workers のランタイム上で動き、`test/index.spec.ts` の1ファイルにまとまっている。

- `createMockEvent` で既定のイベントを作り、テストごとに必要な項目だけを上書きする。
- `createMessageBatch` で作ったバッチを `worker.queue(batch, env)` に直接渡してハンドラーを呼ぶ。
- 外部への HTTP リクエストは、`mockFetch` で差し替えた `globalThis.fetch` が受け取る。Slack に送ったペイロードは `slackPayloads` に、すべての呼び出しは `fetchCalls` に記録されるので、それを検証する。
