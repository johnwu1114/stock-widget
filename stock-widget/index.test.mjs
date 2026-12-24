import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binanceCases, winter } from "./binance-cases.mjs";
import { inUtc, nightCases, nightInput } from "./night-chart-cases.mjs";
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

const helpers = source.match(/const PYTHON_QUOTE_HELPERS = `([\s\S]*?)`\.trim\(\);/)[1];
const pythonScript = pythonScriptMatch[1].replace("${PYTHON_QUOTE_HELPERS}", () => helpers).replaceAll("\\\\", "\\");
const chartScriptMatch = source.match(
    /const PYTHON_CHART_SCRIPT = `([\s\S]*?)`\.trim\(\);/,
);
assert.ok(chartScriptMatch, "必須能從 index.jsx 抽出 PYTHON_CHART_SCRIPT");
const chartScript = chartScriptMatch[1].replace("${PYTHON_QUOTE_HELPERS}", () => helpers).replaceAll("\\\\", "\\");

const helperMatch = source.match(
    /export const command = liveCommand;\n\n([\s\S]*?)\n\nconst renderChart = /,
);
assert.ok(helperMatch, "必須能抽出 render 的純函式");
const { quoteUrl, shellQuote, splitOutput, chartGeometry, BASELINE_STYLE } = vm.runInNewContext(
    `${helperMatch[1]}\n({ quoteUrl, shellQuote, splitOutput, chartGeometry, BASELINE_STYLE })`,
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
    const charts = { TWII: { start: 86400, end: 172800, times: [90000, 90000], points: [1, 2], baseline: 0 } };
    const chartLine = JSON.stringify({ charts });
    const split = (output) => structuredClone(splitOutput(output));
    assert.deepEqual(split(quoteJson), { quoteJson, charts: {} });
    assert.deepEqual(split(`${quoteJson}\n${chartLine}\n`), { quoteJson, charts });
    assert.deepEqual(split(`${quoteJson}\n{"charts": {`), { quoteJson, charts: {} });
    assert.deepEqual(split(""), { quoteJson: "", charts: {} });
    assert.deepEqual(split(`[\n]\n${chartLine}`), { quoteJson: "[\n]", charts });
    assert.throws(() => JSON.parse(split(`損壞\n${chartLine}`).quoteJson), SyntaxError);
});

test("SVG 依時間連線，填色限於交易時段，平盤置中，昨收缺值時不畫虛線", () => {
    const geometry = (series) => structuredClone(chartGeometry(series));
    const series = { start: 90000, end: 106200, times: [91620, 96480, 102150], points: [8, 12, 9], baseline: null };
    assert.deepEqual(geometry(series), {
        line: "15,40 60,16.8 112.5,34.2",
        area: "15,40 60,16.8 112.5,34.2 112.5,42 15,42",
        baselineY: null,
    });
    const flat = { start: 86400, end: 172800, times: [86400, 172800], points: [5, 5], baseline: null };
    assert.deepEqual(geometry(flat).line.split(" ").map((pair) => pair.split(",").map(Number)),
        [[0, 16.8 + 11.6], [150, 16.8 + 11.6]]);
    assert.equal(geometry(undefined), null);
    assert.equal(geometry({ ...flat, times: [90000], points: [5] }), null);
    assert.equal(geometry({ ...flat, points: [1, null] }), null);
    assert.equal(geometry({ ...flat, times: [90000] }), null);
    assert.equal(geometry({ ...flat, times: [90000, null] }), null);
    assert.equal(geometry({ ...flat, start: null }), null);
    for (const end of [undefined, null, "172800", Infinity, NaN, flat.start, flat.start - 1]) {
        assert.equal(geometry({ ...flat, end }), null, String(end));
    }
});

test("SVG 漲跌基準線是漲跌色 0.6、線寬 1、3 on／2 off 的虛線，納入縱軸範圍，沒有基準時不畫", () => {
    const geometry = (series) => structuredClone(chartGeometry(series));
    const series = { start: 90000, end: 106200, times: [91620, 96480, 102150], points: [8, 12, 9], baseline: 13 };
    assert.deepEqual(geometry(series), {
        line: "15,40 60,21.44 112.5,35.36",
        area: "15,40 60,21.44 112.5,35.36 112.5,42 15,42",
        baselineY: 16.8,
    });
    assert.equal(geometry({ ...series, baseline: 4 }).baselineY, 40);
    assert.equal(geometry({ ...series, baseline: 9 }).baselineY, 34.2);
    for (const baseline of [null, undefined, "13", Infinity]) {
        assert.equal(geometry({ ...series, baseline }).baselineY, null, String(baseline));
    }
    assert.deepEqual(structuredClone(BASELINE_STYLE), {
        stroke: "currentColor", strokeOpacity: "0.6", strokeWidth: "1", strokeDasharray: "3 2", vectorEffect: "non-scaling-stroke",
    });
    // renderChart 是 JSX，Node 不能執行：檢查原始碼只剩一條 <line>，樣式整組取自 BASELINE_STYLE 且不被覆寫。
    const renderSource = source.match(/\nconst renderChart = [\s\S]*?\n};\n/)[0];
    assert.equal(renderSource.match(/<line\b/g).length, 1);
    assert.match(renderSource, /baselineY !== null && <line x1="0" x2="150" y1=\{baselineY\} y2=\{baselineY\} \{\.\.\.BASELINE_STYLE\} \/>/);
    const order = ["<polygon", "<line", "<polyline"].map((tag) => renderSource.indexOf(tag));
    // currentColor 取自 svg 的漲跌 class，要與漲跌數字用同一個 direction 與同一組 CSS 顏色。
    assert.match(renderSource, /<svg className=\{`quote-chart \$\{direction\}`\}/);
    const quoteSource = source.match(/\nconst renderQuote = [\s\S]*?\n};\n/)[0];
    assert.match(quoteSource, /\{renderChart\(series, quote\.direction\)\}/);
    assert.match(quoteSource, /className=\{`change pct \$\{quote\.direction\}`\}/);
    assert.match(source, /\n\.up \{\n  color: #3ddc69;\n\}\n/);
    assert.match(source, /\n\.down \{\n  color: #ff513f;\n\}\n/);
    assert.doesNotMatch(source.match(/\n\.quote-chart \{[^}]*\}/)[0], /color/);
    assert.ok(order[0] !== -1 && order[0] < order[1] && order[1] < order[2], String(order));
});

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

function runCharts({ yahoo = {}, yahooCache = {}, binance = {}, taifex = {}, taifexChart = {} }, defs = iphone.QUOTE_DEFS, extraEnv = {}) {
    const { yahoo: codes = [], binance: binanceCodes = [] } = iphone.sourceCodes(defs);
    const env = {
        ...process.env,
        ...extraEnv,
        QUOTE_DEFS_JSON: JSON.stringify(defs),
        YAHOO_CODES_JSON: JSON.stringify(codes),
        BINANCE_CODES_JSON: JSON.stringify(binanceCodes),
    };
    binanceCodes.forEach((code, index) => { env[`BINANCE_JSON_${index}`] = binance[code] || ""; });
    codes.forEach((code, index) => {
        env[`YAHOO_JSON_${index}`] = yahoo[code] || "";
        env[`YAHOO_JSON_CACHE_${index}`] = yahooCache[code] || "";
    });
    for (const { nightFutures: cid } of defs) {
        if (!cid) continue;
        env[`TAIFEX_NIGHT_${cid}`] = taifex[cid] || "";
        env[`TAIFEX_CHART_${cid}`] = taifexChart[cid] || "";
    }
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
        "VALU.L": { start: 86400, end: 172800, times: [90000, 90600, 90600], points: [98, 99.5, 100], baseline: 97 },
        "USSC.L": { start: 86400, end: 172800, times: [90000, 90000], points: [11, 12], baseline: null },
    });
});

test("折線缺少時段時以最後有效 K 棒決定 UTC 日，成對過濾並限制最新價時間", () => {
    const yahoo = {
        "VALU.L": yahooPayload(15, 9, [8, 10, 11, null, 12, 13, "Infinity", 14],
            [86399, 86400, null, 87000, "Infinity", 90000, 172800], 91000),
        "USSC.L": yahooPayload(15, 9, [12], [90000], 89000),
        AVDV: yahooPayload(15, 9, [12], [90000], 180000),
        AVES: yahooPayload(15, 9, [12], [90000], "NaN"),
        "VT": yahooPayload(15, 9, [12], []),
        "^GSPC": yahooPayload(15, 9, [null, 12], [90000, null]),
        "GC=F": yahooPayload("Infinity", 9, [12]),
    };
    const charts = runCharts({ yahoo });
    assert.deepEqual(charts, {
        "VALU.L": { start: 86400, end: 172800, times: [86400, 90000, 91000], points: [10, 13, 15], baseline: 9 },
        "USSC.L": { start: 86400, end: 172800, times: [90000, 90000], points: [12, 15], baseline: 9 },
        AVDV: { start: 86400, end: 172800, times: [90000, 172800], points: [12, 15], baseline: 9 },
        AVES: { start: 86400, end: 172800, times: [90000, 90000], points: [12, 15], baseline: 9 },
    });
    for (const def of iphone.QUOTE_DEFS) {
        assert.deepEqual(charts[def.symbol] ?? null, iphone.chartSeries(def, { yahoo }), def.symbol);
    }
});

test("折線在最新價無效或 JSON 損壞時改讀快取，沒有可用資料就略過", () => {
    const yahoo = { AVES: "{", AVDV: yahooPayload("Infinity", 20, [21]), "VT": "429" };
    const yahooCache = { AVES: yahooPayload(12, 10, [11]), AVDV: yahooPayload(32, 30, [31]) };
    assert.deepEqual(runCharts({ yahoo, yahooCache }), {
        AVES: { start: 86400, end: 172800, times: [90000, 90000], points: [11, 12], baseline: 10 },
        AVDV: { start: 86400, end: 172800, times: [90000, 90000], points: [31, 32], baseline: 30 },
    });
    assert.deepEqual(runCharts({ yahoo }), {});
});

test("折線依資料所屬時段畫滿前一晚，盤中依時間比例留白，午休前後合併", () => {
    const session = {
        tradingPeriods: [[{ start: 52200, end: 75600 }]],
        currentTradingPeriod: { regular: { start: 138600, end: 162000 } },
    };
    const morning = { start: "90000", end: 96000 };
    const afternoon = { start: 99000, end: "106200" };
    const invalid = [null, { end: 120000 }, { start: 1, end: 1 }, { start: 2, end: 1 },
        { start: "錯誤", end: 120000 }, { start: 1, end: "Infinity" }];
    const split = (tradingPeriods) => yahooPayload(15, "0", [8, 10, 11, 12, 13, null],
        [89999, 90000, 106201, 96000, 99000, 120000], 110000, { tradingPeriods });
    const yahoo = {
        AVDV: yahooPayload(15, 9, [10, 12], [52200, 75600], 80000, session),
        AVES: yahooPayload(15, 9, [10, 12], [52200, 58050], 63900, session),
        "VALU.L": split([afternoon, morning]),
        "USSC.L": split([[afternoon, morning]]),
        "VT": split([[afternoon], morning, ...invalid]),
        "GC=F": emptyQuotePayload(4500, 4490),
    };
    const charts = runCharts({ yahoo });
    const positions = (series) => chartGeometry(series).line.split(" ").map((pair) => Number(pair.split(",")[0]));
    assert.deepEqual(positions(charts.AVDV), [0, 150, 150]);
    assert.deepEqual(positions(charts.AVES), [0, 37.5, 75]);
    for (const symbol of ["VALU.L", "USSC.L", "VT"]) {
        assert.deepEqual(charts[symbol], {
            start: 90000, end: 106200, times: [90000, 96000, 99000, 106200], points: [10, 12, 13, 15], baseline: 0,
        }, symbol);
    }
    assert.equal(charts["XAU/USD"], undefined);
    for (const def of iphone.QUOTE_DEFS) {
        assert.deepEqual(charts[def.symbol] ?? null, iphone.chartSeries(def, { yahoo }), def.symbol);
    }
});

test("折線時段無效或未涵蓋最後有效 K 棒時退回 UTC 日", () => {
    const period = { start: 89000, end: 91000 };
    const cases = [undefined, [], period, [[[period]]], [{ start: false, end: 91000 }],
        [{ start: 90001, end: 91000 }], [{ start: 89000, end: 89999 }]];
    const defs = iphone.QUOTE_DEFS.slice(0, cases.length);
    const yahoo = Object.fromEntries(defs.map((def, i) => [
        def.source === "yahoo" ? def.code : def.fallback.code,
        yahooPayload(15, "NaN", [12], [90000], 180000, { tradingPeriods: cases[i] }),
    ]));
    const charts = runCharts({ yahoo }, defs);
    for (const def of defs) {
        assert.deepEqual(charts[def.symbol], {
            start: 86400, end: 172800, times: [90000, 172800], points: [12, 15], baseline: null,
        }, def.symbol);
        assert.deepEqual(charts[def.symbol], iphone.chartSeries(def, { yahoo }), def.symbol);
    }
});

for (const { label, input, quote, series } of binanceCases) {
    test(`Binance 折線對拍：${label}`, () => inUtc(() => {
        const def = iphone.QUOTE_DEFS.find((item) => item.symbol === quote.symbol);
        const charts = runCharts(input, [def]);
        assert.deepEqual(charts[def.symbol] ?? null, series);
        assert.deepEqual(charts[def.symbol] ?? null, iphone.chartSeries(def, input));
    }));
}

for (const [label, options, expected] of nightCases) {
    test(`夜盤折線對拍：${label}`, () => {
        const input = { ...nightInput(options), yahoo: { "^TWII": yahooPayload(102, 100, [101]) } };
        const def = iphone.QUOTE_DEFS.find((item) => item.nightSymbol);
        const [charts, mobile] = inUtc(() => [runCharts(input), iphone.nightChartSeries(def, input)]);
        assert.deepEqual(charts.TWII.points, [101, 102]);
        assert.deepEqual(charts[def.nightSymbol] ?? null, expected);
        assert.deepEqual(charts[def.nightSymbol] ?? null, mobile);
    });
}

test("夜盤折線紀錄：只記開始失敗、原因改變與恢復，最多留 200 行", () => {
    const dir = mkdtempSync(join(tmpdir(), "night-log-"));
    const logPath = join(dir, "night-chart.log");
    const ok = nightInput();
    const rejected = { ...ok, taifexChart: { TXF: '{"RtCode":"1","RtData":{}}' } };
    const unfetched = { ...ok, taifexChart: { TXF: "" } };
    const at = (minute, extra = {}) => ({ NIGHT_CHART_LOG: logPath, TAIPEI_NOW: `2026-10-02T21:${minute}:00+08:00`, ...extra });
    const lines = () => readFileSync(logPath, "utf8").split("\n").slice(0, -1);
    try {
        assert.ok(runCharts(ok, undefined, at("00"))["TWII 夜"]);
        assert.throws(() => readFileSync(logPath), { code: "ENOENT" });
        for (const [input, minute, extra] of [
            [rejected, "05"], [rejected, "10"], [ok, "15"], [ok, "20"],
            [unfetched, "25", { TAIFEX_CHART_STATUS_TXF: "curl=28 http=000" }],
            [unfetched, "30", { TAIFEX_CHART_STATUS_TXF: "curl=28 http=000" }],
        ]) runCharts(input, undefined, at(minute, extra));
        assert.deepEqual(lines(), [
            "2026-10-02 21:05:00 TXF 失敗 RtCode=1",
            "2026-10-02 21:15:00 TXF 正常",
            "2026-10-02 21:25:00 TXF 失敗 curl=28 http=000",
        ]);
        // 別的代號與格式不符的行不影響 TXF 的上一個狀態；超過 200 行從最舊的刪。
        const filler = Array.from({ length: 199 }, (_, i) => `2026-10-01 00:00:00 MTX 失敗 ${i}`);
        writeFileSync(logPath, ["2026-10-01 00:00:00 TXF 正常", ...filler, "壞行"].join("\n") + "\n");
        runCharts(ok, undefined, at("35"));
        assert.equal(lines().length, 201);
        runCharts(rejected, undefined, at("40"));
        assert.deepEqual(lines().slice(0, 1), [filler[1]]);
        assert.deepEqual(lines().slice(-2), ["壞行", "2026-10-02 21:40:00 TXF 失敗 RtCode=1"]);
        assert.equal(lines().length, 200);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("夜盤折線紀錄：錯誤回應沒有 RtData、原因含換行、舊紀錄不是 UTF-8 都照樣記成一行", () => {
    const dir = mkdtempSync(join(tmpdir(), "night-log-"));
    const logPath = join(dir, "night-chart.log");
    const ok = nightInput();
    const at = (minute) => ({ NIGHT_CHART_LOG: logPath, TAIPEI_NOW: `2026-10-02T21:${minute}:00+08:00` });
    try {
        writeFileSync(logPath, Buffer.from([0xff, 0xfe, 0x0a]));
        runCharts({ ...ok, taifexChart: { TXF: '{"RtCode":"1","RtMsg":"busy"}' } }, undefined, at("05"));
        runCharts({ ...ok, taifexChart: { TXF: '{"RtCode":"2\\nX\\u2028Y","RtData":{}}' } }, undefined, at("10"));
        runCharts({ ...ok, taifexChart: { TXF: '{"RtCode":"2\\nX\\u2028Y","RtData":{}}' } }, undefined, at("15"));
        assert.deepEqual(readFileSync(logPath, "utf8").split("\n").slice(1), [
            "2026-10-02 21:05:00 TXF 失敗 RtCode=1 busy",
            "2026-10-02 21:10:00 TXF 失敗 RtCode=2 X Y",
            "",
        ]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("夜盤折線紀錄：寫不進去時所有折線照常輸出", () => {
    const dir = mkdtempSync(join(tmpdir(), "night-log-"));
    try {
        const input = { ...nightInput({ code: "1" }), yahoo: { "^TWII": yahooPayload(102, 100, [101]) } };
        const charts = runCharts(input, undefined, { NIGHT_CHART_LOG: dir });
        assert.deepEqual(charts.TWII.points, [101, 102]);
        const fine = runCharts({ ...input, taifexChart: nightInput().taifexChart }, undefined, { NIGHT_CHART_LOG: dir });
        assert.ok(fine["TWII 夜"] && fine.TWII);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("桌面選圖：實際顯示的代號決定現貨或夜盤，缺圖時不混用", () => {
    // 執行 renderQuote 在 JSX 前的選圖邏輯。
    const body = source.match(/const renderQuote = \(quote, charts\) => \{([\s\S]*?)\n    return \(/)[1];
    const select = vm.runInNewContext(`(quote, charts) => { ${body}\n return series; }`, { QUOTE_DEFS: iphone.QUOTE_DEFS, quoteUrl });
    const charts = { TWII: "現貨", "TWII 夜": "期貨" };
    assert.equal(select({ symbol: "TWII", price: "100" }, charts), "現貨");
    assert.equal(select({ symbol: "TWII 夜", price: "105" }, charts), "期貨");
    assert.ok(!select({ symbol: "TWII 夜", price: "105" }, { TWII: "現貨" }));
    assert.ok(!select({ symbol: "TWII 夜", price: "--" }, charts));
    assert.match(source, /\{renderChart\(series, quote\.direction\)\}/);
});

function bashCommand() {
    const setup = source.slice(source.indexOf("const COLUMN_SIZE"), source.indexOf("export const command"));
    return vm.runInNewContext(setup + "\nliveScript");
}

test("Bash：Binance 分 K 傳給兩段 Python，只快取 Yahoo 與 final.json", () => {
    const home = mkdtempSync(join(tmpdir(), "binance-"));
    const mock = `
curl() {
    case "$*" in
        *fapi.binance.com*)
            printf '%s\\n' "$@" > "$HOME/binance-request"
            printf '%s' "$KLINES" ;;
        *query1.finance*) printf '%s' "$YAHOO" ;;
        *) return 1 ;;
    esac
}
`;
    try {
        const result = spawnSync("/bin/bash", [], {
            input: mock + bashCommand(), encoding: "utf8",
            env: { ...process.env, HOME: home, KLINES: winter.input.binance.XAUUSDT, YAHOO: winter.input.yahoo["GC=F"] },
        });
        assert.equal(result.status, 0, result.stderr);
        const { quoteJson, charts } = splitOutput(result.stdout);
        const quotes = JSON.parse(quoteJson).quotes;
        assert.deepEqual(readFileSync(join(home, "binance-request"), "utf8").trim().split("\n"), [
            "-sf", "--connect-timeout", "3", "--max-time", "6",
            "https://fapi.binance.com/fapi/v1/klines?symbol=XAUUSDT&interval=5m&limit=320",
        ]);
        assert.deepEqual(quotes.find((q) => q.symbol === "XAU/USD"), winter.quote);
        assert.deepEqual(structuredClone(charts["XAU/USD"]), winter.series);
        const cache = join(home, "Library/Caches/uebersicht-stock-widget");
        assert.equal(readFileSync(join(cache, "yahoo-GC_F.txt"), "utf8"), winter.input.yahoo["GC=F"]);
        assert.equal(readdirSync(cache).length, 13);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("Bash：只用合法近月代碼抓分 K，抽不到或抓取失敗仍印報價與現貨折線", () => {
    const command = bashCommand();
    assert.match(command, /^set -euo pipefail/);
    assert.doesNotMatch(command, /\bhead\b/);
    const mock = `
curl() {
    case "$*" in
        *getQuoteList) printf '%s' "$LIST" ;;
        *getChartData1M)
            printf '%s\\n' "$@" > "$HOME/request"
            printf '%s\\n%s' "$CHART" "$HTTP"
            return "$STATUS" ;;
        *query1.finance*) printf '%s' "$YAHOO" ;;
        *) return 1 ;;
    esac
}
`;
    const sample = nightInput();
    const failed = (reason) => [`2026-10-02 21:00:00 TXF 失敗 ${reason}`];
    // 排版過、結尾帶換行的回應，用來確認拆 HTTP 碼時只切最後一行。
    const multiline = JSON.stringify(JSON.parse(sample.taifexChart.TXF), null, 2) + "\n";
    for (const [list, requested, status, http, log, chart = sample.taifexChart.TXF] of [
        [sample.taifex.TXF, true, 0, "200", null],
        [sample.taifex.TXF, true, 0, "200", null, multiline],
        [sample.taifex.TXF, true, 28, "000", failed("curl=28 http=000")],
        [sample.taifex.TXF, true, 28, "200", failed("curl=28 http=200")],
        [sample.taifex.TXF, true, 0, "503", failed("curl=0 http=503")],
        ['{"RtData":{"QuoteList":[{"SymbolID":"TXF-P"}]}}', false, 0, "200", failed("例外 StopIteration")],
        [nightInput({ quote: { SymbolID: "TXF;!" } }).taifex.TXF, false, 0, "200", failed("近月代碼不合法")],
        [nightInput({ quote: { SymbolID: "" } }).taifex.TXF, false, 0, "200", failed("近月代碼不合法")],
        ["   ", false, 0, "200", null], ["{", false, 0, "200", failed("例外 JSONDecodeError")],
    ]) {
        const home = mkdtempSync(join(tmpdir(), "twii-"));
        try {
            const result = spawnSync("/bin/bash", [], {
                input: mock + command, encoding: "utf8",
                env: { ...process.env, HOME: home, LIST: list, CHART: chart, STATUS: String(status), HTTP: http,
                    YAHOO: yahooPayload(102, 100, [101]), TAIPEI_NOW: "2026-10-02T21:00:00+08:00" },
            });
            assert.equal(result.status, 0, result.stderr);
            const { quoteJson, charts } = splitOutput(result.stdout);
            const quotes = JSON.parse(quoteJson).quotes;
            assert.equal(quotes.length, 12);
            assert.equal(quotes[0].price, "102.00");
            assert.deepEqual([...charts.TWII.points], [101, 102]);
            assert.equal(Boolean(charts["TWII 夜"]), requested && status === 0 && http === "200");
            const logPath = join(home, "Library/Caches/uebersicht-stock-widget/night-chart.log");
            if (log) assert.deepEqual(readFileSync(logPath, "utf8").split("\n"), [...log, ""]);
            else assert.throws(() => readFileSync(logPath), { code: "ENOENT" });
            const request = join(home, "request");
            if (requested) {
                assert.ok(quotes.some((q) => q.symbol === "TWII 夜" && q.price === "49,346"));
                assert.deepEqual(readFileSync(request, "utf8").trim().split("\n"), [
                    "-s", "--connect-timeout", "3", "--max-time", "6", "-w", "\\n%{http_code}",
                    "-H", "Content-Type: application/json",
                    "-d", '{"SymbolID":"TXFJ6-M"}', "https://mis.taifex.com.tw/futures/api/getChartData1M",
                ]);
            } else {
                assert.throws(() => readFileSync(request), { code: "ENOENT" });
            }
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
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
    assert.deepEqual(charts.TWII, { start: 86400, end: 172800, times: [90000, 90000], points: [101, 102], baseline: 100 });
    assert.deepEqual(charts["BTC/USD"], { start: 86400, end: 172800, times: [90000, 90000], points: [21, 22], baseline: 20 });
    for (const series of Object.values(charts)) {
        assert.deepEqual(Object.keys(series), ["start", "end", "times", "points", "baseline"]);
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

test("AGENTS.md 不超過 Codex 預設的載入預算", () => {
    // Codex 的 project_doc_max_bytes 預設 32,768 bytes，超過時檔尾會被靜默截掉（codex-cli 0.179.0 實測）。
    const size = readFileSync(new URL("../AGENTS.md", import.meta.url)).length;
    assert.ok(
        size <= 32768,
        `AGENTS.md 有 ${size} bytes，超過 32,768：先把改版經過搬到 docs/history.md，現行規則留在 AGENTS.md`,
    );
});
