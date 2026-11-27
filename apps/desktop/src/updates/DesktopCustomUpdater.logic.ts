import type { DesktopCustomUpdateCommitSummary } from "@t3tools/contracts";

export const CUSTOM_UPDATE_LOG_MAX_CHARS = 12_000;
export const CUSTOM_UPDATE_MAX_COMMITS = 20;

export function buildT3CodeRepoCandidates(input: {
  readonly configuredDirectory: string | null;
  readonly envDirectory?: string | null;
  readonly configuredPetDirectory?: string | null;
  readonly resolvedPetDirectory?: string | null;
  readonly rootDir: string;
  readonly homeDirectory: string;
  readonly joinPath: (...segments: string[]) => string;
  readonly dirnamePath: (value: string) => string;
}): ReadonlyArray<string> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string | null | undefined) => {
    const trimmed = candidate?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    candidates.push(trimmed);
  };

  add(input.configuredDirectory);
  add(input.envDirectory);
  add(input.rootDir);

  for (const petDir of [input.configuredPetDirectory, input.resolvedPetDirectory]) {
    const trimmed = petDir?.trim();
    if (!trimmed) continue;
    const parent = input.dirnamePath(trimmed);
    const grandParent = input.dirnamePath(parent);
    add(input.joinPath(parent, "t3code"));
    add(input.joinPath(grandParent, "t3code"));
  }

  add(input.joinPath(input.dirnamePath(input.rootDir), "t3code"));
  add(input.joinPath(input.homeDirectory, "t3code"));
  add(input.joinPath(input.homeDirectory, "T3code", "t3code"));

  return candidates;
}

export function buildDshPetRepoCandidates(input: {
  readonly configuredPetDirectory: string | null;
  readonly envPetDirectory?: string | null;
  readonly resolvedT3CodeDirectory?: string | null;
  readonly rootDir: string;
  readonly homeDirectory: string;
  readonly joinPath: (...segments: string[]) => string;
  readonly dirnamePath: (value: string) => string;
}): ReadonlyArray<string> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addWithParent = (candidate: string | null | undefined) => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    for (const option of [trimmed, input.dirnamePath(trimmed)]) {
      if (option && !seen.has(option)) {
        seen.add(option);
        candidates.push(option);
      }
    }
  };
  const add = (candidate: string | null | undefined) => {
    const trimmed = candidate?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    candidates.push(trimmed);
  };

  addWithParent(input.configuredPetDirectory);
  addWithParent(input.envPetDirectory);
  if (input.resolvedT3CodeDirectory?.trim()) {
    add(input.joinPath(input.dirnamePath(input.resolvedT3CodeDirectory.trim()), "dsh-pet"));
  }
  add(input.joinPath(input.dirnamePath(input.rootDir), "dsh-pet"));
  add(input.joinPath(input.homeDirectory, ".t3", "dsh-pet"));
  add(input.joinPath(input.homeDirectory, "dsh-pet"));
  add(input.joinPath(input.homeDirectory, "T3code", "dsh-pet"));

  return candidates;
}

export function parseAheadBehind(raw: string): { readonly behind: number; readonly ahead: number } {
  const parts = raw.trim().split(/\s+/);
  if (parts.length < 2) return { behind: 0, ahead: 0 };
  const behind = Number.parseInt(parts[0] ?? "", 10);
  const ahead = Number.parseInt(parts[1] ?? "", 10);
  return {
    behind: Number.isFinite(behind) && behind >= 0 ? behind : 0,
    ahead: Number.isFinite(ahead) && ahead >= 0 ? ahead : 0,
  };
}

export function parseCommitSummaries(
  raw: string,
  limit = CUSTOM_UPDATE_MAX_COMMITS,
): ReadonlyArray<DesktopCustomUpdateCommitSummary> {
  const commits: DesktopCustomUpdateCommitSummary[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const tabIndex = trimmed.indexOf("\t");
    if (tabIndex <= 0) continue;
    const sha = trimmed.slice(0, tabIndex).trim();
    const subject = trimmed.slice(tabIndex + 1).trim();
    if (!sha || !subject) continue;
    commits.push({ sha, subject });
    if (commits.length >= limit) break;
  }
  return commits;
}

export function parseConflictFiles(raw: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const files: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    files.push(trimmed);
  }
  return files;
}

export function appendUpdateLogTail(
  current: string,
  chunk: string,
  maxChars = CUSTOM_UPDATE_LOG_MAX_CHARS,
): string {
  const normalized = chunk.replace(/\r\n/g, "\n");
  const combined = `${current}${normalized}`;
  if (combined.length <= maxChars) return combined;
  const sliced = combined.slice(combined.length - maxChars);
  const firstNewline = sliced.indexOf("\n");
  if (firstNewline >= 0 && firstNewline < 240 && sliced.length - firstNewline > maxChars / 2) {
    return sliced.slice(firstNewline + 1);
  }
  return sliced;
}

export function resolveLatestWindowsInstaller(
  releaseDir: string,
  entries: ReadonlyArray<{ readonly name: string; readonly mtimeMs: number }>,
  joinPath: (...segments: string[]) => string,
): string | null {
  const installers = entries
    .filter(
      (entry) =>
        /^T3-Code-.*-x64\.exe$/i.test(entry.name) && !/\.__uninstaller\.exe$/i.test(entry.name),
    )
    .toSorted((left, right) => right.mtimeMs - left.mtimeMs);
  const latest = installers[0];
  return latest ? joinPath(releaseDir, latest.name) : null;
}

export function getEnvIgnoreCase(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const upperKey = key.toUpperCase();
  for (const [entryKey, entryValue] of Object.entries(env)) {
    if (entryKey.toUpperCase() === upperKey) {
      return entryValue;
    }
  }
  return undefined;
}

export function mergeEnvOverrides(
  baseEnv: Readonly<Record<string, string | undefined>>,
  overrides?: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...baseEnv };
  delete merged.ELECTRON_RUN_AS_NODE;
  if (!overrides) return merged;

  for (const [overrideKey, overrideValue] of Object.entries(overrides)) {
    const upperOverrideKey = overrideKey.toUpperCase();
    for (const existingKey of Object.keys(merged)) {
      if (existingKey.toUpperCase() === upperOverrideKey) {
        delete merged[existingKey];
      }
    }
    if (overrideValue !== undefined) {
      merged[overrideKey] = overrideValue;
    }
  }
  return merged;
}
