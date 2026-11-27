import {
  EnvironmentId,
  ProviderInstanceId,
  type DesktopPetBridge,
  type DesktopPetState,
  type ServerConfig,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { DesktopPetSettingsSection } from "./DesktopPetSettingsSection";

const INITIAL_STATE: DesktopPetState = {
  enabled: true,
  status: "running",
  configuredDirectory: null,
  resolvedDirectory: "E:/zzb/T3code/dsh-pet/dsh-pet",
  port: 17340,
  error: null,
};

function createPetBridgeMock(state: DesktopPetState = INITIAL_STATE) {
  let current = state;
  const listeners = new Set<(next: DesktopPetState) => void>();
  const bridge: DesktopPetBridge = {
    getState: vi.fn(async () => current),
    setEnabled: vi.fn(async (enabled: boolean) => {
      current = {
        ...current,
        enabled,
        status: enabled ? "running" : "disabled",
      };
      for (const listener of listeners) listener(current);
      return current;
    }),
    setDirectory: vi.fn(async (directory: string | null) => {
      current = {
        ...current,
        configuredDirectory: directory,
      };
      for (const listener of listeners) listener(current);
      return current;
    }),
    restart: vi.fn(async () => current),
    openSettings: vi.fn(async () => true),
    updateWorkStatus: vi.fn(async () => undefined),
    clearWorkStatus: vi.fn(async () => undefined),
    syncBalance: vi.fn(async () => true),
    onStateChange: vi.fn((callback) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    }),
    onFocusThread: vi.fn(() => () => undefined),
    setFocusReady: vi.fn(async () => undefined),
  };
  return bridge;
}

it("controls desktop pet settings, directory selection, and manual quota sync", async () => {
  const petBridge = createPetBridgeMock();
  const pickFolder = vi.fn(async () => "D:/custom/dsh-pet");
  using _bridge = stubGlobal("desktopBridge", {
    pet: petBridge,
    pickFolder,
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
  });

  const presentations = new Map([
    [
      EnvironmentId.make("env-1"),
      {
        entry: { target: { label: "Local" } },
        serverConfig: {
          providers: [
            {
              instanceId: ProviderInstanceId.make("codex-1"),
              driver: "codex",
              enabled: true,
              installed: true,
              status: { state: "ready" },
              auth: { status: "authenticated", email: "user@example.com" },
              models: [],
              usageLimits: {
                checkedAt: "2026-11-26T00:00:00.000Z",
                windows: [
                  {
                    id: "5h",
                    kind: "session",
                    label: "5h",
                    usedPercent: 25,
                  },
                ],
              },
            } as unknown as ServerConfig["providers"][number],
          ],
          usageLimitSources: [],
        },
      },
    ],
  ]);
  const spy = vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
    if (atom === environmentPresentations.presentationsWithProvidersAtom) {
      return presentations as never;
    }
    return undefined as never;
  });

  try {
    await using screen = await render(<DesktopPetSettingsSection />);

    await expect.element(screen.getByText(/Connected on local port 17340/)).toBeVisible();

    await screen.getByRole("button", { name: "Choose folder" }).click();
    expect(pickFolder).toHaveBeenCalledOnce();
    expect(petBridge.setDirectory).toHaveBeenCalledWith("D:/custom/dsh-pet");

    await screen.getByRole("button", { name: "Pet settings" }).click();
    expect(petBridge.openSettings).toHaveBeenCalledOnce();

    await screen.getByRole("button", { name: "Sync quota" }).click();
    expect(petBridge.syncBalance).toHaveBeenCalledWith({
      payload: expect.objectContaining({ ok: true, shape: "custom" }),
      manual: true,
    });

    await screen.getByRole("button", { name: "Restart pet" }).click();
    expect(petBridge.restart).toHaveBeenCalledOnce();

    await screen.getByRole("switch", { name: "Desktop pet" }).click();
    expect(petBridge.setEnabled).toHaveBeenCalledWith(false);
  } finally {
    spy.mockRestore();
  }
});
