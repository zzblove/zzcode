import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { ComposerMetricsBar } from "./ComposerMetricsBar";
import type {
  ComposerContextRing,
  ComposerLimitRingsResult,
  ComposerTelemetryPill,
} from "./composerMetrics.logic";

const NOW = Date.parse("2026-10-30T12:00:00.000Z");

const SAMPLE_CONTEXT_RING: ComposerContextRing = {
  usedTokens: 48_000,
  maxTokens: 200_000,
  percent: 24,
  progress: 0.24,
  autoCompactThreshold: 170_000,
  tone: "normal",
};

const SAMPLE_TELEMETRY_PILL: ComposerTelemetryPill = {
  turnId: "turn-1",
  tokensPerSecond: 47.5,
  cacheHitPercent: 97,
  inputTokens: 100_000,
  cachedInputTokens: 97_000,
  cacheCreationTokens: 0,
  outputTokens: 950,
  reasoningTokens: 0,
  durationMs: 20_000,
  model: "gemini-4-neon",
};

function makeAccountLimits(input: {
  readonly instanceId: string;
  readonly displayName: string;
  readonly email: string;
  readonly sessionLeft: number;
  readonly weeklyLeft: number;
  readonly accentColor?: string;
}): ComposerLimitRingsResult {
  const id = ProviderInstanceId.make(input.instanceId);
  return {
    instanceId: id,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: input.displayName,
    email: input.email,
    authLabel: "Claude subscription",
    accentColor: input.accentColor ?? null,
    sourceKind: "instance",
    notice: null,
    limits: null,
    rings: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        remainingPercent: input.sessionLeft,
        timeLeftPercent: 50,
        pace: "under",
        resetsAt: "2026-10-30T14:30:00.000Z",
        restorePercent: null,
        tone: input.sessionLeft <= 10 ? "critical" : input.sessionLeft <= 25 ? "warning" : "normal",
        sourceKind: "instance",
        accountCount: 1,
        poolHubs: [],
        poolSignedIn: false,
        members: [
          {
            key: input.instanceId,
            label: input.displayName,
            email: input.email,
            driver: ProviderDriverKind.make("claudeAgent"),
            remainingPercent: input.sessionLeft,
            resetsAt: "2026-10-30T14:30:00.000Z",
          },
        ],
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        remainingPercent: input.weeklyLeft,
        timeLeftPercent: 60,
        pace: "on",
        resetsAt: "2026-11-04T12:00:00.000Z",
        restorePercent: null,
        tone: input.weeklyLeft <= 10 ? "critical" : input.weeklyLeft <= 25 ? "warning" : "normal",
        sourceKind: "instance",
        accountCount: 1,
        poolHubs: [],
        poolSignedIn: false,
        members: [
          {
            key: input.instanceId,
            label: input.displayName,
            email: input.email,
            driver: ProviderDriverKind.make("claudeAgent"),
            remainingPercent: input.weeklyLeft,
            resetsAt: "2026-11-04T12:00:00.000Z",
          },
        ],
      },
    ],
    allWindows: [
      {
        id: "five_hour",
        label: "Session",
        remainingPercent: input.sessionLeft,
        resetsAt: "2026-10-30T14:30:00.000Z",
      },
      {
        id: "seven_day",
        label: "Weekly",
        remainingPercent: input.weeklyLeft,
        resetsAt: "2026-11-04T12:00:00.000Z",
      },
    ],
  };
}

it("renders pure rings and speed/cache pill without repeating the model name", async () => {
  const accountA = makeAccountLimits({
    instanceId: "claude-work",
    displayName: "Work Claude",
    email: "work@acme.dev",
    sessionLeft: 82,
    weeklyLeft: 64,
  });

  await using screen = await render(
    <TooltipProvider delay={0}>
      <ComposerMetricsBar
        contextRing={SAMPLE_CONTEXT_RING}
        telemetryPill={SAMPLE_TELEMETRY_PILL}
        limitRings={accountA}
        now={NOW}
      />
    </TooltipProvider>,
    { router: false },
  );

  const bar = screen.container.querySelector("[data-composer-metrics-bar]");
  expect(bar).not.toBeNull();

  const contextEl = page.elementLocator(
    screen.container.querySelector('[data-composer-metric="context"]')!,
  );
  await expect.element(contextEl).toBeVisible();
  expect(screen.container.querySelector('[data-composer-metric="context"]')?.textContent).toBe("");

  const telemetryEl = page.elementLocator(
    screen.container.querySelector('[data-composer-metric="telemetry"]')!,
  );
  await expect.element(telemetryEl).toHaveTextContent("47.5 tok/s·Cache 97%");
  await expect.element(telemetryEl).not.toHaveTextContent("gemini-4-neon");

  const limitButtons = screen.container.querySelectorAll('[data-composer-metric="limit"]');
  expect(limitButtons.length).toBe(2);
  expect(limitButtons[0]?.textContent).toBe("");
  expect(limitButtons[1]?.textContent).toBe("");
});

it("shows hover breakdowns for context, telemetry, and active account limits, and opens usage on click", async () => {
  const onOpenUsage = vi.fn();
  const accountA = makeAccountLimits({
    instanceId: "claude-work",
    displayName: "Work Claude",
    email: "work@acme.dev",
    sessionLeft: 82,
    weeklyLeft: 64,
    accentColor: "#d97757",
  });

  await using screen = await render(
    <TooltipProvider delay={0}>
      <ComposerMetricsBar
        contextRing={SAMPLE_CONTEXT_RING}
        telemetryPill={SAMPLE_TELEMETRY_PILL}
        limitRings={accountA}
        now={NOW}
        onOpenUsage={onOpenUsage}
      />
    </TooltipProvider>,
    { router: false },
  );

  const contextEl = page.elementLocator(
    screen.container.querySelector('[data-composer-metric="context"]')!,
  );
  await userEvent.hover(contextEl);
  await expect.element(page.getByText("Context: 24% used")).toBeVisible();
  await expect.element(page.getByText(/48[,.]000|48K/i)).toBeVisible();

  const telemetryEl = page.elementLocator(
    screen.container.querySelector('[data-composer-metric="telemetry"]')!,
  );
  await userEvent.hover(telemetryEl);
  await expect.element(page.getByText("gemini-4-neon")).toBeVisible();
  await expect.element(page.getByText("97,000 (97%)")).toBeVisible();

  const sessionRingEl = page.elementLocator(
    screen.container.querySelector('[data-composer-limit-kind="session"]')!,
  );
  await userEvent.hover(sessionRingEl);
  await expect.element(page.getByText("Work Claude")).toBeVisible();
  await expect.element(page.getByText("work@acme.dev")).toBeVisible();
  await expect.element(page.getByText("Session: 82% left")).toBeVisible();

  await userEvent.click(sessionRingEl);
  expect(onOpenUsage).toHaveBeenCalledTimes(1);
});

it("updates limit rings immediately when switching accounts and hides them when unavailable", async () => {
  const accountA = makeAccountLimits({
    instanceId: "claude-work",
    displayName: "Work Claude",
    email: "work@acme.dev",
    sessionLeft: 82,
    weeklyLeft: 64,
  });
  const accountB = makeAccountLimits({
    instanceId: "claude-personal",
    displayName: "Personal Claude",
    email: "personal@home.dev",
    sessionLeft: 14,
    weeklyLeft: 91,
  });

  await using screen = await render(
    <TooltipProvider delay={0}>
      <ComposerMetricsBar
        contextRing={SAMPLE_CONTEXT_RING}
        telemetryPill={SAMPLE_TELEMETRY_PILL}
        limitRings={accountA}
        now={NOW}
      />
    </TooltipProvider>,
    { router: false },
  );

  expect(
    screen.container.querySelectorAll('[data-composer-limit-instance="claude-work"]').length,
  ).toBe(2);

  await screen.rerender(
    <TooltipProvider delay={0}>
      <ComposerMetricsBar
        contextRing={SAMPLE_CONTEXT_RING}
        telemetryPill={SAMPLE_TELEMETRY_PILL}
        limitRings={accountB}
        now={NOW}
      />
    </TooltipProvider>,
  );

  expect(
    screen.container.querySelectorAll('[data-composer-limit-instance="claude-work"]').length,
  ).toBe(0);
  expect(
    screen.container.querySelectorAll('[data-composer-limit-instance="claude-personal"]').length,
  ).toBe(2);

  const personalRing = page.elementLocator(
    screen.container.querySelector('[data-composer-limit-kind="session"]')!,
  );
  await userEvent.hover(personalRing);
  await expect.element(page.getByText("Personal Claude")).toBeVisible();
  await expect.element(page.getByText("Session: 14% left")).toBeVisible();

  await screen.rerender(
    <TooltipProvider delay={0}>
      <ComposerMetricsBar
        contextRing={SAMPLE_CONTEXT_RING}
        telemetryPill={SAMPLE_TELEMETRY_PILL}
        limitRings={null}
        now={NOW}
      />
    </TooltipProvider>,
  );

  expect(screen.container.querySelectorAll('[data-composer-metric="limit"]').length).toBe(0);
  expect(screen.container.querySelector('[data-composer-metric="context"]')).not.toBeNull();
  expect(screen.container.querySelector('[data-composer-metric="telemetry"]')).not.toBeNull();
});
