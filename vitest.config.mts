import { cloudflareTest } from "@cloudflare/vitest-plugin";

import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      miniflare: {
        // `SELF.queue()`を使うために必要な実験的な互換性フラグ。本番環境では有効にできない
        compatibilityFlags: ["service_binding_extra_handlers"],
        // テストでは`max_batch_timeout`をwrangler.jsoncの30秒より短い50ミリ秒にする
        queueConsumers: {
          "builds-event-subscriptions": {
            maxBatchTimeout: 0.05,
          },
        },
        bindings: {
          PRODUCTION_SLACK_WEBHOOK_URL: "https://hooks.slack.com/production",
          PREVIEW_SLACK_WEBHOOK_URL: "https://hooks.slack.com/preview",
          CLOUDFLARE_API_TOKEN: "test-api-token",
        },
      },
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
    }),
  ],

  test: {},
});
