import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { DesktopPetBridge, DesktopPetState } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { buildDesktopPetBalancePayload } from "../desktop/DesktopPetCoordinator.logic";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

function getDesktopPetBridge(): DesktopPetBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge?.pet;
}

function errorDescription(error: unknown): string {
  return error instanceof Error
    ? (thrownErrorMessage(error, m) ?? error.message)
    : m(msg("Something went wrong."));
}

function useDesktopPetStatusDescription(petState: DesktopPetState | null): string {
  const resolve = useMessages();
  if (!petState) {
    return resolve(msg("Loading desktop pet status..."));
  }
  switch (petState.status) {
    case "running":
      return resolve(
        msg(
          "Connected on local port {port}. Thread status, focus jumps, and quota bubbles stay in sync.",
          { port: String(petState.port ?? 0) },
        ),
      );
    case "starting":
      return resolve(msg("Starting the transparent desktop pet companion..."));
    case "missing-package":
      return resolve(
        msg(
          "dsh-pet was not found automatically. Select your local dsh-pet folder below to connect.",
        ),
      );
    case "error":
      return petState.error
        ? resolve(msg("Desktop pet error: {error}", { error: petState.error }))
        : resolve(msg("Desktop pet failed to start."));
    case "disabled":
    default:
      return resolve(
        msg(
          "Show an always-on-top dsh-pet companion displaying live work status and account quota.",
        ),
      );
  }
}

export function DesktopPetSettingsSection() {
  const bridge = getDesktopPetBridge();
  const gt = useGT();
  const resolve = useMessages();
  const [petState, setPetState] = useState<DesktopPetState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    const unsubscribe = bridge.onStateChange((next) => {
      if (active) setPetState(next);
    });
    void bridge
      .getState()
      .then((next) => {
        if (active) setPetState(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge]);

  const statusDescription = useDesktopPetStatusDescription(petState);

  if (!bridge) return null;

  const isRunning = petState?.enabled === true && petState.status === "running";
  const effectiveDirectory = petState?.configuredDirectory ?? petState?.resolvedDirectory ?? null;
  const directoryDescription = petState?.configuredDirectory
    ? resolve(msg("Custom folder: {path}", { path: petState.configuredDirectory }))
    : effectiveDirectory
      ? resolve(msg("Auto-detected: {path}", { path: effectiveDirectory }))
      : resolve(msg("Auto-detect beside app, or choose your local dsh-pet clone directory."));

  const runAction = async (failureTitle: string, task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: errorDescription(error),
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEnabled = (checked: boolean) =>
    runAction(gt("Couldn’t update desktop pet"), async () => {
      const next = await bridge.setEnabled(checked);
      setPetState(next);
    });

  const handleChooseDirectory = () =>
    runAction(gt("Couldn’t update dsh-pet folder"), async () => {
      const picked = await ensureLocalApi().dialogs.pickFolder({
        initialPath: effectiveDirectory,
      });
      if (!picked) return;
      const next = await bridge.setDirectory(picked);
      setPetState(next);
    });

  const handleResetDirectory = () =>
    runAction(gt("Couldn’t reset dsh-pet folder"), async () => {
      const next = await bridge.setDirectory(null);
      setPetState(next);
    });

  const handleOpenSettings = () =>
    runAction(gt("Couldn’t open dsh-pet settings"), async () => {
      await bridge.openSettings();
    });

  const handleSyncBalance = () =>
    runAction(gt("Couldn’t sync subscription quota"), async () => {
      const payload = buildDesktopPetBalancePayload(
        appAtomRegistry.get(environmentPresentations.presentationsWithProvidersAtom),
      );
      if (!payload) {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt("No account quota available yet"),
            description: gt("Connect an account or HTTP quota source first."),
          }),
        );
        return;
      }
      await bridge.syncBalance({ payload, manual: true });
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt("Subscription quota synced to desktop pet"),
        }),
      );
    });

  const handleRestart = () =>
    runAction(gt("Couldn’t restart desktop pet"), async () => {
      const next = await bridge.restart();
      setPetState(next);
    });

  return (
    <SettingsSection id="appearance-desktop-pet" title={gt("Desktop pet")}>
      <SettingsRow
        id="desktop-pet-enabled"
        title={gt("Desktop pet")}
        description={statusDescription}
        control={
          <Switch
            checked={petState?.enabled ?? false}
            disabled={busy || !petState}
            onCheckedChange={(checked) => void handleToggleEnabled(Boolean(checked))}
            aria-label={gt("Desktop pet")}
          />
        }
      />
      <SettingsRow
        id="desktop-pet-directory"
        title={gt("dsh-pet folder")}
        description={directoryDescription}
        resetAction={
          petState?.configuredDirectory ? (
            <SettingResetButton
              ariaLabel={gt("Reset dsh-pet folder to auto-detect")}
              onClick={() => void handleResetDirectory()}
            />
          ) : null
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !petState}
            onClick={() => void handleChooseDirectory()}
          >
            {gt("Choose folder")}
          </Button>
        }
      />
      <SettingsRow
        id="desktop-pet-controls"
        title={gt("Pet controls")}
        description={gt("Open dsh-pet settings, sync subscription quota, or restart the pet.")}
        control={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !isRunning}
              onClick={() => void handleOpenSettings()}
            >
              {gt("Pet settings")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !isRunning}
              onClick={() => void handleSyncBalance()}
            >
              {gt("Sync quota")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !petState?.enabled}
              onClick={() => void handleRestart()}
            >
              {gt("Restart pet")}
            </Button>
          </div>
        }
      />
    </SettingsSection>
  );
}
