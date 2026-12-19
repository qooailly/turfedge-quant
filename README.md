# TurfEdge Quant — 香港賽馬量化分析與正 EV 組合終端

[![Python 3.12+](https://img.shields.io/badge/Python-3.12+-38bdf8?style=flat-square)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/Backend-FastAPI-10b981?style=flat-square)](https://fastapi.tiangolo.com/)
[![React 18 + Vite](https://img.shields.io/badge/Frontend-React%2018%20%2B%20Vite-0ea5e9?style=flat-square)](https://vitejs.dev/)
[![Cloudflare Workers](https://img.shields.io/badge/Live-Cloudflare%20Workers%20%2B%20D1-f38020?style=flat-square)](https://turfedge-quant.hz7dgnyj6w.workers.dev)

**線上實盤網址**：[https://turfedge-quant.hz7dgnyj6w.workers.dev](https://turfedge-quant.hz7dgnyj6w.workers.dev)（部署於 Cloudflare Workers + Static Assets + Cloudflare D1 HKG 節點）

針對香港賽馬會（HKJC）賽制設計嘅**全棧量化分析與正 EV 組合優化終端**。已直接接通 **HKJC 官方中文/英文排位表**、**HKJC GraphQL 即時彩池賠率（WIN / PLA / QIN / FCT）** 同 **香港天文台實時沙田天氣**；如離線或網絡受阻會自動降級至模擬數據模式，唔會崩潰。

---

## 核心功能亮點

1. **官方 HKJC 實盤排位 ＋ 即時賠率串接**（[`backend/hkjc_live.py`](backend/hkjc_live.py)）
   - 自動偵測最新賽日（`ST` / `HV`）及全部場次，並發抓取中英文官方排位表（馬名、騎練、檔位、負磅與見習減磅、評分+/-、排位體重+/-、6次近績、配備、今季獎金、最佳時間）。
   - 透過 HKJC 官方 GraphQL（`info.cld.hkjc.com/graphql/base/`）即時抓取 **獨贏 `WIN`、位置 `PLA`、連贏 `QIN`、二重彩 `FCT`** 全矩陣賠率及各彩池總投注額。
   - 同時接入香港天文台開放數據 API（`data.weather.gov.hk`）取得實時沙田氣溫、雨量與濕度。
   - 內建 SQLite `odds_snapshots` 時間序列儲存，SSE 每 30 秒單例輪詢一次，自動繪製真實賠率走勢。
2. **動態 `α / γ` 兩階段 Benter 融合引擎**（[`backend/quant_engine.py`](backend/quant_engine.py)）
   - 唔再全場鎖死 16% / 84%，改按跑道（草地 vs 全天候 AWT）、班次、**往績覆蓋率**（新馬多自動降 `α`）與執行模式（`Mode A` / `Mode B` / `T-2m Lock`）動態調整權重。
   - 嚴格符合線性公式：`ih_index_v1 = 100.0 + sum(7 項因子)`。
3. **自動「飛大熱」＋ 多注分數凱利組合優化器**
   - 解耦「公眾大熱」與「值博膽馬（`VALUE_ANCHOR`）」。當大熱過熱時（`EV < 0.92` 或 `p_model / p_public < 0.68`）自動標記 `FADED_FAV`，並列對比「傳統大熱連贏平均 EV」與「TurfEdge 正 EV 組合 EV」。
   - 使用遞減 Stern 模型（`l2=0.81, l3=0.68, l4=0.58`）配合**真實 HKJC `QIN` / `FCT` 組合賠率**計算全場 EV 熱力矩陣，並按分數凱利（`1/8`、`1/4`、`1/2`）與全日上限 `daily_cap_hkd` 分配注碼。
   - 無正 EV 場次嚴格輸出 **`PASS ($0)`**。
4. **SQLite 向前滾動回測校準頁 ＋ T-2m 實戰帳本**
   - **「回測校準」**：展示 240 場示範基準集嘅 `Log-Loss`、`Brier Score`、累計盈虧曲線與機率校準曲線（註：此基準集屬示範模擬歷史數據，待累積多季實盤賽績可替換）。
   - **「T-2m 帳本」**：支援鎖定任何實盤場次注單寫入 SQLite，並可輸入實際前四名或模擬賽果一鍵結算 ROI。
5. **工程架構與安全隔離**
   - 全賽日 `GET /api/meeting` 支援 **GZip 壓縮 ＋ 強 `ETag` / HTTP `304`** 條件快取。
   - **單例 SSE（`GET /api/stream/odds`）** 主動推送最新賠率與心跳，避免多用戶重複打爆 HKJC。
   - **讀寫分離**：讀取公開，寫入／同步／鎖定／結算／CSV 覆蓋上傳受 `X-Admin-Token` 與限流保護（預設本地 Token：`turfedge-local-admin`）。
   - **前端 Code Splitting**：次要分頁採 `React.lazy` 動態拆包，純 Vanilla CSS 支援**繁體中文 / EN** 及**深色 / 淺色主題**。

---

## Cloudflare Workers + D1 雲端架構（線上版）

線上版 [https://turfedge-quant.hz7dgnyj6w.workers.dev](https://turfedge-quant.hz7dgnyj6w.workers.dev) 直接運行於 Cloudflare 邊緣節點（免開機、零冷啟、HKG D1 資料庫）：

- **設定檔**：[`cloudflare.config.ts`](cloudflare.config.ts)（`compatibility_date: "2026-12-19"`，啟用 Logs 與 Traces Observability）
- **TypeScript Worker**：[`worker/src/`](worker/src/)
  - `hkjcLive.ts`：改用零重導向（zero-redirect）官方中文排位表網址 `https://racing.hkjc.com/zh-hk/local/information/racecard` 並配合併發上限 4，全賽日 11 場排位＋11 場 GraphQL 賠率＋HKO 天氣共 **23 個 subrequests**（遠低於 Cloudflare 免費版 50 上限）
  - `quantEngine.ts`：完整移植兩階段 Benter 融合引擎、中文班次動態權重及 240 場示範回測
  - `d1Storage.ts`：使用 **Cloudflare D1**（`turfedge-quant-db`）持久化 `t2m_audit_ledger`、`custom_overlays` 及 `odds_snapshots`
  - `index.ts`：邊緣快取（60s）、強 `ETag` / HTTP `304`、Web Crypto timing-safe `X-Admin-Token` 驗證及 `env.ASSETS` SPA 回退
- **管理密鑰輪換**：預設 `TURFEDGE_ADMIN_TOKEN` 為 `turfedge-local-admin`，可隨時喺 Cloudflare Dashboard 嘅 Worker Secrets 更改。

---

## 本地一鍵啟動

```bash
git clone https://github.com/qooailly/turfedge-quant.git
cd turfedge-quant
chmod +x start.sh
./start.sh
```
打開 `http://127.0.0.1:8000` 即可自動抓取最新 HKJC 實盤排位與即時賠率！

### 開發模式（雙終端）
```bash
# Terminal 1: FastAPI 後端
python3 -m uvicorn backend.api:app --reload --port 8000

# Terminal 2: Vite 前端（自動代理 /api -> 8000）
cd frontend && npm install && npm run dev
```

### 環境變數（選填）
| 變數名稱 | 預設值 | 說明 |
| :--- | :--- | :--- |
| `TURFEDGE_ADMIN_TOKEN` | `turfedge-local-admin` | 寫入／同步／T-2m 鎖定端點嘅 `X-Admin-Token` |
| `TURFEDGE_LIVE_POLL_SECONDS` | `30` | SSE 自動向 HKJC 輪詢即時賠率嘅最小間隔（秒） |
| `TURFEDGE_FORCE_SEED` | `0` | 設為 `1` 可強制使用離線模擬賽日數據測試 |
| `BETFAIR_APP_KEY` | *(未設定)* | 選填；預設誠實留空海外賠率，僅使用 HKJC 本地彩池 |

---

## 測試

```bash
python3 -m unittest backend/tests/test_engine_and_api.py -v
```

## 誠實聲明
- 排位表、馬匹資料、即時 `WIN`/`PLA`/`QIN`/`FCT` 賠率、彩池投注額及沙田天氣為 **實盤公開官方數據**。
- Stage 1 基礎評分暫由官方排位欄位（6次近績、評分、負磅、減磅、配備、騎練、距上場日數等）推算，尚未接入 HKJC 過往 400m 分段存檔、試閘、獸醫及馬報 PDF。
- 「回測校準」頁嘅 240 場歷史回測屬於**模擬基準示範集**，供展示校準與回撤分析架構之用，唔代表真實過去派彩結果。本專案僅供量化研究與個人參考。
