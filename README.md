# cloudflare-workers-builds-notifications

Cloudflare Workers Builds のビルド結果を Webhook に通知する Cloudflare Workers。

Workers Builds のイベントを Queue のイベントサブスクリプションで受け取り、Slack の Block Kit 形式で Webhook に送信する。
[cloudflare/templates の workers-builds-notifications-template](https://github.com/cloudflare/templates/tree/main/workers-builds-notifications-template) をもとに作成した。

| イベント | 通知内容 |
| --- | --- |
| ビルドの開始 | ビルドを開始したこと |
| ビルド成功（本番ブランチ） | 本番環境にデプロイしたこと |
| ビルド成功（その他のブランチ） | プレビュー環境にデプロイしたこと |
| ビルド失敗 | ビルドログから抜き出したエラーメッセージ |
| ビルドのキャンセル | キャンセルされたこと |

どの通知にも、Cloudflare のダッシュボードでビルドログを開く「View Logs」ボタンを付ける。ビルド失敗の通知では、このボタンを赤色にする。Worker やプレビューの URL は通知に含めない。

ビルドの待機のイベントは、通知を送らずに Queue のメッセージを処理済み（ack）にする。
本番ブランチとして扱うのは `main`、`master`、`production`、`prod` の4つ。

## 開発環境のセットアップ

Node.js と npm のバージョンと、開発で使うタスクは mise で管理する。
Node.js は `.node-version`、npm は `package.json` の `packageManager` に記載したバージョンを使う。

```sh
mise install
mise run init
mise run dev
```

`mise run init` は `.dev.vars.example` を `.dev.vars` にコピーしてから `npm ci` を実行する。`.dev.vars` が既にある場合はコピーしない。

## Cloudflare の設定

Queue を作成してから Worker をデプロイする。Queue がないとデプロイに失敗する。

1. Queue を作成する。Queue 名は `wrangler.jsonc` の `queues.consumers[].queue` と同じにする。

   ```sh
   npx wrangler queues create builds-event-subscriptions
   ```

2. Worker をデプロイする。

   ```sh
   npm run deploy
   ```

3. 通知先の Webhook URL を用意する。
   - Slack: Slack アプリの Incoming Webhooks で発行した URL を使う。
   - Discord: チャンネルの Webhook URL の末尾に `/slack` を付ける。Discord は Slack 形式のペイロードを受け付ける。
4. Cloudflare の API トークンを作成する。カスタムトークンに次の権限を付ける。
   - Workers Builds Configuration: Read
5. シークレットを設定する。

   ```sh
   npx wrangler secret put SLACK_WEBHOOK_URL
   npx wrangler secret put CLOUDFLARE_API_TOKEN
   ```

6. Queue に Workers Builds のイベントを登録する。`--worker-name` にはビルドを通知したい Worker の名前を指定し、通知したい Worker ごとに登録する。

   ```sh
   npx wrangler queues subscription create builds-event-subscriptions \
     --source workersBuilds.worker \
     --events build.started,build.succeeded,build.failed,build.canceled \
     --worker-name <通知したい Worker の名前>
   ```

## 環境変数

| 変数名 | 内容 |
| --- | --- |
| `SLACK_WEBHOOK_URL` | 通知先の Webhook URL |
| `CLOUDFLARE_API_TOKEN` | ビルドログの取得に使う API トークン |

## コマンド

開発で使うコマンドは mise のタスクとして定義している。`mise tasks` でタスクの一覧を表示できる。

| コマンド | 用途 |
| --- | --- |
| `mise run init` | `.dev.vars` を用意し、依存パッケージをインストールする |
| `mise run dev` | ローカルで Worker を起動する |
| `mise run test` | テストを実行する |
| `mise run check` | Biome で lint と整形を検査する |
| `mise run check:fix` | Biome の指摘を自動で修正する |
| `mise run tsc` | TypeScript の型検査を行う |
| `mise run cf-typegen` | `worker-configuration.d.ts` を生成する |

デプロイとログの表示は npm scripts で実行する。

| コマンド | 用途 |
| --- | --- |
| `npm run deploy` | Worker をデプロイする |
| `npm run tail` | デプロイした Worker のログを表示する |
