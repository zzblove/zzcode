// @effect-diagnostics nodeBuiltinImport:off - Managed sidecar child process lifecycle.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import type {
  DesktopPetBalancePushInput,
  DesktopPetFocusThreadEvent,
  DesktopPetState,
  DesktopPetWorkStatusInput,
} from "@t3tools/contracts";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { PET_FOCUS_THREAD_CHANNEL, PET_STATE_CHANGE_CHANNEL } from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import {
  buildDesktopPetPackageCandidates,
  extractNewFocusSession,
  parseStandaloneRuntimeJson,
  type StandaloneRuntimeInfo,
} from "./DesktopPetManager.logic.ts";

const STARTUP_TIMEOUT_MS = 15_000;
const STARTUP_POLL_MS = 120;
const SHUTDOWN_TIMEOUT_MS = 2_500;
const WORK_STATUS_TIMEOUT_MS = 2_500;
const BALANCE_PUSH_TIMEOUT_MS = 4_000;
const LONG_POLL_INTERVAL_MS = 10_000;
const LONG_POLL_HTTP_TIMEOUT_MS = 13_000;
const STDIO_TAIL_CHARS = 2_048;

const { logInfo: logPetInfo, logWarning: logPetWarning } =
  DesktopObservability.makeComponentLogger("desktop-pet");

function killChildQuietly(child: NodeChildProcess.ChildProcess): void {
  try {
    child.kill("SIGTERM");
  } catch {}
}

function readRuntimeFileSync(
  runtimeStatePath: string,
  pid: number | undefined,
): StandaloneRuntimeInfo | null {
  try {
    if (!NodeFS.existsSync(runtimeStatePath)) return null;
    const raw = NodeFS.readFileSync(runtimeStatePath, "utf8");
    return parseStandaloneRuntimeJson(raw, pid);
  } catch {
    return null;
  }
}

interface RunningPetSession {
  readonly child: NodeChildProcess.ChildProcess;
  readonly runtime: StandaloneRuntimeInfo;
  readonly resolvedDirectory: string;
  readonly recentOutput: { value: string };
  pollFiber: Fiber.Fiber<void, never> | null;
}

export class DesktopPetManager extends Context.Service<
  DesktopPetManager,
  {
    readonly getState: Effect.Effect<DesktopPetState>;
    readonly setEnabled: (enabled: boolean) => Effect.Effect<DesktopPetState>;
    readonly setDirectory: (directory: string | null) => Effect.Effect<DesktopPetState>;
    readonly restart: Effect.Effect<DesktopPetState>;
    readonly openSettings: Effect.Effect<boolean>;
    readonly updateWorkStatus: (input: DesktopPetWorkStatusInput) => Effect.Effect<void>;
    readonly clearWorkStatus: Effect.Effect<void>;
    readonly syncBalance: (input: DesktopPetBalancePushInput) => Effect.Effect<boolean>;
    readonly setFocusReady: (ready: boolean) => Effect.Effect<void>;
    readonly reconcile: Effect.Effect<void>;
    readonly shutdown: Effect.Effect<void>;
  }
>()("@t3tools/desktop/pet/DesktopPetManager") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const electronShell = yield* ElectronShell.ElectronShell;
  const httpClient = yield* HttpClient.HttpClient;
  const path = yield* Path.Path;
  const hostEnv = yield* HostProcess.Environment;
  const runtimeContext = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(runtimeContext);
  const runPromise = Effect.runPromiseWith(runtimeContext);
  const lifecycleMutex = yield* Semaphore.make(1);

  const dshHome = hostEnv.DSH_HOME?.trim() || path.join(environment.homeDirectory, ".dsh");
  const runtimeStatePath = path.join(dshHome, "dsh-pet", "standalone-runtime.json");

  let disposed = false;
  let desiredGeneration = 0;
  let runningSession: RunningPetSession | null = null;
  let focusReady = false;
  const pendingFocusEvents: DesktopPetFocusThreadEvent[] = [];
  let cachedWorkStatus: DesktopPetWorkStatusInput | null = null;
  let cachedBalance: DesktopPetBalancePushInput | null = null;

  let currentState: DesktopPetState = {
    enabled: false,
    status: "disabled",
    configuredDirectory: null,
    resolvedDirectory: null,
    port: null,
    error: null,
  };

  const resolvePackageDirectory = (configuredDirectory: string | null): string | null => {
    const candidates = buildDesktopPetPackageCandidates({
      configuredDirectory,
      envDirectory: hostEnv.T3CODE_DSH_PET_DIR ?? hostEnv.DSH_PET_DIR ?? null,
      resourcesPath: environment.resourcesPath,
      rootDir: environment.rootDir,
      baseDir: environment.baseDir,
      homeDirectory: environment.homeDirectory,
      dshHomeDirectory: dshHome,
      joinPath: path.join,
      dirnamePath: path.dirname,
    });
    for (const candidate of candidates) {
      const entry = path.join(candidate, "lib", "standalone.js");
      const defaultConfig = path.join(candidate, "assets", "config.jsonc");
      if (NodeFS.existsSync(entry) && NodeFS.existsSync(defaultConfig)) {
        return candidate;
      }
    }
    return null;
  };

  const broadcastState = Effect.gen(function* () {
    const windowOpt = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(windowOpt)) return;
    const contents = windowOpt.value.webContents;
    if (!contents.isDestroyed()) {
      contents.send(PET_STATE_CHANGE_CHANNEL, currentState);
    }
  });

  const setState = Effect.fn("desktop.pet.setState")(function* (next: DesktopPetState) {
    const unchanged =
      currentState.enabled === next.enabled &&
      currentState.status === next.status &&
      currentState.configuredDirectory === next.configuredDirectory &&
      currentState.resolvedDirectory === next.resolvedDirectory &&
      currentState.port === next.port &&
      currentState.error === next.error;
    if (unchanged) return;
    currentState = next;
    yield* broadcastState;
  });

  const flushPendingFocus = Effect.gen(function* () {
    if (!focusReady || pendingFocusEvents.length === 0) return;
    const windowOpt = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(windowOpt)) return;
    const contents = windowOpt.value.webContents;
    if (contents.isDestroyed()) return;
    for (const event of pendingFocusEvents.splice(0)) {
      contents.send(PET_FOCUS_THREAD_CHANNEL, event);
    }
    yield* desktopWindow.activate.pipe(Effect.ignore);
  });

  const dispatchFocusThread = (target: DesktopPetFocusThreadEvent) => {
    pendingFocusEvents.push(target);
    void runPromise(
      Effect.gen(function* () {
        yield* desktopWindow.activate.pipe(Effect.ignore);
        yield* flushPendingFocus;
      }),
    );
  };

  const postToRunningPet = Effect.fn("desktop.pet.postToRunningPet")(function* (
    routePath: string,
    method: "POST" | "DELETE",
    body?: unknown,
    timeoutMs = WORK_STATUS_TIMEOUT_MS,
  ) {
    const session = runningSession;
    if (!session) return false;
    const url = `http://127.0.0.1:${session.runtime.port}${routePath}`;
    const baseReq =
      method === "DELETE" ? HttpClientRequest.make("DELETE")(url) : HttpClientRequest.post(url);
    const withToken = baseReq.pipe(
      HttpClientRequest.setHeader("x-dsh-pet-token", session.runtime.token),
    );
    const finalReq =
      body !== undefined ? HttpClientRequest.bodyJsonUnsafe(withToken, body) : withToken;
    return yield* httpClient.execute(finalReq).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.as(true),
      Effect.timeout(Duration.millis(timeoutMs)),
      Effect.orElseSucceed(() => false),
    );
  });

  const awaitChildExit = (child: NodeChildProcess.ChildProcess) =>
    Effect.callback<void>((resume) => {
      if (child.exitCode !== null) {
        resume(Effect.void);
        return;
      }
      const onExit = () => resume(Effect.void);
      child.once("exit", onExit);
      return Effect.sync(() => {
        child.off("exit", onExit);
      });
    });

  const stopSession = Effect.fn("desktop.pet.stopSession")(function* (
    session: RunningPetSession | null,
  ) {
    if (!session) return;
    if (runningSession === session) {
      runningSession = null;
    }
    if (session.pollFiber !== null) {
      yield* Fiber.interrupt(session.pollFiber);
      session.pollFiber = null;
    }

    if (session.child.exitCode === null && !session.child.killed) {
      const req = HttpClientRequest.post(`http://127.0.0.1:${session.runtime.port}/shutdown`).pipe(
        HttpClientRequest.setHeader("x-dsh-pet-token", session.runtime.token),
      );
      yield* httpClient
        .execute(req)
        .pipe(Effect.timeout(Duration.millis(SHUTDOWN_TIMEOUT_MS)), Effect.ignore);

      if (session.child.exitCode === null) {
        yield* Effect.sync(() => {
          try {
            session.child.kill("SIGTERM");
          } catch {}
        });
        const exited = yield* awaitChildExit(session.child).pipe(
          Effect.as(true),
          Effect.timeout(Duration.millis(1_500)),
          Effect.orElseSucceed(() => false),
        );
        if (!exited && session.child.exitCode === null) {
          yield* Effect.sync(() => {
            try {
              session.child.kill("SIGKILL");
            } catch {}
          });
        }
      }
    }
  });

  const makeLongPollEffect = Effect.fn("desktop.pet.longPoll")(function* (
    session: RunningPetSession,
    initialCounter: number,
    initialFocusCounter: number,
    generation: number,
  ) {
    let since = initialCounter;
    let lastFocusCounter = initialFocusCounter;
    while (runningSession === session && desiredGeneration === generation && !disposed) {
      const req = HttpClientRequest.get(
        `http://127.0.0.1:${session.runtime.port}/dsh-pet-7340/state?since=${since}&timeout=${LONG_POLL_INTERVAL_MS}`,
      ).pipe(HttpClientRequest.setHeader("x-dsh-pet-token", session.runtime.token));
      const payloadOpt = yield* httpClient.execute(req).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.timeout(Duration.millis(LONG_POLL_HTTP_TIMEOUT_MS)),
        Effect.option,
      );
      if (Option.isNone(payloadOpt)) {
        yield* Effect.sleep(Duration.millis(500));
        continue;
      }
      const payload = payloadOpt.value as { counter?: unknown } | null;
      if (payload && typeof payload.counter === "number" && Number.isFinite(payload.counter)) {
        since = payload.counter;
      }
      const focus = extractNewFocusSession(payload, lastFocusCounter);
      if (focus.nextCounter > lastFocusCounter) {
        lastFocusCounter = focus.nextCounter;
        if (focus.target) {
          dispatchFocusThread(focus.target);
        }
      }
    }
  });

  const spawnAndWaitReady = Effect.fn("desktop.pet.spawnAndWaitReady")(function* (
    packageDir: string,
    generation: number,
  ) {
    const entryPath = path.join(packageDir, "lib", "standalone.js");
    const child = yield* Effect.sync(() =>
      NodeChildProcess.spawn(process.execPath, [entryPath], {
        cwd: packageDir,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          DSH_HOME: dshHome,
          DSH_PET_DESKTOP_OPEN_URL: `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}://open`,
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      }),
    );

    const recentOutput = { value: "" };
    const appendOutput = (chunk: Buffer) => {
      recentOutput.value = (recentOutput.value + chunk.toString("utf8")).slice(-STDIO_TAIL_CHARS);
    };
    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);

    let spawnErrorMessage: string | null = null;
    child.once("error", (error) => {
      spawnErrorMessage = error.message;
    });

    const deadline = (yield* Clock.currentTimeMillis) + STARTUP_TIMEOUT_MS;
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (disposed || desiredGeneration !== generation) {
        killChildQuietly(child);
        return { kind: "cancelled" as const };
      }
      if (spawnErrorMessage !== null || child.exitCode !== null) {
        return {
          kind: "error" as const,
          message:
            spawnErrorMessage ??
            (recentOutput.value.trim() || `dsh-pet exited early with code ${child.exitCode}`),
        };
      }

      const runtime = readRuntimeFileSync(runtimeStatePath, child.pid);

      if (runtime !== null) {
        const probeReq = HttpClientRequest.get(
          `http://127.0.0.1:${runtime.port}/dsh-pet-7340/state`,
        ).pipe(HttpClientRequest.setHeader("x-dsh-pet-token", runtime.token));
        const probeResult = yield* httpClient.execute(probeReq).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((response) => response.json),
          Effect.timeout(Duration.millis(1_500)),
          Effect.option,
        );
        if (Option.isSome(probeResult)) {
          const initialState = probeResult.value as {
            counter?: unknown;
            sections?: { focusSession?: { counter?: unknown } };
          } | null;
          const initialCounter =
            typeof initialState?.counter === "number" ? initialState.counter : 0;
          const initialFocusCounter =
            typeof initialState?.sections?.focusSession?.counter === "number"
              ? initialState.sections.focusSession.counter
              : 0;
          return {
            kind: "ready" as const,
            child,
            runtime,
            recentOutput,
            initialCounter,
            initialFocusCounter,
          };
        }
      }

      yield* Effect.sleep(Duration.millis(STARTUP_POLL_MS));
    }

    killChildQuietly(child);
    return {
      kind: "error" as const,
      message: recentOutput.value.trim() || "Timed out waiting for dsh-pet standalone HTTP.",
    };
  });

  const reconcileLocked = Effect.gen(function* () {
    const generation = ++desiredGeneration;
    const settings = yield* appSettings.get;
    const enabled = settings.desktopPetEnabled;
    const configuredDirectory = settings.desktopPetDirectory;

    if (disposed || !enabled) {
      yield* stopSession(runningSession);
      yield* setState({
        enabled,
        status: "disabled",
        configuredDirectory,
        resolvedDirectory: null,
        port: null,
        error: null,
      });
      return;
    }

    const packageDir = resolvePackageDirectory(configuredDirectory);
    if (packageDir === null) {
      yield* stopSession(runningSession);
      yield* setState({
        enabled: true,
        status: "missing-package",
        configuredDirectory,
        resolvedDirectory: null,
        port: null,
        error:
          "Could not locate dsh-pet package (missing lib/standalone.js or assets/config.jsonc).",
      });
      return;
    }

    if (
      runningSession !== null &&
      runningSession.resolvedDirectory === packageDir &&
      runningSession.child.exitCode === null
    ) {
      yield* setState({
        enabled: true,
        status: "running",
        configuredDirectory,
        resolvedDirectory: packageDir,
        port: runningSession.runtime.port,
        error: null,
      });
      return;
    }

    yield* stopSession(runningSession);
    yield* setState({
      enabled: true,
      status: "starting",
      configuredDirectory,
      resolvedDirectory: packageDir,
      port: null,
      error: null,
    });

    const spawnOutcome = yield* spawnAndWaitReady(packageDir, generation);
    if (disposed || desiredGeneration !== generation || spawnOutcome.kind === "cancelled") {
      return;
    }

    if (spawnOutcome.kind === "error") {
      yield* logPetWarning("failed to start dsh-pet", { error: spawnOutcome.message });
      yield* setState({
        enabled: true,
        status: "error",
        configuredDirectory,
        resolvedDirectory: packageDir,
        port: null,
        error: spawnOutcome.message,
      });
      return;
    }

    const session: RunningPetSession = {
      child: spawnOutcome.child,
      runtime: spawnOutcome.runtime,
      resolvedDirectory: packageDir,
      recentOutput: spawnOutcome.recentOutput,
      pollFiber: null,
    };
    runningSession = session;

    spawnOutcome.child.once("exit", (code) => {
      if (runningSession !== session) return;
      const activePollFiber = session.pollFiber;
      session.pollFiber = null;
      runningSession = null;
      if (activePollFiber !== null) {
        void runPromise(Fiber.interrupt(activePollFiber));
      }
      if (disposed || desiredGeneration !== generation) return;
      const tail = session.recentOutput.value.trim();
      const message =
        code === 0
          ? null
          : tail || `dsh-pet stopped unexpectedly (exit code ${code ?? "unknown"}).`;
      void runPromise(
        setState({
          enabled: true,
          status: code === 0 ? "disabled" : "error",
          configuredDirectory: currentState.configuredDirectory,
          resolvedDirectory: packageDir,
          port: null,
          error: message,
        }),
      );
    });

    yield* logPetInfo("dsh-pet started", {
      port: session.runtime.port,
      directory: packageDir,
    });

    yield* setState({
      enabled: true,
      status: "running",
      configuredDirectory,
      resolvedDirectory: packageDir,
      port: session.runtime.port,
      error: null,
    });

    session.pollFiber = runFork(
      makeLongPollEffect(
        session,
        spawnOutcome.initialCounter,
        spawnOutcome.initialFocusCounter,
        generation,
      ),
    );

    if (cachedBalance !== null) {
      const balanceQuery = cachedBalance.manual === true ? "?manual=1" : "";
      yield* postToRunningPet(
        `/dsh-pet-7340/balance/push${balanceQuery}`,
        "POST",
        cachedBalance.payload,
        BALANCE_PUSH_TIMEOUT_MS,
      );
    }
    if (cachedWorkStatus !== null) {
      yield* postToRunningPet("/dsh-pet-7340/work-status", "POST", cachedWorkStatus);
    }
  });

  const withLifecycleLock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    lifecycleMutex.withPermit(effect);

  return DesktopPetManager.of({
    getState: Effect.sync(() => currentState),
    setEnabled: Effect.fn("desktop.pet.setEnabled")(function* (enabled) {
      yield* appSettings.setDesktopPetEnabled(enabled).pipe(Effect.ignore);
      return yield* withLifecycleLock(reconcileLocked).pipe(Effect.as(currentState));
    }),
    setDirectory: Effect.fn("desktop.pet.setDirectory")(function* (directory) {
      yield* appSettings.setDesktopPetDirectory(directory).pipe(Effect.ignore);
      return yield* withLifecycleLock(reconcileLocked).pipe(Effect.as(currentState));
    }),
    restart: withLifecycleLock(
      Effect.gen(function* () {
        yield* stopSession(runningSession);
        yield* reconcileLocked;
        return currentState;
      }),
    ),
    openSettings: Effect.gen(function* () {
      const session = runningSession;
      if (!session) return false;
      return yield* electronShell.openExternal(session.runtime.settingsUrl);
    }),
    updateWorkStatus: Effect.fn("desktop.pet.updateWorkStatus")(function* (input) {
      cachedWorkStatus = input;
      if (!runningSession) return;
      yield* postToRunningPet("/dsh-pet-7340/work-status", "POST", input);
    }),
    clearWorkStatus: Effect.gen(function* () {
      cachedWorkStatus = null;
      if (!runningSession) return;
      yield* postToRunningPet("/dsh-pet-7340/work-status", "DELETE");
    }),
    syncBalance: Effect.fn("desktop.pet.syncBalance")(function* (input) {
      cachedBalance = input;
      if (!runningSession) return false;
      const query = input.manual === true ? "?manual=1" : "";
      return yield* postToRunningPet(
        `/dsh-pet-7340/balance/push${query}`,
        "POST",
        input.payload,
        BALANCE_PUSH_TIMEOUT_MS,
      );
    }),
    setFocusReady: Effect.fn("desktop.pet.setFocusReady")(function* (ready) {
      focusReady = ready;
      if (ready) {
        yield* flushPendingFocus;
      }
    }),
    reconcile: withLifecycleLock(reconcileLocked),
    shutdown: withLifecycleLock(
      Effect.gen(function* () {
        disposed = true;
        desiredGeneration += 1;
        yield* stopSession(runningSession);
      }),
    ),
  });
});

export const layer = Layer.effect(DesktopPetManager, make);
