# TurfEdge Quant — 香港賽馬量化分析與正 EV 組合終端

[![Python 3.12+](https://img.shields.io/badge/Python-3.12+-38bdf8?style=flat-square)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/Backend-FastAPI-10b981?style=flat-square)](https://fastapi.tiangolo.com/)
[![React 18 + Vite](https://img.shields.io/badge/Frontend-React%2018%20%2B%20Vite-0ea5e9?style=flat-square)](https://vitejs.dev/)
[![Cloudflare Workers](https://img.shields.io/badge/Live-Cloudflare%20Workers%20%2B%20D1-f38020?style=flat-square)](https://turfedge-quant.hz7dgnyj6w.workers.dev)

**線上實盤網址**：[https://turfedge-quant.hz7dgnyj6w.workers.dev](https://turfedge-quant.hz7dgnyj6w.workers.dev)（部署於 Cloudflare Workers + Static Assets + Cloudflare D1 HKG 節點）

針對香港賽馬會（HKJC）賽制設計嘅**全棧量化分析、全卡投注部署與正 EV 組合終端**（現為 **進階版 v3.0**）。已直接接通 **HKJC 官方中文/英文排位表**、**HKJC GraphQL 即時彩池賠率（WIN / PLA / QIN / QPL / FCT ＋ 官方 TT / DT / TBL 賽程）**、**實測歷史沿途走位、400m/200m 分段時間與試閘評述**（Cloudflare D1 持久化 ＋ 每 15 分鐘 Cron 自動分批同步），以及 **香港天文台實時沙田天氣**；如離線或網絡受阻會自動降級至模擬數據模式，唔會崩潰。

---

## 核心功能亮點

1. **官方 HKJC 實盤排位 ＋ 即時賠率、多寶過關賽程與進階分段串接**（[`backend/hkjc_live.py`](backend/hkjc_live.py) / [`worker/src/hkjcLive.ts`](worker/src/hkjcLive.ts) / [`worker/src/hkjcAdvanced.ts`](worker/src/hkjcAdvanced.ts)）
   - 自動偵測最新賽日（`ST` / `HV`）及全部場次，並發抓取官方排位表（馬名、騎練、檔位、負磅與見習減磅、評分+/-、排位體重+/-、6次近績、配備、今季獎金、最佳時間）。
   - **進階版 v3.0 實測資料引擎**（[`backend/hkjc_advanced.py`](backend/hkjc_advanced.py) / [`worker/src/hkjcAdvanced.ts`](worker/src/hkjcAdvanced.ts)）：自動抓取官方馬匹往績表 **實測沿途走位**（判定真實跑法 `SPD`/`OP`/`EP`/`PCK`/`LP`/`C`）、**400m / 200m 分段時間**（含末段 400m vs 同場優勢及最後 200m 疲勞值）及 **官方試閘評述（`btresult`）**，分批寫入 SQLite / D1（`horse_advanced_profiles`、`race_sectional_cache`、`advanced_sync_meta`）。
   - 透過 HKJC 官方 GraphQL（`info.cld.hkjc.com/graphql/base/`）即時抓取 **獨贏 `WIN`、位置 `PLA`、連贏 `QIN`、位置 Q `QPL`、二重彩 `FCT`** 全矩陣賠率及各彩池總投注額，並以單一 GraphQL 查詢取得官方 **`三T (TT)`、`孖T (DT)`、`三寶 (TBL)`** 賽程組合。
   - 同時接入香港天文台開放數據 API（`data.weather.gov.hk`）取得實時沙田氣溫、雨量與濕度。
   - 內建 SQLite / D1 `odds_snapshots` 時間序列儲存，本地 FastAPI SSE 每 30 秒單例輪詢一次，自動繪製真實賠率走勢。
2. **動態 `α / γ` 兩階段 Benter 融合引擎 v3.0**（[`backend/quant_engine.py`](backend/quant_engine.py) / [`worker/src/quantEngine.ts`](worker/src/quantEngine.ts)）
   - 唔再全場鎖死 16% / 84%，改按跑道（草地 vs 全天候 AWT）、班次、**往績覆蓋率**（新馬多自動降 `α`）與執行模式（`Mode A` / `Mode B` / `T-2m Lock`）動態調整權重。
   - 接入實測 400m/200m 分段加成至 `base_form_vs_par`（嚴格保持 `ih_index_v1 = 100.0 + sum(7 項因子)` 恆等式），當半數以上出賽馬具備實測往績時自動輸出 `實測步速` 標籤。
3. **全卡投注部署（`全卡部署`）**（[`frontend/src/components/ExecutiveSummary.tsx`](frontend/src/components/ExecutiveSummary.tsx)）
   - **六環彩（尾六場）**：內建 `核心省本版`（自動鎖定強勢單膽場次）與 `雙選穩健版` 雙模式切換、注數／`$10` 標準與靈活玩成本試算、六關全中率與一鍵複製。
   - **三T（官方 `TT` 場次，如 `R5·R6·R7`）**：自動輸出每關 1 膽 4 腳部署、`216` 注標準與靈活玩預算（`$432`）及三關全中機率。
   - **孖T / 三寶 / 孖寶切換器**：依 HKJC 官方 `DT` / `TBL` / `DBL` 賽程列出全部過關組合並支援複製注單。
   - **全卡心水與彩池部署總表（`R1–R11`）**：一覽每場膽馬、4 隻配腳、命中率／最低平均賠率，點擊 **`投注部署`** 直跳單場構建器。
   - **全卡獨贏／位置／位置 Q 值博觀察名單 Top 10**。
4. **單場 7 彩池「投注部署 & EV 矩陣」與互動注單構建器**（[`frontend/src/components/BetBuilderView.tsx`](frontend/src/components/BetBuilderView.tsx) / [`frontend/src/utils/sternPools.ts`](frontend/src/utils/sternPools.ts)）
   - 左側顯示 **獨贏・位置合理賠率與值博率表** 及可切換 **`QIN` / `QPL` / `FCT`** 的全配對矩陣（點擊格子即睇詳情及一鍵「加入注單」）。
   - 右側黏貼式 **互動注單構建器** 支援全部 7 個彩池：**`連贏 (QIN)`、`位置Q (QPL)`、`二重彩 (FCT)`、`單T (TRI)`、`三重彩 (TCE)`（支援「膽拖第一名」/「膽拖任意名次」）、`四連環 (FF)`、`四重彩 (QTT)`**。
   - 瀏覽器端精確遞減 Stern 模型（`l2=0.81, l3=0.68, l4=0.58`）即時重算注數、命中率（含 `QPL` 期望中注數與至少中 1 對）、`+5%` 最低均賠／`$10` 保本派彩，並內建官方 **HKJC 靈活玩規例驗證** 與一鍵複製注單摘要。
5. **單場「賽事模擬器」（10,000 / 100,000 次實測分段物理蒙地卡羅）**（[`frontend/src/components/RaceSimulatorView.tsx`](frontend/src/components/RaceSimulatorView.tsx) / [`frontend/src/utils/raceSimulator.ts`](frontend/src/utils/raceSimulator.ts)）
   - 瀏覽器本地零配置 Gumbel-Max 模擬引擎，支援一鍵切換 **`10,000 次`** / **`100,000 次`**、**步速劇本**（自動推估／偏慢利前／正常／偏快利後）與**情境波幅**（靜態 `0×`／標準 `1×`／高波幅 `1.5×`）。
   - 進階版 v3.0 升級為 **實測分段物理模型**：當馬匹具備實測 `advanced_profile` 時，直接以連續前段/後段分段指標計算步速劇本加成，並收窄不確定度波幅 `σ`（`≥ 2` 場分段數據時下修至最低 `0.06`）；新馬或無實測分段馬則維持排位估算與較高 `σ`。
   - 即時輸出：**實測分段引擎徽章**、**最常見頭馬**、**抗劇本最穩膽馬**、**6 大彩池 Top 10 最常出現賽果排行**（`FCT` / `QIN` / `TCE` / `TRI` / `QTT` / `FF`，其中 `QIN`/`FCT` 直接顯示實盤賠率與 EV），以及**各馬實測沿途走位、末段 400m（vs 同場）、1st–4th 名次堆疊分佈條、慢/正/快步速勝率對照與不確定度波幅 `σ`**。
6. **自動「飛大熱」＋ 多注分數凱利組合優化器**
   - 解耦「公眾大熱」與「值博膽馬（`VALUE_ANCHOR`）」。當大熱過熱時（`EV < 0.92` 或 `p_model / p_public < 0.68`）自動標記 `FADED_FAV`，並列對比「傳統大熱連贏平均 EV」與「TurfEdge 正 EV 組合 EV」。
   - 使用真實 HKJC `QIN` / `QPL` / `FCT` 組合賠率計算全場 EV 熱力矩陣，並按分數凱利（`1/8`、`1/4`、`1/2`）與全日上限 `daily_cap_hkd` 分配注碼；無正 EV 場次嚴格輸出 **`PASS ($0)`**。
7. **SQLite / D1 向前滾動回測校準頁 ＋ T-2m 實戰帳本**
   - **「回測校準」**：展示 240 場示範基準集嘅 `Log-Loss`、`Brier Score`、累計盈虧曲線與機率校準曲線（註：此基準集屬示範模擬歷史數據，待累積多季實盤賽績可替換）。
   - **「T-2m 帳本」**：支援鎖定任何實盤場次注單寫入 SQLite / D1，並可輸入實際前四名或模擬賽果一鍵結算 ROI。
8. **工程架構與安全隔離**
   - 全賽日 `GET /api/meeting` 支援 **GZip 壓縮 ＋ 強 `ETag` / HTTP `304`** 條件快取。
   - **單例 SSE（`GET /api/stream/odds`）** 主動推送最新賠率與心跳，避免多用戶重複打爆 HKJC。
   - **讀寫分離**：讀取公開，寫入／同步／鎖定／結算／CSV 覆蓋上傳受 `X-Admin-Token` 與限流保護（預設本地 Token：`turfedge-local-admin`）。
   - **前端 Code Splitting**：次要分頁採 `React.lazy` 動態拆包，純 Vanilla CSS 支援**繁體中文 / EN** 及**深色 / 淺色主題**。

---

## Cloudflare Workers + D1 + Cron 雲端架構（線上版 v3.0）

線上版 [https://turfedge-quant.hz7dgnyj6w.workers.dev](https://turfedge-quant.hz7dgnyj6w.workers.dev) 直接運行於 Cloudflare 邊緣節點（免開機、零冷啟、HKG D1 資料庫）：

- **設定檔**：[`cloudflare.config.ts`](cloudflare.config.ts)（`compatibility_date: "2026-12-19"`，啟用 Logs / Traces Observability 與 Cron Trigger `*/15 * * * *`）
- **TypeScript Worker**：[`worker/src/`](worker/src/)
  - `hkjcLive.ts`：改用零重導向（zero-redirect）官方中文排位表網址 `https://racing.hkjc.com/zh-hk/local/information/racecard` 並配合併發上限 4，全賽日 11 場排位＋11 場 GraphQL 賠率（`WIN`/`PLA`/`QIN`/`QPL`/`FCT`）＋1 次 `TT`/`DT`/`TBL` 賽程查詢＋HKO 天氣共 **24 個 subrequests**（0 重導向，遠低於 Cloudflare 免費版 50 上限）
  - `hkjcAdvanced.ts`：三階段分批抓取（`horses` → `sectionals` → `barrier_trials`，每批最多 16 頁、併發 4），由 Cloudflare Cron Trigger 每 15 分鐘自動排隊補齊（或於管理抽屜手動觸發 `POST /api/admin/sync/advanced`），避免觸碰 Worker 單請求 subrequest 上限
  - `quantEngine.ts`：完整移植兩階段 Benter 融合引擎 v3.0（含實測分段加成與步速標籤）、精確遞減 Stern 七彩池數學、全卡 `meeting_deployment`（六環彩／3T／孖T／三寶／孖寶）及 240 場示範回測
  - `d1Storage.ts`：使用 **Cloudflare D1**（`turfedge-quant-db`）持久化 `t2m_audit_ledger`、`custom_overlays`、`odds_snapshots`、`horse_advanced_profiles`、`race_sectional_cache` 與 `advanced_sync_meta`
  - `index.ts`：邊緣快取（60s）、強 `ETag` / HTTP `304`、Web Crypto timing-safe `X-Admin-Token` 驗證、`scheduled()` Cron 處理器及 `env.ASSETS` SPA 回退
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
- 排位表、馬匹資料、即時 `WIN`/`PLA`/`QIN`/`QPL`/`FCT` 賠率、官方 `TT`/`DT`/`TBL` 過關賽程、彩池投注額、沙田天氣、過往沿途走位、400m/200m 分段時間及官方試閘頁面（`btresult`）均為 **實盤公開官方數據**。
- 新馬或未曾喺港出賽馬匹暫無 HKJC 往績及分段紀錄，系統會誠實標記為 `ESTIMATED` 並喺模擬器維持較高不確定度 `σ`。`btresult` 單次只展示最新試閘日，需隨 Cron 持續累積方能覆蓋更多即將出賽馬匹。
- 尚未接入獸醫報告、晨操快跳及馬報 PDF；`BETFAIR_APP_KEY` 未設定時僅採用 HKJC 本地彩池。
- `TRI`（單T）／`TCE`（三重彩）／`FF`（四連環）／`QTT`（四重彩）官方並無開放逐組實時派彩 API，因此頁面改用遞減 Stern 模型輸出命中機率、`$10` 保本派彩與 `+5%` 目標門檻，唔會假裝實盤賠率。
- 「回測校準」頁嘅 240 場歷史回測屬於**模擬基準示範集**，供展示校準與回撤分析架構之用，唔代表真實過去派彩結果。本專案僅供量化研究與個人參考。
