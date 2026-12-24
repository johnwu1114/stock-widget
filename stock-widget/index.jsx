import { run } from "uebersicht";

export const refreshFrequency = 900000;
const COLUMN_SIZE = 6;
const QUOTE_DEFS = [
    { symbol: "VALU.L", source: "yahoo", code: "VALU.L" },
    { symbol: "USSC.L", source: "yahoo", code: "USSC.L" },
    { symbol: "AVDV", source: "yahoo", code: "AVDV" },
    { symbol: "AVES", source: "yahoo", code: "AVES" },
    { symbol: "VT", source: "yahoo", code: "VT" },
    { symbol: "S&P500", source: "yahoo", code: "^GSPC", priceDigits: 0, changeDigits: 2 },
    { symbol: "TWII", source: "twse_index", code: "tse_t00.tw", nightFutures: "TXF", nightSymbol: "TWII 夜", priceDigits: 0, changeDigits: 2, fallback: { source: "yahoo", code: "^TWII" } },
    { symbol: "009816.TW", source: "twse_stock", code: "009816.tw", fallback: { source: "yahoo", code: "009816.TW" } },
    { symbol: "XAU/USD", source: "binance", code: "XAUUSDT", priceDigits: 1, changeDigits: 1, fallback: { source: "yahoo", code: "GC=F" } },
    { symbol: "BTC/USD", source: "yahoo", code: "BTC-USD", priceDigits: 0, changeDigits: 0, fallback: { source: "kraken", code: "XBTUSD" } },
    { symbol: "ETH/USD", source: "yahoo", code: "ETH-USD", priceDigits: 0, changeDigits: 2, fallback: { source: "kraken", code: "ETHUSD" } },
    { symbol: "USD/TWD", source: "yahoo", code: "TWD=X" },
];

// 主來源與 fallback 來源一起分組，fallback 的上游也會每次抓。
const sourceCodes = QUOTE_DEFS.flatMap((quote) => [quote, quote.fallback].filter(Boolean)).reduce((groups, quote) => {
    groups[quote.source] = groups[quote.source] || [];
    if (!groups[quote.source].includes(quote.code)) {
        groups[quote.source].push(quote.code);
    }
    return groups;
}, {});

const YAHOO_CODES = sourceCodes.yahoo || [];
const KRAKEN_CODES = sourceCodes.kraken || [];
const BINANCE_CODES = sourceCodes.binance || [];
const TWSE_STOCK_CODES = sourceCodes.twse_stock || [];
const TWSE_INDEX_CODES = sourceCodes.twse_index || [];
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
const KRAKEN_FETCH_EXPORTS = KRAKEN_CODES.map(
    (code, index) => `export KRAKEN_JSON_${index}="$(fetch_kraken ${JSON.stringify(code)})"`,
).join("\n");
const BINANCE_FETCH_EXPORTS = BINANCE_CODES.map(
    (code, index) => `export BINANCE_JSON_${index}="$(fetch_binance ${JSON.stringify(code)})"`,
).join("\n");
const TAIFEX_NIGHT_FETCH_EXPORTS = TAIFEX_NIGHT_CIDS.map(
    (cid) => `export TAIFEX_NIGHT_${cid}="$(fetch_taifex_night ${JSON.stringify(cid)})"
fetch_taifex_chart "TAIFEX_NIGHT_${cid}" "TAIFEX_CHART_${cid}" "TAIFEX_CHART_STATUS_${cid}"`,
).join("\n");
const LIVE_PLACEHOLDER_JSON = JSON.stringify({ updatedAt: "", quotes: LIVE_PLACEHOLDER_QUOTES });

// 報價與折線分開執行，共用解析與格式化，確保兩者選到同一個來源。
const PYTHON_QUOTE_HELPERS = `
import math
import re
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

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

def chart_number(value):
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None

# 限定十進位，避免 Python 接受底線、JS 接受十六進位。
def decimal_price(value):
    if isinstance(value, str) and not re.fullmatch("[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?", value.strip(" \\t\\n\\r\\f\\v")):
        return None
    return chart_number(value)

# 紐約 17:00 一定在當天的夏令切換之後。分別計算兩天的日界。
def new_york_close(day):
    march = datetime(day.year, 3, 8, 7, tzinfo=timezone.utc)
    november = datetime(day.year, 11, 1, 6, tzinfo=timezone.utc)
    spring = march + timedelta(days=(6 - march.weekday()) % 7)
    fall = november + timedelta(days=(6 - november.weekday()) % 7)
    noon = day.replace(hour=12)
    return day.replace(hour=21 if spring <= noon < fall else 22)

def parse_binance(quote_def, payload):
    # Python 預設接受未加引號的 NaN 與 Infinity，JS 的 JSON.parse 會拒絕整份回應。
    def reject_constant(value):
        raise ValueError(value)

    try:
        rows = json.loads(payload, parse_constant=reject_constant)
        if not isinstance(rows, list):
            return None
        bars = {}
        for row in rows:
            if not isinstance(row, list) or len(row) < 5:
                continue
            t, close = row[0], row[4]
            # 兩版都只接受 Python datetime 可表示的年份（0001–9999）。
            if type(t) not in (int, float) or not -62135596800000 <= t < 253402300800000 or int(t) != t:
                continue
            if isinstance(close, str) and (decimal_price(close) or 0) > 0:
                # 只用浮點數檢查有限範圍，漲跌仍用原字串轉 Decimal。
                bars[int(t)] = Decimal(close.strip())
        if not bars:
            return None

        times = sorted(bars)
        last = times[-1]
        day = datetime.fromtimestamp(last // 1000, timezone.utc).replace(hour=0, minute=0, second=0)
        if last < new_york_close(day).timestamp() * 1000:
            day -= timedelta(days=1)
        start = int(new_york_close(day).timestamp())
        end = int(new_york_close(day + timedelta(days=1)).timestamp())
        previous = next((bars[t] for t in reversed(times) if t < start * 1000), None)
        if previous is None:
            return None
        price = bars[last]
        change = price - previous
        quote = build_quote(quote_def, price, change, change / previous * Decimal("100"))
        visible = [t for t in times if start * 1000 <= t < end * 1000]
        series = None
        if len(visible) >= 2:
            series = {"start": start, "end": end, "times": [t / 1000 for t in visible],
                      "points": [float(bars[t]) for t in visible], "baseline": float(previous)}
        return quote, series
    except (TypeError, ValueError, ArithmeticError, OSError, RecursionError):
        return None

binance_payloads = {
    code: os.environ.get(f"BINANCE_JSON_{index}", "")
    for index, code in enumerate(json.loads(os.environ.get("BINANCE_CODES_JSON", "[]")))
}
`.trim();

// 折線與報價共用同一批資料，另印一行，避免改動 normalizer 的輸出與 final.json。
const PYTHON_CHART_SCRIPT = `
import json
import os
from datetime import datetime, timedelta, timezone

${PYTHON_QUOTE_HELPERS}

# 開盤前 currentTradingPeriod 可能已指向下一場，須以這批 K 棒所屬的時段為準。
def chart_window(periods, last_bar):
    start, end = math.inf, -math.inf
    if isinstance(periods, list):
        for group in periods:
            for period in group if isinstance(group, list) else [group]:
                if not isinstance(period, dict):
                    continue
                begin = chart_number(period.get("start"))
                finish = chart_number(period.get("end"))
                if begin is None or finish is None or finish <= begin:
                    continue
                start = min(start, begin)
                end = max(end, finish)
    if start <= last_bar <= end:
        return start, end
    midnight = math.floor(last_bar / 86400) * 86400
    return midnight, midnight + 86400

def chart_series(index):
    for key in (f"YAHOO_JSON_{index}", f"YAHOO_JSON_CACHE_{index}"):
        try:
            result = json.loads(os.environ.get(key, ""))["chart"]["result"][0]
            meta = result["meta"]
            price = chart_number(meta["regularMarketPrice"])
        except (ValueError, KeyError, IndexError, TypeError):
            continue
        if price is None:
            continue

        # 最新價可用就選定這份資料，點數不足也不混用快取。
        try:
            timestamps = result["timestamp"]
            closes = result["indicators"]["quote"][0]["close"]
        except (KeyError, IndexError, TypeError):
            return None
        if not isinstance(timestamps, list) or not isinstance(closes, list):
            return None
        bars = [(t, v) for t, v in zip(map(chart_number, timestamps), map(chart_number, closes))
                if t is not None and v is not None]
        if not bars:
            return None

        last_bar = bars[-1][0]
        start, end = chart_window(meta.get("tradingPeriods"), last_bar)
        times, points = [], []
        for t, v in bars:
            if start <= t <= end:
                times.append(t)
                points.append(v)
        market_time = chart_number(meta.get("regularMarketTime"))
        t = market_time if market_time is not None else last_bar
        times.append(min(end, max(last_bar, t)))
        points.append(price)
        if len(points) < 2:
            return None
        return {"start": start, "end": end, "times": times, "points": points,
                "baseline": chart_number(meta.get("chartPreviousClose"))}

# 午夜後仍屬同一場夜盤。以開盤為原點，換算成經過的秒數。
def night_time(value, start):
    if not isinstance(value, str) or not re.fullmatch("[0-9]{6}", value):
        return None
    hour, minute, second = int(value[:2]), int(value[2:4]), int(value[4:])
    if hour >= 24 or minute >= 60 or second >= 60:
        return None
    return start + (hour - 15) % 24 * 3600 + minute * 60 + second

# 回傳 (折線, 失敗原因)，成功時原因是 None。原因只給 record_night_chart 寫紀錄。
def night_chart_series(cid):
    try:
        quotes = json.loads(os.environ[f"TAIFEX_NIGHT_{cid}"])["RtData"]["QuoteList"]
        entry = next(q for q in quotes if isinstance(q, dict) and not str(q.get("SymbolID")).endswith("-P"))
        symbol = entry.get("SymbolID")
        if not isinstance(symbol, str) or not re.fullmatch("[A-Za-z0-9-]+", symbol):
            return None, "近月代碼不合法"
        payload = json.loads(os.environ[f"TAIFEX_CHART_{cid}"])
        # 錯誤回應可能沒有 RtData，先看 RtCode，紀錄才看得到它。
        if payload.get("RtCode", "0") != "0":
            return None, f"RtCode={payload.get('RtCode')} {payload.get('RtMsg') or ''}".strip()
        data = payload["RtData"]
        if data.get("SymbolID", symbol) != symbol:
            return None, "分 K 代碼不符"
        date = entry["CDate"]
        if not isinstance(date, str) or not re.fullmatch("[0-9]{8}", date):
            return None, "CDate 無效"
        day = datetime.strptime(date, "%Y%m%d")
        start = int(day.replace(hour=15, tzinfo=timezone(timedelta(hours=8))).timestamp())
        end = start + 14 * 3600
        times, points = [], []
        for tick in data["Ticks"]:
            if not isinstance(tick, list) or len(tick) < 5:
                continue
            t = night_time(tick[0], start)
            close = decimal_price(tick[4])
            if t is not None and start <= t <= end and close is not None:
                times.append(t)
                points.append(close)
        price = decimal_price(entry.get("CLastPrice"))
        if times and price is not None and price > 0:
            t = night_time(entry.get("CTime"), start)
            times.append(min(end, max(times[-1], t if t is not None else times[-1])))
            points.append(price)
        if len(points) < 2:
            return None, f"點數={len(points)}"
        return {"start": start, "end": end, "times": times, "points": points,
                "baseline": decimal_price(entry.get("CRefPrice"))}, None
    except Exception as error:
        # 夜盤資料異常時保留其他標的的折線。
        return None, f"例外 {type(error).__name__}"

# 只在開始失敗、原因改變、恢復時各寫一行，最多留 200 行。
# 夜盤清單沒抓到時報價會退回現貨，不記。寫紀錄失敗不影響折線輸出。
def record_night_chart(cid, failure):
    path = os.environ.get("NIGHT_CHART_LOG", "")
    if not path or not os.environ.get(f"TAIFEX_NIGHT_{cid}", "").strip():
        return
    try:
        try:
            with open(path, encoding="utf-8", errors="replace") as file:
                lines = file.read().splitlines()
        except FileNotFoundError:
            lines = []
        prefix = f"{cid} "
        states = [line.split(" ", 2)[2] for line in lines if len(line.split(" ", 2)) == 3]
        last = next((state for state in reversed(states) if state.startswith(prefix)), prefix + "正常")
        # 原因可能含上游給的字串；換行這類字元會把一筆拆成多行，讓去重失效。
        state = prefix + (f"失敗 {' '.join(str(failure).split())[:200]}" if failure else "正常")
        if state == last:
            return
        taipei = timezone(timedelta(hours=8))
        now = os.environ.get("TAIPEI_NOW")
        stamp = (datetime.fromisoformat(now).astimezone(taipei) if now else datetime.now(taipei)).strftime("%Y-%m-%d %H:%M:%S")
        lines = (lines + [f"{stamp} {state}"])[-200:]
        # 先寫暫存檔再換名，寫到一半中止不會截掉舊紀錄。
        with open(f"{path}.tmp", "w", encoding="utf-8") as file:
            file.write("\\n".join(lines) + "\\n")
        os.replace(f"{path}.tmp", path)
    except Exception:
        pass

try:
    defs = json.loads(os.environ["QUOTE_DEFS_JSON"])
    codes = json.loads(os.environ["YAHOO_CODES_JSON"])
    indices = {code: index for index, code in enumerate(codes)}
    charts = {}
    for quote_def in defs:
        if quote_def["source"] == "binance":
            parsed = parse_binance(quote_def, binance_payloads.get(quote_def["code"], ""))
            if parsed:
                _, series = parsed
                if series:
                    charts[quote_def["symbol"]] = series
                # 報價可用時，即使只有一根 K 也不混用 Yahoo 折線。
                continue
        if quote_def.get("nightSymbol") and quote_def.get("nightFutures"):
            cid = quote_def["nightFutures"]
            night, failure = night_chart_series(cid)
            if night:
                charts[quote_def["nightSymbol"]] = night
            # 抓取失敗時，bash 給的 curl 結束碼與 HTTP 碼比解析例外更有用。
            record_night_chart(cid, None if night else os.environ.get(f"TAIFEX_CHART_STATUS_{cid}") or failure)
        source = quote_def if quote_def["source"] == "yahoo" else quote_def.get("fallback")
        if not source or source["source"] != "yahoo" or source["code"] not in indices:
            continue
        series = chart_series(indices[source["code"]])
        if series:
            charts[quote_def["symbol"]] = series
    print(json.dumps({"charts": charts}, allow_nan=False))
except Exception:
    print('{"charts": {}}')
`.trim();

const PYTHON_NORMALIZER_SCRIPT = `
import json
import os
from datetime import datetime, time, timedelta, timezone

${PYTHON_QUOTE_HELPERS}

TAIPEI_TZ = timezone(timedelta(hours=8))

quote_defs = json.loads(os.environ.get("QUOTE_DEFS_JSON", "[]"))
yahoo_codes = json.loads(os.environ.get("YAHOO_CODES_JSON", "[]"))
kraken_codes = json.loads(os.environ.get("KRAKEN_CODES_JSON", "[]"))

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

def yahoo_previous_close(result):
    return to_decimal((result.get("meta") or {}).get("chartPreviousClose"))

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

def parse_kraken(quote_def, payload):
    parsed = load_json(payload)
    if not isinstance(parsed, dict) or parsed.get("error"):
        return placeholder(quote_def["symbol"])

    # 回傳的 key 是 Kraken 內部名稱（XBTUSD → XXBTZUSD），一次只查一對，直接取唯一一筆。
    entries = list((parsed.get("result") or {}).values())
    if len(entries) != 1 or not isinstance(entries[0], dict):
        return placeholder(quote_def["symbol"])

    # o 是當天 UTC 00:00 開盤價，與 Yahoo 加密幣的 chartPreviousClose 同一個基準。
    current_price = to_decimal((entries[0].get("c") or [None])[0])
    open_price = to_decimal(entries[0].get("o"))
    if current_price is None or open_price is None or open_price == 0:
        return placeholder(quote_def["symbol"])

    change_value = current_price - open_price
    pct_value = (change_value / open_price) * Decimal("100")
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

    # 最近一個快照沒有成交時 z 是 "-"，最後一筆成交價改放在 trade.z。
    current_price = to_decimal(entry.get("z"))
    trade = entry.get("trade")
    if current_price is None and isinstance(trade, dict):
        current_price = to_decimal(trade.get("z"))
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

yahoo_payloads = {
    code: os.environ.get(f"YAHOO_JSON_{index}", "")
    for index, code in enumerate(yahoo_codes)
}
yahoo_cached_payloads = {
    code: os.environ.get(f"YAHOO_JSON_CACHE_{index}", "")
    for index, code in enumerate(yahoo_codes)
}
twse_stocks_payload = os.environ.get("TWSE_STOCKS", "")
twse_index_payload = os.environ.get("TWSE_INDEX", "")
taifex_night_payloads = {
    quote_def["nightFutures"]: os.environ.get(f"TAIFEX_NIGHT_{quote_def['nightFutures']}", "")
    for quote_def in quote_defs
    if quote_def.get("nightFutures")
}

kraken_payloads = {
    code: os.environ.get(f"KRAKEN_JSON_{index}", "")
    for index, code in enumerate(kraken_codes)
}

def parse_source(quote_def, use_cache=True):
    try:
        if quote_def["source"] == "binance" and not use_cache:
            parsed = parse_binance(quote_def, binance_payloads.get(quote_def["code"], ""))
            if parsed:
                return parsed[0]
        if quote_def["source"] == "yahoo":
            return parse_yahoo(
                quote_def,
                yahoo_payloads.get(quote_def["code"], ""),
                yahoo_cached_payloads.get(quote_def["code"], "") if use_cache else "",
            )
        if quote_def["source"] == "kraken":
            return parse_kraken(quote_def, kraken_payloads.get(quote_def["code"], ""))
        if quote_def["source"] == "twse_stock":
            return parse_twse_stock(quote_def, twse_stocks_payload)
        if quote_def["source"] == "twse_index":
            return parse_twse_index(
                quote_def,
                twse_index_payload,
                taifex_night_payloads.get(quote_def.get("nightFutures"), ""),
            )
    except Exception:
        pass
    return placeholder(quote_def["symbol"])

def is_placeholder(quote):
    return (quote.get("price") or "--") == "--"

def last_good_quote(quote_def, cached_quotes):
    # 日盤時段只接受現貨的舊值，理由同 parse_taifex_night 的時段硬閘。
    symbols = {quote_def["symbol"]}
    if quote_def.get("nightSymbol") and not is_twse_day_hours(taipei_now()):
        symbols.add(quote_def["nightSymbol"])
    for cached in cached_quotes:
        if isinstance(cached, dict) and cached.get("symbol") in symbols and not is_placeholder(cached):
            return cached
    return None

try:
    cached_raw = (os.environ.get("FINAL_CACHE_JSON") or "").strip()
    try:
        cached_quotes = (load_json(cached_raw) or {}).get("quotes") or []
    except Exception:
        cached_quotes = []

    quotes = []
    has_real = False

    # 每筆依序試：主來源即時值 → fallback 即時值 → 主來源快取 → fallback 快取 → 上一次畫面上的成功值。
    # 即時值要先於快取：Yahoo 的逐筆快取幾乎永遠存在，先吃快取的話 fallback 永遠輪不到。
    for quote_def in quote_defs:
        fallback = quote_def.get("fallback")
        candidates = [quote_def]
        if fallback:
            candidates.append(dict(quote_def, source=fallback["source"], code=fallback["code"]))

        quote = placeholder(quote_def["symbol"])
        for use_cache in (False, True):
            for candidate in candidates:
                if is_placeholder(quote):
                    quote = parse_source(candidate, use_cache)

        if is_placeholder(quote):
            quote = last_good_quote(quote_def, cached_quotes) or quote
        else:
            has_real = True

        quotes.append(quote)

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
  payload=$(fetch_url "https://query1.finance.yahoo.com/v8/finance/chart/$encoded?interval=5m&range=1d" || true)
  if is_yahoo_payload_usable "$payload"; then
    write_market_cache "yahoo-$code" "$payload"
    printf '%s' "$payload"
  fi
}

fetch_kraken() {
  curl -sf --connect-timeout 3 --max-time 6 \
    "https://api.kraken.com/0/public/Ticker?pair=$1" 2>/dev/null || return 0
}

fetch_binance() {
  curl -sf --connect-timeout 3 --max-time 6 \
    "https://fapi.binance.com/fapi/v1/klines?symbol=$1&interval=5m&limit=320" 2>/dev/null || return 0
}

# MarketType 1 = 夜盤；回傳該商品所有到期月，近月由 Python 挑。
fetch_taifex_night() {
  local cid=$1
  curl -sf --connect-timeout 3 --max-time 6 \
    -H 'Content-Type: application/json' \
    -d '{"MarketType":"1","SymbolType":"F","KindID":"1","CID":"'"$cid"'"}' \
    "https://mis.taifex.com.tw/futures/api/getQuoteList" 2>/dev/null || return 0
}

# 完整解析清單再挑近月，避免 pipefail 因管線提早關閉而中止。
# 分 K 放進第二個參數指名的變數；抓取失敗時把 curl 結束碼與 HTTP 碼放進第三個，給折線腳本寫紀錄。
# 不放在 $(...) 裡呼叫，變數才帶得出來。
fetch_taifex_chart() {
  local symbol response http rc=0
  export "$2=" "$3="
  symbol=$(python3 - "$1" <<'PY'
import json, os, re, sys
quotes = json.loads(os.environ[sys.argv[1]])["RtData"]["QuoteList"]
for entry in quotes:
    if not isinstance(entry, dict) or str(entry.get("SymbolID")).endswith("-P"):
        continue
    symbol = entry.get("SymbolID")
    if isinstance(symbol, str) and re.fullmatch("[A-Za-z0-9-]+", symbol):
        print(symbol)
    break
PY
  ) || return 0
  [ -n "$symbol" ] || return 0
  response=$(curl -s --connect-timeout 3 --max-time 6 -w '\\n%{http_code}' \
    -H 'Content-Type: application/json' \
    -d '{"SymbolID":"'"$symbol"'"}' \
    "https://mis.taifex.com.tw/futures/api/getChartData1M" 2>/dev/null) || rc=$?
  http=\${response##*$'\\n'}
  if [ "$rc" -ne 0 ] || [ "$http" != 200 ]; then
    export "$3=curl=$rc http=$http"
    return 0
  fi
  export "$2=\${response%$'\\n'*}"
}

TWSE_STOCK_CODES=${JSON.stringify(TWSE_STOCK_REQUEST_CODES.join("|"))}
TWSE_INDEX_CODES=${JSON.stringify(TWSE_INDEX_CODES.join("|"))}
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
export KRAKEN_CODES_JSON=${JSON.stringify(JSON.stringify(KRAKEN_CODES))}
export BINANCE_CODES_JSON=${JSON.stringify(JSON.stringify(BINANCE_CODES))}
${YAHOO_CACHE_EXPORTS}
${YAHOO_FETCH_EXPORTS}
${KRAKEN_FETCH_EXPORTS}
${BINANCE_FETCH_EXPORTS}
${TAIFEX_NIGHT_FETCH_EXPORTS}
export TWSE_STOCKS
export TWSE_INDEX
export LIVE_PLACEHOLDER_JSON
export FINAL_CACHE_PATH
export FINAL_CACHE_JSON
export NIGHT_CHART_LOG="$STOCK_WIDGET_CACHE_DIR/night-chart.log"

python3 - <<'PY'
${PYTHON_NORMALIZER_SCRIPT}
PY

python3 - <<'PY' || true
${PYTHON_CHART_SCRIPT}
PY
`.trim();
const liveCommand = `
/bin/bash <<'BASH'
${liveScript}
BASH
`.trim();
export const command = liveCommand;

function quoteUrl(def) {
    const source = def.source === "yahoo" ? def : def.fallback;
    if (!source || source.source !== "yahoo" || !source.code) return null;
    const encoded = encodeURIComponent(source.code);
    return def.source === "twse_index" || def.source === "twse_stock"
        ? `https://tw.stock.yahoo.com/quote/${encoded}`
        : `https://finance.yahoo.com/quote/${encoded}/`;
}

function shellQuote(value) {
    return "'" + value.replace(/'/g, "'\\''") + "'";
}

function splitOutput(output) {
    const lines = (typeof output === "string" ? output.trim() : "").split("\n");
    const index = lines.findIndex((line) => line.startsWith('{"charts"'));
    let charts = {};
    if (index !== -1) {
        const [chartLine] = lines.splice(index, 1);
        try {
            charts = JSON.parse(chartLine).charts || {};
        } catch (_) {
            // 折線資料損壞時，仍照常解析報價。
        }
    }
    return { quoteJson: lines.join("\n").trim(), charts };
}

function chartGeometry(series) {
    if (!series || !Array.isArray(series.points)) return null;
    const { start, end, times, points, baseline } = series;
    if (points.length < 2 || !points.every(Number.isFinite)) return null;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    if (!Array.isArray(times) || times.length !== points.length || !times.every(Number.isFinite)) return null;
    const hasBaseline = Number.isFinite(baseline);
    const range = hasBaseline ? [...points, baseline] : points;
    let low = Math.min(...range);
    let high = Math.max(...range);
    if (low === high) {
        low -= 1;
        high += 1;
    }
    const width = 150;
    const height = 42;
    const top = height * 0.4;
    const bottom = height - 2;
    const x = (time) => (time - start) / (end - start) * width;
    const y = (value) => top + (high - value) / (high - low) * (bottom - top);
    const line = points.map((value, index) => `${x(times[index])},${y(value)}`).join(" ");
    const area = `${line} ${x(times[times.length - 1])},${height} ${x(times[0])},${height}`;
    return { line, area, baselineY: hasBaseline ? y(baseline) : null };
}

// 樣式放在純函式區，讓 Node 測試不必解析 JSX。
const BASELINE_STYLE = {
    stroke: "currentColor",
    strokeOpacity: "0.6",
    strokeWidth: "1",
    strokeDasharray: "3 2",
    vectorEffect: "non-scaling-stroke",
};

const renderChart = (series, direction) => {
    const geometry = chartGeometry(series);
    if (!geometry) return null;
    const { line, area, baselineY } = geometry;
    return (
        <svg className={`quote-chart ${direction}`} viewBox="0 0 150 42" preserveAspectRatio="none" aria-hidden="true">
            <polygon points={area} fill="currentColor" fillOpacity="0.12" />
            {baselineY !== null && <line x1="0" x2="150" y1={baselineY} y2={baselineY} {...BASELINE_STYLE} />}
            <polyline points={line} fill="none" stroke="currentColor" strokeOpacity="0.5"
                strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
        </svg>
    );
};

const renderQuote = (quote, charts) => {
    const def = QUOTE_DEFS.find((item) => item.symbol === quote.symbol || item.nightSymbol === quote.symbol);
    const available = def && quote.price !== "--";
    const url = available ? quoteUrl(def) : null;
    const series = available ? charts[quote.symbol] : null;
    return (
        <div className={url ? "quote clickable" : "quote"} key={quote.symbol}
            onClick={url ? () => run(`open ${shellQuote(url)}`) : undefined}>
            {renderChart(series, quote.direction)}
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
};

const renderBoard = (quotes, updatedAt, charts = {}) => {
    const columns = [
        quotes.slice(0, COLUMN_SIZE),
        quotes.slice(COLUMN_SIZE),
    ];

    return (
        <div className="board">
            <div className="grid">
                {columns.map((column, index) => (
                    <div className="column" key={index}>
                        {column.map((quote) => renderQuote(quote, charts))}
                    </div>
                ))}
            </div>
            {updatedAt && <div className="footer">更新於 {updatedAt}</div>}
        </div>
    );
};

export const render = ({ output }) => {
    const { quoteJson, charts } = splitOutput(output);

    if (!quoteJson) {
        return renderBoard(LIVE_PLACEHOLDER_QUOTES, "");
    }

    try {
        const parsed = JSON.parse(quoteJson);
        const quotes = Array.isArray(parsed) ? parsed : parsed.quotes || [];
        const updatedAt = Array.isArray(parsed) ? "" : parsed.updatedAt || "";
        return renderBoard(quotes, updatedAt, charts);
    } catch (e) {
        return (
            <div className="error">
                <div className="error-title">parse failed: {e.message}</div>
                <pre>{quoteJson}</pre>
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
  position: relative;
  padding: 12px 2px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.18);
}

.quote.clickable {
  cursor: pointer;
}

.quote.clickable:hover {
  background: rgba(255, 255, 255, 0.05);
}

.quote-chart {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.quote:last-child {
  border-bottom: none;
  padding-bottom: 4px;
}

.quote-main {
  position: relative;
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
