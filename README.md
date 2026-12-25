# TurfEdge Quant — 香港賽馬量化分析與正 EV 組合終端

[![Python 3.12+](https://img.shields.io/badge/Python-3.12+-38bdf8?style=flat-square)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/Backend-FastAPI-10b981?style=flat-square)](https://fastapi.tiangolo.com/)
[![React 18 + Vite](https://img.shields.io/badge/Frontend-React%2018%20%2B%20Vite-0ea5e9?style=flat-square)](https://vitejs.dev/)
[![Cloudflare Workers](https://img.shields.io/badge/Live-Cloudflare%20Workers%20%2B%20D1-f38020?style=flat-square)](https://turfedge-quant.hz7dgnyj6w.workers.dev)

**線上實盤網址**：[https://turfedge-quant.hz7dgnyj6w.workers.dev](https://turfedge-quant.hz7dgnyj6w.workers.dev)（部署於 Cloudflare Workers + Static Assets + Cloudflare D1 HKG 節點）

針對香港賽馬會（HKJC）賽制設計嘅**全棧量化分析、全卡投注部署與正 EV 組合終端**（現為 **v5.1.1 雙引擎版：六維量化盲評 12 分 ＋ 值博黑馬 ＋ Benter 融合**）。採用 3 套低飽和無陰影主題（`午夜 Midnight` / `炭灰 Carbon` / `象牙 Ivory`）、3 層精簡頂欄（`108px`）、歷史賽日下拉切換器、精簡當日形勢與騎練手風條、預設 **`融合版`** 的三視圖 5 卡切換（`融合版` / `六維盲評 12分` / `值博黑馬`）、單行策略摘要、`簡潔 / 完整` 馬表密度切換及單排 9 彩池派彩表。已直接接通 **HKJC 官方中文/英文排位表**、**HKJC GraphQL 即時彩池賠率（WIN / PLA / QIN / QPL / FCT ＋ 官方 TT / DT / TBL 賽程，開頁時當前場次每 10 秒自動刷新）**、**實測歷史沿途走位、400m/200m 分段時間與試閘評述**、**臨開跑前 3–5 分鐘自動鎖膽腳（T-5m～T-3m）**、**完場官方賽果與全部 9 個彩池派彩自動回寫**，以及 **按場地自動對應嘅香港天文台實時天氣與 10 分鐘風向風速（`ST` 沙田站 / `HV` 跑馬地・天文台總部・灣仔・京士柏/北角/中環碼頭）**；配合 Cloudflare D1 持久化、寫入節流與邊緣快取抗免費額度超限。

---

## 核心功能亮點

1. **官方 HKJC 實盤排位 ＋ 完場防漂移歸檔 ＋ 賽日全生命週期**（[`backend/hkjc_live.py`](backend/hkjc_live.py) / [`backend/hkjc_results.py`](backend/hkjc_results.py) / [`worker/src/hkjcLive.ts`](worker/src/hkjcLive.ts) / [`worker/src/hkjcResults.ts`](worker/src/hkjcResults.ts)）
   - 自動偵測最新賽日（`ST` / `HV`）及全部場次，並發抓取官方排位表（馬名、騎練、檔位、負磅與見習減磅、評分+/-、排位體重+/-、6次近績、配備、今季獎金、最佳時間）。
   - **修正完場後 R1 變 R2 錯誤**：HKJC 預設 `racecard` 頁面喺 R1 跑完後會自動跳去第 2 場。v4.0 新增 `parseLandingRaceNo()` 精準校驗場次編號，並以 D1 / SQLite `meeting_card_archive` 作為永久排位底稿，保證完場場次永遠保留原始場次名稱與馬匹資料。
   - **臨開跑前 3–5 分鐘自動鎖定實膽與配腳（`T-5m～T-3m`）**：Cloudflare Cron Trigger 每 2 分鐘自動檢查各場開跑時間，進入開跑前 3–5 分鐘窗口時即拉最新 HKJC GraphQL 即時賠率，重算並**不可變地鎖定**該場最終 `膽` 及 4 隻 `腳` 寫入 `race_pre_race_locks`。
   - **完場完整賽果與 9 大彩池派彩**：自動抓取 HKJC `localresults` 完整名次表（全部出賽馬名次、沿途走位、時間、賠率）及全部 9 個官方彩池派彩（`WIN`、`PLA`、`QIN`、`QPL`、`FCT`、`TRI`、`TCE`、`FF`、`QTT`），並即場檢核命中情況及自動結算 `t2m_audit_ledger`。
   - **獨立永久歸檔與數據回饋閉環**：每次完場賽果與績效獨立寫入 `race_official_results` 與 `historical_race_performance`，同時自動回寫新跑完賽事嘅沿途走位與 400m/200m 分段時間至 `horse_advanced_profiles` / `race_sectional_cache`，並以收縮加權計算當日與歷史 **實測場地/步速偏差（Empirical Track Bias）** 反哺餘下場次及日後分析。
   - **進階版實測資料引擎**（[`backend/hkjc_advanced.py`](backend/hkjc_advanced.py) / [`worker/src/hkjcAdvanced.ts`](worker/src/hkjcAdvanced.ts)）：自動抓取官方馬匹往績表 **實測沿途走位**（判定真實跑法 `SPD`/`OP`/`EP`/`PCK`/`LP`/`C`）、**400m / 200m 分段時間**（含末段 400m vs 同場優勢及最後 200m 疲勞值）及 **官方試閘評述（`btresult`）**。
   - 透過 HKJC 官方 GraphQL（`info.cld.hkjc.com/graphql/base/`）即時抓取 **獨贏 `WIN`、位置 `PLA`、連贏 `QIN`、位置 Q `QPL`、二重彩 `FCT`** 全矩陣賠率及各彩池總投注額，並以單一 GraphQL 查詢取得官方 **`三T (TT)`、`孖T (DT)`、`三寶 (TBL)`** 賽程組合。
   - 同時接入香港天文台開放數據 API（`data.weather.gov.hk`）取得實時沙田氣溫、雨量與濕度；內建 `odds_snapshots` 時間序列儲存與本地 SSE 輪詢。
2. **動態 `α / γ` 兩階段 Benter 融合引擎 v4.0**（[`backend/quant_engine.py`](backend/quant_engine.py) / [`worker/src/quantEngine.ts`](worker/src/quantEngine.ts)）
   - 唔再全場鎖死 16% / 84%，改按跑道（草地 vs 全天候 AWT）、班次、**往績覆蓋率**（新馬多自動降 `α`）、**實測場地/步速偏差先驗**與執行模式（`Mode A` / `Mode B` / `T-2m Lock`）動態調整權重與修正。
   - 接入實測 400m/200m 分段加成至 `base_form_vs_par`（嚴格保持 `ih_index_v1 = 100.0 + sum(7 項因子)` 恆等式），當半數以上出賽馬具備實測往績時自動輸出 `實測步速` 標籤。
   - 修復 Worker 端 Stage-2 `p_final` 歸一化與 EV / 合理賠率計算誤差，確保 `sum(p_final) ≈ 1.0000` 及回測 Log-Loss 與後端 Python 完全一致。
3. **全卡投注部署（`全卡部署`）**（[`frontend/src/components/ExecutiveSummary.tsx`](frontend/src/components/ExecutiveSummary.tsx)）
   - **六環彩（尾六場）**：內建 `核心省本版`（自動鎖定強勢單膽場次）與 `雙選穩健版` 雙模式切換、注數／`$10` 標準與靈活玩成本試算、六關全中率與一鍵複製。
   - **三T（官方 `TT` 場次，如 `R5·R6·R7`）**：自動輸出每關 1 膽 4 腳部署、`216` 注標準與靈活玩預算（`$432`）及三關全中機率。
   - **孖T / 三寶 / 孖寶切換器**：依 HKJC 官方 `DT` / `TBL` / `DBL` 賽程列出全部過關組合並支援複製注單。
   - **全卡心水與彩池部署總表（`R1–R11`）**：一覽每場狀態（`完場 1-6-11-12`／`已鎖`／`未開跑`）、膽馬、4 隻配腳、命中率／最低平均賠率，點擊 **`投注部署`** 直跳單場構建器。
   - **全卡獨贏／位置／位置 Q 值博觀察名單 Top 10**。
4. **單場 7 彩池「投注部署 & EV 矩陣」與互動注單構建器**（[`frontend/src/components/BetBuilderView.tsx`](frontend/src/components/BetBuilderView.tsx) / [`frontend/src/utils/sternPools.ts`](frontend/src/utils/sternPools.ts)）
   - 左側顯示 **獨贏・位置合理賠率與值博率表** 及可切換 **`QIN` / `QPL` / `FCT`** 的全配對矩陣（點擊格子即睇詳情及一鍵「加入注單」）。
   - 右側黏貼式 **互動注單構建器** 支援全部 7 個彩池：**`連贏 (QIN)`、`位置Q (QPL)`、`二重彩 (FCT)`、`單T (TRI)`、`三重彩 (TCE)`（支援「膽拖第一名」/「膽拖任意名次」）、`四連環 (FF)`、`四重彩 (QTT)`**。
   - 瀏覽器端精確遞減 Stern 模型（`l2=0.81, l3=0.68, l4=0.58`）即時重算注數、命中率（含 `QPL` 期望中注數與至少中 1 對）、`+5%` 最低均賠／`$10` 保本派彩，並內建官方 **HKJC 靈活玩規例驗證** 與一鍵複製注單摘要。
5. **單場「賽事模擬器」（10,000 / 100,000 次實測分段物理蒙地卡羅）**（[`frontend/src/components/RaceSimulatorView.tsx`](frontend/src/components/RaceSimulatorView.tsx) / [`frontend/src/utils/raceSimulator.ts`](frontend/src/utils/raceSimulator.ts)）
   - 瀏覽器本地零配置 Gumbel-Max 模擬引擎，支援一鍵切換 **`10,000 次`** / **`100,000 次`**、**步速劇本**（自動推估／偏慢利前／正常／偏快利後）與**情境波幅**（靜態 `0×`／標準 `1×`／高波幅 `1.5×`）。
   - 實測分段物理模型：當馬匹具備實測 `advanced_profile` 時，直接以連續前段/後段分段指標計算步速劇本加成，並收窄不確定度波幅 `σ`（`≥ 2` 場分段數據時下修至最低 `0.06`）；新馬或無實測分段馬則維持排位估算與較高 `σ`。
   - 即時輸出：**實測分段引擎徽章**、**最常見頭馬**、**抗劇本最穩膽馬**、**6 大彩池 Top 10 最常出現賽果排行**（`FCT` / `QIN` / `TCE` / `TRI` / `QTT` / `FF`），以及**各馬實測沿途走位、末段 400m（vs 同場）、1st–4th 名次堆疊分佈條、慢/正/快步速勝率對照與不確定度波幅 `σ`**。
6. **自動「飛大熱」＋ 多注分數凱利組合優化器**
   - 解耦「公眾大熱」與「值博膽馬（`VALUE_ANCHOR`）」。當大熱過熱時（`EV < 0.92` 或 `p_model / p_public < 0.68`）自動標記 `FADED_FAV`，並列對比「傳統大熱連贏平均 EV」與「TurfEdge 正 EV 組合 EV」。
   - 使用真實 HKJC `QIN` / `QPL` / `FCT` 組合賠率計算全場 EV 熱力矩陣，並按分數凱利（`1/8`、`1/4`、`1/2`）與全日上限 `daily_cap_hkd` 分配注碼；無正 EV 場次嚴格輸出 **`PASS ($0)`**。
7. **獨立保存實戰賽果歸檔 ＋ 回測校準頁 ＋ T-2m 實戰帳本**
   - **「回測校準」**：頂部新增 **「獨立保存實戰賽果歸檔與模型校準」** 區塊（`GET /api/results-archive`），即時統計所有已歸檔真實場次嘅膽馬勝出/上名率、1 膽 4 腳 `QIN`/`QPL`/`TRI` ROI 與真實 `Log-Loss` / `Brier Score` 對比市場表現；下方保留 240 場模擬示範基準集供架構對照。
   - **「T-2m 帳本」**：支援鎖定任何實盤場次注單寫入 SQLite / D1，並可於完場時由系統自動結算或手動輸入實際前四名結算 ROI。
8. **工程架構與安全隔離**
   - 全賽日 `GET /api/meeting` 支援 **GZip 壓縮 ＋ 強 `ETag` / HTTP `304`** 條件快取，前端於賽日自動進行智慧輪詢（開跑窗口 30 秒／平日 90 秒）。
   - **單例 SSE（`GET /api/stream/odds`）** 主動推送最新賠率與心跳，避免多用戶重複打爆 HKJC。
   - **讀寫分離**：讀取公開，寫入／同步／鎖定／結算／`POST /api/admin/sync/lifecycle`／CSV 覆蓋上傳受 `X-Admin-Token` 與限流保護，**只讀取 Secret `ADMIN_TOKEN`（無預設密碼；未設定時 fail-closed 回傳 HTTP `500`，錯誤權杖回傳 `401`）**。
   - **前端 Code Splitting**：次要分頁採 `React.lazy` 動態拆包，純 Vanilla CSS 支援**繁體中文 / EN** 及**深色 / 淺色主題**。

---

## Cloudflare Workers + D1 + Cron 雲端架構（線上版 v5.1.1）

線上版 [https://turfedge-quant.hz7dgnyj6w.workers.dev](https://turfedge-quant.hz7dgnyj6w.workers.dev) 直接運行於 Cloudflare 邊緣節點（免開機、零冷啟、HKG D1 資料庫）：

- **v5.1 / v5.1.1 五項關鍵修復與實戰升級**：
  - **【P0 安全】移除明文預設管理權杖**：前端已完全移除 `turfedge-local-admin` 提示及「填入預設」按鈕；後端（Worker 與 FastAPI）均只讀環境變數 / Secret `ADMIN_TOKEN`（無 hardcoded fallback，亦唔再接受舊 `TURFEDGE_ADMIN_TOKEN`）。未設定 Secret 時，所有寫入端點一律回傳 HTTP `500`。
  - **【P0 數據同步與歸檔】統一「回測校準」與「帳本」＋ 歷史賽日切換器**：兩頁統一讀取同一份真實賽果歸檔（`/api/results-archive` 與 `/api/audit-ledger`），並清楚區分「真實實戰紀錄」同「模擬歷史示範集（240 場）」。新增頂欄 **歷史賽日下拉選單**（`GET /api/meetings/history`）可隨時切換 `2026-12-23 HV (9/9)` 與 `2026-12-20 ST (11/11)`（共 **20 場** 真實賽果）。同時修復 D1 免費層寫入節流（避免 `odds_snapshots` 無上限寫入耗盡額度）並加入 Edge-cached hydration 即時補齊漏場；當 D1 寫入額度於每日 00:00 UTC（香港 08:00）重設後，會自動持久化並清理舊 `2026-12-16` 示範帳本記錄。
  - **【P1 策略過濾】投注部署配對矩陣最低命中率過濾（預設開啟）**：預設開啟 **`QIN ≥ 2.0%`**、`QPL ≥ 5.0%`、`FCT ≥ 1.0%` 過濾開關，自動壓暗低於門檻嘅長尾冷配噪音（例如 `<1%` / 300x+），並保留手動關閉檢視全部組合嘅選項。
  - **【P1 天氣站點修正】按場地自動對應 HKO 站點**：`沙田 (ST)` 使用沙田站天氣與風速；`跑馬地 (HV)` 使用跑馬地／香港天文台總部氣溫濕度、灣仔雨量及京士柏／北角／中環碼頭風速，杜絕地名錯配。
  - **【P2 實戰加分功能】`⚠️ 異常位飛` 高亮 ＋ 單場 JSON 匯出**：即時獨贏 `>= 6.0` 且位置 `<= 2.0` 自動於「賽事總覽」訊號欄與標題列加上 `⚠️ 異常位飛` 標籤；新增 **`複製完整 JSON`** 按鈕及唯讀端點 `GET /api/race/:raceNo/export`，匯出該場所有馬匹檔位、跑法、純模型評分（100 基準）、模型%、彩池%、賠率、EV 及訊號。
  - **【v5.1.1 派彩解析修正】**：修正 HKJC `localresults` 表格匹配邏輯（排除已解析之名次表 `resultTable`，優先匹配含「勝出組合／彩池」之派彩表），避免馬名含「派彩」（如 `2026-12-23 HV R9` 頭馬 `#5 幸運派彩`）導致漏抓官方派彩。

- **v5.0 雙引擎升級（嚴格「先六維盲評 12 分・後揭賠率」＋ 值博黑馬 ＋ Benter 融合）**：
  - **六維量化盲評（滿分 12 分）**：評分階段（`D1 近績級數/3`、`D2 步速＋跑道＋天氣/3`、`D3 試閘＋配備＋狀態/2`、`D4 騎練＋當日 O/E 手風/2`、`D5 地況＋途程血統/1`、`D6 負磅＋檔位/1`）嚴格零讀取任何賠率欄位（`tote_odds`/`place_odds`/`p_public`/`aus_odds`/`p_final`），先排出 `blind_rank` 與 `total_12`；後揭賠率僅用於 Overlay 分級調注、異常聰明位置飛偵測及結構審計，絕不改寫盲評分數。
  - **因果檔位斷層硬扣分（Draw Cliff）**：同賽日同跑道分組（`Turf` / `Turf_Straight` / `AWT`）一旦連續 `≥ 2` 場出現內欄（1–3 檔）或外檔（9+ 檔）前三甲全滅，即自動對逆偏差檔位強制扣減 **`-1.75` 分**並剔除出正式膽位。
  - **香港天文台實時風向與高濕重磅修正**：接入 HKO 10 分鐘風向風速 CSV（沙田／京士柏，判定 `HEADWIND` 逆風利後上／`TAILWIND` 順風利放頭／`CROSSWIND` 側風）及高濕度（`≥ 80%`）對重磅長途馬（`≥ 1600m`、`≥ 1150 磅`）之減分。
  - **條件式體重急減**：僅「體重暴跌 `≥ 20` 磅＋近兩仗連敗雙位數」標記健康警號重扣（`HEALTH_DROP`）；剛入前四則判「去肥收身」（`TRIMMED_FIT`）。
  - **異常位置飛・5% 回飛警號・雙引擎共振**：自動識別「獨贏 `≥ 6` 倍且位置 `≤ 2.0` 倍」聰明位置飛並優先納入三T／孖T 配腳；偵測臨場回飛 `> 5%`（`tote_odds / ref_odds > 1.0526`）提示「減注唔換馬」；當六維 Top 3 與「值博黑馬」純模型 EV Top 3 重疊時標示 **`★ 共振`**。
  - **三視圖 5 卡切換（預設保持 `融合版`）**：支援切換 `融合版` / `六維盲評 12分` / `值博黑馬`；右側詳情頁新增 6 格 `sixd-grid` 分數卡與訊號徽章。
  - **六環彩 `六維雙選 (2×6)`・三T 防疊檔・粵語全日 Markdown 卡**：全卡部署新增每關六維 Top 2（不設單膽）模式、三T 未確認極利內欄前防 1–2 檔同作雙膽，以及一鍵生成符合 HKJC 流程規格嘅 **`粵語全日卡`** 預覽與複製 Modal。
  - **可選潘頓／蔡明紹限制（預設關閉）**：於設定抽屜提供 `#exclude-pc-toggle`（`exclude_pc`），預設關閉；手動開啟後，香港本地潘頓／蔡明紹將自動降為意見膽，正式膽順延至六維次高分合資格馬。
  - **Focus3 盲評頭馬覆蓋審計**：回測校準頁新增 `Focus3` 覆蓋率 KPI 與逐場 `structure_hole_zh` 結構洞檢核（明確標註 `Cover ≠ 兌現`）。
- **v4.2 因果當日形勢與騎練手風（Strictly Causal `r.race_no < current`）**：
  - **跑道分組偏差（`Turf` / `Turf_Straight` / `AWT`）**：將沙田草地 1000m 直路賽（`Turf_Straight`）同轉彎草地賽（`Turf`）及泥地全天候（`AWT`）分開計算當日內外欄偏差（`theta_rail`）與前後步速偏差（`theta_pace`），避免直路外檔強勢污染轉彎場次。
  - **當日騎練超預期手風（Zero-Sum O/E Form）**：由之前已完場場次計算每位騎師與練馬師嘅 `實際得分（冠1.0/亞0.45/季0.25/殿0.10）− 市場預期得分（p_win_mkt × 1.80）`，經 Empirical Bayes 收縮（`rides + 5`）併入 Stage-1 第 7 因子 `connection_surface_delta`（騎師上限 `±1.2`、練馬師上限 `±1.5`），嚴格保持 `ih_index_v1 = 100.0 + sum(7 項因子)` 恆等式。
  - **UI 減噪呈現**：頂部遙測欄顯示當前場次跑道分組偏差與榜首騎師；`5 卡膽腳` 上方新增單行 `當日形勢 · 騎練手風` 條；馬表只在顯著時顯示精簡 `手風旺` 標籤；右側馬匹詳情保留一行低干擾嘅騎練手風拆解。
- **v4.2 D1 額度防護與 Edge Fallback 容錯**：
  - 為所有 D1 狀態查詢加上 **60 秒 `caches.default` 邊緣快取**，並將原本無上限嘅 `ROW_NUMBER()` 快照掃描改為有界 `ORDER BY id DESC LIMIT 1800 / 260`，大幅削減 >99.7% 嘅每日 D1 行讀取量。
  - `isD1Available()` 以實際 1 行資料表探測取代 `SELECT 1`，當 D1 免費層觸發每日 500 萬行讀取上限（`code 7500`）時，自動切換至 **Edge Fallback**（`edge-results-v1`、`edge-locks-v1`、`buildEdgeArchiveSummary`），繼續透過 Cloudflare 邊緣快取提供即時賠率、T-3m 鎖膽、完場賽果、派彩與命中統計，直至 UTC 午夜額度重設。
- **設定檔**：[`cloudflare.config.ts`](cloudflare.config.ts)（`compatibility_date: "2025-04-01"`，啟用 Logs / Traces Observability 與 Cron Trigger **`*/1 * * * *`**）
- **TypeScript Worker**：[`worker/src/`](worker/src/)
  - `hkjcLive.ts`：零重導向（zero-redirect）官方中文排位表網址配合 `parseLandingRaceNo()` 防完場跳場錯誤，全賽日 11 場排位＋11 場 GraphQL 賠率（`WIN`/`PLA`/`QIN`/`QPL`/`FCT`）＋1 次 `TT`/`DT`/`TBL` 賽程查詢＋HKO 天氣共 **24 個 subrequests**
  - `hkjcResults.ts`：解析 HKJC `localresults` 完整名次與全部 9 個彩池派彩（支援 rowspan 多行派彩且隔離 `孖寶` 續行），執行 `T-5m～T-3m` 自動鎖膽腳、完場賽果歸檔、跑道分組偏差（`Turf`/`Turf_Straight`/`AWT`）與騎練 O/E 手風計算
  - `hkjcAdvanced.ts`：三階段分批抓取（`horses` → `sectionals` → `barrier_trials`，每批最多 16 頁、併發 4），由 Cron 自動排隊補齊
  - `quantEngine.ts`：完整移植兩階段 Benter 融合引擎 v4.2（含因果當日騎練手風、直路 vs 轉彎跑道偏差、實測分段加成與 Stage-2 `p_final` 計算）、精確遞減 Stern 七彩池數學、全卡 `meeting_deployment` 及 240 場示範回測
  - `d1Storage.ts`：使用 **Cloudflare D1**（`turfedge-quant-db`）持久化 `meeting_card_archive`、`race_pre_race_locks`、`race_official_results`、`historical_race_performance`、`t2m_audit_ledger`、`custom_overlays`、`odds_snapshots`、`horse_advanced_profiles`、`race_sectional_cache` 與 `advanced_sync_meta`（附 `try/catch` 防護與有界快照查詢）
  - `index.ts`：提供 `GET /api/meeting`、`GET /api/meetings/history`、`GET /api/race/:no/odds`（10s 即時賠率輕量端點）、`GET /api/race/:no/export`（單場 JSON 匯出）、`GET /api/results-archive`、`GET /api/audit-ledger`、`POST /api/admin/sync/lifecycle`、60 秒 DB 狀態邊緣快取＋Edge Fallback、timing-safe `ADMIN_TOKEN` 驗證、`scheduled()` 每 1 分鐘生命週期排程及 `env.ASSETS` SPA 回退
- **管理密鑰設定（必填）**：本系統**不設預設管理密碼**。請透過 Cloudflare Dashboard（`Workers & Pages → turfedge-quant → Settings → Variables and Secrets → Add Secret`）新增名稱為 **`ADMIN_TOKEN`** 嘅加密隨機長密碼，或於本機執行：
  ```bash
  npx wrangler secret put ADMIN_TOKEN
  ```
  未設定 `ADMIN_TOKEN` 時，所有管理員寫入端點會安全地回傳 HTTP `500`。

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
| `ADMIN_TOKEN` | *(無預設，必填)* | 寫入／同步／生命週期鎖定端點嘅 `X-Admin-Token` Secret；未設定回傳 `500` |
| `TURFEDGE_LIVE_POLL_SECONDS` | `30` | SSE 自動向 HKJC 輪詢即時賠率嘅最小間隔（秒） |
| `TURFEDGE_FORCE_SEED` | `0` | 設為 `1` 可強制使用離線模擬賽日數據測試 |
| `BETFAIR_APP_KEY` | *(未設定)* | 選填；預設誠實留空海外賠率，僅使用 HKJC 本地彩池 |

---

## 測試

```bash
python3 -m unittest backend/tests/test_engine_and_api.py -v
```

## 誠實聲明
- 排位表、馬匹資料、即時 `WIN`/`PLA`/`QIN`/`QPL`/`FCT` 賠率、官方 `TT`/`DT`/`TBL` 過關賽程、彩池投注額、完場名次表與全部 9 個彩池官方派彩、沙田天氣、過往沿途走位、400m/200m 分段時間及官方試閘頁面（`btresult`）均為 **實盤公開官方數據**。
- v4.0 上線前已經跑完嘅場次（例如 2026-12-20 沙田 R1）由於開跑前尚未存在鎖定紀錄，會誠實標記為 **「完場補算檢核」**；由 v4.0 啟用後開跑嘅場次起，Cron Trigger 會自動於開跑前 3–5 分鐘鎖定真實臨場賠率與膽腳。
- 新馬或未曾喺港出賽馬匹暫無 HKJC 往績及分段紀錄，系統會誠實標記為 `ESTIMATED` 並喺模擬器維持較高不確定度 `σ`。`btresult` 單次只展示最新試閘日，需隨 Cron 持續累積方能覆蓋更多即將出賽馬匹。
- 尚未接入獸醫報告、晨操快跳及馬報 PDF；`BETFAIR_APP_KEY` 未設定時僅採用 HKJC 本地彩池。
- 賽前 `TRI`（單T）／`TCE`（三重彩）／`FF`（四連環）／`QTT`（四重彩）官方並無開放逐組實時派彩 API，因此賽前頁面改用遞減 Stern 模型輸出命中機率、`$10` 保本派彩與 `+5%` 目標門檻；完場後則會回寫並顯示官方真實派彩。
- 「回測校準」頁頂部係**真實獨立歸檔實戰數據**；下方嘅 240 場歷史回測屬於**模擬基準示範集**，供展示校準與回撤分析架構之用，唔代表真實過去派彩結果。本專案僅供量化研究與個人參考。
