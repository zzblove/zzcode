import type { DesktopCustomUpdateCommitSummary } from "@t3tools/contracts";

const CUSTOM_UPDATE_LOG_MAX_CHARS = 12_000;
const CUSTOM_UPDATE_MAX_COMMITS = 20;
const AUTO_MERGE_I18N_CATALOG_PATH_RE =
  /^apps\/(?:web|desktop|mobile)\/src\/i18n\/translations\/[^/]+\.json$/;

function parsePlainJsonObject(raw: string): Record<string, unknown> | null {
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

function jsonValueEquals(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Return true if `filePath` is a generated GT translation catalog JSON under
 * `apps/{web,desktop,mobile}/src/i18n/translations/*.json`.
 */
export function isAutoMergeableI18nCatalogPath(filePath: string): boolean {
  const normalized = filePath.trim().replaceAll("\\", "/");
  return AUTO_MERGE_I18N_CATALOG_PATH_RE.test(normalized);
}

/**
 * Perform a key-level 3-way merge of a translation catalog JSON object.
 *
 * Preserves all upstream (`onto`) additions, edits, and deletions while applying
 * disjoint `base -> theirs` changes; returns `null` on conflicting key edits,
 * modify/delete conflicts, or invalid JSON objects.
 */
export function mergeThreeWayJsonCatalog(input: {
  readonly base: string;
  readonly onto: string;
  readonly theirs: string;
}): string | null {
  const base = parsePlainJsonObject(input.base);
  const onto = parsePlainJsonObject(input.onto);
  const theirs = parsePlainJsonObject(input.theirs);
  if (!base || !onto || !theirs) {
    return null;
  }

  const result: Record<string, unknown> = { ...onto };

  for (const [key, theirsValue] of Object.entries(theirs)) {
    if (!Object.hasOwn(base, key)) {
      if (Object.hasOwn(onto, key) && !jsonValueEquals(onto[key], theirsValue)) {
        return null;
      }
      result[key] = theirsValue;
      continue;
    }

    if (!jsonValueEquals(base[key], theirsValue)) {
      if (!Object.hasOwn(onto, key)) {
        return null;
      }
      if (!jsonValueEquals(onto[key], base[key]) && !jsonValueEquals(onto[key], theirsValue)) {
        return null;
      }
      result[key] = theirsValue;
    }
  }

  for (const key of Object.keys(base)) {
    if (!Object.hasOwn(theirs, key)) {
      if (Object.hasOwn(onto, key) && !jsonValueEquals(onto[key], base[key])) {
        return null;
      }
      delete result[key];
    }
  }

  return `${JSON.stringify(result, null, 2)}\n`;
}

/**
 * Copy missing keys from `source` (English catalog) into `locale` without
 * modifying any existing translated keys.
 */
export function backfillMissingLocaleCatalogKeys(input: {
  readonly source: string;
  readonly locale: string;
}): { readonly content: string; readonly addedKeys: ReadonlyArray<string> } | null {
  const source = parsePlainJsonObject(input.source);
  const locale = parsePlainJsonObject(input.locale);
  if (!source || !locale) {
    return null;
  }

  const result: Record<string, unknown> = { ...locale };
  const addedKeys: string[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (!Object.hasOwn(result, key)) {
      result[key] = value;
      addedKeys.push(key);
    }
  }

  return {
    content: `${JSON.stringify(result, null, 2)}\n`,
    addedKeys,
  };
}

/**
 * Compare a locale catalog against the source (`en.json`) catalog and return
 * missing and extra keys.
 */
export function compareLocaleCatalogToSource(input: {
  readonly source: string;
  readonly locale: string;
}): { readonly missing: ReadonlyArray<string>; readonly extra: ReadonlyArray<string> } | null {
  const source = parsePlainJsonObject(input.source);
  const locale = parsePlainJsonObject(input.locale);
  if (!source || !locale) {
    return null;
  }

  const missing = Object.keys(source).filter((key) => !Object.hasOwn(locale, key));
  const extra = Object.keys(locale).filter((key) => !Object.hasOwn(source, key));
  return { missing, extra };
}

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
