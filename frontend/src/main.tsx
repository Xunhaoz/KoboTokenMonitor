import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Activity, RefreshCw } from "lucide-react";
import { useDashboard } from "./hooks/useDashboard";
import { CliStatusCard, QuotaGroupCard } from "./components/Panels";
import { Button } from "./components/ui/button";
import "./styles.css";

function App() {
  const { data, error, loading, refresh, receivedAt } = useDashboard();
  const [tick, setTick] = useState(Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    document.title = "Antigravity Quota";
  }, []);

  const now =
    data && receivedAt
      ? Date.parse(data.serverTime) + Math.max(0, tick - receivedAt)
      : tick;

  const updatedAt =
    data?.service.lastCycleAt ??
    data?.antigravity.collection.lastAttemptAt ??
    null;
  const updatedMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
  const updatedTimeLabel = Number.isFinite(updatedMs)
    ? new Date(updatedMs).toLocaleTimeString("zh-TW", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : null;

  const warning = error
    ? data
      ? "連線中斷，顯示上次資料"
      : "無法連線，請重新整理"
    : data?.service.renderError
      ? "Kobo 圖片產生失敗"
      : null;

  return (
    <div className="dashboard-shell">
      <a className="skip-link" href="#main">
        跳至主要內容
      </a>
      <header className="toolbar">
        <h1>
          <Activity aria-hidden="true" />
          Antigravity Quota
        </h1>
        <div className="toolbar-actions">
          {warning ? (
            <span
              className="toolbar-warning"
              role="alert"
              aria-label={warning}
              title={error || data?.service.renderError || warning}
            >
              {error ? "離線" : "圖片異常"}
            </span>
          ) : (
            updatedAt &&
            updatedTimeLabel && (
              <time
                dateTime={updatedAt}
                title={`最近完成收集：${new Date(updatedMs).toLocaleString("zh-TW")}`}
                aria-label={`最近完成收集 ${updatedTimeLabel}`}
              >
                {updatedTimeLabel}
              </time>
            )
          )}
          <Button
            variant="outline"
            size="icon"
            className="refresh-button"
            disabled={loading}
            onClick={() => void refresh()}
            aria-label={loading ? "更新中" : "重新整理"}
            title="重新整理"
          >
            <RefreshCw
              className={loading ? "spin" : undefined}
              aria-hidden="true"
            />
          </Button>
        </div>
      </header>
      <main
        id="main"
        className="dashboard-main"
        aria-label="Antigravity Quota 看板"
        aria-busy={!data && loading}
      >
        {data ? (
          <>
            <section
              className={`group-grid${data.antigravity.groups.length === 1 ? " group-grid-single" : ""}`}
              aria-label="模型額度群組"
            >
              {data.antigravity.groups.length === 0 ? (
                <div className="empty-state">尚無額度群組資料</div>
              ) : (
                data.antigravity.groups.map((group) => (
                  <QuotaGroupCard
                    key={group.id}
                    group={group}
                    measuredAt={data.antigravity.measuredAt}
                    retained={data.antigravity.retained}
                    now={now}
                  />
                ))
              )}
            </section>
            <CliStatusCard antigravity={data.antigravity} now={now} />
          </>
        ) : error ? (
          <div className="empty-state empty-state-error" role="alert">
            <span>{error}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void refresh()}
            >
              重試
            </Button>
          </div>
        ) : (
          <div className="empty-state" role="status">
            <RefreshCw className="spin" aria-hidden="true" />
            讀取中
          </div>
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <Routes>
      <Route path="/" element={<App />} />
      <Route path="/overview" element={<Navigate to="/" replace />} />
      <Route path="/usage" element={<Navigate to="/" replace />} />
      <Route path="/cli" element={<Navigate to="/" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </BrowserRouter>,
);
