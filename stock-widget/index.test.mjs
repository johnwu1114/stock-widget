import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import vm from "node:vm";

const iphone = createRequire(import.meta.url)("../scriptable/src/stock-widget.js");
const source = readFileSync(new URL("./index.jsx", import.meta.url), "utf8");
const pythonScriptMatch = source.match(
    /const PYTHON_NORMALIZER_SCRIPT = `([\s\S]*?)`\.trim\(\);\n\nconst liveScript = `/,
);

if (!pythonScriptMatch) {
    throw new Error("Failed to locate PYTHON_NORMALIZER_SCRIPT in index.jsx");
}

const pythonScript = pythonScriptMatch[1].replaceAll("\\\\", "\\");
const chartScriptMatch = source.match(
    /const PYTHON_CHART_SCRIPT = `([\s\S]*?)`\.trim\(\);/,
);
assert.ok(chartScriptMatch, "必須能從 index.jsx 抽出 PYTHON_CHART_SCRIPT");
const chartScript = chartScriptMatch[1].replaceAll("\\\\", "\\");

const helperMatch = source.match(
    /export const command = liveCommand;\n\n([\s\S]*?)\n\nconst renderChart = /,
);
assert.ok(helperMatch, "必須能抽出 render 的純函式");
const { quoteUrl, shellQuote, splitOutput, chartGeometry, OPEN_LINE_STYLE } = vm.runInNewContext(
    `${helperMatch[1]}\n({ quoteUrl, shellQuote, splitOutput, chartGeometry, OPEN_LINE_STYLE })`,
);

test("桌面版 12 筆報價頁網址與 iPhone 逐筆相同", () => {
    const defs = vm.runInNewContext(source.match(/const QUOTE_DEFS = (\[[\s\S]*?\n\]);/)[1]);
    assert.equal(defs.length, 12);
    for (const def of defs) {
        assert.equal(quoteUrl(def), iphone.quoteUrl(def), def.symbol);
    }
    assert.equal(quoteUrl({ source: "kraken", code: "XBTUSD" }), null);
});

test("shellQuote 保留單引號，避免 shell 展開網址內容", () => {
    const url = "https://example.com/quote/O'Brien's?a=$HOME&b=2";
    const result = spawnSync("/bin/bash", ["-c", `printf '%s' ${shellQuote(url)}`], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, url);
});

test("拆行保留單行或多行報價，折線損壞或缺少時仍可顯示報價，空輸出保留佔位", () => {
    const quoteJson = '{"updatedAt":"","quotes":[]}';
    const charts = { TWII: { start: 86400, times: [90000, 90000], points: [1, 2], open: 0 } };
    const chartLine = JSON.stringify({ charts });
    const split = (output) => structuredClone(splitOutput(output));
    assert.deepEqual(split(quoteJson), { quoteJson, charts: {} });
    assert.deepEqual(split(`${quoteJson}\n${chartLine}\n`), { quoteJson, charts });
    assert.deepEqual(split(`${quoteJson}\n{"charts": {`), { quoteJson, charts: {} });
    assert.deepEqual(split(""), { quoteJson: "", charts: {} });
    assert.deepEqual(split(`[\n]\n${chartLine}`), { quoteJson: "[\n]", charts });
    assert.throws(() => JSON.parse(split(`損壞\n${chartLine}`).quoteJson), SyntaxError);
});

test("SVG 依時間連線，填色限於交易時段，平盤置中，不再有昨收線", () => {
    const geometry = (series) => structuredClone(chartGeometry(series));
    // 台北 09:00、11:00、13:30。序列帶著舊版的 baseline 也不得影響縱軸，也不回傳 baselineY。
    const series = { start: 86400, times: [90000, 97200, 106200], points: [8, 12, 9], open: null };
    assert.deepEqual(geometry({ ...series, baseline: 7 }), {
        line: "6.25,40 18.75,12.6 34.375,33.15",
        area: "6.25,40 18.75,12.6 34.375,33.15 34.375,42 6.25,42",
        openY: null,
    });
    const flat = { start: 86400, times: [86400, 172800], points: [5, 5], open: null };
    assert.deepEqual(geometry(flat).line.split(" ").map((pair) => pair.split(",").map(Number)),
        [[0, 12.6 + 13.7], [150, 12.6 + 13.7]]);
    assert.equal(geometry(undefined), null);
    assert.equal(geometry({ ...flat, times: [90000], points: [5] }), null);
    assert.equal(geometry({ ...flat, points: [1, null] }), null);
    assert.equal(geometry({ ...flat, times: [90000] }), null);
    assert.equal(geometry({ ...flat, times: [90000, null] }), null);
    assert.equal(geometry({ ...flat, start: null }), null);
});

test("SVG 開盤線是白色 0.6、線寬 1、3 on／2 off 的虛線，納入縱軸範圍，沒有開盤價時不畫", () => {
    const geometry = (series) => structuredClone(chartGeometry(series));
    const series = { start: 86400, times: [90000, 97200, 106200], points: [8, 12, 9], open: 13 };
    // 開盤價高於所有點，落在上緣 42 × 0.3；折線最高點 12 因此不再頂到上緣。
    assert.deepEqual(geometry(series), {
        line: "6.25,40 18.75,18.08 34.375,34.52",
        area: "6.25,40 18.75,18.08 34.375,34.52 34.375,42 6.25,42",
        openY: 12.6,
    });
    // 開盤價低於所有點時落在下緣 42 - 2。
    assert.equal(geometry({ ...series, open: 4 }).openY, 40);
    for (const open of [null, undefined, "13", Infinity]) {
        assert.equal(geometry({ ...series, open }).openY, null, String(open));
    }
    assert.deepEqual(structuredClone(OPEN_LINE_STYLE), {
        stroke: "#ffffff", strokeOpacity: "0.6", strokeWidth: "1", strokeDasharray: "3 2", vectorEffect: "non-scaling-stroke",
    });
    // renderChart 是 JSX，Node 不能執行：檢查原始碼只剩一條 <line>，樣式整組取自 OPEN_LINE_STYLE 且不被覆寫。
    const renderSource = source.match(/\nconst renderChart = [\s\S]*?\n};\n/)[0];
    assert.equal(renderSource.match(/<line\b/g).length, 1);
    assert.match(renderSource, /<line x1="0" x2="150" y1=\{openY\} y2=\{openY\} \{\.\.\.OPEN_LINE_STYLE\} \/>/);
    assert.doesNotMatch(renderSource, /baseline/);
    // 繪製順序：填色 → 開盤線 → 折線（折線在最上層）。
    const order = ["<polygon", "<line", "<polyline"].map((tag) => renderSource.indexOf(tag));
    assert.ok(order[0] !== -1 && order[0] < order[1] && order[1] < order[2], String(order));
});

const yahooPayload = (price, previousClose, closes = [price], timestamp = closes.map((_, i) => 90000 + i * 300), regularMarketTime, opens = closes) =>
    JSON.stringify({
        chart: {
            result: [{
                meta: { symbol: "VWRA.L", regularMarketPrice: price, regularMarketTime, chartPreviousClose: previousClose, currency: "USD" },
                timestamp,
                indicators: { quote: [{ open: opens, close: closes }] },
            }],
            error: null,
        },
    });
const withoutOpen = (payload) => {
    const data = JSON.parse(payload);
    delete data.chart.result[0].indicators.quote[0].open;
    return JSON.stringify(data);
};
// GC=F 剛換日時的實際樣子：沒有 timestamp，quote[0] 是空物件。
const emptyQuotePayload = (price, previousClose) => JSON.stringify({
    chart: { result: [{ meta: { symbol: "GC=F", regularMarketPrice: price, chartPreviousClose: previousClose }, indicators: { quote: [{}] } }], error: null },
});

function runCharts({ yahoo = {}, yahooCache = {} }, defs = iphone.QUOTE_DEFS) {
    const codes = iphone.sourceCodes(defs).yahoo || [];
    const env = {
        ...process.env,
        QUOTE_DEFS_JSON: JSON.stringify(defs),
        YAHOO_CODES_JSON: JSON.stringify(codes),
    };
    codes.forEach((code, index) => {
        env[`YAHOO_JSON_${index}`] = yahoo[code] || "";
        env[`YAHOO_JSON_CACHE_${index}`] = yahooCache[code] || "";
    });
    const result = spawnSync("python3", ["-c", chartScript], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^\{"charts": .*\}\n$/);
    return JSON.parse(result.stdout).charts;
}

test("折線優先取即時資料，跳過缺值與非數字，最後補最新價", () => {
    const yahoo = {
        "VALU.L": yahooPayload("100", "97", [98, null, "99.5", false, " ", "錯誤", "Infinity"]),
        "USSC.L": yahooPayload(12, "NaN", [11]),
        AVES: yahooPayload(10, 8, [null]),
    };
    const cached = yahooPayload(80, 81, [82, 79]);
    assert.deepEqual(runCharts({ yahoo, yahooCache: { "VALU.L": cached, AVES: cached } }), {
        "VALU.L": { start: 86400, times: [90000, 90600, 90600], points: [98, 99.5, 100], open: 98 },
        "USSC.L": { start: 86400, times: [90000, 90000], points: [11, 12], open: 11 },
    });
});

test("折線以最後有效 K 棒決定台北 08:00，成對過濾並限制最新價時間", () => {
    const yahoo = {
        "VALU.L": yahooPayload(15, 9, [8, 10, 11, null, 12, 13, "Infinity", 14],
            [86399, 86400, null, 87000, "Infinity", 90000, 172800], 91000),
        "USSC.L": yahooPayload(15, 9, [12], [90000], 89000),
        AVDV: yahooPayload(15, 9, [12], [90000], 180000),
        AVES: yahooPayload(15, 9, [12], [90000], "NaN"),
        "IB01.L": yahooPayload(15, 9, [12], []),
        "^GSPC": yahooPayload(15, 9, [null, 12], [90000, null]),
        "GC=F": yahooPayload("Infinity", 9, [12]),
    };
    const charts = runCharts({ yahoo });
    // VALU.L 的開盤價取 86399 那根，它在視窗之前。
    assert.deepEqual(charts, {
        "VALU.L": { start: 86400, times: [86400, 90000, 91000], points: [10, 13, 15], open: 8 },
        "USSC.L": { start: 86400, times: [90000, 90000], points: [12, 15], open: 12 },
        AVDV: { start: 86400, times: [90000, 172800], points: [12, 15], open: 12 },
        AVES: { start: 86400, times: [90000, 90000], points: [12, 15], open: 12 },
    });
    for (const def of iphone.QUOTE_DEFS) {
        assert.deepEqual(charts[def.symbol] ?? null, iphone.chartSeries(def, { yahoo }), def.symbol);
    }
});

test("折線在最新價無效或 JSON 損壞時改讀快取，沒有可用資料就略過", () => {
    const yahoo = { AVES: "{", AVDV: yahooPayload("Infinity", 20, [21]), "IB01.L": "429" };
    const yahooCache = { AVES: yahooPayload(12, 10, [11]), AVDV: yahooPayload(32, 30, [31]) };
    // 開盤價跟著被選中的快取走，AVDV 不取即時資料的 21。
    assert.deepEqual(runCharts({ yahoo, yahooCache }), {
        AVES: { start: 86400, times: [90000, 90000], points: [11, 12], open: 11 },
        AVDV: { start: 86400, times: [90000, 90000], points: [31, 32], open: 31 },
    });
    assert.deepEqual(runCharts({ yahoo }), {});
});

test("折線開盤價取第一根時間與開盤價都有效的 K 棒，不套用視窗，並與 iPhone 逐檔對拍", () => {
    const yahoo = {
        // 首根 open 為 null、第二根不是有限數字，取第三根；open 與 close 各自獨立。
        "VALU.L": yahooPayload(15, 9, [10, 11, 12], [90000, 90300, 90600], undefined, [null, "NaN", "10.5"]),
        // open 所在的 K 在視窗之前（台北 1970-01-01 09:00），仍取它而不是視窗內的 9。
        "USSC.L": yahooPayload(15, 9, [6, 10, 12], [3600, 86400, 90000], undefined, [7, 9, 11]),
        // 只看 timestamp 與 open：close 缺值的 K 仍可提供開盤價。
        AVDV: yahooPayload(15, 9, [null, 12], [90000, 90300], undefined, [8, 11]),
        // timestamp 不是有限數字的那對整對略過，即使 open 有值。
        AVES: yahooPayload(15, 9, [5, 6, 10, 12], [null, "Infinity", 90000, 90300], undefined, [4, 5, 9, 11]),
        // 0 是有效的開盤價，不能被真假值判斷跳過。
        "TWD=X": yahooPayload(15, 9, [10, 12], [90000, 90300], undefined, [0, 8]),
        "IB01.L": withoutOpen(yahooPayload(15, 9, [10, 12])),
        "^GSPC": yahooPayload(15, 9, [10, 12], undefined, undefined, "10"),
        "^TWII": yahooPayload(15, 9, [10, 12], undefined, undefined, [null, "錯誤"]),
        "009816.TW": yahooPayload(15, 9, [10, 12], undefined, undefined, []),
        // 例外會讓整段改印空的 charts，其他檔的序列仍在就代表沒有丟例外。
        "GC=F": emptyQuotePayload(4500, 4490),
    };
    const charts = runCharts({ yahoo });
    assert.deepEqual(charts["VALU.L"], { start: 86400, times: [90000, 90300, 90600, 90600], points: [10, 11, 12, 15], open: 10.5 });
    assert.deepEqual(charts["USSC.L"], { start: 86400, times: [86400, 90000, 90000], points: [10, 12, 15], open: 7 });
    assert.equal(charts.AVDV.open, 8);
    assert.equal(charts.AVES.open, 9);
    assert.equal(charts["USD/TWD"].open, 0);
    for (const symbol of ["IB01.L", "S&P500", "TWII", "009816.TW"]) {
        assert.ok(charts[symbol], symbol);
        assert.equal(charts[symbol].open, null, symbol);
    }
    assert.equal(charts["XAU/USD"], undefined);
    for (const def of iphone.QUOTE_DEFS) {
        assert.deepEqual(charts[def.symbol] ?? null, iphone.chartSeries(def, { yahoo }), def.symbol);
    }
});

test("折線與 iPhone 的 chartSeries 逐檔對拍，TWII 用備援代碼、BTC/USD 用主代碼", () => {
    const input = {
        yahoo: {
            "^TWII": yahooPayload(102, 100, [101]),
            "BTC-USD": yahooPayload(22, 20, [21]),
            "009816.TW": yahooPayload(null, 12, [13]),
            "TWD=X": yahooPayload("31.5", null, [null, false, "31.2", 31]),
            "GC=F": yahooPayload(100, 99, []),
        },
        yahooCache: { "009816.TW": yahooPayload(14, 12, [13]) },
    };
    const defs = [...iphone.QUOTE_DEFS, { symbol: "無 Yahoo 來源", source: "kraken", code: "BTC-USD" }];
    const charts = runCharts(input, defs);
    assert.deepEqual(charts.TWII, { start: 86400, times: [90000, 90000], points: [101, 102], open: 101 });
    assert.deepEqual(charts["BTC/USD"], { start: 86400, times: [90000, 90000], points: [21, 22], open: 21 });
    // payload 都有 chartPreviousClose，但圖已不畫昨收線，序列只有四個欄位。
    for (const series of Object.values(charts)) {
        assert.deepEqual(Object.keys(series), ["start", "times", "points", "open"]);
    }
    for (const def of defs) {
        assert.deepEqual(charts[def.symbol] ?? null, iphone.chartSeries(def, input), def.symbol);
    }
});

const runNormalizer = (env) =>
    spawnSync("python3", ["-c", pythonScript], {
        env: {
            ...process.env,
            TWSE_STOCKS: "",
            TWSE_INDEX: "",
            LIVE_PLACEHOLDER_JSON: '{"updatedAt": "", "quotes": []}',
            FINAL_CACHE_PATH: "",
            FINAL_CACHE_JSON: "",
            ...env,
        },
        encoding: "utf8",
    });

test("yahoo crypto quote uses the configured digits", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "BTC/USD", source: "yahoo", code: "BTC-USD", priceDigits: 0, changeDigits: 0 },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["BTC-USD"]),
        YAHOO_JSON_0: yahooPayload(63769.595, 62764.205),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "BTC/USD",
        price: "63,770",
        change: "+1,005",
        changePct: "+1.60%",
        direction: "up",
    });
});

test("yahoo parser derives change from the previous daily close", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "VWRA.L", source: "yahoo", code: "VWRA.L" },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["VWRA.L"]),
        YAHOO_JSON_0: yahooPayload(189.92, 187.42),
        YAHOO_JSON_CACHE_0: "",
    });

    assert.equal(result.status, 0, result.stderr);

    const parsed = JSON.parse(result.stdout);
    assert.match(parsed.updatedAt, /^\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.deepEqual(parsed.quotes, [
        {
            symbol: "VWRA.L",
            price: "189.92",
            change: "+2.50",
            changePct: "+1.33%",
            direction: "up",
        },
    ]);
});

test("yahoo parser ignores daily candles with a missing previous close", () => {
    // 2026-10-07 實測：Yahoo 的 LSE 日 K 前一天 close 是 null，跳過 null 取前一根會拿到前天收盤
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "VALU.L", source: "yahoo", code: "VALU.L" },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["VALU.L"]),
        YAHOO_JSON_0: yahooPayload(5.0, 5.038, [4.903, 4.9695, 4.996, null, 5.0]),
        YAHOO_JSON_CACHE_0: "",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "VALU.L",
        price: "5.000",
        change: "-0.038",
        changePct: "-0.75%",
        direction: "down",
    });
});

test("yahoo parser falls back to the cached payload when the live fetch fails", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "VWRA.L", source: "yahoo", code: "VWRA.L" },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["VWRA.L"]),
        YAHOO_JSON_0: "Edge: Too Many Requests",
        YAHOO_JSON_CACHE_0: yahooPayload(134.23, 134.46),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "VWRA.L",
        price: "134.23",
        change: "-0.23",
        changePct: "-0.17%",
        direction: "down",
    });
});

test("yahoo parser emits a placeholder when neither live nor cached payload is usable", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "VWRA.L", source: "yahoo", code: "VWRA.L" },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["VWRA.L"]),
        YAHOO_JSON_0: "Edge: Too Many Requests",
        YAHOO_JSON_CACHE_0: "",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "VWRA.L",
        price: "--",
        change: "--",
        changePct: "--",
        direction: "down",
    });
});

test("single-digit prices format price and change to three decimals", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "AGGU.L", source: "yahoo", code: "AGGU.L" },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["AGGU.L"]),
        YAHOO_JSON_0: JSON.stringify({
            chart: {
                result: [
                    {
                        meta: { symbol: "AGGU.L", regularMarketPrice: 5.4321, chartPreviousClose: 5.4 },
                    },
                ],
            },
        }),
        YAHOO_JSON_CACHE_0: "",
    });

    assert.equal(result.status, 0, result.stderr);
    const quote = JSON.parse(result.stdout).quotes[0];
    assert.equal(quote.price, "5.432");
    assert.equal(quote.change, "+0.032");
});

const TWII_DEF = {
    symbol: "TWII",
    source: "twse_index",
    code: "tse_t00.tw",
    nightFutures: "TXF",
    nightSymbol: "TWII 夜",
    priceDigits: 0,
    changeDigits: 2,
};

const twseIndexPayload = (date) =>
    JSON.stringify({
        msgArray: [{ c: "t00", ch: "t00.tw", d: date, y: "48353.49", z: "48475.74" }],
        rtcode: "0000",
    });

const taifexNightPayload = (date, nearMonthLastPrice = "49346.00") =>
    JSON.stringify({
        RtCode: "0",
        RtData: {
            QuoteList: [
                { SymbolID: "TXF-P", CLastPrice: "", CRefPrice: "48475.74", CDate: date },
                { SymbolID: "TXFJ6-M", CLastPrice: nearMonthLastPrice, CRefPrice: "48669.00", CDate: date },
                { SymbolID: "TXFK6-M", CLastPrice: "49509.00", CRefPrice: "48840.00", CDate: date },
            ],
        },
    });

// 預設釘在週五夜盤時段，讓日期規則的測試不受實際執行時間影響。
const runTwii = (env) =>
    runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([TWII_DEF]),
        YAHOO_CODES_JSON: JSON.stringify([]),
        TAIPEI_NOW: "2026-10-02T21:00:00+08:00",
        ...env,
    });

const TWII_SPOT_QUOTE = {
    symbol: "TWII",
    price: "48,476",
    change: "+122.25",
    changePct: "+0.25%",
    direction: "up",
};

test("twse index switches to the near-month night futures once the night session is newer", () => {
    const result = runTwii({
        TWSE_INDEX: twseIndexPayload("20261002"),
        TAIFEX_NIGHT_TXF: taifexNightPayload("20261002"),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "TWII 夜",
        price: "49,346",
        change: "+677.00",
        changePct: "+1.39%",
        direction: "up",
    });
});

test("twse index goes back to spot once a new day session has started", () => {
    const result = runTwii({
        TWSE_INDEX: twseIndexPayload("20261005"),
        TAIFEX_NIGHT_TXF: taifexNightPayload("20261002"),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], TWII_SPOT_QUOTE);
});

test("twse index stays on spot when the night fetch fails", () => {
    const result = runTwii({
        TWSE_INDEX: twseIndexPayload("20261002"),
        TAIFEX_NIGHT_TXF: "",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], TWII_SPOT_QUOTE);
});

test("twse index never shows the night session during weekday 09:00-15:30 Taipei time", () => {
    // 夜盤日期 ≥ 現貨日期，單看日期規則會切夜盤；時段規則必須蓋過它。
    const cases = [
        ["2026-10-07T08:59:00+08:00", "TWII 夜"],
        ["2026-10-07T09:00:00+08:00", "TWII"],
        ["2026-10-07T10:08:00+08:00", "TWII"],
        ["2026-10-07T15:29:00+08:00", "TWII"],
        ["2026-10-07T15:30:00+08:00", "TWII 夜"],
        ["2026-10-03T10:00:00+08:00", "TWII 夜"],
        // 同一時刻用 UTC 表示也要判成台北日盤（02:08Z = 10:08 +08:00）。
        ["2026-10-07T02:08:00+00:00", "TWII"],
    ];

    for (const [now, symbol] of cases) {
        const result = runTwii({
            TAIPEI_NOW: now,
            TWSE_INDEX: twseIndexPayload("20261002"),
            TAIFEX_NIGHT_TXF: taifexNightPayload("20261002"),
        });

        assert.equal(result.status, 0, result.stderr);
        assert.equal(JSON.parse(result.stdout).quotes[0].symbol, symbol, `TAIPEI_NOW=${now}`);
    }
});

test("twse index does not fall back to the night session when the spot fetch fails during day hours", () => {
    const result = runTwii({
        TAIPEI_NOW: "2026-10-07T10:08:00+08:00",
        TWSE_INDEX: "",
        TAIFEX_NIGHT_TXF: taifexNightPayload("20261006"),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).quotes[0].symbol, "TWII");
});

test("twse index stays on spot while the near-month night contract has no trade yet", () => {
    for (const lastPrice of ["", "0.00"]) {
        const result = runTwii({
            TWSE_INDEX: twseIndexPayload("20261005"),
            TAIFEX_NIGHT_TXF: taifexNightPayload("20261005", lastPrice),
        });

        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout).quotes[0], TWII_SPOT_QUOTE, `CLastPrice=${JSON.stringify(lastPrice)}`);
    }
});

test("yahoo parser honours per-quote digit overrides", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            {
                symbol: "S&P500",
                source: "yahoo",
                code: "^GSPC",
                priceDigits: 0,
                changeDigits: 2,
            },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["^GSPC"]),
        YAHOO_JSON_0: JSON.stringify({
            chart: {
                result: [
                    {
                        meta: {
                            symbol: "^GSPC",
                            regularMarketPrice: 7586.57,
                            chartPreviousClose: 7489.72021484375,
                        },
                    },
                ],
            },
        }),
        YAHOO_JSON_CACHE_0: "",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "S&P500",
        price: "7,587",
        change: "+96.85",
        changePct: "+1.29%",
        direction: "up",
    });
});

const krakenPayload = (last, open) =>
    JSON.stringify({ error: [], result: { XXBTZUSD: { c: [last, "0.001"], o: open } } });

test("crypto falls back to kraken when yahoo and its cache are both unusable", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            {
                symbol: "BTC/USD",
                source: "yahoo",
                code: "BTC-USD",
                priceDigits: 0,
                changeDigits: 0,
                fallback: { source: "kraken", code: "XBTUSD" },
            },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["BTC-USD"]),
        YAHOO_JSON_0: "",
        YAHOO_JSON_CACHE_0: "",
        KRAKEN_CODES_JSON: JSON.stringify(["XBTUSD"]),
        KRAKEN_JSON_0: krakenPayload("81450.10000", "81500.90000"),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "BTC/USD",
        price: "81,450",
        change: "-51",
        changePct: "-0.06%",
        direction: "down",
    });
});

test("twse stock falls back to yahoo when the TWSE fetch fails", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "0050.TW", source: "twse_stock", code: "0050.tw", fallback: { source: "yahoo", code: "0050.TW" } },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["0050.TW"]),
        YAHOO_JSON_0: yahooPayload(109.0, 108.9),
        YAHOO_JSON_CACHE_0: "",
        TWSE_STOCKS: "",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "0050.TW",
        price: "109.00",
        change: "+0.10",
        changePct: "+0.09%",
        direction: "up",
    });
});

test("twse stock uses trade.z when the latest snapshot has no trade", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "009816.TW", source: "twse_stock", code: "009816.tw", fallback: { source: "yahoo", code: "009816.TW" } },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["009816.TW"]),
        // Yahoo 開盤初期還停在昨天：價格是昨收、昨收是前天收盤。
        YAHOO_JSON_0: yahooPayload(13.5, 14.04),
        YAHOO_JSON_CACHE_0: "",
        TWSE_STOCKS: JSON.stringify({
            msgArray: [{ c: "009816", ch: "009816.tw", z: "-", y: "13.5000", trade: { t: "09:13:24", v: 1, z: "13.0500", ft: 20 } }],
        }),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "009816.TW",
        price: "13.05",
        change: "-0.45",
        changePct: "-3.33%",
        direction: "down",
    });
});

test("a quote whose sources all fail keeps its last good value while others update", () => {
    const lastGood = { symbol: "0050.TW", price: "108.50", change: "-0.40", changePct: "-0.37%", direction: "down" };
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "VWRA.L", source: "yahoo", code: "VWRA.L" },
            { symbol: "0050.TW", source: "twse_stock", code: "0050.tw" },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["VWRA.L"]),
        YAHOO_JSON_0: yahooPayload(189.92, 187.42),
        YAHOO_JSON_CACHE_0: "",
        TWSE_STOCKS: "",
        FINAL_CACHE_JSON: JSON.stringify({ updatedAt: "10/16 13:30:00", quotes: [lastGood] }),
    });

    assert.equal(result.status, 0, result.stderr);
    const quotes = JSON.parse(result.stdout).quotes;
    assert.equal(quotes[0].price, "189.92");
    assert.deepEqual(quotes[1], lastGood);
});

test("twii last-good fallback ignores a cached night quote during day hours", () => {
    const cachedNight = { symbol: "TWII 夜", price: "49,346", change: "+677.00", changePct: "+1.39%", direction: "up" };
    const run = (now) =>
        runNormalizer({
            QUOTE_DEFS_JSON: JSON.stringify([{ symbol: "VWRA.L", source: "yahoo", code: "VWRA.L" }, TWII_DEF]),
            YAHOO_CODES_JSON: JSON.stringify(["VWRA.L"]),
            YAHOO_JSON_0: yahooPayload(189.92, 187.42),
            YAHOO_JSON_CACHE_0: "",
            TWSE_INDEX: "",
            TAIFEX_NIGHT_TXF: "",
            TAIPEI_NOW: now,
            FINAL_CACHE_JSON: JSON.stringify({ updatedAt: "", quotes: [cachedNight] }),
        });

    const dayResult = run("2026-10-07T10:08:00+08:00");
    assert.equal(dayResult.status, 0, dayResult.stderr);
    assert.equal(JSON.parse(dayResult.stdout).quotes[1].price, "--");

    const nightResult = run("2026-10-07T21:00:00+08:00");
    assert.equal(nightResult.status, 0, nightResult.stderr);
    assert.deepEqual(JSON.parse(nightResult.stdout).quotes[1], cachedNight);
});

test("a live fallback wins over the primary's stale yahoo cache", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            {
                symbol: "BTC/USD",
                source: "yahoo",
                code: "BTC-USD",
                priceDigits: 0,
                changeDigits: 0,
                fallback: { source: "kraken", code: "XBTUSD" },
            },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["BTC-USD"]),
        YAHOO_JSON_0: "",
        YAHOO_JSON_CACHE_0: yahooPayload(63769.595, 62764.205),
        KRAKEN_CODES_JSON: JSON.stringify(["XBTUSD"]),
        KRAKEN_JSON_0: krakenPayload("81450.10000", "81500.90000"),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).quotes[0].price, "81,450");
});
