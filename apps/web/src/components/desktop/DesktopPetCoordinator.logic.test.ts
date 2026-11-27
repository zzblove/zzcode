import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type ServerConfig,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDesktopPetBalancePayload,
  DESKTOP_PET_SESSION_ID_MAX_CHARS,
  DESKTOP_PET_TASK_MAX_CODE_POINTS,
  encodePetSessionId,
  resolveDesktopPetWorkStatus,
  truncatePetTask,
  type DesktopPetThreadSnapshot,
} from "./DesktopPetCoordinator.logic";

const ENV_A = EnvironmentId.make("env-local");
const THREAD_A = ThreadId.make("thread-alpha");
const THREAD_B = ThreadId.make("thread-beta");
const PROJECT_A = ProjectId.make("proj-1");
const PROVIDER_A = ProviderInstanceId.make("codex-main");
const RUN_1 = RunId.make("run-1");

function makeSnapshot(
  threadId: ThreadId,
  overrides: {
    readonly title?: string;
    readonly status?: "idle" | "running" | "failed";
    readonly pendingApproval?: boolean;
    readonly pendingUserInput?: boolean;
    readonly isFocusedRoute?: boolean;
    readonly updatedAt?: string;
    readonly lastError?: string | null;
    readonly archivedAt?: string | null;
    readonly visibleTurnItems?: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  } = {},
): DesktopPetThreadSnapshot {
  const updatedAt = DateTime.makeUnsafe(overrides.updatedAt ?? "2026-11-26T01:00:00.000Z");
  const isRunning = (overrides.status ?? "idle") === "running";
  const shell = presentThreadShell(ENV_A, {
    id: threadId,
    projectId: PROJECT_A,
    title: overrides.title ?? "Implement pet sync",
    providerInstanceId: PROVIDER_A,
    modelSelection: {
      instanceId: PROVIDER_A,
      model: "gpt-5.4",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: isRunning || overrides.status === "failed" ? RUN_1 : null,
    activeRunId: isRunning ? RUN_1 : null,
    status: overrides.status ?? "idle",
    activeProviderThreadId: null,
    pendingRuntimeRequest: overrides.pendingApproval
      ? {
          id: "req-1" as never,
          kind: "command",
          createdAt: updatedAt,
        }
      : overrides.pendingUserInput
        ? {
            id: "req-2" as never,
            kind: "user_input",
            createdAt: updatedAt,
          }
        : null,
    pendingBackgroundTasks: [],
    hasActionableProposedPlan: false,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    ...(overrides.lastError !== undefined ? { lastError: overrides.lastError } : {}),
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: updatedAt,
    updatedAt,
    archivedAt: overrides.archivedAt ? DateTime.makeUnsafe(overrides.archivedAt) : null,
    settledAt: null,
    settledOverride: null,
    lastVisitedAt: null,
    deletedAt: null,
    pullRequests: [],
    issues: [],
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
  });

  const sidebarStatus = overrides.pendingApproval
    ? "approval"
    : overrides.pendingUserInput
      ? "input"
      : overrides.status === "running"
        ? "working"
        : overrides.status === "failed"
          ? "failed"
          : "ready";

  return {
    thread: shell,
    status: sidebarStatus,
    isFocusedRoute: overrides.isFocusedRoute ?? false,
    ...(overrides.visibleTurnItems ? { visibleTurnItems: overrides.visibleTurnItems } : {}),
  };
}

describe("DesktopPetCoordinator.logic", () => {
  it("truncates task text to 40 code points and handles surrogate pairs cleanly", () => {
    expect(truncatePetTask("   ")).toBeNull();
    expect(truncatePetTask("Run\n  npm   test")).toBe("Run npm test");
    const longEmoji = "🚀".repeat(50);
    const truncated = truncatePetTask(longEmoji)!;
    expect(Array.from(truncated).length).toBe(DESKTOP_PET_TASK_MAX_CODE_POINTS);
    expect(truncated.endsWith("…")).toBe(true);
  });

  it("encodes sessionIds within the 128-character limit and rejects invalid inputs", () => {
    expect(encodePetSessionId({ environmentId: ENV_A, threadId: THREAD_A })).toBe(
      `t3:${ENV_A}::${THREAD_A}`,
    );
    const oversized = encodePetSessionId({
      environmentId: ENV_A,
      threadId: ThreadId.make("x".repeat(DESKTOP_PET_SESSION_ID_MAX_CHARS)),
    });
    expect(oversized).toBeNull();
  });

  it("prioritizes attention threads and extracts live tool activity on focused threads", () => {
    const cmdUpdatedAt = DateTime.makeUnsafe("2026-11-26T01:00:00.000Z");
    const cmdItem: ThreadStructureVisibleTurnItem = {
      position: 0,
      visibility: "local",
      sourceThreadId: THREAD_B,
      sourceItemId: TurnItemId.make("item-cmd"),
      item: {
        id: TurnItemId.make("item-cmd"),
        threadId: THREAD_B,
        runId: RUN_1,
        nodeId: NodeId.make("node-1"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "running",
        title: null,
        startedAt: null,
        completedAt: null,
        updatedAt: cmdUpdatedAt,
        type: "command_execution",
        input: "vp test apps/web",
      },
    };

    const backgroundApproval = makeSnapshot(THREAD_A, {
      status: "running",
      pendingApproval: true,
      isFocusedRoute: false,
    });
    const focusedWorking = makeSnapshot(THREAD_B, {
      status: "running",
      isFocusedRoute: true,
      visibleTurnItems: [cmdItem],
    });

    const attentionWin = resolveDesktopPetWorkStatus([focusedWorking, backgroundApproval], null);
    expect(attentionWin.payload).toEqual({
      state: "waiting",
      task: "Implement pet sync",
      sessionId: `t3:${ENV_A}::${THREAD_A}`,
    });
    expect(attentionWin.tracked?.threadId).toBe(THREAD_A);

    const activeTool = resolveDesktopPetWorkStatus([focusedWorking], null);
    expect(activeTool.payload).toEqual({
      state: "working",
      task: "vp test apps/web",
      sessionId: `t3:${ENV_A}::${THREAD_B}`,
    });

    const completed = resolveDesktopPetWorkStatus(
      [makeSnapshot(THREAD_B, { status: "idle", isFocusedRoute: true })],
      activeTool.tracked,
    );
    expect(completed.payload).toEqual({
      state: "success",
      task: "Implement pet sync",
      sessionId: `t3:${ENV_A}::${THREAD_B}`,
    });
    expect(completed.tracked).toBeNull();
    expect(completed.shouldClear).toBe(false);

    const errored = resolveDesktopPetWorkStatus(
      [makeSnapshot(THREAD_B, { status: "failed", lastError: "Rate limited" })],
      activeTool.tracked,
    );
    expect(errored.payload).toEqual({
      state: "error",
      task: "Rate limited",
      sessionId: `t3:${ENV_A}::${THREAD_B}`,
    });
  });

  it("maps reasoning and streaming assistant turn items to thinking and result states", () => {
    const reasoningItem: ThreadStructureVisibleTurnItem = {
      position: 0,
      visibility: "local",
      sourceThreadId: THREAD_A,
      sourceItemId: TurnItemId.make("item-reason"),
      item: {
        id: TurnItemId.make("item-reason"),
        threadId: THREAD_A,
        runId: RUN_1,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "running",
        title: "Planning adapter",
        startedAt: null,
        completedAt: null,
        type: "reasoning",
        streaming: true,
      },
    };
    const thinking = resolveDesktopPetWorkStatus(
      [
        makeSnapshot(THREAD_A, {
          status: "running",
          isFocusedRoute: true,
          visibleTurnItems: [reasoningItem],
        }),
      ],
      null,
    );
    expect(thinking.payload?.state).toBe("thinking");
    expect(thinking.payload?.task).toBe("Planning adapter");

    const assistantItem: ThreadStructureVisibleTurnItem = {
      position: 1,
      visibility: "local",
      sourceThreadId: THREAD_A,
      sourceItemId: TurnItemId.make("item-msg"),
      item: {
        id: TurnItemId.make("item-msg"),
        threadId: THREAD_A,
        runId: RUN_1,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: null,
        startedAt: null,
        completedAt: null,
        type: "assistant_message",
        messageId: MessageId.make("msg-1"),
        streaming: true,
      },
    };
    const replying = resolveDesktopPetWorkStatus(
      [
        makeSnapshot(THREAD_A, {
          status: "running",
          isFocusedRoute: true,
          visibleTurnItems: [reasoningItem, assistantItem],
        }),
      ],
      null,
    );
    expect(replying.payload?.state).toBe("result");
  });

  it("aggregates multi-account subscription and HTTP quota windows into a 2-page custom balance payload", () => {
    const empty: LimitPresentations = new Map();
    expect(buildDesktopPetBalancePayload(empty)).toBeNull();

    const now = Date.parse("2026-11-26T00:00:00.000Z");
    const presentations: LimitPresentations = new Map([
      [
        ENV_A,
        {
          entry: { target: { label: "Local" } },
          serverConfig: {
            providers: [
              {
                instanceId: PROVIDER_A,
                driver: "codex",
                enabled: true,
                installed: true,
                status: { state: "ready" },
                auth: { status: "authenticated", email: "alice@example.com" },
                models: [],
                usageLimits: {
                  checkedAt: "2026-11-26T00:00:00.000Z",
                  windows: [
                    {
                      id: "five-hour",
                      kind: "session",
                      label: "5h",
                      usedPercent: 18,
                      resetsAt: "2026-11-26T03:00:00.000Z",
                      windowDurationMins: 300,
                    },
                    {
                      id: "weekly",
                      kind: "weekly",
                      label: "Weekly",
                      usedPercent: 45,
                      resetsAt: "2026-11-29T00:00:00.000Z",
                    },
                  ],
                },
              } as unknown as ServerConfig["providers"][number],
            ],
            usageLimitSources: [
              {
                id: "http-hub" as never,
                kind: "http",
                label: "Team Hub",
                checkedAt: "2026-11-26T00:00:00.000Z",
                accounts: [],
                quotaAccounts: [
                  {
                    id: "acct-2",
                    label: "bob@example.com",
                    windows: [
                      {
                        id: "w-1",
                        kind: "weekly",
                        label: "7d",
                        usedPercent: 70,
                        resetsAt: "2026-11-27T00:00:00.000Z",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);

    const payload = buildDesktopPetBalancePayload(presentations, now);
    expect(payload).not.toBeNull();
    expect(payload?.shape).toBe("custom");
    // Minimum remaining across all accounts is 30% (used 70%).
    expect(payload?.data.percent).toBe(70);
    expect(payload?.data.views).toHaveLength(2);
    const serialized = JSON.stringify(payload);
    expect(serialized).toContain("alice@example.com");
    expect(serialized).toContain("bob@example.com");
    expect(serialized).toContain("最低 30%");
    expect(serialized).toContain("30%");
  });
});
