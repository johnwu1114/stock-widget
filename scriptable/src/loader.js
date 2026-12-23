// Stock Widget 載入器：整份貼進 Scriptable 一次即可，主畫面 widget 選這支 script。
// 每次執行都從 GitHub 抓最新版的 stock-widget.js 來跑；抓不到或抓到不完整的檔，就用上次成功下載的版本。
const SOURCE_URL = "https://raw.githubusercontent.com/johnwu1114/stock-widget/master/scriptable/src/stock-widget.js";
const FETCH_TIMEOUT = 6;
// stock-widget.js 的最後一行；沒有它就當作下載不完整，不能蓋掉上次的好版本。
const END_MARKER = "// stock-widget:end";
// widget 本體用到的 Scriptable 物件。官方文件沒寫 new Function 建出的函式看不看得到它們，所以明確傳進去。
// stock-widget.js 用到新的 Scriptable 物件時，要加進這裡。
const SCRIPTABLE_API = { ListWidget, Color, Font, LinearGradient, Point, Size, DrawContext, Path, Request, FileManager, Timer, Script, config, args };

function compileWidget(code) {
    if (typeof code !== "string" || !code.includes("const SCRIPT_VERSION") || !code.trimEnd().endsWith(END_MARKER)) return null;
    try {
        return new Function("module", ...Object.keys(SCRIPTABLE_API), code);
    } catch (_) {
        return null;
    }
}

async function fetchSource() {
    const TIMEOUT = {};
    let timer;
    try {
        const request = new Request(SOURCE_URL);
        request.timeoutInterval = FETCH_TIMEOUT;
        // 只接受這個網址本身的回應；被導到別處就當作下載失敗。
        request.onRedirect = () => null;
        // timeoutInterval 不保證涵蓋整個請求，另用 Timer 設上限，與 stock-widget.js 的 fetchRequest 相同。
        const deadline = new Promise((resolve) => {
            timer = Timer.schedule(FETCH_TIMEOUT * 1000, false, () => resolve(TIMEOUT));
        });
        const code = await Promise.race([request.loadString(), deadline]);
        if (code === TIMEOUT) return { problem: "GitHub 逾時" };
        const status = request.response?.statusCode;
        return status === 200 ? { code } : { problem: `GitHub 回應 HTTP ${status}` };
    } catch (_) {
        return { problem: "連不到 GitHub" };
    } finally {
        if (timer) timer.invalidate();
    }
}

async function loadWidget() {
    const fm = FileManager.local();
    const directory = fm.joinPath(fm.documentsDirectory(), "stock-widget");
    if (!fm.fileExists(directory)) fm.createDirectory(directory, true);
    const path = fm.joinPath(directory, "stock-widget-source.js");
    const { code, problem } = await fetchSource();
    let run = compileWidget(code);
    if (run) {
        try { fm.writeString(path, code); } catch (_) { /* 寫不進去仍執行這次下載的版本 */ }
    } else {
        run = fm.fileExists(path) ? compileWidget(fm.readString(path)) : null;
        if (!run) throw new Error(`${problem || "下載的檔案不完整或無法執行"}，也沒有可用的上次下載版本`);
    }
    // widget 本體會自己呼叫 main()、設定 widget 並結束，與直接貼上 stock-widget.js 時相同。
    run({ exports: {} }, ...Object.values(SCRIPTABLE_API));
}

loadWidget().catch(async (error) => {
    const widget = new ListWidget();
    const text = widget.addText(`Stock Widget 載入失敗：${error.message}`);
    text.textColor = new Color("ff6b6b");
    text.font = Font.systemFont(11);
    Script.setWidget(widget);
    try {
        if (!config.runsInWidget) await widget.presentMedium();
    } finally {
        Script.complete();
    }
});
