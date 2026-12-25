import type { HistoryPages, HistoryRow } from "./chain.ts";
// 交易记录's lists, as the native app's (WalletStore.history): 全部 and 收到 come from the history pages,
// 发出 also from the pages of sends alone, since an indexer can pick out sends but not receipts.
export type HistoryFilter = "all" | "received" | "sent";
export type HistoryLists = { snapshot?: Pick<HistoryPages, "history" | "hasMore">; sends?: Pick<HistoryPages, "history" | "hasMore"> };
export const isSent = (tx: HistoryRow) => tx.sent ?? BigInt(tx.delta) <= 0n;
// A transaction the indexer hasn't dated yet is the newest.
const when = (tx: HistoryRow) => tx.time || Number.MAX_SAFE_INTEGER;
/// What `filter` lists, newest first.
export function listed({ snapshot, sends }: HistoryLists, filter: HistoryFilter): HistoryRow[] {
  const all = snapshot?.history || [], known = new Set(all.map((tx) => tx.txid));
  // The history also has what the sends' pages can't show: one not indexed there yet, one funded by change alone.
  const rows = filter === "sent" ? [...all.filter(isSent), ...(sends?.history || []).filter((tx) => !known.has(tx.txid))] : filter === "received" ? all.filter((tx) => !isSent(tx)) : all;
  // Pages loaded earlier hold the confirmations of that moment; the newest row read tells the tip.
  const tip = [...all, ...(sends?.history || [])].reduce((tip, tx) => tx.height && tx.confirmations ? Math.max(tip, tx.height + tx.confirmations - 1) : tip, 0);
  return rows.map((tx) => tx.height && tx.confirmations ? { ...tx, confirmations: tip - tx.height + 1 } : tx).sort((a, b) => when(b) - when(a));
}
/// Whether `filter`'s list goes on after what is loaded.
export const hasMore = ({ snapshot, sends }: HistoryLists, filter: HistoryFilter) => filter === "sent" ? sends?.hasMore ?? true : !!snapshot?.hasMore;
/// `rows` (newest first) by the month they fall in, with that month's name.
export function byMonth(rows: HistoryRow[], lang: string, now = Date.now()) {
  const title = new Intl.DateTimeFormat(lang, { year: "numeric", month: "long" }), months: { key: string; title: string; rows: HistoryRow[] }[] = [];
  for (const tx of rows) {
    const date = new Date(tx.time ? tx.time * 1000 : now), key = `${date.getFullYear()}-${date.getMonth() + 1}`;
    if (months[months.length - 1]?.key !== key) months.push({ key, title: title.format(date), rows: [] });
    months[months.length - 1].rows.push(tx);
  }
  return months;
}
/// A row's signed amount: four decimals, so the amounts line up; all of them when four would show nothing.
/// Coins moved within the wallet cost their fee.
export function rowAmount(tx: HistoryRow, lang: string) {
  const net = BigInt(tx.delta) < 0n ? -BigInt(tx.delta) : BigInt(tx.delta), atoms = tx.amount && tx.amount !== "0" ? BigInt(tx.amount) : net;
  const number = atoms >= 10000n ? new Intl.NumberFormat(lang, { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(Number(atoms / 10000n) / 1e4)
    : new Intl.NumberFormat(lang, { maximumFractionDigits: 8 }).format(Number(atoms) / 1e8);
  return `${isSent(tx) ? "−" : "+"}${number}`;
}
