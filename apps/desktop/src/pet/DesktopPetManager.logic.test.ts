import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import {
  buildDesktopPetPackageCandidates,
  decodeDesktopPetSessionId,
  encodeDesktopPetSessionId,
  extractNewFocusSession,
  parseStandaloneRuntimeJson,
} from "./DesktopPetManager.logic.ts";

const winJoin = (...segments: string[]) =>
  segments
    .map((s, index) => (index === 0 ? s.replace(/[\\/]+$/, "") : s.replace(/^[\\/]+|[\\/]+$/g, "")))
    .filter((s) => s.length > 0)
    .join("\\");

const winDirname = (value: string) => {
  const normalized = value.replace(/[\\/]+$/, "");
  const index = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  return index > 0 ? normalized.slice(0, index) : normalized;
};

describe("DesktopPetManager.logic", () => {
  it("encodes and decodes t3 environment/thread session ids within 128 chars", () => {
    const encoded = encodeDesktopPetSessionId(
      EnvironmentId.make("local-env"),
      ThreadId.make("thread-42"),
    );
    assert.equal(encoded, "t3:local-env::thread-42");
    assert.deepEqual(decodeDesktopPetSessionId(encoded!), {
      environmentId: EnvironmentId.make("local-env"),
      threadId: ThreadId.make("thread-42"),
    });

    assert.isNull(
      encodeDesktopPetSessionId(EnvironmentId.make("env-long"), ThreadId.make("x".repeat(125))),
    );
    assert.isNull(decodeDesktopPetSessionId("session-other"));
    assert.isNull(decodeDesktopPetSessionId("t3::thread-only"));
    assert.isNull(decodeDesktopPetSessionId("t3:env-only::"));
  });

  it("orders package candidates prioritizing configured directory and dev sibling", () => {
    const candidates = buildDesktopPetPackageCandidates({
      configuredDirectory: "D:\\Custom\\dsh-pet",
      envDirectory: "E:\\Env\\pet",
      resourcesPath: "C:\\App\\resources",
      rootDir: "E:\\zzb\\T3code\\t3code",
      baseDir: "C:\\Users\\Administrator\\.t3",
      homeDirectory: "C:\\Users\\Administrator",
      joinPath: winJoin,
      dirnamePath: winDirname,
    });

    assert.equal(candidates[0], "D:\\Custom\\dsh-pet");
    assert.equal(candidates[1], "D:\\Custom\\dsh-pet\\dsh-pet");
    assert.include(candidates, "E:\\Env\\pet");
    assert.include(candidates, "C:\\App\\resources\\dsh-pet");
    assert.include(candidates, "E:\\zzb\\T3code\\dsh-pet\\dsh-pet");
  });

  it("validates standalone-runtime.json and optional pid matching", () => {
    const raw = JSON.stringify({
      name: "dsh-pet-standalone",
      pid: 4242,
      port: 3080,
      token: "a".repeat(43),
      settingsUrl: "http://127.0.0.1:3080/standalone-ai/#token=" + "a".repeat(43),
      pluginRoot: "E:\\zzb\\T3code\\dsh-pet\\dsh-pet",
    });

    const parsed = parseStandaloneRuntimeJson(raw, 4242);
    assert.isNotNull(parsed);
    assert.equal(parsed?.port, 3080);
    assert.isNull(parseStandaloneRuntimeJson(raw, 9999));
    assert.isNull(parseStandaloneRuntimeJson("not-json"));
    assert.isNull(parseStandaloneRuntimeJson(JSON.stringify({ pid: 4242, port: 0, token: "t" })));
  });

  it("extracts only monotonically newer valid focusSession targets", () => {
    const state = {
      counter: 100,
      sections: {
        focusSession: {
          counter: 55,
          data: { sessionId: "t3:env-1::thread-9", ts: 1234 },
        },
      },
    };
    assert.deepEqual(extractNewFocusSession(state, 55), {
      nextCounter: 55,
      target: null,
    });
    assert.deepEqual(extractNewFocusSession(state, 10), {
      nextCounter: 55,
      target: {
        environmentId: EnvironmentId.make("env-1"),
        threadId: ThreadId.make("thread-9"),
      },
    });
    assert.deepEqual(
      extractNewFocusSession(
        {
          sections: {
            focusSession: { counter: 70, data: { sessionId: "foreign-session", ts: 9 } },
          },
        },
        55,
      ),
      { nextCounter: 70, target: null },
    );
  });
});
