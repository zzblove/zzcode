import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type {
  DesktopCustomUpdaterBridge,
  DesktopCustomUpdateRepoStatus,
  DesktopCustomUpdateState,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { m } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

const BUSY_PHASES = new Set<DesktopCustomUpdateState["phase"]>([
  "checking",
  "rebasing",
  "verifying",
  "building",
  "packaging",
  "launching",
]);

function getCustomUpdaterBridge(): DesktopCustomUpdaterBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge?.customUpdater;
}

function errorDescription(error: unknown): string {
  return error instanceof Error
    ? (thrownErrorMessage(error, m) ?? error.message)
    : m(msg("Something went wrong."));
}

function useRepoStatusDescription(
  repo: DesktopCustomUpdateRepoStatus | undefined,
  notFoundText: string,
): string {
  const resolve = useMessages();
  if (!repo) return resolve(msg("Loading upstream status..."));
  if (!repo.directory) return repo.error ?? notFoundText;
  if (repo.error) return repo.error;

  const branchLabel = repo.branch ?? "HEAD";
  const dirtyNote = repo.dirty ? ` · ${resolve(msg("Uncommitted changes"))}` : "";

  if (repo.behindCount === 0) {
    return (
      resolve(
        msg("{branch} is up to date with {upstream} ({sha}).", {
          branch: branchLabel,
          upstream: repo.upstreamRef ?? "origin/main",
          sha: repo.headSha ?? "unknown",
        }),
      ) + dirtyNote
    );
  }

  return (
    resolve(
      msg(
        "{count, plural, one {{count} upstream commit available on {upstream}} other {{count} upstream commits available on {upstream}}} ({branch} @ {sha}).",
        {
          count: repo.behindCount,
          upstream: repo.upstreamRef ?? "origin/main",
          branch: branchLabel,
          sha: repo.headSha ?? "unknown",
        },
      ),
    ) + dirtyNote
  );
}

function UpstreamCommitList({
  repo,
}: {
  readonly repo: DesktopCustomUpdateRepoStatus | undefined;
}) {
  if (!repo || repo.commits.length === 0) return null;
  const shown = repo.commits.slice(0, 5);
  return (
    <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
      {shown.map((commit) => (
        <li key={commit.sha} className="flex items-baseline gap-2 truncate">
          <span className="shrink-0 font-mono text-[11px] text-foreground/80">{commit.sha}</span>
          <span className="truncate">{commit.subject}</span>
        </li>
      ))}
    </ul>
  );
}

export function CustomForkUpdatesSection() {
  const bridge = getCustomUpdaterBridge();
  const gt = useGT();
  const resolve = useMessages();
  const [state, setState] = useState<DesktopCustomUpdateState | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    const unsubscribe = bridge.onStateChange((next) => {
      if (active) setState(next);
    });
    void bridge
      .getState()
      .then((next) => {
        if (active) setState(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge]);

  const t3Repo = state?.repos.t3code;
  const dshPetRepo = state?.repos["dsh-pet"];
  const t3Description = useRepoStatusDescription(
    t3Repo,
    gt("Choose your local t3code Git checkout above to enable upstream checks."),
  );
  const dshPetDescription = useRepoStatusDescription(
    dshPetRepo,
    gt("dsh-pet Git repository was not found automatically."),
  );

  if (!bridge) return null;

  const isBusy = pending || (state ? BUSY_PHASES.has(state.phase) : false);
  const effectiveSourceDir =
    state?.configuredT3CodeDirectory ?? state?.resolvedT3CodeDirectory ?? null;
  const directoryDescription = state?.configuredT3CodeDirectory
    ? resolve(msg("Custom folder: {path}", { path: state.configuredT3CodeDirectory }))
    : state?.resolvedT3CodeDirectory
      ? resolve(msg("Auto-detected: {path}", { path: state.resolvedT3CodeDirectory }))
      : resolve(msg("Choose your local t3code clone folder to check and rebuild custom updates."));

  const runAction = async (
    failureTitle: string,
    task: () => Promise<DesktopCustomUpdateState>,
    onSuccess?: (next: DesktopCustomUpdateState) => void,
  ) => {
    if (isBusy) return;
    setPending(true);
    try {
      const next = await task();
      setState(next);
      if (next.phase === "conflict") {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: gt("Rebase conflicted and was aborted"),
            description:
              next.error ?? gt("Resolve conflicts manually in your local Git repository."),
          }),
        );
      } else if (next.phase === "error" && next.error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: failureTitle,
            description: next.error,
          }),
        );
      } else {
        onSuccess?.(next);
      }
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: errorDescription(error),
        }),
      );
    } finally {
      setPending(false);
    }
  };

  const handleChooseDirectory = async () => {
    if (isBusy) return;
    let picked: string | null = null;
    try {
      picked = await ensureLocalApi().dialogs.pickFolder({
        initialPath: effectiveSourceDir,
      });
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Couldn’t set source repository"),
          description: errorDescription(error),
        }),
      );
      return;
    }
    if (!picked) return;
    await runAction(gt("Couldn’t set source repository"), () => bridge.setDirectory(picked));
  };

  const handleResetDirectory = () =>
    runAction(gt("Couldn’t reset source repository"), () => bridge.setDirectory(null));

  const handleCheck = () =>
    runAction(
      gt("Couldn’t check upstream updates"),
      () => bridge.check(),
      (next) => {
        const totalBehind = next.repos.t3code.behindCount + next.repos["dsh-pet"].behindCount;
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title:
              totalBehind > 0
                ? gt("{count} upstream commits available", { count: totalBehind })
                : gt("Custom repositories are up to date"),
          }),
        );
      },
    );

  const handleUpdateDshPet = () =>
    runAction(
      gt("Couldn’t update dsh-pet"),
      () => bridge.updateDshPet(),
      () => {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt("dsh-pet updated and rebuilt"),
          }),
        );
      },
    );

  const handleUpdateT3Code = () =>
    runAction(
      gt("Couldn’t update and rebuild T3 Code"),
      () => bridge.updateT3Code({ launchInstaller: true }),
      () => {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt("T3 Code installer built and launched"),
          }),
        );
      },
    );

  const handleLaunchInstaller = async () => {
    try {
      const launched = await bridge.launchInstaller();
      if (!launched) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Couldn’t open installer"),
            description: gt("The built installer file could not be found."),
          }),
        );
      }
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Couldn’t open installer"),
          description: errorDescription(error),
        }),
      );
    }
  };

  const showDetailsPanel =
    state !== null &&
    (state.phase !== "idle" ||
      Boolean(state.stepMessage) ||
      state.conflictFiles.length > 0 ||
      Boolean(state.error) ||
      state.logTail.length > 0);

  return (
    <SettingsSection id="about-custom-updates" title={gt("Custom build updates")}>
      <SettingsRow
        id="custom-update-directory"
        title={gt("Source repository")}
        description={directoryDescription}
        resetAction={
          state?.configuredT3CodeDirectory ? (
            <SettingResetButton
              ariaLabel={gt("Reset source repository to auto-detect")}
              onClick={() => void handleResetDirectory()}
            />
          ) : null
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={isBusy || !state}
            onClick={() => void handleChooseDirectory()}
          >
            {gt("Choose folder")}
          </Button>
        }
      />

      <SettingsRow
        id="custom-update-t3code"
        title={gt("T3 Code upstream")}
        description={t3Description}
        control={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={isBusy || !state}
              onClick={() => void handleCheck()}
            >
              {gt("Check updates")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={isBusy || !t3Repo?.directory || t3Repo.dirty}
              onClick={() => void handleUpdateT3Code()}
            >
              {gt("Sync & rebuild")}
            </Button>
            {state?.builtInstallerPath ? (
              <Button
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={() => void handleLaunchInstaller()}
              >
                {gt("Run installer")}
              </Button>
            ) : null}
          </div>
        }
      >
        <UpstreamCommitList repo={t3Repo} />
      </SettingsRow>

      <SettingsRow
        id="custom-update-dsh-pet"
        title={gt("dsh-pet upstream")}
        description={dshPetDescription}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={isBusy || !dshPetRepo?.directory || dshPetRepo.dirty}
            onClick={() => void handleUpdateDshPet()}
          >
            {gt("Update dsh-pet")}
          </Button>
        }
      >
        <UpstreamCommitList repo={dshPetRepo} />
      </SettingsRow>

      {showDetailsPanel ? (
        <div className="border-t border-border/60 px-3 py-3 sm:px-4">
          {state.stepMessage ? (
            <p className="text-xs font-medium text-foreground">{state.stepMessage}</p>
          ) : null}
          {state.conflictFiles.length > 0 ? (
            <div className="mt-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs">
              <p className="font-medium text-warning">
                {gt(
                  "Rebase conflicted and was safely aborted. Resolve these files manually in Git:",
                )}
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono text-[11px] text-foreground">
                {state.conflictFiles.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {state.logTail ? (
            <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-muted p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
              {state.logTail}
            </pre>
          ) : null}
        </div>
      ) : null}
    </SettingsSection>
  );
}
