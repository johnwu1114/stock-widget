import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const source = readFileSync(new URL("./index.jsx", import.meta.url), "utf8");
const pythonScriptMatch = source.match(
    /const PYTHON_NORMALIZER_SCRIPT = `([\s\S]*?)`\.trim\(\);\n\nconst liveScript = `/,
);

if (!pythonScriptMatch) {
    throw new Error("Failed to locate PYTHON_NORMALIZER_SCRIPT in index.jsx");
}

const pythonScript = pythonScriptMatch[1].replaceAll("\\\\", "\\");

const yahooPayload = (price, previousClose, closes = [price]) =>
    JSON.stringify({
        chart: {
            result: [
                {
                    meta: {
                        symbol: "VWRA.L",
                        regularMarketPrice: price,
                        chartPreviousClose: previousClose,
                        currency: "USD",
                    },
                    indicators: { quote: [{ close: closes }] },
                },
            ],
            error: null,
        },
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
