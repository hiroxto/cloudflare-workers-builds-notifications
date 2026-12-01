import { fetchBuildLogs, fetchProductionBranch } from "./api";
import { getBuildStatus } from "./helpers";
import { buildSlackPayload, sendSlackNotification } from "./slack";
import type { CloudflareEvent, Env } from "./types";

// ブランチ名がないビルドと、本番ブランチを取得できないビルドは、本番ブランチのビルドとして扱う
async function isProductionBuild(event: CloudflareEvent, env: Env): Promise<boolean> {
  const branch = event.payload.buildTriggerMetadata?.branch;
  if (!branch) return true;

  try {
    return branch === (await fetchProductionBranch(event, env));
  } catch (error) {
    console.error("Failed to fetch production branch:", error);
    return true;
  }
}

export default {
  async queue(batch: MessageBatch<CloudflareEvent>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      try {
        const event = message.body;

        if (!event?.type || !event?.payload || !event?.metadata) {
          console.error("Invalid event structure:", JSON.stringify(event));
          message.ack();
          continue;
        }

        if (event.type.includes("queued")) {
          message.ack();
          continue;
        }

        const isProduction = await isProductionBuild(event, env);
        const webhookUrlName = isProduction ? "PRODUCTION_SLACK_WEBHOOK_URL" : "PREVIEW_SLACK_WEBHOOK_URL";
        const webhookUrl = env[webhookUrlName];
        if (!webhookUrl) {
          console.error(`${webhookUrlName} is not configured`);
          message.ack();
          continue;
        }

        const status = getBuildStatus(event);

        let logs: string[] = [];

        if (status.isFailed && !status.isCancelled) {
          logs = await fetchBuildLogs(event, env);
        }

        const payload = buildSlackPayload(event, logs, isProduction);
        await sendSlackNotification(webhookUrl, payload);

        message.ack();
      } catch (error) {
        console.error("Error processing message:", error);
        message.ack();
      }
    }
  },
} satisfies ExportedHandler<Env, CloudflareEvent>;
