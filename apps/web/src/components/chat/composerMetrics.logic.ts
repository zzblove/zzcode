import * as DateTime from "effect/DateTime";
import type {
  OrchestrationV2ProviderTurn,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ServerProvider,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import {
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  type LimitPace,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import {
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const MIN_GENERATION_SPAN_MS = 250;
const MAX_PLAUSIBLE_TOKENS_PER_SECOND = 500;

const GENERATION_ITEM_TYPES: ReadonlySet<ThreadStructureVisibleTurnItem["item"]["type"]> = new Set([
  "assistant_message",
  "reasoning",
]);

const WAIT_ITEM_TYPES: ReadonlySet<ThreadStructureVisibleTurnItem["item"]["type"]> = new Set([
  "command_execution",
  "dynamic_tool",
  "file_change",
  "file_search",
  "web_search",
  "subagent",
  "approval_request",
  "user_input_request",
  "secret_request",
  "link_request",
  "feedback_request",
]);

export type ComposerMetricTone = "normal" | "warning" | "critical";

export interface ComposerContextRing {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly percent: number | null;
  readonly progress: number;
  readonly autoCompactThreshold: number | null;
  readonly tone: ComposerMetricTone;
}

export interface ComposerTelemetryPill {
  readonly turnId: string;
  readonly tokensPerSecond: number | null;
  readonly cacheHitPercent: number | null;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly durationMs: number | null;
  readonly model: string | null;
}

export interface ComposerLimitAccountSummary {
  readonly key: string;
  readonly label: string | null;
  readonly email: string | null;
  readonly driver: ProviderDriverKind | null;
  readonly remainingPercent: number;
  readonly resetsAt: string | null;
}

export interface ComposerLimitRing {
  readonly id: string;
  readonly kind: "session" | "weekly";
  readonly label: string;
  readonly remainingPercent: number;
  readonly timeLeftPercent: number | null;
  readonly pace: LimitPace | null;
  readonly resetsAt: string | null;
  readonly restorePercent: number | null;
  readonly tone: ComposerMetricTone;
  readonly sourceKind: "instance" | "pool";
  readonly accountCount: number;
  readonly poolHubs: ReadonlyArray<string>;
  readonly poolSignedIn: boolean;
  readonly members: ReadonlyArray<ComposerLimitAccountSummary>;
}

export interface ComposerLimitWindowSummary {
  readonly id: string;
  readonly label: string;
  readonly remainingPercent: number;
  readonly resetsAt: string | null;
}

export interface ComposerLimitRingsResult {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind | null;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly authLabel: string | null;
  readonly accentColor: string | null;
  readonly sourceKind: "instance" | "pool";
  readonly notice: string | null;
  readonly limits: ServerProviderUsageLimits | null;
  readonly rings: ReadonlyArray<ComposerLimitRing>;
  readonly allWindows: ReadonlyArray<ComposerLimitWindowSummary>;
}

type TimeInterval = readonly [startMs: number, endMs: number];

function toEpochMs(value: DateTime.Utc | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const ms = DateTime.toEpochMillis(value);
  return Number.isFinite(ms) ? ms : null;
}

function mergeIntervals(intervals: ReadonlyArray<TimeInterval>): ReadonlyArray<TimeInterval> {
  const valid = intervals
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (valid.length === 0) return [];
  const merged: Array<[number, number]> = [[valid[0]![0], valid[0]![1]]];
  for (let i = 1; i < valid.length; i += 1) {
    const [start, end] = valid[i]!;
    const last = merged[merged.length - 1]!;
    if (start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function totalDurationMs(intervals: ReadonlyArray<TimeInterval>): number {
  let total = 0;
  for (const [start, end] of intervals) {
    if (end > start) total += end - start;
  }
  return total;
}

function subtractIntervals(
  base: ReadonlyArray<TimeInterval>,
  cuts: ReadonlyArray<TimeInterval>,
): ReadonlyArray<TimeInterval> {
  if (base.length === 0) return [];
  if (cuts.length === 0) return base;
  const result: Array<TimeInterval> = [];
  let cutIndex = 0;
  for (const [baseStart, baseEnd] of base) {
    let cursor = baseStart;
    while (cutIndex < cuts.length && cuts[cutIndex]![1] <= cursor) {
      cutIndex += 1;
    }
    let scan = cutIndex;
    while (scan < cuts.length && cuts[scan]![0] < baseEnd) {
      const [cutStart, cutEnd] = cuts[scan]!;
      if (cutStart > cursor) {
        result.push([cursor, Math.min(cutStart, baseEnd)]);
      }
      if (cutEnd >= baseEnd) {
        cursor = baseEnd;
        break;
      }
      cursor = Math.max(cursor, cutEnd);
      scan += 1;
    }
    if (cursor < baseEnd) {
      result.push([cursor, baseEnd]);
    }
  }
  return result;
}

function isPlausibleRate(outputTokens: number, durationMs: number): number | null {
  if (!Number.isFinite(outputTokens) || outputTokens <= 0) return null;
  if (!Number.isFinite(durationMs) || durationMs < MIN_GENERATION_SPAN_MS) return null;
  const rate = outputTokens / (durationMs / 1000);
  if (!Number.isFinite(rate) || rate <= 0 || rate > MAX_PLAUSIBLE_TOKENS_PER_SECOND) return null;
  return rate;
}

export function formatTokensPerSecond(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0";
  if (rate >= 100) return String(Math.round(rate));
  return rate.toFixed(1);
}

export function resolveComposerContextRing(
  snapshot: ContextWindowSnapshot | null,
): ComposerContextRing | null {
  if (!snapshot || !Number.isFinite(snapshot.usedTokens) || snapshot.usedTokens <= 0) {
    return null;
  }
  const maxTokens = snapshot.maxTokens ?? null;
  const autoCompactThreshold = snapshot.autoCompactThreshold ?? null;
  const percent =
    snapshot.usedPercentage !== null && Number.isFinite(snapshot.usedPercentage)
      ? Math.max(0, Math.min(100, Math.round(snapshot.usedPercentage)))
      : null;
  const progress =
    snapshot.usedPercentage !== null && Number.isFinite(snapshot.usedPercentage)
      ? Math.max(0, Math.min(1, snapshot.usedPercentage / 100))
      : 0.25;
  const critical =
    (autoCompactThreshold !== null &&
      autoCompactThreshold > 0 &&
      snapshot.usedTokens >= autoCompactThreshold) ||
    (percent !== null && percent >= 85);
  const warning = !critical && percent !== null && percent >= 65;

  return {
    usedTokens: snapshot.usedTokens,
    maxTokens,
    percent,
    progress,
    autoCompactThreshold,
    tone: critical ? "critical" : warning ? "warning" : "normal",
  };
}

function readTurnMetrics(turn: OrchestrationV2ProviderTurn) {
  const summary = turn.turnTokenUsage;
  const live = turn.tokenUsage;
  const outputTokens = summary?.outputTokens ?? live?.outputTokens ?? null;
  const reasoningTokens = summary?.reasoningTokens ?? live?.reasoningOutputTokens ?? null;
  const inputTokens = summary?.inputTokens ?? live?.inputTokens ?? null;
  const cachedInputTokens = summary?.cachedInputTokens ?? live?.cachedInputTokens ?? null;
  const cacheCreationTokens = summary?.cacheCreationTokens ?? null;
  return {
    outputTokens,
    reasoningTokens,
    inputTokens,
    cachedInputTokens,
    cacheCreationTokens,
  };
}

function hasMeasurableTurnMetrics(turn: OrchestrationV2ProviderTurn): boolean {
  const metrics = readTurnMetrics(turn);
  return (
    (metrics.outputTokens !== null && metrics.outputTokens > 0) ||
    (metrics.cachedInputTokens !== null && metrics.inputTokens !== null && metrics.inputTokens > 0)
  );
}

function selectTelemetryTurn(
  providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  activeProviderThreadId?: ProviderThreadId | null,
): OrchestrationV2ProviderTurn | null {
  const scoped =
    activeProviderThreadId != null
      ? providerTurns.filter((turn) => turn.providerThreadId === activeProviderThreadId)
      : providerTurns;
  const pool = scoped.length > 0 ? scoped : activeProviderThreadId == null ? providerTurns : [];

  let latestMeasurable: OrchestrationV2ProviderTurn | null = null;
  for (const turn of pool) {
    if (!hasMeasurableTurnMetrics(turn)) continue;
    if (!latestMeasurable || turn.ordinal > latestMeasurable.ordinal) {
      latestMeasurable = turn;
    }
  }
  return latestMeasurable;
}

export function resolveComposerTelemetryPill(input: {
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  readonly activeProviderThreadId?: ProviderThreadId | null | undefined;
  readonly nowMs?: number | undefined;
}): ComposerTelemetryPill | null {
  const turn = selectTelemetryTurn(input.providerTurns, input.activeProviderThreadId ?? null);
  if (!turn) return null;

  const { outputTokens, reasoningTokens, inputTokens, cachedInputTokens, cacheCreationTokens } =
    readTurnMetrics(turn);

  const cacheHitPercent =
    cachedInputTokens !== null &&
    inputTokens !== null &&
    Number.isFinite(cachedInputTokens) &&
    Number.isFinite(inputTokens) &&
    inputTokens > 0
      ? Math.max(0, Math.min(100, Math.round((cachedInputTokens / inputTokens) * 100)))
      : null;

  const now = input.nowMs ?? Date.now();
  const turnStartMs = toEpochMs(turn.startedAt);
  const turnEndMs = toEpochMs(turn.completedAt) ?? (turn.status === "running" ? now : null);
  const openItemFallbackEndMs = turn.status === "running" ? now : turnEndMs;

  const rawGenSpans: Array<TimeInterval> = [];
  const rawWaitSpans: Array<TimeInterval> = [];
  for (const row of input.visibleTurnItems) {
    const item = row.item;
    if (item.providerTurnId !== turn.id) continue;
    const startMs = toEpochMs(item.startedAt);
    const endMs = toEpochMs(item.completedAt) ?? openItemFallbackEndMs;
    if (startMs === null || endMs === null || endMs <= startMs) continue;
    if (GENERATION_ITEM_TYPES.has(item.type)) {
      rawGenSpans.push([startMs, endMs]);
    } else if (WAIT_ITEM_TYPES.has(item.type)) {
      rawWaitSpans.push([startMs, endMs]);
    }
  }

  const mergedWaits = mergeIntervals(rawWaitSpans);
  const mergedGenItems = mergeIntervals(rawGenSpans);
  const netItemGenMs = totalDurationMs(subtractIntervals(mergedGenItems, mergedWaits));
  const netTurnGenMs =
    turnStartMs !== null && turnEndMs !== null && turnEndMs > turnStartMs
      ? totalDurationMs(subtractIntervals([[turnStartMs, turnEndMs]], mergedWaits))
      : 0;

  let durationMs: number | null = null;
  let tokensPerSecond: number | null = null;
  if (outputTokens !== null && outputTokens > 0) {
    const itemRate = isPlausibleRate(outputTokens, netItemGenMs);
    if (itemRate !== null) {
      durationMs = netItemGenMs;
      tokensPerSecond = itemRate;
    } else {
      const turnRate = isPlausibleRate(outputTokens, netTurnGenMs);
      if (turnRate !== null) {
        durationMs = netTurnGenMs;
        tokensPerSecond = turnRate;
      }
    }
  }

  if (durationMs === null && netItemGenMs > 0) {
    durationMs = netItemGenMs;
  } else if (durationMs === null && netTurnGenMs > 0) {
    durationMs = netTurnGenMs;
  }

  if (tokensPerSecond === null && cacheHitPercent === null) {
    return null;
  }

  return {
    turnId: turn.id,
    tokensPerSecond,
    cacheHitPercent,
    inputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    durationMs,
    model: turn.model ?? null,
  };
}

function matchesModelScope(scope: string, activeModel: string): boolean {
  const normalizedScope = scope.trim().toLowerCase();
  const normalizedModel = activeModel.trim().toLowerCase();
  if (!normalizedScope || !normalizedModel) return false;
  if (normalizedModel === normalizedScope || normalizedModel.includes(normalizedScope)) {
    return true;
  }
  const tokens = normalizedModel.split(/[^a-z0-9]+/).filter(Boolean);
  return tokens.includes(normalizedScope);
}

function windowModelScopes(window: ServerProviderUsageWindow): readonly string[] {
  const fromModelIds = (window.modelIds ?? []).map((id) => id.trim()).filter(Boolean);
  if (fromModelIds.length > 0) return fromModelIds;
  if (window.id.startsWith("seven_day_") && window.id.length > "seven_day_".length) {
    return [window.id.slice("seven_day_".length)];
  }
  return [];
}

function windowSortRank(window: ServerProviderUsageWindow): number {
  if (window.kind === "session" || window.id === "five_hour" || window.windowDurationMins === 300) {
    return 0;
  }
  if (window.kind === "weekly" && windowModelScopes(window).length === 0) {
    return 1;
  }
  if (window.kind === "weekly") {
    return 2;
  }
  return 3;
}

function isSessionWindow(window: {
  readonly id?: string;
  readonly kind: string;
  readonly windowDurationMins?: number | undefined;
}): boolean {
  return (
    window.kind === "session" || window.id === "five_hour" || window.windowDurationMins === 300
  );
}

function isWeeklyWindow(window: {
  readonly id?: string;
  readonly kind: string;
  readonly windowDurationMins?: number | undefined;
}): boolean {
  return (
    window.kind === "weekly" ||
    Boolean(window.id?.startsWith("seven_day")) ||
    window.windowDurationMins === 10080
  );
}

function limitTone(remaining: number): ComposerMetricTone {
  if (remaining <= 10) return "critical";
  if (remaining <= 25) return "warning";
  return "normal";
}

function pickInstanceLimitWindows(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  activeModel: string | null,
): {
  readonly session: ServerProviderUsageWindow | null;
  readonly weekly: ServerProviderUsageWindow | null;
} {
  const session = windows.find((window) => isSessionWindow(window)) ?? null;
  const weeklyCandidates = windows.filter((window) => isWeeklyWindow(window));
  if (weeklyCandidates.length === 0) {
    return { session, weekly: null };
  }
  const generalWeekly =
    weeklyCandidates.find((window) => windowModelScopes(window).length === 0) ?? null;
  const scopedMatches =
    activeModel !== null
      ? weeklyCandidates.filter((window) => {
          const scopes = windowModelScopes(window);
          return scopes.some((scope) => matchesModelScope(scope, activeModel));
        })
      : [];

  const relevantWeekly = [generalWeekly, ...scopedMatches].filter(
    (window): window is ServerProviderUsageWindow => window !== null,
  );
  if (relevantWeekly.length === 0) {
    return { session, weekly: null };
  }
  // Pick the tighter relevant weekly constraint (lowest remaining headroom) for the active model.
  let chosenWeekly = relevantWeekly[0]!;
  for (let i = 1; i < relevantWeekly.length; i += 1) {
    const candidate = relevantWeekly[i]!;
    if (remainingPercent(candidate) < remainingPercent(chosenWeekly)) {
      chosenWeekly = candidate;
    }
  }
  return { session, weekly: chosenWeekly };
}

function buildInstanceRing(
  window: ServerProviderUsageWindow,
  kind: "session" | "weekly",
  now: number,
  memberMeta: {
    readonly key: string;
    readonly label: string | null;
    readonly email: string | null;
    readonly driver: ProviderDriverKind | null;
  },
): ComposerLimitRing {
  const left = remainingPercent(window);
  return {
    id: window.id,
    kind,
    label: window.label,
    remainingPercent: left,
    timeLeftPercent: paceRemainingPercent(window, now),
    pace: paceOf(window, now),
    resetsAt: window.resetsAt ?? null,
    restorePercent: null,
    tone: limitTone(left),
    sourceKind: "instance",
    accountCount: 1,
    poolHubs: [],
    poolSignedIn: false,
    members: [
      {
        key: memberMeta.key,
        label: memberMeta.label,
        email: memberMeta.email,
        driver: memberMeta.driver,
        remainingPercent: left,
        resetsAt: window.resetsAt ?? null,
      },
    ],
  };
}

function pickPoolWindowByKind(
  windows: ReadonlyArray<LimitPoolWindow>,
  kind: "session" | "weekly",
  activeModel: string | null,
): LimitPoolWindow | null {
  const candidates = windows.filter((window) =>
    kind === "session" ? isSessionWindow(window) : isWeeklyWindow(window),
  );
  if (candidates.length === 0) return null;
  if (kind === "session") return candidates[0]!;

  const relevant = candidates.filter((window) => {
    const scopes = window.members.flatMap((member) => windowModelScopes(member.window));
    if (scopes.length === 0) return true;
    return activeModel !== null && scopes.some((scope) => matchesModelScope(scope, activeModel));
  });
  if (relevant.length === 0) return null;
  let chosen = relevant[0]!;
  for (let i = 1; i < relevant.length; i += 1) {
    if (relevant[i]!.remainingPercent < chosen.remainingPercent) {
      chosen = relevant[i]!;
    }
  }
  return chosen;
}

function buildPoolRing(
  window: LimitPoolWindow,
  kind: "session" | "weekly",
  now: number,
): ComposerLimitRing {
  const from = poolSources(window);
  const nextReset = nextPoolReset(window, now);
  const primaryWindow = window.members[0]?.window;
  const timeLeftPercent =
    window.members.length === 1 && primaryWindow ? paceRemainingPercent(primaryWindow, now) : null;

  return {
    id: `${kind}:${window.label}`,
    kind,
    label: window.label,
    remainingPercent: window.remainingPercent,
    timeLeftPercent,
    pace: window.pace,
    resetsAt: nextReset?.member.window.resetsAt ?? primaryWindow?.resetsAt ?? null,
    restorePercent:
      nextReset && window.members.length > 1 && nextReset.restoresPercent > 0
        ? nextReset.restoresPercent
        : null,
    tone: limitTone(window.remainingPercent),
    sourceKind: "pool",
    accountCount: window.members.length,
    poolHubs: from.hubs,
    poolSignedIn: from.signedIn,
    members: window.members.map((member) => ({
      key: member.account.key,
      label: member.account.displayName ?? member.account.sourceLabel ?? null,
      email: member.account.email ?? null,
      driver: member.account.driver,
      remainingPercent: remainingPercent(member.window),
      resetsAt: member.window.resetsAt ?? null,
    })),
  };
}

export function resolveComposerLimitRings(input: {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly sources: ReadonlyArray<UsageLimitSourceSnapshot>;
  readonly isMultiModel?: boolean | undefined;
  readonly now?: number | undefined;
}): ComposerLimitRingsResult | null {
  if (input.isMultiModel) return null;
  if (!input.providerInstanceId) return null;

  const now = input.now ?? Date.now();
  const provider =
    input.providers.find((entry) => entry.instanceId === input.providerInstanceId) ?? null;
  const resolved = resolveThreadDetailsLimits(
    input.providerInstanceId,
    input.model,
    input.providers,
    input.sources,
    now,
  );
  const httpQuotas = resolveThreadHttpQuotas(input.providerInstanceId, input.sources);

  const displayName = provider?.displayName?.trim() || null;
  const email = provider?.auth.email?.trim() || null;
  const authLabel = provider?.auth.label?.trim() || null;
  const accentColor = normalizeProviderAccentColor(provider?.accentColor) ?? null;
  const driver = provider?.driver ?? null;

  if (resolved?.kind === "pool") {
    const sessionPool = pickPoolWindowByKind(resolved.windows, "session", input.model);
    const weeklyPool = pickPoolWindowByKind(resolved.windows, "weekly", input.model);
    const rings: Array<ComposerLimitRing> = [];
    if (sessionPool) rings.push(buildPoolRing(sessionPool, "session", now));
    if (weeklyPool) rings.push(buildPoolRing(weeklyPool, "weekly", now));
    if (rings.length === 0) return null;

    return {
      instanceId: input.providerInstanceId,
      driver,
      displayName,
      email,
      authLabel,
      accentColor,
      sourceKind: "pool",
      notice: null,
      limits: null,
      rings,
      allWindows: resolved.windows.map((window) => ({
        id: window.label,
        label: window.label,
        remainingPercent: window.remainingPercent,
        resetsAt: nextPoolReset(window, now)?.member.window.resetsAt ?? null,
      })),
    };
  }

  const instanceWindows = resolved?.kind === "instance" ? resolved.limits.windows : [];
  if (instanceWindows.length > 0) {
    const picked = pickInstanceLimitWindows(instanceWindows, input.model);
    const rings: Array<ComposerLimitRing> = [];
    const memberMeta = {
      key: String(input.providerInstanceId),
      label: displayName ?? authLabel,
      email,
      driver,
    };
    if (picked.session) rings.push(buildInstanceRing(picked.session, "session", now, memberMeta));
    if (picked.weekly) rings.push(buildInstanceRing(picked.weekly, "weekly", now, memberMeta));
    if (rings.length === 0) return null;

    const sortedWindows = instanceWindows.toSorted((a, b) => windowSortRank(a) - windowSortRank(b));
    return {
      instanceId: input.providerInstanceId,
      driver,
      displayName,
      email,
      authLabel,
      accentColor,
      sourceKind: "instance",
      notice: null,
      limits: resolved?.limits ?? null,
      rings,
      allWindows: sortedWindows.map((window) => ({
        id: window.id,
        label: window.label,
        remainingPercent: remainingPercent(window),
        resetsAt: window.resetsAt ?? null,
      })),
    };
  }

  // Fallback for HTTP quota sources explicitly bound to this providerInstanceId.
  if (httpQuotas.length > 0) {
    const httpWindows: readonly ServerProviderUsageWindow[] = httpQuotas.map(
      (quota) => quota.window,
    );
    const picked = pickInstanceLimitWindows(httpWindows, input.model);
    const rings: Array<ComposerLimitRing> = [];
    const primaryLabel = httpQuotas[0]!.accountLabel;
    const memberMeta = {
      key: httpQuotas[0]!.key,
      label: primaryLabel,
      email,
      driver,
    };
    if (picked.session) rings.push(buildInstanceRing(picked.session, "session", now, memberMeta));
    if (picked.weekly) rings.push(buildInstanceRing(picked.weekly, "weekly", now, memberMeta));
    if (rings.length > 0) {
      return {
        instanceId: input.providerInstanceId,
        driver,
        displayName: displayName ?? primaryLabel,
        email,
        authLabel,
        accentColor,
        sourceKind: "instance",
        notice: null,
        limits: null,
        rings,
        allWindows: httpWindows.map((window) => ({
          id: window.id,
          label: window.label,
          remainingPercent: remainingPercent(window),
          resetsAt: window.resetsAt ?? null,
        })),
      };
    }
  }

  return null;
}

export function hasComposerMetrics(input: {
  readonly contextRing: ComposerContextRing | null;
  readonly telemetryPill: ComposerTelemetryPill | null;
  readonly limitRings: ComposerLimitRingsResult | null;
}): boolean {
  return (
    input.contextRing !== null ||
    input.telemetryPill !== null ||
    (input.limitRings !== null && input.limitRings.rings.length > 0)
  );
}
