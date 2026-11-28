// @effect-diagnostics nodeBuiltinImport:off - Orchestrates local git/pnpm/vp/packaging subprocesses.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import type {
  DesktopCustomUpdatePhase,
  DesktopCustomUpdateRepoId,
  DesktopCustomUpdateRepoStatus,
  DesktopCustomUpdateRunT3CodeInput,
  DesktopCustomUpdateState,
} from "@t3tools/contracts";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { CUSTOM_UPDATE_STATE_CHANGE_CHANNEL } from "../ipc/channels.ts";
import * as DesktopPetManager from "../pet/DesktopPetManager.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import {
  appendUpdateLogTail,
  backfillMissingLocaleCatalogKeys,
  buildDshPetRepoCandidates,
  buildT3CodeRepoCandidates,
  compareLocaleCatalogToSource,
  getEnvIgnoreCase,
  isAutoMergeableI18nCatalogPath,
  mergeEnvOverrides,
  mergeThreeWayJsonCatalog,
  parseAheadBehind,
  parseCommitSummaries,
  parseConflictFiles,
  resolveLatestWindowsInstaller,
} from "./DesktopCustomUpdater.logic.ts";

const MAX_REBASE_AUTO_MERGE_ROUNDS = 30;
const GIT_NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  GIT_EDITOR: ":",
  EDITOR: ":",
  GIT_SEQUENCE_EDITOR: ":",
  GIT_TERMINAL_PROMPT: "0",
};

const { logInfo: logCustomUpdateInfo, logWarning: logCustomUpdateWarning } =
  DesktopObservability.makeComponentLogger("desktop-custom-updater");

interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

class CustomUpdateStepError {
  readonly kind: "dirty" | "conflict" | "command";
  readonly message: string;
  readonly conflictFiles: ReadonlyArray<string>;

  constructor(
    message: string,
    kind: "dirty" | "conflict" | "command" = "command",
    conflictFiles: ReadonlyArray<string> = [],
  ) {
    this.message = message;
    this.kind = kind;
    this.conflictFiles = conflictFiles;
  }
}

function emptyRepoStatus(id: DesktopCustomUpdateRepoId): DesktopCustomUpdateRepoStatus {
  return {
    id,
    directory: null,
    branch: null,
    upstreamRef: null,
    headSha: null,
    upstreamSha: null,
    behindCount: 0,
    aheadCount: 0,
    dirty: false,
    commits: [],
    error: null,
  };
}

function isGitRepoDir(dir: string, joinPath: (...segments: string[]) => string): boolean {
  try {
    return NodeFS.existsSync(joinPath(dir, ".git"));
  } catch {
    return false;
  }
}

function existsSafe(filePath: string): boolean {
  try {
    return NodeFS.existsSync(filePath);
  } catch {
    return false;
  }
}

function removeFileSafe(filePath: string): void {
  try {
    if (NodeFS.existsSync(filePath)) {
      NodeFS.unlinkSync(filePath);
    }
  } catch {}
}

function writeFileSafe(filePath: string, content: string): boolean {
  try {
    NodeFS.writeFileSync(filePath, content, "utf8");
    return true;
  } catch {
    return false;
  }
}

function readFileSafe(filePath: string): string | null {
  try {
    return NodeFS.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function mkdtempSafe(prefix: string): string | null {
  try {
    return NodeFS.mkdtempSync(prefix);
  } catch {
    return null;
  }
}

function rmDirSafe(dirPath: string): void {
  try {
    NodeFS.rmSync(dirPath, { recursive: true, force: true });
  } catch {}
}

function parseJsonRecordSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

interface GtConfigData {
  readonly defaultLocale: string;
  readonly locales: ReadonlyArray<string>;
  readonly outputTemplate: string;
  readonly rawConfig: Record<string, unknown>;
}

function parseGtConfigSafe(raw: string): GtConfigData | null {
  const parsed = parseJsonRecordSafe(raw);
  if (!parsed) return null;
  const files = parsed.files as { readonly gt?: { readonly output?: unknown } } | undefined;
  if (
    typeof parsed.defaultLocale !== "string" ||
    !Array.isArray(parsed.locales) ||
    !parsed.locales.every((item): item is string => typeof item === "string") ||
    typeof files?.gt?.output !== "string"
  ) {
    return null;
  }
  return {
    defaultLocale: parsed.defaultLocale,
    locales: parsed.locales,
    outputTemplate: files.gt.output,
    rawConfig: parsed,
  };
}

function stringifyTmpGtConfigSafe(
  rawConfig: Record<string, unknown>,
  tmpOutput: string,
): string | null {
  try {
    return JSON.stringify({
      ...rawConfig,
      locales: [],
      files: { gt: { output: tmpOutput } },
    });
  } catch {
    return null;
  }
}

function findGeneratedSourceProblems(
  sourceObj: Record<string, unknown>,
  generatedObj: Record<string, unknown>,
  app: string,
  defaultLocale: string,
): ReadonlyArray<string> {
  const problems: string[] = [];
  for (const [key, value] of Object.entries(generatedObj)) {
    if (!Object.hasOwn(sourceObj, key)) {
      problems.push(`${app}: ${key} is missing from ${defaultLocale}.json`);
    } else if (JSON.stringify(sourceObj[key]) !== JSON.stringify(value)) {
      problems.push(`${app}: ${defaultLocale}.json differs for ${key}`);
    }
  }
  for (const key of Object.keys(sourceObj)) {
    if (!Object.hasOwn(generatedObj, key)) {
      problems.push(`${app}: ${key} in ${defaultLocale}.json is stale`);
    }
  }
  return problems;
}

function listReleaseEntriesSafe(
  releaseDir: string,
  joinPath: (...segments: string[]) => string,
): ReadonlyArray<{ readonly name: string; readonly mtimeMs: number }> {
  try {
    if (!NodeFS.existsSync(releaseDir)) return [];
    const names = NodeFS.readdirSync(releaseDir);
    const entries: Array<{ name: string; mtimeMs: number }> = [];
    for (const name of names) {
      try {
        const stats = NodeFS.statSync(joinPath(releaseDir, name));
        if (stats.isFile()) {
          entries.push({ name, mtimeMs: stats.mtimeMs });
        }
      } catch {}
    }
    return entries;
  } catch {
    return [];
  }
}

function discoverPnpmBinDirs(
  hostEnv: Readonly<Record<string, string | undefined>>,
  homeDirectory: string,
  joinPath: (...segments: string[]) => string,
): ReadonlyArray<string> {
  const found: string[] = [];
  const seen = new Set<string>();
  const addBinDir = (binDir: string, cmdName: string) => {
    if (seen.has(binDir)) return;
    if (existsSafe(joinPath(binDir, cmdName))) {
      seen.add(binDir);
      found.push(binDir);
    }
  };

  const localAppData =
    getEnvIgnoreCase(hostEnv, "LOCALAPPDATA")?.trim() ||
    joinPath(homeDirectory, "AppData", "Local");
  const npxRoot = joinPath(localAppData, "npm-cache", "_npx");
  try {
    if (NodeFS.existsSync(npxRoot)) {
      for (const entry of NodeFS.readdirSync(npxRoot)) {
        addBinDir(joinPath(npxRoot, entry, "node_modules", ".bin"), "pnpm.cmd");
      }
    }
  } catch {}

  const appData =
    getEnvIgnoreCase(hostEnv, "APPDATA")?.trim() || joinPath(homeDirectory, "AppData", "Roaming");
  addBinDir(joinPath(appData, "npm"), "pnpm.cmd");
  return found;
}

function spawnCommandAsync(input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly envOverrides?: Readonly<Record<string, string | undefined>>;
  readonly shell?: boolean;
  readonly onOutput?: (chunk: string) => void;
}): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = mergeEnvOverrides(process.env, input.envOverrides);

    const child = NodeChildProcess.spawn(input.command, [...input.args], {
      cwd: input.cwd,
      env: childEnv,
      shell: input.shell ?? false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout += text;
      input.onOutput?.(text);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr += text;
      input.onOutput?.(text);
    });
    child.once("error", (error) => {
      reject(error);
    });
    child.once("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function spawnDetachedInstaller(installerPath: string, cwd: string): boolean {
  try {
    const child = NodeChildProcess.spawn(installerPath, [], {
      cwd,
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export class DesktopCustomUpdater extends Context.Service<
  DesktopCustomUpdater,
  {
    readonly getState: Effect.Effect<DesktopCustomUpdateState>;
    readonly setDirectory: (directory: string | null) => Effect.Effect<DesktopCustomUpdateState>;
    readonly check: Effect.Effect<DesktopCustomUpdateState>;
    readonly updateDshPet: Effect.Effect<DesktopCustomUpdateState>;
    readonly updateT3Code: (
      input?: DesktopCustomUpdateRunT3CodeInput,
    ) => Effect.Effect<DesktopCustomUpdateState>;
    readonly launchInstaller: Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/updates/DesktopCustomUpdater") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const petManager = yield* DesktopPetManager.DesktopPetManager;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const path = yield* Path.Path;
  const hostEnv = yield* HostProcess.Environment;
  const runtimeContext = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(runtimeContext);
  const operationMutex = yield* Semaphore.make(1);
  let operationInFlight = false;

  let currentState: DesktopCustomUpdateState = {
    configuredT3CodeDirectory: null,
    resolvedT3CodeDirectory: null,
    resolvedDshPetDirectory: null,
    phase: "idle",
    activeTarget: null,
    stepMessage: null,
    logTail: "",
    lastCheckedAt: null,
    builtInstallerPath: null,
    conflictFiles: [],
    error: null,
    repos: {
      t3code: emptyRepoStatus("t3code"),
      "dsh-pet": emptyRepoStatus("dsh-pet"),
    },
  };

  let lastBroadcastLogAt = 0;

  const broadcastState = Effect.gen(function* () {
    const windowOpt = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(windowOpt)) return;
    const contents = windowOpt.value.webContents;
    if (!contents.isDestroyed()) {
      contents.send(CUSTOM_UPDATE_STATE_CHANGE_CHANNEL, currentState);
    }
  });

  const updateState = Effect.fn("desktop.customUpdater.updateState")(function* (
    patch: Partial<DesktopCustomUpdateState>,
  ) {
    currentState = {
      ...currentState,
      ...patch,
    };
    yield* broadcastState;
    return currentState;
  });

  const appendLog = (chunk: string) => {
    currentState = {
      ...currentState,
      logTail: appendUpdateLogTail(currentState.logTail, chunk),
    };
    const now = performance.now();
    if (now - lastBroadcastLogAt >= 200) {
      lastBroadcastLogAt = now;
      runFork(broadcastState);
    }
  };

  const resolveDirectories = Effect.gen(function* () {
    const settings = yield* appSettings.get;
    const petState = yield* petManager.getState;

    const t3Candidates = buildT3CodeRepoCandidates({
      configuredDirectory: settings.customForkDirectory,
      envDirectory: hostEnv.T3CODE_CUSTOM_REPO_DIR ?? null,
      configuredPetDirectory: settings.desktopPetDirectory,
      resolvedPetDirectory: petState.resolvedDirectory,
      rootDir: environment.rootDir,
      homeDirectory: environment.homeDirectory,
      joinPath: path.join,
      dirnamePath: path.dirname,
    });

    const resolvedT3CodeDirectory =
      t3Candidates.find((candidate) => isGitRepoDir(candidate, path.join)) ?? null;

    const dshPetCandidates = buildDshPetRepoCandidates({
      configuredPetDirectory: settings.desktopPetDirectory,
      envPetDirectory: hostEnv.T3CODE_DSH_PET_DIR ?? hostEnv.DSH_PET_DIR ?? null,
      resolvedT3CodeDirectory,
      rootDir: environment.rootDir,
      homeDirectory: environment.homeDirectory,
      joinPath: path.join,
      dirnamePath: path.dirname,
    });

    const resolvedDshPetDirectory =
      dshPetCandidates.find((candidate) => isGitRepoDir(candidate, path.join)) ?? null;

    const builtInstallerPath = resolvedT3CodeDirectory
      ? resolveLatestWindowsInstaller(
          path.join(resolvedT3CodeDirectory, "release"),
          listReleaseEntriesSafe(path.join(resolvedT3CodeDirectory, "release"), path.join),
          path.join,
        )
      : null;

    return {
      configuredT3CodeDirectory: settings.customForkDirectory,
      resolvedT3CodeDirectory,
      resolvedDshPetDirectory,
      builtInstallerPath,
    };
  });

  const runExec = (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string;
    readonly envOverrides?: Readonly<Record<string, string | undefined>>;
    readonly shell?: boolean;
    readonly streamLog?: boolean;
  }) =>
    Effect.tryPromise({
      try: () =>
        spawnCommandAsync({
          ...input,
          ...(input.streamLog
            ? {
                onOutput: (chunk) => appendLog(chunk),
              }
            : {}),
        }),
      catch: (cause) =>
        new CustomUpdateStepError(
          cause instanceof Error ? cause.message : String(cause),
          "command",
        ),
    });

  const runExecChecked = Effect.fn("desktop.customUpdater.runExecChecked")(function* (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string;
    readonly label: string;
    readonly envOverrides?: Readonly<Record<string, string | undefined>>;
    readonly shell?: boolean;
    readonly streamLog?: boolean;
  }) {
    if (input.streamLog) {
      appendLog(`\n$ ${input.command} ${input.args.join(" ")}\n`);
    }
    const result = yield* runExec(input);
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim();
      return yield* Effect.fail(
        new CustomUpdateStepError(
          detail ? `${input.label}: ${detail.split(/\r?\n/).slice(-5).join(" | ")}` : input.label,
          "command",
        ),
      );
    }
    return result;
  });

  const inspectRepo = Effect.fn("desktop.customUpdater.inspectRepo")(function* (
    id: DesktopCustomUpdateRepoId,
    directory: string | null,
    fetchFirst: boolean,
  ): Effect.fn.Return<DesktopCustomUpdateRepoStatus> {
    if (!directory) {
      return {
        ...emptyRepoStatus(id),
        error:
          id === "t3code"
            ? "T3 Code source repository not found."
            : "dsh-pet source repository not found.",
      };
    }

    if (fetchFirst) {
      const fetchOutcome = yield* runExec({
        command: "git",
        args: ["fetch", "origin", "main"],
        cwd: directory,
        streamLog: true,
      }).pipe(
        Effect.map((res) =>
          res.code === 0 ? null : (res.stderr || res.stdout).trim() || "git fetch failed",
        ),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
      if (fetchOutcome !== null) {
        return {
          ...emptyRepoStatus(id),
          directory,
          error: fetchOutcome,
        };
      }
    }

    const inspectEffect = Effect.gen(function* () {
      const branchRes = yield* runExecChecked({
        command: "git",
        args: ["rev-parse", "--abbrev-ref", "HEAD"],
        cwd: directory,
        label: "git branch",
      });
      const headRes = yield* runExecChecked({
        command: "git",
        args: ["rev-parse", "--short", "HEAD"],
        cwd: directory,
        label: "git HEAD",
      });
      const upstreamRes = yield* runExecChecked({
        command: "git",
        args: ["rev-parse", "--short", "origin/main"],
        cwd: directory,
        label: "git origin/main",
      });
      const countRes = yield* runExecChecked({
        command: "git",
        args: ["rev-list", "--left-right", "--count", "origin/main...HEAD"],
        cwd: directory,
        label: "git rev-list",
      });
      const statusRes = yield* runExecChecked({
        command: "git",
        args: ["status", "--porcelain"],
        cwd: directory,
        label: "git status",
      });
      const logRes = yield* runExecChecked({
        command: "git",
        args: ["log", "--format=%h%x09%s", "-n", "20", "HEAD..origin/main"],
        cwd: directory,
        label: "git log",
      });

      const { behind, ahead } = parseAheadBehind(countRes.stdout);
      const branch = branchRes.stdout.trim() || null;
      return {
        id,
        directory,
        branch,
        upstreamRef: "origin/main",
        headSha: headRes.stdout.trim() || null,
        upstreamSha: upstreamRes.stdout.trim() || null,
        behindCount: behind,
        aheadCount: ahead,
        dirty: statusRes.stdout.trim().length > 0,
        commits: parseCommitSummaries(logRes.stdout),
        error: null,
      } satisfies DesktopCustomUpdateRepoStatus;
    });

    return yield* inspectEffect.pipe(
      Effect.catch((error) =>
        Effect.succeed<DesktopCustomUpdateRepoStatus>({
          ...emptyRepoStatus(id),
          directory,
          error: error.message,
        }),
      ),
    );
  });

  const rebaseOntoOriginMain = Effect.fn("desktop.customUpdater.rebaseOntoOriginMain")(function* (
    directory: string,
    id: DesktopCustomUpdateRepoId,
  ) {
    yield* updateState({
      phase: "rebasing",
      activeTarget: id,
      stepMessage: `Syncing ${id} with origin/main...`,
    });

    yield* runExecChecked({
      command: "git",
      args: ["fetch", "origin", "main"],
      cwd: directory,
      label: `git fetch (${id})`,
      streamLog: true,
    });

    const statusRes = yield* runExecChecked({
      command: "git",
      args: ["status", "--porcelain"],
      cwd: directory,
      label: `git status (${id})`,
    });
    if (statusRes.stdout.trim().length > 0) {
      return yield* Effect.fail(
        new CustomUpdateStepError(
          `${id} has uncommitted local changes. Commit or stash them before updating.`,
          "dirty",
        ),
      );
    }

    const branchRes = yield* runExecChecked({
      command: "git",
      args: ["rev-parse", "--abbrev-ref", "HEAD"],
      cwd: directory,
      label: `git branch (${id})`,
    });
    const branch = branchRes.stdout.trim();
    if (!branch || branch === "HEAD") {
      return yield* Effect.fail(
        new CustomUpdateStepError(
          `${id} is on a detached HEAD. Checkout custom/main before updating.`,
          "command",
        ),
      );
    }

    const countBefore = parseAheadBehind(
      (yield* runExecChecked({
        command: "git",
        args: ["rev-list", "--left-right", "--count", "origin/main...HEAD"],
        cwd: directory,
        label: `git rev-list (${id})`,
      })).stdout,
    );

    if (branch !== "main") {
      yield* runExecChecked({
        command: "git",
        args: ["branch", "-f", "main", "origin/main"],
        cwd: directory,
        label: `git update local main (${id})`,
      });
    }

    if (countBefore.behind === 0) {
      return { rebased: false, oldHead: "", newHead: "" };
    }

    const oldHead = (yield* runExecChecked({
      command: "git",
      args: ["rev-parse", "HEAD"],
      cwd: directory,
      label: `git rev-parse old HEAD (${id})`,
    })).stdout.trim();

    const abortAndFailConflict = Effect.fn("abortAndFailConflict")(function* (
      conflictFiles: ReadonlyArray<string>,
    ) {
      yield* runExec({
        command: "git",
        args: ["rebase", "--abort"],
        cwd: directory,
        envOverrides: GIT_NON_INTERACTIVE_ENV,
        streamLog: true,
      });
      return yield* Effect.fail(
        new CustomUpdateStepError(
          conflictFiles.length > 0
            ? `Rebase conflict in ${conflictFiles.join(", ")} (safely aborted).`
            : "Rebase conflicted with upstream changes (safely aborted).",
          "conflict",
          conflictFiles,
        ),
      );
    });

    appendLog(`\n$ git rebase origin/main (${id})\n`);
    let rebaseResult = yield* runExec({
      command: "git",
      args: ["rebase", "origin/main"],
      cwd: directory,
      envOverrides: GIT_NON_INTERACTIVE_ENV,
      streamLog: true,
    });

    for (let round = 0; rebaseResult.code !== 0; round++) {
      const conflictsRes = yield* runExec({
        command: "git",
        args: ["-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=U"],
        cwd: directory,
      });
      const conflictFiles = parseConflictFiles(conflictsRes.stdout);

      if (
        id !== "t3code" ||
        conflictFiles.length === 0 ||
        !conflictFiles.every(isAutoMergeableI18nCatalogPath) ||
        round >= MAX_REBASE_AUTO_MERGE_ROUNDS
      ) {
        return yield* abortAndFailConflict(conflictFiles);
      }

      for (const file of conflictFiles) {
        const baseRes = yield* runExec({
          command: "git",
          args: ["show", `:1:${file}`],
          cwd: directory,
        });
        const ontoRes = yield* runExec({
          command: "git",
          args: ["show", `:2:${file}`],
          cwd: directory,
        });
        const theirsRes = yield* runExec({
          command: "git",
          args: ["show", `:3:${file}`],
          cwd: directory,
        });
        if (baseRes.code !== 0 || ontoRes.code !== 0 || theirsRes.code !== 0) {
          return yield* abortAndFailConflict(conflictFiles);
        }

        const merged = mergeThreeWayJsonCatalog({
          base: baseRes.stdout,
          onto: ontoRes.stdout,
          theirs: theirsRes.stdout,
        });
        if (merged === null) {
          return yield* abortAndFailConflict(conflictFiles);
        }

        const targetPath = path.join(directory, ...file.split("/"));
        if (!writeFileSafe(targetPath, merged)) {
          return yield* abortAndFailConflict(conflictFiles);
        }

        const addRes = yield* runExec({
          command: "git",
          args: ["add", "--", file],
          cwd: directory,
        });
        if (addRes.code !== 0) {
          return yield* abortAndFailConflict(conflictFiles);
        }
      }

      appendLog(
        `\nAuto-merged ${conflictFiles.length} i18n catalog conflict(s); continuing rebase...\n`,
      );
      rebaseResult = yield* runExec({
        command: "git",
        args: ["rebase", "--continue"],
        cwd: directory,
        envOverrides: GIT_NON_INTERACTIVE_ENV,
        streamLog: true,
      });
    }

    const newHead = (yield* runExecChecked({
      command: "git",
      args: ["rev-parse", "HEAD"],
      cwd: directory,
      label: `git rev-parse new HEAD (${id})`,
    })).stdout.trim();

    return { rebased: true, oldHead, newHead };
  });

  const buildCommandEnv = (t3RepoDir?: string): Readonly<Record<string, string | undefined>> => {
    const isWin = environment.platform === "win32";
    const pathSep = isWin ? ";" : ":";
    const localAppData =
      getEnvIgnoreCase(hostEnv, "LOCALAPPDATA")?.trim() ||
      path.join(environment.homeDirectory, "AppData", "Local");
    const cleanTemp = isWin ? path.join(localAppData, "Temp") : getEnvIgnoreCase(hostEnv, "TMPDIR");
    const extraBins: string[] = [];
    if (t3RepoDir) {
      extraBins.push(
        path.join(t3RepoDir, "node_modules", ".bin"),
        path.join(t3RepoDir, "apps", "desktop", "node_modules", ".bin"),
      );
    }
    if (isWin) {
      extraBins.push(...discoverPnpmBinDirs(hostEnv, environment.homeDirectory, path.join));
    }
    const existingPath =
      getEnvIgnoreCase(hostEnv, "PATH") ?? getEnvIgnoreCase(process.env, "PATH") ?? "";
    const nextPath = [...extraBins, existingPath].filter(Boolean).join(pathSep);
    return {
      PATH: nextPath,
      ...(cleanTemp ? { TEMP: cleanTemp, TMP: cleanTemp } : {}),
      T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true",
    };
  };

  const didPathsChange = Effect.fn("desktop.customUpdater.didPathsChange")(function* (
    directory: string,
    oldHead: string,
    newHead: string,
    prefixes: ReadonlyArray<string>,
  ) {
    if (!oldHead || !newHead || oldHead === newHead) return false;
    const diffRes = yield* runExec({
      command: "git",
      args: ["diff", "--name-only", `${oldHead}..${newHead}`, "--", ...prefixes],
      cwd: directory,
    });
    return diffRes.code === 0 && diffRes.stdout.trim().length > 0;
  });

  const refreshState = Effect.fn("desktop.customUpdater.refreshState")(function* (
    fetchFirst: boolean,
  ) {
    const dirs = yield* resolveDirectories;
    const t3Status = yield* inspectRepo("t3code", dirs.resolvedT3CodeDirectory, fetchFirst);
    const dshPetStatus = yield* inspectRepo("dsh-pet", dirs.resolvedDshPetDirectory, fetchFirst);
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* updateState({
      ...dirs,
      repos: {
        t3code: t3Status,
        "dsh-pet": dshPetStatus,
      },
      ...(fetchFirst ? { lastCheckedAt: checkedAt } : {}),
    });
  });

  const runExclusiveOperation = (
    effect: Effect.Effect<DesktopCustomUpdateState>,
  ): Effect.Effect<DesktopCustomUpdateState> =>
    Effect.suspend(() => {
      if (operationInFlight) {
        return Effect.succeed(currentState);
      }
      return operationMutex.withPermits(1)(
        Effect.suspend(() => {
          if (operationInFlight) {
            return Effect.succeed(currentState);
          }
          operationInFlight = true;
          return effect.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                operationInFlight = false;
              }),
            ),
          );
        }),
      );
    });

  const handleOperationFailure = Effect.fn("desktop.customUpdater.handleOperationFailure")(
    function* (
      error: CustomUpdateStepError,
      dirs: {
        readonly configuredT3CodeDirectory: string | null;
        readonly resolvedT3CodeDirectory: string | null;
        readonly resolvedDshPetDirectory: string | null;
        readonly builtInstallerPath: string | null;
      },
    ) {
      const phase: DesktopCustomUpdatePhase = error.kind === "conflict" ? "conflict" : "error";
      yield* logCustomUpdateWarning("custom update failed", {
        phase,
        message: error.message,
        conflictFiles: error.conflictFiles,
      });
      return yield* updateState({
        ...dirs,
        phase,
        activeTarget: null,
        stepMessage: error.message,
        conflictFiles: error.conflictFiles,
        error: error.message,
      });
    },
  );

  const getState = Effect.suspend(() => {
    if (operationInFlight) {
      return Effect.succeed(currentState);
    }
    return operationMutex.withPermits(1)(
      Effect.suspend(() =>
        operationInFlight ? Effect.succeed(currentState) : refreshState(false),
      ),
    );
  });

  const setDirectory = (directory: string | null) =>
    runExclusiveOperation(
      Effect.gen(function* () {
        yield* appSettings.setCustomForkDirectory(directory).pipe(Effect.ignore);
        return yield* refreshState(false);
      }),
    );

  const check = runExclusiveOperation(
    Effect.gen(function* () {
      const dirs = yield* resolveDirectories;
      yield* updateState({
        ...dirs,
        phase: "checking",
        activeTarget: null,
        stepMessage: "Checking upstream repositories...",
        logTail: "",
        conflictFiles: [],
        error: null,
      });
      const updated = yield* refreshState(true);
      const repoErr = updated.repos.t3code.error ?? updated.repos["dsh-pet"].error;
      return yield* updateState({
        phase: repoErr ? "error" : "idle",
        activeTarget: null,
        stepMessage: repoErr ? repoErr : "Upstream status refreshed.",
        error: repoErr,
      });
    }),
  );

  const updateDshPet = runExclusiveOperation(
    Effect.gen(function* () {
      const dirs = yield* resolveDirectories;
      if (!dirs.resolvedDshPetDirectory) {
        return yield* updateState({
          ...dirs,
          phase: "error",
          activeTarget: "dsh-pet",
          error: "dsh-pet repository was not found.",
          stepMessage: "dsh-pet repository was not found.",
        });
      }

      const repoDir = dirs.resolvedDshPetDirectory;
      const pkgDir = existsSafe(path.join(repoDir, "dsh-pet", "package.json"))
        ? path.join(repoDir, "dsh-pet")
        : repoDir;

      yield* updateState({
        ...dirs,
        phase: "rebasing",
        activeTarget: "dsh-pet",
        stepMessage: "Updating dsh-pet from upstream...",
        logTail: "",
        conflictFiles: [],
        error: null,
      });

      const task = Effect.gen(function* () {
        const rebaseResult = yield* rebaseOntoOriginMain(repoDir, "dsh-pet");
        const isWin = environment.platform === "win32";
        const npmCmd = isWin ? "npm.cmd" : "npm";
        const cmdEnv = buildCommandEnv(dirs.resolvedT3CodeDirectory ?? undefined);

        if (
          rebaseResult.rebased &&
          (yield* didPathsChange(repoDir, rebaseResult.oldHead, rebaseResult.newHead, [
            "dsh-pet/package.json",
            "dsh-pet/pnpm-lock.yaml",
          ]))
        ) {
          yield* updateState({
            phase: "building",
            activeTarget: "dsh-pet",
            stepMessage: "Installing updated dsh-pet dependencies...",
          });
          yield* runExecChecked({
            command: npmCmd,
            args: ["install", "--no-package-lock"],
            cwd: pkgDir,
            label: "npm install (dsh-pet)",
            envOverrides: cmdEnv,
            shell: isWin,
            streamLog: true,
          });
          removeFileSafe(path.join(pkgDir, "package-lock.json"));
        }

        yield* updateState({
          phase: "building",
          activeTarget: "dsh-pet",
          stepMessage: "Building dsh-pet...",
        });
        yield* runExecChecked({
          command: npmCmd,
          args: ["run", "build"],
          cwd: pkgDir,
          label: "npm run build (dsh-pet)",
          envOverrides: cmdEnv,
          shell: isWin,
          streamLog: true,
        });

        yield* updateState({
          phase: "launching",
          activeTarget: "dsh-pet",
          stepMessage: "Restarting dsh-pet...",
        });
        const petState = yield* petManager.getState;
        if (petState.enabled) {
          yield* petManager.restart;
        }

        const refreshed = yield* refreshState(false);
        return yield* updateState({
          ...refreshed,
          phase: "done",
          activeTarget: null,
          stepMessage: "dsh-pet updated and rebuilt.",
          conflictFiles: [],
          error: null,
        });
      });

      return yield* task.pipe(Effect.catch((error) => handleOperationFailure(error, dirs)));
    }),
  );

  const updateT3Code = (input?: DesktopCustomUpdateRunT3CodeInput) =>
    runExclusiveOperation(
      Effect.gen(function* () {
        const dirs = yield* resolveDirectories;
        if (!dirs.resolvedT3CodeDirectory) {
          return yield* updateState({
            ...dirs,
            phase: "error",
            activeTarget: "t3code",
            error: "T3 Code source repository not found. Choose your local t3code folder first.",
            stepMessage: "T3 Code source repository not found.",
          });
        }
        if (environment.platform !== "win32") {
          return yield* updateState({
            ...dirs,
            phase: "error",
            activeTarget: "t3code",
            error: "One-click local NSIS packaging is currently supported on Windows only.",
            stepMessage: "Unsupported platform for NSIS rebuild.",
          });
        }

        const repoDir = dirs.resolvedT3CodeDirectory;
        const cmdEnv = buildCommandEnv(repoDir);
        const vpBin = path.join(repoDir, "node_modules", ".bin", "vp.cmd");

        yield* updateState({
          ...dirs,
          phase: "rebasing",
          activeTarget: "t3code",
          stepMessage: "Syncing T3 Code with origin/main...",
          logTail: "",
          conflictFiles: [],
          error: null,
        });

        const task = Effect.gen(function* () {
          const rebaseResult = yield* rebaseOntoOriginMain(repoDir, "t3code");

          if (
            rebaseResult.rebased &&
            (yield* didPathsChange(repoDir, rebaseResult.oldHead, rebaseResult.newHead, [
              "package.json",
              "pnpm-lock.yaml",
              "pnpm-workspace.yaml",
              "apps/desktop/package.json",
              "apps/web/package.json",
              "packages/",
            ]))
          ) {
            yield* updateState({
              phase: "verifying",
              activeTarget: "t3code",
              stepMessage: "Installing updated workspace dependencies...",
            });
            yield* runExecChecked({
              command: "pnpm.cmd",
              args: [
                "install",
                "--frozen-lockfile",
                "--reporter=append-only",
                "--config.confirmModulesPurge=false",
              ],
              cwd: repoDir,
              label: "pnpm install",
              envOverrides: {
                ...cmdEnv,
                CI: "true",
              },
              shell: true,
              streamLog: true,
            });
          }

          const backfillMissingCustomLocaleKeys = Effect.fn(
            "desktop.customUpdater.backfillMissingCustomLocaleKeys",
          )(function* (rootDir: string) {
            const changedRelPaths: string[] = [];
            for (const appRel of ["apps/web", "apps/desktop"] as const) {
              const appDir = path.join(rootDir, ...appRel.split("/"));
              const configRaw = readFileSafe(path.join(appDir, "gt.config.json"));
              const config = configRaw ? parseGtConfigSafe(configRaw) : null;
              if (!config) continue;

              const sourceRel = config.outputTemplate.replace("[locale]", config.defaultLocale);
              const sourceRaw = readFileSafe(path.join(appDir, ...sourceRel.split("/")));
              if (sourceRaw === null) continue;

              for (const locale of config.locales) {
                const localeRel = config.outputTemplate.replace("[locale]", locale);
                const localePath = path.join(appDir, ...localeRel.split("/"));
                const localeRaw = readFileSafe(localePath);
                if (localeRaw === null) continue;

                const backfilled = backfillMissingLocaleCatalogKeys({
                  source: sourceRaw,
                  locale: localeRaw,
                });
                if (!backfilled || backfilled.addedKeys.length === 0) continue;

                if (!writeFileSafe(localePath, backfilled.content)) {
                  return yield* Effect.fail(
                    new CustomUpdateStepError(
                      `Failed to write backfilled i18n catalog ${appRel}/${localeRel}.`,
                      "command",
                    ),
                  );
                }
                changedRelPaths.push(`${appRel}/${localeRel}`.replaceAll("\\", "/"));
                appendLog(
                  `Backfilled ${backfilled.addedKeys.length} missing custom key(s) into ${appRel}/${localeRel}.\n`,
                );
              }
            }

            if (changedRelPaths.length > 0) {
              yield* runExecChecked({
                command: "git",
                args: ["add", "--", ...changedRelPaths],
                cwd: rootDir,
                label: "git add (i18n backfill)",
              });
              yield* runExecChecked({
                command: "git",
                args: [
                  "commit",
                  "--no-verify",
                  "-m",
                  "chore(i18n): backfill missing custom locale keys",
                ],
                cwd: rootDir,
                label: "git commit (i18n backfill)",
                envOverrides: GIT_NON_INTERACTIVE_ENV,
                streamLog: true,
              });
            }
          });

          const verifyDesktopI18nCatalogs = Effect.fn(
            "desktop.customUpdater.verifyDesktopI18nCatalogs",
          )(function* (
            rootDir: string,
            envOverrides: Readonly<Record<string, string | undefined>>,
          ) {
            const targets: ReadonlyArray<{
              readonly app: string;
              readonly args: ReadonlyArray<string>;
            }> = [
              { app: "apps/web", args: ["node_modules/gt/bin/main.js", "generate"] },
              { app: "apps/desktop", args: ["scripts/i18n-generate.mjs"] },
            ];
            const problems: string[] = [];

            for (const target of targets) {
              const appDir = path.join(rootDir, ...target.app.split("/"));
              const configRaw = readFileSafe(path.join(appDir, "gt.config.json"));
              const config = configRaw ? parseGtConfigSafe(configRaw) : null;
              if (!config) {
                problems.push(`${target.app}: unable to parse gt.config.json`);
                continue;
              }

              const sourceRel = config.outputTemplate.replace("[locale]", config.defaultLocale);
              const sourceRaw = readFileSafe(path.join(appDir, ...sourceRel.split("/")));
              const sourceObj = sourceRaw ? parseJsonRecordSafe(sourceRaw) : null;
              if (sourceRaw === null || !sourceObj) {
                problems.push(`${target.app}: unable to read ${sourceRel}`);
                continue;
              }

              const tmpDir = mkdtempSafe(path.join(NodeOS.tmpdir(), "t3code-i18n-check-"));
              if (!tmpDir) {
                problems.push(`${target.app}: failed to create temporary directory`);
                continue;
              }

              const runCheck = Effect.gen(function* () {
                const tmpConfigPath = path.join(tmpDir, "gt.config.json");
                const tmpOutput = `${tmpDir.replaceAll("\\", "/")}/[locale].json`;
                const tmpConfigText = stringifyTmpGtConfigSafe(config.rawConfig, tmpOutput);
                if (tmpConfigText === null || !writeFileSafe(tmpConfigPath, tmpConfigText)) {
                  problems.push(`${target.app}: failed to write temporary gt config`);
                  return;
                }

                const gtRes = yield* runExec({
                  command: "node",
                  args: [...target.args, "--config", tmpConfigPath],
                  cwd: appDir,
                  envOverrides,
                });
                if (gtRes.code !== 0) {
                  const detail = (gtRes.stderr || gtRes.stdout).trim();
                  problems.push(`${target.app}: gt generate failed (${detail})`);
                  return;
                }

                const generatedRaw = readFileSafe(
                  path.join(tmpDir, `${config.defaultLocale}.json`),
                );
                const generatedObj = generatedRaw ? parseJsonRecordSafe(generatedRaw) : null;
                if (!generatedObj) {
                  problems.push(
                    `${target.app}: failed to read generated ${config.defaultLocale}.json`,
                  );
                  return;
                }

                problems.push(
                  ...findGeneratedSourceProblems(
                    sourceObj,
                    generatedObj,
                    target.app,
                    config.defaultLocale,
                  ),
                );
              }).pipe(Effect.ensuring(Effect.sync(() => rmDirSafe(tmpDir))));

              yield* runCheck;

              for (const locale of config.locales) {
                const localeRel = config.outputTemplate.replace("[locale]", locale);
                const localeRaw = readFileSafe(path.join(appDir, ...localeRel.split("/")));
                if (localeRaw === null) {
                  problems.push(`${target.app}: missing locale catalog ${locale}.json`);
                  continue;
                }
                const diff = compareLocaleCatalogToSource({ source: sourceRaw, locale: localeRaw });
                if (!diff) {
                  problems.push(`${target.app}: ${locale}.json is invalid JSON`);
                  continue;
                }
                for (const key of diff.missing) {
                  problems.push(`${target.app}: ${locale}.json is missing ${key}`);
                }
                for (const key of diff.extra) {
                  problems.push(`${target.app}: ${locale}.json has extra key ${key}`);
                }
              }
            }

            if (problems.length > 0) {
              const preview = problems.slice(0, 10).join(" | ");
              const extraCount = problems.length > 10 ? ` (+${problems.length - 10} more)` : "";
              return yield* Effect.fail(
                new CustomUpdateStepError(`i18n-check: ${preview}${extraCount}`, "command"),
              );
            }
            appendLog("i18n catalogs match the source in apps/web, apps/desktop.\n");
          });

          yield* updateState({
            phase: "verifying",
            activeTarget: "t3code",
            stepMessage: "Verifying i18n and TypeScript across packages...",
          });
          yield* backfillMissingCustomLocaleKeys(repoDir);
          yield* verifyDesktopI18nCatalogs(repoDir, cmdEnv);
          for (const targetPkg of [
            "@t3tools/contracts#typecheck",
            "@t3tools/desktop#typecheck",
            "@t3tools/web#typecheck",
          ]) {
            yield* runExecChecked({
              command: vpBin,
              args: ["run", targetPkg],
              cwd: repoDir,
              label: `typecheck ${targetPkg}`,
              envOverrides: cmdEnv,
              shell: true,
              streamLog: true,
            });
          }

          yield* updateState({
            phase: "building",
            activeTarget: "t3code",
            stepMessage: "Building T3 Code desktop & web bundle...",
          });
          yield* runExecChecked({
            command: vpBin,
            args: ["run", "build:desktop"],
            cwd: repoDir,
            label: "vp run build:desktop",
            envOverrides: cmdEnv,
            shell: true,
            streamLog: true,
          });

          yield* updateState({
            phase: "packaging",
            activeTarget: "t3code",
            stepMessage: "Packaging Windows NSIS installer...",
          });
          const retryHook = path.join(repoDir, "scripts", "retry-ebusy-fs.cjs");
          const existingNodeOptions = getEnvIgnoreCase(hostEnv, "NODE_OPTIONS")?.trim() ?? "";
          const quotedRetryHook = /\s/.test(retryHook) ? `"${retryHook}"` : retryHook;
          const nextNodeOptions = existsSafe(retryHook)
            ? [existingNodeOptions, `--require=${quotedRetryHook}`].filter(Boolean).join(" ")
            : existingNodeOptions || undefined;
          yield* runExecChecked({
            command: "node",
            args: [
              "scripts/build-desktop-artifact.ts",
              "--platform",
              "win",
              "--target",
              "nsis",
              "--arch",
              "x64",
              "--skip-build",
              "--verbose",
            ],
            cwd: repoDir,
            label: "build-desktop-artifact",
            envOverrides: {
              ...cmdEnv,
              ...(nextNodeOptions ? { NODE_OPTIONS: nextNodeOptions } : {}),
            },
            streamLog: true,
          });

          const releaseDir = path.join(repoDir, "release");
          const installerPath = resolveLatestWindowsInstaller(
            releaseDir,
            listReleaseEntriesSafe(releaseDir, path.join),
            path.join,
          );
          if (!installerPath) {
            return yield* Effect.fail(
              new CustomUpdateStepError(
                `Installer packaging finished, but no installer was found in ${releaseDir}.`,
                "command",
              ),
            );
          }

          let launched = false;
          if (input?.launchInstaller !== false) {
            yield* updateState({
              phase: "launching",
              activeTarget: "t3code",
              builtInstallerPath: installerPath,
              stepMessage: "Launching updated Windows installer...",
            });
            launched = spawnDetachedInstaller(installerPath, releaseDir);
          }

          const refreshed = yield* refreshState(false);
          yield* logCustomUpdateInfo("custom t3code build complete", {
            installerPath,
            launched,
          });
          return yield* updateState({
            ...refreshed,
            builtInstallerPath: installerPath,
            phase: "done",
            activeTarget: null,
            stepMessage: launched
              ? "Installer launched. Follow the setup prompt to complete the update."
              : `Installer built: ${installerPath}`,
            conflictFiles: [],
            error: null,
          });
        });

        return yield* task.pipe(Effect.catch((error) => handleOperationFailure(error, dirs)));
      }),
    );

  const launchInstaller = Effect.gen(function* () {
    const dirs = yield* resolveDirectories;
    const installerPath = currentState.builtInstallerPath ?? dirs.builtInstallerPath;
    if (!installerPath || !existsSafe(installerPath)) return false;
    return spawnDetachedInstaller(installerPath, path.dirname(installerPath));
  });

  return DesktopCustomUpdater.of({
    getState,
    setDirectory,
    check,
    updateDshPet,
    updateT3Code,
    launchInstaller,
  });
});

export const layer = Layer.effect(DesktopCustomUpdater, make);
