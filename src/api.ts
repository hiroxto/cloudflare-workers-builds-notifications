import type { BuildDetailsResponse, CloudflareEvent, Env, LogsResponse, SubdomainResponse } from "./types";

// APIがcursorを返し続けても取得を終えられるように、取得するページ数に上限を設ける
const MAX_LOG_PAGES = 50;

export async function fetchBuildUrls(
  event: CloudflareEvent,
  env: Env,
): Promise<{ previewUrl: string | null; liveUrl: string | null }> {
  const workerName = event.source?.workerName || event.payload.buildTriggerMetadata?.repoName;
  const accountId = event.metadata.accountId;

  if (!workerName || !accountId || !env.CLOUDFLARE_API_TOKEN) {
    return { previewUrl: null, liveUrl: null };
  }

  try {
    const buildRes = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/builds/builds/${event.payload.buildUuid}`,
      {
        headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
      },
    );
    const buildData: BuildDetailsResponse = await buildRes.json();

    if (buildData.result?.preview_url) {
      return { previewUrl: buildData.result.preview_url, liveUrl: null };
    }

    const subRes = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`, {
      headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    });
    const subData: SubdomainResponse = await subRes.json();

    if (subData.result?.subdomain) {
      return {
        previewUrl: null,
        liveUrl: `https://${workerName}.${subData.result.subdomain}.workers.dev`,
      };
    }
  } catch (error) {
    console.error("Failed to fetch URLs:", error);
  }

  return { previewUrl: null, liveUrl: null };
}

export async function fetchBuildLogs(event: CloudflareEvent, env: Env): Promise<string[]> {
  const accountId = event.metadata.accountId;

  if (!accountId || !env.CLOUDFLARE_API_TOKEN) {
    return [];
  }

  const logs: string[] = [];

  try {
    let cursor: string | null = null;
    let pageCount = 0;

    do {
      const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/builds/builds/${event.payload.buildUuid}/logs${cursor ? `?cursor=${cursor}` : ""}`;

      const res = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
      });
      const data: LogsResponse = await res.json();

      if (data.result?.lines && data.result.lines.length > 0) {
        logs.push(...data.result.lines.map((l) => l[1]));
      }

      cursor = data.result?.truncated ? (data.result?.cursor ?? null) : null;
      pageCount++;
    } while (cursor && pageCount < MAX_LOG_PAGES);

    if (pageCount >= MAX_LOG_PAGES) {
      console.warn(`Reached max log pages (${MAX_LOG_PAGES}) for build ${event.payload.buildUuid}`);
    }
  } catch (error) {
    console.error("Failed to fetch logs:", error);
  }

  return logs;
}
