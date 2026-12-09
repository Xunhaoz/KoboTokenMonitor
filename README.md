# Kobo Token Monitor — Antigravity Quota

自架的單一服務 **Antigravity Quota** 看板，透過官方 Antigravity CLI（`agy`）定期查詢訂閱額度，同時提供 React 網頁看板與固定 **1072 × 1448** 的 Kobo 電子書 PNG。

看板會顯示 Antigravity 的兩個模型群組——**Gemini Models** 與 **Claude and GPT models**——各自的 **5 小時額度** 與 **每週額度** **已使用百分比**（`0%` 綠 → `100%` 紅；無有效資料時顯示 `—`）以及重置時間，並在網頁下方整合顯示統一的 CLI 收集狀態列。

```text
agy -p /usage --output-format json → service/server.mjs → /、/api/dashboard、/status、/healthz、/usage.png
```

## Docker 部署（NAS / 遠端 Linux 主機）

專案提供單一容器的 `Dockerfile` 與 `compose.yaml`（服務名稱 `monitor`，映像 `kobo-antigravity-monitor:local`），內建 Node.js 24、官方 `agy` CLI、`fonts-noto-cjk` 繁體中文字型、`tini` 與遠端無桌面登入工具 `agy-login`，並支援 **`linux/amd64`** 與 **`linux/arm64`**（安裝腳本自動偵測主機架構下載原生 `agy` 執行檔）。

### 1. 準備環境設定（區網 Kobo 連線）

```sh
cp -n .env.example .env
```

預設 `.env` 僅綁定 `BIND_ADDRESS=127.0.0.1`（只允許主機本機存取）。若部署在 NAS 或遠端 Linux 主機上，需讓區域網路內的 Kobo 電子書閱讀器或瀏覽器連線，請編輯 `.env` 將 `BIND_ADDRESS` 設為該主機的**可信區網 IP**（例如 `192.168.1.50`）或 `0.0.0.0`，並依需求調整 `PORT`：

```dotenv
BIND_ADDRESS=192.168.1.50
PORT=8080
```

### 2. 建置映像

```sh
docker compose build
```

### 3. 完成首次 Antigravity OAuth 登入（無桌面 / SSH 適用）

```sh
docker compose run --rm -it monitor agy-login
```

`agy-login` 會自動啟用遠端 SSH OAuth 模式（設定 `SSH_CONNECTION`），操作流程如下：

1. 在終端畫面選擇 **`1. Google OAuth`**。
2. 複製終端顯示的 Google 授權網址，貼到你本機電腦的瀏覽器完成登入與授權。
3. 複製瀏覽器畫面顯示的授權碼，貼回遠端終端並按 Enter。
4. 登入完成進入 CLI 畫面後，輸入 `/exit`（或連按兩次 `Ctrl+D`）離開；`agy-login` 會自動驗證 `/usage` 並確認憑證已寫入持久化 `auth` volume（`/auth`）。

### 4. 啟動監控服務

```sh
docker compose up -d
docker compose logs -f monitor
```

啟動後即可在瀏覽器開啟 `http://<NAS-IP>:8080/` 查看看板，或讓 Kobo 抓取 `http://<NAS-IP>:8080/usage.png`（1072 × 1448 繁體中文 PNG）。

### 5. 檢查狀態、重新登入與切換帳號

- **非互動檢查憑證是否有效**：
  ```sh
  docker compose run --rm monitor agy-login --check
  ```
- **憑證過期重新登入（或在 `agy` 內輸入 `/logout` 登出切換帳號）**：
  ```sh
  docker compose run --rm -it monitor agy-login
  docker compose restart monitor
  ```
  > 服務在執行中時亦可改用 `docker compose exec -it monitor agy-login`。由於認證錯誤會觸發 15 分鐘退避，重新登入後執行 `docker compose restart monitor` 即可立即重新查詢額度。

### 憑證持久化與 NAS 注意事項

- **無需桌面或 D-Bus Keyring**：官方 Linux `agy` CLI 在容器／SSH 無桌面環境下會自動採用內建檔案式憑證儲存，並將所有憑證與設定保存於 `/auth`（對應 `HOME=/auth` 與 XDG 目錄）。
- **重啟與重建保留登入狀態**：Named volumes `auth`（`/auth`）與 `data`（`/data`）在 `docker compose restart`、`docker compose down && docker compose up -d` 及重新 `docker compose build` 時皆會完整保留；僅執行 **`docker compose down -v`** 才會刪除 volumes 並清除已儲存憑證。
- **NAS Bind Mount 權限**：容器預設以非 root 使用者 `node`（UID/GID `1000:1000`）執行。若改用主機資料夾掛載（如 `./auth:/auth`、`./data:/data`），請先確認目錄可由 `1000:1000` 寫入，或在 `compose.yaml` 中設定對應的 `user:`。
- **`GEMINI_API_KEY` 限制**：使用 `GEMINI_API_KEY` 模式不支援 `/usage` 指令查詢 Antigravity 訂閱額度，請使用上方 Google OAuth 登入。

> **存取安全性**
> 所有 HTTP 端點皆為唯讀、免認證，僅限本機或可信區域網路使用；若需跨網存取，請置於既有 VPN 或 HTTPS reverse proxy 後方。

## 本機直接啟動（macOS / Linux）

若要在已安裝並完成登入官方 `agy` CLI 的本機直接執行（例如 macOS 會透過系統 Keychain 與 Antigravity App 共用登入狀態，無需重新登入），需求為 Node.js 24 與已登入的 `agy` CLI（可先用 `agy --version` 與 `agy -p /usage --output-format json` 確認）：

```sh
npm ci
npm run build
npm start
```

本機啟動預設監聽 `0.0.0.0:8080`；若僅供本機瀏覽，可加上 `HOST=127.0.0.1`：

```sh
HOST=127.0.0.1 PORT=8080 npm start
```

啟動後可開啟 `http://127.0.0.1:8080/` 查看網頁看板，或存取 `http://127.0.0.1:8080/usage.png` 取得 Kobo 電子紙圖片。

## 端點說明

| 路徑 | 用途 |
| --- | --- |
| `/` | 單一 Antigravity Quota React 看板（桌面 `>= 768px` 兩欄、窄螢幕單欄，含統一 CLI 狀態列） |
| `/overview`、`/usage`、`/cli` | 相容舊路徑，自動導向 `/` |
| `/api/dashboard` | `schemaVersion: 2` JSON，包含 `service` 與 `antigravity`（`groups[]` 含 `fiveHour`、`weekly` 及 `collection` 狀態） |
| `/status` | 服務與 Antigravity 收集器狀態 JSON |
| `/healthz` | 排程與產圖健康檢查（正常回傳 `200`，未就緒或失敗回傳 `503`） |
| `/usage.png` | 固定 **1072 × 1448** 的 Kobo PNG（`Asia/Taipei` 時區，同分鐘共用快取；新資料使快取失效） |

`/usage.png` 並行下載時會共用單一次產圖；若產圖暫時失敗會保留前一次成功寫入的 PNG，僅在尚無任何快取圖檔時回傳 `503`。Kobo 裝置端仍需定期抓取 `/usage.png` 以刷新畫面。

## 環境變數

| 變數 | 用途 | 預設值 |
| --- | --- | --- |
| `BIND_ADDRESS` | Docker Compose 主機綁定 IP | `127.0.0.1` |
| `PORT` | HTTP 服務埠號 | `8080` |
| `HOST` | Node 服務監聽位址 | `0.0.0.0` |
| `POLL_INTERVAL_SECONDS` | 輪詢間隔秒數（最小 `10`） | `60` |
| `CLI_TIMEOUT_SECONDS` | 單次 `agy` 查詢逾時秒數（最小 `1`） | `45` |
| `DATA_DIR` | 快照 `usage.json` 與 `usage.png` 目錄 | Docker `/data`；本機 `data` |
| `AGY_BIN` | Antigravity CLI 執行檔路徑或指令名稱 | `agy` |
| `KOBO_FONT` | 選用，覆寫 PNG 產圖使用的字型檔路徑 | 系統預設字型 |

背景查詢一律自動帶入 `AGY_CLI_DISABLE_AUTO_UPDATE=true`，避免被動輪詢觸發 CLI 自動更新。

## 輪詢、退避與隱私規則

- **不重疊輪詢**：服務啟動後立即執行第一次查詢，完成後再依 `POLL_INTERVAL_SECONDS` 排程下一輪。前端會依輪詢間隔重新讀取 `/api/dashboard`（背景分頁自動暫停），重新整理頁面或下載 `/usage.png` 都不會直接呼叫 CLI。
- **錯誤退避**：
  - 認證錯誤（`authentication_required`）：固定退避 **15 分鐘**，不反覆重試。
  - 其他錯誤（限流、逾時、查詢失敗）：採 **2、4、8、15 分鐘** 指數退避；若錯誤訊息含可解析的 `Retry-After` 則優先遵守（上限 24 小時）。
- **舊資料保留與過期**：查詢失敗時保留最後一次成功的額度與原始量測時間（`retained: true`），避免畫面歸零；量測時間超過 **10 分鐘** 即標示為資料過期（`stale`）。
- **零敏感資訊保存**：快照與 API 回應均採白名單欄位過濾，不儲存也不對外回傳 token、email、登入憑證或原始 CLI 輸出。

## 開發、手動產圖與測試

```sh
# 啟動 Vite 開發伺服器（代理 API 至本機 8080 port）
npm run dev

# 前端型別檢查與正式建置
npm run build

# 執行完整單元測試（資料模型、收集器、API、HTTP 伺服器與 PNG 產圖）
npm test
```

手動執行 Kobo PNG／SVG 產圖工具（使用 `@resvg/resvg-js`，會同時輸出 `.png` 與同名 `.svg`）：

```sh
# 以範例快照產圖（預設 --at snapshot，時間取快照內的 updatedAt）
node render-dashboard.mjs --input fixtures/usage.json --output output/usage.png

# 以即時快照搭配目前時間產圖
node render-dashboard.mjs --input data/usage.json --at now --output output/usage.png
```

Linux 環境產圖需安裝 Noto CJK 字型（Docker 映像已預裝 `fonts-noto-cjk`），亦可透過 `KOBO_FONT` 指定自訂字型檔。
