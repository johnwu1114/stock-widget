export const refreshFrequency = 900000;
const COLUMN_SIZE = 6;
const QUOTE_DEFS = [
    { symbol: "VALU.L", source: "yahoo", code: "VALU.L" },
    { symbol: "USSC.L", source: "yahoo", code: "USSC.L" },
    { symbol: "AVDV", source: "yahoo", code: "AVDV" },
    { symbol: "AVES", source: "yahoo", code: "AVES" },
    { symbol: "AGGU.L", source: "yahoo", code: "AGGU.L" },
    { symbol: "IB01.L", source: "yahoo", code: "IB01.L" },
    { symbol: "TWII", source: "twse_index", code: "tse_t00.tw", nightFutures: "TXF", nightSymbol: "TWII 夜", priceDigits: 0, changeDigits: 2 },
    { symbol: "0050.TW", source: "twse_stock", code: "0050.tw" },
    { symbol: "S&P500", source: "yahoo", code: "^GSPC", priceDigits: 0, changeDigits: 2 },
    { symbol: "BTC/USD", source: "coinbase", code: "BTC-USD", priceDigits: 0, changeDigits: 0 },
    { symbol: "ETH/USD", source: "coinbase", code: "ETH-USD", priceDigits: 0, changeDigits: 2 },
    { symbol: "USD/TWD", source: "coinbase", code: "USD-TWD" },
];

const sourceCodes = QUOTE_DEFS.reduce((groups, quote) => {
    groups[quote.source] = groups[quote.source] || [];
    groups[quote.source].push(quote.code);
    return groups;
}, {});

const YAHOO_CODES = sourceCodes.yahoo || [];
const TWSE_STOCK_CODES = sourceCodes.twse_stock || [];
const TWSE_INDEX_CODES = sourceCodes.twse_index || [];
const COINBASE_CODES = sourceCodes.coinbase || [];
const TAIFEX_NIGHT_CIDS = [...new Set(QUOTE_DEFS.map((quote) => quote.nightFutures).filter(Boolean))];
const TWSE_STOCK_REQUEST_CODES = TWSE_STOCK_CODES.map((code) =>
    code.includes("_") ? code : `tse_${code}`,
);
const LIVE_PLACEHOLDER_QUOTES = QUOTE_DEFS.map(({ symbol }) => ({
    symbol,
    price: "--",
    change: "--",
    changePct: "--",
    direction: "down",
}));
const YAHOO_FETCH_EXPORTS = YAHOO_CODES.map(
    (code, index) =>
        `export YAHOO_JSON_${index}="$(fetch_yahoo ${JSON.stringify(code)} ${JSON.stringify(encodeURIComponent(code))})"`,
).join("\n");
const YAHOO_CACHE_EXPORTS = YAHOO_CODES.map(
    (code, index) => `export YAHOO_JSON_CACHE_${index}="$(read_market_cache ${JSON.stringify(`yahoo-${code}`)})"`,
).join("\n");
const COINBASE_CURRENT_FETCH_EXPORTS = COINBASE_CODES.map(
    (code, index) => `export COINBASE_CURRENT_${index}="$(fetch_coinbase_spot ${JSON.stringify(code)})"`,
).join("\n");
const COINBASE_PREV_FETCH_EXPORTS = COINBASE_CODES.map(
    (code, index) => `export COINBASE_PREV_${index}="$(fetch_coinbase_spot ${JSON.stringify(code)} "$COINBASE_PREV_DATE")"`,
).join("\n");
const TAIFEX_NIGHT_FETCH_EXPORTS = TAIFEX_NIGHT_CIDS.map(
    (cid) => `export TAIFEX_NIGHT_${cid}="$(fetch_taifex_night ${JSON.stringify(cid)})"`,
).join("\n");
const LIVE_PLACEHOLDER_JSON = JSON.stringify({ updatedAt: "", quotes: LIVE_PLACEHOLDER_QUOTES });
const PYTHON_NORMALIZER_SCRIPT = `
import json
import os
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

TAIPEI_TZ = timezone(timedelta(hours=8))

quote_defs = json.loads(os.environ.get("QUOTE_DEFS_JSON", "[]"))
yahoo_codes = json.loads(os.environ.get("YAHOO_CODES_JSON", "[]"))
coinbase_codes = json.loads(os.environ.get("COINBASE_CODES_JSON", "[]"))

def placeholder(symbol):
    return {
        "symbol": symbol,
        "price": "--",
        "change": "--",
        "changePct": "--",
        "direction": "down",
    }

def to_decimal(value):
    if value is None:
        return None

    text = str(value).strip().replace(",", "")
    if not text or text in {"-", "--", "...", "None", "null", "nan"}:
        return None

    try:
        return Decimal(text)
    except InvalidOperation:
        return None

def format_num(value, digits=2):
    decimal_value = to_decimal(value)
    if decimal_value is None:
        return "--"

    quantum = Decimal("1").scaleb(-digits) if digits else Decimal("1")
    rounded = decimal_value.quantize(quantum, rounding=ROUND_HALF_UP)
    return f"{rounded:,.{digits}f}"

def format_change(value, digits=2):
    decimal_value = to_decimal(value)
    if decimal_value is None:
        return "--"

    sign = "-" if decimal_value < 0 else "+"
    return f"{sign}{format_num(abs(decimal_value), digits)}"

def format_pct(value, digits=2):
    decimal_value = to_decimal(value)
    if decimal_value is None:
        return "--"

    sign = "-" if decimal_value < 0 else "+"
    return f"{sign}{format_num(abs(decimal_value), digits)}%"

def default_digits(price):
    decimal_value = to_decimal(price)
    if decimal_value is None:
        return 2
    return 3 if abs(decimal_value) < 10 else 2

def to_direction(value):
    decimal_value = to_decimal(value)
    return "down" if decimal_value is not None and decimal_value < 0 else "up"

def load_json(payload):
    text = (payload or "").strip()
    if not text:
        return None

    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start == -1 or end == -1 or end <= start:
            return None
        try:
            return json.loads(text[start:end + 1])
        except json.JSONDecodeError:
            return None

def yahoo_result(payload):
    parsed = load_json(payload)
    if not isinstance(parsed, dict):
        return None

    results = (parsed.get("chart") or {}).get("result") or []
    if not results or not isinstance(results[0], dict):
        return None

    return results[0]

def is_yahoo_payload_usable(payload):
    result = yahoo_result(payload)
    if not result:
        return False

    meta = result.get("meta") or {}
    return to_decimal(meta.get("regularMarketPrice")) is not None

def pick_payload(primary_payload, cached_payload, validator=None):
    if validator is None:
        return primary_payload or cached_payload
    if validator(primary_payload):
        return primary_payload
    if validator(cached_payload):
        return cached_payload
    return primary_payload or cached_payload

def build_quote(quote_def, price, change, pct):
    digits = default_digits(price)
    price_digits = quote_def.get("priceDigits", digits)
    change_digits = quote_def.get("changeDigits", digits)
    pct_digits = quote_def.get("pctDigits", 2)

    if any(to_decimal(value) is None for value in (price, change, pct)):
        return placeholder(quote_def["symbol"])

    return {
        "symbol": quote_def["symbol"],
        "price": format_num(price, price_digits),
        "change": format_change(change, change_digits),
        "changePct": format_pct(pct, pct_digits),
        "direction": to_direction(change),
    }

def yahoo_previous_close(result):
    quotes = (result.get("indicators") or {}).get("quote") or []
    if not quotes or not isinstance(quotes[0], dict):
        return None

    closes = [
        value
        for value in (to_decimal(raw) for raw in (quotes[0].get("close") or []))
        if value is not None
    ]
    if len(closes) < 2:
        return None

    return closes[-2]

def parse_yahoo(quote_def, payload, cached_payload):
    result = yahoo_result(pick_payload(payload, cached_payload, is_yahoo_payload_usable))
    if not result:
        return placeholder(quote_def["symbol"])

    current_price = to_decimal((result.get("meta") or {}).get("regularMarketPrice"))
    previous_close = yahoo_previous_close(result)
    if current_price is None or previous_close is None or previous_close == 0:
        return placeholder(quote_def["symbol"])

    change_value = current_price - previous_close
    pct_value = (change_value / previous_close) * Decimal("100")
    return build_quote(quote_def, current_price, change_value, pct_value)

def find_twse_entry(payload, code):
    parsed = load_json(payload)
    if not parsed:
        return None

    target_code = code.split(".")[0].split("_")[-1]
    for entry in parsed.get("msgArray", []):
        entry_code = (entry.get("c") or "").strip()
        if entry_code == target_code:
            return entry

        channel = (entry.get("ch") or "").strip()
        if channel:
            parts = channel.split("_", 1)
            if len(parts) == 2 and parts[1].split(".", 1)[0] == target_code:
                return entry

    return None

def parse_twse_stock(quote_def, payload):
    entry = find_twse_entry(payload, quote_def["code"])
    if not entry:
        return placeholder(quote_def["symbol"])

    current_price = to_decimal(entry.get("z"))
    previous_close = to_decimal(entry.get("y"))
    if current_price is None or previous_close is None or previous_close == 0:
        return placeholder(quote_def["symbol"])

    change_value = current_price - previous_close
    pct_value = (change_value / previous_close) * Decimal("100")
    return build_quote(quote_def, current_price, change_value, pct_value)

def find_taifex_near_month(payload):
    parsed = load_json(payload)
    if not isinstance(parsed, dict):
        return None

    # 清單依到期月排序：第一筆是現貨（SymbolID 以 -P 結尾），接著第一筆期貨就是近月。
    for entry in (parsed.get("RtData") or {}).get("QuoteList") or []:
        if isinstance(entry, dict) and not str(entry.get("SymbolID") or "").endswith("-P"):
            return entry

    return None

def taipei_now():
    # TAIPEI_NOW 只給測試注入時間用（ISO 8601 含時區）。
    override = os.environ.get("TAIPEI_NOW", "").strip()
    return datetime.fromisoformat(override).astimezone(TAIPEI_TZ) if override else datetime.now(TAIPEI_TZ)

def is_twse_day_hours(now):
    return now.weekday() < 5 and time(9, 0) <= now.time() < time(15, 30)

def parse_taifex_night(quote_def, payload, spot_date):
    # 日盤時段一律顯示現貨，不靠日期比對：TWSE 抓取失敗或開盤初期日期還沒更新時，
    # spot_date 會是空的或舊的，日期規則就會誤切到夜盤。
    if is_twse_day_hours(taipei_now()):
        return None

    entry = find_taifex_near_month(payload)
    if not entry:
        return None

    # 夜盤的 CDate 是它接續的日盤交易日（週五夜盤跨到週六凌晨仍標週五）；
    # 比現貨日期舊代表新的日盤已開始，改回顯示現貨。
    night_date = (entry.get("CDate") or "").strip()
    if not night_date or (spot_date and night_date < spot_date):
        return None

    last_price = to_decimal(entry.get("CLastPrice"))
    ref_price = to_decimal(entry.get("CRefPrice"))
    if not last_price or not ref_price:
        return None

    change_value = last_price - ref_price
    pct_value = (change_value / ref_price) * Decimal("100")
    night_def = dict(quote_def, symbol=quote_def.get("nightSymbol", quote_def["symbol"]))
    return build_quote(night_def, last_price, change_value, pct_value)

def parse_twse_index(quote_def, payload, night_payload=""):
    entry = find_twse_entry(payload, quote_def["code"])
    night_quote = parse_taifex_night(quote_def, night_payload, ((entry or {}).get("d") or "").strip())
    if night_quote:
        return night_quote
    if not entry:
        return placeholder(quote_def["symbol"])

    current_value = to_decimal(entry.get("z"))
    previous_close = to_decimal(entry.get("y"))
    if current_value is None or previous_close is None or previous_close == 0:
        return placeholder(quote_def["symbol"])

    change_value = current_value - previous_close
    pct_value = (change_value / previous_close) * Decimal("100")
    return build_quote(quote_def, current_value, change_value, pct_value)

def parse_coinbase(quote_def, current_payload, previous_payload):
    current_json = load_json(current_payload)
    previous_json = load_json(previous_payload)
    if not current_json or not previous_json:
        return placeholder(quote_def["symbol"])

    current_value = to_decimal((current_json.get("data") or {}).get("amount"))
    previous_value = to_decimal((previous_json.get("data") or {}).get("amount"))
    if current_value is None or previous_value is None or previous_value == 0:
        return placeholder(quote_def["symbol"])

    change_value = current_value - previous_value
    pct_value = (change_value / previous_value) * Decimal("100")
    return build_quote(quote_def, current_value, change_value, pct_value)

yahoo_payloads = {
    code: os.environ.get(f"YAHOO_JSON_{index}", "")
    for index, code in enumerate(yahoo_codes)
}
yahoo_cached_payloads = {
    code: os.environ.get(f"YAHOO_JSON_CACHE_{index}", "")
    for index, code in enumerate(yahoo_codes)
}
coinbase_current = {
    code: os.environ.get(f"COINBASE_CURRENT_{index}", "")
    for index, code in enumerate(coinbase_codes)
}
coinbase_previous = {
    code: os.environ.get(f"COINBASE_PREV_{index}", "")
    for index, code in enumerate(coinbase_codes)
}
twse_stocks_payload = os.environ.get("TWSE_STOCKS", "")
twse_index_payload = os.environ.get("TWSE_INDEX", "")
taifex_night_payloads = {
    quote_def["nightFutures"]: os.environ.get(f"TAIFEX_NIGHT_{quote_def['nightFutures']}", "")
    for quote_def in quote_defs
    if quote_def.get("nightFutures")
}

try:
    quotes = []

    for quote_def in quote_defs:
        try:
            if quote_def["source"] == "yahoo":
                quote = parse_yahoo(
                    quote_def,
                    yahoo_payloads.get(quote_def["code"], ""),
                    yahoo_cached_payloads.get(quote_def["code"], ""),
                )
            elif quote_def["source"] == "twse_stock":
                quote = parse_twse_stock(quote_def, twse_stocks_payload)
            elif quote_def["source"] == "twse_index":
                quote = parse_twse_index(
                    quote_def,
                    twse_index_payload,
                    taifex_night_payloads.get(quote_def.get("nightFutures"), ""),
                )
            elif quote_def["source"] == "coinbase":
                quote = parse_coinbase(
                    quote_def,
                    coinbase_current.get(quote_def["code"], ""),
                    coinbase_previous.get(quote_def["code"], ""),
                )
            else:
                quote = placeholder(quote_def["symbol"])
        except Exception:
            quote = placeholder(quote_def["symbol"])

        quotes.append(quote)

    has_real = any((quote.get("price") or "--") != "--" for quote in quotes)
    cached_raw = (os.environ.get("FINAL_CACHE_JSON") or "").strip()

    if has_real:
        result = {
            "updatedAt": datetime.now().strftime("%m/%d %H:%M:%S"),
            "quotes": quotes,
        }
        result_json = json.dumps(result, ensure_ascii=False)
        cache_path = os.environ.get("FINAL_CACHE_PATH", "")
        if cache_path:
            try:
                with open(cache_path, "w") as cache_file:
                    cache_file.write(result_json)
            except Exception:
                pass
        print(result_json)
    elif cached_raw:
        print(cached_raw)
    else:
        print(json.dumps({"updatedAt": "", "quotes": quotes}, ensure_ascii=False))
except Exception:
    print(os.environ.get("LIVE_PLACEHOLDER_JSON", '{"updatedAt": "", "quotes": []}'))
`.trim();

const liveScript = `
set -euo pipefail
exec 2>/dev/null

STOCK_WIDGET_CACHE_DIR="$HOME/Library/Caches/uebersicht-stock-widget"
mkdir -p "$STOCK_WIDGET_CACHE_DIR"

# Yahoo rejects curl's default UA with 429, and also rejects a full Chrome UA
# string unless the matching sec-ch-ua headers come with it. Bare "Mozilla/5.0"
# is the one that gets served. Do not "improve" this into a realistic UA.
BROWSER_USER_AGENT="Mozilla/5.0"

fetch_url() {
  curl --silent --fail --location \
    --user-agent "$BROWSER_USER_AGENT" \
    --connect-timeout 3 --max-time 6 \
    "$1" 2>/dev/null || return 0
}

cache_key() {
  printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '_'
}

cache_path() {
  local key=$1
  printf '%s/%s.txt' "$STOCK_WIDGET_CACHE_DIR" "$(cache_key "$key")"
}

read_market_cache() {
  local key=$1
  local path
  path=$(cache_path "$key")
  if [ -f "$path" ]; then
    cat "$path"
  fi
}

write_market_cache() {
  local key=$1
  local payload=$2
  local path
  path=$(cache_path "$key")
  [ -n "$payload" ] || return 0
  printf '%s' "$payload" > "$path"
}

is_yahoo_payload_usable() {
  local payload=\${1-}
  [ -n "$payload" ] || return 1
  case "$payload" in
    *'"regularMarketPrice"'*) return 0 ;;
  esac
  return 1
}

fetch_yahoo() {
  local code=$1
  local encoded=$2
  local payload
  payload=$(fetch_url "https://query1.finance.yahoo.com/v8/finance/chart/$encoded?interval=1d&range=5d" || true)
  if is_yahoo_payload_usable "$payload"; then
    write_market_cache "yahoo-$code" "$payload"
    printf '%s' "$payload"
  fi
}

fetch_coinbase_spot() {
  local pair=$1
  local spot_date=\${2-}
  local url="https://api.coinbase.com/v2/prices/$pair/spot"
  if [ -n "$spot_date" ]; then
    url="$url?date=$spot_date"
  fi
  curl -sf --connect-timeout 3 --max-time 6 "$url" 2>/dev/null || return 0
}

# MarketType 1 = 夜盤；回傳該商品所有到期月，近月由 Python 挑。
fetch_taifex_night() {
  local cid=$1
  curl -sf --connect-timeout 3 --max-time 6 \
    -H 'Content-Type: application/json' \
    -d '{"MarketType":"1","SymbolType":"F","KindID":"1","CID":"'"$cid"'"}' \
    "https://mis.taifex.com.tw/futures/api/getQuoteList" 2>/dev/null || return 0
}

TWSE_STOCK_CODES=${JSON.stringify(TWSE_STOCK_REQUEST_CODES.join("|"))}
TWSE_INDEX_CODES=${JSON.stringify(TWSE_INDEX_CODES.join("|"))}
# Must be UTC: Coinbase indexes ?date= by UTC day, so using the local date would
# ask for a day that has not closed yet whenever it is 00:00-08:00 in Taiwan.
COINBASE_PREV_DATE=$(python3 -c "from datetime import datetime, timedelta, timezone; print((datetime.now(timezone.utc) - timedelta(days=1)).date().isoformat())")
LIVE_PLACEHOLDER_JSON=${JSON.stringify(LIVE_PLACEHOLDER_JSON)}
FINAL_CACHE_PATH="$STOCK_WIDGET_CACHE_DIR/final.json"
FINAL_CACHE_JSON=""
if [ -f "$FINAL_CACHE_PATH" ]; then
  FINAL_CACHE_JSON=$(cat "$FINAL_CACHE_PATH")
fi

TWSE_STOCKS=$(curl -sf --connect-timeout 3 --max-time 6 "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=$TWSE_STOCK_CODES" 2>/dev/null || true)
TWSE_INDEX=$(curl -sf --connect-timeout 3 --max-time 6 "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=$TWSE_INDEX_CODES" 2>/dev/null || true)

export QUOTE_DEFS_JSON=${JSON.stringify(JSON.stringify(QUOTE_DEFS))}
export YAHOO_CODES_JSON=${JSON.stringify(JSON.stringify(YAHOO_CODES))}
export COINBASE_CODES_JSON=${JSON.stringify(JSON.stringify(COINBASE_CODES))}
${YAHOO_CACHE_EXPORTS}
${YAHOO_FETCH_EXPORTS}
${COINBASE_CURRENT_FETCH_EXPORTS}
${COINBASE_PREV_FETCH_EXPORTS}
${TAIFEX_NIGHT_FETCH_EXPORTS}
export TWSE_STOCKS
export TWSE_INDEX
export LIVE_PLACEHOLDER_JSON
export FINAL_CACHE_PATH
export FINAL_CACHE_JSON

python3 - <<'PY'
${PYTHON_NORMALIZER_SCRIPT}
PY
`.trim();
const liveCommand = `
/bin/bash <<'BASH'
${liveScript}
BASH
`.trim();
export const command = liveCommand;

const renderQuote = (quote) => (
    <div className="quote" key={quote.symbol}>
        <div className="quote-main">
            <div className="quote-left">
                <div className="label-wrap">
                    <span className={`triangle ${quote.direction}`} />
                    <span className="symbol">{quote.symbol}</span>
                </div>
                <span className="price">{quote.price}</span>
            </div>
            <div className="delta-wrap">
                <div className={`change pct ${quote.direction}`}>
                    {quote.changePct}
                </div>
                <div className={`change ${quote.direction}`}>
                    {quote.change}
                </div>
            </div>
        </div>
    </div>
);

const renderBoard = (quotes, updatedAt) => {
    const columns = [
        quotes.slice(0, COLUMN_SIZE),
        quotes.slice(COLUMN_SIZE),
    ];

    return (
        <div className="board">
            <div className="grid">
                {columns.map((column, index) => (
                    <div className="column" key={index}>
                        {column.map(renderQuote)}
                    </div>
                ))}
            </div>
            {updatedAt && <div className="footer">更新於 {updatedAt}</div>}
        </div>
    );
};

export const render = ({ output }) => {
    const normalizedOutput = typeof output === "string" ? output.trim() : "";

    if (!normalizedOutput) {
        return renderBoard(LIVE_PLACEHOLDER_QUOTES, "");
    }

    try {
        const parsed = JSON.parse(normalizedOutput);
        const quotes = Array.isArray(parsed) ? parsed : parsed.quotes || [];
        const updatedAt = Array.isArray(parsed) ? "" : parsed.updatedAt || "";
        return renderBoard(quotes, updatedAt);
    } catch (e) {
        return (
            <div className="error">
                <div className="error-title">parse failed: {e.message}</div>
                <pre>{normalizedOutput}</pre>
            </div>
        );
    }
};

export const className = `
top: 196px;
left: 16px;
position: absolute;
color: #f0f0f0;
font-family: "SF Pro Display", "PingFang TC", "PingFang SC", sans-serif;
font-weight: 600;
font-size: 11px;

.board {
  width: 308px;
  padding: 8px 16px 12px;
  border-radius: 28px;
  background: linear-gradient(
    180deg,
    rgba(45, 45, 47, 0.96) 0%,
    rgba(11, 11, 12, 0.94) 100%
  );
  border: 1px solid rgba(255, 255, 255, 0.24);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 28px 64px rgba(0, 0, 0, 0.4);
  backdrop-filter: blur(18px);
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 16px;
}

.column {
  display: flex;
  flex-direction: column;
}

.quote {
  padding: 12px 2px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.18);
}

.quote:last-child {
  border-bottom: none;
  padding-bottom: 4px;
}

.quote-main {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
}

.quote-left {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

.label-wrap {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 6px;
}

.triangle {
  width: 0;
  height: 0;
  flex: 0 0 auto;
  margin-top: 1px;
  border-left: 6px solid transparent;
  border-right: 6px solid transparent;
}

.triangle.up {
  border-bottom: 12px solid;
}

.triangle.down {
  border-top: 12px solid;
}

.symbol {
  font-size: 13px;
  line-height: 1.1;
  letter-spacing: -0.03em;
  color: #ececec;
  white-space: nowrap;
}

.price {
  line-height: 1.15;
  letter-spacing: -0.01em;
  color: rgba(255, 255, 255, 0.9);
  padding-left: 18px;
}

.delta-wrap {
  text-align: right;
  flex: 0 0 auto;
}

.change {
  line-height: 1.15;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.change + .change {
  margin-top: 4px;
}

.footer {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.18);
  text-align: right;
  font-size: 10px;
  font-weight: 400;
  letter-spacing: 0.02em;
  color: rgba(255, 255, 255, 0.45);
}

.up {
  color: #3ddc69;
}

.down {
  color: #ff513f;
}

.error {
  padding: 20px;
  border-radius: 18px;
  background: rgba(11, 11, 12, 0.96);
  color: #ff6b6b;
  font-family: "SF Mono", "Menlo", monospace;
  white-space: pre-wrap;
}

.error-title {
  margin-bottom: 12px;
  font-weight: 700;
}

.error pre {
  margin: 0;
}
`;
