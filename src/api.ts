import type { CloudflareEvent, Env, LogsResponse } from "./types";

// APIがcursorを返し続けても取得を終えられるように、取得するページ数に上限を設ける
const MAX_LOG_PAGES = 50;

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
