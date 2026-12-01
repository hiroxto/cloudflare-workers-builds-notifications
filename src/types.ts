export interface Env {
  PRODUCTION_SLACK_WEBHOOK_URL: string;
  PREVIEW_SLACK_WEBHOOK_URL: string;
  CLOUDFLARE_API_TOKEN: string;
}

// Workers BuildsのイベントのスキーマはQueueのイベントサブスクリプションの仕様に従う。https://developers.cloudflare.com/queues/event-subscriptions/events-schemas/
export interface CloudflareEvent {
  type: string;
  source: {
    type: string;
    workerName?: string;
  };
  payload: {
    buildUuid: string;
    status: string;
    buildOutcome: "success" | "failure" | "canceled" | "cancelled" | null;
    createdAt: string;
    initializingAt?: string;
    runningAt?: string;
    stoppedAt?: string;
    buildTriggerMetadata?: BuildTriggerMetadata;
  };
  metadata: {
    accountId: string;
    eventSubscriptionId: string;
    eventSchemaVersion: number;
    eventTimestamp: string;
  };
}

export interface BuildTriggerMetadata {
  buildTriggerSource: string;
  branch: string;
  commitHash: string;
  commitMessage: string;
  author: string;
  buildCommand: string;
  deployCommand: string;
  rootDirectory: string;
  repoName: string;
  providerAccountName: string;
  providerType: string;
}

export interface BuildStatus {
  isStarted: boolean;
  isSucceeded: boolean;
  isFailed: boolean;
  isCancelled: boolean;
}

export interface WorkerResponse {
  result?: {
    // Workers Builds APIのworker_tagとして使う値
    id?: string;
  };
}

export interface WorkerBuildSettingsResponse {
  result?: {
    git_repository?: {
      branch?: string;
    };
  };
}

export interface LogsResponse {
  result?: {
    lines?: [number, string][];
    truncated?: boolean;
    cursor?: string;
  };
}
