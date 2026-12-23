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
| IB01.L | ETH/USD |
| S&P500 | USD/TWD |

- 每格背景是該檔最近一個交易日的盤中走勢，白色虛線是開盤價。橫軸是台北 08:00 起算的 24 小時，所以每條線落在該市場自己的交易時段：台股在最左邊，LSE 在中間，美股在右側。走勢最高只到格高的 70%。TWII 夜盤時段不畫。
- 點一下某一檔，會用預設瀏覽器開它的報價頁：台股與 TWII 開 Yahoo 股市，其餘開 Yahoo Finance。點了沒反應時，到 Übersicht 偏好設定確認「Enable interaction」有勾（預設有勾）。

### 安裝

這個目錄本身就是 Übersicht 的 widgets 資料夾（`~/Library/Application Support/Übersicht/widgets`），Übersicht 開著就會載入。沒有 build 步驟，改完存檔就重新載入。

執行時需要 `curl` 與 `python3`。

### 資料從哪來

| 來源 | 用在 |
| --- | --- |
| Yahoo Finance | 海外 ETF、S&P500、黃金、加密幣、匯率；也是 TWII 與 009816 的備援 |
| TWSE | TWII 現貨、009816 |
| TAIFEX | TWII 夜盤（台指期近月） |
| Kraken | BTC、ETH 的備援 |

看數字時要知道的幾件事：

- **抓不到時會顯示舊值，而且不會標示過期**：依序退到備援來源、快取、上次成功的值，都沒有才顯示 `--`。快取在 `~/Library/Caches/uebersicht-stock-widget/`。
- **TWII 夜**：平日 09:00–15:30 以外的時間（含週末）改顯示台指期近月夜盤；夜盤 05:00 收盤後停在最後成交價。漲跌以期貨日盤收盤價為基準，不是現貨收盤。抓不到夜盤或沒有成交時顯示現貨。
- **XAU/USD** 是 COMEX 黃金近月期貨（Yahoo `GC=F`），跟現貨有小幅價差。
- **加密幣的漲跌**以 UTC 00:00 為起點，不是台灣時間 00:00。背景走勢從台北 08:00 開始，隨時間往右延伸。

## Scriptable 版（iPhone）

1. 在 iPhone 安裝 [Scriptable](https://scriptable.app/)。
2. 新增一支 script，把 [scriptable/src/stock-widget.js](scriptable/src/stock-widget.js) 整份貼上。
3. 在主畫面加一個 Scriptable widget，選這支 script。

不同尺寸的顯示方式：

| 尺寸 | 顯示 |
| --- | --- |
| large | 兩欄都顯示 |
| medium | 兩欄，不顯示漲跌值 |
| small | 只顯示一欄：widget 參數填 `left` 顯示左欄，其他值顯示右欄 |

- 背景走勢與點擊開頁跟桌面版相同，但只有 medium、large 能點：small 只能設一個點擊目標，不支援逐檔開頁。
- 左下角是版本號，底部是「更新於 HH:mm」（iOS 決定什麼時候刷新，不保證 15 分鐘一次）。
- **更新程式要重新整份貼上**，貼完看左下角版本號有沒有變，確認手機跑的是新版。
- 12 筆報價在 medium、small 可能放不下最後一列，尚未在實機確認。

## 改報價

改 [stock-widget/index.jsx](stock-widget/index.jsx) 的 `QUOTE_DEFS`，Scriptable 版的同名清單要一起改，改完跑測試。欄位定義與連帶要改的地方見 [AGENTS.md](AGENTS.md)〈新增/修改報價〉。

## 測試

需要 Node（用內建 test runner，沒有套件要裝）與 `python3`：

```bash
node --test stock-widget/index.test.mjs
node --test scriptable/src/stock-widget.test.mjs
```

## 更多

架構、備援順序，以及踩過的雷（Yahoo 的 User-Agent、TWII 的時段判斷等）都寫在 [AGENTS.md](AGENTS.md)。那份同時是 AI agent 會讀的指引，修改前先看。
