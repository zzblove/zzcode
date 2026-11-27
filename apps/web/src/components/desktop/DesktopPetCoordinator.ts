import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import type { AtomRegistry } from "effect/reactivity";

import type { AppRouter } from "../../router";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";
import { environmentShell } from "../../state/shell";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../../threadRoutes";
import { resolveSidebarThreadStatus } from "../Sidebar.logic";
import {
  buildDesktopPetBalancePayload,
  resolveDesktopPetWorkStatus,
  type DesktopPetThreadSnapshot,
  type DesktopPetTrackedThread,
} from "./DesktopPetCoordinator.logic";

const BALANCE_REFRESH_INTERVAL_MS = 60_000;

function readFocusedRouteRef(router: AppRouter): ScopedThreadRef | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  return target?.kind === "server" ? target.threadRef : null;
}

/** Sync T3 Code thread work state, navigation focus clicks, and quota snapshots with dsh-pet. */
export function startDesktopPetCoordinator(
  registry: AtomRegistry.AtomRegistry,
  router: AppRouter,
): () => void {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.pet;
  if (!bridge) return () => undefined;

  let disposed = false;
  let petRunning = false;
  let trackedThread: DesktopPetTrackedThread | null = null;
  let lastSentWorkKey: string | null = null;
  let lastSentBalanceKey: string | null = null;
  let workSyncScheduled = false;
  let focusedRouteRef: ScopedThreadRef | null = readFocusedRouteRef(router);
  let unsubFocusedDetail: (() => void) | null = null;
  const envUnsubs = new Map<EnvironmentId, () => void>();

  const collectThreadSnapshots = (): ReadonlyArray<DesktopPetThreadSnapshot> => {
    const envIds = registry.get(environmentSummaries.environmentIdsAtom);
    const focusedKey = focusedRouteRef ? scopedThreadKey(focusedRouteRef) : null;
    const snapshots: DesktopPetThreadSnapshot[] = [];

    for (const envId of envIds) {
      const shellState = registry.get(environmentShell.stateValueAtom(envId));
      const shellSnapshot = Option.getOrNull(shellState.snapshot);
      if (!shellSnapshot) continue;
      const pendingSubagentRequests = registry.get(
        environmentThreadShells.pendingSubagentRequestsAtom(envId),
      );
      for (const rawThread of shellSnapshot.threads) {
        const presented = presentThreadShell(
          envId,
          rawThread,
          pendingSubagentRequests.get(rawThread.id),
        );
        const ref: ScopedThreadRef = { environmentId: envId, threadId: presented.id };
        const isFocusedRoute = focusedKey === scopedThreadKey(ref);
        snapshots.push({
          thread: presented,
          status: resolveSidebarThreadStatus(presented),
          isFocusedRoute,
          ...(isFocusedRoute
            ? {
                visibleTurnItems: registry.get(
                  environmentThreadDetails.quietVisibleTurnItemsAtom(ref),
                ),
              }
            : {}),
        });
      }
    }

    return snapshots;
  };

  const flushWorkStatus = () => {
    workSyncScheduled = false;
    if (disposed || !petRunning) return;

    const resolution = resolveDesktopPetWorkStatus(collectThreadSnapshots(), trackedThread);
    trackedThread = resolution.tracked;

    if (resolution.shouldClear) {
      if (lastSentWorkKey !== null) {
        lastSentWorkKey = null;
        void bridge.clearWorkStatus().catch(() => undefined);
      }
      return;
    }

    if (!resolution.payload) return;
    const key = JSON.stringify(resolution.payload);
    if (key === lastSentWorkKey) return;
    lastSentWorkKey = key;
    void bridge.updateWorkStatus(resolution.payload).catch(() => undefined);
  };

  const scheduleWorkSync = () => {
    if (disposed || !petRunning || workSyncScheduled) return;
    workSyncScheduled = true;
    queueMicrotask(flushWorkStatus);
  };

  const syncBalance = () => {
    if (disposed || !petRunning) return;
    const payload = buildDesktopPetBalancePayload(
      registry.get(environmentPresentations.presentationsWithProvidersAtom),
    );
    if (!payload) return;
    const key = JSON.stringify(payload);
    if (key === lastSentBalanceKey) return;
    lastSentBalanceKey = key;
    void bridge.syncBalance({ payload }).catch(() => undefined);
  };

  const bindFocusedDetailSubscription = (nextRef: ScopedThreadRef | null) => {
    unsubFocusedDetail?.();
    unsubFocusedDetail = null;
    focusedRouteRef = nextRef;
    if (!nextRef || disposed) return;
    unsubFocusedDetail = registry.subscribe(
      environmentThreadDetails.quietVisibleTurnItemsAtom(nextRef),
      scheduleWorkSync,
    );
  };

  const syncEnvironmentSubscriptions = (envIds: ReadonlyArray<EnvironmentId>) => {
    const nextSet = new Set(envIds);
    for (const [envId, disposeEnv] of envUnsubs) {
      if (!nextSet.has(envId)) {
        disposeEnv();
        envUnsubs.delete(envId);
      }
    }
    for (const envId of envIds) {
      if (envUnsubs.has(envId)) continue;
      const unsubShell = registry.subscribe(
        environmentShell.stateValueAtom(envId),
        scheduleWorkSync,
      );
      const unsubSubagent = registry.subscribe(
        environmentThreadShells.pendingSubagentRequestsAtom(envId),
        scheduleWorkSync,
      );
      envUnsubs.set(envId, () => {
        unsubShell();
        unsubSubagent();
      });
    }
    scheduleWorkSync();
  };

  const unsubFocus = bridge.onFocusThread(({ environmentId, threadId }) => {
    if (disposed) return;
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId, threadId }),
    });
  });

  const handleStateChange = (running: boolean) => {
    if (disposed) return;
    const becameRunning = running && !petRunning;
    petRunning = running;
    if (becameRunning) {
      lastSentWorkKey = null;
      lastSentBalanceKey = null;
      scheduleWorkSync();
      syncBalance();
    } else if (!running) {
      lastSentWorkKey = null;
      lastSentBalanceKey = null;
    }
  };

  const unsubState = bridge.onStateChange((state) => {
    handleStateChange(state.enabled && state.status === "running");
  });

  const unsubEnvIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    syncEnvironmentSubscriptions,
    { immediate: true },
  );

  const unsubPresentations = registry.subscribe(
    environmentPresentations.presentationsWithProvidersAtom,
    syncBalance,
    { immediate: true },
  );

  bindFocusedDetailSubscription(focusedRouteRef);
  const unsubRouter = router.subscribe("onResolved", () => {
    bindFocusedDetailSubscription(readFocusedRouteRef(router));
    scheduleWorkSync();
  });

  const balanceTimerId = window.setInterval(syncBalance, BALANCE_REFRESH_INTERVAL_MS);

  void bridge
    .getState()
    .then((state) => {
      handleStateChange(state.enabled && state.status === "running");
    })
    .catch(() => undefined);

  void bridge.setFocusReady(true).catch(() => undefined);

  return () => {
    disposed = true;
    window.clearInterval(balanceTimerId);
    unsubFocus();
    unsubState();
    unsubEnvIds();
    unsubPresentations();
    unsubRouter();
    unsubFocusedDetail?.();
    unsubFocusedDetail = null;
    for (const disposeEnv of envUnsubs.values()) {
      disposeEnv();
    }
    envUnsubs.clear();
    void bridge.setFocusReady(false).catch(() => undefined);
  };
}
