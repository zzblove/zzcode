import type { DesktopCustomUpdaterBridge, DesktopCustomUpdateState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { CustomForkUpdatesSection } from "./CustomForkUpdatesSection";

function makeState(overrides: Partial<DesktopCustomUpdateState> = {}): DesktopCustomUpdateState {
  return {
    configuredT3CodeDirectory: null,
    resolvedT3CodeDirectory: "E:\\zzb\\T3code\\t3code",
    resolvedDshPetDirectory: "E:\\zzb\\T3code\\dsh-pet",
    phase: "idle",
    activeTarget: null,
    stepMessage: null,
    logTail: "",
    lastCheckedAt: null,
    builtInstallerPath: "E:\\zzb\\T3code\\t3code\\release\\T3-Code-0.1.12-x64.exe",
    conflictFiles: [],
    error: null,
    repos: {
      t3code: {
        id: "t3code",
        directory: "E:\\zzb\\T3code\\t3code",
        branch: "custom/main",
        upstreamRef: "origin/main",
        headSha: "1111111",
        upstreamSha: "2222222",
        behindCount: 2,
        aheadCount: 5,
        dirty: false,
        commits: [
          { sha: "2222222", subject: "fix(ui): upstream tweak" },
          { sha: "1111112", subject: "feat(server): upstream feature" },
        ],
        error: null,
      },
      "dsh-pet": {
        id: "dsh-pet",
        directory: "E:\\zzb\\T3code\\dsh-pet",
        branch: "custom/main",
        upstreamRef: "origin/main",
        headSha: "aaaaaaa",
        upstreamSha: "aaaaaaa",
        behindCount: 0,
        aheadCount: 2,
        dirty: false,
        commits: [],
        error: null,
      },
    },
    ...overrides,
  };
}

function createMockBridge(initial: DesktopCustomUpdateState) {
  let current = initial;
  const listeners = new Set<(next: DesktopCustomUpdateState) => void>();
  const publish = (next: DesktopCustomUpdateState) => {
    current = next;
    for (const listener of listeners) listener(current);
    return current;
  };
  const bridge: DesktopCustomUpdaterBridge = {
    getState: vi.fn(async () => current),
    setDirectory: vi.fn(async (directory: string | null) =>
      publish({
        ...current,
        configuredT3CodeDirectory: directory,
      }),
    ),
    check: vi.fn(async () => current),
    updateDshPet: vi.fn(async () =>
      publish({
        ...current,
        phase: "done",
        stepMessage: "dsh-pet updated and rebuilt.",
      }),
    ),
    updateT3Code: vi.fn(async () =>
      publish({
        ...current,
        phase: "done",
        stepMessage: "Installer launched.",
      }),
    ),
    launchInstaller: vi.fn(async () => true),
    onStateChange: vi.fn((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
  };
  return { bridge, publish };
}

it("renders custom fork update controls and displays conflict files on rebase conflict", async () => {
  const { bridge, publish } = createMockBridge(makeState());
  const pickFolder = vi.fn(async () => "D:\\work\\t3code");
  using _bridge = stubGlobal("desktopBridge", {
    customUpdater: bridge,
    pickFolder,
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
  });

  await using screen = await render(<CustomForkUpdatesSection />);

  await expect.element(screen.getByText(/2 upstream commits available/)).toBeVisible();
  await expect.element(screen.getByText(/fix\(ui\): upstream tweak/)).toBeVisible();

  await screen.getByRole("button", { name: "Choose folder" }).click();
  expect(pickFolder).toHaveBeenCalledOnce();
  expect(bridge.setDirectory).toHaveBeenCalledWith("D:\\work\\t3code");

  await screen.getByRole("button", { name: "Check updates" }).click();
  expect(bridge.check).toHaveBeenCalledOnce();

  await screen.getByRole("button", { name: "Update dsh-pet" }).click();
  expect(bridge.updateDshPet).toHaveBeenCalledOnce();

  await screen.getByRole("button", { name: "Sync & rebuild" }).click();
  expect(bridge.updateT3Code).toHaveBeenCalledWith({ launchInstaller: true });

  await screen.getByRole("button", { name: "Run installer" }).click();
  expect(bridge.launchInstaller).toHaveBeenCalledOnce();

  publish(
    makeState({
      phase: "conflict",
      stepMessage: "Rebase conflicted.",
      conflictFiles: ["apps/web/src/components/ChatView.tsx"],
      error: "Rebase conflict in apps/web/src/components/ChatView.tsx (safely aborted).",
    }),
  );

  await expect.element(screen.getByText("apps/web/src/components/ChatView.tsx")).toBeVisible();
});
