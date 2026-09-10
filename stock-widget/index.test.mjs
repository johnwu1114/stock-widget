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

const yahooPayload = (price, closes) =>
    JSON.stringify({
        chart: {
            result: [
                {
                    meta: { symbol: "VWRA.L", regularMarketPrice: price, currency: "USD" },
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
            COINBASE_CODES_JSON: JSON.stringify([]),
            TWSE_STOCKS: "",
            TWSE_INDEX: "",
            LIVE_PLACEHOLDER_JSON: '{"updatedAt": "", "quotes": []}',
            FINAL_CACHE_PATH: "",
            FINAL_CACHE_JSON: "",
            ...env,
        },
        encoding: "utf8",
    });

test("coinbase previous-day date is derived in UTC, not local time", () => {
    const prevDateMatch = source.match(/COINBASE_PREV_DATE=\$\(python3 -c "([^"]+)"\)/);
    assert.ok(prevDateMatch, "Failed to locate COINBASE_PREV_DATE in index.jsx");

    const result = spawnSync("python3", ["-c", prevDateMatch[1]], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);

    // Taiwan is UTC+8, so between local 00:00 and 08:00 the local "yesterday" is
    // still today in UTC — Coinbase then returns roughly the current price and
    // every crypto quote shows +0.00%.
    const expected = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    assert.equal(result.stdout.trim(), expected);
});

test("coinbase parser derives change from the previous-day spot price", () => {
    const spot = (amount) => JSON.stringify({ data: { amount, base: "BTC", currency: "USD" } });
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "BTC/USD", source: "coinbase", code: "BTC-USD", priceDigits: 0, changeDigits: 0 },
        ]),
        YAHOO_CODES_JSON: JSON.stringify([]),
        COINBASE_CODES_JSON: JSON.stringify(["BTC-USD"]),
        COINBASE_CURRENT_0: spot("63769.595"),
        COINBASE_PREV_0: spot("62764.205"),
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
        YAHOO_JSON_0: yahooPayload(189.92, [185.1, 186.4, 187.42, 189.92]),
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

test("yahoo parser skips null closes when picking the previous close", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "VWRA.L", source: "yahoo", code: "VWRA.L" },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["VWRA.L"]),
        YAHOO_JSON_0: yahooPayload(189.92, [185.1, null, 187.42, null, 189.92]),
        YAHOO_JSON_CACHE_0: "",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).quotes[0], {
        symbol: "VWRA.L",
        price: "189.92",
        change: "+2.50",
        changePct: "+1.33%",
        direction: "up",
    });
});

test("yahoo parser falls back to the cached payload when the live fetch fails", () => {
    const result = runNormalizer({
        QUOTE_DEFS_JSON: JSON.stringify([
            { symbol: "VWRA.L", source: "yahoo", code: "VWRA.L" },
        ]),
        YAHOO_CODES_JSON: JSON.stringify(["VWRA.L"]),
        YAHOO_JSON_0: "Edge: Too Many Requests",
        YAHOO_JSON_CACHE_0: yahooPayload(134.23, [133.9, 134.46, 134.23]),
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
                        meta: { symbol: "AGGU.L", regularMarketPrice: 5.4321 },
                        indicators: { quote: [{ close: [5.3, 5.4, 5.4321] }] },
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
                        meta: { symbol: "^GSPC", regularMarketPrice: 7586.57 },
                        indicators: { quote: [{ close: [7401.2, 7489.72021484375, 7586.57] }] },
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
