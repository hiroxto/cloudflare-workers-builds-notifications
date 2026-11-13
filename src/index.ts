import { fetchBuildLogs, fetchBuildUrls } from "./api";
import { getBuildStatus } from "./helpers";
import { buildSlackPayload, sendSlackNotification } from "./slack";
import type { CloudflareEvent, Env } from "./types";

export default {
  async queue(batch: MessageBatch<CloudflareEvent>, env: Env): Promise<void> {
    if (!env.SLACK_WEBHOOK_URL) {
      console.error("SLACK_WEBHOOK_URL is not configured");
      for (const message of batch.messages) {
        message.ack();
      }
      return;
    }

    for (const message of batch.messages) {
      try {
        const event = message.body;

        if (!event?.type || !event?.payload || !event?.metadata) {
          console.error("Invalid event structure:", JSON.stringify(event));
          message.ack();
          continue;
        }

        if (event.type.includes("started") || event.type.includes("queued")) {
          message.ack();
          continue;
        }

        const status = getBuildStatus(event);

        let previewUrl: string | null = null;
        let liveUrl: string | null = null;
        let logs: string[] = [];

        if (status.isSucceeded) {
          ({ previewUrl, liveUrl } = await fetchBuildUrls(event, env));
        } else if (status.isFailed && !status.isCancelled) {
          logs = await fetchBuildLogs(event, env);
        }

        const payload = buildSlackPayload(event, previewUrl, liveUrl, logs);
        await sendSlackNotification(env.SLACK_WEBHOOK_URL, payload);

        message.ack();
      } catch (error) {
        console.error("Error processing message:", error);
        message.ack();
      }
    }
  },
} satisfies ExportedHandler<Env, CloudflareEvent>;
