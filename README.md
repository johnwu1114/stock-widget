# widgets

我的 [Übersicht](https://tracesof.net/uebersicht/) 桌面 widget。目前只有一個報價看板 `stock-widget`，另有同一套邏輯的 iPhone 版（Scriptable）。

## stock-widget（macOS 桌面）

固定在桌面左上角，每 15 分鐘更新一次，顯示 12 筆報價（價格、漲跌、漲跌幅）：

| 左欄 | 右欄 |
| --- | --- |
| VALU.L | TWII（夜盤時段顯示 `TWII 夜`） |
| USSC.L | 009816.TW |
| AVDV | XAU/USD |
| AVES | BTC/USD |
| VT | ETH/USD |
| S&P500 | USD/TWD |

- 每格背景是該檔最近一個交易時段的走勢，虛線是漲跌基準，顏色與漲跌幅相同。橫軸是該市場自己的交易時段（例如台股 09:00–13:30）：收盤後與開盤前填滿整格，盤中從左往右長。走勢最高只到格高的 60%。TWII 現貨用 Yahoo 走勢，夜盤用 TAIFEX 台指期近月 1 分 K。黃金用 Binance 的 5 分 K，與加密幣、匯率一樣從台北 08:00 起算一天。
- 點一下某一檔，會用預設瀏覽器開它的報價頁：台股與 TWII 開 Yahoo 股市，其餘開 Yahoo Finance（黃金開 COMEX 期貨 `GC=F` 的頁面，價格跟畫面上的數字略有差距）。點了沒反應時，到 Übersicht 偏好設定確認「Enable interaction」有勾（預設有勾）。

### 安裝

這個目錄本身就是 Übersicht 的 widgets 資料夾（`~/Library/Application Support/Übersicht/widgets`），Übersicht 開著就會載入。沒有 build 步驟，改完存檔就重新載入。

執行時需要 `curl` 與 `python3`。

### 資料從哪來

| 來源 | 用在 |
| --- | --- |
| Yahoo Finance | 海外 ETF、S&P500、加密幣、匯率；也是 TWII、009816 與黃金的備援 |
| TWSE | TWII 現貨、009816 |
| TAIFEX | TWII 夜盤（台指期近月報價與 1 分 K） |
| Kraken | BTC、ETH 的備援 |
| Binance | 黃金（`XAUUSDT` 永續合約） |

看數字時要知道的幾件事：

- **抓不到時會顯示舊值，而且不會標示過期**：依序退到備援來源、快取、上次成功的值，都沒有才顯示 `--`。快取在 `~/Library/Caches/uebersicht-stock-widget/`。
- **TWII 夜** 顯示台指期近月夜盤。平日 09:00–15:30 固定顯示現貨。其他時間若夜盤日期不早於現貨日期，就顯示夜盤。收盤後停在最後成交價。折線從台北 15:00 畫到隔日 05:00。虛線與漲跌都以期貨日盤收盤價為基準。抓不到夜盤報價或沒有成交時顯示現貨。只有 1 分 K 抓取失敗時，保留夜盤報價，略過背景圖，原因記在快取目錄的 `night-chart.log`（顯示現貨的時段失敗也會記，要對照時間看）。
- **XAU/USD** 是 Binance 的黃金永續合約 `XAUUSDT`，價格貼近現貨。漲跌與走勢以台北 08:00（UTC 00:00）為起點，與加密幣相同，所以漲跌幅會與以紐約 17:00 為日界的金價報價不同；週末也會變動。Binance 抓不到時改顯示 COMEX 黃金近月期貨（Yahoo `GC=F`），數字會高約 0.2%，漲跌改以前一交易日結算價為準。
- **加密幣的漲跌**以 UTC 00:00 為起點，不是台灣時間 00:00。背景走勢從台北 08:00 開始，隨時間往右延伸。

## Scriptable 版（iPhone）

1. 在 iPhone 安裝 [Scriptable](https://scriptable.app/)。
2. 新增一支 script，把 [scriptable/src/loader.js](scriptable/src/loader.js) 整份貼上。只需要貼這一次。
3. 在主畫面加一個 Scriptable widget，選這支 script。

載入器每次執行都會從 GitHub 下載最新版的 [scriptable/src/stock-widget.js](scriptable/src/stock-widget.js) 來跑，所以程式推上 GitHub 之後，手機不用再手動更新。實際生效的時間是 iPhone 下一次刷新這個 widget 的時候：iOS 決定什麼時候刷新，GitHub 也有約 5 分鐘的快取。下載失敗時，會用上次下載成功的版本。

不同尺寸的顯示方式：

| 尺寸 | 顯示 |
| --- | --- |
| large | 兩欄都顯示 |
| medium | 兩欄，不顯示漲跌值 |
| small | 只顯示一欄，不顯示漲跌值：widget 參數填 `left` 顯示左欄，其他值顯示右欄 |

- 背景走勢與點擊開頁跟桌面版相同，但只有 medium、large 能點：small 只能設一個點擊目標，不支援逐檔開頁。
- 左下角的版本號就是手機目前跑的版本，看它就知道自動更新有沒有生效。
- 底部是「更新於 HH:mm」，也就是最近一次至少有一筆抓到即時報價的時間（iOS 決定什麼時候刷新，不保證 15 分鐘一次）。
- 之前直接貼 `stock-widget.js` 的那支 script，把內容換成 `loader.js` 就好，widget 設定不用改。直接貼 `stock-widget.js` 也能用，只是不會自動更新。
- 手機會直接執行 GitHub 上這個 repo 的程式碼。repo 被別人改掉，手機也會跟著跑那份程式碼。
- 12 筆報價在 medium、small 可能放不下最後一列，尚未在實機確認。

## 改報價

改 [stock-widget/index.jsx](stock-widget/index.jsx) 的 `QUOTE_DEFS`，Scriptable 版的同名清單要一起改，改完跑測試。欄位定義與連帶要改的地方見 [AGENTS.md](AGENTS.md)〈新增/修改報價〉。

## 測試

需要 Node（用內建 test runner，沒有套件要裝）與 `python3`：

```bash
node --test stock-widget/index.test.mjs
node --test scriptable/src/stock-widget.test.mjs
node --test scriptable/src/loader.test.mjs
```

## 更多

架構、備援順序，以及踩過的雷（Yahoo 的 User-Agent、TWII 的時段判斷等）都寫在 [AGENTS.md](AGENTS.md)。那份同時是 AI agent 會讀的指引，修改前先看。各項設計的改版經過在 [docs/history.md](docs/history.md)。
