import type { Button, ContextBlock, KnownBlock, MrkdwnElement, SectionBlock } from "@slack/types";
import {
  extractAuthorName,
  extractBuildError,
  getBuildStatus,
  getCommitUrl,
  getDashboardUrl,
  isProductionBranch,
} from "./helpers";
import type { CloudflareEvent } from "./types";

export interface SlackPayload {
  blocks: KnownBlock[];
}

function buildSectionBlock(
  text: string,
  buttonText?: string,
  buttonUrl?: string | null,
  buttonStyle?: Button["style"],
): SectionBlock {
  const block: SectionBlock = {
    type: "section",
    text: { type: "mrkdwn", text },
  };

  if (buttonText && buttonUrl) {
    block.accessory = {
      type: "button",
      text: { type: "plain_text", text: buttonText },
      url: buttonUrl,
      ...(buttonStyle && { style: buttonStyle }),
    };
  }

  return block;
}

function buildContextBlock(elements: MrkdwnElement[]): ContextBlock {
  return { type: "context", elements };
}

function buildContextElements(event: CloudflareEvent): MrkdwnElement[] {
  const meta = event.payload?.buildTriggerMetadata;
  const commitUrl = getCommitUrl(event);
  const elements: MrkdwnElement[] = [];

  if (meta?.branch) {
    elements.push({
      type: "mrkdwn",
      text: `*Branch:* \`${meta.branch}\``,
    });
  }

  if (meta?.commitHash) {
    const commitText = meta.commitHash.substring(0, 7);
    elements.push({
      type: "mrkdwn",
      text: `*Commit:* ${commitUrl ? `<${commitUrl}|${commitText}>` : `\`${commitText}\``}`,
    });
  }

  const authorName = extractAuthorName(meta?.author);
  if (authorName) {
    elements.push({ type: "mrkdwn", text: `*Author:* ${authorName}` });
  }

  return elements;
}

function buildStartedMessage(event: CloudflareEvent): SlackPayload {
  const workerName = event.source?.workerName || "Worker";
  const dashUrl = getDashboardUrl(event);

  const blocks: KnownBlock[] = [
    buildSectionBlock(`🔨  *Build Started*\n*${workerName}*`, dashUrl ? "View Logs" : undefined, dashUrl),
  ];

  const contextElements = buildContextElements(event);
  if (contextElements.length > 0) {
    blocks.push(buildContextBlock(contextElements));
  }

  return { blocks };
}

function buildSuccessMessage(event: CloudflareEvent, isProduction: boolean): SlackPayload {
  const workerName = event.source?.workerName || "Worker";
  const dashUrl = getDashboardUrl(event);

  const title = isProduction ? "Production Deploy" : "Preview Deploy";

  const blocks: KnownBlock[] = [
    buildSectionBlock(`✅  *${title}*\n*${workerName}*`, dashUrl ? "View Logs" : undefined, dashUrl),
  ];

  const contextElements = buildContextElements(event);
  if (contextElements.length > 0) {
    blocks.push(buildContextBlock(contextElements));
  }

  return { blocks };
}

function buildFailureMessage(event: CloudflareEvent, logs: string[]): SlackPayload {
  const workerName = event.source?.workerName || "Worker";
  const dashUrl = getDashboardUrl(event);
  const error = extractBuildError(logs);

  const blocks: KnownBlock[] = [
    buildSectionBlock(`❌  *Build Failed*\n*${workerName}*`, dashUrl ? "View Logs" : undefined, dashUrl, "danger"),
  ];

  const contextElements = buildContextElements(event);
  if (contextElements.length > 0) {
    blocks.push(buildContextBlock(contextElements));
  }

  blocks.push({
    type: "section",
    text: { type: "mrkdwn", text: `\`\`\`${error}\`\`\`` },
  });

  return { blocks };
}

function buildCancelledMessage(event: CloudflareEvent): SlackPayload {
  const workerName = event.source?.workerName || "Worker";
  const dashUrl = getDashboardUrl(event);

  const blocks: KnownBlock[] = [
    buildSectionBlock(`⚠️  *Build Cancelled*\n*${workerName}*`, dashUrl ? "View Logs" : undefined, dashUrl),
  ];

  const contextElements = buildContextElements(event);
  if (contextElements.length > 0) {
    blocks.push(buildContextBlock(contextElements));
  }

  return { blocks };
}

function buildFallbackMessage(event: CloudflareEvent): SlackPayload {
  return {
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: `📢 ${event.type || "Unknown event"}` },
      },
    ],
  };
}

export function buildSlackPayload(event: CloudflareEvent, logs: string[]): SlackPayload {
  const status = getBuildStatus(event);
  const meta = event.payload?.buildTriggerMetadata;
  const isProduction = isProductionBranch(meta?.branch);

  if (status.isStarted) {
    return buildStartedMessage(event);
  }

  if (status.isSucceeded) {
    return buildSuccessMessage(event, isProduction);
  }

  if (status.isFailed) {
    return buildFailureMessage(event, logs);
  }

  if (status.isCancelled) {
    return buildCancelledMessage(event);
  }

  return buildFallbackMessage(event);
}

export async function sendSlackNotification(webhookUrl: string, payload: SlackPayload): Promise<void> {
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    console.error("Slack API error:", response.status, await response.text());
  }
}
