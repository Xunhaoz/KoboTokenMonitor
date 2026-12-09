import { normalizeSnapshot, timestamp } from "../usage-model.mjs";

const errors = new Set([
  "authentication_required",
  "rate_limited",
  "timeout",
  "query_failed",
]);

const date = (value) =>
  timestamp(value) === null ? null : new Date(value).toISOString();

// This public representation deliberately excludes raw CLI output, credentials, and emails.
export function dashboardModel(
  record,
  health = {},
  { now = Date.now(), revision = 0, interval = 60000, healthy = false } = {},
) {
  const safeRecord =
    record && typeof record === "object" && !Array.isArray(record)
      ? record
      : {};
  const safeHealth =
    health && typeof health === "object" && !Array.isArray(health)
      ? health
      : {};

  const validRecord =
    safeRecord.provider && safeRecord.provider !== "antigravity"
      ? {}
      : safeRecord;

  const error = validRecord.error
    ? errors.has(validRecord.error.code)
      ? validRecord.error.code
      : "query_failed"
    : null;

  const model = normalizeSnapshot(
    {
      ...validRecord,
      ...(error ? { error: { code: error } } : {}),
    },
    new Date(now),
  );

  const collection =
    validRecord.collection && typeof validRecord.collection === "object"
      ? validRecord.collection
      : {};

  return {
    schemaVersion: 2,
    revision,
    serverTime: new Date(now).toISOString(),
    pollIntervalSeconds: interval / 1000,
    service: {
      status: healthy ? "ok" : "unavailable",
      startedAt: date(safeHealth.startedAt),
      lastCycleAt: date(safeHealth.lastCycleAt),
      lastImageAt: date(safeHealth.lastImageAt),
      collecting: safeHealth.running === true,
      renderError: safeHealth.renderError ? "update_failed" : null,
    },
    antigravity: {
      provider: "antigravity",
      name: "Antigravity",
      state: model.state,
      caption: model.caption,
      measuredAt:
        model.updatedAt === null
          ? null
          : new Date(model.updatedAt).toISOString(),
      retained: model.retained,
      quotaReached: model.quotaReached,
      groups: model.groups.map((group) => ({
        id: group.id,
        name: group.name,
        models: group.models,
        state: group.state,
        caption: group.caption,
        quotaReached: group.quotaReached,
        fiveHour: {
          usedPercent: group.fiveHour.usedPercent,
          resetsAt: date(group.fiveHour.resetsAt),
          windowMinutes: group.fiveHour.windowMinutes,
        },
        weekly: {
          usedPercent: group.weekly.usedPercent,
          resetsAt: date(group.weekly.resetsAt),
          windowMinutes: group.weekly.windowMinutes,
        },
      })),
      collection: {
        status: error || (date(collection.lastSuccessAt) ? "ok" : "unknown"),
        lastAttemptAt: date(collection.lastAttemptAt),
        lastSuccessAt: date(collection.lastSuccessAt),
        nextAttemptAt: date(collection.nextAttemptAt),
      },
    },
  };
}
