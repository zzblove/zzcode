import type {
  DesktopPetWorkStatusInput,
  DesktopPetWorkStatusState,
  EnvironmentId,
  ScopedThreadRef,
  ServerProviderUsageWindow,
  ThreadId,
} from "@t3tools/contracts";
import type {
  EnvironmentThreadShell,
  ThreadStructureTurnItem,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/shell";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  remainingPercent,
  type LimitAccount,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";

import type { SidebarThreadStatus } from "../Sidebar.logic";

export const DESKTOP_PET_TASK_MAX_CODE_POINTS = 40;
export const DESKTOP_PET_SESSION_ID_MAX_CHARS = 128;

export interface DesktopPetTrackedThread {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly sessionId: string | null;
  readonly title: string;
  readonly status: SidebarThreadStatus;
  readonly state: DesktopPetWorkStatusState;
}

export interface DesktopPetThreadSnapshot {
  readonly thread: EnvironmentThreadShell;
  readonly status: SidebarThreadStatus;
  readonly isFocusedRoute: boolean;
  readonly visibleTurnItems?: ReadonlyArray<ThreadStructureVisibleTurnItem>;
}

export interface DesktopPetWorkStatusResolution {
  readonly payload: DesktopPetWorkStatusInput | null;
  readonly tracked: DesktopPetTrackedThread | null;
  readonly shouldClear: boolean;
}

export type DesktopPetCustomTag = "div" | "span" | "i" | "b" | "strong" | "em" | "img";

export type DesktopPetCustomStyle = Readonly<
  Partial<
    Record<
      | "display"
      | "flex"
      | "flexDirection"
      | "flexWrap"
      | "alignItems"
      | "justifyContent"
      | "gap"
      | "margin"
      | "marginTop"
      | "marginRight"
      | "marginBottom"
      | "marginLeft"
      | "padding"
      | "paddingTop"
      | "paddingRight"
      | "paddingBottom"
      | "paddingLeft"
      | "width"
      | "height"
      | "minWidth"
      | "maxWidth"
      | "color"
      | "fontSize"
      | "fontWeight"
      | "fontStyle"
      | "lineHeight"
      | "textAlign"
      | "whiteSpace"
      | "background"
      | "backgroundColor"
      | "borderTop"
      | "borderRadius"
      | "overflow"
      | "opacity",
      string
    >
  >
>;

export interface DesktopPetCustomNode {
  readonly tag: DesktopPetCustomTag;
  readonly text?: string;
  readonly style?: DesktopPetCustomStyle;
  readonly children?: ReadonlyArray<DesktopPetCustomNode>;
}

export interface DesktopPetBalancePayload {
  readonly ok: true;
  readonly provider: "t3-code";
  readonly shape: "custom";
  readonly data: {
    readonly percent: number;
    readonly views: ReadonlyArray<DesktopPetCustomNode>;
  };
}

function collapseWhitespace(value: string | null | undefined): string {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
}

function truncateCodePoints(value: string, maxCodePoints: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxCodePoints) return value;
  if (maxCodePoints <= 1) return chars.slice(0, maxCodePoints).join("");
  return `${chars.slice(0, maxCodePoints - 1).join("")}…`;
}

/** Normalize and truncate a thread or tool detail to fit dsh-pet's 40-code-point task bubble. */
export function truncatePetTask(
  value: string | null | undefined,
  maxCodePoints = DESKTOP_PET_TASK_MAX_CODE_POINTS,
): string | null {
  const normalized = collapseWhitespace(value);
  if (!normalized) return null;
  return truncateCodePoints(normalized, maxCodePoints);
}

/** Encode a T3 Code environment + thread pair into dsh-pet's external sessionId slot. */
export function encodePetSessionId(ref: ScopedThreadRef | null | undefined): string | null {
  if (!ref) return null;
  const environmentId = ref.environmentId.trim();
  const threadId = ref.threadId.trim();
  if (!environmentId || !threadId) return null;
  const encoded = `t3:${environmentId}::${threadId}`;
  if (encoded.length > DESKTOP_PET_SESSION_ID_MAX_CHARS) return null;
  for (let index = 0; index < encoded.length; index += 1) {
    const code = encoded.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return null;
  }
  return encoded;
}

function threadPriorityRank(entry: DesktopPetThreadSnapshot): number {
  const isAttention =
    entry.status === "approval" || entry.status === "input" || entry.status === "request";
  if (isAttention) {
    return entry.isFocusedRoute ? 4 : 3;
  }
  const isActiveWork =
    entry.status === "working" || entry.status === "preparing" || entry.status === "waiting";
  if (isActiveWork) {
    return entry.isFocusedRoute ? 2 : 1;
  }
  return 0;
}

function compareUpdatedAtDesc(
  left: DesktopPetThreadSnapshot,
  right: DesktopPetThreadSnapshot,
): number {
  if (left.thread.updatedAt === right.thread.updatedAt) return 0;
  return right.thread.updatedAt > left.thread.updatedAt ? 1 : -1;
}

function isLiveTurnItem(item: ThreadStructureTurnItem): boolean {
  if (item.status === "pending" || item.status === "running" || item.status === "waiting") {
    return true;
  }
  return (
    (item.type === "assistant_message" ||
      item.type === "reasoning" ||
      item.type === "proposed_plan") &&
    item.streaming
  );
}

function describeLiveTurnItem(
  item: ThreadStructureTurnItem,
  fallbackTitle: string,
): { readonly state: DesktopPetWorkStatusState; readonly detail: string } | null {
  switch (item.type) {
    case "approval_request":
      return {
        state: "waiting",
        detail: collapseWhitespace(item.prompt) || collapseWhitespace(item.reason) || fallbackTitle,
      };
    case "user_input_request":
      return {
        state: "waiting",
        detail:
          collapseWhitespace(item.questions[0]?.question) ||
          collapseWhitespace(item.title) ||
          fallbackTitle,
      };
    case "reasoning":
      return {
        state: "thinking",
        detail: collapseWhitespace(item.title) || fallbackTitle,
      };
    case "assistant_message":
    case "proposed_plan":
      return {
        state: "result",
        detail: collapseWhitespace(item.title) || fallbackTitle,
      };
    case "command_execution":
      return {
        state: "working",
        detail: collapseWhitespace(item.title) || collapseWhitespace(item.input) || fallbackTitle,
      };
    case "file_change":
      return {
        state: "working",
        detail:
          collapseWhitespace(item.fileName) ||
          collapseWhitespace(item.changes?.[0]?.path) ||
          collapseWhitespace(item.title) ||
          fallbackTitle,
      };
    case "file_search":
      return {
        state: "working",
        detail: collapseWhitespace(item.pattern) || collapseWhitespace(item.title) || fallbackTitle,
      };
    case "web_search":
      return {
        state: "working",
        detail:
          collapseWhitespace(item.patterns?.[0]) || collapseWhitespace(item.title) || fallbackTitle,
      };
    case "dynamic_tool":
      return {
        state: "working",
        detail:
          collapseWhitespace(item.toolName) || collapseWhitespace(item.title) || fallbackTitle,
      };
    case "subagent":
      return {
        state: "working",
        detail: collapseWhitespace(item.title) || collapseWhitespace(item.prompt) || fallbackTitle,
      };
    default:
      return null;
  }
}

function mapActiveThreadToPetStatus(entry: DesktopPetThreadSnapshot): {
  readonly state: DesktopPetWorkStatusState;
  readonly task: string | null;
} {
  const title = collapseWhitespace(entry.thread.title) || "T3 Code";
  if (
    entry.status === "approval" ||
    entry.status === "input" ||
    entry.status === "request" ||
    entry.status === "waiting"
  ) {
    const items = entry.visibleTurnItems ?? [];
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]!.item;
      if (item.type === "approval_request" || item.type === "user_input_request") {
        const described = describeLiveTurnItem(item, title);
        if (described) {
          return { state: "waiting", task: truncatePetTask(described.detail) };
        }
      }
    }
    return { state: "waiting", task: truncatePetTask(title) };
  }

  if (entry.status === "preparing") {
    return {
      state: "thinking",
      task: truncatePetTask(entry.thread.latestRun?.providerStartingLabel || title),
    };
  }

  const items = entry.visibleTurnItems ?? [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!.item;
    if (!isLiveTurnItem(item)) continue;
    const described = describeLiveTurnItem(item, title);
    if (described) {
      return { state: described.state, task: truncatePetTask(described.detail) };
    }
  }

  const runStatus = entry.thread.latestRun?.status ?? entry.thread.runtime?.status;
  if (runStatus === "preparing" || runStatus === "starting") {
    return {
      state: "thinking",
      task: truncatePetTask(entry.thread.latestRun?.providerStartingLabel || title),
    };
  }
  return {
    state: "working",
    task: truncatePetTask(entry.thread.latestRun?.providerStartingLabel || title),
  };
}

/** Resolve which T3 Code thread (or terminal transition) should be shown in the desktop pet. */
export function resolveDesktopPetWorkStatus(
  threads: ReadonlyArray<DesktopPetThreadSnapshot>,
  previousTracked: DesktopPetTrackedThread | null,
): DesktopPetWorkStatusResolution {
  const visibleThreads = threads.filter(
    ({ thread }) => thread.deletedAt === null && thread.archivedAt === null,
  );

  const candidates = visibleThreads
    .filter((entry) => threadPriorityRank(entry) > 0)
    .toSorted((left, right) => {
      const rankDiff = threadPriorityRank(right) - threadPriorityRank(left);
      return rankDiff !== 0 ? rankDiff : compareUpdatedAtDesc(left, right);
    });

  const best = candidates[0];
  if (best) {
    const ref: ScopedThreadRef = {
      environmentId: best.thread.environmentId,
      threadId: best.thread.id,
    };
    const key = `${ref.environmentId}\u0000${ref.threadId}`;
    const sessionId = encodePetSessionId(ref);
    const { state, task } = mapActiveThreadToPetStatus(best);
    return {
      payload: {
        state,
        task,
        sessionId,
      },
      tracked: {
        key,
        environmentId: ref.environmentId,
        threadId: ref.threadId,
        sessionId,
        title: collapseWhitespace(best.thread.title) || "T3 Code",
        status: best.status,
        state,
      },
      shouldClear: false,
    };
  }

  if (previousTracked) {
    const previousEntry = threads.find(
      ({ thread }) =>
        thread.deletedAt === null &&
        thread.environmentId === previousTracked.environmentId &&
        thread.id === previousTracked.threadId,
    );
    if (!previousEntry) {
      return { payload: null, tracked: null, shouldClear: true };
    }
    if (previousEntry.status === "failed" || previousEntry.status === "limited") {
      return {
        payload: {
          state: "error",
          task: truncatePetTask(previousEntry.thread.runtime?.lastError || previousTracked.title),
          sessionId: previousTracked.sessionId,
        },
        tracked: null,
        shouldClear: false,
      };
    }
    return {
      payload: {
        state: "success",
        task: truncatePetTask(previousTracked.title),
        sessionId: previousTracked.sessionId,
      },
      tracked: null,
      shouldClear: false,
    };
  }

  return { payload: null, tracked: null, shouldClear: false };
}

interface QuotaWindowSummary {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly shortLabel: string;
  readonly remainingPercent: number;
  readonly resetsAtMs: number | null;
}

interface QuotaAccountSummary {
  readonly key: string;
  readonly label: string;
  readonly minRemainingPercent: number;
  readonly windows: ReadonlyArray<QuotaWindowSummary>;
}

const WINDOW_KIND_PRIORITY: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

const DRIVER_DISPLAY_PREFIX: Readonly<Record<string, string>> = {
  codex: "Codex",
  claudeAgent: "Claude",
  cursor: "Cursor",
  gemini: "Gemini",
  opencode: "OpenCode",
  antigravity: "AGY",
};

function shortWindowLabel(
  window: Pick<ServerProviderUsageWindow, "kind" | "label" | "windowDurationMins">,
): string {
  if (window.kind === "session") {
    if (window.windowDurationMins && window.windowDurationMins % 60 === 0) {
      return `${window.windowDurationMins / 60}h`;
    }
    return "5h";
  }
  if (window.kind === "weekly") return "7d";
  if (window.kind === "monthly") return "1m";
  return truncateCodePoints(collapseWhitespace(window.label) || "limit", 12);
}

function summarizeWindows(
  windows: ReadonlyArray<
    Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent" | "resetsAt"> & {
      readonly windowDurationMins?: number | undefined;
    }
  >,
): ReadonlyArray<QuotaWindowSummary> {
  return windows
    .map((window) => {
      const remaining = Math.max(0, Math.min(100, Math.round(remainingPercent(window))));
      const resetsAtMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
      return {
        id: window.id,
        kind: window.kind,
        shortLabel: shortWindowLabel(window),
        remainingPercent: remaining,
        resetsAtMs: Number.isFinite(resetsAtMs) ? resetsAtMs : null,
      };
    })
    .toSorted(
      (left, right) =>
        WINDOW_KIND_PRIORITY[left.kind] - WINDOW_KIND_PRIORITY[right.kind] ||
        left.id.localeCompare(right.id),
    );
}

function formatLimitAccountLabel(account: LimitAccount): string {
  const driverLabel = DRIVER_DISPLAY_PREFIX[account.driver] ?? String(account.driver);
  const base =
    collapseWhitespace(account.email) ||
    collapseWhitespace(account.displayName) ||
    collapseWhitespace(account.sourceLabel) ||
    driverLabel;
  if (base.toLowerCase().includes(driverLabel.toLowerCase())) {
    return truncateCodePoints(base, 28);
  }
  return truncateCodePoints(`${driverLabel} · ${base}`, 28);
}

function collectNormalizedQuotaAccounts(
  presentations: LimitPresentations,
): ReadonlyArray<QuotaAccountSummary> {
  const accounts: QuotaAccountSummary[] = [];

  for (const account of collectLimitAccounts(presentations)) {
    if (account.limits.unavailable || account.limits.windows.length === 0) continue;
    const windows = summarizeWindows(account.limits.windows);
    if (windows.length === 0) continue;
    accounts.push({
      key: `limit:${account.key}`,
      label: formatLimitAccountLabel(account),
      minRemainingPercent: Math.min(...windows.map((window) => window.remainingPercent)),
      windows,
    });
  }

  for (const source of collectHttpQuotaSources(presentations)) {
    for (const account of source.quotaAccounts ?? []) {
      if (account.windows.length === 0) continue;
      const windows = summarizeWindows(account.windows);
      if (windows.length === 0) continue;
      const sourcePrefix = collapseWhitespace(source.label);
      const rawLabel = collapseWhitespace(account.label);
      const label =
        rawLabel && sourcePrefix && !rawLabel.toLowerCase().includes(sourcePrefix.toLowerCase())
          ? `${sourcePrefix} · ${rawLabel}`
          : rawLabel || sourcePrefix;
      accounts.push({
        key: `http:${source.key}:${account.id}`,
        label: truncateCodePoints(label || "Quota", 28),
        minRemainingPercent: Math.min(...windows.map((window) => window.remainingPercent)),
        windows,
      });
    }
  }

  return accounts;
}

function remainingToneColor(remainingPct: number): string {
  if (remainingPct >= 50) return "#4ade80";
  if (remainingPct >= 20) return "#fbbf24";
  return "#f87171";
}

function formatShortResetCountdown(resetsAtMs: number | null, now: number): string | null {
  if (resetsAtMs === null) return null;
  const diffMs = resetsAtMs - now;
  if (diffMs <= 0) return "now";
  const totalMinutes = Math.ceil(diffMs / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.round(totalMinutes / 60);
  if (totalHours < 24) return `${totalHours}h`;
  const totalDays = Math.round(totalHours / 24);
  return `${totalDays}d`;
}

function progressBarNode(remainingPct: number): DesktopPetCustomNode {
  return {
    tag: "div",
    style: {
      width: "100%",
      height: "4px",
      backgroundColor: "rgba(255,255,255,0.14)",
      borderRadius: "99px",
      overflow: "hidden",
    },
    children: [
      {
        tag: "div",
        style: {
          width: `${Math.max(0, Math.min(100, remainingPct))}%`,
          height: "4px",
          backgroundColor: remainingToneColor(remainingPct),
          borderRadius: "99px",
        },
      },
    ],
  };
}

function buildOverviewView(
  accounts: ReadonlyArray<QuotaAccountSummary>,
  minRemainingPercent: number,
): DesktopPetCustomNode {
  const shown = accounts.slice(0, 3);
  const children: DesktopPetCustomNode[] = [
    {
      tag: "div",
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
      },
      children: [
        {
          tag: "strong",
          text: "订阅余量",
          style: { fontSize: "11px", fontWeight: "600", color: "rgba(255,255,255,0.92)" },
        },
        {
          tag: "span",
          text: `最低 ${minRemainingPercent}%`,
          style: {
            fontSize: "11px",
            fontWeight: "600",
            color: remainingToneColor(minRemainingPercent),
          },
        },
      ],
    },
  ];

  for (const account of shown) {
    const summaryText = truncateCodePoints(
      account.windows
        .slice(0, 3)
        .map((window) => `${window.shortLabel} ${window.remainingPercent}%`)
        .join(" · "),
      48,
    );
    children.push({
      tag: "div",
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "2px",
        paddingTop: "2px",
      },
      children: [
        {
          tag: "div",
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
          },
          children: [
            {
              tag: "span",
              text: account.label,
              style: { fontSize: "10px", color: "rgba(255,255,255,0.78)", whiteSpace: "nowrap" },
            },
            {
              tag: "span",
              text: summaryText,
              style: {
                fontSize: "10px",
                fontWeight: "600",
                color: remainingToneColor(account.minRemainingPercent),
                whiteSpace: "nowrap",
              },
            },
          ],
        },
        progressBarNode(account.minRemainingPercent),
      ],
    });
  }

  if (accounts.length > shown.length) {
    children.push({
      tag: "div",
      text: `+${accounts.length - shown.length} 个账号（点击查看明细）`,
      style: {
        fontSize: "10px",
        color: "rgba(255,255,255,0.58)",
        marginTop: "2px",
      },
    });
  } else {
    children.push({
      tag: "div",
      text: "点击查看分窗口明细",
      style: {
        fontSize: "10px",
        color: "rgba(255,255,255,0.52)",
        marginTop: "2px",
      },
    });
  }

  return {
    tag: "div",
    style: {
      display: "flex",
      flexDirection: "column",
      gap: "4px",
      minWidth: "168px",
    },
    children,
  };
}

function buildDetailsView(
  accounts: ReadonlyArray<QuotaAccountSummary>,
  now: number,
): DesktopPetCustomNode {
  const shownAccounts = accounts.slice(0, 6);
  const children: DesktopPetCustomNode[] = [
    {
      tag: "div",
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
      },
      children: [
        {
          tag: "strong",
          text: "账号配额明细",
          style: { fontSize: "11px", fontWeight: "600", color: "rgba(255,255,255,0.92)" },
        },
        {
          tag: "span",
          text: `${accounts.length} 个账号`,
          style: { fontSize: "10px", color: "rgba(255,255,255,0.62)" },
        },
      ],
    },
  ];

  for (const [accountIndex, account] of shownAccounts.entries()) {
    const accountChildren: DesktopPetCustomNode[] = [
      {
        tag: "div",
        text: account.label,
        style: {
          fontSize: "10px",
          fontWeight: "600",
          color: "rgba(255,255,255,0.88)",
        },
      },
    ];
    for (const window of account.windows.slice(0, 3)) {
      const reset = formatShortResetCountdown(window.resetsAtMs, now);
      const label = reset ? `${window.shortLabel} · ${reset}` : window.shortLabel;
      accountChildren.push({
        tag: "div",
        style: {
          display: "flex",
          flexDirection: "column",
          gap: "2px",
        },
        children: [
          {
            tag: "div",
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
            },
            children: [
              {
                tag: "span",
                text: truncateCodePoints(label, 24),
                style: { fontSize: "10px", color: "rgba(255,255,255,0.68)" },
              },
              {
                tag: "span",
                text: `${window.remainingPercent}%`,
                style: {
                  fontSize: "10px",
                  fontWeight: "600",
                  color: remainingToneColor(window.remainingPercent),
                },
              },
            ],
          },
          progressBarNode(window.remainingPercent),
        ],
      });
    }

    children.push({
      tag: "div",
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "3px",
        ...(accountIndex > 0
          ? {
              marginTop: "3px",
              paddingTop: "4px",
              borderTop: "1px solid rgba(255,255,255,0.1)",
            }
          : {}),
      },
      children: accountChildren,
    });
  }

  if (accounts.length > shownAccounts.length) {
    children.push({
      tag: "div",
      text: `+${accounts.length - shownAccounts.length} 个账号未显示`,
      style: {
        fontSize: "10px",
        color: "rgba(255,255,255,0.58)",
      },
    });
  }

  return {
    tag: "div",
    style: {
      display: "flex",
      flexDirection: "column",
      gap: "4px",
      minWidth: "176px",
    },
    children,
  };
}

/** Build a custom two-page balance payload from connected account and HTTP quota windows. */
export function buildDesktopPetBalancePayload(
  presentations: LimitPresentations,
  now = Date.now(),
): DesktopPetBalancePayload | null {
  const accounts = collectNormalizedQuotaAccounts(presentations);
  if (accounts.length === 0) return null;

  const minRemainingPercent = Math.min(...accounts.map((account) => account.minRemainingPercent));
  const usedPercent = Math.max(0, Math.min(100, Math.round(100 - minRemainingPercent)));

  return {
    ok: true,
    provider: "t3-code",
    shape: "custom",
    data: {
      percent: usedPercent,
      views: [buildOverviewView(accounts, minRemainingPercent), buildDetailsView(accounts, now)],
    },
  };
}
