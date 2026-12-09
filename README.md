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
イベントにブランチの情報がないときと、本番ブランチを取得できないとき（`CLOUDFLARE_API_TOKEN` が未設定のときや API がエラーを返したとき）は、本番ブランチのビルドとして扱う。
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

Cloudflare の操作には [Cloudflare CLI（cf）](https://developers.cloudflare.com/cf/) を使う。先に `npx cf auth login` でログインしておく。Wrangler のログイン情報は引き継がれない。

Queue を作成してから Worker をデプロイする。Queue がないとデプロイに失敗する。

1. Queue を作成する。Queue 名は `cloudflare.config.ts` の `triggers.queue()` の `name` と同じにする。出力される Queue の ID を手順5で使う。ID は `npx cf queues list` でも確認できる。

   ```sh
   npx cf queues create --queue-name builds-event-subscriptions
   ```

2. 通知先の Webhook URL を用意する。
   - Slack: Slack アプリの Incoming Webhooks で発行した URL を使う。
   - Discord: チャンネルの Webhook URL の末尾に `/slack` を付ける。Discord は Slack 形式のペイロードを受け付ける。
3. Cloudflare の API トークンを作成する。カスタムトークンに次の権限を付ける。
   - Workers Builds Configuration: Read
   - Workers Scripts: Read
4. Worker をデプロイする。`cloudflare.config.ts` でシークレットを宣言しているため、Cloudflare にシークレットが設定されていないとデプロイに失敗する。初回のデプロイでは、`.dev.vars.example` と同じ形式で本番で使うシークレットの値を書いたファイルを `--secrets-file` で渡す。このファイルはデプロイ後に削除する。

   ```sh
   npm run deploy -- --secrets-file <シークレットを書いたファイルのパス>
   ```

   2回目以降は `npm run deploy` でデプロイする。シークレットを変えるときは、次のコマンドを実行して値を入力する。

   ```sh
   npx cf workers secrets update <シークレット名> --worker cloudflare-workers-builds-notifications --type secret_text
   ```

5. Queue に Workers Builds のイベントを登録する。`--source-worker-name` にはビルドを通知したい Worker の名前を指定し、通知したい Worker ごとに登録する。`--name` には登録を見分けるための名前を付ける。

   ```sh
   npx cf queues subscriptions create \
     --name <登録の名前> \
     --destination-type queues.queue \
     --destination-queue-id <手順1の Queue の ID> \
     --source-type workersBuilds.worker \
     --source-worker-name <通知したい Worker の名前> \
     --events build.started build.succeeded build.failed build.canceled \
     --enabled
   ```

## 環境変数

| 変数名 | 内容 |
| --- | --- |
| `PRODUCTION_SLACK_WEBHOOK_URL` | 本番ブランチのビルドの通知先の Webhook URL |
| `PREVIEW_SLACK_WEBHOOK_URL` | 本番ブランチ以外のビルドの通知先の Webhook URL |
| `CLOUDFLARE_API_TOKEN` | 本番ブランチとビルドログの取得に使う API トークン |
