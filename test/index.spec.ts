import { createMessageBatch, env, type MessageBatchMessage } from "cloudflare:test";
import type { Button, SectionBlock } from "@slack/types";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { extractBuildError } from "../src/helpers";
import worker from "../src/index";
import type { SlackPayload } from "../src/slack";
import type { BuildTriggerMetadata, CloudflareEvent } from "../src/types";

describe("ヘルパー関数", () => {
  describe("extractBuildError", () => {
    it("最初のエラーを抽出し、後続のエラーは含めない", () => {
      const logs = [
        "Installing dependencies...",
        '✘ [ERROR] Could not resolve "missing-module"',
        "    at /src/index.ts:10:5", // スタックトレースの行はエラーメッセージに含めない
        "✘ [ERROR] Second error",
      ];
      const error = extractBuildError(logs);
      expect(error).toContain("Could not resolve");
      expect(error).not.toContain("Second error");
    });

    it("ログが空のときは代わりのメッセージを返す", () => {
      expect(extractBuildError([])).toBe("No logs available");
    });

    it("アップロードサイズなどのメタデータの行を飛ばしてエラーを抽出する", () => {
      const logs = ["Total Upload: 100 KiB", "Worker Startup Time: 5ms", "✘ [ERROR] Actual error here"];
      expect(extractBuildError(logs)).toContain("Actual error here");
    });
  });
});

function createMockBuildTriggerMetadata(overrides: Partial<BuildTriggerMetadata> = {}): BuildTriggerMetadata {
  return {
    buildTriggerSource: "push_event",
    branch: "main",
    commitHash: "abc123def456",
    commitMessage: "Fix bug in authentication",
    author: "developer@example.com",
    buildCommand: "npm run build",
    deployCommand: "npm run deploy",
    rootDirectory: "/",
    repoName: "test-worker-repo",
    providerAccountName: "cloudflare",
    providerType: "github",
    ...overrides,
  };
}

function createMockEvent(overrides: Partial<CloudflareEvent> = {}): CloudflareEvent {
  return {
    type: "cf.workersBuilds.worker.build.succeeded",
    source: {
      type: "workersBuilds.worker",
      workerName: "test-worker",
    },
    payload: {
      buildUuid: "build-12345678-90ab-cdef-1234-567890abcdef",
      status: "stopped",
      buildOutcome: "success",
      createdAt: "2025-05-01T02:48:57.132Z",
      stoppedAt: "2025-05-01T02:50:15.132Z",
      buildTriggerMetadata: createMockBuildTriggerMetadata(),
    },
    metadata: {
      accountId: "test-account-id",
      eventSubscriptionId: "sub-123",
      eventSchemaVersion: 1,
      eventTimestamp: "2025-05-01T02:48:57.132Z",
    },
    ...overrides,
  };
}

const WORKER_API_URL = "https://api.cloudflare.com/client/v4/accounts/test-account-id/workers/workers/test-worker";
const WORKER_TAG = "test-worker-tag";
const BUILD_SETTINGS_API_URL = `https://api.cloudflare.com/client/v4/accounts/test-account-id/builds/workers/${WORKER_TAG}`;

// Worker情報の取得とビルド設定の取得のAPIに応答し、productionBranchを本番ブランチとして返す
function respondProductionBranchApis(url: string, productionBranch: string): Response | null {
  if (url === WORKER_API_URL) {
    return Response.json({ result: { id: WORKER_TAG } });
  }
  if (url === BUILD_SETTINGS_API_URL) {
    return Response.json({ result: { git_repository: { branch: productionBranch } } });
  }
  return null;
}

function createQueueMessage(event: CloudflareEvent): MessageBatchMessage<CloudflareEvent> {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date(),
    attempts: 1,
    body: event,
  };
}

describe("Workers Builds の通知", () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls: Array<{ url: string; init: RequestInit | undefined }>;
  let slackPayloads: SlackPayload[];

  beforeEach(() => {
    fetchCalls = [];
    slackPayloads = [];
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = input.toString();
      fetchCalls.push({ url, init });

      if (url.includes("hooks.slack.com") && typeof init?.body === "string") {
        const payload: SlackPayload = JSON.parse(init.body);
        slackPayloads.push(payload);
      }

      return handler(url, init);
    };
  }

  function getSlackWebhookUrls(): string[] {
    return fetchCalls.filter((call) => call.url.includes("hooks.slack.com")).map((call) => call.url);
  }

  function getSlackPayload(index: number): SlackPayload {
    const payload = slackPayloads[index];
    assert(payload, `Slack payload at index ${index} was not sent`);
    return payload;
  }

  function getSectionBlock(payload: SlackPayload, index: number): SectionBlock {
    const block = payload.blocks[index];
    assert(block?.type === "section", `Block at index ${index} is not a section block`);
    return block;
  }

  function getButton(block: SectionBlock): Button {
    const accessory = block.accessory;
    assert(accessory?.type === "button", "Section block accessory is not a button");
    return accessory;
  }

  function findErrorBlock(payload: SlackPayload): SectionBlock | undefined {
    return payload.blocks.find(
      (block): block is SectionBlock => block.type === "section" && block.text?.text.includes("```") === true,
    );
  }

  describe("ビルドの開始", () => {
    it("ビルドログを取得せずに、ダッシュボードのログを開く通常の View Logs ボタンを付けてビルドの開始を通知する", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      // イベントの内容はイベントスキーマのドキュメントにあるbuild.startedの例に合わせる
      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.started",
        payload: {
          buildUuid: "build-started-123",
          status: "running",
          buildOutcome: null,
          createdAt: "2025-05-01T02:48:57.132Z",
          initializingAt: "2025-05-01T02:48:58.132Z",
          runningAt: "2025-05-01T02:48:59.132Z",
          buildTriggerMetadata: {
            buildTriggerSource: "push_event",
            branch: "feature/new-feature",
            commitHash: "def456abc789",
            commitMessage: "Add new feature",
            author: "dev@example.com",
            buildCommand: "npm run build",
            deployCommand: "npm run deploy",
            rootDirectory: "/",
            repoName: "my-worker",
            providerAccountName: "cloudflare",
            providerType: "github",
          },
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/preview"]);
      expect(slackPayloads).toHaveLength(1);
      const payload = getSlackPayload(0);
      const block = getSectionBlock(payload, 0);
      expect(block.text?.text).toContain("Build Started");
      expect(block.text?.text).toContain("test-worker");

      const button = getButton(block);
      expect(button.text.text).toBe("View Logs");
      expect(button.style).toBeUndefined();
      expect(button.url).toBe(
        "https://dash.cloudflare.com/test-account-id/workers/services/view/test-worker/production/builds/build-started-123",
      );

      const contextBlock = payload.blocks[1];
      assert(contextBlock?.type === "context", "Block at index 1 is not a context block");
      expect(contextBlock.elements).toEqual([
        { type: "mrkdwn", text: "*Branch:* `feature/new-feature`" },
        { type: "mrkdwn", text: "*Commit:* <https://github.com/cloudflare/my-worker/commit/def456abc789|def456a>" },
        { type: "mrkdwn", text: "*Author:* dev" },
      ]);

      const logsCall = fetchCalls.find((call) => call.url.includes("/logs"));
      expect(logsCall).toBeUndefined();
    });
  });

  describe("ビルド成功", () => {
    it("本番ブランチではダッシュボードのログを開く通常の View Logs ボタンを付けて本番デプロイを通知する", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.succeeded",
        payload: {
          buildUuid: "build-123",
          status: "stopped",
          buildOutcome: "success",
          createdAt: "2025-05-01T02:48:57.132Z",
          buildTriggerMetadata: {
            buildTriggerSource: "push_event",
            branch: "main",
            commitHash: "abc123def456",
            commitMessage: "Deploy to production",
            author: "dev@example.com",
            buildCommand: "npm run build",
            deployCommand: "npm run deploy",
            rootDirectory: "/",
            repoName: "my-worker",
            providerAccountName: "cloudflare",
            providerType: "github",
          },
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/production"]);
      expect(slackPayloads).toHaveLength(1);
      const payload = getSlackPayload(0);
      const block = getSectionBlock(payload, 0);
      expect(block.text?.text).toContain("Production Deploy");
      expect(block.text?.text).toContain("test-worker");

      const button = getButton(block);
      expect(button.text.text).toBe("View Logs");
      expect(button.style).toBeUndefined();
      expect(button.url).toBe(
        "https://dash.cloudflare.com/test-account-id/workers/services/view/test-worker/production/builds/build-123",
      );

      const logsCall = fetchCalls.find((call) => call.url.includes("/logs"));
      expect(logsCall).toBeUndefined();
    });

    it("本番以外のブランチではダッシュボードのログを開く通常の View Logs ボタンを付けてプレビューデプロイを通知する", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.succeeded",
        payload: {
          buildUuid: "build-123",
          status: "stopped",
          buildOutcome: "success",
          createdAt: "2025-05-01T02:48:57.132Z",
          buildTriggerMetadata: {
            buildTriggerSource: "push_event",
            branch: "feature/new-feature",
            commitHash: "def456abc789",
            commitMessage: "Add new feature",
            author: "dev@example.com",
            buildCommand: "npm run build",
            deployCommand: "npm run deploy",
            rootDirectory: "/",
            repoName: "my-worker",
            providerAccountName: "cloudflare",
            providerType: "github",
          },
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/preview"]);
      expect(slackPayloads).toHaveLength(1);
      const payload = getSlackPayload(0);
      const block = getSectionBlock(payload, 0);
      expect(block.text?.text).toContain("Preview Deploy");

      const button = getButton(block);
      expect(button.text.text).toBe("View Logs");
      expect(button.style).toBeUndefined();
      expect(button.url).toBe(
        "https://dash.cloudflare.com/test-account-id/workers/services/view/test-worker/production/builds/build-123",
      );

      const logsCall = fetchCalls.find((call) => call.url.includes("/logs"));
      expect(logsCall).toBeUndefined();
    });
  });

  describe("ビルド失敗", () => {
    it("エラーメッセージを付けてビルド失敗を通知する", async () => {
      mockFetch((url) => {
        if (url.includes("/logs")) {
          return new Response(
            JSON.stringify({
              result: {
                lines: [
                  [1, "Installing dependencies..."],
                  [2, "Building worker..."],
                  [3, '✘ [ERROR] Could not resolve "missing-module"'],
                  [4, "Build failed"],
                ],
                truncated: false,
              },
            }),
          );
        }
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.failed",
        payload: {
          buildUuid: "build-failed-123",
          status: "stopped",
          buildOutcome: "failure",
          createdAt: "2025-05-01T02:48:57.132Z",
          stoppedAt: "2025-05-01T02:49:30.132Z",
          buildTriggerMetadata: {
            buildTriggerSource: "push_event",
            branch: "feature/broken",
            commitHash: "broken123",
            commitMessage: "This will fail",
            author: "dev@example.com",
            buildCommand: "npm run build",
            deployCommand: "npm run deploy",
            rootDirectory: "/",
            repoName: "my-worker",
            providerAccountName: "cloudflare",
            providerType: "github",
          },
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/preview"]);
      expect(slackPayloads).toHaveLength(1);
      const payload = getSlackPayload(0);
      expect(getSectionBlock(payload, 0).text?.text).toContain("Build Failed");

      const errorBlock = findErrorBlock(payload);
      expect(errorBlock).toBeDefined();
      expect(errorBlock?.text?.text).toContain("ERROR");
    });

    it("ログの最後ではなく最初のエラーを通知する", async () => {
      mockFetch((url) => {
        if (url.includes("/logs")) {
          return new Response(
            JSON.stringify({
              result: {
                lines: [
                  [1, "Starting build..."],
                  [2, "✘ [ERROR] First error - this is the root cause"],
                  [3, "✘ [ERROR] Second error - cascading failure"],
                  [4, "✘ [ERROR] Third error - another cascade"],
                ],
                truncated: false,
              },
            }),
          );
        }
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.failed",
        payload: {
          buildUuid: "build-123",
          status: "stopped",
          buildOutcome: "failure",
          createdAt: "2025-05-01T02:48:57.132Z",
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      const errorBlock = findErrorBlock(getSlackPayload(0));
      expect(errorBlock?.text?.text).toContain("First error");
    });

    it("ダッシュボードのログを開く赤色の View Logs ボタンを付ける", async () => {
      mockFetch((url) => {
        if (url.includes("/logs")) {
          return new Response(
            JSON.stringify({
              result: { lines: [[1, "Error: Build failed"]], truncated: false },
            }),
          );
        }
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.failed",
        payload: {
          buildUuid: "build-uuid-123",
          status: "stopped",
          buildOutcome: "failure",
          createdAt: "2025-05-01T02:48:57.132Z",
        },
        metadata: {
          accountId: "account-xyz",
          eventSubscriptionId: "sub-123",
          eventSchemaVersion: 1,
          eventTimestamp: "2025-05-01T02:48:57.132Z",
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      const block = getSectionBlock(getSlackPayload(0), 0);
      expect(block.accessory).toBeDefined();
      const button = getButton(block);
      expect(button.text.text).toBe("View Logs");
      expect(button.style).toBe("danger");
      expect(button.url).toBe(
        "https://dash.cloudflare.com/account-xyz/workers/services/view/test-worker/production/builds/build-uuid-123",
      );
    });
  });

  describe("ビルドのキャンセル", () => {
    it("build.canceled のイベントでは、ビルドログを取得せずにキャンセルを通知する", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      // イベントの内容はイベントスキーマのドキュメントにあるbuild.canceledの例に合わせる
      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.canceled",
        payload: {
          buildUuid: "build-canceled-123",
          status: "canceled",
          buildOutcome: "canceled",
          createdAt: "2025-05-01T02:48:57.132Z",
          initializingAt: "2025-05-01T02:48:58.132Z",
          runningAt: "2025-05-01T02:48:59.132Z",
          stoppedAt: "2025-05-01T02:49:30.132Z",
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(slackPayloads).toHaveLength(1);
      const block = getSectionBlock(getSlackPayload(0), 0);
      expect(block.text?.text).toContain("Build Cancelled");

      const button = getButton(block);
      expect(button.text.text).toBe("View Logs");
      expect(button.style).toBeUndefined();
      expect(button.url).toBe(
        "https://dash.cloudflare.com/test-account-id/workers/services/view/test-worker/production/builds/build-canceled-123",
      );

      const logsCall = fetchCalls.find((call) => call.url.includes("/logs"));
      expect(logsCall).toBeUndefined();
    });

    it("buildOutcome が cancelled のときはキャンセルを通知する", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.failed",
        payload: {
          buildUuid: "build-cancelled-123",
          status: "stopped",
          buildOutcome: "cancelled",
          createdAt: "2025-05-01T02:48:57.132Z",
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(slackPayloads).toHaveLength(1);
      const block = getSectionBlock(getSlackPayload(0), 0);
      expect(block.text?.text).toContain("Build Cancelled");

      const button = getButton(block);
      expect(button.text.text).toBe("View Logs");
      expect(button.style).toBeUndefined();
      expect(button.url).toBe(
        "https://dash.cloudflare.com/test-account-id/workers/services/view/test-worker/production/builds/build-cancelled-123",
      );
    });

    it("キャンセルされたビルドではログを取得しない", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.failed",
        payload: {
          buildUuid: "build-123",
          status: "stopped",
          buildOutcome: "cancelled",
          createdAt: "2025-05-01T02:48:57.132Z",
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      const logsCall = fetchCalls.find((call) => call.url.includes("/logs"));
      expect(logsCall).toBeUndefined();
    });
  });

  describe("エラー処理", () => {
    it("PRODUCTION_SLACK_WEBHOOK_URL が未設定のときは本番ブランチのビルドを通知せず、その他のブランチのビルドは通知する", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const productionEvent = createMockEvent();
      const previewEvent = createMockEvent({
        payload: {
          buildUuid: "build-preview-123",
          status: "stopped",
          buildOutcome: "success",
          createdAt: "2025-05-01T02:48:57.132Z",
          buildTriggerMetadata: {
            buildTriggerSource: "push_event",
            branch: "feature/new-feature",
            commitHash: "def456abc789",
            commitMessage: "Add new feature",
            author: "dev@example.com",
            buildCommand: "npm run build",
            deployCommand: "npm run deploy",
            rootDirectory: "/",
            repoName: "my-worker",
            providerAccountName: "cloudflare",
            providerType: "github",
          },
        },
      });
      const messages = [createQueueMessage(productionEvent), createQueueMessage(previewEvent)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      const envWithoutProduction: typeof env = { ...env, PRODUCTION_SLACK_WEBHOOK_URL: "" };
      await worker.queue(batch, envWithoutProduction);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/preview"]);
      expect(getSectionBlock(getSlackPayload(0), 0).text?.text).toContain("Preview Deploy");
    });

    it("PREVIEW_SLACK_WEBHOOK_URL が未設定のときは本番ブランチ以外のビルドを通知せず、本番ブランチのビルドは通知する", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const previewEvent = createMockEvent({
        payload: {
          buildUuid: "build-preview-123",
          status: "stopped",
          buildOutcome: "success",
          createdAt: "2025-05-01T02:48:57.132Z",
          buildTriggerMetadata: {
            buildTriggerSource: "push_event",
            branch: "feature/new-feature",
            commitHash: "def456abc789",
            commitMessage: "Add new feature",
            author: "dev@example.com",
            buildCommand: "npm run build",
            deployCommand: "npm run deploy",
            rootDirectory: "/",
            repoName: "my-worker",
            providerAccountName: "cloudflare",
            providerType: "github",
          },
        },
      });
      const productionEvent = createMockEvent();
      const messages = [createQueueMessage(previewEvent), createQueueMessage(productionEvent)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      const envWithoutPreview: typeof env = { ...env, PREVIEW_SLACK_WEBHOOK_URL: "" };
      await worker.queue(batch, envWithoutPreview);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/production"]);
      expect(getSectionBlock(getSlackPayload(0), 0).text?.text).toContain("Production Deploy");
    });

    it("ビルドログの取得でエラーが起きてもビルド失敗を通知する", async () => {
      mockFetch((url) => {
        if (url.includes("api.cloudflare.com")) {
          throw new Error("Network error");
        }
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.failed",
        payload: {
          buildUuid: "build-123",
          status: "stopped",
          buildOutcome: "failure",
          createdAt: "2025-05-01T02:48:57.132Z",
        },
      });
      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);
      expect(slackPayloads).toHaveLength(1);
      expect(getSectionBlock(getSlackPayload(0), 0).text?.text).toContain("Build Failed");
    });
  });

  describe("バッチ処理", () => {
    it("複数のメッセージを順に通知し、待機のイベントは通知しない", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const events = [
        createMockEvent({
          type: "cf.workersBuilds.worker.build.started",
          payload: {
            buildUuid: "build-1",
            status: "running",
            buildOutcome: null,
            createdAt: "2025-05-01T02:48:57.132Z",
          },
        }),
        createMockEvent({
          type: "cf.workersBuilds.worker.build.queued",
          payload: {
            buildUuid: "build-2",
            status: "queued",
            buildOutcome: null,
            createdAt: "2025-05-01T02:48:57.132Z",
          },
        }),
        createMockEvent({ type: "cf.workersBuilds.worker.build.succeeded" }),
      ];

      const messages = events.map(createQueueMessage);
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(slackPayloads).toHaveLength(2);
      expect(getSectionBlock(getSlackPayload(0), 0).text?.text).toContain("Build Started");
      expect(getSectionBlock(getSlackPayload(1), 0).text?.text).toContain("Production Deploy");
    });
  });

  describe("メタデータの扱い", () => {
    it("buildTriggerMetadata がないときは、本番ブランチを取得せずに本番ブランチのビルドとして通知を送る", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        payload: {
          buildUuid: "build-123",
          status: "stopped",
          buildOutcome: "success",
          createdAt: "2025-05-01T02:48:57.132Z",
        },
      });

      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);
      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/production"]);
      expect(slackPayloads).toHaveLength(1);

      const cloudflareApiCall = fetchCalls.find((call) => call.url.includes("api.cloudflare.com"));
      expect(cloudflareApiCall).toBeUndefined();
    });
  });

  describe("API トークンがない場合", () => {
    it("CLOUDFLARE_API_TOKEN が未設定でもビルドログなしでビルド失敗を通知する", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        if (url.includes("api.cloudflare.com")) {
          throw new Error("Should not call Cloudflare API without token");
        }
        return new Response("Not found", { status: 404 });
      });

      const event = createMockEvent({
        type: "cf.workersBuilds.worker.build.failed",
        payload: {
          buildUuid: "build-123",
          status: "stopped",
          buildOutcome: "failure",
          createdAt: "2025-05-01T02:48:57.132Z",
        },
      });
      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      const envWithoutToken: typeof env = { ...env, CLOUDFLARE_API_TOKEN: "" };
      await worker.queue(batch, envWithoutToken);

      expect(slackPayloads).toHaveLength(1);
      const payload = getSlackPayload(0);
      expect(getSectionBlock(payload, 0).text?.text).toContain("Build Failed");
      expect(findErrorBlock(payload)?.text?.text).toContain("No logs available");
    });
  });

  describe("本番ブランチの判定", () => {
    function createSucceededEventOnBranch(branch: string): CloudflareEvent {
      return createMockEvent({
        payload: {
          buildUuid: "build-branch-123",
          status: "stopped",
          buildOutcome: "success",
          createdAt: "2025-05-01T02:48:57.132Z",
          buildTriggerMetadata: createMockBuildTriggerMetadata({ branch }),
        },
      });
    }

    it("ビルド設定の本番ブランチが release のときは、release のビルドを本番デプロイとして本番の通知先に送る", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "release") ?? new Response("Not found", { status: 404 });
      });

      const messages = [createQueueMessage(createSucceededEventOnBranch("release"))];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/production"]);
      expect(getSectionBlock(getSlackPayload(0), 0).text?.text).toContain("Production Deploy");

      // イベントのWorker名から得たtagで、ビルド設定を取得する
      const cloudflareApiCalls = fetchCalls.filter((call) => call.url.includes("api.cloudflare.com"));
      expect(cloudflareApiCalls.map((call) => call.url)).toEqual([WORKER_API_URL, BUILD_SETTINGS_API_URL]);
      for (const call of cloudflareApiCalls) {
        expect(call.init?.headers).toEqual({ Authorization: "Bearer test-api-token" });
      }
    });

    it("ビルド設定の本番ブランチが release のときは、main のビルドをプレビューデプロイとしてプレビューの通知先に送る", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "release") ?? new Response("Not found", { status: 404 });
      });

      const messages = [createQueueMessage(createSucceededEventOnBranch("main"))];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/preview"]);
      expect(getSectionBlock(getSlackPayload(0), 0).text?.text).toContain("Preview Deploy");
    });

    // 本番ブランチを取得できればプレビューと判定される feature/new-feature のビルドで、本番として扱われることを確かめる
    it.each<{ condition: string; respond: (url: string) => Response | null }>([
      {
        condition: "Worker情報の取得がエラーを返すとき",
        respond: (url) => (url === WORKER_API_URL ? new Response("Forbidden", { status: 403 }) : null),
      },
      {
        condition: "Worker情報に id がないとき",
        respond: (url) => (url === WORKER_API_URL ? Response.json({ result: {} }) : null),
      },
      {
        condition: "ビルド設定の取得がエラーを返すとき",
        respond: (url) => (url === BUILD_SETTINGS_API_URL ? new Response("Forbidden", { status: 403 }) : null),
      },
      {
        condition: "ビルド設定に git_repository.branch がないとき",
        respond: (url) => (url === BUILD_SETTINGS_API_URL ? Response.json({ result: { git_repository: {} } }) : null),
      },
      {
        condition: "Cloudflare API への通信が失敗するとき",
        respond: (url) => {
          if (url.includes("api.cloudflare.com")) {
            throw new Error("Network error");
          }
          return null;
        },
      },
    ])("$condition、本番ブランチのビルドとして本番の通知先に送る", async ({ respond }) => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respond(url) ?? respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const messages = [createQueueMessage(createSucceededEventOnBranch("feature/new-feature"))];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/production"]);
      expect(getSectionBlock(getSlackPayload(0), 0).text?.text).toContain("Production Deploy");
    });

    it("CLOUDFLARE_API_TOKEN が未設定のときは、API を呼ばずに本番ブランチのビルドとして本番の通知先に送る", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const messages = [createQueueMessage(createSucceededEventOnBranch("feature/new-feature"))];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      const envWithoutToken: typeof env = { ...env, CLOUDFLARE_API_TOKEN: "" };
      await worker.queue(batch, envWithoutToken);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/production"]);
      const cloudflareApiCall = fetchCalls.find((call) => call.url.includes("api.cloudflare.com"));
      expect(cloudflareApiCall).toBeUndefined();
    });

    it("イベントに Worker 名がないときは、API を呼ばずに本番ブランチのビルドとして本番の通知先に送る", async () => {
      mockFetch((url) => {
        if (url.includes("hooks.slack.com")) {
          return new Response("ok");
        }
        return respondProductionBranchApis(url, "main") ?? new Response("Not found", { status: 404 });
      });

      const event: CloudflareEvent = {
        ...createSucceededEventOnBranch("feature/new-feature"),
        source: { type: "workersBuilds.worker" },
      };
      const messages = [createQueueMessage(event)];
      const batch = createMessageBatch("builds-event-subscriptions", messages);

      await worker.queue(batch, env);

      expect(getSlackWebhookUrls()).toEqual(["https://hooks.slack.com/production"]);
      const cloudflareApiCall = fetchCalls.find((call) => call.url.includes("api.cloudflare.com"));
      expect(cloudflareApiCall).toBeUndefined();
    });
  });
});
