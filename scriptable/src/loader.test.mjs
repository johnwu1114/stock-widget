import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const loaderSource = readFileSync(new URL("./loader.js", import.meta.url), "utf8");
const widgetSource = readFileSync(new URL("./stock-widget.js", import.meta.url), "utf8");
const DIRECTORY = "/docs/stock-widget";
const CACHE = `${DIRECTORY}/stock-widget-source.js`;
const URL_ = "https://raw.githubusercontent.com/johnwu1114/stock-widget/master/scriptable/src/stock-widget.js";

const stub = (version) => `const SCRIPT_VERSION = "${version}";\nran(SCRIPT_VERSION);\nmodule.exports = {};\n\n// stock-widget:end\n`;

// fetch：{ status, body } 正常回應；"throw" 請求失敗；"hang" 永不回應、靠 Timer 逾時。
async function runLoader({ fetch, cache, runsInWidget = true, listWidget = true }) {
    const files = new Map(cache === undefined ? [] : [[CACHE, cache]]);
    const directories = new Set(cache === undefined ? [] : [DIRECTORY]);
    const result = { ran: [], errors: [], previews: 0, completed: 0, files, directories, requests: [], timers: [] };
    let settle;
    const finished = new Promise((resolve) => { settle = resolve; });
    const fm = {
        documentsDirectory: () => "/docs",
        joinPath: (a, b) => `${a}/${b}`,
        fileExists: (path) => directories.has(path) || files.has(path),
        createDirectory: (path, intermediate) => { assert.equal(intermediate, true); directories.add(path); },
        readString: (path) => files.get(path),
        writeString: (path, content) => files.set(path, content),
    };
    class Request {
        constructor(url) {
            this.url = url;
            result.requests.push(this);
        }
        loadString() {
            if (fetch === "throw") return Promise.reject(new Error("offline"));
            if (fetch === "hang") return new Promise(() => {});
            this.response = { statusCode: fetch.status };
            return Promise.resolve(fetch.body);
        }
    }
    const Timer = {
        schedule(ms, repeats, callback) {
            const record = { ms, repeats, invalidated: false };
            result.timers.push(record);
            const id = setTimeout(callback, fetch === "hang" ? 0 : ms);
            return { invalidate() { record.invalidated = true; clearTimeout(id); } };
        },
    };
    class ListWidget {
        constructor() { this.texts = []; }
        addText(text) { this.texts.push(text); return {}; }
        async presentMedium() { result.previews += 1; }
    }
    const context = vm.createContext({
        FileManager: { local: () => fm }, Request, Timer,
        ListWidget: listWidget ? ListWidget : undefined,
        Color: class { constructor(hex) { this.hex = hex; } },
        Font: { systemFont: (size) => ({ size }) },
        LinearGradient: class {}, Point: class {}, Size: class {}, DrawContext: class {}, Path: class {},
        Script: {
            setWidget: (widget) => { result.errors.push(widget.texts.join("")); },
            complete: () => { result.completed += 1; settle(); },
        },
        config: { runsInWidget }, args: {},
        ran: (version) => { result.ran.push(version); settle(); },
    });
    vm.runInContext(loaderSource, context);
    await Promise.race([finished, new Promise((resolve) => setTimeout(resolve, 200))]);
    // 多等幾輪，確認不會再執行第二次或再結束一次。
    await new Promise((resolve) => setTimeout(resolve, 20));
    return result;
}

test("載入器：第一次安裝時建立目錄、下載、存檔並執行新版，請求與計時器設定正確", async () => {
    const result = await runLoader({ fetch: { status: 200, body: stub("v99") } });
    assert.deepEqual(result.ran, ["v99"]);
    assert.ok(result.directories.has(DIRECTORY));
    assert.equal(result.files.get(CACHE), stub("v99"));
    assert.equal(result.requests.length, 1);
    const [request] = result.requests;
    assert.equal(request.url, URL_);
    assert.equal(request.timeoutInterval, 6);
    assert.equal(typeof request.onRedirect, "function");
    assert.equal(request.onRedirect(), null);
    assert.deepEqual(result.timers, [{ ms: 6000, repeats: false, invalidated: true }]);
    assert.deepEqual(result.errors, []);
});

test("載入器：下載失敗、錯誤頁、不完整或壞檔、逾時都改跑上次的版本，且不覆寫它", async () => {
    const truncated = widgetSource.split("\n").slice(0, widgetSource.split("\n").indexOf("if (typeof ListWidget !== \"undefined\") {")).join("\n");
    const cases = {
        請求失敗: "throw",
        逾時: "hang",
        "404": { status: 404, body: stub("v99") },
        HTML: { status: 200, body: "<html>rate limited</html>" },
        空白: { status: 200, body: "" },
        語法錯誤: { status: 200, body: stub("v99").replace("module.exports = {};", "module.exports = ;") },
        截斷: { status: 200, body: stub("v99").slice(0, 40) },
        // 截在自動執行入口之前，仍是能編譯的 JavaScript，只能靠結束標記擋下。
        真檔截斷: { status: 200, body: truncated },
    };
    assert.ok(truncated.includes("module.exports = {"));
    assert.doesNotThrow(() => new Function("module", truncated));
    for (const [name, fetch] of Object.entries(cases)) {
        const result = await runLoader({ fetch, cache: stub("v1") });
        assert.deepEqual(result.ran, ["v1"], name);
        assert.equal(result.files.get(CACHE), stub("v1"), name);
        assert.deepEqual(result.errors, [], name);
    }
});

test("載入器：沒有可用版本時顯示失敗原因，App 內執行會預覽，且只結束一次", async () => {
    const cases = [
        ["throw", undefined, "連不到 GitHub"],
        ["hang", undefined, "GitHub 逾時"],
        [{ status: 404, body: "" }, undefined, "GitHub 回應 HTTP 404"],
        [{ status: 200, body: "<html></html>" }, "const broken = ;", "下載的檔案不完整或無法執行"],
    ];
    for (const [fetch, cache, reason] of cases) {
        const result = await runLoader({ fetch, cache });
        assert.deepEqual(result.ran, []);
        assert.deepEqual(result.errors, [`Stock Widget 載入失敗：${reason}，也沒有可用的上次下載版本`]);
        assert.equal(result.completed, 1);
        assert.equal(result.previews, 0);
    }
    const inApp = await runLoader({ fetch: "throw", runsInWidget: false });
    assert.equal(inApp.previews, 1);
    assert.equal(inApp.completed, 1);
});

test("載入器：真正的 stock-widget.js 以結束標記收尾，能通過檢查並存檔", async () => {
    assert.ok(widgetSource.trimEnd().endsWith("// stock-widget:end"));
    // 沒有 ListWidget 時 widget 本體不會自動執行 main，這裡只驗證它被接受並存檔。
    const result = await runLoader({ fetch: { status: 200, body: widgetSource }, listWidget: false });
    assert.equal(result.files.get(CACHE), widgetSource);
    assert.deepEqual(result.errors, []);
});
