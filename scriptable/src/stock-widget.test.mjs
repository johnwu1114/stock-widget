import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import vm from "node:vm";
import { binanceCases, winter } from "../../stock-widget/binance-cases.mjs";
import { inUtc, nightCases, nightInput } from "../../stock-widget/night-chart-cases.mjs";

const require = createRequire(import.meta.url);
const core = require("./stock-widget.js");
const original = readFileSync(new URL("../../stock-widget/index.jsx", import.meta.url), "utf8");
const script = readFileSync(new URL("./stock-widget.js", import.meta.url), "utf8");
const pythonMatch = original.match(
    /const PYTHON_NORMALIZER_SCRIPT = `([\s\S]*?)`\.trim\(\);\n\nconst liveScript = `/,
);
assert.ok(pythonMatch, "必須能從原版抽出 Python normalizer");
const helpers = original.match(/const PYTHON_QUOTE_HELPERS = `([\s\S]*?)`\.trim\(\);/)[1];
const pythonScript = pythonMatch[1].replace("${PYTHON_QUOTE_HELPERS}", () => helpers).replaceAll("\\\\", "\\");
const NIGHT_NOW = new Date("2026-10-02T21:00:00+08:00");
const DAY_NOW = new Date("2026-10-07T10:08:00+08:00");
const yahooPayload = (price, previousClose, closes = [price], timestamp = closes.map((_, i) => 90000 + i * 300), regularMarketTime, session = {}) =>
    JSON.stringify({
        chart: {
            result: [{
                meta: { symbol: "VWRA.L", regularMarketPrice: price, regularMarketTime, chartPreviousClose: previousClose, currency: "USD", ...session },
                timestamp,
                indicators: { quote: [{ close: closes }] },
            }],
            error: null,
        },
    });
const emptyQuotePayload = (price, previousClose) => JSON.stringify({
    chart: { result: [{ meta: { symbol: "GC=F", regularMarketPrice: price, chartPreviousClose: previousClose }, indicators: { quote: [{}] } }], error: null },
});

const krakenPayload = (last, open) => JSON.stringify({ error: [], result: { XXBTZUSD: { c: [last, "0.001"], o: open } } });
const twseIndexPayload = (date) => JSON.stringify({ msgArray: [{ c: "t00", ch: "t00.tw", d: date, y: "48353.49", z: "48475.74" }], rtcode: "0000" });
const taifexNightPayload = (date, nearMonthLastPrice = "49346.00") => JSON.stringify({
    RtCode: "0", RtData: { QuoteList: [
        { SymbolID: "TXF-P", CLastPrice: "", CRefPrice: "48475.74", CDate: date },
        { SymbolID: "TXFJ6-M", CLastPrice: nearMonthLastPrice, CRefPrice: "48669.00", CDate: date },
        { SymbolID: "TXFK6-M", CLastPrice: "49509.00", CRefPrice: "48840.00", CDate: date },
    ] },
});
const YAHOO_DEF = { symbol: "VWRA.L", source: "yahoo", code: "VWRA.L" };
const TWII_DEF = core.QUOTE_DEFS.find((def) => def.symbol === "TWII");
const STOCK_DEF = core.QUOTE_DEFS.find((def) => def.source === "twse_stock");
const BTC_DEF = core.QUOTE_DEFS.find((def) => def.symbol === "BTC/USD");
const SPOT_QUOTE = { symbol: "TWII", price: "48,476", change: "+122.25", changePct: "+0.25%", direction: "up" };
const NIGHT_QUOTE = { symbol: "TWII 夜", price: "49,346", change: "+677.00", changePct: "+1.39%", direction: "up" };

function pythonEnv(defs, input, now) {
    const groups = core.sourceCodes(defs);
    const env = {
        QUOTE_DEFS_JSON: JSON.stringify(defs), YAHOO_CODES_JSON: JSON.stringify(groups.yahoo || []),
        BINANCE_CODES_JSON: JSON.stringify(groups.binance || []),
        KRAKEN_CODES_JSON: JSON.stringify(groups.kraken || []), TWSE_STOCKS: input.twseStocks || "",
        // Übersicht 用 /usr/bin/python3 3.9，它的 fromisoformat 不認結尾的 Z。
        TWSE_INDEX: input.twseIndex || "", TAIPEI_NOW: now.toISOString().replace(/Z$/, "+00:00"), FINAL_CACHE_PATH: "",
        FINAL_CACHE_JSON: input.finalCache || "", LIVE_PLACEHOLDER_JSON: '{"updatedAt":"","quotes":[]}',
    };
    (groups.yahoo || []).forEach((code, index) => {
        env[`YAHOO_JSON_${index}`] = input.yahoo?.[code] || "";
        env[`YAHOO_JSON_CACHE_${index}`] = input.yahooCache?.[code] || "";
    });
    (groups.binance || []).forEach((code, index) => { env[`BINANCE_JSON_${index}`] = input.binance?.[code] || ""; });
    (groups.kraken || []).forEach((code, index) => { env[`KRAKEN_JSON_${index}`] = input.kraken?.[code] || ""; });
    defs.forEach((def) => {
        if (def.nightFutures) env[`TAIFEX_NIGHT_${def.nightFutures}`] = input.taifex?.[def.nightFutures] || "";
    });
    return env;
}

function compare(defs, input = {}, now = NIGHT_NOW) {
    const result = spawnSync("python3", ["-c", pythonScript], {
        env: { ...process.env, ...pythonEnv(defs, input, now) }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const js = core.normalize(input, now, defs);
    const expected = JSON.parse(result.stdout);
    const actual = JSON.parse(js.output);
    // Python 的 updatedAt 使用執行當下的裝置時間，TAIPEI_NOW 只控制日盤硬閘。
    // 固定欄位對拍；時間另外驗證注入的 now 與台北時間字串。
    if (js.writeFinal) {
        assert.match(expected.updatedAt, /^\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/);
        const { month, day, hour, minute, second } = core.taipeiParts(now);
        const pad = (n) => String(n).padStart(2, "0");
        assert.equal(actual.updatedAt, `${pad(month)}/${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`);
        expected.updatedAt = actual.updatedAt;
    }
    assert.deepStrictEqual(actual, expected);
    return { ...js, data: actual };
}

test("QUOTE_DEFS 與 COLUMN_SIZE 逐欄照抄，所有衍生來源只取自定義", () => {
    const defs = vm.runInNewContext(`(${original.match(/const QUOTE_DEFS = (\[[\s\S]*?\n\]);/)[1]})`);
    assert.deepStrictEqual(core.QUOTE_DEFS, JSON.parse(JSON.stringify(defs)));
    assert.equal(core.COLUMN_SIZE, Number(original.match(/const COLUMN_SIZE = (\d+);/)[1]));
    assert.equal(core.buildRequests().length, 18);
});

test("報價頁：逐檔使用 Yahoo 代碼、對應站台與正確的網址編碼", () => {
    const urls = {
        "VALU.L": "https://finance.yahoo.com/quote/VALU.L/",
        "USSC.L": "https://finance.yahoo.com/quote/USSC.L/",
        AVDV: "https://finance.yahoo.com/quote/AVDV/",
        AVES: "https://finance.yahoo.com/quote/AVES/",
        VT: "https://finance.yahoo.com/quote/VT/",
        "S&P500": "https://finance.yahoo.com/quote/%5EGSPC/",
        TWII: "https://tw.stock.yahoo.com/quote/%5ETWII",
        "009816.TW": "https://tw.stock.yahoo.com/quote/009816.TW",
        "XAU/USD": "https://finance.yahoo.com/quote/GC%3DF/",
        "BTC/USD": "https://finance.yahoo.com/quote/BTC-USD/",
        "ETH/USD": "https://finance.yahoo.com/quote/ETH-USD/",
        "USD/TWD": "https://finance.yahoo.com/quote/TWD%3DX/",
    };
    assert.deepStrictEqual(Object.fromEntries(core.QUOTE_DEFS.map((def) => [def.symbol, core.quoteUrl(def)])), urls);
    assert.equal(core.quoteUrl({ source: "kraken", code: "XBTUSD" }), null);
});

test("折線資料：優先使用即時資料，跳過缺值與非數字，最後補上最新價", () => {
    const yahooCache = { "VWRA.L": yahooPayload(80, 81, [82, 79]) };
    const live = yahooPayload("100", "97", [98, null, "99.5", false, " ", "錯誤", "Infinity"]);
    const series = (payload) => core.chartSeries(YAHOO_DEF, { yahoo: { "VWRA.L": payload }, yahooCache });
    assert.deepStrictEqual(series(live), { start: 86400, end: 172800, times: [90000, 90600, 90600], points: [98, 99.5, 100], baseline: 97 });
    assert.deepStrictEqual(Object.keys(series(live)), ["start", "end", "times", "points", "baseline"]);
    assert.deepStrictEqual(series(yahooPayload(null, 97, [90, 91])), { start: 86400, end: 172800, times: [90000, 90300, 90300], points: [82, 79, 80], baseline: 81 });
    assert.deepStrictEqual(series(yahooPayload(100, null, [99])), { start: 86400, end: 172800, times: [90000, 90000], points: [99, 100], baseline: null });
    assert.equal(series(yahooPayload(100, 97, [null])), null, "即時資料可用但點數不足時不混用快取");
    assert.equal(core.chartSeries(YAHOO_DEF, { yahoo: { "VWRA.L": "429" } }), null);
});

test("折線資料：缺少時段時以最後有效 K 棒決定 UTC 日，時間與價格成對過濾", () => {
    const series = (payload) => core.chartSeries(YAHOO_DEF, { yahoo: { "VWRA.L": payload } });
    const payload = yahooPayload(15, 9, [8, 10, 11, null, 12, 13, "Infinity", 14],
        [86399, 86400, null, 87000, "Infinity", 90000, 172800], 91000);
    assert.deepStrictEqual(series(payload), {
        start: 86400, end: 172800, times: [86400, 90000, 91000], points: [10, 13, 15], baseline: 9,
    });
    assert.equal(series(yahooPayload(15, 9, [12], [])), null);
    assert.equal(series(yahooPayload(15, 9, [null, 12], [90000, null])), null);
    assert.equal(series(yahooPayload("Infinity", 9, [12])), null);
});

test("折線資料：最新價時間不得早於最後有效 K 棒或超過視窗終點", () => {
    for (const [time, expected] of [[89000, 90000], [180000, 172800], [undefined, 90000], ["NaN", 90000]]) {
        const yahoo = { "VWRA.L": yahooPayload(15, 9, [12], [90000], time) };
        assert.deepStrictEqual(core.chartSeries(YAHOO_DEF, { yahoo }), {
            start: 86400, end: 172800, times: [90000, expected], points: [12, 15], baseline: 9,
        });
    }
});

test("折線資料：合併午休前後的交易時段，排除無效時段與範圍外的 K 棒", () => {
    const morning = { start: "90000", end: 96000 };
    const afternoon = { start: 99000, end: "106200" };
    const invalid = [null, { end: 120000 }, { start: 1, end: 1 }, { start: 2, end: 1 },
        { start: "錯誤", end: 120000 }, { start: 1, end: "Infinity" }];
    for (const tradingPeriods of [[afternoon, morning], [[afternoon, morning]], [[afternoon], morning, ...invalid]]) {
        const payload = yahooPayload(15, "0", [8, 10, 11, 12, 13, null],
            [89999, 90000, 106201, 96000, 99000, 120000], 110000, { tradingPeriods });
        assert.deepStrictEqual(core.chartSeries(YAHOO_DEF, { yahoo: { "VWRA.L": payload } }), {
            start: 90000, end: 106200, times: [90000, 96000, 99000, 106200], points: [10, 12, 13, 15], baseline: 0,
        });
    }
});

test("折線資料：時段無效或未涵蓋最後有效 K 棒時退回 UTC 日", () => {
    const period = { start: 89000, end: 91000 };
    for (const tradingPeriods of [undefined, [], period, [[[period]]], [{ start: false, end: 91000 }],
        [{ start: 90001, end: 91000 }], [{ start: 89000, end: 89999 }]]) {
        const payload = yahooPayload(15, "NaN", [12], [90000], 180000, { tradingPeriods });
        assert.deepStrictEqual(core.chartSeries(YAHOO_DEF, { yahoo: { "VWRA.L": payload } }), {
            start: 86400, end: 172800, times: [90000, 172800], points: [12, 15], baseline: null,
        });
    }
    assert.equal(core.chartSeries(YAHOO_DEF, { yahoo: { "VWRA.L": emptyQuotePayload(4500, 4490) } }), null);
});

test("折線資料：台股取 Yahoo 備援代碼，加密幣取 Yahoo 主代碼", () => {
    const yahoo = {
        "^TWII": yahooPayload(102, 100, [101]),
        "009816.TW": yahooPayload(14, 12, [13]),
        "BTC-USD": yahooPayload(22, 20, [21]),
    };
    assert.deepStrictEqual(core.chartSeries(TWII_DEF, { yahoo }), { start: 86400, end: 172800, times: [90000, 90000], points: [101, 102], baseline: 100 });
    assert.deepStrictEqual(core.chartSeries(STOCK_DEF, { yahoo }), { start: 86400, end: 172800, times: [90000, 90000], points: [13, 14], baseline: 12 });
    assert.deepStrictEqual(core.chartSeries(BTC_DEF, { yahoo }), { start: 86400, end: 172800, times: [90000, 90000], points: [21, 22], baseline: 20 });
    assert.equal(core.chartSeries({ source: "kraken", code: "BTC-USD" }, { yahoo }), null);
});

test("Python 對拍：Yahoo 即時、缺日 K、digits 與小額三位小數", () => {
    const cases = [
        [YAHOO_DEF, yahooPayload(189.92, 187.42)],
        [BTC_DEF, yahooPayload(63769.595, 62764.205)],
        [{ symbol: "VALU.L", source: "yahoo", code: "VALU.L" }, yahooPayload(5.0, 5.038, [4.903, 4.9695, 4.996, null, 5.0])],
        [{ symbol: "AGGU.L", source: "yahoo", code: "AGGU.L" }, yahooPayload(5.4321, 5.4)],
        [{ symbol: "S&P500", source: "yahoo", code: "^GSPC", priceDigits: 0, changeDigits: 2 }, yahooPayload(7586.57, 7489.72021484375)],
        [{ ...YAHOO_DEF, pctDigits: 3, priceDigits: 4, changeDigits: 1 }, yahooPayload("12.34565", "12")],
    ];
    for (const [def, payload] of cases) compare([def], { yahoo: { [def.code]: payload } });
});

test("Python 對拍：Yahoo 即時失敗使用舊快取，快取也算 has_real", () => {
    for (const payload of ["", "Edge: Too Many Requests", '{"chart":{"result":[]}}', yahooPayload(null, 100)]) {
        const result = compare([YAHOO_DEF], { yahoo: { "VWRA.L": payload }, yahooCache: { "VWRA.L": yahooPayload(134.23, 134.46) } });
        assert.equal(result.writeFinal, true);
        assert.equal(result.hasLive, false);
        assert.equal(result.data.quotes[0].price, "134.23");
    }
    const badClose = compare([YAHOO_DEF], { yahoo: { "VWRA.L": yahooPayload(100, null) }, yahooCache: { "VWRA.L": yahooPayload(134.23, 134.46) } });
    assert.equal(badClose.data.quotes[0].price, "--", "live 價格可解析但昨收缺失時，不以快取取代 live payload");
    for (const value of ["NaN", "Infinity", "-Infinity", "sNaN", "nan"]) {
        compare([YAHOO_DEF], { yahoo: { "VWRA.L": yahooPayload(value, "100") }, yahooCache: { "VWRA.L": yahooPayload(134.23, 134.46) } });
    }
});

test("Python 對拍：BTC Kraken 即時備援優先於 Yahoo 舊快取", () => {
    for (const yahooCache of [{}, { "BTC-USD": yahooPayload(63769.595, 62764.205) }]) {
        const result = compare([BTC_DEF], { yahoo: { "BTC-USD": "429" }, yahooCache, kraken: { XBTUSD: krakenPayload("81450.10000", "81500.90000") } });
        assert.equal(result.data.quotes[0].price, "81,450");
        assert.equal(result.hasLive, true);
    }
});

test("Python 對拍：TWSE trade.z、主來源優先與 Yahoo fallback", () => {
    const input = { yahoo: { "009816.TW": yahooPayload(13.5, 14.04) }, twseStocks: JSON.stringify({ msgArray: [{ c: "009816", ch: "009816.tw", z: "-", y: "13.5000", trade: { t: "09:13:24", v: 1, z: "13.0500", ft: 20 } }] }) };
    assert.equal(compare([STOCK_DEF], input).data.quotes[0].price, "13.05");
    assert.equal(compare([STOCK_DEF], { ...input, twseStocks: "" }).data.quotes[0].price, "13.50");
    const fallbackCache = compare([STOCK_DEF], { yahooCache: { "009816.TW": yahooPayload(13.5, 14.04) } });
    assert.equal(fallbackCache.data.quotes[0].price, "13.50");
    assert.equal(fallbackCache.hasLive, false);
    compare([STOCK_DEF], { twseStocks: JSON.stringify({ msgArray: [{ ch: "tse_009816.tw", z: "13.05", y: "13.5" }] }) });
});

test("Python 對拍：TWII 近月夜盤、參考價、日期回切、spot_date 為空", () => {
    const input = { twseIndex: twseIndexPayload("20261002"), taifex: { TXF: taifexNightPayload("20261002") } };
    assert.deepStrictEqual(compare([TWII_DEF], input).data.quotes[0], NIGHT_QUOTE);
    assert.deepStrictEqual(compare([TWII_DEF], { ...input, twseIndex: twseIndexPayload("20261005") }).data.quotes[0], SPOT_QUOTE);
    assert.deepStrictEqual(compare([TWII_DEF], { ...input, twseIndex: "" }).data.quotes[0], NIGHT_QUOTE);
    compare([TWII_DEF], { ...input, twseIndex: twseIndexPayload("") });
    assert.deepStrictEqual(compare([TWII_DEF], { ...input, taifex: {} }).data.quotes[0], SPOT_QUOTE);
});

test("Python 對拍：日盤時段硬閘、端點、週末與 UTC 時區", () => {
    const cases = [
        ["2026-10-07T08:59:00+08:00", "TWII 夜"],
        ["2026-10-07T09:00:00+08:00", "TWII"],
        ["2026-10-07T10:08:00+08:00", "TWII"],
        ["2026-10-07T15:29:59+08:00", "TWII"],
        ["2026-10-07T15:30:00+08:00", "TWII 夜"],
        ["2026-10-03T10:00:00+08:00", "TWII 夜"],
        ["2026-10-07T02:08:00Z", "TWII"],
    ];
    for (const [now, symbol] of cases) {
        const result = compare([TWII_DEF], { twseIndex: twseIndexPayload("20261002"), taifex: { TXF: taifexNightPayload("20261002") } }, new Date(now));
        assert.equal(result.data.quotes[0].symbol, symbol);
    }
    for (const twseIndex of ["", twseIndexPayload("")]) {
        const result = compare([TWII_DEF], { twseIndex, taifex: { TXF: taifexNightPayload("20261006") } }, DAY_NOW);
        assert.equal(result.data.quotes[0].symbol, "TWII");
    }
});

test("Python 對拍：夜盤近月無成交不得改挑遠月，零參考價也退回現貨", () => {
    for (const price of ["", "0.00", null]) {
        const result = compare([TWII_DEF], { twseIndex: twseIndexPayload("20261005"), taifex: { TXF: taifexNightPayload("20261005", price) } });
        assert.deepStrictEqual(result.data.quotes[0], SPOT_QUOTE);
    }
    const parsed = JSON.parse(taifexNightPayload("20261002"));
    parsed.RtData.QuoteList[1].CRefPrice = "0";
    assert.deepStrictEqual(compare([TWII_DEF], { twseIndex: twseIndexPayload("20261002"), taifex: { TXF: JSON.stringify(parsed) } }).data.quotes[0], SPOT_QUOTE);
});

test("Python 對拍：單筆來源失敗沿用 final.json，TWII 夜日盤不接受", () => {
    const old = { symbol: "009816.TW", price: "108.50", change: "-0.40", changePct: "-0.37%", direction: "down" };
    const input = { yahoo: { "VWRA.L": yahooPayload(189.92, 187.42) }, finalCache: JSON.stringify({ updatedAt: "10/16 13:30:00", quotes: [old, NIGHT_QUOTE] }) };
    for (const now of [DAY_NOW, NIGHT_NOW]) {
        const result = compare([YAHOO_DEF, STOCK_DEF, TWII_DEF], input, now);
        assert.deepStrictEqual(result.data.quotes[1], old);
        assert.deepStrictEqual(result.data.quotes[2], core.isTwseDayHours(now) ? core.LIVE_PLACEHOLDER_QUOTES.find((quote) => quote.symbol === "TWII") : NIGHT_QUOTE);
    }
});

test("Python 對拍：整片失敗原樣回傳 final.json、不覆寫，包含原版日盤舊夜盤例外", () => {
    const raw = '  { "updatedAt": "10/02 21:00:00", "quotes": [{"symbol":"TWII 夜","price":"49,346","change":"+677.00","changePct":"+1.39%","direction":"up"}]}\n';
    const result = compare([TWII_DEF], { finalCache: raw }, DAY_NOW);
    assert.equal(result.output, raw.trim());
    assert.equal(result.writeFinal, false);
    assert.equal(result.hasLive, false);
    assert.equal(result.data.quotes[0].symbol, "TWII 夜", "原版整份回傳分支優先於逐筆日盤閘");
    compare([YAHOO_DEF], {});
});

test("Python 對拍：正負 half-up、整數、負零、零漲跌方向與十進位運算", () => {
    for (const [price, previous] of [
        ["1.005", "1"], ["-1.005", "1"], ["10.005", "10"], ["9.995", "10"],
        ["10.5", "10"], ["-10.5", "10"], ["0", "1"], ["-0.0001", "1"],
        ["100", "100"], ["1.015", "1.01"], ["99.995", "100"], ["1234567.995", "1234567.99"],
        ["1.234567890123456789012345678901", "1.111111111111111111111111111111"],
    ]) {
        for (const digits of [0, 2, 3]) {
            const def = { ...YAHOO_DEF, priceDigits: digits, changeDigits: digits, pctDigits: digits };
            compare([def], { yahoo: { "VWRA.L": yahooPayload(price, previous) } });
        }
    }
    assert.equal(core.formatNum("1.005", 2), "1.01");
    assert.equal(core.formatNum("-1.005", 2), "-1.01");
    assert.equal(core.formatNum("-0.0001", 2), "-0.00");
    assert.equal(core.formatChange("-0", 2), "+0.00");
    const zero = compare([YAHOO_DEF], { yahoo: { "VWRA.L": yahooPayload(100, 100) } }).data.quotes[0];
    assert.equal(zero.direction, "up");
    assert.equal(zero.changePct, "+0.00%");
});

test("Python 對拍：非 JSON、包覆 JSON、來源錯誤不產生未處理例外", () => {
    const bads = ["html error", "{broken", "null", "[]", '{"chart":{"result":[null]}}'];
    for (const bad of bads) compare(core.QUOTE_DEFS, { yahoo: { "VALU.L": bad }, twseStocks: bad, twseIndex: bad, kraken: { XBTUSD: bad }, taifex: { TXF: bad } });
    compare([YAHOO_DEF], { yahoo: { "VWRA.L": `前綴 ${yahooPayload(189.92, 187.42)} 後綴` } });
    compare([BTC_DEF], { kraken: { XBTUSD: JSON.stringify({ error: ["錯誤"], result: {} }) } });
});

test("Python 對拍：高精度運算、科學記號、千分位與超出 Decimal 精度", () => {
    const pairs = [
        ["1e-7", "3e-7"], ["1E+20", "1E+19"], ["1,234.565", "1,200.00"], ["1_234.565", "1_200.00"],
        ["10000000000000000000000000000", "9999999999999999999999999999"],
        ["999999999999999999999999.995", "900000000000000000000000.111"],
        ["0.00000000000000000000000000001", "0.00000000000000000000000000003"],
    ];
    // 固定輸入序列，同時覆蓋小數相減與除法的 28 位有效數字，不依賴隨機種子。
    for (let index = 1; index <= 40; index += 1) {
        pairs.push([`${index * 313}.00500000000000000000000000001`, `${index * 719}.12345678901234567890123456789`]);
    }
    const defs = pairs.map((_, index) => ({ symbol: `精度${index}`, source: "yahoo", code: `精度${index}`, priceDigits: index % 4, changeDigits: index % 3, pctDigits: index % 5 }));
    const yahoo = Object.fromEntries(defs.map((def, index) => [def.code, yahooPayload(...pairs[index])]));
    compare(defs, { yahoo });
    compare([YAHOO_DEF], { yahoo: { "VWRA.L": yahooPayload("9.999999999999999999999999999999", "9") } });
    compare([YAHOO_DEF], { yahoo: { "VWRA.L": '{"chart":{"result":[{"meta":{"regularMarketPrice":9007199254740993,"chartPreviousClose":9007199254740992}}]}}' } });
});

test("請求構造：每一筆 URL、method、header、body 與 bash curl 參數相符", () => {
    const bash = original.slice(original.indexOf("const liveScript = `"), original.indexOf("const liveCommand = `"));
    const ua = bash.match(/BROWSER_USER_AGENT="([^"]+)"/)[1];
    const timeoutPairs = [...bash.matchAll(/--connect-timeout (\d+) --max-time (\d+)/g)];
    assert.equal(timeoutPairs.length, 7);
    const yahooURL = bash.match(/fetch_url "(https:\/\/[^"\n]+)"/)[1];
    assert.ok(yahooURL.endsWith("$encoded?interval=5m&range=1d"));
    const binanceURL = bash.match(/"(https:\/\/fapi\.binance[^"\n]+)"/)[1];
    const krakenURL = bash.match(/"(https:\/\/api\.kraken[^"\n]+)"/)[1];
    const twseURLs = [...bash.matchAll(/"(https:\/\/mis\.twse[^"\n]+)"/g)].map((match) => match[1]);
    const taifexURL = bash.match(/"(https:\/\/mis\.taifex[^"\n]+)"/)[1];
    assert.match(bash, /--silent --fail --location/);
    assert.match(bash, /-H 'Content-Type: application\/json'/);
    assert.ok(bash.includes('-d \'{"MarketType":"1","SymbolType":"F","KindID":"1","CID":"\'"$cid"\'"}\''));
    assert.doesNotMatch(bash, /--cookie|--referer|Cookie:|Referer:/);
    const groups = core.sourceCodes();
    const requests = core.buildRequests();
    for (const spec of requests) {
        for (const pair of timeoutPairs) {
            assert.equal(spec.connectTimeout, Number(pair[1]));
            assert.equal(spec.timeout, Number(pair[2]));
        }
        let url;
        let headers = {};
        let body = null;
        if (spec.source === "yahoo") {
            url = yahooURL.replace("$encoded", encodeURIComponent(spec.code));
            headers = { "User-Agent": ua };
        } else if (spec.source === "kraken") url = krakenURL.replace("$1", spec.code);
        else if (spec.source === "binance") url = binanceURL.replace("$1", spec.code);
        else if (spec.source === "taifex") {
            url = taifexURL;
            headers = { "Content-Type": "application/json" };
            body = '{"MarketType":"1","SymbolType":"F","KindID":"1","CID":"TXF"}';
        } else if (spec.source === "twse_stock") url = twseURLs[0].replace("$TWSE_STOCK_CODES", groups.twse_stock.map((code) => code.includes("_") ? code : `tse_${code}`).join("|"));
        else url = twseURLs[1].replace("$TWSE_INDEX_CODES", groups.twse_index.join("|"));
        assert.equal(spec.url, url);
        assert.equal(spec.method, spec.source === "taifex" ? "POST" : "GET");
        assert.deepStrictEqual(spec.headers, headers);
        assert.equal(spec.body, body);
        assert.equal(spec.followRedirects, spec.source === "yahoo");
    }
    for (const [source, codes] of Object.entries(groups).filter(([source]) => ["yahoo", "kraken", "binance"].includes(source))) {
        assert.deepStrictEqual(requests.filter((spec) => spec.source === source).map((spec) => spec.code), codes);
    }
    assert.equal(requests.filter((spec) => spec.source === "yahoo").length, 12);
    assert.equal(requests.filter((spec) => spec.source === "taifex").length, 1);
});

// Mock 只開放已核對的官方 API；未知屬性賦值直接丟錯，避免假 API 通過冒煙測試。
function strictAPI(target, writable) {
    return new Proxy(target, {
        set(object, key, value) {
            assert.ok(writable.includes(key), `未核對的 API 屬性：${String(key)}`);
            object[key] = value;
            return true;
        },
    });
}

function makeRuntime({ family = "medium", parameter = "", runsInWidget = true, files = new Map(), responder, manualTimers = false } = {}) {
    const texts = [];
    const widgets = [];
    const requests = [];
    const timers = [];
    const events = [];
    const state = { completed: 0, preview: 0, active: 0, peak: 0, centered: new WeakSet() };
    const writableText = ["font", "textColor", "lineLimit", "minimumScaleFactor"];
    const stackWritable = ["size", "spacing", "backgroundColor", "backgroundImage", "url"];
    const widgetWritable = ["backgroundGradient", "refreshAfterDate"];
    class Stack {
        constructor(widget = false) {
            this.children = [];
            const api = strictAPI(this, widget ? widgetWritable : stackWritable);
            return api;
        }
        addStack() { const child = new Stack(); this.children.push(child); return child; }
        addText(text) {
            assert.equal(typeof text, "string");
            const child = strictAPI({ text, rightAlignText() {} }, writableText);
            texts.push(child);
            this.children.push(child);
            return child;
        }
        addSpacer(length) { this.children.push({ spacer: length }); }
        layoutHorizontally() {}
        layoutVertically() {}
        centerAlignContent() { state.centered.add(this); }
    }
    class ListWidget extends Stack {
        constructor() { super(true); widgets.push(this); }
        setPadding(...values) { assert.equal(values.length, 4); }
        async presentMedium() { state.preview += 1; state.previewFamily = "medium"; }
        async presentLarge() { state.preview += 1; state.previewFamily = "large"; }
    }
    const fm = {
        documentsDirectory: () => "/documents",
        joinPath: (left, right) => `${left}/${right}`,
        createDirectory: (path, intermediate) => { assert.equal(path, "/documents/stock-widget"); assert.equal(intermediate, true); },
        fileExists: (path) => files.has(path),
        readString: (path) => { events.push(["read", path]); return files.get(path); },
        writeString: (path, payload) => { events.push(["write", path]); files.set(path, payload); },
    };
    class Request {
        constructor(url) {
            this.url = url;
            this.response = null;
            const api = strictAPI(this, ["method", "headers", "body", "timeoutInterval", "onRedirect", "response"]);
            requests.push(api);
            return api;
        }
        async loadString() {
            state.active += 1;
            state.peak = Math.max(state.peak, state.active);
            events.push(["request", this.url]);
            try {
                const data = await (responder ? responder(this) : yahooPayload(100, 99));
                this.response = { statusCode: 200 };
                return data;
            } finally { state.active -= 1; }
        }
    }
    const Timer = {
        schedule(interval, repeats, callback) {
            assert.equal(interval, 6000);
            assert.equal(repeats, false);
            const record = { interval, callback, invalidated: false };
            const handle = manualTimers ? null : setTimeout(callback, interval);
            const timer = { invalidate() { record.invalidated = true; if (handle !== null) clearTimeout(handle); } };
            record.timer = timer;
            timers.push(record);
            return timer;
        },
    };
    class Path {
        constructor() {
            this.segments = [];
            return strictAPI(this, []);
        }
        move(point) { this.segments.push(["起點", point.x, point.y]); }
        addLine(point) { this.segments.push(["線段", point.x, point.y]); }
        closeSubpath() { this.segments.push(["封閉"]); }
    }
    class DrawContext {
        constructor() {
            const layers = [];
            let path, fill, stroke, width;
            return strictAPI({
                addPath(value) { assert.ok(value instanceof Path); path = value; },
                setFillColor(color) { fill = color; },
                setStrokeColor(color) { stroke = color; },
                setLineWidth(value) { width = value; },
                fillPath() { layers.push({ segments: path.segments, color: fill }); },
                strokePath() { layers.push({ segments: path.segments, color: stroke, width }); },
                getImage() {
                    assert.equal(this.opaque, false);
                    assert.equal(this.respectScreenScale, true);
                    return strictAPI({ size: this.size, layers }, []);
                },
            }, ["size", "opaque", "respectScreenScale"]);
        }
    }
    const context = vm.createContext({
        DrawContext, Path,
        module: { exports: {} }, Date, ListWidget, Request, FileManager: { local: () => fm }, Timer,
        Color: class { constructor(hex, alpha = 1) { return strictAPI({ hex, alpha }, []); } },
        Font: { systemFont: (size) => ({ size, weight: "regular" }), boldSystemFont: (size) => ({ size, weight: "bold" }) },
        LinearGradient: class { constructor() { return strictAPI({}, ["colors", "locations", "startPoint", "endPoint"]); } },
        Point: class { constructor(x, y) { this.x = x; this.y = y; } },
        Size: class { constructor(width, height) { this.width = width; this.height = height; } },
        config: { widgetFamily: family, runsInWidget }, args: { widgetParameter: parameter },
        Script: { setWidget(widget) { state.widget = widget; }, complete() { state.completed += 1; } },
    });
    // 先載入核心但不啟動檔尾；另一次測試會直接驗證自動執行入口。
    const listWidget = context.ListWidget;
    context.ListWidget = undefined;
    vm.runInContext(script, context);
    context.ListWidget = listWidget;
    return { context, api: context.module.exports, files, texts, widgets, requests, timers, events, state };
}

function fixtureResponder(request) {
    if (request.url.includes("query1.finance")) return yahooPayload(100, 99, [99, 101, 98]);
    if (request.url.includes("fapi.binance")) return winter.input.binance.XAUUSDT;
    if (request.url.includes("api.kraken")) return krakenPayload("81450.10000", "81500.90000");
    if (request.url.endsWith("/getChartData1M")) return nightInput().taifexChart.TXF;
    if (request.url.endsWith("/getQuoteList")) return nightInput().taifex.TXF;
    if (request.url.includes("tse_t00")) return twseIndexPayload("20261002");
    return JSON.stringify({ msgArray: [{ c: "009816", z: "-", trade: { z: "13.05" }, y: "13.5" }] });
}

// 填色用 fillPath、線用 strokePath；只有 stroke 的圖層有 width。
const strokeLayers = (image) => image.layers.filter((layer) => "width" in layer);

test("背景折線：開盤前顯示上個完整時段，盤中只畫到最新價", () => {
    const { api, context } = makeRuntime();
    const session = {
        tradingPeriods: [[{ start: 52200, end: 75600 }]],
        currentTradingPeriod: { regular: { start: 138600, end: 162000 } },
    };
    const positions = (last, time) => {
        const payload = yahooPayload(15, 9, [10, 12], [52200, last], time, session);
        const series = core.chartSeries(YAHOO_DEF, { yahoo: { "VWRA.L": payload } });
        const image = api.drawChart(series, new context.Color("3ddc69"), 150, 42);
        return image.layers.at(-1).segments.map(([, x]) => x);
    };
    assert.deepStrictEqual(positions(75600, 80000), [0, 150, 150]);
    assert.deepStrictEqual(positions(58050, 63900), [0, 37.5, 75]);
});

test("背景折線：依時間連線，填色限於交易時段，沒有昨收時只畫填色與折線", () => {
    const { api, context } = makeRuntime();
    const color = new context.Color("3ddc69");
    const series = { start: 90000, end: 106200, times: [91620, 96480, 102150], points: [8, 12, 9], baseline: null };
    const image = api.drawChart(series, color, 150, 42);
    const [area, line] = image.layers;
    assert.deepStrictEqual(line.segments, [["起點", 15, 40], ["線段", 60, 16.8], ["線段", 112.5, 34.2]]);
    assert.deepStrictEqual(area.segments, [...line.segments, ["線段", 112.5, 42], ["線段", 15, 42], ["封閉"]]);
    assert.deepStrictEqual(image.layers.map((layer) => [layer.color.hex, layer.color.alpha]), [["3ddc69", 0.12], ["3ddc69", 0.5]]);
    assert.equal(strokeLayers(image).length, 1);
    assert.equal(line.width, 1.2);
    const flat = api.drawChart({ start: 86400, end: 172800, times: [86400, 172800], points: [5, 5], baseline: null }, color, 150, 22);
    assert.equal(flat.layers.length, 2);
    assert.deepStrictEqual(flat.layers[1].segments, [["起點", 0, 14.4], ["線段", 150, 14.4]]);
});

test("背景折線：漲跌基準是漲跌色 0.6、線寬 1、3 on／2 off 的虛線，畫在折線之下，並納入縱軸範圍", () => {
    const { api, context } = makeRuntime();
    const color = new context.Color("ff513f");
    const series = { start: 90000, end: 106200, times: [91620, 96480, 102150], points: [8, 12, 9], baseline: 13 };
    const image = api.drawChart(series, color, 150, 42);
    assert.deepStrictEqual(image.layers.map((layer) => [layer.color.hex, layer.color.alpha]),
        [["ff513f", 0.12], ["ff513f", 0.6], ["ff513f", 0.5]]);
    assert.deepStrictEqual(strokeLayers(image).map((layer) => [layer.color.hex, layer.width]), [["ff513f", 1], ["ff513f", 1.2]]);
    const [, guide, line] = image.layers;
    assert.deepStrictEqual(guide.segments.slice(0, 4), [["起點", 0, 16.8], ["線段", 3, 16.8], ["起點", 5, 16.8], ["線段", 8, 16.8]]);
    assert.deepStrictEqual(guide.segments.at(-1), ["線段", 148, 16.8]);
    assert.equal(guide.segments.length, 60);
    assert.deepStrictEqual(line.segments, [["起點", 15, 40], ["線段", 60, 21.44], ["線段", 112.5, 35.36]]);
    const inside = api.drawChart({ ...series, baseline: 9 }, color, 150, 42);
    assert.deepStrictEqual(inside.layers[1].segments[0], ["起點", 0, 34.2]);
    const below = api.drawChart({ ...series, baseline: 4 }, color, 150, 22);
    assert.deepStrictEqual(below.layers[1].segments[0], ["起點", 0, 20]);
    assert.deepStrictEqual(below.layers[2].segments, [["起點", 15, 14.4], ["線段", 60, 8.8], ["線段", 112.5, 13]]);
});

function quoteCells(widget) {
    const grid = widget.children[0];
    // 排除彈性間距後，報價列與分隔線交錯排列。
    return grid.children.filter((child) => child.children)
        .filter((_, index) => index % 2 === 0)
        .flatMap((row) => row.children);
}

// 每格第 1 個子 stack 是代號列，代號列的第 1 個元素是三角形的固定寬度框。
const symbolOf = (cell) => cell.children.find((child) => child.children).children[1].text;

for (const { label, input, quote, series, binance } of binanceCases) {
    test(`Binance 報價對拍：${label}`, () => inUtc(() => {
        const def = core.QUOTE_DEFS.find((item) => item.symbol === "XAU/USD");
        const result = compare([def], input);
        assert.deepStrictEqual(result.data.quotes, [quote]);
        assert.deepStrictEqual(core.chartSeries(def, input), series);
        assert.deepStrictEqual(core.parseBinance(def, input.binance.XAUUSDT), binance ? { quote, series } : null);
    }));
}

for (const [label, options, expected] of nightCases) {
    test(`夜盤折線：${label}`, () => {
        assert.deepStrictEqual(inUtc(() => core.nightChartSeries(TWII_DEF, nightInput(options))), expected);
    });
}

const chartUrl = "https://mis.taifex.com.tw/futures/api/getChartData1M";

test("手機抓取：第一批全部完成後才送近月分 K，分 K 失敗仍保留夜盤報價與其他圖", async () => {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    const runtime = makeRuntime({ responder: async (request) => {
        if (request.url.includes("/VALU.L?")) await wait;
        if (request.url === chartUrl) throw new Error("逾時");
        return fixtureResponder(request);
    } });
    const pending = runtime.api.main(NIGHT_NOW);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(runtime.requests.length, 18);
    assert.equal(runtime.state.active, 1);
    release();
    const { widget, output } = await pending;
    assert.equal(runtime.requests.length, 19);
    assert.equal(runtime.requests.at(-1).url, chartUrl);
    assert.deepStrictEqual(JSON.parse(output).quotes.find((q) => q.symbol === "TWII 夜"), NIGHT_QUOTE);
    const cells = quoteCells(widget);
    assert.equal(cells.find((cell) => symbolOf(cell) === "TWII 夜").backgroundImage, undefined);
    assert.equal(cells.filter((cell) => cell.backgroundImage).length, 11);
});

test("手機抓取：近月代碼空白、非法或清單損壞就略過分 K", async () => {
    for (const list of ["", "{", '{"RtData":{"QuoteList":{}}}', ...["", "TXF!", "TXF\n", null, 123].map((SymbolID) =>
        nightInput({ quote: { SymbolID } }).taifex.TXF)]) {
        const runtime = makeRuntime({ responder: (request) => request.url.endsWith("/getQuoteList") ? list : fixtureResponder(request) });
        const { widget } = await runtime.api.main(NIGHT_NOW);
        assert.equal(runtime.requests.length, 18);
        assert.ok(quoteCells(widget)[0].backgroundImage);
    }
});

test("背景折線：現貨與夜盤依顯示代號選圖，佔位與缺圖不畫", () => {
    const { api } = makeRuntime();
    const charts = { TWII: { start: 86400, end: 172800, times: [90000, 90000], points: [10, 11], baseline: 9 } };
    const cell = (quote, data) => quoteCells(api.createWidget(JSON.stringify([quote]), "large", "", "", DAY_NOW, data))[0];
    assert.ok(cell(SPOT_QUOTE, charts).backgroundImage);
    assert.equal(cell(NIGHT_QUOTE, charts).backgroundImage, undefined);
    const night = { "TWII 夜": charts.TWII };
    assert.ok(cell(NIGHT_QUOTE, night).backgroundImage);
    assert.equal(cell(SPOT_QUOTE, night).backgroundImage, undefined);
    assert.equal(cell({ ...SPOT_QUOTE, price: "--" }, charts).backgroundImage, undefined);
    assert.equal(cell({ ...SPOT_QUOTE, price: "--" }, charts).url, undefined);
    assert.equal(cell(SPOT_QUOTE).backgroundImage, undefined);
});

test("UI 冒煙：small／medium／large 完整 main、欄位、顏色、時間與並行抓取", async () => {
    for (const family of ["small", "medium", "large"]) {
        for (const parameter of family === "small" ? ["", "left", "right"] : [""]) {
            const runtime = makeRuntime({ family, parameter, responder: fixtureResponder });
            const result = await runtime.api.main(NIGHT_NOW);
            assert.equal(runtime.state.completed, 1);
            assert.equal(runtime.state.preview, 0);
            assert.equal(runtime.state.peak, 18, "第一批請求必須同時開始");
            assert.equal(runtime.requests.length, 19);
            assert.equal(runtime.requests.at(-1).url, chartUrl);
            assert.ok(![...runtime.files.values()].includes(nightInput().taifexChart.TXF));
            assert.equal(runtime.state.widget, result.widget);
            assert.equal(result.widget.refreshAfterDate.getTime(), NIGHT_NOW.getTime() + 900000);
            assert.equal(runtime.files.get("/documents/stock-widget/final.json"), result.output);
            assert.deepStrictEqual(Object.keys(JSON.parse(result.output)).sort(), ["quotes", "updatedAt"]);
            assert.ok(runtime.files.has("/documents/stock-widget/yahoo-_TWII.txt"));
            assert.ok(runtime.files.has("/documents/stock-widget/yahoo-TWD_X.txt"));
            assert.ok(runtime.files.has("/documents/stock-widget/yahoo-GC_F.txt"));
            assert.ok(![...runtime.files.values()].includes(winter.input.binance.XAUUSDT));
            assert.deepStrictEqual(JSON.parse(result.output).quotes.find((q) => q.symbol === "XAU/USD"), winter.quote);
            assert.equal(runtime.files.get("/documents/stock-widget/last-success.txt"), NIGHT_NOW.toISOString());
            const shown = runtime.texts.map((element) => element.text);
            assert.ok(shown.includes("更新於 21:00"));
            assert.equal(core.SCRIPT_VERSION, "v17");
            assert.ok(shown.includes(core.SCRIPT_VERSION), "左下角要顯示版本，才分得出手機上跑的是哪一版");
            assert.equal(shown.includes("VALU.L"), family !== "small" || parameter === "left");
            assert.equal(shown.includes("USD/TWD"), family !== "small" || parameter !== "left");
            assert.equal(shown.filter((text) => core.QUOTE_DEFS.some((def) => [def.symbol, def.nightSymbol].includes(text))).length, family === "small" ? 6 : 12);
            assert.equal(shown.includes("+1.00"), family === "large");
            assert.ok(runtime.texts.every((element) => element.lineLimit === 1 && element.minimumScaleFactor === 0.55));
            assert.ok(runtime.texts.some((element) => element.textColor.hex === "3ddc69"));
            if (family !== "small" || parameter !== "left") assert.ok(runtime.texts.some((element) => element.textColor.hex === "ff513f"));
            // 2026-12-13 實機跑版：欄寬寫死 130pt，寬螢幕的 large 右側空一塊、下半部也空著。
            const stacks = [];
            const walk = (node) => { if (node.children) { stacks.push(node); node.children.forEach(walk); } };
            walk(result.widget);
            if (family === "small") assert.ok(stacks.every((stack) => stack.url === undefined));
            const cells = quoteCells(result.widget);
            const quotes = JSON.parse(result.output).quotes;
            assert.equal(cells.length, family === "small" ? 6 : 12);
            for (const cell of cells) {
                const symbol = symbolOf(cell);
                const def = core.QUOTE_DEFS.find((def) => def.symbol === symbol || def.nightSymbol === symbol);
                assert.ok(def, symbol);
                assert.equal(cell.url, family === "small" ? undefined : core.quoteUrl(def), symbol);
                const quote = quotes.find((quote) => quote.symbol === symbol);
                assert.deepStrictEqual(Object.keys(quote).sort(), ["change", "changePct", "direction", "price", "symbol"]);
                const image = cell.backgroundImage;
                assert.ok(image, symbol);
                assert.equal(image.size.width, 150);
                assert.equal(image.size.height, family === "large" ? 42 : 22);
                assert.equal(image.layers.at(-1).segments.length, symbol === def.nightSymbol || def.source === "binance" ? 3 : 4);
                const tone = quote.direction === "up" ? "3ddc69" : "ff513f";
                assert.deepStrictEqual(image.layers.map((layer) => [layer.color.hex, layer.color.alpha]), [[tone, 0.12], [tone, 0.6], [tone, 0.5]], symbol);
                const arrow = quote.direction === "up" ? "▲" : "▼";
                const rows = cell.children.filter((child) => child.children);
                assert.equal(rows.length, 2);
                const [label, prices] = rows;
                // 虛線與漲跌數字同色：逐格比對，不能只靠三角形有顏色就通過。
                const deltas = family === "large" ? [label.children[3], prices.children[3]] : [prices.children[3]];
                assert.deepStrictEqual(deltas.map((text) => text.text), family === "large" ? [quote.changePct, quote.change] : [quote.changePct], symbol);
                for (const text of deltas) assert.equal(text.textColor.hex, image.layers[1].color.hex, `${symbol} ${text.text}`);
                const contents = (row) => row.children.map((child) => child.children ? `框:${child.children.map((item) => item.text).join("")}` : child.text ?? child.spacer);
                // 2026-12-23 v6 實機：第二行被彈性 spacer 推到格底、價格對齊三角形而非代號；桌面版是兩行緊貼、價格對齊代號。
                const symbolSize = family === "large" ? 15 : 9.5;
                const numberSize = family === "large" ? 13 : 8;
                const arrowBox = label.children[0];
                assert.ok(runtime.state.centered.has(label));
                assert.equal(label.spacing, 3);
                assert.equal(arrowBox.size.width, Math.ceil(symbolSize * 0.8));
                assert.equal(arrowBox.size.height, 0);
                assert.equal(arrowBox.children[0].font.size, symbolSize, "三角形與代號同字級");
                assert.equal(prices.children[0].spacer, arrowBox.size.width + label.spacing, "價格要對齊代號的起點");
                assert.equal(label.children[1].font.size, symbolSize);
                // 2026-12-23 使用者要求手機字改粗體、加大；報價格內的字全部用 bold。
                for (const text of [...label.children, ...prices.children].flatMap((child) => child.children || [child]).filter((child) => child.text !== undefined)) {
                    assert.deepStrictEqual(text.font, { size: ["▲", "▼", symbol].includes(text.text) ? symbolSize : numberSize, weight: "bold" }, `${symbol} ${text.text}`);
                }
                if (family === "large") {
                    assert.equal(cell.size.height, 42);
                    assert.deepStrictEqual(cell.children.map((child) => child.children ? "列" : child.spacer), [null, "列", 2, "列", null], "兩行緊貼並在格內垂直置中");
                    assert.deepStrictEqual(contents(label), [`框:${arrow}`, symbol, null, quote.changePct]);
                    assert.deepStrictEqual(contents(prices), [15, quote.price, null, quote.change]);
                } else {
                    assert.deepStrictEqual(cell.children.map((child) => child.children ? "列" : child.spacer), ["列", "列"]);
                    assert.deepStrictEqual(contents(label), [`框:${arrow}`, symbol]);
                    assert.deepStrictEqual(contents(prices), [11, quote.price, null, quote.changePct]);
                }
            }
            // 只有三角形的小框可以寫死寬度；欄與格的寬度一律交給 iOS 平分。
            const isArrowBox = (stack) => stack.children.length === 1 && ["▲", "▼"].includes(stack.children[0].text);
            assert.ok(stacks.every((stack) => !stack.size || stack.size.width === 0 || isArrowBox(stack)), "欄寬不得寫死，要讓 iOS 依 widget 寬度平分");
            const grid = result.widget.children.find((child) => child.children);
            assert.equal(grid.children.some((child) => child.spacer === null), family === "large", "只有 large 用彈性列距撐滿高度");
            if (family === "large") assert.equal(grid.children.at(-1).spacer, null, "large 最後一列後面要有彈性 spacer，底部時間才不會貼著最後一列");
            for (const request of runtime.requests) {
                assert.equal(request.timeoutInterval, 6);
                const spec = request.url === chartUrl ? {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: '{"SymbolID":"TXFJ6-M"}', followRedirects: false,
                } : core.buildRequests().find((spec) => spec.url === request.url);
                assert.equal(request.method, spec.method);
                assert.deepStrictEqual(JSON.parse(JSON.stringify(request.headers)), spec.headers);
                assert.equal(request.body ?? null, spec.body);
                if (spec.followRedirects) assert.equal(request.onRedirect, undefined);
                else assert.equal(request.onRedirect({}), null);
            }
            assert.ok(runtime.timers.every((timer) => timer.invalidated));
        }
    }
});

test("UI 冒煙：日盤 TWII 與其餘 11 格都有報價頁與背景圖", async () => {
    for (const family of ["large", "medium"]) {
        const { api } = makeRuntime({ family, responder: fixtureResponder });
        const { widget } = await api.main(DAY_NOW);
        const cells = quoteCells(widget);
        assert.equal(cells.length, 12);
        assert.ok(cells.every((cell) => cell.url && cell.backgroundImage));
        const twii = cells.find((cell) => symbolOf(cell) === "TWII");
        assert.equal(twii.url, "https://tw.stock.yahoo.com/quote/%5ETWII");
    }
});

test("背景折線：繪圖失敗只略過背景，報價、網址與版面照常顯示", async () => {
    // 實機的 DrawContext 若與文件不符而丟例外，不能讓整片掉進 main 的 catch 變成全部 `--`。
    const runtime = makeRuntime({ family: "large", responder: fixtureResponder });
    runtime.context.DrawContext = class { constructor() { throw new Error("繪圖失敗"); } };
    const { widget, output } = await runtime.api.main(DAY_NOW);
    assert.equal(runtime.state.completed, 1);
    const cells = quoteCells(widget);
    assert.equal(cells.length, 12);
    assert.ok(cells.every((cell) => cell.url && cell.backgroundImage === undefined));
    assert.ok(runtime.texts.some((element) => element.text === "+1.00"));
    assert.equal(JSON.parse(output).quotes.filter((quote) => quote.price === "--").length, 0);
});

test("UI 冒煙：App 手動執行強制 large 預覽，空 output 顯示佔位", async () => {
    const runtime = makeRuntime({ family: "small", parameter: "left", runsInWidget: false, responder: fixtureResponder });
    await runtime.api.main(NIGHT_NOW);
    assert.equal(runtime.state.preview, 1);
    assert.equal(runtime.state.previewFamily, "large");
    assert.ok(runtime.texts.some((element) => element.text === "+1.00"), "預覽要用 large 版面（含漲跌值）");
    assert.ok(runtime.texts.some((element) => element.text === "USD/TWD"));
    const empty = makeRuntime();
    empty.api.createWidget("", "medium", "", "", NIGHT_NOW);
    assert.equal(empty.texts.filter((element) => element.text === "--").length, 24);
    assert.ok(empty.texts.some((element) => element.text === "更新於 --:--"));
    const broken = makeRuntime();
    broken.api.createWidget("{bad", "medium", "", "", NIGHT_NOW);
    assert.ok(broken.texts.some((element) => element.text.startsWith("解析失敗：")));
    assert.ok(broken.texts.some((element) => element.text === "{bad"));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(core.displayData("{}"))), { quotes: [], updatedAt: "" });
});

test("快取 IO：讀舊 Yahoo 快取後才抓取；壞 live 仍遵守 bash 字面閘", async () => {
    const old = yahooPayload(134.23, 134.46);
    const files = new Map([["/documents/stock-widget/yahoo-VALU.L.txt", old]]);
    const broken = '{"regularMarketPrice":not-json}';
    const runtime = makeRuntime({ files, responder: (request) => request.url.includes("/VALU.L?") ? broken : "html error" });
    const result = await runtime.api.main(NIGHT_NOW);
    assert.equal(JSON.parse(result.output).quotes[0].price, "134.23");
    assert.equal(files.get("/documents/stock-widget/yahoo-VALU.L.txt"), broken);
    assert.equal(files.has("/documents/stock-widget/last-success.txt"), false);
    assert.ok(runtime.events.findIndex(([type]) => type === "read") < runtime.events.findIndex(([type]) => type === "request"));
    assert.equal([...files.keys()].some((path) => /kraken|twse|taifex/.test(path)), false);
    assert.equal(runtime.state.completed, 1);
    assert.equal(core.shouldCacheYahoo(broken), true);
    assert.equal(core.isYahooPayloadUsable(broken), false);
});

test("快取 IO：全失敗不改 final.json 與成功時間，個別請求 throw 不阻斷其他請求", async () => {
    const raw = JSON.stringify({ updatedAt: "10/02 21:00:00", quotes: [SPOT_QUOTE] });
    const iso = "2026-10-02T13:00:00.000Z";
    const files = new Map([["/documents/stock-widget/final.json", raw], ["/documents/stock-widget/last-success.txt", iso]]);
    const runtime = makeRuntime({ files, responder: () => { throw new Error("網路失敗"); } });
    const result = await runtime.api.main(DAY_NOW);
    assert.equal(result.output, raw);
    assert.equal(files.get("/documents/stock-widget/final.json"), raw);
    assert.equal(files.get("/documents/stock-widget/last-success.txt"), iso);
    assert.equal(runtime.events.filter(([type]) => type === "write").length, 0);
    const partial = makeRuntime({ responder: (request) => request.url.includes("/VALU.L?") ? yahooPayload(189.92, 187.42) : Promise.reject(new Error("失敗")) });
    const updated = await partial.api.main(NIGHT_NOW);
    assert.equal(JSON.parse(updated.output).quotes[0].price, "189.92");
    assert.equal(partial.state.completed, 1);
});

test("Request：HTTP 錯誤安全失敗，6 秒總等待超時後不得晚寫快取", async () => {
    const late = [];
    const runtime = makeRuntime({ manualTimers: true, responder: () => new Promise((resolve) => late.push(resolve)) });
    const pending = runtime.api.main(NIGHT_NOW);
    assert.equal(runtime.timers.length, 18);
    for (const record of runtime.timers) record.callback();
    const result = await pending;
    assert.equal(result.writeFinal, false);
    assert.equal(runtime.files.size, 0);
    for (const resolve of late) resolve(yahooPayload(100, 99));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(runtime.files.size, 0, "超時後收到的回應不得回寫快取");
    const spec = core.buildRequests()[0];
    // HTTP status 的檢查使用官方文件的 response.statusCode。
    const failed = makeRuntime({ responder: () => yahooPayload(100, 99) });
    failed.context.Request = class {
        constructor() { this.response = { statusCode: 429 }; }
        async loadString() { return yahooPayload(100, 99); }
    };
    assert.equal(await failed.api.fetchRequest(spec), "");
});

test("Scriptable 檔尾入口會跑完整 main，Node 載入不讀 Scriptable 全域", async () => {
    const runtime = makeRuntime({ responder: fixtureResponder });
    const completion = new Promise((resolve) => { runtime.context.Script.complete = resolve; });
    vm.runInContext(script, vm.createContext({ ...runtime.context, module: { exports: {} } }));
    await completion;
    assert.equal(runtime.widgets.length, 1);
    assert.ok(runtime.files.has("/documents/stock-widget/final.json"));
    assert.equal(core.successTime("2026-10-02T23:59:00Z"), "07:59");
});

const loaderSource = readFileSync(new URL("./loader.js", import.meta.url), "utf8");
const LOADER_API = ["ListWidget", "Color", "Font", "LinearGradient", "Point", "Size", "DrawContext", "Path", "Request", "FileManager", "Timer", "Script", "config", "args"];
const LOADER_CACHE = "/documents/stock-widget/stock-widget-source.js";
const hasBackground = (node) => Boolean(node?.backgroundImage) || (node?.children || []).some(hasBackground);

// 以 loader.js 跑完整 widget：GitHub 原始檔回 source（Error 代表下載失敗），其他請求走 fixture。
// asGlobals 為 false 時，Scriptable 物件只以外層函式的參數提供、不在全域，模擬 Scriptable 不把它們放在全域的情況。
async function runThroughLoader({ source = script, files, asGlobals = true } = {}) {
    const runtime = makeRuntime({ family: "small", parameter: "left", files, responder: (request) => {
        if (!request.url.startsWith("https://raw.githubusercontent.com/")) return fixtureResponder(request);
        if (source instanceof Error) throw source;
        return source;
    } });
    let completions = 0;
    let submissions = 0;
    let settle;
    const completion = new Promise((resolve) => { settle = resolve; });
    const setWidget = runtime.context.Script.setWidget;
    runtime.context.Script.setWidget = (widget) => { submissions += 1; setWidget(widget); };
    runtime.context.Script.complete = () => { completions += 1; settle(); };
    if (asGlobals) {
        vm.runInContext(loaderSource, vm.createContext({ ...runtime.context }));
    } else {
        const wrapper = vm.runInContext(`(function (${LOADER_API.join(", ")}) {\n${loaderSource}\n})`, vm.createContext({}));
        wrapper(...LOADER_API.map((name) => runtime.context[name]));
    }
    await Promise.race([completion, new Promise((resolve) => setTimeout(resolve, 3000))]);
    // 多等一下，確認不會再結束第二次。
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { runtime, completions, submissions, shown: runtime.texts.map((element) => element.text) };
}

test("經 loader.js 載入：下載真正的 stock-widget.js、存檔，完整跑一次 main 並讀得到 widget 參數", async () => {
    for (const asGlobals of [true, false]) {
        const { runtime, completions, submissions, shown } = await runThroughLoader({ asGlobals });
        const label = asGlobals ? "全域" : "非全域";
        assert.equal(completions, 1, label);
        assert.equal(submissions, 1, label);
        assert.equal(runtime.state.widget, runtime.widgets[0], label);
        assert.equal(runtime.widgets.length, 1, label);
        assert.equal(runtime.requests.length, 20, label);
        assert.ok(runtime.requests[0].url.startsWith("https://raw.githubusercontent.com/"), label);
        assert.equal(runtime.files.get(LOADER_CACHE), script, label);
        assert.ok(shown.includes("VALU.L"), `${label}：small 參數 left 要顯示左欄`);
        assert.ok(!shown.includes("TWII"), label);
        assert.ok(shown.includes(core.SCRIPT_VERSION), label);
        assert.ok(hasBackground(runtime.widgets[0]), `${label}：背景走勢要畫得出來`);
    }
});

test("經 loader.js 載入：下載失敗或拿到截斷的檔，改跑上次下載的版本且不覆寫", async () => {
    const lines = script.split("\n");
    const truncated = lines.slice(0, lines.indexOf('if (typeof ListWidget !== "undefined") {')).join("\n");
    for (const [label, source] of [["離線", new Error("offline")], ["截斷", truncated]]) {
        const files = new Map([[LOADER_CACHE, script]]);
        const { runtime, completions, submissions, shown } = await runThroughLoader({ source, files });
        assert.equal(completions, 1, label);
        assert.equal(submissions, 1, label);
        assert.equal(runtime.files.get(LOADER_CACHE), script, label);
        assert.ok(shown.includes("VALU.L"), label);
    }
});
