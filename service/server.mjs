import { createServer } from "node:http";
import { readFile, writeFile, rename, mkdir, realpath } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Collector } from "./collector.mjs";
import { run } from "./process.mjs";
import { dashboardModel } from "./dashboard-model.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function atomicJson(path, value) {
  const tmp = path + ".tmp";
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, path);
}

export function createApp({
  dataDir,
  staticDir = resolve(root, "frontend/dist"),
  interval = 60000,
  timeout = 45000,
  collector = new Collector({ timeout, agy: process.env.AGY_BIN || "agy" }),
  execute = run,
  now = Date.now,
}) {
  let running = false,
    timer,
    stopped = false;
  let record = null;
  let revision = 0,
    imageRevision = -1,
    imageMinute = null,
    rendering = null;
  const health = {
    startedAt: new Date(now()).toISOString(),
    lastCycleAt: null,
    lastImageAt: null,
    running: false,
    antigravity: null,
  };
  const image = resolve(dataDir, "usage.png"),
    input = resolve(dataDir, "usage.json");

  async function initialize() {
    await mkdir(dataDir, { recursive: true });
    try {
      const data = JSON.parse(await readFile(input, "utf8"));
      if (
        data &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        data.provider === "antigravity"
      ) {
        collector.restore(data);
        record = data;
      }
    } catch {}
  }

  async function ensureImage() {
    // Share one renderer across downloads and collection cycles. If data changes
    // during a render, render again before declaring the cache current.
    while (
      imageRevision !== revision ||
      imageMinute !== Math.floor(now() / 60000)
    ) {
      if (!rendering) {
        const targetRevision = revision,
          at = now(),
          minute = Math.floor(at / 60000);
        rendering = (async () => {
          const rendered = await execute(
            process.execPath,
            [
              resolve(root, "render-dashboard.mjs"),
              "--input",
              input,
              "--at",
              new Date(at).toISOString(),
              "--output",
              image,
            ],
            { timeout: 30000, cwd: root },
          );
          if (rendered.code !== 0 || rendered.reason)
            throw Error("render_failed");
          imageRevision = targetRevision;
          imageMinute = minute;
          health.lastImageAt = new Date(now()).toISOString();
          health.renderError = null;
        })()
          .catch((error) => {
            health.renderError = "update_failed";
            throw error;
          })
          .finally(() => {
            rendering = null;
          });
      }
      await rendering;
    }
  }

  async function cycle() {
    if (running || stopped) return;
    running = true;
    health.running = true;
    try {
      let nextRecord;
      try {
        nextRecord = await collector.collect(now());
      } catch {
        nextRecord = {
          schemaVersion: 2,
          provider: "antigravity",
          error: { code: "query_failed" },
          retained: false,
        };
      }
      await atomicJson(input, nextRecord);
      record = nextRecord;
      revision++;
      health.antigravity = {
        status:
          record.error?.code ||
          (record.usage?.updatedAt &&
          now() - Date.parse(record.usage.updatedAt) <= 600000
            ? "ok"
            : "stale"),
        measuredAt: record.usage?.updatedAt || null,
        ...record.collection,
      };
      await ensureImage();
    } catch {
      health.renderError = "update_failed";
    } finally {
      health.lastCycleAt = new Date(now()).toISOString();
      running = false;
      health.running = false;
      console.log(
        JSON.stringify({
          event: "cycle",
          at: health.lastCycleAt,
          renderError: health.renderError || null,
          antigravity: health.antigravity,
        }),
      );
    }
  }

  async function loop() {
    const started = Date.now();
    await cycle();
    if (!stopped)
      timer = setTimeout(
        loop,
        Math.max(1000, interval - (Date.now() - started)),
      );
  }

  function healthy() {
    return (
      !!health.lastImageAt &&
      !health.renderError &&
      now() - Date.parse(health.lastCycleAt) < interval + timeout * 5 + 60000
    );
  }

  function dashboard() {
    return dashboardModel(record, health, {
      now: now(),
      revision,
      interval,
      healthy: healthy(),
    });
  }

  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    const path = req.url?.split("?")[0];
    const json = (status, value) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(req.method === "HEAD" ? undefined : JSON.stringify(value));
    };
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      json(405, { error: "method_not_allowed" });
      return;
    }
    if (path === "/healthz") {
      json(healthy() ? 200 : 503, { status: healthy() ? "ok" : "unavailable" });
      return;
    }
    if (path === "/api/dashboard") {
      json(200, dashboard());
      return;
    }
    if (path === "/status") {
      const publicData = dashboard();
      json(200, {
        ...publicData.service,
        running: health.running,
        antigravity: {
          ...publicData.antigravity.collection,
          measuredAt: publicData.antigravity.measuredAt,
        },
      });
      return;
    }
    if (path === "/usage.png") {
      // Failed rendering leaves the previous atomically written PNG available.
      try {
        await ensureImage();
      } catch {}
      try {
        const bytes = await readFile(image);
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": bytes.length,
        });
        res.end(req.method === "HEAD" ? undefined : bytes);
      } catch {
        res.writeHead(503);
        res.end("Image not ready");
      }
      return;
    }
    // Only known SPA routes and Vite's flat generated assets can be served.
    // No fallback for API paths, arbitrary files, auth volumes, or source code.
    const page = ["/", "/usage", "/cli", "/overview"].includes(path);
    const asset = /^\/assets\/[a-zA-Z0-9_-]+\.(js|css|woff2|svg)$/.test(
      path || "",
    );
    if (page || asset) {
      try {
        const base = await realpath(staticDir);
        const file = await realpath(
          resolve(base, page ? "index.html" : path.slice(1)),
        );
        if (!file.startsWith(base + "/")) throw Error("invalid_path");
        const bytes = await readFile(file);
        const ext = file.split(".").at(-1);
        const types = {
          html: "text/html; charset=utf-8",
          js: "text/javascript; charset=utf-8",
          css: "text/css; charset=utf-8",
          svg: "image/svg+xml",
          woff2: "font/woff2",
        };
        res.writeHead(200, {
          "Content-Type": types[ext],
          "Content-Length": bytes.length,
          "Cache-Control": page
            ? "no-cache"
            : "public, max-age=31536000, immutable",
        });
        res.end(req.method === "HEAD" ? undefined : bytes);
        return;
      } catch {
        if (page) {
          res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(
            req.method === "HEAD"
              ? undefined
              : "Frontend not built. Run npm run build.",
          );
          return;
        }
      }
    }
    json(404, { error: "not_found" });
  });

  return {
    server,
    health,
    initialize,
    cycle,
    start: loop,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      server.close();
    },
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const number = (key, fallback, min) => {
    const value = Number(process.env[key] ?? fallback);
    if (!Number.isFinite(value) || value < min) throw Error(`Invalid ${key}`);
    return value;
  };
  const interval = number("POLL_INTERVAL_SECONDS", 60, 10) * 1000;
  const timeout = number("CLI_TIMEOUT_SECONDS", 45, 1) * 1000;
  const dataDir = resolve(process.env.DATA_DIR || "data");
  const collector = new Collector({
    timeout,
    agy: process.env.AGY_BIN || "agy",
  });
  const app = createApp({ dataDir, interval, timeout, collector });
  await app.initialize();
  app.server.listen(
    number("PORT", 8080, 0),
    process.env.HOST || "0.0.0.0",
    () => console.log(JSON.stringify({ event: "listening" })),
  );
  void app.start();
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      app.stop();
      setTimeout(() => process.exit(0), 5000).unref();
    });
}
