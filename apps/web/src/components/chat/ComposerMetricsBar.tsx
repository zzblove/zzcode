import { Fragment, type CSSProperties } from "react";
import { msg, useGT, useLocale, useMessages } from "gt-react";
import type { LimitPace } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";

import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "~/lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import {
  formatTokensPerSecond,
  type ComposerContextRing,
  type ComposerLimitRing,
  type ComposerLimitRingsResult,
  type ComposerMetricTone,
  type ComposerTelemetryPill,
} from "./composerMetrics.logic";

const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const PACE_LABELS: Readonly<Record<LimitPace, string>> = {
  ahead: msg("Ahead of pace: spending faster than the window elapses"),
  on: msg("On pace with the window"),
  under: msg("Under pace: headroom left for the rest of the window"),
};

function MetricRingSvg({
  progress,
  className,
  style,
}: {
  readonly progress: number;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped);
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn("size-3.5 shrink-0 -rotate-90", className)}
      style={style}
    >
      <circle
        cx="8"
        cy="8"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        className="opacity-20"
      />
      {clamped > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
        />
      ) : null}
    </svg>
  );
}

function contextToneClass(tone: ComposerMetricTone): string {
  switch (tone) {
    case "critical":
      return "text-destructive";
    case "warning":
      return "text-warning";
    case "normal":
      return "text-[#5b8cf5]";
  }
}

function limitToneClass(tone: ComposerMetricTone, hasCustomAccent: boolean): string {
  switch (tone) {
    case "critical":
      return "text-destructive";
    case "warning":
      return "text-warning";
    case "normal":
      return hasCustomAccent ? "text-foreground" : "text-emerald-500 dark:text-emerald-400";
  }
}

function formatGenerationDuration(durationMs: number): string {
  const seconds = durationMs / 1000;
  if (seconds < 60) {
    return `${seconds >= 10 ? Math.round(seconds) : seconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds % 60);
  return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
}

function resolveAccountHeading(limitRings: ComposerLimitRingsResult): string {
  if (limitRings.displayName) return limitRings.displayName;
  if (limitRings.email) return limitRings.email;
  if (limitRings.authLabel) return limitRings.authLabel;
  if (limitRings.driver) {
    return providerClients.get(limitRings.driver)?.label ?? String(limitRings.driver);
  }
  return String(limitRings.instanceId);
}

function ContextRingControl({ ring }: { readonly ring: ComposerContextRing }) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();

  const usedFormatted = formatContextWindowTokens(ring.usedTokens);
  const maxFormatted = ring.maxTokens !== null ? formatContextWindowTokens(ring.maxTokens) : null;
  const ariaLabel =
    ring.percent !== null
      ? gt("Context: {used}% used", { used: ring.percent })
      : gt("Context: {usedTokens} tokens used", { usedTokens: usedFormatted });

  return (
    <Tooltip>
      <TooltipTrigger
        delay={120}
        render={
          <span
            tabIndex={0}
            role="img"
            aria-label={ariaLabel}
            data-composer-metric="context"
            className="inline-flex size-5 shrink-0 cursor-default items-center justify-center rounded-full transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        }
      >
        <MetricRingSvg progress={ring.progress} className={contextToneClass(ring.tone)} />
      </TooltipTrigger>
      <TooltipPopup side="top" align="end" className="min-w-44">
        <div className="flex flex-col gap-0.5 text-[11px]">
          <span className="font-medium text-foreground tabular-nums">{ariaLabel}</span>
          {maxFormatted !== null ? (
            <span className="text-muted-foreground tabular-nums">
              {gt("{used} of {max} tokens", { used: usedFormatted, max: maxFormatted })}
            </span>
          ) : null}
          <span className="text-muted-foreground">
            {formatContextWindowCompactionMessage(ring.autoCompactThreshold, m, locale)}
          </span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function TelemetryPillControl({ telemetry }: { readonly telemetry: ComposerTelemetryPill }) {
  const gt = useGT();
  const locale = useLocale();

  const speedText =
    telemetry.tokensPerSecond !== null
      ? gt("{rate} tok/s", { rate: formatTokensPerSecond(telemetry.tokensPerSecond) })
      : null;
  const cacheText =
    telemetry.cacheHitPercent !== null
      ? gt("Cache {percent}%", { percent: telemetry.cacheHitPercent })
      : null;

  const uncachedInput =
    telemetry.inputTokens !== null && telemetry.cachedInputTokens !== null
      ? Math.max(0, telemetry.inputTokens - telemetry.cachedInputTokens)
      : telemetry.inputTokens;

  return (
    <Tooltip>
      <TooltipTrigger
        delay={120}
        render={
          <span
            tabIndex={0}
            data-composer-metric="telemetry"
            className="inline-flex h-5 shrink-0 cursor-default items-center gap-1 rounded-full border border-border/65 bg-background/55 px-2 text-[11px] leading-none whitespace-nowrap tabular-nums transition-colors hover:border-border hover:bg-background/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        }
      >
        {speedText !== null ? (
          <span className="font-medium text-foreground/85">{speedText}</span>
        ) : null}
        {speedText !== null && cacheText !== null ? (
          <span aria-hidden="true" className="text-muted-foreground/45">
            ·
          </span>
        ) : null}
        {cacheText !== null ? (
          <span className="text-emerald-600/90 dark:text-emerald-300/85">{cacheText}</span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="top" align="end" className="min-w-48">
        <div className="flex flex-col gap-1 text-[11px]">
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium text-foreground">{gt("Last turn metrics")}</span>
            {telemetry.durationMs !== null && telemetry.durationMs > 0 ? (
              <span className="text-muted-foreground tabular-nums">
                {formatGenerationDuration(telemetry.durationMs)}
              </span>
            ) : null}
          </div>
          {telemetry.model ? (
            <span className="truncate font-mono text-[10px] text-muted-foreground">
              {telemetry.model}
            </span>
          ) : null}
          <div className="mt-0.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 border-t border-border/60 pt-1 tabular-nums">
            {telemetry.outputTokens !== null ? (
              <>
                <span className="text-muted-foreground">{gt("Output")}</span>
                <span className="text-foreground">
                  {telemetry.outputTokens.toLocaleString(locale)}
                </span>
              </>
            ) : null}
            {telemetry.cachedInputTokens !== null ? (
              <>
                <span className="text-muted-foreground">{gt("Cache read")}</span>
                <span className="text-foreground">
                  {telemetry.cachedInputTokens.toLocaleString(locale)}
                  {telemetry.cacheHitPercent !== null ? ` (${telemetry.cacheHitPercent}%)` : ""}
                </span>
              </>
            ) : null}
            {telemetry.cacheCreationTokens !== null && telemetry.cacheCreationTokens > 0 ? (
              <>
                <span className="text-muted-foreground">{gt("Cache write")}</span>
                <span className="text-foreground">
                  {telemetry.cacheCreationTokens.toLocaleString(locale)}
                </span>
              </>
            ) : null}
            {uncachedInput !== null && uncachedInput > 0 ? (
              <>
                <span className="text-muted-foreground">{gt("Uncached input")}</span>
                <span className="text-foreground">{uncachedInput.toLocaleString(locale)}</span>
              </>
            ) : null}
          </div>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function LimitRingControl({
  ring,
  limitRings,
  now,
  onOpenUsage,
}: {
  readonly ring: ComposerLimitRing;
  readonly limitRings: ComposerLimitRingsResult;
  readonly now: number;
  readonly onOpenUsage?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);

  const accountTitle = resolveAccountHeading(limitRings);
  const customColorStyle =
    ring.tone === "normal" && limitRings.accentColor
      ? ({ color: limitRings.accentColor } satisfies CSSProperties)
      : undefined;

  const summaryLine =
    ring.sourceKind === "pool" && ring.accountCount > 1
      ? gt("{label}: {left}% left across {accounts} accounts", {
          label: ring.label,
          left: ring.remainingPercent,
          accounts: ring.accountCount,
        })
      : gt("{label}: {left}% left", {
          label: ring.label,
          left: ring.remainingPercent,
        });

  const ariaLabel = gt("{account} · {summary}", {
    account: accountTitle,
    summary: summaryLine,
  });

  const resetSummary = ring.resetsAt
    ? gt("Resets in {duration} · {time}", {
        duration: formatDuration(Math.max(0, Date.parse(ring.resetsAt) - now), m),
        time: formatUpcomingTimestamp(ring.resetsAt, timestampFormat, now, undefined, m),
      })
    : null;

  const sourceLabels = [...ring.poolHubs, ...(ring.poolSignedIn ? [gt("Signed-in accounts")] : [])];

  const triggerProps = {
    "aria-label": ariaLabel,
    "data-composer-metric": "limit",
    "data-composer-limit-kind": ring.kind,
    "data-composer-limit-instance": limitRings.instanceId,
    className:
      "inline-flex size-5 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
  } as const;

  return (
    <Tooltip>
      <TooltipTrigger
        delay={120}
        render={
          onOpenUsage ? (
            <button type="button" onClick={onOpenUsage} {...triggerProps} />
          ) : (
            <span tabIndex={0} role="img" {...triggerProps} />
          )
        }
      >
        <MetricRingSvg
          progress={ring.remainingPercent / 100}
          className={limitToneClass(ring.tone, Boolean(limitRings.accentColor))}
          style={customColorStyle}
        />
      </TooltipTrigger>
      <TooltipPopup side="top" align="end" className="min-w-52">
        <div className="flex flex-col gap-1 text-[11px]">
          <div className="flex flex-col">
            <span className="truncate font-medium text-foreground">{accountTitle}</span>
            {limitRings.email && limitRings.email !== accountTitle ? (
              <span className="truncate text-[10px] text-muted-foreground">{limitRings.email}</span>
            ) : limitRings.authLabel && limitRings.authLabel !== accountTitle ? (
              <span className="truncate text-[10px] text-muted-foreground">
                {limitRings.authLabel}
              </span>
            ) : null}
          </div>
          <div className="flex flex-col gap-0.5 border-t border-border/60 pt-1">
            <span className="font-medium text-foreground tabular-nums">{summaryLine}</span>
            {ring.timeLeftPercent !== null ? (
              <span className="text-muted-foreground tabular-nums">
                {gt("{timeLeft}% of the window left", { timeLeft: ring.timeLeftPercent })}
              </span>
            ) : null}
            {ring.pace ? (
              <span className="text-muted-foreground">{m(PACE_LABELS[ring.pace])}</span>
            ) : null}
            {resetSummary ? (
              <span className="text-muted-foreground tabular-nums">{resetSummary}</span>
            ) : null}
            {ring.restorePercent !== null && ring.restorePercent > 0 ? (
              <span className="text-muted-foreground tabular-nums">
                {gt("+{percent}% restored at next reset", { percent: ring.restorePercent })}
              </span>
            ) : null}
            {sourceLabels.length > 0 ? (
              <span className="text-muted-foreground">
                {gt("From {sources}", { sources: sourceLabels.join(" · ") })}
              </span>
            ) : null}
          </div>
          {ring.sourceKind === "pool" && ring.members.length > 1 ? (
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 border-t border-border/60 pt-1 tabular-nums">
              {ring.members.slice(0, 4).map((member) => (
                <Fragment key={member.key}>
                  <span className="truncate text-muted-foreground">
                    {member.label ?? member.email ?? member.key}
                  </span>
                  <span className="text-foreground">{member.remainingPercent}%</span>
                </Fragment>
              ))}
            </div>
          ) : null}
          {limitRings.allWindows.length > 1 ? (
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 border-t border-border/60 pt-1 tabular-nums">
              {limitRings.allWindows.map((window) => (
                <Fragment key={window.id}>
                  <span
                    className={cn(
                      "truncate",
                      window.id === ring.id ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {window.label}
                  </span>
                  <span className="text-foreground">{window.remainingPercent}%</span>
                </Fragment>
              ))}
            </div>
          ) : null}
          {onOpenUsage ? (
            <span className="border-t border-border/60 pt-1 text-[10px] text-muted-foreground">
              {gt("Open usage")}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

export interface ComposerMetricsBarProps {
  readonly contextRing: ComposerContextRing | null;
  readonly telemetryPill: ComposerTelemetryPill | null;
  readonly limitRings: ComposerLimitRingsResult | null;
  readonly now?: number | undefined;
  readonly onOpenUsage?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function ComposerMetricsBar({
  contextRing,
  telemetryPill,
  limitRings,
  now: nowOverride,
  onOpenUsage,
  className,
}: ComposerMetricsBarProps) {
  const nowMinute = useNowMinute();
  const parsedMinute = Date.parse(`${nowMinute}:00.000Z`);
  const now = nowOverride ?? (Number.isFinite(parsedMinute) ? parsedMinute : Date.now());
  const visibleLimitRings = limitRings?.rings ?? [];
  if (!contextRing && !telemetryPill && visibleLimitRings.length === 0) {
    return null;
  }

  return (
    <div
      data-composer-metrics-bar="true"
      className={cn("inline-flex shrink-0 items-center gap-1.5 select-none", className)}
    >
      {contextRing ? <ContextRingControl ring={contextRing} /> : null}
      {telemetryPill ? <TelemetryPillControl telemetry={telemetryPill} /> : null}
      {limitRings && visibleLimitRings.length > 0 ? (
        <div className="inline-flex shrink-0 items-center gap-1">
          {visibleLimitRings.map((ring) => (
            <LimitRingControl
              key={ring.id}
              ring={ring}
              limitRings={limitRings}
              now={now}
              onOpenUsage={onOpenUsage}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
