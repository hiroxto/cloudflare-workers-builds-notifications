import type { BuildResponse, CloudflareEvent, Env, LogsResponse, WorkerBuildSettingsResponse } from "./types";

// APIがcursorを返し続けても取得を終えられるように、取得するページ数に上限を設ける
const MAX_LOG_PAGES = 50;

export async function fetchProductionBranch(event: CloudflareEvent, env: Env): Promise<string> {
  const accountId = event.metadata.accountId;

  if (!accountId || !env.CLOUDFLARE_API_TOKEN) {
    throw new Error("accountId or CLOUDFLARE_API_TOKEN is missing");
  }

  const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/builds`;
  const headers = { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` };

  // ビルド設定のAPIはWorkerを名前ではなくtagで指定するため、ビルドのトリガーからtagを得る
  const buildRes = await fetch(`${baseUrl}/builds/${event.payload.buildUuid}`, { headers });
  if (!buildRes.ok) {
    throw new Error(`Failed to fetch build ${event.payload.buildUuid}: ${buildRes.status}`);
  }
  const build: BuildResponse = await buildRes.json();
  const workerTag = build.result?.trigger?.external_script_id;
  if (!workerTag) {
    throw new Error(`Build ${event.payload.buildUuid} has no trigger.external_script_id`);
  }

  const settingsRes = await fetch(`${baseUrl}/workers/${workerTag}`, { headers });
  if (!settingsRes.ok) {
    throw new Error(`Failed to fetch build settings of worker ${workerTag}: ${settingsRes.status}`);
  }
  const settings: WorkerBuildSettingsResponse = await settingsRes.json();
  const productionBranch = settings.result?.git_repository?.branch;
  if (!productionBranch) {
    throw new Error(`Build settings of worker ${workerTag} have no git_repository.branch`);
  }

  return productionBranch;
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
