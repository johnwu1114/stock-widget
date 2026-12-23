// 週五夜盤跨到週六。時間用明確的台北日期寫出，避免沿用待測的換日公式。
const epoch = (iso) => Date.parse(iso + "+08:00") / 1000;
const start = epoch("2026-10-02T15:00:00");
const end = epoch("2026-10-03T05:00:00");
const first = epoch("2026-10-02T15:01:00");
const afterMidnight = epoch("2026-10-03T00:01:00");
const last = epoch("2026-10-03T00:01:23");
const bar = (time, close) => [time, "1", "2", "3", close, "4"];
const ticks = [bar("150100", "49000.00"), bar("000100", "49100")];
const expected = (times, points) => ({ start, end, times, points, baseline: 48669 });
const full = expected([first, afterMidnight, last], [49000, 49100, 49346]);

// 待測程式寫死 +08:00，不依賴本機時區。用 UTC 跑，拿掉時區的修改在台北的機器上也測得出來。
export function inUtc(fn) {
    const saved = process.env.TZ;
    process.env.TZ = "UTC";
    try {
        return fn();
    } finally {
        if (saved === undefined) delete process.env.TZ;
        else process.env.TZ = saved;
    }
}

export function nightInput({ quote = {}, data = {}, raw, code = "0", omitCode = false } = {}) {
    const list = [
        { SymbolID: "TXF-P", CRefPrice: "48475.74" },
        { SymbolID: "TXFJ6-M", CDate: "20261002", CTime: "000123", CLastPrice: "49346", CRefPrice: "48669", ...quote },
        { SymbolID: "TXFK6-M", CLastPrice: "49509", CRefPrice: "48840" },
    ];
    const chart = { SymbolID: "TXFJ6-M", Quote: { CLastPrice: "50000", CRefPrice: "49900" }, Ticks: ticks, ...data };
    return {
        taifex: { TXF: JSON.stringify({ RtCode: "0", RtData: { QuoteList: list } }) },
        taifexChart: { TXF: raw ?? JSON.stringify(omitCode ? { RtData: chart } : { RtCode: code, RtData: chart }) },
    };
}

export const nightCases = [
    ["跨午夜，終點與基準取自近月報價", {}, full],
    ["分 K 未附代碼", { data: { SymbolID: undefined } }, full],
    ["分 K 代碼不符", { data: { SymbolID: "TXFK6-M" } }, null],
    ["近月代碼非法", { quote: { SymbolID: "TXF!" }, data: { SymbolID: undefined } }, null],
    ["日期不存在", { quote: { CDate: "20260230" } }, null],
    ["日期格式錯誤", { quote: { CDate: "2026-1-2" } }, null],
    ["略過壞值與時段外的 K 棒", { data: { Ticks: [
        null, [], "150100", bar("145959", "5"), ticks[0], bar("156000", "6"), bar("240000", "7"),
        bar("壞時間", "8"), bar("151000", "NaN"), bar("151100", "Infinity"), bar("151200", ""),
        bar("151300", false), bar("151400", null), bar("151500", "1_2"), bar("151600", "0xff"), ticks[1], bar("050001", "9"),
    ] } }, full],
    ["零成交價不補點", { quote: { CLastPrice: "0" } }, expected([first, afterMidnight], [49000, 49100])],
    ["一根 K 加成交價，時間缺漏沿用最後一根", { quote: { CTime: undefined }, data: { Ticks: [ticks[0]] } },
        expected([first, first], [49000, 49346])],
    ["一根 K 無正成交價", { quote: { CLastPrice: "0" }, data: { Ticks: [ticks[0]] } }, null],
    ["成交時間早於最後一根", { quote: { CTime: "235959" } }, expected([first, afterMidnight, afterMidnight], full.points)],
    ["保留時段兩端，成交時間最晚到收盤", { quote: { CTime: "050020" }, data: { Ticks: [bar("150000", "10"), bar("050000", "20")] } },
        expected([start, end, end], [10, 20, 49346])],
    ["沒有 K 棒", { data: { Ticks: [] } }, null],
    ["空白回應", { raw: "  " }, null],
    ["非 JSON 回應", { raw: "錯誤" }, null],
    ["分 K 錯誤碼", { code: "1" }, null],
    // 以下是兩版各自實作、容易只改一邊的邊界。
    ["分 K 未附回傳碼", { omitCode: true }, full],
    ["分 K 代碼為 null", { data: { SymbolID: null } }, null],
    ["價格前後有空白", { quote: { CLastPrice: " 49346 " }, data: { Ticks: [bar("150100", " 49000.00 "), ticks[1]] } }, full],
    ["K 棒只有 5 欄", { data: { Ticks: [ticks[0].slice(0, 5), ticks[1]] } }, full],
    ["K 棒時間秒數 60", { data: { Ticks: [bar("150060", "5"), ...ticks] } }, full],
    ["基準價不是十進位數字", { quote: { CRefPrice: "48_669" } }, { ...full, baseline: null }],
    ["日期為 0000 年", { quote: { CDate: "00001002" } }, null],
    ["日期多一位數", { quote: { CDate: "202610021" } }, null],
];
