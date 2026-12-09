import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboardModel } from "./dashboard-model.mjs";

const now = Date.parse("2026-12-09T09:30:00.000Z");

const sample = {
  schemaVersion: 2,
  provider: "antigravity",
  usage: {
    updatedAt: new Date(now).toISOString(),
    groups: [
      {
        id: "gemini",
        name: "Gemini Models",
        models: ["Gemini 4 Neon", "Gemini 4 Carbon"],
        fiveHour: {
          usedPercent: 0,
          windowMinutes: 300,
          resetsAt: "2026-12-09T10:32:52Z",
        },
        weekly: {
          usedPercent: 100,
          windowMinutes: 10080,
          resetsAt: "2026-12-13T02:06:50Z",
        },
      },
      {
        id: "claude-gpt",
        name: "Claude and GPT models",
        models: ["Claude Opus 5.5"],
        fiveHour: {
          usedPercent: 12.5,
          windowMinutes: 300,
          resetsAt: "2026-12-09T14:28:16Z",
        },
        weekly: {
          usedPercent: 45,
          windowMinutes: 10080,
          resetsAt: "2026-12-12T04:42:25Z",
        },
      },
    ],
  },
  collection: {
    lastAttemptAt: new Date(now).toISOString(),
    lastSuccessAt: new Date(now).toISOString(),
    nextAttemptAt: null,
    extraDiagnostic: "should-not-appear",
  },
  retained: false,
};

test("dashboard distinguishes zero, missing data, quota exhaustion, and unknown query state", () => {
  const data = dashboardModel(sample, { startedAt: new Date(now).toISOString() }, { now, revision: 3, healthy: true });
  assert.equal(data.schemaVersion, 2);
  assert.equal(data.revision, 3);
  assert.equal(data.pollIntervalSeconds, 60);
  assert.equal(data.service.status, "ok");
  assert.equal(data.antigravity.provider, "antigravity");
  assert.equal(data.antigravity.name, "Antigravity");
  assert.equal(data.antigravity.state, "quota_reached");
  assert.equal(data.antigravity.quotaReached, true);
  assert.equal(data.antigravity.groups[0].fiveHour.usedPercent, 0);
  assert.equal(data.antigravity.groups[0].weekly.usedPercent, 100);
  assert.equal(data.antigravity.groups[0].state, "quota_reached");
  assert.equal(data.antigravity.groups[0].caption, "週額度已滿");
  assert.equal(data.antigravity.groups[1].state, "ok");
  assert.equal(data.antigravity.collection.status, "ok");
  assert.equal(data.antigravity.collection.extraDiagnostic, undefined);

  const empty = dashboardModel(null, {}, { now });
  assert.equal(empty.service.status, "unavailable");
  assert.equal(empty.antigravity.state, "missing");
  assert.equal(empty.antigravity.groups.length, 2);
  assert.equal(empty.antigravity.groups[0].fiveHour.usedPercent, null);
  assert.equal(empty.antigravity.collection.status, "unknown");
});

test("dashboard separates retained usage from failed queries and recomputes age at read time", () => {
  const retainedAuth = {
    ...sample,
    retained: true,
    error: { code: "authentication_required" },
  };
  const data = dashboardModel(retainedAuth, {}, { now });
  assert.equal(data.antigravity.retained, true);
  assert.equal(data.antigravity.state, "authentication_required");
  assert.equal(data.antigravity.collection.status, "authentication_required");
  assert.equal(data.antigravity.groups[0].fiveHour.usedPercent, 0);
  assert.equal(data.antigravity.groups[0].weekly.usedPercent, 100);

  const stale = dashboardModel(sample, {}, { now: now + 660_000 });
  assert.equal(stale.antigravity.state, "stale");
  assert.equal(stale.antigravity.quotaReached, true);
  assert.equal(stale.antigravity.groups[0].state, "stale");
  assert.equal(stale.antigravity.groups[0].quotaReached, true);
});

test("public schema excludes identities, raw diagnostics, and unrecognized error text", () => {
  const dirty = {
    ...sample,
    token: "secret-token",
    email: "private@example.com",
    error: { code: "secret-diagnostic" },
    usage: {
      ...sample.usage,
      loginMethod: "secret-method",
      identity: "secret-identity",
    },
    collection: { ...sample.collection, stdout: "secret-output" },
  };
  const data = dashboardModel(dirty, { token: "secret-health" }, { now });
  assert.doesNotMatch(JSON.stringify(data), /secret|private@example/);
  assert.equal(data.antigravity.collection.status, "query_failed");
  assert.equal(data.antigravity.state, "error");
  assert.equal(data.antigravity.measuredAt, null);
  assert.equal(data.antigravity.groups[0].fiveHour.usedPercent, null);
  assert.equal(data.antigravity.groups[0].fiveHour.resetsAt, null);
});

test("legacy multi-provider array or non-antigravity records are safely treated as missing", () => {
  const legacy = dashboardModel([{ provider: "codex", usage: sample.usage }], {}, { now });
  assert.equal(legacy.antigravity.state, "missing");
  assert.equal(legacy.antigravity.collection.status, "unknown");

  const wrongProvider = dashboardModel({ provider: "codex", usage: sample.usage }, {}, { now });
  assert.equal(wrongProvider.antigravity.state, "missing");
});
