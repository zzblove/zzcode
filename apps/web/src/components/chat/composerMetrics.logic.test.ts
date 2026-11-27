import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  type OrchestrationV2ProviderTurn,
  type ServerProvider,
  type ServerProviderUsageLimits,
  UsageLimitSourceId,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  formatTokensPerSecond,
  hasComposerMetrics,
  resolveComposerContextRing,
  resolveComposerLimitRings,
  resolveComposerTelemetryPill,
} from "./composerMetrics.logic";

const NOW_ISO = "2026-10-30T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const CHECKED_AT = "2026-10-30T11:59:00.000Z";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");

const THREAD_A = ProviderThreadId.make("provider-thread-a");
const THREAD_B = ProviderThreadId.make("provider-thread-b");

function ts(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

function makeTurn(overrides: {
  readonly id: string;
  readonly ordinal?: number;
  readonly providerThreadId?: ProviderThreadId;
  readonly status?: OrchestrationV2ProviderTurn["status"];
  readonly startMs?: number;
  readonly endMs?: number | null;
  readonly model?: string;
  readonly turnTokenUsage?: OrchestrationV2ProviderTurn["turnTokenUsage"];
  readonly tokenUsage?: OrchestrationV2ProviderTurn["tokenUsage"];
}): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make(overrides.id),
    providerThreadId: overrides.providerThreadId ?? THREAD_A,
    ordinal: overrides.ordinal ?? 1,
    status: overrides.status ?? "completed",
    startedAt: ts(overrides.startMs ?? 0),
    completedAt: overrides.endMs === null ? null : ts(overrides.endMs ?? 2_000),
    ...(overrides.model !== undefined ? { model: overrides.model } : {}),
    ...(overrides.turnTokenUsage !== undefined ? { turnTokenUsage: overrides.turnTokenUsage } : {}),
    ...(overrides.tokenUsage !== undefined ? { tokenUsage: overrides.tokenUsage } : {}),
  } as unknown as OrchestrationV2ProviderTurn;
}

function makeVisibleItem(overrides: {
  readonly type: ThreadStructureVisibleTurnItem["item"]["type"];
  readonly turnId: string;
  readonly startMs: number;
  readonly endMs: number | null;
}): ThreadStructureVisibleTurnItem {
  return {
    item: {
      type: overrides.type,
      providerTurnId: ProviderTurnId.make(overrides.turnId),
      startedAt: ts(overrides.startMs),
      completedAt: overrides.endMs === null ? null : ts(overrides.endMs),
    },
  } as unknown as ThreadStructureVisibleTurnItem;
}

function makeProvider(overrides: {
  readonly instanceId: string;
  readonly driver?: ProviderDriverKind;
  readonly displayName?: string;
  readonly accentColor?: string;
  readonly email?: string;
  readonly authLabel?: string;
  readonly authType?: string;
  readonly endpoint?: string;
  readonly usageLimits?: ServerProviderUsageLimits;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(overrides.instanceId),
    driver: overrides.driver ?? CLAUDE_DRIVER,
    ...(overrides.displayName !== undefined ? { displayName: overrides.displayName } : {}),
    ...(overrides.accentColor !== undefined ? { accentColor: overrides.accentColor } : {}),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: overrides.authType ?? "oauth",
      ...(overrides.authLabel !== undefined ? { label: overrides.authLabel } : {}),
      ...(overrides.email !== undefined ? { email: overrides.email } : {}),
      ...(overrides.endpoint !== undefined ? { endpoint: overrides.endpoint } : {}),
    },
    checkedAt: CHECKED_AT,
    models: [],
    slashCommands: [],
    skills: [],
    ...(overrides.usageLimits !== undefined ? { usageLimits: overrides.usageLimits } : {}),
  };
}

describe("resolveComposerContextRing", () => {
  it("returns null when snapshot is absent or zero", () => {
    expect(resolveComposerContextRing(null)).toBeNull();
    expect(
      resolveComposerContextRing({
        usedTokens: 0,
        maxTokens: 200_000,
        usedPercentage: 0,
        autoCompactThreshold: null,
      } as ContextWindowSnapshot),
    ).toBeNull();
  });

  it("derives normal, warning, and critical tones from percentage and compaction threshold", () => {
    expect(
      resolveComposerContextRing({
        usedTokens: 50_000,
        maxTokens: 200_000,
        usedPercentage: 25,
        autoCompactThreshold: 170_000,
      } as ContextWindowSnapshot),
    ).toMatchObject({ percent: 25, progress: 0.25, tone: "normal" });

    expect(
      resolveComposerContextRing({
        usedTokens: 136_000,
        maxTokens: 200_000,
        usedPercentage: 68,
        autoCompactThreshold: 170_000,
      } as ContextWindowSnapshot),
    ).toMatchObject({ percent: 68, tone: "warning" });

    expect(
      resolveComposerContextRing({
        usedTokens: 172_000,
        maxTokens: 200_000,
        usedPercentage: 86,
        autoCompactThreshold: 170_000,
      } as ContextWindowSnapshot),
    ).toMatchObject({ percent: 86, tone: "critical" });
  });

  it("handles unknown max context window without hiding token usage", () => {
    expect(
      resolveComposerContextRing({
        usedTokens: 18_400,
        maxTokens: null,
        usedPercentage: null,
        autoCompactThreshold: null,
      } as ContextWindowSnapshot),
    ).toEqual({
      usedTokens: 18_400,
      maxTokens: null,
      percent: null,
      progress: 0.25,
      autoCompactThreshold: null,
      tone: "normal",
    });
  });
});

describe("resolveComposerTelemetryPill", () => {
  it("computes generation speed excluding tool/approval waits and exact cache hit ratio", () => {
    const turn = makeTurn({
      id: "turn-1",
      startMs: 0,
      endMs: 12_000,
      model: "claude-opus-4-6",
      turnTokenUsage: {
        usageScope: "main_agent",
        hasSubagents: false,
        usageStatus: "complete",
        inputTokens: 100_000,
        cachedInputTokens: 97_000,
        cacheCreationTokens: 1_500,
        outputTokens: 95,
        reasoningTokens: 20,
      },
    });
    const items = [
      // Generation runs 0..1500ms and 10500..12000ms (total 3000ms), while tool waits 1000..10500ms.
      // Net generation span: [0..1000] (1000ms) + [10500..12000] (1500ms) = 2500ms -> 95 / 2.5s?
      // Let's cover clean non-overlapping [0..1000] + wait [1000..11000] + [11000..12000] = 2000ms -> 47.5 tok/s!
      makeVisibleItem({ type: "reasoning", turnId: "turn-1", startMs: 0, endMs: 1_000 }),
      makeVisibleItem({
        type: "command_execution",
        turnId: "turn-1",
        startMs: 1_000,
        endMs: 11_000,
      }),
      makeVisibleItem({
        type: "assistant_message",
        turnId: "turn-1",
        startMs: 11_000,
        endMs: 12_000,
      }),
    ];

    const result = resolveComposerTelemetryPill({
      providerTurns: [turn],
      visibleTurnItems: items,
      activeProviderThreadId: THREAD_A,
      nowMs: NOW_MS + 12_000,
    });

    expect(result).not.toBeNull();
    expect(result?.tokensPerSecond).toBeCloseTo(47.5, 5);
    expect(formatTokensPerSecond(result!.tokensPerSecond!)).toBe("47.5");
    expect(result?.cacheHitPercent).toBe(97);
    expect(result?.durationMs).toBe(2_000);
    expect(result?.model).toBe("claude-opus-4-6");
  });

  it("omits implausible burst speeds (<250ms or >500 tok/s) while keeping cache hit rate", () => {
    const turn = makeTurn({
      id: "turn-burst",
      startMs: 0,
      endMs: 100,
      turnTokenUsage: {
        usageScope: "main_agent",
        hasSubagents: false,
        usageStatus: "complete",
        inputTokens: 10_000,
        cachedInputTokens: 9_000,
        outputTokens: 200,
      },
    });
    const result = resolveComposerTelemetryPill({
      providerTurns: [turn],
      visibleTurnItems: [
        makeVisibleItem({
          type: "assistant_message",
          turnId: "turn-burst",
          startMs: 0,
          endMs: 100,
        }),
      ],
      activeProviderThreadId: THREAD_A,
    });

    expect(result).not.toBeNull();
    expect(result?.tokensPerSecond).toBeNull();
    expect(result?.cacheHitPercent).toBe(90);
  });

  it("omits cache hit when cachedInputTokens is not reported instead of showing 0%", () => {
    const turn = makeTurn({
      id: "turn-nocache",
      startMs: 0,
      endMs: 2_000,
      turnTokenUsage: {
        usageScope: "main_agent",
        hasSubagents: false,
        usageStatus: "complete",
        inputTokens: 4_000,
        outputTokens: 100,
      },
    });
    const result = resolveComposerTelemetryPill({
      providerTurns: [turn],
      visibleTurnItems: [
        makeVisibleItem({
          type: "assistant_message",
          turnId: "turn-nocache",
          startMs: 0,
          endMs: 2_000,
        }),
      ],
      activeProviderThreadId: THREAD_A,
    });

    expect(result).not.toBeNull();
    expect(result?.tokensPerSecond).toBe(50);
    expect(result?.cacheHitPercent).toBeNull();
  });

  it("scopes selection to activeProviderThreadId and chooses highest ordinal measurable turn", () => {
    const turnA = makeTurn({
      id: "turn-a",
      ordinal: 1,
      providerThreadId: THREAD_A,
      startMs: 0,
      endMs: 2_000,
      turnTokenUsage: {
        usageScope: "main_agent",
        hasSubagents: false,
        usageStatus: "complete",
        inputTokens: 1_000,
        cachedInputTokens: 500,
        outputTokens: 80,
      },
    });
    const turnB = makeTurn({
      id: "turn-b",
      ordinal: 2,
      providerThreadId: THREAD_B,
      startMs: 0,
      endMs: 2_000,
      turnTokenUsage: {
        usageScope: "main_agent",
        hasSubagents: false,
        usageStatus: "complete",
        inputTokens: 1_000,
        cachedInputTokens: 990,
        outputTokens: 200,
      },
    });

    const result = resolveComposerTelemetryPill({
      providerTurns: [turnA, turnB],
      visibleTurnItems: [
        makeVisibleItem({ type: "assistant_message", turnId: "turn-a", startMs: 0, endMs: 2_000 }),
        makeVisibleItem({ type: "assistant_message", turnId: "turn-b", startMs: 0, endMs: 2_000 }),
      ],
      activeProviderThreadId: THREAD_A,
    });

    expect(result?.turnId).toBe("turn-a");
    expect(result?.cacheHitPercent).toBe(50);
  });
});

describe("resolveComposerLimitRings", () => {
  it("strictly isolates quota rings per account instance even within the same driver", () => {
    const workAccount = makeProvider({
      instanceId: "claude-work",
      displayName: "Work Claude",
      email: "work@acme.dev",
      accentColor: "#d97757",
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 18,
            windowDurationMins: 300,
            resetsAt: "2026-10-30T14:00:00.000Z",
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 40,
            windowDurationMins: 10080,
            resetsAt: "2026-11-04T12:00:00.000Z",
          },
        ],
      },
    });
    const personalAccount = makeProvider({
      instanceId: "claude-personal",
      displayName: "Personal Claude",
      email: "me@home.dev",
      accentColor: "#10b981",
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 92,
            windowDurationMins: 300,
            resetsAt: "2026-10-30T15:00:00.000Z",
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 10,
            windowDurationMins: 10080,
            resetsAt: "2026-11-05T12:00:00.000Z",
          },
        ],
      },
    });

    const workResult = resolveComposerLimitRings({
      providerInstanceId: workAccount.instanceId,
      model: "claude-opus-4-6",
      providers: [workAccount, personalAccount],
      sources: [],
      now: NOW_MS,
    });
    const personalResult = resolveComposerLimitRings({
      providerInstanceId: personalAccount.instanceId,
      model: "claude-opus-4-6",
      providers: [workAccount, personalAccount],
      sources: [],
      now: NOW_MS,
    });

    expect(workResult?.displayName).toBe("Work Claude");
    expect(workResult?.email).toBe("work@acme.dev");
    expect(workResult?.rings.map((r) => [r.kind, r.remainingPercent])).toEqual([
      ["session", 82],
      ["weekly", 60],
    ]);

    expect(personalResult?.displayName).toBe("Personal Claude");
    expect(personalResult?.email).toBe("me@home.dev");
    expect(personalResult?.rings.map((r) => [r.kind, r.remainingPercent, r.tone])).toEqual([
      ["session", 8, "critical"],
      ["weekly", 90, "normal"],
    ]);
  });

  it("matches model-scoped weekly windows cleanly and preserves allWindows for tooltip", () => {
    const claudeAccount = makeProvider({
      instanceId: "claudeAgent",
      displayName: "Main Claude",
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 20,
            windowDurationMins: 300,
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 30,
            windowDurationMins: 10080,
          },
          {
            id: "seven_day_sonnet",
            kind: "weekly",
            label: "Sonnet",
            usedPercent: 80,
            modelIds: ["claude-sonnet-4-6"],
            windowDurationMins: 10080,
          },
        ],
      },
    });

    const onOpus = resolveComposerLimitRings({
      providerInstanceId: claudeAccount.instanceId,
      model: "claude-opus-4-6",
      providers: [claudeAccount],
      sources: [],
      now: NOW_MS,
    });
    expect(onOpus?.rings.find((r) => r.kind === "weekly")?.id).toBe("seven_day");
    expect(onOpus?.rings.find((r) => r.kind === "weekly")?.remainingPercent).toBe(70);

    const onSonnet = resolveComposerLimitRings({
      providerInstanceId: claudeAccount.instanceId,
      model: "claude-sonnet-4-6",
      providers: [claudeAccount],
      sources: [],
      now: NOW_MS,
    });
    expect(onSonnet?.rings.find((r) => r.kind === "weekly")?.id).toBe("seven_day_sonnet");
    expect(onSonnet?.rings.find((r) => r.kind === "weekly")?.remainingPercent).toBe(20);
    expect(onSonnet?.allWindows.length).toBe(3);
  });

  it("resolves pooled hub accounts scoped to active model and endpoint", () => {
    const customClaude = makeProvider({
      instanceId: "claude-hub",
      displayName: "CLIProxy Claude",
      authType: "customEndpoint",
      endpoint: "http://127.0.0.1:8317",
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [],
        unavailable: { reason: "unsupported" },
      },
    });
    const hubSource: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("cliproxy"),
      kind: "cliproxy",
      label: "Hub",
      origin: "http://127.0.0.1:8317",
      checkedAt: CHECKED_AT,
      accounts: [
        {
          id: "acc-1.json",
          driver: CLAUDE_DRIVER,
          models: ["claude-opus-4-6"],
          usageLimits: {
            checkedAt: CHECKED_AT,
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Session",
                usedPercent: 20,
                windowDurationMins: 300,
              },
              {
                id: "seven_day",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 40,
                windowDurationMins: 10080,
              },
            ],
          },
        },
        {
          id: "acc-2.json",
          driver: CODEX_DRIVER,
          models: ["gpt-5.4"],
          usageLimits: {
            checkedAt: CHECKED_AT,
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Session",
                usedPercent: 90,
                windowDurationMins: 300,
              },
            ],
          },
        },
      ],
    };

    const resolved = resolveComposerLimitRings({
      providerInstanceId: customClaude.instanceId,
      model: "claude-opus-4-6",
      providers: [customClaude],
      sources: [hubSource],
      now: NOW_MS,
    });

    expect(resolved?.sourceKind).toBe("pool");
    expect(resolved?.rings.map((r) => [r.kind, r.remainingPercent, r.accountCount])).toEqual([
      ["session", 80, 1],
      ["weekly", 60, 1],
    ]);
  });

  it("hides limit rings for multi-model fanout drafts and non-subscription providers", () => {
    const subProvider = makeProvider({
      instanceId: "codex",
      driver: CODEX_DRIVER,
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 25 }],
      },
    });
    const antigravity = makeProvider({
      instanceId: "antigravity",
      driver: ANTIGRAVITY_DRIVER,
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [],
        unavailable: { reason: "unsupported" },
      },
    });

    expect(
      resolveComposerLimitRings({
        providerInstanceId: subProvider.instanceId,
        model: "gpt-5.4",
        providers: [subProvider],
        sources: [],
        isMultiModel: true,
        now: NOW_MS,
      }),
    ).toBeNull();

    expect(
      resolveComposerLimitRings({
        providerInstanceId: antigravity.instanceId,
        model: "gemini-2.5-pro",
        providers: [antigravity],
        sources: [],
        now: NOW_MS,
      }),
    ).toBeNull();

    expect(
      hasComposerMetrics({
        contextRing: null,
        telemetryPill: null,
        limitRings: null,
      }),
    ).toBe(false);
  });
});
