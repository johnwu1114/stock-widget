// 直接貼入 Scriptable。small 的參數 left 顯示左欄，其餘顯示右欄。
// 官方 API：https://scriptable.app/docs/reference/（舊入口：https://docs.scriptable.app/）。
const COLUMN_SIZE = 6;
const REFRESH_INTERVAL = 900000;
// 顯示在 widget 左下角。改版面或行為就遞增：手機上跑的是不是新版，看截圖就分得出來。
const SCRIPT_VERSION = "v17";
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

function sourceCodes(defs = QUOTE_DEFS) {
    return defs.flatMap((quote) => [quote, quote.fallback].filter(Boolean)).reduce((groups, quote) => {
        groups[quote.source] = groups[quote.source] || [];
        if (!groups[quote.source].includes(quote.code)) groups[quote.source].push(quote.code);
        return groups;
    }, {});
}

function yahooCode(def) {
    if (def.source === "yahoo") return def.code;
    return def.fallback?.source === "yahoo" ? def.fallback.code : null;
}

function quoteUrl(def) {
    const code = yahooCode(def);
    if (!code) return null;
    const encoded = encodeURIComponent(code);
    return def.source === "twse_index" || def.source === "twse_stock"
        ? `https://tw.stock.yahoo.com/quote/${encoded}`
        : `https://finance.yahoo.com/quote/${encoded}/`;
}

function buildRequests(defs = QUOTE_DEFS) {
    const groups = sourceCodes(defs);
    const requests = [];
    const add = (source, code, url, options = {}) => requests.push({
        source, code, url, method: "GET", headers: {}, body: null,
        connectTimeout: 3, timeout: 6, followRedirects: false, ...options,
    });
    for (const code of groups.yahoo || []) {
        add("yahoo", code, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(code)}?interval=5m&range=1d`, {
            headers: { "User-Agent": "Mozilla/5.0" }, followRedirects: true,
        });
    }
    for (const source of ["twse_stock", "twse_index"]) {
        const codes = (groups[source] || []).map((code) => source === "twse_stock" && !code.includes("_") ? `tse_${code}` : code);
        add(source, "", `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${codes.join("|")}`);
    }
    for (const code of groups.kraken || []) {
        add("kraken", code, `https://api.kraken.com/0/public/Ticker?pair=${code}`);
    }
    for (const code of groups.binance || []) {
        add("binance", code, `https://fapi.binance.com/fapi/v1/klines?symbol=${code}&interval=5m&limit=320`);
    }
    for (const cid of new Set(defs.map((quote) => quote.nightFutures).filter(Boolean))) {
        add("taifex", cid, "https://mis.taifex.com.tw/futures/api/getQuoteList", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ MarketType: "1", SymbolType: "F", KindID: "1", CID: cid }),
        });
    }
    return requests;
}

const placeholder = (symbol) => ({ symbol, price: "--", change: "--", changePct: "--", direction: "down" });
const LIVE_PLACEHOLDER_QUOTES = QUOTE_DEFS.map(({ symbol }) => placeholder(symbol));
const abs = (value) => value < 0n ? -value : value;
const pow10 = (exponent) => 10n ** BigInt(exponent);

// 以整數係數與十進位尺度表示數值；全程不使用浮點捨入。
function decimal(value) {
    if (value && typeof value.n === "bigint") return value;
    if (value === null || value === undefined) return null;
    const text = String(value).trim().replace(/,/g, "").replace(/_/g, "");
    const match = text.match(/^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?$/);
    if (!match) return null;
    const parts = match[2].split(".");
    let scale = (parts[1] || "").length - Number(match[3] || 0);
    let n = BigInt(parts.join("")) * (match[1] === "-" ? -1n : 1n);
    if (scale < 0) {
        n *= pow10(-scale);
        scale = 0;
    }
    return { n, s: scale, negative: match[1] === "-" };
}

function roundedQuotient(numerator, denominator, halfEven = false) {
    const negative = (numerator < 0n) !== (denominator < 0n);
    const n = abs(numerator);
    const d = abs(denominator);
    let quotient = n / d;
    const twice = (n % d) * 2n;
    if (twice > d || (twice === d && (!halfEven || quotient % 2n !== 0n))) quotient += 1n;
    return negative ? -quotient : quotient;
}

function quantize(value, scale, halfEven = false) {
    const d = decimal(value);
    const n = d.s <= scale ? d.n * pow10(scale - d.s) : roundedQuotient(d.n, pow10(d.s - scale), halfEven);
    return { n, s: scale, negative: d.n < 0n || (d.n === 0n && d.negative) };
}

// Python Decimal 的中間運算使用預設 28 位有效數字與 ROUND_HALF_EVEN。
function contextRound(d) {
    const excess = abs(d.n).toString().length - 28;
    return excess > 0 ? quantize(d, d.s - excess, true) : d;
}

function subtract(a, b) {
    const scale = Math.max(a.s, b.s);
    const n = a.n * pow10(scale - a.s) - b.n * pow10(scale - b.s);
    return contextRound({ n, s: scale, negative: n < 0n });
}

function divide(a, b) {
    if (a.n === 0n) return { n: 0n, s: 0, negative: a.negative !== b.negative };
    const n = abs(a.n) * pow10(Math.max(0, b.s - a.s));
    const d = abs(b.n) * pow10(Math.max(0, a.s - b.s));
    let exponent = n.toString().length - d.toString().length;
    if (exponent >= 0 ? n < d * pow10(exponent) : n * pow10(-exponent) < d) exponent -= 1;
    const scale = 27 - exponent;
    const scaledN = scale >= 0 ? n * pow10(scale) : n;
    const scaledD = scale >= 0 ? d : d * pow10(-scale);
    let coefficient = roundedQuotient(scaledN, scaledD, true);
    if ((a.n < 0n) !== (b.n < 0n)) coefficient = -coefficient;
    return { n: coefficient, s: scale, negative: coefficient < 0n };
}

function formatNum(value, digits = 2) {
    const d = decimal(value);
    if (!d) return "--";
    const rounded = quantize(d, digits);
    if (abs(rounded.n).toString().length > 28) throw new RangeError("超出 Python Decimal 的 28 位精度");
    const text = abs(rounded.n).toString().padStart(digits + 1, "0");
    const integer = (digits ? text.slice(0, -digits) : text).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return `${rounded.negative ? "-" : ""}${integer}${digits ? `.${text.slice(-digits)}` : ""}`;
}

function formatChange(value, digits = 2) {
    const d = decimal(value);
    return d ? `${d.n < 0n ? "-" : "+"}${formatNum(contextRound({ ...d, n: abs(d.n), negative: false }), digits)}` : "--";
}

function formatPct(value, digits = 2) {
    return decimal(value) ? `${formatChange(value, digits)}%` : "--";
}

function buildQuote(def, price, change, pct) {
    const values = [price, change, pct].map(decimal);
    if (values.some((value) => !value)) return placeholder(def.symbol);
    const magnitude = contextRound({ ...values[0], n: abs(values[0].n), negative: false });
    const belowTen = magnitude.s >= 0 ? magnitude.n < 10n * pow10(magnitude.s) : magnitude.n * pow10(-magnitude.s) < 10n;
    const digits = belowTen ? 3 : 2;
    return {
        symbol: def.symbol,
        price: formatNum(price, def.priceDigits ?? digits),
        change: formatChange(change, def.changeDigits ?? digits),
        changePct: formatPct(pct, def.pctDigits ?? 2),
        direction: values[1].n < 0n ? "down" : "up",
    };
}

function fromPrices(def, current, previous) {
    const price = decimal(current);
    const close = decimal(previous);
    if (!price || !close || close.n === 0n) return placeholder(def.symbol);
    const change = subtract(price, close);
    const ratio = divide(change, close);
    const pct = contextRound({ ...ratio, n: ratio.n * 100n });
    return buildQuote(def, price, change, pct);
}

function parseJSON(text) {
    // Python json.loads 的整數不受 53 位限制；保留大型整數 token 的十進位文字。
    const preserved = text.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) => {
        if (/^-?(?:0|[1-9]\d*)$/.test(token) && abs(BigInt(token)) > 9007199254740991n) return JSON.stringify(token);
        return token;
    });
    return JSON.parse(preserved);
}

// Python load_json 也接受 JSON 物件前後夾有非 JSON 文字的回應。
function loadJSON(payload) {
    const text = (payload || "").trim();
    if (!text) return null;
    try {
        return parseJSON(text);
    } catch (_) {
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start < 0 || end <= start) return null;
        try { return parseJSON(text.slice(start, end + 1)); } catch (_) { return null; }
    }
}

function yahooResult(payload) {
    const parsed = loadJSON(payload);
    const result = parsed?.chart?.result?.[0];
    return result && typeof result === "object" && !Array.isArray(result) ? result : null;
}

function isYahooPayloadUsable(payload) {
    const value = yahooResult(payload)?.meta?.regularMarketPrice;
    const text = String(value).trim().replace(/,/g, "");
    // Python Decimal 接受特殊值；小寫 nan 則在原版 to_decimal 被明確排除。
    // 保留 validator 的選擇，讓特殊 live 值解析失敗時不誤選舊 Yahoo payload。
    return decimal(value) !== null || (text !== "nan" && /^[+-]?(?:s?nan\d*|inf(?:inity)?)$/i.test(text.replace(/_/g, "")));
}

// bash 的寫入閘只比對欄位字面；不要換成 Python parser 的驗證條件。
function shouldCacheYahoo(payload) {
    return Boolean(payload && payload.includes('"regularMarketPrice"'));
}

function parseYahoo(def, payload, cachedPayload = "") {
    const chosen = isYahooPayloadUsable(payload) ? payload : isYahooPayloadUsable(cachedPayload) ? cachedPayload : payload || cachedPayload;
    const meta = yahooResult(chosen)?.meta;
    return fromPrices(def, meta?.regularMarketPrice, meta?.chartPreviousClose);
}

function chartNumber(value) {
    if (typeof value === "string" && value.trim()) value = Number(value);
    return Number.isFinite(value) ? value : null;
}

// 開盤前 currentTradingPeriod 可能已指向下一場，須以這批 K 棒所屬的時段為準。
function chartWindow(periods, lastBar) {
    let start = Infinity;
    let end = -Infinity;
    if (Array.isArray(periods)) {
        for (const period of periods.flat()) {
            const from = chartNumber(period?.start);
            const to = chartNumber(period?.end);
            if (from === null || to === null || to <= from) continue;
            start = Math.min(start, from);
            end = Math.max(end, to);
        }
    }
    if (start <= lastBar && lastBar <= end) return { start, end };
    const midnight = Math.floor(lastBar / 86400) * 86400;
    return { start: midnight, end: midnight + 86400 };
}

// 限定十進位，避免 Python 接受底線、JS 接受十六進位。
function decimalPrice(value) {
    if (typeof value === "string" && !/^[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(value.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, ""))) return null;
    return chartNumber(value);
}

// 紐約 17:00 在當天的夏令切換之後。以 UTC 中午判斷當天收盤時的時差。
function newYorkClose(day) {
    const year = new Date(day).getUTCFullYear();
    const sunday = (month, firstDay, hour) => {
        const date = new Date(0);
        date.setUTCFullYear(year, month, firstDay);
        date.setUTCHours(hour);
        return date.getTime() + (7 - date.getUTCDay()) % 7 * 86400000;
    };
    const noon = day + 12 * 3600000;
    const summer = sunday(2, 8, 7) <= noon && noon < sunday(10, 1, 6);
    return day + (summer ? 21 : 22) * 3600000;
}

function parseBinance(def, payload) {
    try {
        const rows = JSON.parse(payload);
        if (!Array.isArray(rows)) return null;
        const bars = new Map();
        for (const row of rows) {
            if (!Array.isArray(row) || row.length < 5) continue;
            const time = row[0];
            const close = row[4];
            // 與 Python datetime 的年份範圍一致（0001–9999）。
            if (!Number.isInteger(time) || time < -62135596800000 || time >= 253402300800000) continue;
            if (typeof close !== "string" || !(decimalPrice(close) > 0)) continue;
            bars.set(time, close);
        }
        if (!bars.size) return null;
        const times = [...bars.keys()].sort((a, b) => a - b);
        const last = times[times.length - 1];
        let day = Math.floor(last / 86400000) * 86400000;
        if (last < newYorkClose(day)) day -= 86400000;
        const start = newYorkClose(day);
        const end = newYorkClose(day + 86400000);
        if (new Date(end).getUTCFullYear() > 9999) return null;
        const first = times.findIndex((time) => time >= start);
        if (first <= 0) return null;
        const previous = bars.get(times[first - 1]);
        const quote = fromPrices(def, bars.get(last), previous);
        const visible = times.slice(first).filter((time) => time < end);
        const series = visible.length < 2 ? null : {
            start: start / 1000, end: end / 1000, times: visible.map((time) => time / 1000),
            points: visible.map((time) => Number(bars.get(time))), baseline: Number(previous),
        };
        return { quote, series };
    } catch (_) {
        return null;
    }
}

function chartSeries(def, input) {
    if (def.source === "binance") {
        const parsed = parseBinance(def, input.binance?.[def.code]);
        if (parsed) return parsed.series;
    }
    const code = yahooCode(def);
    if (!code) return null;
    const payload = [input.yahoo?.[code], input.yahooCache?.[code]].find(isYahooPayloadUsable);
    if (!payload) return null;
    const { meta, timestamp, indicators } = yahooResult(payload);
    const closes = indicators?.quote?.[0]?.close;
    if (!Array.isArray(timestamp) || !Array.isArray(closes)) return null;
    const bars = [];
    for (let i = 0; i < Math.min(timestamp.length, closes.length); i++) {
        const time = chartNumber(timestamp[i]);
        const close = chartNumber(closes[i]);
        if (time !== null && close !== null) bars.push({ time, close });
    }
    if (!bars.length) return null;

    const lastBar = bars[bars.length - 1].time;
    const { start, end } = chartWindow(meta.tradingPeriods, lastBar);
    const visible = bars.filter((bar) => start <= bar.time && bar.time <= end);
    const times = visible.map((bar) => bar.time);
    const points = visible.map((bar) => bar.close);
    const price = chartNumber(meta.regularMarketPrice);
    if (price !== null) {
        const time = chartNumber(meta.regularMarketTime) ?? lastBar;
        times.push(Math.min(end, Math.max(lastBar, time)));
        points.push(price);
    }
    if (points.length < 2) return null;
    return { start, end, times, points, baseline: chartNumber(meta.chartPreviousClose) };
}

function parseKraken(def, payload) {
    const parsed = loadJSON(payload);
    if (!parsed || (Array.isArray(parsed.error) ? parsed.error.length > 0 : Boolean(parsed.error))) return placeholder(def.symbol);
    const entries = Object.values(parsed.result || {});
    if (entries.length !== 1 || !entries[0] || typeof entries[0] !== "object") return placeholder(def.symbol);
    return fromPrices(def, entries[0].c?.[0], entries[0].o);
}

function findTwseEntry(payload, code) {
    const parsed = loadJSON(payload);
    const target = code.split(".")[0].split("_").pop();
    for (const entry of parsed?.msgArray || []) {
        if ((entry.c || "").trim() === target) return entry;
        const channel = (entry.ch || "").trim();
        const underscore = channel.indexOf("_");
        if (underscore >= 0 && channel.slice(underscore + 1).split(".")[0] === target) return entry;
    }
    return null;
}

function parseTwseStock(def, payload) {
    const entry = findTwseEntry(payload, def.code);
    return fromPrices(def, decimal(entry?.z) || entry?.trade?.z, entry?.y);
}

function taipeiParts(now) {
    const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    return {
        month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate(), weekday: shifted.getUTCDay(),
        hour: shifted.getUTCHours(), minute: shifted.getUTCMinutes(), second: shifted.getUTCSeconds(),
    };
}

function isTwseDayHours(now) {
    const p = taipeiParts(now);
    const minutes = p.hour * 60 + p.minute;
    return p.weekday >= 1 && p.weekday <= 5 && minutes >= 540 && minutes < 930;
}

function findTaifexNearMonth(payload) {
    const parsed = loadJSON(payload);
    const quotes = parsed?.RtData?.QuoteList;
    if (!Array.isArray(quotes)) return null;
    return quotes.find((entry) => entry && typeof entry === "object" && !Array.isArray(entry)
        && !(typeof entry.SymbolID === "string" && entry.SymbolID.endsWith("-P"))) || null;
}

function nightSymbolId(entry) {
    const id = entry?.SymbolID;
    return typeof id === "string" && /^[A-Za-z0-9-]+$/.test(id) ? id : null;
}

// 午夜後仍屬同一場夜盤。以開盤為原點，換算成經過的秒數。
function nightTime(value, start) {
    if (typeof value !== "string" || !/^[0-9]{6}$/.test(value)) return null;
    const hour = Number(value.slice(0, 2));
    const minute = Number(value.slice(2, 4));
    const second = Number(value.slice(4));
    if (hour >= 24 || minute >= 60 || second >= 60) return null;
    return start + ((hour + 24 - 15) % 24) * 3600 + minute * 60 + second;
}

function nightChartSeries(def, input) {
    const cid = def.nightFutures;
    const entry = findTaifexNearMonth(input.taifex?.[cid]);
    const id = nightSymbolId(entry);
    if (!id) return null;
    let payload;
    try { payload = JSON.parse(input.taifexChart?.[cid]); } catch (_) { return null; }
    const data = payload?.RtData;
    if (!Array.isArray(data?.Ticks) || (payload.RtCode !== undefined && payload.RtCode !== "0")) return null;
    if (data.SymbolID !== undefined && data.SymbolID !== id) return null;

    const date = entry.CDate;
    if (typeof date !== "string" || !/^[0-9]{8}$/.test(date) || date.startsWith("0000")) return null;
    const day = date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6);
    const open = new Date(day + "T15:00:00+08:00");
    // 轉回日期檢查，避免 2 月 30 日被自動進位到 3 月。
    if (!Number.isFinite(open.getTime()) || open.toISOString().slice(0, 10) !== day) return null;
    const start = open.getTime() / 1000;
    const end = start + 14 * 3600;
    const times = [], points = [];
    for (const tick of data.Ticks) {
        if (!Array.isArray(tick) || tick.length < 5) continue;
        const time = nightTime(tick[0], start);
        const close = decimalPrice(tick[4]);
        if (time !== null && time >= start && time <= end && close !== null) {
            times.push(time);
            points.push(close);
        }
    }
    const price = decimalPrice(entry.CLastPrice);
    if (times.length && price > 0) {
        const lastBar = times[times.length - 1];
        const time = nightTime(entry.CTime, start) ?? lastBar;
        times.push(Math.min(end, Math.max(lastBar, time)));
        points.push(price);
    }
    if (points.length < 2) return null;
    return { start, end, times, points, baseline: decimalPrice(entry.CRefPrice) };
}

function parseTaifexNight(def, payload, spotDate, now) {
    if (isTwseDayHours(now)) return null;
    const entry = findTaifexNearMonth(payload);
    const nightDate = (entry?.CDate || "").trim();
    if (!nightDate || (spotDate && nightDate < spotDate)) return null;
    const price = decimal(entry.CLastPrice);
    const ref = decimal(entry.CRefPrice);
    if (!price || !ref || price.n === 0n || ref.n === 0n) return null;
    return fromPrices({ ...def, symbol: def.nightSymbol || def.symbol }, price, ref);
}

function parseTwseIndex(def, payload, nightPayload, now) {
    const entry = findTwseEntry(payload, def.code);
    return parseTaifexNight(def, nightPayload, (entry?.d || "").trim(), now) || fromPrices(def, entry?.z, entry?.y);
}

function parseSource(def, input, now, useCache) {
    try {
        if (def.source === "binance" && !useCache) {
            return parseBinance(def, input.binance?.[def.code])?.quote ?? placeholder(def.symbol);
        }
        if (def.source === "yahoo") return parseYahoo(def, input.yahoo?.[def.code] || "", useCache ? input.yahooCache?.[def.code] || "" : "");
        if (def.source === "kraken") return parseKraken(def, input.kraken?.[def.code] || "");
        if (def.source === "twse_stock") return parseTwseStock(def, input.twseStocks || "");
        if (def.source === "twse_index") return parseTwseIndex(def, input.twseIndex || "", input.taifex?.[def.nightFutures] || "", now);
    } catch (_) {
        // 與 Python parse_source 相同：單筆資料異常只產生佔位報價。
    }
    return placeholder(def.symbol);
}

const isPlaceholder = (quote) => (quote.price || "--") === "--";
const pad2 = (value) => String(value).padStart(2, "0");

function updatedAt(now) {
    const p = taipeiParts(now);
    return `${pad2(p.month)}/${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

function lastGoodQuote(def, cachedQuotes, now) {
    const symbols = [def.symbol];
    if (def.nightSymbol && !isTwseDayHours(now)) symbols.push(def.nightSymbol);
    return cachedQuotes.find((quote) => quote && symbols.includes(quote.symbol) && !isPlaceholder(quote));
}

// output 保留整片失敗時的原始 final.json；writeFinal 由 IO 層執行。
function normalize(input, now, defs = QUOTE_DEFS) {
    const cachedRaw = (input.finalCache || "").trim();
    const cached = loadJSON(cachedRaw);
    const cachedQuotes = Array.isArray(cached?.quotes) ? cached.quotes : [];
    let hasReal = false;
    let hasLive = false;
    const quotes = defs.map((def) => {
        const candidates = [def];
        if (def.fallback) candidates.push({ ...def, source: def.fallback.source, code: def.fallback.code });
        let quote = placeholder(def.symbol);
        for (const useCache of [false, true]) {
            for (const candidate of candidates) {
                if (isPlaceholder(quote)) {
                    quote = parseSource(candidate, input, now, useCache);
                    if (!useCache && !isPlaceholder(quote)) hasLive = true;
                }
            }
        }
        if (isPlaceholder(quote)) quote = lastGoodQuote(def, cachedQuotes, now) || quote;
        else hasReal = true;
        return quote;
    });
    const output = !hasReal && cachedRaw ? cachedRaw : JSON.stringify({ updatedAt: hasReal ? updatedAt(now) : "", quotes });
    return { output, writeFinal: hasReal, hasLive };
}

function cacheKey(key) {
    return key.replace(/[^A-Za-z0-9._-]/g, "_");
}

// 以下為 Scriptable IO；純邏輯核心不讀取任何 Scriptable 全域物件。
function openStore() {
    const fm = FileManager.local();
    const directory = fm.joinPath(fm.documentsDirectory(), "stock-widget");
    if (!fm.fileExists(directory)) fm.createDirectory(directory, true);
    return {
        read(name) {
            try {
                const path = fm.joinPath(directory, name);
                return fm.fileExists(path) ? fm.readString(path) : "";
            } catch (_) { return ""; }
        },
        write(name, content) {
            try { fm.writeString(fm.joinPath(directory, name), content); } catch (_) {
                // 寫入失敗不影響本次顯示，與 Python final.json 寫入相同。
            }
        },
    };
}

async function fetchRequest(spec) {
    let timer;
    try {
        const request = new Request(spec.url);
        request.method = spec.method;
        request.headers = spec.headers;
        if (spec.body !== null) request.body = spec.body;
        // Request 沒有獨立連線逾時或取消 API；3 秒 connect-timeout 無法精確移植。
        request.timeoutInterval = spec.timeout;
        if (!spec.followRedirects) request.onRedirect = () => null;
        const deadline = new Promise((resolve) => {
            timer = Timer.schedule(spec.timeout * 1000, false, () => resolve(""));
        });
        const payload = await Promise.race([request.loadString(), deadline]);
        if ((request.response?.statusCode || 0) >= 400) return "";
        // Yahoo 的 bash 閘會保留含欄位字面的壞 JSON；parser 再安全判斷。
        if (spec.source === "yahoo") return shouldCacheYahoo(payload) ? payload : "";
        return payload;
    } catch (_) {
        return "";
    } finally {
        if (timer) timer.invalidate();
    }
}

async function collect(store, defs = QUOTE_DEFS) {
    const specs = buildRequests(defs);
    const input = { yahoo: {}, yahooCache: {}, kraken: {}, binance: {}, taifex: {}, taifexChart: {}, finalCache: store.read("final.json") };
    // 必須在任何 fetch／快取寫入之前，先讀上一次 Yahoo 快取。
    for (const code of sourceCodes(defs).yahoo || []) input.yahooCache[code] = store.read(`${cacheKey(`yahoo-${code}`)}.txt`);
    const payloads = await Promise.all(specs.map((spec) => fetchRequest(spec)));
    specs.forEach((spec, index) => {
        const payload = payloads[index];
        if (spec.source === "yahoo") {
            input.yahoo[spec.code] = payload;
            if (shouldCacheYahoo(payload)) store.write(`${cacheKey(`yahoo-${spec.code}`)}.txt`, payload);
        } else if (spec.source === "kraken") input.kraken[spec.code] = payload;
        else if (spec.source === "binance") input.binance[spec.code] = payload;
        else if (spec.source === "taifex") input.taifex[spec.code] = payload;
        else if (spec.source === "twse_stock") input.twseStocks = payload;
        else if (spec.source === "twse_index") input.twseIndex = payload;
    });
    // 第一批完成後才知道近月代碼。沿用報價請求的標頭與逾時，不快取分 K。
    for (const spec of specs) {
        if (spec.source !== "taifex") continue;
        const id = nightSymbolId(findTaifexNearMonth(input.taifex[spec.code]));
        if (!id) continue;
        input.taifexChart[spec.code] = await fetchRequest({
            ...spec, url: "https://mis.taifex.com.tw/futures/api/getChartData1M",
            body: JSON.stringify({ SymbolID: id }),
        });
    }
    return input;
}

function displayData(output) {
    if (!output || !output.trim()) return { quotes: LIVE_PLACEHOLDER_QUOTES, updatedAt: "" };
    try {
        const parsed = JSON.parse(output);
        return { quotes: Array.isArray(parsed) ? parsed : parsed.quotes || [], updatedAt: Array.isArray(parsed) ? "" : parsed.updatedAt || "" };
    } catch (error) {
        return { quotes: [], updatedAt: "", error: `解析失敗：${error.message}`, raw: output.trim() };
    }
}

function selectColumns(quotes, family, parameter) {
    const columns = [quotes.slice(0, COLUMN_SIZE), quotes.slice(COLUMN_SIZE)];
    return family === "small" ? [columns[parameter === "left" ? 0 : 1]] : columns;
}

function successTime(iso) {
    if (!iso) return "--:--";
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return "--:--";
    const p = taipeiParts(date);
    return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

function addText(stack, text, size, color, regular = false) {
    const element = stack.addText(String(text));
    element.font = regular ? Font.systemFont(size) : Font.boldSystemFont(size);
    element.textColor = color;
    element.lineLimit = 1;
    element.minimumScaleFactor = 0.55;
    return element;
}

const LABEL_GAP = 3;

// SF Pro bold 的 ▲／▼ 寬約 0.765em（macOS 實測 15pt 為 11.45pt）；框取 0.8em 無條件進位，字不會被縮。
function arrowBoxWidth(fontSize) {
    return Math.ceil(fontSize * 0.8);
}

function drawChart(series, color, width, height) {
    const context = new DrawContext();
    context.size = new Size(width, height);
    context.opaque = false;
    context.respectScreenScale = true;

    const { start, end, times, points, baseline } = series;
    const hasBaseline = Number.isFinite(baseline);
    const range = hasBaseline ? [...points, baseline] : points;
    let low = Math.min(...range);
    let high = Math.max(...range);
    if (low === high) {
        low -= 1;
        high += 1;
    }
    const top = height * 0.4;
    const bottom = height - 2;
    const x = (time) => (time - start) / (end - start) * width;
    const y = (value) => top + (high - value) / (high - low) * (bottom - top);
    const line = new Path();
    const area = new Path();
    points.forEach((value, index) => {
        const point = new Point(x(times[index]), y(value));
        if (index === 0) {
            line.move(point);
            area.move(point);
        } else {
            line.addLine(point);
            area.addLine(point);
        }
    });
    area.addLine(new Point(x(times[times.length - 1]), height));
    area.addLine(new Point(x(times[0]), height));
    area.closeSubpath();
    context.setFillColor(new Color(color.hex, 0.12));
    context.addPath(area);
    context.fillPath();

    if (hasBaseline) {
        const baselineLine = new Path();
        const level = y(baseline);
        for (let x = 0; x < width; x += 5) {
            baselineLine.move(new Point(x, level));
            baselineLine.addLine(new Point(Math.min(x + 3, width), level));
        }
        context.setStrokeColor(new Color(color.hex, 0.6));
        context.setLineWidth(1);
        context.addPath(baselineLine);
        context.strokePath();
    }
    context.setStrokeColor(new Color(color.hex, 0.5));
    context.setLineWidth(1.2);
    context.addPath(line);
    context.strokePath();
    return context.getImage();
}

function addQuoteCell(row, quote, family, symbolSize, numberSize, charts) {
    const large = family === "large";
    const cell = row.addStack();
    cell.layoutVertically();
    cell.spacing = 0;
    if (large) cell.size = new Size(0, 42);
    if (!quote) {
        // 兩欄筆數不同時補一格空白，讓欄寬照樣平分。
        cell.addStack().addSpacer(null);
        return;
    }
    const color = new Color(quote.direction === "up" ? "3ddc69" : "ff513f");
    const def = QUOTE_DEFS.find((def) => def.symbol === quote.symbol || def.nightSymbol === quote.symbol);
    if (def && !isPlaceholder(quote)) {
        if (family === "medium" || large) {
            const url = quoteUrl(def);
            if (url) cell.url = url;
        }
        const series = charts[quote.symbol];
        if (series) {
            // 背景圖只是裝飾：繪圖失敗就不畫，不能讓整片 widget 掉進 main 的 catch 變成全部 `--`。
            try { cell.backgroundImage = drawChart(series, color, 150, large ? 42 : 22); } catch (_) { /* 略過該格背景 */ }
        }
    }
    // 兩行文字緊貼、在格內垂直置中，與桌面版相同（v6 把第二行推到格底，2026-12-23 實機截圖）。
    if (large) cell.addSpacer(null);
    const label = cell.addStack();
    label.layoutHorizontally();
    label.centerAlignContent();
    label.spacing = LABEL_GAP;
    // 三角形放進固定寬度的框，第二行再留同寬，價格才會對齊代號而不是三角形。
    const arrowWidth = arrowBoxWidth(symbolSize);
    const arrow = label.addStack();
    arrow.size = new Size(arrowWidth, 0);
    addText(arrow, quote.direction === "up" ? "▲" : "▼", symbolSize, color);
    addText(label, quote.symbol, symbolSize, new Color("ececec"));
    if (large) {
        label.addSpacer(null);
        addText(label, quote.changePct, numberSize, color);
        cell.addSpacer(2);
    }
    const prices = cell.addStack();
    prices.layoutHorizontally();
    prices.addSpacer(arrowWidth + LABEL_GAP);
    addText(prices, quote.price, numberSize, new Color("ffffff", 0.9));
    prices.addSpacer(null);
    addText(prices, large ? quote.change : quote.changePct, numberSize, color);
    if (large) cell.addSpacer(null);
}

function addDivider(grid, count, gap) {
    const row = grid.addStack();
    row.layoutHorizontally();
    row.spacing = gap;
    for (let index = 0; index < count; index += 1) {
        const line = row.addStack();
        line.size = new Size(0, 0.5);
        line.backgroundColor = new Color("ffffff", 0.18);
        line.addSpacer(null);
    }
}

function addFooter(widget, lastSuccess, size) {
    const footer = widget.addStack();
    footer.layoutHorizontally();
    const color = new Color("ffffff", 0.45);
    addText(footer, SCRIPT_VERSION, size, color, true);
    footer.addSpacer(null);
    addText(footer, `更新於 ${successTime(lastSuccess)}`, size, color, true);
}

function createWidget(output, family, parameter, lastSuccess, now, charts = {}) {
    const widget = new ListWidget();
    // 左右 16pt 與 iOS 內建 widget 一致；只留 10pt 時文字會貼到圓角（2026-12-14 實機截圖）。
    widget.setPadding(12, 16, 10, 16);
    widget.refreshAfterDate = new Date(now.getTime() + REFRESH_INTERVAL);
    const gradient = new LinearGradient();
    gradient.colors = [new Color("2d2d2f", 0.96), new Color("0b0b0c", 0.94)];
    gradient.locations = [0, 1];
    gradient.startPoint = new Point(0, 0);
    gradient.endPoint = new Point(0, 1);
    widget.backgroundGradient = gradient;
    const large = family === "large";
    const data = displayData(output);
    if (data.error) {
        addText(widget, data.error, 11, new Color("ff6b6b"));
        addText(widget, data.raw, 9, new Color("ff6b6b"), true);
        widget.addSpacer(null);
        addFooter(widget, lastSuccess, 8);
        return widget;
    }
    const columns = selectColumns(data.quotes, family, parameter);
    const rowCount = Math.max(0, ...columns.map((quotes) => quotes.length));
    const columnGap = columns.length === 2 ? 12 : 0;
    const symbolSize = large ? 15 : 9.5;
    const numberSize = large ? 13 : 8;
    // 欄寬不寫死：每格都含彈性 spacer，iOS 會把 widget 寬度平分給各欄（寫死 130pt 在寬螢幕右側會空一塊）。
    // 以列為單位排版，左右兩格同列對齊；large 的列距用彈性 spacer 撐滿高度。
    // medium 高度只有約 155pt，彈性 spacer 有最小長度，放進去可能擠爆，所以維持固定列距。
    const grid = widget.addStack();
    grid.layoutVertically();
    grid.spacing = large ? 0 : 1;
    for (let index = 0; index < rowCount; index += 1) {
        if (index > 0) {
            if (large) grid.addSpacer(null);
            addDivider(grid, columns.length, columnGap);
            if (large) grid.addSpacer(null);
        }
        const row = grid.addStack();
        row.layoutHorizontally();
        row.spacing = columnGap;
        for (const quotes of columns) addQuoteCell(row, quotes[index], family, symbolSize, numberSize, charts);
    }
    // 最後一列後面也放一個彈性 spacer，底部時間才不會貼著最後一列（列距約 32pt、底部只剩 10pt）。
    if (large) grid.addSpacer(null);
    widget.addSpacer(large ? 4 : null);
    addFooter(widget, lastSuccess, large ? 10 : 8);
    return widget;
}

async function main(now = new Date()) {
    const store = openStore();
    const input = await collect(store);
    const charts = {};
    for (const def of QUOTE_DEFS) {
        try { charts[def.symbol] = chartSeries(def, input); } catch (_) { /* 序列異常只略過該格背景 */ }
        if (def.nightSymbol) {
            try { charts[def.nightSymbol] = nightChartSeries(def, input); } catch (_) { /* 夜盤異常不影響現貨 */ }
        }
    }
    const result = normalize(input, now);
    if (result.writeFinal) store.write("final.json", result.output);
    let lastSuccess = store.read("last-success.txt");
    if (result.hasLive) {
        lastSuccess = now.toISOString();
        store.write("last-success.txt", lastSuccess);
    }
    // App 內手動執行時預覽 large，與主畫面實際使用的尺寸一致。
    const family = config.runsInWidget ? config.widgetFamily || "medium" : "large";
    const widget = createWidget(result.output, family, args.widgetParameter, lastSuccess, now, charts);
    Script.setWidget(widget);
    if (!config.runsInWidget) await widget.presentLarge();
    Script.complete();
    return { ...result, widget };
}

module.exports = {
    QUOTE_DEFS, COLUMN_SIZE, REFRESH_INTERVAL, SCRIPT_VERSION, LIVE_PLACEHOLDER_QUOTES, sourceCodes, buildRequests,
    yahooCode, quoteUrl, chartNumber, chartSeries, nightChartSeries,
    decimal, formatNum, formatChange, formatPct, buildQuote, loadJSON, isYahooPayloadUsable,
    shouldCacheYahoo, parseYahoo, parseBinance, parseKraken, findTwseEntry, parseTwseStock, findTaifexNearMonth,
    taipeiParts, isTwseDayHours, parseTaifexNight, parseTwseIndex, normalize, cacheKey,
    displayData, selectColumns, successTime, fetchRequest, collect, drawChart, createWidget, main,
};

if (typeof ListWidget !== "undefined") {
    main().catch(() => {
        // IO 初始化異常仍顯示佔位，避免未處理的 Promise rejection。
        const widget = createWidget("", "medium", "", "", new Date());
        Script.setWidget(widget);
        Script.complete();
    });
}

// stock-widget:end
