export type UsageState =
  | "ok"
  | "missing"
  | "error"
  | "authentication_required"
  | "stale"
  | "partial"
  | "quota_reached";

export type CollectionState =
  | "ok"
  | "unknown"
  | "authentication_required"
  | "rate_limited"
  | "timeout"
  | "query_failed";

export interface QuotaWindow {
  usedPercent: number | null;
  resetsAt: string | null;
  windowMinutes: number | null;
}

export interface QuotaGroup {
  id: string;
  name: string;
  models: string[];
  state: UsageState;
  caption: string;
  quotaReached: boolean;
  fiveHour: QuotaWindow;
  weekly: QuotaWindow;
}

export interface Dashboard {
  schemaVersion: 2;
  revision: number;
  serverTime: string;
  pollIntervalSeconds: number;
  service: {
    status: "ok" | "unavailable";
    startedAt: string | null;
    lastCycleAt: string | null;
    lastImageAt: string | null;
    collecting: boolean;
    renderError: string | null;
  };
  antigravity: {
    provider: "antigravity";
    name: "Antigravity";
    state: UsageState;
    caption: string;
    measuredAt: string | null;
    retained: boolean;
    quotaReached: boolean;
    groups: QuotaGroup[];
    collection: {
      status: CollectionState;
      lastAttemptAt: string | null;
      lastSuccessAt: string | null;
      nextAttemptAt: string | null;
    };
  };
}

export async function fetchDashboard(signal: AbortSignal): Promise<Dashboard> {
  const response = await fetch("/api/dashboard", { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`讀取失敗（HTTP ${response.status}）`);
  const data = await response.json();
  if (
    data?.schemaVersion !== 2 ||
    !data?.antigravity ||
    !Array.isArray(data.antigravity.groups) ||
    !data.antigravity.collection ||
    !data?.service ||
    !Number.isFinite(Date.parse(data.serverTime))
  ) {
    throw new Error("無法辨識伺服器資料，請重新整理頁面。");
  }
  return data;
}
