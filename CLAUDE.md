# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 這個 repo 是什麼

這是實際生效中的 Übersicht widgets 目錄（`~/Library/Application Support/Übersicht/widgets`）。Übersicht 會把此處的任何 `.jsx` 檔案當作桌面 widget 載入，存檔即熱重載，**沒有 build 步驟**。每個 widget 檔需要 export：`command`（每次 refresh 執行的 shell 指令）、`refreshFrequency`（毫秒）、`render({output})`、以及 `className`（Emotion CSS 字串）。

`GettingStarted.jsx` 是 Übersicht 內建的範例，可忽略。真正的 widget 是 `stock-widget/`。

## 指令

```bash
# 跑 stock-widget 的測試（Node 內建 test runner，零依賴）
node --test stock-widget/index.test.mjs

# 依測試名稱跑單一測試
node --test --test-name-pattern="stooq parser falls back" stock-widget/index.test.mjs

# 檢視 widget 寫入的快取
ls ~/Library/Caches/uebersicht-stock-widget/

# 強制 refresh：編輯並存檔 .jsx（Übersicht 監看檔案變動）
```

沒有 `package.json`、沒有 linter、沒有 bundler。縮排為 4 個空格（`.editorconfig`）。

## stock-widget 架構

整個 widget 是一條三段式 pipeline，全部都寫在 [stock-widget/index.jsx](stock-widget/index.jsx) 裡：

1. **JS 載入時** — `QUOTE_DEFS`（symbol 清單）是唯一的真實來源。模組載入時，JS 用 template string 組出一段 bash 腳本，逐筆 splice 進 `export STOOQ_ROW_${i}=...`、`export COINBASE_CURRENT_${i}=...` 等行。組好的字串就是 `export const command`。
2. **Bash 執行時** — Übersicht 每 `refreshFrequency`（15 分鐘）執行 heredoc。Bash 向三個上游抓資料：Stooq（每個 symbol 各別抓 HTML + CSV）、TWSE（`mis.twse.com.tw` 批次端點，抓台股與指數）、Coinbase（`/v2/prices/{pair}/spot` 抓今日與昨日）。每筆 fetch 都會在 `~/Library/Caches/uebersicht-stock-widget/` 下讀寫單純的純文字快取（放這裡而非 `/tmp` 是因為 macOS 開機會清 `/tmp`）。
3. **Python normalizer** — bash 最後呼叫 `python3` 執行內嵌的 `PYTHON_NORMALIZER_SCRIPT`，所有 payload 都用環境變數傳入（`STOOQ_ROW_*`、`STOOQ_ROW_CACHE_*`、`TWSE_STOCKS`、`COINBASE_CURRENT_*` 等）。Python 解析各來源、用 `Decimal` + `ROUND_HALF_UP` 做格式化，最後輸出一個 `{symbol, price, change, changePct, direction}` 的 JSON array。

`render({output})` 解析該 JSON，排版成固定的兩欄 grid（`COLUMN_SIZE = 6`）。若 `output` 為空（第一次 refresh、bash 還沒跑完）就用 `LIVE_PLACEHOLDER_QUOTES` 顯示 `--`。

### 新增/修改報價

只改 `QUOTE_DEFS`。各 source 的 export 清單與 Python 環境變數佈局都是從這裡衍生的。每筆設定包含：
- `source`：`stooq` | `twse_stock` | `twse_index` | `coinbase`
- `code`：對應來源的代碼（例如 `vwra.uk`、`tse_t00.tw`、`BTC-USD`）
- 可選的 `priceDigits` / `changeDigits` / `pctDigits`（預設 2）

Grid 預期剛好 `2 * COLUMN_SIZE` = 12 筆 — 若改變數量需一併調整 `COLUMN_SIZE`。

### Stooq fallback 行為（重要，不要拆掉）

Stooq 經常觸發每日上限，回傳 `"Exceeded the daily hits limit"` 之類的 HTML。`is_stooq_row_usable`（bash 與 Python 兩邊都有實作）會偵測這個訊號，`pick_payload` 會 fallback 到上次成功 fetch 的快取 row/title。**不要把這段 fallback 簡化掉** — 沒有它，每日額度用完之後 widget 就會全部顯示 `--`。成功 fetch 時透過 `write_stooq_cache` 更新快取。

## 測試注意事項

[stock-widget/index.test.mjs](stock-widget/index.test.mjs) 是隔離測試 Python normalizer，做法是用 **regex 從 `index.jsx` 把 `PYTHON_NORMALIZER_SCRIPT` 抽出來**：

```js
/const PYTHON_NORMALIZER_SCRIPT = `([\s\S]*?)`\.trim\(\);\n\nconst liveScript = `/
```

如果重新命名 `PYTHON_NORMALIZER_SCRIPT`、改它的結尾樣式、或在它與 `liveScript` 之間插入新程式碼，這個 regex 會壞掉。測試接著用 `python3 -c <抽出來的腳本>` 搭配手工構造的環境變數，斷言印出的 JSON。注意原始碼是 JS template literal，所以測試裡會把 `\\\\` 還原為 `\\`，寫新測試時請記得這點。
