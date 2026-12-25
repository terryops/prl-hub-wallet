import { useEffect, useRef, useState } from "react";
import { byMonth, hasMore, isSent, listed, rowAmount, type HistoryFilter, type HistoryLists } from "./history.ts";
import { translate, type Lang, type TextKey } from "./i18n/index.ts";
import { Icon } from "./Icons.tsx";

// 交易记录, as the native app's ActivityView: 全部 / 收到 / 发出, one card per month, two lines a transaction.
// Its full address, ID and exact amount are in 交易详情, which a row opens.

const FILTERS: [HistoryFilter, TextKey][] = [["all", "全部交易"], ["received", "收到"], ["sent", "发出"]];
type Props = {
  lang: Lang;
  lists: HistoryLists;
  /// The address book's name for an address.
  payee: (address: string) => string | undefined;
  /// Reads the newest page again, or the next older one (`more`): of the history, or of the sends alone.
  /// Undefined when the wallet was locked meanwhile.
  load: (list: "refresh" | "sends", more: boolean) => Promise<HistoryLists | undefined>;
  onError: (error: unknown) => void;
  onOpen: (txid: string) => void;
};
export function HistoryList({ lang, lists, payee, load, onError, onOpen }: Props) {
  const t = (key: TextKey, values?: Record<string, string | number>) => translate(lang, key, values);
  const [filter, setFilter] = useState<HistoryFilter>("all"), [reading, setReading] = useState(false);
  // The read in progress. A newer one, another filter or leaving the page ends it.
  const run = useRef(0);
  const rows = listed(lists, filter), more = hasMore(lists, filter), newest = lists.snapshot?.history[0]?.txid;
  /// `older`: pages until one adds a row under the filter. New transactions push rows already listed onto
  /// the next page and an indexer can't pick out receipts, so a page may add none.
  async function read(older: boolean, quiet: boolean) {
    const mine = ++run.current, shown = rows.length;
    setReading(true);
    try {
      for (;;) {
        const next = await load(filter === "sent" ? "sends" : "refresh", older);
        if (mine !== run.current || !next || !older || !hasMore(next, filter) || listed(next, filter).length !== shown) return;
      }
    } catch (error) { if (mine === run.current && !quiet) onError(error); }
    finally { if (mine === run.current) setReading(false); }
  }
  useEffect(() => () => { run.current++; setReading(false); }, [filter]);
  // Again when the newest transaction changes: a send made elsewhere belongs under 发出 too.
  useEffect(() => {
    if (filter === "sent") void read(false, true);
    else if (filter === "received" && !rows.length && more) void read(true, true);
  }, [filter, newest]);
  if (!lists.snapshot?.history.length && !more) return <p className="empty">{t("暂无交易记录")}</p>;
  const time = new Intl.DateTimeFormat(lang, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return <>
    <div className="history-filter" role="group" aria-label={t("交易记录")}>{FILTERS.map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{t(label)}</button>)}</div>
    {byMonth(rows, lang).map((month) => <section className="history-month" key={month.key}>
      <h3>{month.title}</h3>
      <div className="history-card">{month.rows.map((tx) => {
        const sent = isSent(tx), name = tx.address && payee(tx.address);
        return <button type="button" className="history-row" key={tx.txid} onClick={() => onOpen(tx.txid)}>
          <span className={sent ? "history-dir" : "history-dir in"}><Icon name={sent ? "sent" : "received"} /></span>
          <span className="history-lines">
            <span><strong>{t(sent ? "发出" : "收到")}</strong><b className={sent ? undefined : "in"}>{rowAmount(tx, lang)}</b></span>
            <small>{!!tx.time && <time>{time.format(tx.time * 1000)}</time>}{name ? <span className="history-party">{name}</span> : tx.address && <span className="history-party" aria-hidden="true"><span>{tx.address.slice(0, -6)}</span>{tx.address.slice(-6)}</span>}{tx.confirmations < 100 && <span className={tx.confirmations ? "history-conf" : "history-conf waiting"}>{tx.confirmations ? t("{count} 确认", { count: tx.confirmations }) : t("待确认")}</span>}</small>
          </span>
          <Icon name="chevron" className="history-open" />
        </button>;
      })}</div>
    </section>)}
    {!rows.length && (reading || !more) ? <p className="empty">{t(reading ? "更新中…" : "暂无交易记录")}</p>
      : more && <button type="button" className="wide" disabled={reading} onClick={() => void read(true, false)}>{t(reading ? "更新中…" : "加载更多")}</button>}
  </>;
}
