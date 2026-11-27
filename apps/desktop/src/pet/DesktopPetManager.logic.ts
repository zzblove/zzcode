import { EnvironmentId, ThreadId } from "@t3tools/contracts";

export const DESKTOP_PET_SESSION_PREFIX = "t3:";
export const DESKTOP_PET_SESSION_SEPARATOR = "::";
export const DESKTOP_PET_SESSION_MAX_CHARS = 128;

export interface DesktopPetFocusTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface StandaloneRuntimeInfo {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
  readonly settingsUrl: string;
  readonly pluginRoot: string;
}

export function encodeDesktopPetSessionId(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string | null {
  const encoded = `${DESKTOP_PET_SESSION_PREFIX}${environmentId}${DESKTOP_PET_SESSION_SEPARATOR}${threadId}`;
  return encoded.length <= DESKTOP_PET_SESSION_MAX_CHARS ? encoded : null;
}

export function decodeDesktopPetSessionId(raw: string): DesktopPetFocusTarget | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(DESKTOP_PET_SESSION_PREFIX)) return null;
  const rest = trimmed.slice(DESKTOP_PET_SESSION_PREFIX.length);
  const sepIndex = rest.indexOf(DESKTOP_PET_SESSION_SEPARATOR);
  if (sepIndex <= 0) return null;
  const environmentId = rest.slice(0, sepIndex);
  const threadId = rest.slice(sepIndex + DESKTOP_PET_SESSION_SEPARATOR.length);
  if (environmentId.length === 0 || threadId.length === 0) return null;
  return {
    environmentId: EnvironmentId.make(environmentId),
    threadId: ThreadId.make(threadId),
  };
}

export function buildDesktopPetPackageCandidates(input: {
  readonly configuredDirectory: string | null;
  readonly envDirectory?: string | null;
  readonly resourcesPath: string;
  readonly rootDir: string;
  readonly baseDir: string;
  readonly homeDirectory: string;
  readonly dshHomeDirectory?: string | null;
  readonly joinPath: (...segments: string[]) => string;
  readonly dirnamePath: (value: string) => string;
}): ReadonlyArray<string> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addRoot = (dir: string | null | undefined) => {
    const trimmed = dir?.trim();
    if (!trimmed) return;
    for (const candidate of [trimmed, input.joinPath(trimmed, "dsh-pet")]) {
      if (!seen.has(candidate)) {
        seen.add(candidate);
        candidates.push(candidate);
      }
    }
  };

  addRoot(input.configuredDirectory);
  addRoot(input.envDirectory);
  addRoot(input.joinPath(input.resourcesPath, "dsh-pet"));
  addRoot(input.joinPath(input.dirnamePath(input.rootDir), "dsh-pet"));
  addRoot(input.joinPath(input.baseDir, "dsh-pet"));
  addRoot(input.joinPath(input.homeDirectory, ".t3", "dsh-pet"));
  if (input.dshHomeDirectory?.trim()) {
    addRoot(input.joinPath(input.dshHomeDirectory.trim(), "dsh-pet"));
  }
  addRoot(input.joinPath(input.homeDirectory, "dsh-pet"));

  return candidates;
}

export function parseStandaloneRuntimeJson(
  raw: string,
  expectedPid?: number,
): StandaloneRuntimeInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const candidate = parsed as Record<string, unknown>;
  const pid = candidate.pid;
  const port = candidate.port;
  const token = candidate.token;
  const settingsUrl = candidate.settingsUrl;
  const pluginRoot = candidate.pluginRoot;

  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  if (expectedPid !== undefined && pid !== expectedPid) return null;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return null;
  }
  if (typeof token !== "string" || token.trim().length === 0) return null;
  if (typeof settingsUrl !== "string" || settingsUrl.trim().length === 0) return null;
  if (typeof pluginRoot !== "string" || pluginRoot.trim().length === 0) return null;

  return {
    pid,
    port,
    token,
    settingsUrl,
    pluginRoot,
  };
}

export function extractNewFocusSession(
  statePayload: unknown,
  lastCounter: number,
): { readonly nextCounter: number; readonly target: DesktopPetFocusTarget | null } {
  if (!statePayload || typeof statePayload !== "object" || Array.isArray(statePayload)) {
    return { nextCounter: lastCounter, target: null };
  }
  const sections = (statePayload as { sections?: unknown }).sections;
  if (!sections || typeof sections !== "object" || Array.isArray(sections)) {
    return { nextCounter: lastCounter, target: null };
  }
  const focusLeaf = (sections as { focusSession?: unknown }).focusSession;
  if (!focusLeaf || typeof focusLeaf !== "object" || Array.isArray(focusLeaf)) {
    return { nextCounter: lastCounter, target: null };
  }
  const counter = (focusLeaf as { counter?: unknown }).counter;
  if (typeof counter !== "number" || !Number.isFinite(counter) || counter <= lastCounter) {
    return { nextCounter: lastCounter, target: null };
  }
  const data = (focusLeaf as { data?: unknown }).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { nextCounter: counter, target: null };
  }
  const sessionId = (data as { sessionId?: unknown }).sessionId;
  if (typeof sessionId !== "string") {
    return { nextCounter: counter, target: null };
  }
  return {
    nextCounter: counter,
    target: decodeDesktopPetSessionId(sessionId),
  };
}
