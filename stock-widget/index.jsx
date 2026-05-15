export const refreshFrequency = 900000;
const COLUMN_SIZE = 6;
const QUOTE_DEFS = [
    { symbol: "VWRA.L", source: "stooq", code: "vwra.uk" },
    { symbol: "USSC.L", source: "stooq", code: "ussc.uk" },
    { symbol: "AVDV", source: "stooq", code: "avdv.us" },
    { symbol: "AVES", source: "stooq", code: "aves.us" },
    { symbol: "AGGU.L", source: "stooq", code: "aggu.uk" },
    { symbol: "IB01.L", source: "stooq", code: "ib01.uk" },
    { symbol: "TWII", source: "twse_index", code: "tse_t00.tw", priceDigits: 0, changeDigits: 2 },
    { symbol: "0050.TW", source: "twse_stock", code: "0050.tw" },
    { symbol: "S&P500", source: "stooq", code: "^spx", priceDigits: 0, changeDigits: 2 },
    { symbol: "BTC/USD", source: "coinbase", code: "BTC-USD", priceDigits: 0, changeDigits: 0 },
    { symbol: "ETH/USD", source: "coinbase", code: "ETH-USD", priceDigits: 0, changeDigits: 2 },
    { symbol: "USD/TWD", source: "coinbase", code: "USD-TWD" },
];

const sourceCodes = QUOTE_DEFS.reduce((groups, quote) => {
    groups[quote.source] = groups[quote.source] || [];
    groups[quote.source].push(quote.code);
    return groups;
}, {});

const STOOQ_CODES = sourceCodes.stooq || [];
const TWSE_STOCK_CODES = sourceCodes.twse_stock || [];
const TWSE_INDEX_CODES = sourceCodes.twse_index || [];
const COINBASE_CODES = sourceCodes.coinbase || [];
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
const STOOQ_ROW_FETCH_EXPORTS = STOOQ_CODES.map(
    (code, index) => `export STOOQ_ROW_${index}="$(fetch_stooq_row ${JSON.stringify(code)})"`,
).join("\n");
const STOOQ_TITLE_FETCH_EXPORTS = STOOQ_CODES.map(
    (code, index) => `export STOOQ_TITLE_${index}="$(fetch_stooq_title ${JSON.stringify(code)})"`,
).join("\n");
const STOOQ_ROW_CACHE_EXPORTS = STOOQ_CODES.map(
    (code, index) => `export STOOQ_ROW_CACHE_${index}="$(read_stooq_cache row ${JSON.stringify(code)})"`,
).join("\n");
const STOOQ_TITLE_CACHE_EXPORTS = STOOQ_CODES.map(
    (code, index) => `export STOOQ_TITLE_CACHE_${index}="$(read_stooq_cache title ${JSON.stringify(code)})"`,
).join("\n");
const COINBASE_CURRENT_FETCH_EXPORTS = COINBASE_CODES.map(
    (code, index) => `export COINBASE_CURRENT_${index}="$(fetch_coinbase_spot ${JSON.stringify(code)})"`,
).join("\n");
const COINBASE_PREV_FETCH_EXPORTS = COINBASE_CODES.map(
    (code, index) => `export COINBASE_PREV_${index}="$(fetch_coinbase_spot ${JSON.stringify(code)} "$COINBASE_PREV_DATE")"`,
).join("\n");
const LIVE_PLACEHOLDER_JSON = JSON.stringify({ updatedAt: "", quotes: LIVE_PLACEHOLDER_QUOTES });
const PYTHON_NORMALIZER_SCRIPT = `
import json
import os
import re
from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

quote_defs = json.loads(os.environ.get("QUOTE_DEFS_JSON", "[]"))
stooq_codes = json.loads(os.environ.get("STOOQ_CODES_JSON", "[]"))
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

def is_stooq_row_usable(payload):
    row = (payload or "").strip()
    if not row:
        return False
    lowered = row.lower()
    if "exceeded the daily hits limit" in lowered or "the data has been hidden" in lowered:
        return False
    columns = [column.strip() for column in row.split(",")]
    return len(columns) >= 7

def pick_payload(primary_payload, cached_payload, validator=None):
    if validator is None:
        return primary_payload or cached_payload
    if validator(primary_payload):
        return primary_payload
    if validator(cached_payload):
        return cached_payload
    return primary_payload or cached_payload

def build_quote(quote_def, price, change, pct):
    price_digits = quote_def.get("priceDigits", 2)
    change_digits = quote_def.get("changeDigits", 2)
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

def parse_stooq(quote_def, row_payload, title_payload):
    row = pick_payload(row_payload, stooq_cached_rows.get(quote_def["code"], ""), is_stooq_row_usable).strip()
    title = pick_payload(title_payload, stooq_cached_titles.get(quote_def["code"], "")).strip()
    if not row or not title:
        return placeholder(quote_def["symbol"])

    columns = [column.strip() for column in row.split(",")]
    if len(columns) < 7:
        return placeholder(quote_def["symbol"])

    close_value = to_decimal(columns[6])
    pct_match = re.search(r"\\(([+-]?\\d+(?:\\.\\d+)?)%\\)", title)
    pct_value = to_decimal(pct_match.group(1) if pct_match else None)
    if close_value is None or pct_value is None:
        return placeholder(quote_def["symbol"])

    denominator = Decimal("100") + pct_value
    if denominator == 0:
        return placeholder(quote_def["symbol"])

    previous_close = (close_value * Decimal("100")) / denominator
    change_value = close_value - previous_close
    return build_quote(quote_def, close_value, change_value, pct_value)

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

def parse_twse_index(quote_def, payload):
    entry = find_twse_entry(payload, quote_def["code"])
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

stooq_rows = {
    code: os.environ.get(f"STOOQ_ROW_{index}", "")
    for index, code in enumerate(stooq_codes)
}
stooq_titles = {
    code: os.environ.get(f"STOOQ_TITLE_{index}", "")
    for index, code in enumerate(stooq_codes)
}
stooq_cached_rows = {
    code: os.environ.get(f"STOOQ_ROW_CACHE_{index}", "")
    for index, code in enumerate(stooq_codes)
}
stooq_cached_titles = {
    code: os.environ.get(f"STOOQ_TITLE_CACHE_{index}", "")
    for index, code in enumerate(stooq_codes)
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

try:
    quotes = []

    for quote_def in quote_defs:
        try:
            if quote_def["source"] == "stooq":
                quote = parse_stooq(
                    quote_def,
                    stooq_rows.get(quote_def["code"], ""),
                    stooq_titles.get(quote_def["code"], ""),
                )
            elif quote_def["source"] == "twse_stock":
                quote = parse_twse_stock(quote_def, twse_stocks_payload)
            elif quote_def["source"] == "twse_index":
                quote = parse_twse_index(quote_def, twse_index_payload)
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

fetch_url() {
  curl --silent --fail --location \
    --connect-timeout 3 --max-time 6 \
    "$1" 2>/dev/null || return 0
}

is_cache_fresh() {
  local path=$1
  local max_age=$2
  [ -f "$path" ] || return 1
  local now last
  now=$(date +%s)
  last=$(stat -f %m "$path" 2>/dev/null || echo 0)
  [ $((now - last)) -lt "$max_age" ]
}

cache_key() {
  printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '_'
}

cache_path() {
  local key=$1
  printf '%s/%s.txt' "$STOCK_WIDGET_CACHE_DIR" "$(cache_key "$key")"
}

stooq_cache_path() {
  local kind=$1
  local code=$2
  cache_path "$kind-$code"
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

read_stooq_cache() {
  local kind=$1
  local code=$2
  local path
  path=$(stooq_cache_path "$kind" "$code")
  if [ -f "$path" ]; then
    cat "$path"
  fi
}

write_stooq_cache() {
  local kind=$1
  local code=$2
  local payload=$3
  local path
  path=$(stooq_cache_path "$kind" "$code")
  [ -n "$payload" ] || return 0
  printf '%s' "$payload" > "$path"
}

is_stooq_row_usable() {
  local payload=\${1-}
  [ -n "$payload" ] || return 1
  case "$payload" in
    *"Exceeded the daily hits limit"*|*"The data has been hidden"*)
      return 1
      ;;
  esac
  [[ "$payload" == *,*,*,*,*,*,* ]]
}

fetch_stooq_row() {
  local code=$1
  local cache
  cache=$(stooq_cache_path row "$code")
  if is_cache_fresh "$cache" 14400; then
    cat "$cache"
    return
  fi
  local payload
  payload=$(fetch_url "https://stooq.com/q/l/?s=$code&i=d" || true)
  if is_stooq_row_usable "$payload"; then
    write_stooq_cache row "$code" "$payload"
    printf '%s' "$payload"
  fi
}

fetch_stooq_title() {
  local code=$1
  local cache
  cache=$(stooq_cache_path title "$code")
  if is_cache_fresh "$cache" 14400; then
    cat "$cache"
    return
  fi
  local html
  local title
  html=$(fetch_url "https://stooq.com/q/?s=$code" || true)
  title=$(printf '%s' "$html" | perl -0ne 'print $1 if /<title>(.*?)<\\/title>/si' || true)
  if [ -n "$title" ]; then
    write_stooq_cache title "$code" "$title"
    printf '%s' "$title"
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

TWSE_STOCK_CODES=${JSON.stringify(TWSE_STOCK_REQUEST_CODES.join("|"))}
TWSE_INDEX_CODES=${JSON.stringify(TWSE_INDEX_CODES.join("|"))}
COINBASE_PREV_DATE=$(python3 -c "from datetime import date, timedelta; print((date.today() - timedelta(days=1)).isoformat())")
LIVE_PLACEHOLDER_JSON=${JSON.stringify(LIVE_PLACEHOLDER_JSON)}
FINAL_CACHE_PATH="$STOCK_WIDGET_CACHE_DIR/final.json"
FINAL_CACHE_JSON=""
if [ -f "$FINAL_CACHE_PATH" ]; then
  FINAL_CACHE_JSON=$(cat "$FINAL_CACHE_PATH")
fi

TWSE_STOCKS=$(curl -sf --connect-timeout 3 --max-time 6 "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=$TWSE_STOCK_CODES" 2>/dev/null || true)
TWSE_INDEX=$(curl -sf --connect-timeout 3 --max-time 6 "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=$TWSE_INDEX_CODES" 2>/dev/null || true)

export QUOTE_DEFS_JSON=${JSON.stringify(JSON.stringify(QUOTE_DEFS))}
export STOOQ_CODES_JSON=${JSON.stringify(JSON.stringify(STOOQ_CODES))}
export COINBASE_CODES_JSON=${JSON.stringify(JSON.stringify(COINBASE_CODES))}
${STOOQ_ROW_FETCH_EXPORTS}
${STOOQ_TITLE_FETCH_EXPORTS}
${STOOQ_ROW_CACHE_EXPORTS}
${STOOQ_TITLE_CACHE_EXPORTS}
${COINBASE_CURRENT_FETCH_EXPORTS}
${COINBASE_PREV_FETCH_EXPORTS}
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
                <div className={`change ${quote.direction}`}>
                    {quote.change}
                </div>
                <div className={`change pct ${quote.direction}`}>
                    {quote.changePct}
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

.change.pct {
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
