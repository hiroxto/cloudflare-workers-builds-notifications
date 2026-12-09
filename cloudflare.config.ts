import { bindings, defineConfig, triggers } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "cloudflare-workers-builds-notifications",
    compatibilityDate: "2026-11-04",
    entrypoint,
    observability: {
      enabled: true,
    },
    // cf devは宣言したシークレットだけを.dev.varsから読み込む
    // cf deployはCloudflareに設定済みの値を引き継ぐため、Cloudflareに未設定のシークレットがあるとデプロイに失敗する
    env: {
      PRODUCTION_SLACK_WEBHOOK_URL: bindings.secret(),
      PREVIEW_SLACK_WEBHOOK_URL: bindings.secret(),
      CLOUDFLARE_API_TOKEN: bindings.secret(),
    },
    triggers: [
      // Queue名を変えるときは、Cloudflare上のQueueの名前とvitest.config.mtsのqueueConsumersのキーも合わせる
      triggers.queue({
        name: "builds-event-subscriptions",
        maxBatchSize: 10,
        maxBatchTimeout: 30,
        maxRetries: 3,
      }),
    ],
  },
});
