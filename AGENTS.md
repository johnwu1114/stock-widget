# AGENTS.md

Codex 與 Claude Code 都直接讀本檔（2026-12-23 實測：Claude Code 2.1.355 的 `claude -p "/context"`、codex-cli 0.179.0 的 `codex debug prompt-input` 都顯示有載入本檔）。Claude Code 預設只有在工作目錄與上層都沒有 `CLAUDE.md`／`.claude/CLAUDE.md`／`CLAUDE.local.md` 時才讀 `AGENTS.md`：這個 repo 不要再加這三個檔，非加不可就讓它只含一行 `@AGENTS.md`。

本檔不得超過 32,768 bytes：這是 Codex 預設的載入上限，超過時檔尾會被靜默截掉（codex-cli 0.179.0 實測），跑 `stock-widget/index.test.mjs` 時會失敗。

## 這個 repo 是什麼

這是實際生效中的 Übersicht widgets 目錄（`~/Library/Application Support/Übersicht/widgets`）。Übersicht 會把此處的 `.js`／`.jsx`／`.coffee` 檔案當作桌面 widget 載入（例外見下方 ⚠️），存檔即熱重載，**沒有 build 步驟**。每個 widget 檔需要 export：`command`（每次 refresh 執行的 shell 指令）、`refreshFrequency`（毫秒）、`render({output})`、以及 `className`（Emotion CSS 字串）。

目前唯一的 widget 是 `stock-widget/`。

另有同一套邏輯的 iPhone 版：[scriptable/src/stock-widget.js](scriptable/src/stock-widget.js)，見下方「Scriptable 版（iPhone）」。

本檔以現行規則為主，各項設計的改版經過在 [docs/history.md](docs/history.md)，想把行為改回舊作法前先看。

⚠️ Übersicht 不只載入 `.jsx`：任何 `.js`／`.jsx`／`.coffee` 都會被當成 widget，只有路徑含 `/node_modules/`、`/src/`、`/lib/` 的不載入（`/Applications/Übersicht.app/Contents/Resources/server.js` 的 `isWidgetPath`，2026-12-12 查證）。不是 widget 的 `.js` 一律放在 `src/` 底下。

## 指令

```bash
# 跑 stock-widget 的測試（Node 內建 test runner，零依賴）
node --test stock-widget/index.test.mjs

# 依測試名稱跑單一測試
node --test --test-name-pattern="yahoo parser falls back" stock-widget/index.test.mjs

# 跑 Scriptable 版的測試（含與 Python normalizer 的對拍）
node --test scriptable/src/stock-widget.test.mjs

# 跑 Scriptable 自動更新載入器的測試
node --test scriptable/src/loader.test.mjs

# 改了 Python 就再用 Übersicht 實際用的 /usr/bin/python3（3.9）跑一次，shell 的 python3 可能較新
PATH="/usr/bin:/bin:$(dirname "$(command -v node)")" node --test stock-widget/index.test.mjs scriptable/src/stock-widget.test.mjs

# 檢視 widget 寫入的快取
ls ~/Library/Caches/uebersicht-stock-widget/

# TWII 夜盤折線空掉時查原因
cat ~/Library/Caches/uebersicht-stock-widget/night-chart.log

# 強制 refresh：編輯並存檔 .jsx（Übersicht 監看檔案變動）
```

沒有 `package.json`、沒有 linter、沒有 bundler。縮排為 4 個空格（`.editorconfig`）。

## stock-widget 架構

整個 widget 是一條四段式 pipeline，全部都寫在 [stock-widget/index.jsx](stock-widget/index.jsx) 裡：

1. **JS 載入時** — `QUOTE_DEFS`（symbol 清單）是唯一的真實來源。模組載入時，JS 用 template string 組出一段 bash 腳本，逐筆 splice 進 `export YAHOO_JSON_${i}=...`、`export TAIFEX_NIGHT_${cid}=...` 等行。組好的字串就是 `export const command`。
2. **Bash 執行時** — Übersicht 每 `refreshFrequency`（15 分鐘）執行 heredoc。Bash 向五個上游抓資料：
   - Yahoo Finance（`query1.finance.yahoo.com/v8/finance/chart/{symbol}`，每個 symbol 各別抓）
   - TWSE（`mis.twse.com.tw` 批次端點，抓台股與指數）
   - TAIFEX（`mis.taifex.com.tw/futures/api/getQuoteList` 抓夜盤報價，取得近月代碼後再向同站的 `getChartData1M` 抓 1 分 K）
   - Kraken（`api.kraken.com/0/public/Ticker?pair=…`，只當 BTC/ETH 的 fallback，每對各抓一次）
   - Binance（`fapi.binance.com/fapi/v1/klines?symbol=XAUUSDT&interval=5m&limit=320`，黃金的主來源，報價與盤中序列取自同一個請求）

   Yahoo 逐筆回應與最後成功的報價存在 `~/Library/Caches/uebersicht-stock-widget/`（放這裡而非 `/tmp` 是因為 macOS 開機會清 `/tmp`）。TAIFEX 夜盤 1 分 K 與 Binance 不寫入快取。
3. **Python normalizer** — bash 接著呼叫 `python3` 執行內嵌的 `PYTHON_NORMALIZER_SCRIPT`，所有 payload 都用環境變數傳入（`YAHOO_JSON_*`、`YAHOO_JSON_CACHE_*`、`TWSE_STOCKS`、`TAIFEX_NIGHT_*` 等）。Python 解析各來源、用 `Decimal` + `ROUND_HALF_UP` 做格式化，印出單行 JSON `{updatedAt, quotes: [{symbol, price, change, changePct, direction}]}`。
4. **Python 折線** — 接著再跑 `PYTHON_CHART_SCRIPT`，從 Yahoo、TAIFEX、Binance 回應抽出盤中序列，印第二行 `{"charts": …}`。見〈點擊開頁與背景折線〉。

`render({output})` 先用 `splitOutput` 拆出折線那一行，其餘當報價 JSON，排版成固定的兩欄 grid（`COLUMN_SIZE = 6`）。若 `output` 為空（第一次 refresh、bash 還沒跑完）就用 `LIVE_PLACEHOLDER_QUOTES` 顯示 `--`。

### 新增/修改報價

只改 `QUOTE_DEFS`：各 source 的 export 清單與 Python 環境變數佈局都是從這裡衍生的。連帶要改：

1. Scriptable 版有一份照抄的 `QUOTE_DEFS`／`COLUMN_SIZE`，兩邊要一起改，否則 `scriptable/src/stock-widget.test.mjs` 會失敗。
2. 增減報價時更新測試寫死的數字：`scriptable/src/stock-widget.test.mjs` 的請求數（第一批 18 筆，取得近月代碼時共 19 筆）、顯示筆數（12）與 `--` 佔位數；`stock-widget/index.test.mjs` 也寫死顯示筆數 12。
3. 改 Scriptable 版要遞增 `SCRIPT_VERSION`，`scriptable/src/stock-widget.test.mjs` 寫死的版本號一併改。

每筆設定包含：

- `source`：`yahoo` | `binance` | `twse_stock` | `twse_index`（`kraken` 只能放在 `fallback`）
- `code`：對應來源的代碼（例如 `VWRA.L`、`^GSPC`、`tse_t00.tw`、`BTC-USD`、`TWD=X`）。Yahoo 的 code 會經 `encodeURIComponent` 進 URL，所以 `^GSPC` 這種可以直接寫。
- 可選的 `priceDigits` / `changeDigits`（預設依價格：絕對值 < 10 取 3 位，否則 2 位）、`pctDigits`（預設 2）
- 可選的 `nightFutures` / `nightSymbol`（只有 `twse_index` 吃）：見下方「TWII 夜盤切換」
- 可選的 `fallback: { source, code }`：主來源解析失敗時改用的第二來源（`source` 可為 `yahoo` 或 `kraken`），見下方「每筆報價的備援順序」

Grid 分兩欄：前 `COLUMN_SIZE` 筆放左欄、其餘放右欄。目前 12 筆、左右各 6：左欄是海外 ETF＋S&P500、右欄是 TWII／台股／黃金／加密幣／匯率。增減報價時一併調整 `COLUMN_SIZE`，讓這個分組不被擠歪。

### 每筆報價的備援順序

Python 對每筆依序試：主來源即時值 → `fallback` 即時值 → 主來源快取 → `fallback` 快取 → `final.json` 裡同 symbol 的上一次成功值。即時值一定排在快取前面：Yahoo 的逐筆快取幾乎永遠存在，若主來源先吃自己的快取，fallback 永遠輪不到。目前的配置：

| 報價 | 主來源 | fallback |
| --- | --- | --- |
| TWII | TWSE（夜盤時段為 TAIFEX，失敗退回現貨） | Yahoo `^TWII` |
| 009816.TW | TWSE | Yahoo `009816.TW` |
| BTC/USD、ETH/USD | Yahoo（含逐筆快取） | Kraken |
| XAU/USD | Binance `XAUUSDT` | Yahoo `GC=F`（含逐筆快取） |
| 其餘 Yahoo 標的 | Yahoo（含逐筆快取） | 無，只有上次成功值 |

- fallback 的上游每次 refresh 都會抓（不是失敗才抓），Yahoo 因此每次共 12 個請求；2026-10-17 以 12 個請求連跑數次沒有 429。
- 「上次成功值」以 symbol 比對；TWII 在日盤時段只接受 `TWII` 的舊值、不接受 `TWII 夜`，理由同下方的時段硬閘。
- 整片都失敗時（沒有任何一筆從即時值或逐筆快取解析成功；上次成功值不算）維持舊行為：原樣印出 `final.json`（沒有就印 `--` 佔位），不覆寫它。
- 舊值不會標示成過期；上游長期封鎖時畫面會一直停在最後一次的數字。
- TWSE 個股的 `z` 在最近一個快照沒有成交時是 `-`，最後成交價要改讀 `trade.z`（2026-11-20 開盤後 009816 實測連續數分鐘都是這樣）。少了這步就會落到 Yahoo，而 Yahoo 的台股在開盤初期還停在前一天，畫面會顯示昨收與昨天的漲跌，看起來像沒更新。

### Yahoo 的 User-Agent（踩過雷，不要「改良」）

`BROWSER_USER_AGENT` 必須是樸素的 `Mozilla/5.0`。實測（2026-08-04）：

| UA | 結果 |
| --- | --- |
| `Mozilla/5.0` | 200，連打 7 個 symbol 也不會被限流 |
| curl 預設（不帶 `--user-agent`） | 429 Too Many Requests |
| 完整 Chrome UA 字串 | 429 — Yahoo 顯然會檢查配套的 `sec-ch-ua` 標頭，缺了就擋 |

把它換成「比較真實」的 UA（例如上表的完整 Chrome UA），Yahoo 會回 429。因為有快取與上次成功值備援，只靠 Yahoo 的報價（備援表的「其餘 Yahoo 標的」）會停在舊值、不標過期，兩者都用不上時才變 `--`；又因為訊號是 429，看起來很像 IP 被限流，會往錯誤方向查。

### Yahoo fallback 行為（重要，不要拆掉）

`is_yahoo_payload_usable`（bash 與 Python 兩邊都有實作）檢查 payload 的 `regularMarketPrice`：bash 端只看欄位名稱在不在，Python 端才確認數值可解析。bash 端只有在通過檢查時才 `write_market_cache`，Python 端 `pick_payload` 在 live payload 不可用時 fallback 到 `YAHOO_JSON_CACHE_*`（快取讀取的 export 行排在 fetch 之前，拿到的是本次 fetch 覆寫前的快取；因為 bash 端的檢查較寬，這份快取不保證能解析）。

**不要把這段 fallback 簡化掉** — 沒有它，Yahoo 一抽風 widget 就整片 `--`。

漲跌是自己算的：價格取 `meta.regularMarketPrice`，昨收取 `meta.chartPreviousClose`，請求固定用 `range=1d`——`chartPreviousClose` 是 range 起點前一筆收盤，range 只有 1 天時它就是昨收；改回 `range=5d` 它會變成 5 天前的收盤。interval 是 `5m`，只影響盤中序列的密度，見〈點擊開頁與背景折線〉。

**不要改回從日 K 的 `close` 陣列推昨收。** 2026-10-07 實測，Yahoo 對 LSE 標的（VALU.L／USSC.L／AGGU.L／IB01.L）前一個交易日的日 K `close` 整根是 `null`，舊作法「取倒數第二個非 null 值」因此拿到前天收盤，算出兩天的漲跌——當天開盤明明是跌，卻顯示漲。`range=1d` 的 `chartPreviousClose` 不受缺 K 影響（同時段實測為 5.038，與 Yahoo 自己的 `regularMarketChangePercent` 一致）。

### 加密幣與匯率走 Yahoo（不要換回 Coinbase）

BTC/ETH/USD-TWD 原本走 Coinbase。2026-10-17 實測 `api.coinbase.com` 被台灣 ISP 的 DNS RPZ 導到 `rpz10-landing`（自簽憑證，curl exit 60），三筆全變 `--`，所以改用 Yahoo 的 `BTC-USD`／`ETH-USD`／`TWD=X`，順便吃到 Yahoo 的快取 fallback。

加密幣 24 小時交易，Yahoo 以 UTC 日切：`range=1d` 的 `chartPreviousClose` 是當天 UTC 00:00 的開盤價（實測與 Kraken ticker 的 `o` 差 <0.01%），漲跌因此是「UTC 今日」的漲跌。Yahoo 自帶的 `regularMarketChangePercent` 對加密幣與此不一致，不要拿它來對帳。

### 黃金走 Binance（不要改回以 GC=F 為主）

- 主來源是 Binance 永續合約 `XAUUSDT`，`GC=F` 只當 fallback。Yahoo 對 CME 期貨以紐約午夜（台北 13:00）切日，之後數小時不給當天的 5 分 K，折線像已收盤（2026-12-24 實測到 20:57 仍沒有；`MGC=F`、`SI=F`、`ES=F`、`CL=F` 相同）。現貨 `XAUUSD=X` 2026-12-23 實測回 404。經過見 [docs/history.md](docs/history.md)〈黃金的來源〉。
- 日界是紐約 17:00，夏令依美國規則手算（兩版不用 zoneinfo／Intl）。昨收取日界前最後一根 K 的 close，價格取最後一根 K 的 close。
- 2026-12-24 實測比 `GC=F` 低 0.24%；週末現貨與期貨都休市，它仍在交易。Binance 失敗時數字、漲跌基準（COMEX 前一交易日結算價）與折線都改用 `GC=F`。

### TWII 夜盤切換

TWII 現貨 13:30 收盤，夜盤（15:00–隔日 05:00）只有期貨在交易。TWII 那一筆帶 `nightFutures: "TXF"`，bash 會向 TAIFEX 抓夜盤（`MarketType: "1"`），Python 從回傳清單挑近月：清單依到期月排序，第一筆是現貨（`SymbolID` 以 `-P` 結尾），接著第一筆期貨就是近月。

切換規則是比日期：夜盤的 `CDate` ≥ TWSE 現貨的 `d` 就顯示夜盤，標籤改成 `nightSymbol`（`TWII 夜`）；否則顯示現貨。這套規則成立的前提是 `CDate` 標的是夜盤**開始那天的日期**（也就是它前面那個日盤交易日，不是隔天）——2026-12-23 15:58 實測當晚夜盤的 `CDate` 是 `20261223`；2026-10-03（週六）實測，週五夜盤跨到週六 04:59 收盤，`CDate` 仍是 `20261002`。所以下週一 09:00 現貨日期變成 `20261005`，就會自動切回現貨。

日期規則之上還有一道**時段硬閘**：台北時間週一到週五 09:00–15:30（不含 15:30）一律顯示現貨（`is_twse_day_hours`）。理由是日期規則在 `spot_date` 為空時會放行夜盤——TWSE 抓取失敗／逾時，或開盤初期 `d` 還沒更新，盤中就會誤顯示 `TWII 夜`（2026-10-07 盤中回報）。

**時段閘不要拆掉，也不要改成只靠日期判斷。**

測試用環境變數 `TAIPEI_NOW`（ISO 8601 含時區）注入時間；`runTwii` 預設釘在週五 21:00，讓日期規則的測試不受執行當下時間影響。

- 夜盤漲跌以 `CRefPrice`（期貨日盤收盤價）為基準，**不是**現貨收盤價——期貨與現貨之間有基差（實測約 +200 點），拿現貨當基準會把基差也算成漲幅。
- 夜盤抓取失敗或近月沒有成交（`CLastPrice` 為空或 0）時退回現貨。

### 點擊開頁與背景折線

兩版共用以下規則（桌面版 2026-12-23、iPhone v6 同日加入）。

- Yahoo 請求兩版都用 `interval=5m&range=1d`，同一個請求同時拿報價與盤中序列，請求數不變。2026-12-23 實測 8 檔（LSE、美股、指數、台股、期貨、加密幣、匯率），`interval=5m` 與 `interval=1d` 的 `regularMarketPrice`、`chartPreviousClose` 完全相同：決定昨收的是 range，不是 interval。
- 序列另外抽，不進正規化的輸出、也不寫進 `final.json`：Python normalizer 與 Scriptable 的 `normalize` 要逐字對拍，多一個欄位就對不上。
  - 桌面版：`PYTHON_CHART_SCRIPT` 在 normalizer 之後另跑（`|| true`），印第二行。這一行失敗或缺少時照常顯示報價，只是不畫圖。
  - iPhone 版：`chartSeries` 取 Yahoo 序列，`nightChartSeries` 取夜盤序列。`index.test.mjs` 有兩邊逐檔對拍的測試。
- Yahoo 序列的規則：
  - Yahoo 代碼取主來源；主來源不是 Yahoo 就取 fallback（TWII 用 `^TWII`、009816 用 `009816.TW`）。
  - live 可用就用 live（點數不足也不混用快取），否則用快取。
  - `timestamp` 與 `close` 成對取，任一不是有限數字就整對略過。
  - 交易時段取 `meta.tradingPeriods`（list of list，內層是 `{start, end}`），所有有效項目合成 `min(start)` 到 `max(end)` 一段。
    - 它標的是這份資料所屬的時段。`meta.currentTradingPeriod` 是當下或下一個時段，美股、LSE 開盤前兩者不同（資料仍是前一個時段），不能拿來用。
    - 2026-12-23 本機快取實查（台北時間）：台股 09:00–13:30、LSE 16:00–00:30、美股 22:30–05:00、GC=F 13:00–隔日 12:59、加密幣與匯率 08:00–隔日 07:59。
    - 沒有時段，或最後一根 K 不在時段內，就退回「最後一根 K 的 UTC 日期 00:00 起 24 小時」。
    - 市場剛進入新時段、第一根 5 分 K 出來之前，Yahoo 回傳的 `timestamp` 是空的、也沒有 `tradingPeriods`，該格不畫圖。這不是 bug：2026-12-23 16:03 LSE 剛開盤時，VALU.L、USSC.L 就是這樣。
  - 只留時段內的點。
  - 最後補上 `regularMarketPrice`，讓線的終點等於畫面上的價格。它的時間用 `regularMarketTime`（沒有就用最後一根 K），夾在「最後一根 K」與「時段終點」之間；`regularMarketTime` 可能晚於收盤（IB01.L 最後 K 是 00:30，rmt 是 02:59）。
  - 輸出 `{start, end, times, points, baseline}`，`baseline` 是 `chartPreviousClose`。
- x 軸：`(t - start) / (end - start) × 寬`，每格用自己的交易時段。
  - 收盤後、開盤前都填滿整格（開盤前顯示前一個完整時段）。盤中從左往右長，右邊留白代表時段還剩多少。Yahoo 網頁的小走勢圖實測也是這樣（2026-12-23）。
  - 填色區只到首尾點正下方。
  - 為什麼不用統一的時間軸：見 [docs/history.md](docs/history.md)〈背景折線的 x 軸〉。
- 唯一的橫線是漲跌基準（Yahoo 用 `chartPreviousClose`，台指期夜盤用 `CRefPrice`，Binance 用日界前最後一根 K 的 close），與漲跌幅文字同色（漲綠跌紅）、不透明度 0.6、線寬 1、3 on／2 off 虛線，橫跨整格。它與漲跌數字、紅綠填色同一個基準（都是昨收；TWSE 為主來源時數字取 TWSE 的 `y`、虛線取 Yahoo，來源不同）；查到的看盤介面（Apple 股市、Google Finance、Yahoo、Robinhood）畫的也都是昨收。
  - 桌面版 `BASELINE_STYLE` 用 `currentColor`，顏色來自 svg 的 `up`／`down` class。
  - 本專案曾改成開盤線又改回昨收，經過見 [docs/history.md](docs/history.md)〈漲跌基準線〉。
- y 軸最高只用到格高的 60%（上緣 `height × 0.4`、下緣 `height - 2`），依序列與漲跌基準的最小、最大值縮放。價格平穩的標的會把小波動放大：2026-12-23 IB01.L 有一根 5 分鐘 K 收在 122.90（其餘 123.06–123.12），畫成整個可用高度的尖刺（IB01.L 同日稍後換成 VT）。這是 Yahoo 的原始資料，不要過濾。
- 兩版依畫面顯示的代號選圖。`TWII` 用 Yahoo `^TWII` 現貨，`TWII 夜` 用 TAIFEX 台指期近月 1 分 K。只有 normalizer 決定日夜盤切換，圖表不另判時段。`XAU/USD` 在 Binance 解析成功時畫 Binance 序列，否則畫 `GC=F`（數字與折線同源）。
  - Binance 序列的時段是日界到下一個日界（夏令切換日 23／25 小時），取 openTime 在時段內的 K。不補即時價點，少於 2 點不畫，也不退回 `GC=F`。
  - 每次刷新先向 `getQuoteList` 取夜盤清單。跳過 `-P` 現貨，取第一筆期貨的 `SymbolID`。只接受英數字與連字號。取得合法代碼才 POST 到 `getChartData1M`。桌面版用 `TAIFEX_CHART_<cid>` 傳給 Python。
  - `getChartData1M` 沒有公開文件，是從 `mis.taifex.com.tw/futures/` 前端延遲載入的 `_nuxt/*.js` chunk 搜出來的（同處還有 `getChartDataTick`、`getChartData1M_mem`）。哪天失效，照同樣方法重找。
  - 時段從近月報價的 `CDate` 當天台北 15:00 到隔日 05:00。取 `Ticks` 第 1 欄時間與第 5 欄收盤價。早於 15:00 的時間算隔日。略過壞值與時段外的點。
  - 用近月報價的 `CRefPrice` 畫虛線。若有 K 棒且 `CLastPrice` 為正，就補上這筆成交價。時間用同筆報價的 `CTime`，缺值用最後一根 K。終點限制在最後一根 K 與收盤之間。
  - 抓取失敗、回傳代碼不符、日期無效或補點後不足兩點時，只略過夜盤圖。現貨與期貨的漲跌基準不同，不能互相代用。
  - 桌面版略過夜盤圖時寫進快取目錄的 `night-chart.log`（由來見 [docs/history.md](docs/history.md)〈夜盤折線的失敗紀錄〉）。只在開始失敗、原因改變、恢復時各寫一行，最多 200 行；抓取失敗記 curl 結束碼與 HTTP 碼，其餘記解析失敗的原因。夜盤清單沒抓到時不記；畫面顯示現貨的時段（例如平日日盤）失敗也會記，讀的時候要對照時間。
  - `fetch_taifex_chart` 用變數名帶回分 K 與失敗原因，不要改回在 `$(...)` 裡呼叫，否則原因帶不出來。它在主 shell 跑，失敗的指令都要接住，否則 `set -e` 會中止整支腳本。
- 加密幣與匯率在 Yahoo 的時段是 UTC 00:00 起 24 小時，與漲跌同基準。2026-12-23 使用者決定維持，不改成滾動 24 小時：那要每次多抓兩天的資料。Yahoo 網頁版的加密幣圖是滾動 24 小時，TradingView 則是 UTC 日切。
- 點擊開報價頁（`quoteUrl`，代碼取主來源或 fallback 的 Yahoo 代碼）：TWSE 為主來源的開 `tw.stock.yahoo.com/quote/<代碼>`，其餘開 `finance.yahoo.com/quote/<代碼>/`（不帶結尾斜線會 301）。
  - 桌面版用 `uebersicht` 模組的 `run` 執行 `open '<url>'`。需要 Übersicht 偏好設定的「Enable interaction」，預設是開的（說明文字是「不想讓 widget 可點時才關掉」）。
- 環境變數因此變大：2026-12-23 上午 12 份 5m 快取合計約 91KB，live 與快取各 export 一份給 `python3`，約 180KB。UTC 日末加密幣與匯率點數最多（約 288 點），估計 Yahoo 合計不超過 400KB。夜盤 1 分 K 樣本 58 根約 9KB。整晚約 840 根，按比例保守估計約 130KB，只傳一份。Binance 320 根約 42KB，也只傳一份。三者合計約 570KB，另需預留其他環境變數與指令參數的空間。macOS 的 `ARG_MAX` 是 1MB。增加 Yahoo 標的或拉長 range 前先估算。

## Scriptable 版（iPhone）

[scriptable/src/stock-widget.js](scriptable/src/stock-widget.js) 是同一條 pipeline 的單檔 JS 版本。手機上貼的是載入器，由它下載這個檔來跑，見下方〈自動更新載入器〉。iOS 上沒有 bash／python，所以抓取、正規化、排版全部改用 JS 重寫，行為以 Übersicht 版為準：

- 純邏輯核心（`buildRequests`、各來源 parser、`normalize`）不碰 Scriptable 全域物件，Node 可直接 `require`。檔尾只有在 `typeof ListWidget !== "undefined"` 時才跑 `main`。
- 數字格式化用字串＋`BigInt` 模擬 Python `Decimal`（中間運算 28 位、ROUND_HALF_EVEN，最後 quantize 用 ROUND_HALF_UP）。不要改成 `toFixed`：`(1.005).toFixed(2)` 是 `1.00`，Python 是 `1.01`。
- 快取放在 `FileManager.local().documentsDirectory()/stock-widget/`。不放 `cacheDirectory()`，因為 iOS 會清掉它。
- 跟 Übersicht 版刻意不同的地方：
  - 第一批 18 個請求並行送出。全部完成後，有合法近月代碼才送第 19 個請求，沿用 `fetchRequest` 的 6 秒總逾時。載入器下載程式另算 1 個請求。
  - 底部「更新於」只顯示 HH:mm（桌面版是 `MM/DD HH:MM:SS`）：iOS 決定什麼時候刷新，不保證 15 分鐘一次。
  - medium、small 不顯示漲跌值。
  - 報價格內的字全部用 bold。large 代號 15pt、數字 13pt；medium、small 維持 9.5pt／8pt，因為 12 筆已經可能放不下（見本節最後）。
    - 用 macOS 字型度量估算，large 的代號列以 `009816.TW` 加 `+3.63%` 為例，含三角形框與間距約 152pt，已接近或超過實際格寬（約 123–160pt）。文字設了 `minimumScaleFactor = 0.55`，實機會縮字還是裁切尚未確認。
  - 在 Scriptable App 內手動執行時預覽 large，與主畫面實際使用的尺寸相同。
  - small 只顯示一欄：widget 參數填 `left` 顯示左欄，其他值顯示右欄。
  - medium、large 每格設 `url` 開報價頁（`quoteUrl`）。small 不設：官方文件寫明 stack 的 `url` 只在 medium、large 有效。
  - large 每格兩行：「代號｜漲跌幅」「價格｜漲跌值」，版面以桌面版為準。兩行之間只留 2pt、上下各一個彈性 spacer 讓整塊垂直置中（改版經過見 [docs/history.md](docs/history.md)〈Scriptable large 版面〉）。
  - 價格對齊代號的作法：三角形放進固定寬度的框（`arrowBoxWidth`，字級 × 0.8 無條件進位），第二行開頭留「框寬＋列內間距 3pt」。SF Pro bold 的 ▲／▼ 寬約 0.765em（macOS 實測 15pt 為 11.45pt）。這個框是唯一允許寫死寬度的 stack，測試有排除它。
  - 背景圖固定畫成 150×42pt（large）或 150×22pt（medium、small），實際格寬依機型約 123–160pt。v6 實機截圖（2026-12-23）背景圖填滿整格、沒有明顯裁切；點擊後由哪個 App 開頁還沒確認。繪圖丟例外時只略過該格背景，不能讓整片掉進 `main` 的 catch。
- 版面不要寫死欄寬：每一格都放彈性 spacer，iOS 才會依 widget 寬度平分各欄。2026-12-13 在 iPhone 上實測，欄寬寫死 130pt 時，large 右側空一塊、下半部也空著。large 的列距也用彈性 spacer 撐滿高度，最後一列後面也要放一個，否則底部時間會貼著最後一列。medium 只有約 155pt 高，維持固定列距。左右 padding 16pt，與 iOS 內建 widget 相同；只留 10pt 時文字會貼到圓角。
- widget 左下角顯示 `SCRIPT_VERSION`，改版面或行為時要遞增，從截圖才看得出手機跑的是哪一版。2026-12-14 使用者回報「還是跑版」，量了截圖的分隔線，位置與舊版逐像素相同，才知道手機上跑的仍是舊版（當時還要手動貼）。
- 測試會從 `index.jsx` 抽出 Python normalizer，用同一組輸入對拍 JS 版，並逐欄比對 `QUOTE_DEFS`。只要改了 Python 的正規化規則，JS 版也要跟著改。
- 2026-12-12 在 Mac 用 Node 模擬 `Request`，與 Übersicht command 同時抓真實上游，10 筆輸出完全一致。iPhone 實機的版面與電信 IP 會不會被 Yahoo 429，當時還沒驗證。
- 2026-12-23 增為 12 筆（每欄 6 列）後，medium／small 依 macOS 字型度量估算約需 168pt，超過約 155pt 的高度；large 不受影響。iOS 會不會靠 `minimumScaleFactor` 自動縮字、還是直接裁掉最後一列，尚未實機驗證。

### 自動更新載入器

2026-12-23 起，手機上貼的是 [scriptable/src/loader.js](scriptable/src/loader.js)，只要貼一次。

- 每次執行從 `https://raw.githubusercontent.com/johnwu1114/stock-widget/master/scriptable/src/stock-widget.js` 下載，用 `new Function` 執行。改了 `stock-widget.js` 要 push 到 GitHub `master`，手機才拿得到。raw 回 `cache-control: max-age=300`，實際生效還要等 iOS 下一次刷新。
- 下載失敗、逾時、非 200、被重新導向、內容不完整或編譯失敗時，跑上次存在 `documentsDirectory()/stock-widget/stock-widget-source.js` 的版本，不覆寫它。兩者都沒有就顯示失敗原因（App 內執行會預覽）。
- 所以 `stock-widget.js` 必須維持：
  - 含 `const SCRIPT_VERSION`。
  - 最後一行是 `// stock-widget:end`。截到自動執行入口之前的檔案仍能編譯，只能靠這行擋下。
  - 檔尾在 `typeof ListWidget !== "undefined"` 時自己呼叫 `main()`。載入器不另外呼叫，避免跑兩次。
- 載入器把 Scriptable 物件（`ListWidget`、`Request`、`config`、`args` 等）明確當參數傳給 `new Function`。`stock-widget.js` 用到新的 Scriptable 物件時，要加進 `SCRIPTABLE_API`，否則手機上可能拿不到。
  - 不用 `importModule`：[官方文件](https://scriptable.app/docs/reference/importmodule/)沒寫它能否用絕對路徑、被匯入的模組看不看得到這些物件。
  - 也不用頂層 `await`，文件沒寫是否支援。
- `stock-widget.test.mjs` 用真的 `loader.js` 跑完整 widget，包含 Scriptable 物件不在全域的情況；`loader.test.mjs` 測各種下載失敗。
- 已知限制：
  - 推上去的新版若只在 iPhone 上才會壞（Node 測不出來），一樣會被存成「上次的版本」，要再推修正版。
  - 手機會直接執行 repo 裡的程式碼，repo 被入侵就會跑到惡意程式。
  - 載入器本身改了才需要重新貼。
- 2026-12-23 使用者把手機上的 script 換成載入器後，左下角顯示 v15。代表在 iPhone 實機上，從 GitHub 下載、編譯、執行到畫出 widget 都可行。v15 的夜盤折線在手機上有沒有畫出來，使用者還沒回報。

## 測試注意事項

[stock-widget/index.test.mjs](stock-widget/index.test.mjs)（隔離測試 Python normalizer）與 [scriptable/src/stock-widget.test.mjs](scriptable/src/stock-widget.test.mjs)（拿它對拍 JS 版）都用同一個 **regex 從 `index.jsx` 把 `PYTHON_NORMALIZER_SCRIPT` 抽出來**：

```js
/const PYTHON_NORMALIZER_SCRIPT = `([\s\S]*?)`\.trim\(\);\n\nconst liveScript = `/
```

如果重新命名 `PYTHON_NORMALIZER_SCRIPT`、改它的結尾樣式、或在它與 `liveScript` 之間插入新程式碼，兩份測試都會壞掉。Scriptable 版的測試另用 `/const QUOTE_DEFS = (\[[\s\S]*?\n\]);/` 與 `/const COLUMN_SIZE = (\d+);/` 從 `index.jsx` 抽設定，`QUOTE_DEFS` 結尾的 `];` 要在行首。

`index.test.mjs` 另有兩個 regex：

```js
/const PYTHON_CHART_SCRIPT = `([\s\S]*?)`\.trim\(\);/
/export const command = liveCommand;\n\n([\s\S]*?)\n\nconst renderChart = /
```

- `PYTHON_CHART_SCRIPT` 必須定義在 `PYTHON_NORMALIZER_SCRIPT` 之前，否則會插進 normalizer 與 `liveScript` 之間，弄壞上面那個 regex。
- 兩段 Python 共用的解析函式放在 `PYTHON_QUOTE_HELPERS`，以 `${PYTHON_QUOTE_HELPERS}` 嵌進兩段腳本，所以要定義在 `PYTHON_CHART_SCRIPT` 之前。兩份測試用 `` /const PYTHON_QUOTE_HELPERS = `([\s\S]*?)`\.trim\(\);/ `` 抽出它，再替換掉 `${PYTHON_QUOTE_HELPERS}`。
- 第二個 regex 抽出 `quoteUrl`、`shellQuote`、`splitOutput`、`chartGeometry`、`BASELINE_STYLE`，放進 `vm` 執行。這段要留在 `export const command` 與 `renderChart` 之間，前後各一個空行，而且不能含 JSX（Node 不能直接 import `index.jsx`）。
- `renderChart` 是 JSX、測試跑不了，所以昨收線的樣式抽成 `BASELINE_STYLE`，測試再對 `renderChart` 原始碼做文字比對：只能有一條 `<line x1="0" x2="150" y1={baselineY} y2={baselineY} {...BASELINE_STYLE} />`，順序是 polygon、line、polyline。改這行的寫法，測試就會失敗。

其他結構依賴：

- `renderQuote` 在 `return (` 之前的選圖程式碼，會被 `/const renderQuote = \(quote, charts\) => \{([\s\S]*?)\n    return \(/` 抽出，放進只有 `QUOTE_DEFS`、`quoteUrl` 的 `vm` 執行。這段用到其他識別字（例如 `run`）測試就會失敗。
- Bash 測試把 `const COLUMN_SIZE` 到 `export const command` 整段放進 `vm` 求出 `liveScript`，這段不能含 JSX 或 import。
- Bash 測試的假 `curl` 用 `*getQuoteList)`、`*getChartData1M)` 比對整串參數的結尾，所以 URL 要是 curl 的最後一個參數。

測試接著用 `python3 -c <抽出來的腳本>` 搭配手工構造的環境變數，斷言印出的 JSON。注意原始碼是 JS template literal，所以測試裡會用 `replaceAll("\\\\", "\\")` 把兩個反斜線還原成一個，寫新測試時請記得這點。

夜盤折線的測資與預期值放在 [stock-widget/night-chart-cases.mjs](stock-widget/night-chart-cases.mjs)，兩份測試共用，並用 `inUtc` 在 UTC 時區下執行：本機是台北時區時，拿掉 `+08:00` 的錯誤也要測得出來。副檔名 `.mjs` 不符合〈這個 repo 是什麼〉⚠️ 那條的 widget 規則，所以放在 `stock-widget/` 也不會被當成 widget。Binance 的測資放在 [stock-widget/binance-cases.mjs](stock-widget/binance-cases.mjs)，作法相同；夏令測資要含起訖不在 3/8、11/1 的年份（例如 2027），否則「推到週日」寫錯也測不出來。

## 看實際畫面與突變測試

- 要截桌面畫面或量手機字寬時，先讀 [docs/visual-checks.md](docs/visual-checks.md)，照裡面的步驟做（含怎麼找視窗 id、先裁切再縮小、熱重載後要等 20–60 秒、JXA 叫不到的 API）。
- `index.jsx` 的突變一律在 scratchpad 的副本上跑（`rsync -a --exclude .git` 複製過去）。每次存檔都會熱重載，並真的打 12 個 Yahoo 請求，連續突變可能被限流（429）。`scriptable/src/` 不會被 Übersicht 載入，可以直接在 repo 上改。
- 兩版各自實作的解析邊界（數字格式、日期、缺欄位、時區），測資要放進兩份測試共用的檔案。只在一版測時，只改另一版的修改會讓兩版悄悄分歧：2026-12-23 驗收時這樣的突變有 9 個存活。
