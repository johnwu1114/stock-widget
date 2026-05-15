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

test("stooq parser falls back to cached row payload when live payload is rate limited", () => {
    const result = spawnSync("python3", ["-c", pythonScript], {
        env: {
            ...process.env,
            QUOTE_DEFS_JSON: JSON.stringify([
                { symbol: "VWRA.L", source: "stooq", code: "vwra.uk" },
            ]),
            STOOQ_CODES_JSON: JSON.stringify(["vwra.uk"]),
            COINBASE_CODES_JSON: JSON.stringify([]),
            STOOQ_ROW_0: "Exceeded the daily hits limit",
            STOOQ_ROW_CACHE_0: "vwra.uk,2026-05-08,120803,134.64,134.70,134.18,134.23,776",
            STOOQ_TITLE_0: "VWRA.UK (-0.17%) - Vanguard FTSE All-World UCITS ETF - Stooq",
            STOOQ_TITLE_CACHE_0: "",
            TWSE_STOCKS: "",
            TWSE_INDEX: "",
            LIVE_PLACEHOLDER_JSON: '{"updatedAt": "", "quotes": []}',
            FINAL_CACHE_PATH: "",
            FINAL_CACHE_JSON: "",
        },
        encoding: "utf8",
    });

    assert.equal(result.status, 0, result.stderr);

    const parsed = JSON.parse(result.stdout);
    assert.match(parsed.updatedAt, /^\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.deepEqual(parsed.quotes, [
        {
            symbol: "VWRA.L",
            price: "134.23",
            change: "-0.23",
            changePct: "-0.17%",
            direction: "down",
        },
    ]);
});
