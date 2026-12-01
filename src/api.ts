import type { CloudflareEvent, Env, LogsResponse, WorkerBuildSettingsResponse, WorkerResponse } from "./types";

// APIがcursorを返し続けても取得を終えられるように、取得するページ数に上限を設ける
const MAX_LOG_PAGES = 50;

export async function fetchProductionBranch(event: CloudflareEvent, env: Env): Promise<string> {
  const accountId = event.metadata.accountId;
  const workerName = event.source?.workerName;

  if (!accountId || !workerName || !env.CLOUDFLARE_API_TOKEN) {
    throw new Error("accountId, workerName or CLOUDFLARE_API_TOKEN is missing");
  }

  const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
  const headers = { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` };

  // Worker Previewsのビルドはトリガーにプレビュー専用のtagを持ち、そのビルド設定の本番ブランチはプレビューのブランチになる。そのため、ビルドのトリガーではなくWorker名からtagを得る
  const workerRes = await fetch(`${baseUrl}/workers/workers/${workerName}`, { headers });
  if (!workerRes.ok) {
    throw new Error(`Failed to fetch worker ${workerName}: ${workerRes.status}`);
  }
  const worker: WorkerResponse = await workerRes.json();
  const workerTag = worker.result?.id;
  if (!workerTag) {
    throw new Error(`Worker ${workerName} has no id`);
  }

  const settingsRes = await fetch(`${baseUrl}/builds/workers/${workerTag}`, { headers });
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
