import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  mkdir,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./server.mjs";
import { run } from "./process.mjs";

const makeSnapshot = (iso, overrides = {}) => ({
  schemaVersion: 2,
  provider: "antigravity",
  usage: {
    updatedAt: iso,
    groups: [
      {
        id: "gemini",
        name: "Gemini Models",
        models: ["Gemini 4 Neon", "Gemini 4 Carbon"],
        fiveHour: { usedPercent: 0, windowMinutes: 300, resetsAt: "2026-12-09T10:32:52Z" },
        weekly: { usedPercent: 20, windowMinutes: 10080, resetsAt: "2026-12-13T02:06:50Z" },
      },
      {
        id: "claude-gpt",
        name: "Claude and GPT models",
        models: ["Claude Opus 5.5"],
        fiveHour: { usedPercent: 5, windowMinutes: 300, resetsAt: "2026-12-09T14:28:16Z" },
        weekly: { usedPercent: 40, windowMinutes: 10080, resetsAt: "2026-12-12T04:42:25Z" },
      },
    ],
  },
  collection: {
    lastAttemptAt: iso,
    lastSuccessAt: iso,
    nextAttemptAt: null,
  },
  retained: false,
  ...overrides,
});

test("serve public PNG, isolate collector throw, and prevent overlapping cycles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kobo-service-"));
  let calls = 0;
  const collector = {
    restore() {},
    async collect() {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      if (calls === 1) return makeSnapshot(new Date().toISOString());
      throw Error("unexpected-collector-crash");
    },
  };
  const app = createApp({
    dataDir: dir,
    collector,
    execute: async (_, args) => {
      await writeFile(args.at(-1), Buffer.from([137, 80, 78, 71]));
      return { code: 0 };
    },
  });
  try {
    await app.initialize();
    await Promise.all([app.cycle(), app.cycle()]);
    assert.equal(calls, 1);

    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    const response = await fetch(url + "/usage.png");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await fetch(url + "/healthz")).status, 200);
    assert.equal((await fetch(url + "/.codex/auth.json")).status, 404);

    // Second cycle throws inside collector -> isolated as query_failed in usage.json
    await app.cycle();
    assert.equal(calls, 2);
    const saved = JSON.parse(await readFile(join(dir, "usage.json"), "utf8"));
    assert.equal(saved.provider, "antigravity");
    assert.equal(saved.error.code, "query_failed");
  } finally {
    app.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("render failure keeps previous image and makes health unhealthy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kobo-failure-"));
  const app = createApp({
    dataDir: dir,
    collector: {
      restore() {},
      async collect() {
        return makeSnapshot(new Date().toISOString());
      },
    },
    execute: async () => ({ code: 1 }),
  });
  try {
    await app.initialize();
    await writeFile(join(dir, "usage.png"), "previous-image");
    await app.cycle();
    assert.equal(await readFile(join(dir, "usage.png"), "utf8"), "previous-image");
    assert.equal(app.health.renderError, "update_failed");
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    assert.equal((await fetch(url + "/healthz")).status, 503);
  } finally {
    app.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI timeout terminates blocked process and run() forwards custom env", async () => {
  const timedOut = await run(
    process.execPath,
    ["-e", "setInterval(()=>{},1000)"],
    { timeout: 100 },
  );
  assert.equal(timedOut.reason, "timeout");

  const withEnv = await run(
    process.execPath,
    ["-e", "process.stdout.write(process.env.AGY_CLI_DISABLE_AUTO_UPDATE || '')"],
    { env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } },
  );
  assert.equal(withEnv.code, 0);
  assert.equal(withEnv.stdout, "true");
});

test("downloads reuse minute cache, share rendering, and never collect usage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kobo-minute-"));
  let clock = Date.parse("2026-12-09T09:00:10Z"),
    renders = 0,
    calls = 0;
  const app = createApp({
    dataDir: dir,
    now: () => clock,
    collector: {
      restore() {},
      async collect() {
        calls++;
        return makeSnapshot(new Date(clock).toISOString());
      },
    },
    execute: async (_, args) => {
      renders++;
      const at = args[args.indexOf("--at") + 1];
      await new Promise((r) => setTimeout(r, 10));
      await writeFile(args.at(-1), at);
      return { code: 0 };
    },
  });
  try {
    await app.initialize();
    await app.cycle();
    assert.equal(renders, 1);
    assert.equal(calls, 1);
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${app.server.address().port}/usage.png`;
    const download = async (method = "GET") => {
      const response = await fetch(url, { method });
      assert.equal(response.status, 200);
      return response.text();
    };
    clock += 20000;
    await download();
    assert.equal(renders, 1);
    clock += 60000;
    const images = await Promise.all([
      download(),
      download(),
      download("HEAD"),
    ]);
    assert.equal(renders, 2);
    assert.equal(calls, 1);
    assert.equal(images[0], new Date(clock).toISOString());
    assert.equal(images[1], images[0]);
    assert.equal(images[2], "");
    await app.cycle();
    assert.equal(renders, 3);
    assert.equal(calls, 2);
    await download();
    assert.equal(renders, 3);
  } finally {
    app.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("download render failure serves previous PNG and retries successfully", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kobo-download-failure-"));
  let clock = Date.parse("2026-12-09T09:00:10Z"),
    fail = false;
  const app = createApp({
    dataDir: dir,
    now: () => clock,
    collector: {
      restore() {},
      async collect() {
        return makeSnapshot(new Date(clock).toISOString());
      },
    },
    execute: async (_, args) => {
      if (fail) return { code: 1 };
      await writeFile(args.at(-1), String(clock));
      return { code: 0 };
    },
  });
  try {
    await app.initialize();
    await app.cycle();
    const previous = String(clock);
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${app.server.address().port}/usage.png`;
    const download = () => fetch(url);
    clock += 60000;
    fail = true;
    const response = await download();
    assert.equal(response.status, 200);
    assert.equal(await response.text(), previous);
    assert.equal(app.health.renderError, "update_failed");
    fail = false;
    assert.equal(await (await download()).text(), String(clock));
    assert.equal(app.health.renderError, null);
  } finally {
    app.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("public dashboard and /status survive render failure, restore snapshots, and never trigger collection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kobo-api-"));
  let clock = Date.parse("2026-12-09T09:30:00Z"),
    calls = 0;
  const good = makeSnapshot(new Date(clock).toISOString(), {
    email: "private@example.com",
    token: "secret",
  });
  const app = createApp({
    dataDir: dir,
    now: () => clock,
    collector: {
      restore() {},
      async collect() {
        calls++;
        return {
          ...good,
          retained: true,
          error: { code: "authentication_required" },
        };
      },
    },
    execute: async () => ({ code: 1 }),
  });
  try {
    await writeFile(join(dir, "usage.json"), JSON.stringify(good));
    await app.initialize();
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${app.server.address().port}`;

    let response = await fetch(url + "/api/dashboard");
    assert.equal(response.status, 200);
    let data = await response.json();
    assert.equal(data.schemaVersion, 2);
    assert.equal(data.antigravity.groups[0].fiveHour.usedPercent, 0);
    assert.equal(calls, 0);

    await app.cycle();
    data = await (await fetch(url + "/api/dashboard")).json();
    assert.equal(data.service.renderError, "update_failed");
    assert.equal(data.antigravity.collection.status, "authentication_required");
    assert.equal(data.antigravity.state, "authentication_required");
    assert.equal(data.antigravity.retained, true);
    assert.equal(data.antigravity.groups[0].fiveHour.usedPercent, 0);
    assert.doesNotMatch(JSON.stringify(data), /secret|private@example/);

    const statusRes = await fetch(url + "/status");
    assert.equal(statusRes.status, 200);
    const statusText = await statusRes.text();
    assert.doesNotMatch(statusText, /secret|private@example/);
    const statusJson = JSON.parse(statusText);
    assert.equal(statusJson.running, false);
    assert.equal(statusJson.antigravity.status, "authentication_required");
    assert.equal(statusJson.antigravity.measuredAt, new Date(clock).toISOString());

    clock += 660000;
    data = await (await fetch(url + "/api/dashboard")).json();
    assert.equal(calls, 1);
    assert.equal(data.antigravity.state, "authentication_required");

    response = await fetch(url + "/api/dashboard", { method: "HEAD" });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "");
    assert.equal(
      (await fetch(url + "/api/dashboard", { method: "POST" })).status,
      405,
    );
    assert.equal((await fetch(url + "/api/missing")).status, 404);
  } finally {
    app.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("initialize ignores legacy array usage.json cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kobo-legacy-"));
  let restored = false;
  const app = createApp({
    dataDir: dir,
    collector: {
      restore() {
        restored = true;
      },
    },
  });
  try {
    await writeFile(
      join(dir, "usage.json"),
      JSON.stringify([{ provider: "codex" }]),
    );
    await app.initialize();
    assert.equal(restored, false);
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    const data = await (await fetch(url + "/api/dashboard")).json();
    assert.equal(data.antigravity.state, "missing");
  } finally {
    app.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("serve SPA deep links and cached assets without exposing arbitrary files or symlinks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kobo-static-"));
  const staticDir = join(dir, "frontend");
  await mkdir(join(staticDir, "assets"), { recursive: true });
  await writeFile(
    join(staticDir, "index.html"),
    "<!doctype html><title>Antigravity Quota</title>",
  );
  await writeFile(
    join(staticDir, "assets", "app-ab12.js"),
    'console.log("app")',
  );
  await writeFile(join(dir, "secret.js"), "private-token");
  await symlink(join(dir, "secret.js"), join(staticDir, "assets", "leak.js"));
  const app = createApp({
    dataDir: dir,
    staticDir,
    collector: { restore() {} },
  });
  try {
    await app.initialize();
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    for (const path of ["/", "/usage", "/cli", "/overview"]) {
      const response = await fetch(url + path);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /text\/html/);
    }
    const asset = await fetch(url + "/assets/app-ab12.js");
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("cache-control"), /immutable/);
    const head = await fetch(url + "/usage", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    for (const path of [
      "/api/nope",
      "/.env",
      "/usage.json",
      "/service/server.mjs",
      "/assets/leak.js",
      "/assets/%2e%2e%2fsecret.js",
      "/unknown",
    ]) {
      assert.equal((await fetch(url + path)).status, 404, path);
    }
  } finally {
    app.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
