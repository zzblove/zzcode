// @effect-diagnostics-next-line nodeBuiltinImport:off - Tests path.win32 candidates explicitly.
import * as path from "node:path";

import { assert, describe, it } from "@effect/vitest";

import {
  appendUpdateLogTail,
  buildDshPetRepoCandidates,
  buildT3CodeRepoCandidates,
  getEnvIgnoreCase,
  mergeEnvOverrides,
  parseAheadBehind,
  parseCommitSummaries,
  parseConflictFiles,
  resolveLatestWindowsInstaller,
} from "./DesktopCustomUpdater.logic.ts";

describe("DesktopCustomUpdater.logic", () => {
  it("prioritizes configured t3code path and infers sibling from dsh-pet directory", () => {
    const candidates = buildT3CodeRepoCandidates({
      configuredDirectory: "  D:\\fork\\t3code  ",
      envDirectory: null,
      configuredPetDirectory: "E:\\zzb\\T3code\\dsh-pet\\dsh-pet",
      resolvedPetDirectory: null,
      rootDir: "C:\\Program Files\\T3 Code\\resources\\app.asar",
      homeDirectory: "C:\\Users\\Test",
      joinPath: path.win32.join,
      dirnamePath: path.win32.dirname,
    });

    assert.equal(candidates[0], "D:\\fork\\t3code");
    assert.isTrue(candidates.includes("E:\\zzb\\T3code\\t3code"));
    assert.isTrue(candidates.includes("C:\\Users\\Test\\t3code"));
  });

  it("includes both direct and parent paths for dsh-pet repository detection", () => {
    const candidates = buildDshPetRepoCandidates({
      configuredPetDirectory: "E:\\zzb\\T3code\\dsh-pet\\dsh-pet",
      envPetDirectory: null,
      resolvedT3CodeDirectory: "E:\\zzb\\T3code\\t3code",
      rootDir: "C:\\repo",
      homeDirectory: "C:\\Users\\Test",
      joinPath: path.win32.join,
      dirnamePath: path.win32.dirname,
    });

    assert.equal(candidates[0], "E:\\zzb\\T3code\\dsh-pet\\dsh-pet");
    assert.equal(candidates[1], "E:\\zzb\\T3code\\dsh-pet");
    assert.isTrue(candidates.includes("E:\\zzb\\T3code\\dsh-pet"));
  });

  it("parses ahead/behind counts, commit summaries, and conflict paths", () => {
    assert.deepEqual(parseAheadBehind("4\t7\n"), { behind: 4, ahead: 7 });
    assert.deepEqual(parseAheadBehind("invalid"), { behind: 0, ahead: 0 });

    assert.deepEqual(parseCommitSummaries("abc1234\tfix: thing\ndef5678\tfeat: another\n\n", 10), [
      { sha: "abc1234", subject: "fix: thing" },
      { sha: "def5678", subject: "feat: another" },
    ]);

    assert.deepEqual(parseConflictFiles("apps/web/src/a.tsx\napps/web/src/a.tsx\nscripts/b.ts\n"), [
      "apps/web/src/a.tsx",
      "scripts/b.ts",
    ]);
  });

  it("caps log tail cleanly and finds the newest non-uninstaller Windows exe", () => {
    const trimmed = appendUpdateLogTail("line1\n", "line2\nline3\n", 12);
    assert.isTrue(trimmed.length <= 12);
    assert.isTrue(trimmed.includes("line3"));

    const latest = resolveLatestWindowsInstaller(
      "E:\\zzb\\T3code\\t3code\\release",
      [
        { name: "T3-Code-0.1.12-x64.__uninstaller.exe", mtimeMs: 999 },
        { name: "T3-Code-0.1.12-x64.exe", mtimeMs: 100 },
        { name: "T3-Code-0.1.13-x64.exe", mtimeMs: 500 },
        { name: "builder-debug.yml", mtimeMs: 1000 },
      ],
      path.win32.join,
    );
    assert.equal(latest, "E:\\zzb\\T3code\\t3code\\release\\T3-Code-0.1.13-x64.exe");
  });

  it("merges environment overrides case-insensitively and strips ELECTRON_RUN_AS_NODE", () => {
    assert.equal(
      getEnvIgnoreCase({ Path: "C:\\Windows", LocalAppData: "C:\\Local" }, "PATH"),
      "C:\\Windows",
    );

    const merged = mergeEnvOverrides(
      { Path: "C:\\old", Temp: "C:\\bad", ELECTRON_RUN_AS_NODE: "1" },
      { PATH: "C:\\new", TEMP: "C:\\good", EMPTY: undefined },
    );
    assert.equal(merged.Path, undefined);
    assert.equal(merged.PATH, "C:\\new");
    assert.equal(merged.Temp, undefined);
    assert.equal(merged.TEMP, "C:\\good");
    assert.equal(merged.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(merged.EMPTY, undefined);
  });
});
