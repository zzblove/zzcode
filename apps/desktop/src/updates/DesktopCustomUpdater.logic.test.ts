// @effect-diagnostics-next-line nodeBuiltinImport:off - Tests NodePath.win32 candidates explicitly.
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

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

describe("DesktopCustomUpdater.logic", () => {
  it("prioritizes configured t3code path and infers sibling from dsh-pet directory", () => {
    const candidates = buildT3CodeRepoCandidates({
      configuredDirectory: "  D:\\fork\\t3code  ",
      envDirectory: null,
      configuredPetDirectory: "E:\\zzb\\T3code\\dsh-pet\\dsh-pet",
      resolvedPetDirectory: null,
      rootDir: "C:\\Program Files\\T3 Code\\resources\\app.asar",
      homeDirectory: "C:\\Users\\Test",
      joinPath: NodePath.win32.join,
      dirnamePath: NodePath.win32.dirname,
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
      joinPath: NodePath.win32.join,
      dirnamePath: NodePath.win32.dirname,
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
      NodePath.win32.join,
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

  it("matches only app translation catalog JSON paths for i18n auto-merge", () => {
    assert.isTrue(isAutoMergeableI18nCatalogPath("apps/web/src/i18n/translations/zh.json"));
    assert.isTrue(isAutoMergeableI18nCatalogPath("apps/desktop/src/i18n/translations/en.json"));
    assert.isTrue(isAutoMergeableI18nCatalogPath("apps/mobile/src/i18n/translations/pt-BR.json"));
    assert.isTrue(isAutoMergeableI18nCatalogPath("apps\\web\\src\\i18n\\translations\\en.json"));

    assert.isFalse(isAutoMergeableI18nCatalogPath("package.json"));
    assert.isFalse(isAutoMergeableI18nCatalogPath("apps/web/src/components/ChatView.tsx"));
    assert.isFalse(isAutoMergeableI18nCatalogPath("apps/web/src/i18n/translations/nested/zh.json"));
    assert.isFalse(isAutoMergeableI18nCatalogPath("apps/web/src/i18n/translations/zh.ts"));
  });

  it("merges disjoint 3-way translation catalog updates while preserving upstream edits and deletions", () => {
    const base = JSON.stringify({
      keep: "Keep",
      upstreamEdit: "Old upstream",
      upstreamDelete: "Deleted upstream",
      theirsEdit: "Old custom",
      theirsDelete: "Deleted custom",
    });
    const onto = JSON.stringify({
      keep: "Keep",
      upstreamEdit: "New upstream",
      theirsEdit: "Old custom",
      theirsDelete: "Deleted custom",
      upstreamAdded: "Added upstream",
    });
    const theirs = JSON.stringify({
      keep: "Keep",
      upstreamEdit: "Old upstream",
      upstreamDelete: "Deleted upstream",
      theirsEdit: "New custom",
      customAdded: ["Added custom", { count: 1 }],
    });

    const merged = mergeThreeWayJsonCatalog({ base, onto, theirs });
    assert.isNotNull(merged);
    assert.isTrue(merged.endsWith("\n"));
    assert.deepEqual(JSON.parse(merged), {
      keep: "Keep",
      upstreamEdit: "New upstream",
      theirsEdit: "New custom",
      upstreamAdded: "Added upstream",
      customAdded: ["Added custom", { count: 1 }],
    });
  });

  it("allows identical changes on both sides and rejects true conflicts or malformed JSON", () => {
    const base = JSON.stringify({ same: "Old", shared: "v0" });
    const onto = JSON.stringify({ same: "SameNew", shared: "v1", bothAdd: "same" });
    const theirs = JSON.stringify({ same: "SameNew", shared: "v0", bothAdd: "same" });
    const converged = mergeThreeWayJsonCatalog({ base, onto, theirs });
    assert.deepEqual(JSON.parse(converged ?? "null"), {
      same: "SameNew",
      shared: "v1",
      bothAdd: "same",
    });

    // Add/add conflict with different values
    assert.isNull(
      mergeThreeWayJsonCatalog({
        base: JSON.stringify({}),
        onto: JSON.stringify({ k: "upstream" }),
        theirs: JSON.stringify({ k: "custom" }),
      }),
    );

    // Modify/modify conflict
    assert.isNull(
      mergeThreeWayJsonCatalog({
        base: JSON.stringify({ k: "v0" }),
        onto: JSON.stringify({ k: "v1" }),
        theirs: JSON.stringify({ k: "v2" }),
      }),
    );

    // Modify/delete conflict (upstream deleted, custom edited)
    assert.isNull(
      mergeThreeWayJsonCatalog({
        base: JSON.stringify({ k: "v0" }),
        onto: JSON.stringify({}),
        theirs: JSON.stringify({ k: "v2" }),
      }),
    );

    // Modify/delete conflict (upstream edited, custom deleted)
    assert.isNull(
      mergeThreeWayJsonCatalog({
        base: JSON.stringify({ k: "v0" }),
        onto: JSON.stringify({ k: "v1" }),
        theirs: JSON.stringify({}),
      }),
    );

    // Malformed JSON or non-object root
    assert.isNull(mergeThreeWayJsonCatalog({ base: "{", onto: "{}", theirs: "{}" }));
    assert.isNull(mergeThreeWayJsonCatalog({ base: "[]", onto: "{}", theirs: "{}" }));
  });

  it("backfills missing locale catalog keys without overwriting existing translations", () => {
    const source = JSON.stringify({
      existing: "Existing EN",
      missingA: "Missing A",
      missingB: ["Missing B", { v: 1 }],
    });
    const locale = JSON.stringify({
      existing: "Istniejący PL",
    });

    const backfilled = backfillMissingLocaleCatalogKeys({ source, locale });
    assert.isNotNull(backfilled);
    assert.deepEqual(backfilled.addedKeys, ["missingA", "missingB"]);
    assert.isTrue(backfilled.content.endsWith("\n"));
    assert.deepEqual(JSON.parse(backfilled.content), {
      existing: "Istniejący PL",
      missingA: "Missing A",
      missingB: ["Missing B", { v: 1 }],
    });

    const unchanged = backfillMissingLocaleCatalogKeys({ source, locale: backfilled.content });
    assert.isNotNull(unchanged);
    assert.deepEqual(unchanged.addedKeys, []);

    assert.isNull(backfillMissingLocaleCatalogKeys({ source: "{", locale }));
    assert.isNull(backfillMissingLocaleCatalogKeys({ source, locale: "[]" }));
  });

  it("compares a locale catalog against source and reports missing or extra keys", () => {
    const source = JSON.stringify({ a: "1", b: "2" });
    assert.deepEqual(
      compareLocaleCatalogToSource({
        source,
        locale: JSON.stringify({ a: "A", b: "B" }),
      }),
      { missing: [], extra: [] },
    );

    assert.deepEqual(
      compareLocaleCatalogToSource({
        source,
        locale: JSON.stringify({ a: "A", c: "C" }),
      }),
      { missing: ["b"], extra: ["c"] },
    );

    assert.isNull(compareLocaleCatalogToSource({ source: "{", locale: "{}" }));
    assert.isNull(compareLocaleCatalogToSource({ source, locale: "[]" }));
  });
});
