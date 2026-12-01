# cloudflare-workers-builds-notifications

Cloudflare Workers Builds のビルド結果を Webhook に通知する Cloudflare Workers。

Workers Builds のイベントを Queue のイベントサブスクリプションで受け取り、Slack の Block Kit 形式で Webhook に送信する。

| イベント | 通知内容 |
| --- | --- |
| ビルドの開始 | ビルドを開始したこと |
| ビルド成功（本番ブランチ） | 本番環境にデプロイしたこと |
| ビルド成功（その他のブランチ） | プレビュー環境にデプロイしたこと |
| ビルド失敗 | ビルドログから抜き出したエラーメッセージ |
| ビルドのキャンセル | キャンセルされたこと |

ビルドの待機のイベントは、通知を送らずに Queue のメッセージを処理済みにする。
本番ブランチかどうかは、Workers Builds のビルド設定（Settings > Build > Branch control）で指定した本番ブランチを Cloudflare API で取得して判定する。

通知先はブランチで分ける。本番ブランチのビルドは `PRODUCTION_SLACK_WEBHOOK_URL` に、その他のブランチのビルドは `PREVIEW_SLACK_WEBHOOK_URL` に送る。
イベントにブランチの情報がないときは、本番ブランチのビルドとして扱う。
本番ブランチを取得できないとき（`CLOUDFLARE_API_TOKEN` が未設定のときや API がエラーを返したとき）は、通知を送らずに Queue のメッセージを処理済みにする。
通知先の Webhook URL が未設定のときは、通知を送らずに Queue のメッセージを処理済みにする。

## 開発環境のセットアップ

```sh
# miseで管理するツールをインストールする
mise install
# 開発環境のセットアップ。実行後に .dev.vars を編集する
mise run init
# 開発サーバーを起動する
mise run dev
```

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
   npx wrangler secret put PRODUCTION_SLACK_WEBHOOK_URL
   npx wrangler secret put PREVIEW_SLACK_WEBHOOK_URL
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
| `PRODUCTION_SLACK_WEBHOOK_URL` | 本番ブランチのビルドの通知先の Webhook URL |
| `PREVIEW_SLACK_WEBHOOK_URL` | 本番ブランチ以外のビルドの通知先の Webhook URL |
| `CLOUDFLARE_API_TOKEN` | 本番ブランチとビルドログの取得に使う API トークン |
