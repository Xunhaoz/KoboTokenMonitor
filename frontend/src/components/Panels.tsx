import type { CSSProperties, ReactNode } from "react";
import { AlertCircle, Terminal } from "lucide-react";
import type {
  CollectionState,
  Dashboard,
  QuotaGroup,
  QuotaWindow,
} from "../api/dashboard";
import { usageColor } from "../lib/usage-color";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader } from "./ui/card";
import { Progress } from "./ui/progress";

type Tone = "good" | "warn" | "bad" | "neutral";

function StatusBadge({ children, tone }: { children: ReactNode; tone: Tone }) {
  return (
    <Badge variant="outline" className={`status-badge tone-${tone}`}>
      <span className="status-dot" aria-hidden="true" />
      {children}
    </Badge>
  );
}

function tooltipDateTime(value: string | null): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toLocaleString("zh-TW");
}

function dateTime(value: string | null, compact = false, now = Date.now()) {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "—";
  const date = new Date(ms);
  const reference = new Date(now);
  const time = new Intl.DateTimeFormat("zh-TW", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  if (compact) {
    const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    const today = Date.UTC(
      reference.getFullYear(),
      reference.getMonth(),
      reference.getDate(),
    );
    const difference = (day - today) / 86400000;
    if (difference === 0) return time;
    if (difference === 1) return `明日 ${time}`;
    if (difference === -1) return `昨日 ${time}`;
  }
  return new Intl.DateTimeFormat("zh-TW", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function resetTime(value: string | null, now: number) {
  if (!value) return "重置時間未知";
  const target = Date.parse(value);
  if (!Number.isFinite(target)) return "重置時間未知";
  const minutes = Math.ceil(Math.max(0, target - now) / 60000);
  if (!minutes) return "等待重置";
  if (minutes < 60) return `${minutes} 分鐘後重置`;
  if (minutes < 1440) return `${Math.ceil(minutes / 60)} 小時後重置`;
  return `${Math.floor(minutes / 1440)} 天 ${Math.floor((minutes % 1440) / 60)} 小時後重置`;
}

function formatUsedPercent(value: number): string {
  if (value >= 100) return "100";
  if (value > 99.9) return "99.9";
  if (value <= 0) return "0";
  return String(Number(value.toFixed(1)));
}

function groupDisplayName(group: QuotaGroup): string {
  if (/^claude\s+and\s+gpt\s+models$/i.test(group.name.trim())) {
    return "Claude & GPT";
  }
  return group.name;
}

function getGroupBadge(
  group: QuotaGroup,
  retained: boolean,
  aged: boolean,
): { label: string; tone: Tone } | null {
  if (group.state === "authentication_required") {
    return { label: "需登入", tone: "bad" };
  }
  if (group.state === "error") {
    return { label: "查詢失敗", tone: "bad" };
  }
  if (group.state === "stale" || retained || aged) {
    return { label: "舊資料", tone: "warn" };
  }
  if (group.state === "quota_reached" || group.quotaReached) {
    const label =
      group.weekly.usedPercent === 100
        ? "週額度已滿"
        : group.fiveHour.usedPercent === 100
          ? "五小時額度已滿"
          : group.caption || "額度已滿";
    return { label, tone: "bad" };
  }
  if (group.state === "missing") {
    return { label: "無資料", tone: "warn" };
  }
  if (group.state === "partial") {
    return { label: "資料不完整", tone: "warn" };
  }
  return null;
}

function QuotaBlock({
  window,
  fallbackLabel,
  groupName,
  now,
}: {
  window: QuotaWindow;
  fallbackLabel: string;
  groupName: string;
  now: number;
}) {
  const windowLabel =
    window.windowMinutes === 10080
      ? "每週用量"
      : window.windowMinutes === 300
        ? "5 小時用量"
        : window.windowMinutes && window.windowMinutes > 0
          ? `${window.windowMinutes >= 60 ? `${Number((window.windowMinutes / 60).toFixed(1))} 小時` : `${window.windowMinutes} 分鐘`}用量`
          : fallbackLabel;

  const value =
    window.usedPercent !== null && Number.isFinite(window.usedPercent)
      ? Math.min(100, Math.max(0, window.usedPercent))
      : null;
  const formatted = value === null ? null : formatUsedPercent(value);

  return (
    <div
      className={`quota ${value === 100 ? "quota-full" : ""}`}
      style={{ "--usage-color": usageColor(value) } as CSSProperties}
    >
      <div className="quota-heading">
        <h3>{windowLabel}</h3>
        <div
          className="quota-value"
          aria-label={
            formatted === null
              ? `${windowLabel}無資料`
              : `${windowLabel}已使用 ${formatted}%`
          }
        >
          {formatted === null ? "—" : formatted}
          {formatted !== null && <span>%</span>}
        </div>
      </div>
      <Progress
        value={value}
        className="quota-progress"
        aria-label={`${groupName} ${windowLabel}`}
        aria-valuetext={formatted === null ? "無資料" : `已使用 ${formatted}%`}
      />
      <div className="quota-reset" title={tooltipDateTime(window.resetsAt)}>
        {resetTime(window.resetsAt, now)}
      </div>
    </div>
  );
}

export function QuotaGroupCard({
  group,
  measuredAt,
  retained,
  now,
}: {
  group: QuotaGroup;
  measuredAt: string | null;
  retained: boolean;
  now: number;
}) {
  const measuredMs = measuredAt ? Date.parse(measuredAt) : Number.NaN;
  const aged = Number.isFinite(measuredMs) && now - measuredMs > 600000;
  const displayName = groupDisplayName(group);
  const badge = getGroupBadge(group, retained, aged);
  const titleId = `group-${group.id}-title`;

  return (
    <Card className={`group-card group-${group.id}`} aria-labelledby={titleId}>
      <CardHeader className="group-header">
        <div className="group-header-row">
          <h2
            id={titleId}
            title={displayName !== group.name ? group.name : undefined}
          >
            {displayName}
          </h2>
          {badge && <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
        </div>
        {group.models.length > 0 && (
          <ul className="model-list" aria-label="包含模型">
            {group.models.map((model, index) => (
              <li key={`${model}-${index}`} className="model-chip">
                {model}
              </li>
            ))}
          </ul>
        )}
      </CardHeader>
      <CardContent className="group-content">
        <div className="quota-grid">
          <QuotaBlock
            window={group.fiveHour}
            fallbackLabel="5 小時用量"
            groupName={displayName}
            now={now}
          />
          <QuotaBlock
            window={group.weekly}
            fallbackLabel="每週用量"
            groupName={displayName}
            now={now}
          />
        </div>
      </CardContent>
    </Card>
  );
}

const collectionLabels: Record<CollectionState, string> = {
  ok: "正常",
  unknown: "未查詢",
  authentication_required: "需登入",
  rate_limited: "限流",
  timeout: "逾時",
  query_failed: "查詢失敗",
};

export function CliStatusCard({
  antigravity,
  now,
}: {
  antigravity: Dashboard["antigravity"];
  now: number;
}) {
  const { collection, measuredAt, retained, state } = antigravity;
  const measuredMs = measuredAt ? Date.parse(measuredAt) : Number.NaN;
  const aged = Number.isFinite(measuredMs) && now - measuredMs > 600000;
  const isStale = retained || aged || state === "stale";
  const needsAuth =
    state === "authentication_required" ||
    collection.status === "authentication_required";

  const statusTone: Tone =
    collection.status === "ok"
      ? "good"
      : collection.status === "unknown"
        ? "neutral"
        : collection.status === "authentication_required"
          ? "bad"
          : "warn";

  return (
    <Card
      className="cli-status-card"
      aria-labelledby="antigravity-cli-title"
    >
      <CardHeader className="cli-status-header">
        <div className="cli-status-heading">
          <Terminal className="cli-icon" aria-hidden="true" />
          <h2 id="antigravity-cli-title">Antigravity CLI</h2>
          <code className="cli-command">agy</code>
        </div>
        <StatusBadge tone={statusTone}>
          {collectionLabels[collection.status] ?? "查詢失敗"}
        </StatusBadge>
      </CardHeader>
      <CardContent className="cli-status-content">
        <dl className="cli-metrics" aria-label="Antigravity CLI 收集狀態">
          <div className="cli-metric">
            <dt>資料量測時間</dt>
            <dd className="cli-metric-value">
              <time
                dateTime={measuredAt || undefined}
                title={tooltipDateTime(measuredAt)}
                aria-label={
                  measuredAt ? dateTime(measuredAt, false, now) : "尚無量測時間"
                }
              >
                {dateTime(measuredAt, true, now)}
              </time>
              {isStale && <StatusBadge tone="warn">舊資料</StatusBadge>}
            </dd>
          </div>
          <div className="cli-metric">
            <dt>最近成功</dt>
            <dd className="cli-metric-value">
              <time
                dateTime={collection.lastSuccessAt || undefined}
                title={tooltipDateTime(collection.lastSuccessAt)}
                aria-label={
                  collection.lastSuccessAt
                    ? dateTime(collection.lastSuccessAt, false, now)
                    : "尚無紀錄"
                }
              >
                {dateTime(collection.lastSuccessAt, true, now)}
              </time>
            </dd>
          </div>
          <div className="cli-metric">
            <dt>下次重試</dt>
            <dd className="cli-metric-value">
              <time
                dateTime={collection.nextAttemptAt || undefined}
                title={tooltipDateTime(collection.nextAttemptAt)}
                aria-label={
                  collection.nextAttemptAt
                    ? dateTime(collection.nextAttemptAt, false, now)
                    : "未排定重試"
                }
              >
                {dateTime(collection.nextAttemptAt, true, now)}
              </time>
            </dd>
          </div>
        </dl>
        {needsAuth && (
          <p className="cli-auth-hint" role="note">
            <AlertCircle aria-hidden="true" />
            <span>
              請在主機執行 <code>agy</code> 重新登入 Antigravity 帳號。
            </span>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
