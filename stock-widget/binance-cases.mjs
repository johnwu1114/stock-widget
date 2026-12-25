// 日界與最後一根 K 都明列 UTC 時間，不用待測的公式推算預期值。
const ms = (iso) => Date.parse(iso + ":00Z");
const bar = (time, close) => [time, "1", "2", "3", close];
const quote = (price, change, changePct) => ({
    symbol: "XAU/USD", price, change, changePct, direction: change.startsWith("-") ? "down" : "up",
});
const yahoo = (price) => JSON.stringify({ chart: { result: [{
    meta: { regularMarketPrice: price, chartPreviousClose: 2000 },
    timestamp: [90000], indicators: { quote: [{ close: [price - 1] }] },
}] } });
const yahooSeries = (price) => ({
    start: 86400, end: 172800, times: [90000, 90000], points: [price - 1, price], baseline: 2000,
});
const oldQuote = quote("1,980.0", "-20.0", "-1.00%");
const input = (payload, live = yahoo(2020), cache = yahoo(2040)) => ({
    binance: { XAUUSDT: payload }, yahoo: { "GC=F": live }, yahooCache: { "GC=F": cache },
    finalCache: JSON.stringify({ updatedAt: "12/22 09:00:00", quotes: [oldQuote] }),
});
const expectedQuote = quote("4,040.1", "+40.1", "+1.00%");
function session(label, from, to, last) {
    const start = ms(from);
    const end = ms(to);
    const times = [start, start + 300000, ms(last)];
    const rows = [bar(start - 300000, "4000"), bar(start, "4010"), bar(times[1], "4030"), bar(times[2], "4040.05")];
    const series = {
        start: start / 1000, end: end / 1000, times: times.map((t) => t / 1000),
        points: [4010, 4030, 4040.05], baseline: 4000,
    };
    return { label, input: input(JSON.stringify(rows)), quote: expectedQuote, series, binance: true };
}

export const basic = session("優先於 Yahoo 即時與快取", "2026-12-24T00:00", "2026-12-25T00:00", "2026-12-24T08:05");
const start = ms("2026-12-24T00:00");
const last = ms("2026-12-24T08:05");
const mixed = [
    bar(last, "4444"), bar(start - 300000, "3980"), bar(start - 600000, "3900"),
    bar(last, "4040.05"), bar(start, "4010"), bar(start - 300000, "4000"), bar(start + 300000, "4030"),
    null, {}, [], [last], bar(last + 0.5, "8000"), bar(String(last + 1), "8000"), bar(last + 2, 8000),
    ...["", " ", "0", "-1", "NaN", "Infinity", "1e999", "bad", "0xff", "1_2", "\u00854000", "\ufeff4000", false, null, ["5"]]
        .map((value, i) => bar(last + i, value)),
];
const fallback = (label, payload) => ({
    label, input: input(payload), quote: quote("2,020.0", "+20.0", "+1.00%"), series: yahooSeries(2020),
});

// 請求固定抓 320 根：日末時當天佔 288 根，前面仍要留有昨收。
const fullDay = Array.from({ length: 320 }, (_, i) => start + (i - 32) * 300000);
const fullDayClose = (time) => (time < start ? 4000 : time === fullDay[319] ? 4040.05 : 4010);

export const binanceCases = [
    basic,
    {
        label: "日末完整 320 根，當天 288 根全畫",
        input: input(JSON.stringify(fullDay.map((time) => bar(time, String(fullDayClose(time)))))),
        quote: expectedQuote, binance: true,
        series: {
            ...basic.series, times: fullDay.slice(32).map((time) => time / 1000),
            points: fullDay.slice(32).map(fullDayClose),
        },
    },
    session("紐約 17:00 之後仍是同一天", "2026-12-24T00:00", "2026-12-25T00:00", "2026-12-24T23:55"),
    session("美國夏令期間日界不變", "2026-07-08T00:00", "2026-07-09T00:00", "2026-07-08T21:10"),
    session("美國夏令切換日仍是 24 小時", "2026-03-08T00:00", "2026-03-09T00:00", "2026-03-08T23:55"),
    {
        label: "恰好日界，報價可用但只有一根 K，不借 Yahoo 圖",
        input: input(JSON.stringify([bar(start - 300000, "4000"), bar(start, "3959.95")])),
        quote: quote("3,960.0", "-40.1", "-1.00%"), series: null, binance: true,
    },
    {
        label: "首根晚於日界，保留毫秒，報價不經浮點捨入",
        input: input(JSON.stringify([bar(start - 1, "4000"), bar(start + 1, "4001"), bar(last, "4040.04999999999999")])),
        quote: quote("4,040.0", "+40.0", "+1.00%"), binance: true,
        series: { ...basic.series, times: [(start + 1) / 1000, last / 1000], points: [4001, 4040.05] },
    },
    { ...basic, label: "排序、同時間取最後有效值、壞 K 略過", input: input(JSON.stringify(mixed)) },
    fallback("布林值不能當作昨收時間", JSON.stringify([bar(true, "4000"), bar(start, "4010")])),
    fallback("沒有日界前的 K", JSON.stringify([bar(start, "4010"), bar(last, "4020")])),
    fallback("沒有有效 K", JSON.stringify([bar(start - 1, "0"), bar(start, "bad")])),
    fallback("空陣列", "[]"),
    fallback("空字串", ""),
    fallback("非 JSON", "error"),
    fallback("未加引號的 NaN 使整份 JSON 無效", basic.input.binance.XAUUSDT.replace("]]", "],NaN]")),
    fallback("非陣列", '{"code":-1}'),
    {
        label: "兩個即時來源都失敗，採用 Yahoo 快取", input: input("", "429"),
        quote: quote("2,040.0", "+40.0", "+2.00%"), series: yahooSeries(2040),
    },
    { label: "Yahoo 快取也失敗，保留 final.json", input: input("", "", ""), quote: oldQuote, series: null },
];
