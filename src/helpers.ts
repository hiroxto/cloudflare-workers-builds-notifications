import type { BuildStatus, CloudflareEvent } from "./types";

export function getBuildStatus(event: CloudflareEvent): BuildStatus {
  const buildOutcome = event.payload?.buildOutcome;
  const isCancelled =
    buildOutcome === "canceled" ||
    buildOutcome === "cancelled" ||
    event.type?.includes("canceled") ||
    event.type?.includes("cancelled");
  const isFailed = event.type?.includes("failed") && !isCancelled;
  const isSucceeded = event.type?.includes("succeeded");
  const isStarted = event.type?.includes("started");

  return { isStarted, isSucceeded, isFailed, isCancelled };
}

export function isProductionBranch(branch: string | undefined): boolean {
  if (!branch) return true;
  return ["main", "master", "production", "prod"].includes(branch.toLowerCase());
}

// "john.doe@example.com"は"john.doe"、"johndoe"と"@username"はそのまま返す
export function extractAuthorName(author: string | undefined): string | null {
  if (!author) return null;
  if (author.includes("@")) {
    const name = author.split("@")[0];
    return name || author;
  }
  return author;
}

export function getCommitUrl(event: CloudflareEvent): string | null {
  const meta = event.payload?.buildTriggerMetadata;
  if (!meta?.repoName || !meta?.commitHash || !meta?.providerAccountName) {
    return null;
  }

  if (meta.providerType === "github") {
    return `https://github.com/${meta.providerAccountName}/${meta.repoName}/commit/${meta.commitHash}`;
  }
  if (meta.providerType === "gitlab") {
    return `https://gitlab.com/${meta.providerAccountName}/${meta.repoName}/-/commit/${meta.commitHash}`;
  }
  return null;
}

export function getDashboardUrl(event: CloudflareEvent): string | null {
  const accountId = event.metadata?.accountId;
  const buildUuid = event.payload?.buildUuid;
  const workerName = event.source?.workerName || event.payload?.buildTriggerMetadata?.repoName || "worker";

  if (!accountId || !buildUuid) return null;

  return `https://dash.cloudflare.com/${accountId}/workers/services/view/${workerName}/production/builds/${buildUuid}`;
}

// wrangler deployが出力するアップロードサイズなどの行。エラーではないため、エラーメッセージの候補から外す
const IGNORE_PATTERNS = [
  /^Total Upload:/i,
  /^Total Size:/i,
  /\/\s*gzip:/i,
  /^\d+\.\d+\s*(KiB|MiB|B)/i,
  /^Uploaded/i,
  /^Published/i,
  /^Worker Startup Time:/i,
  /^🌀/,
];

const ERROR_PATTERNS = [/^✘\s*\[ERROR\]/i, /^\[ERROR\]/i, /^ERROR:/i, /^Error:/, /^❌/];

const ERROR_KEYWORDS = [
  "Module not found",
  "Cannot find module",
  "Compilation failed",
  "Build failed",
  "SyntaxError:",
  "TypeError:",
  "ReferenceError:",
  "failed to",
  "Failed to",
];

// 最初のエラーが根本原因であることが多いため、最後ではなく最初に見つかったエラー行を返す
export function extractBuildError(logs: string[]): string {
  if (!logs || logs.length === 0) {
    return "No logs available";
  }

  for (let i = 0; i < logs.length; i++) {
    const line = logs[i];
    if (!line?.trim()) continue;
    // "at "で始まる行はスタックトレースなので飛ばす
    if (line.trim().startsWith("at ")) continue;
    if (IGNORE_PATTERNS.some((pattern) => pattern.test(line))) continue;

    if (ERROR_PATTERNS.some((pattern) => pattern.test(line))) {
      let errorMsg = line.trim();

      const nextLine = logs[i + 1]?.trim();
      if (nextLine && !nextLine.startsWith("at ") && !IGNORE_PATTERNS.some((pattern) => pattern.test(nextLine))) {
        errorMsg += `\n${nextLine}`;
      }

      return truncate(errorMsg, 500);
    }
  }

  for (let i = 0; i < logs.length; i++) {
    const line = logs[i];
    if (!line?.trim()) continue;
    if (IGNORE_PATTERNS.some((pattern) => pattern.test(line))) continue;

    if (ERROR_KEYWORDS.some((keyword) => line.includes(keyword))) {
      return truncate(line.trim(), 500);
    }
  }

  for (let i = logs.length - 1; i >= 0; i--) {
    const line = logs[i]?.trim();
    if (line && !IGNORE_PATTERNS.some((pattern) => pattern.test(line))) {
      return truncate(line, 500);
    }
  }

  return "Build failed";
}

function truncate(str: string, maxLength: number): string {
  return str.length > maxLength ? `${str.substring(0, maxLength)}...` : str;
}
