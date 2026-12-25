import { test } from "node:test";
import assert from "node:assert/strict";
import { byMonth, hasMore, listed, rowAmount } from "../src/history.ts";
import type { HistoryRow } from "../src/chain.ts";

const row = (n: number, sent: boolean, more: Partial<HistoryRow> = {}): HistoryRow => ({ txid: String(n), time: 1000 + n, height: 100 + n, confirmations: 1, delta: sent ? "-5" : "5", amount: "5", sent, ...more });
const ids = (rows: HistoryRow[]) => rows.map((tx) => Number(tx.txid));

test("each filter lists its own rows; 发出 adds the sends read alone, and only 发出 does", () => {
  const lists = { snapshot: { history: [row(9, false), row(8, true), row(7, false)], hasMore: true }, sends: { history: [row(8, true), row(3, true), row(1, true)], hasMore: false } };
  assert.deepEqual(ids(listed(lists, "all")), [9, 8, 7]);
  assert.deepEqual(ids(listed(lists, "received")), [9, 7]);
  assert.deepEqual(ids(listed(lists, "sent")), [8, 3, 1]);
  assert.deepEqual([hasMore(lists, "all"), hasMore(lists, "received"), hasMore(lists, "sent")], [true, true, false]);
  // Before the sends were read, those already in the history show, with more to come.
  assert.deepEqual(ids(listed({ snapshot: lists.snapshot }, "sent")), [8]); assert.equal(hasMore({ snapshot: lists.snapshot }, "sent"), true);
  assert.deepEqual(listed({}, "all"), []); assert.equal(hasMore({}, "all"), false);
});
test("confirmations follow the tip; a transaction not dated yet comes first", () => {
  const lists = { snapshot: { history: [row(20, false, { confirmations: 3 }), row(5, false, { confirmations: 2 }), row(4, true, { time: 0, height: undefined, confirmations: 0 })], hasMore: false } };
  assert.deepEqual(listed(lists, "all").map((tx) => [tx.txid, tx.confirmations]), [["4", 0], ["20", 3], ["5", 18]]);
  // A row from before heights were kept shows what it was read with.
  assert.equal(listed({ snapshot: { history: [row(20, false), row(5, false, { height: undefined, confirmations: 7 })], hasMore: false } }, "all")[1].confirmations, 7);
});
test("rows are grouped by local calendar month, the year included", () => {
  const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime() / 1000;
  const rows = [row(6, true, { time: 0 }), row(5, false, { time: at(2026, 12, 25) }), row(4, false, { time: at(2026, 12, 1) }), row(3, false, { time: at(2026, 11, 30) }), row(2, false, { time: at(2025, 12, 31) })];
  assert.deepEqual(byMonth(rows, "zh-Hans", new Date(2026, 11, 26).getTime()).map((m) => [m.title, ids(m.rows)]), [["2026年12月", [6, 5, 4]], ["2026年11月", [3]], ["2025年12月", [2]]]);
  assert.equal(byMonth(rows, "en")[1].title, "November 2026"); assert.deepEqual(byMonth([], "en"), []);
});
test("amounts keep four decimals cut off, or all eight when four would read as nothing", () => {
  const amount = (value: string, sent = false, lang = "en") => rowAmount(row(1, sent, { amount: value, delta: sent ? `-${value}` : value }), lang);
  assert.equal(amount("123456789999"), "+1,234.5678"); assert.equal(amount("200000000", true), "−2.0000");
  assert.equal(amount("10000"), "+0.0001"); assert.equal(amount("9999"), "+0.00009999"); assert.equal(amount("1"), "+0.00000001");
  assert.equal(amount("210000000012345678"), "+2,100,000,000.1234"); assert.equal(amount("123456789999", false, "de"), "+1.234,5678");
  // A sweep to one of the wallet's own addresses pays nobody: what it cost is the fee.
  assert.equal(rowAmount(row(1, true, { amount: "0", delta: "-1230" }), "en"), "−0.0000123");
});
