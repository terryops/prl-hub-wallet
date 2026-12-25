import { createVault, keyFromPassword, open, seal, bytes64, type Envelope } from "./vault.ts";
import { checkedMnemonic, newMnemonic, xpub, derived, addressMap, parseAmount, planTransaction, signTransaction, maxAmount, outpoint, isAddress, type Network, type VaultData, type Pending, type Wallet } from "./wallet.ts";
import { loadAccount, loadWatch, loadSends, estimateFee, indexers, indexerHeaders, pinned, txCopies, alreadyKnown, OWN_MAINNET, type HistoryPages, type Snapshot } from "./chain.ts";
import { txDetail, rawTxid, type TxDetail } from "./transactions.ts";
import { CONTACTS, saveContact, removeContact } from "./contacts.ts";
import { applyWebWallets, supersede, watchName, webRows } from "./watch.ts";
import { DONATION_ADDRESS, canDonate, donationAmount } from "./donation.ts";
import { CONTACT_LINK, syncContacts } from "./contact-sync.ts";
import { accountState, loginAccount, logoutAccount } from "./account.ts";
import { nativePost } from "./android/native.ts";
import { nockStatus, nockRefresh, nockShown, nockCheck, nockPrepare, nockMax, nockSend, nockForget, nockForgetAll } from "./nock/service.ts";
// Defined per module (not imported) so the Chrome build folds it even across shared chunks.
declare const __PEARL_ANDROID__: boolean | undefined;
const ANDROID = typeof __PEARL_ANDROID__ !== "undefined" && __PEARL_ANDROID__ === true;
const VAULT = "pearl.wallet.v1", SESSION = "wallet.session", REVIEW = "wallet.review", SNAPSHOT = "wallet.snapshot", SENDS = "wallet.sends", LOCK_MS = 5 * 60000;
let lockEpoch = 0;
const assertEpoch = (epoch: number) => {
  if (epoch !== lockEpoch) throw new Error("操作已取消，钱包已锁定。");
};
type Session = { key: string; active: number };
type Review = { id: string; walletId: string; network: Network; to: string; amount: string; fee: string; change: string; feePerKB: number; utxos: Snapshot["utxos"]; expires: number; donation?: boolean };
type Message = { command: string; [key: string]: unknown };
const text = (v: unknown) => typeof v === "string" ? v : "";
const envelope = async () => (await chrome.storage.local.get(VAULT))[VAULT] as Envelope | undefined;
async function lock() {
  lockEpoch++; await chrome.storage.session.clear();
  const state = { exists: !!await envelope(), locked: true };
  void chrome.runtime.sendMessage({ event: "locked", state }).catch(() => {});
  return state;
}
async function session() {
  const epoch = lockEpoch;
  const s = (await chrome.storage.session.get(SESSION))[SESSION] as Session | undefined;
  assertEpoch(epoch);
  if (!s) throw new Error("钱包已锁定，请重新解锁。");
  if (Date.now() - s.active >= LOCK_MS) { await lock(); throw new Error("钱包已锁定，请重新解锁。"); }
  return s;
}
async function loaded() {
  const epoch = lockEpoch;
  const e = await envelope(); if (!e) throw new Error("尚未创建钱包。");
  const s = await session();
  const data = await open(e, bytes64.decode(s.key));
  assertEpoch(epoch);
  return { data, e, s };
}
async function save(data: VaultData) {
  const epoch = lockEpoch;
  const { e, s } = await loaded();
  const next = await seal(data, bytes64.decode(s.key), e.salt);
  assertEpoch(epoch);
  await chrome.storage.local.set({ [VAULT]: next });
}
async function passwordData(password: string) {
  const e = await envelope(); if (!e) throw new Error("尚未创建钱包。");
  const key = await keyFromPassword(password, bytes64.decode(e.salt));
  try { return await open(e, key); } finally { key.fill(0); }
}
/// What was last read of the open wallet: its snapshot, and its sends on their own once 发出 was opened.
async function history(data: VaultData) {
  const stored = await chrome.storage.session.get([SNAPSHOT, SENDS]);
  const open = <T extends HistoryPages>(pages: T | undefined) => pages?.walletId === data.selected && pages.network === data.network ? pages : undefined;
  return { snapshot: open(stored[SNAPSHOT] as Snapshot | undefined), sends: open(stored[SENDS] as HistoryPages | undefined) };
}
async function status() {
  const epoch = lockEpoch;
  const exists = !!await envelope();
  try {
    const { data } = await loaded();
    const { snapshot, sends } = await history(data);
    assertEpoch(epoch);
    return { exists, locked: false, network: data.network, selected: data.selected,
      wallets: data.wallets.map((w) => {
        // A read-only wallet shows the one address it watches (even on the other network, where it reads nothing).
        if (w.watch) return { id: w.id, name: w.name, index: 0, primaryAddress: w.watch, address: w.watch, watch: true };
        const key = xpub(w.mnemonic, data.network);
        return { id: w.id, name: w.name, index: w.receiveIndex, primaryAddress: derived(key, data.network, 0, 0).address, address: derived(key, data.network, 0, w.receiveIndex).address };
      }),
      pending: data.pending.filter((p) => p.walletId === data.selected && p.network === data.network).map(({ hex: _hex, inputs: _inputs, ...p }) => p),
      snapshot, sends };
  } catch { return { exists, locked: true }; }
}
/// `more`: the next history page (加载更多) instead of the newest one.
async function refresh({ more = false, scan = false } = {}): Promise<Snapshot> {
  const epoch = lockEpoch;
  const { data } = await loaded(), w = data.wallets.find((w) => w.id === data.selected)!;
  const { snapshot: previous } = await history(data);
  if (more && previous && !previous.hasMore) return previous;
  const page = more && previous ? previous.page + 1 : 1;
  // 加载更多 reads from the index page 1 came from, so the pages can't straddle two indexes.
  const bases = page > 1 && previous?.indexer ? pinned(data.network, previous.indexer, true) : undefined;
  if (w.watch) {
    // Added on the other network: nothing to read here (the page says so).
    if (!isAddress(w.watch, data.network)) throw new Error("watch-network");
    const snapshot = await loadWatch(w.watch, data.network, w.id, page, { active: () => assertEpoch(epoch), bases });
    const current = await loaded();
    assertEpoch(epoch);
    if (current.data.selected !== w.id || current.data.network !== data.network) throw new Error("钱包已切换，请刷新。");
    return keep(SNAPSHOT, joinPages(snapshot, previous));
  }
  const snapshot = await loadAccount(xpub(w.mnemonic, data.network), data.network, w.id, w.changeAddresses?.[data.network] || [], page, scan, { paths: w.addressPaths?.[data.network], fromHeight: w.scanHeight?.[data.network], active: () => assertEpoch(epoch), bases });
  const current = await loaded();
  assertEpoch(epoch);
  if (current.data.selected !== w.id || current.data.network !== data.network) throw new Error("钱包已切换，请刷新。");
  const wallet = current.data.wallets.find(wallet => wallet.id === w.id)!;
  wallet.changeAddresses = { ...wallet.changeAddresses, [data.network]: snapshot.changeAddresses };
  wallet.addressPaths = { ...wallet.addressPaths, [data.network]: snapshot.addressPaths };
  wallet.scanHeight = { ...wallet.scanHeight, [data.network]: snapshot.scanHeight };
  const confirmed = new Set<Pending>();
  for (const pending of current.data.pending.filter(p => p.walletId === w.id && p.network === data.network)) {
    // Confirmed in this refresh's history settles it; otherwise every indexer is asked, since the one this
    // refresh read from may lag. Offline or not found is inconclusive: the input reservation stays.
    const listed = snapshot.history.find(tx => tx.txid === pending.txid);
    const state = (listed?.confirmations || 0) > 0 ? listed!.confirmations : await pendingState(pending.network, pending.txid);
    assertEpoch(epoch);
    if (typeof state !== "number") continue;
    if (state > 0) confirmed.add(pending);
    else pending.status = "submitted";
  }
  current.data.pending = current.data.pending.filter(p => !confirmed.has(p));
  await save(current.data);
  assertEpoch(epoch);
  return keep(SNAPSHOT, joinPages(snapshot, previous));
}
/// Reads the open wallet's sends: the newest page, or the next older one (`more`).
async function refreshSends(more: boolean) {
  const epoch = lockEpoch;
  const { data } = await loaded(), w = data.wallets.find((w) => w.id === data.selected)!;
  const { snapshot, sends: previous } = await history(data);
  if (more && previous && !previous.hasMore) return;
  const page = more && previous ? previous.page + 1 : 1;
  if (w.watch && !isAddress(w.watch, data.network)) throw new Error("watch-network");
  const sends = await loadSends(w.watch ? { address: w.watch } : { publicKey: xpub(w.mnemonic, data.network), knownChange: w.changeAddresses?.[data.network] || [], paths: w.addressPaths?.[data.network] },
    data.network, w.id, page, page > 1 ? pinned(data.network, previous!.indexer, true) : pinned(data.network, snapshot?.indexer));
  assertEpoch(epoch);
  await keep(SENDS, joinPages(sends, previous));
}
async function keep<T extends HistoryPages>(key: string, pages: T) {
  await chrome.storage.session.set({ [key]: pages });
  return pages;
}
/// A page just read, joined with the pages 加载更多 already loaded where that is safe.
function joinPages<T extends HistoryPages>(read: T, previous: T | undefined): T {
  // Older pages are kept only from the same index (see refresh).
  if (!previous || previous.indexer !== read.indexer) return read;
  const older = read.page > 1;
  // A newest page keeps the older ones only while it still reaches a transaction that was already
  // confirmed: everything older than that was loaded before, so nothing is skipped. Unconfirmed entries
  // are not carried over, since they may have left the mempool.
  if (!older && !(previous.page > 1 && read.history.some((tx) => (previous.history.find((old) => old.txid === tx.txid)?.confirmations || 0) > 0))) return read;
  const history = new Map(previous.history.filter((tx) => older || tx.confirmations > 0).map((tx) => [tx.txid, tx]));
  read.history.forEach((tx) => history.set(tx.txid, tx));
  return { ...read, history: [...history.values()].sort((a, b) => b.time - a.time), ...(older ? {} : { page: previous.page, hasMore: previous.hasMore }) };
}
/// What the indexers know of a transaction: its confirmations in the copy furthest along (on 2026-10-20 the
/// official indexer showed a mined transaction as unconfirmed for hours), "missing" only when every indexer
/// says it doesn't know it, or null when that can't be told.
async function pendingState(network: Network, txid: string): Promise<number | "missing" | null> {
  const copies = await txCopies(network, txid);
  const counts = copies.flatMap((c) => c.state === "found" && typeof c.raw.confirmations === "number" && Number.isSafeInteger(c.raw.confirmations) && c.raw.confirmations >= 0 ? [c.raw.confirmations] : []);
  if (counts.length) return Math.max(...counts);
  return copies.every((c) => c.state === "missing") ? "missing" : null;
}
/// One node's answer to a broadcast. "notDelivered": turned away before any node saw it (a rate or size
/// limit, an unknown path, a refused key), so it says nothing about the transaction.
type Push = { kind: "ok" | "known" | "notDelivered" | "transport" } | { kind: "error"; message: string };
async function pushOnce(base: string, hex: string, txid: string): Promise<Push> {
  let response: { ok: boolean; status: number; json: () => Promise<unknown> };
  try {
    // In the Android app the shell posts to the official indexer for us (no CORS there, and the shell can't
    // see POST bodies it intercepts); our own index is same-origin in the app, so that one is a plain fetch.
    response = ANDROID && base !== OWN_MAINNET ? await nativePost(base + "/api/v2/sendtx/", hex, "text/plain")
      : await fetch(base + "/api/v2/sendtx/", { method: "POST", body: hex, headers: indexerHeaders(base, { "Content-Type": "text/plain" }), credentials: "omit", redirect: "error", signal: AbortSignal.timeout(30000) });
  } catch { return { kind: "transport" }; }
  if ([401, 403, 404, 413, 429].includes(response.status)) return { kind: "notDelivered" };
  let body: { result?: unknown; error?: unknown };
  try { body = (await response.json() || {}) as typeof body; } catch { return { kind: "transport" }; }
  if (response.ok && body.result === txid) return { kind: "ok" };
  // Only a JSON error from the indexer is the node's word; anything else (a proxy's page) says nothing.
  if (typeof body.error === "string" && body.error.trim()) return alreadyKnown(body.error) ? { kind: "known" } : { kind: "error", message: body.error.slice(0, 300) };
  return { kind: "transport" };
}
/// Sends a signed transaction to every indexer's node at once. Resolves as soon as one has it (accepted, or
/// already had it) with that answer alone; the other requests keep going, so a stuck indexer doesn't hold
/// up the send. Otherwise with every answer, in order of preference.
function pushAll(network: Network, hex: string, txid: string): Promise<Push[]> {
  const bases = indexers(network), results: Push[] = new Array(bases.length);
  let left = bases.length;
  return new Promise((resolve) => bases.forEach((base, i) => void pushOnce(base, hex, txid).then((r) => {
    results[i] = r; left--;
    if (r.kind === "ok" || r.kind === "known") resolve([r]);
    else if (!left) resolve(results);
  })));
}
const REJECTED = /min relay fee|mempool min fee|insufficient fee|inputs-missingorspent|mandatory-script-verify-flag-failed|bad-txns-/i;
async function broadcast(p: Pending) {
  // Persisted before POST. A lost reply leaves this exact transaction available for
  // checking/retry and keeps its inputs reserved; never build a replacement silently.
  const results = await pushAll(p.network, p.hex, p.txid);
  if (results.some((r) => r.kind === "ok" || r.kind === "known")) return "submitted" as const;
  // A verdict only when every node that saw the transaction refused it. One refusing while another didn't
  // answer stays ambiguous: a policy difference between nodes must not hide a transaction that went out.
  const reached = results.filter((r) => r.kind !== "notDelivered");
  if (reached.length && reached.every((r) => r.kind === "error" && REJECTED.test(r.message))) {
    // Spent inputs are also what a retry of this transaction reports once it is mined.
    if (!reached.some((r) => r.kind === "error" && /inputs-missingorspent/i.test(r.message))) return "rejected" as const;
    const state = await pendingState(p.network, p.txid);
    return typeof state === "number" ? "submitted" as const : state === "missing" ? "rejected" as const : "unknown" as const;
  }
  return "unknown" as const;
}
/// The open wallet's addresses this extension knows: the derived ones it signs for, change found on the
/// internal chain, and addresses registered from the indexer's derivation paths.
function ownAddresses(w: Wallet, network: Network) {
  if (w.watch) return new Set([w.watch]);
  const own = new Set(addressMap(xpub(w.mnemonic, network), network).keys());
  for (const a of w.changeAddresses?.[network] || []) own.add(a.toLowerCase());
  for (const a of Object.keys(w.addressPaths?.[network] || {})) own.add(a.toLowerCase());
  return own;
}
/// 重新广播 from 交易详情: send a transaction the indexers already hold to the network again. Sending the
/// same transaction twice is safe, so this needs no password and keeps no record.
async function pushTx(network: Network, hex: string, txid: string): Promise<{ outcome: "sent" | "known" | "rejected" | "unknown" | "notSent"; reason?: string }> {
  if (rawTxid(hex) !== txid) return { outcome: "notSent" };
  const results = await pushAll(network, hex, txid);
  if (results.some((r) => r.kind === "ok")) return { outcome: "sent" };
  if (results.some((r) => r.kind === "known")) return { outcome: "known" };
  const reached = results.filter((r) => r.kind !== "notDelivered");
  if (!reached.length) return { outcome: "notSent" };
  const errors = reached.flatMap((r) => r.kind === "error" ? [r.message] : []);
  return errors.length === reached.length ? { outcome: "rejected", reason: errors[0] } : { outcome: "unknown" };
}
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}
async function handle(m: Message, epoch: number) {
  if (m.command === "account-state" || m.command === "contact-link") return accountState();
  // Signing in waits on the browser's sign-in window outside the queue; its contact sync must not
  // interleave with contact-save/remove, which write the same list.
  if (m.command === "account-login") { await loginAccount(m.importLocal === true); return enqueue(() => syncContacts(() => {})); }
  if (m.command === "account-logout" || m.command === "contact-disconnect") return logoutAccount();
  const stillActive = () => assertEpoch(epoch);
  stillActive();
  if (m.command === "status") return status();
  if (m.command === "touch") {
    const s = await session(); await chrome.storage.session.set({ [SESSION]: { ...s, active: Date.now() } }); return {};
  }
  if (m.command === "generate") return { mnemonic: newMnemonic() };
  if (m.command === "unlock") {
    const e = await envelope(); if (!e) throw new Error("尚未创建钱包。");
    const key = await keyFromPassword(text(m.password), bytes64.decode(e.salt));
    try {
      await open(e, key);
      stillActive();
      await chrome.storage.session.set({ [SESSION]: { key: bytes64.encode(key), active: Date.now() } });
    } finally { key.fill(0); }
    return status();
  }
  // 添加只读钱包 (iOS commitWatchWallet): just an address on the current network, no seed. It needs the
  // wallet unlocked, or, as the first wallet, a new vault like 创建钱包's.
  if (m.command === "watch-add") {
    const e = await envelope();
    let data: VaultData;
    if (e) data = (await loaded()).data;
    else data = { wallets: [], selected: "", network: "mainnet", pending: [] };
    const addr = text(m.address).trim().toLowerCase();
    if (!isAddress(addr, data.network)) throw new Error("watch-address");
    // An address some wallet here already shows just switches to that wallet.
    const existing = data.wallets.find((w) => w.watch === addr || !w.watch && derived(xpub(w.mnemonic, data.network), data.network, 0, 0).address === addr);
    if (existing) {
      if (data.selected !== existing.id) { data.selected = existing.id; await save(data); await chrome.storage.session.remove([SNAPSHOT, REVIEW]); }
      return { ...await status(), existing: existing.name };
    }
    if (data.wallets.length >= 10) throw new Error("最多管理 10 个钱包。");
    const id = crypto.randomUUID();
    data.wallets.push({ id, name: text(m.name).trim().slice(0, 40) || watchName(data), mnemonic: "", receiveIndex: 0, watch: addr });
    data.selected = id;
    stillActive();
    if (e) await save(data);
    else {
      const { envelope: next, key } = await createVault(data, text(m.password));
      try {
        stillActive();
        await chrome.storage.local.set({ [VAULT]: next });
        stillActive();
        await chrome.storage.session.set({ [SESSION]: { key: bytes64.encode(key), active: Date.now() } });
      } finally { key.fill(0); }
    }
    await chrome.storage.session.remove([SNAPSHOT, REVIEW]); return status();
  }
  if (m.command === "create") {
    const mnemonic = checkedMnemonic(text(m.mnemonic)), name = text(m.name).trim().slice(0, 40) || "我的钱包";
    const e = await envelope();
    let data: VaultData;
    if (e) { await session(); data = await passwordData(text(m.password)); }
    else data = { wallets: [], selected: "", network: "mainnet", pending: [] };
    // The Android app, as iOS's commitWallet: a phrase that is already here opens that wallet instead.
    const existing = ANDROID ? data.wallets.find((w) => w.mnemonic === mnemonic) : undefined;
    if (existing) {
      stillActive();
      if (data.selected !== existing.id) { data.selected = existing.id; await save(data); await chrome.storage.session.remove([SNAPSHOT, REVIEW]); }
      return { ...await status(), existing: existing.name };
    }
    if (data.wallets.length >= 10) throw new Error("最多管理 10 个钱包。");
    if (data.wallets.some((w) => w.mnemonic === mnemonic)) throw new Error("这个钱包已经添加。");
    const id = crypto.randomUUID(), added: Wallet = { id, name, mnemonic, receiveIndex: 0 };
    data.wallets.push(added); data.selected = id;
    supersede(data, added);
    stillActive();
    if (e) await save(data);
    else {
      const { envelope: next, key } = await createVault(data, text(m.password));
      try {
        stillActive();
        await chrome.storage.local.set({ [VAULT]: next });
        stillActive();
        await chrome.storage.session.set({ [SESSION]: { key: bytes64.encode(key), active: Date.now() } });
      } finally { key.fill(0); }
    }
    await chrome.storage.session.remove([SNAPSHOT, REVIEW]); return status();
  }
  const { data } = await loaded(), w = data.wallets.find((w) => w.id === data.selected)!;
  if ((m.expectedWalletId !== undefined && m.expectedWalletId !== data.selected) ||
      (m.expectedNetwork !== undefined && m.expectedNetwork !== data.network))
    throw new Error("钱包或网络已切换，请重新操作。");
  if (m.command === "contact-sync") return syncContacts(stillActive);
  // The account's web 钱包 page (Android: through the app page, shared/android-host.ts).
  if (m.command === "web-rows") return webRows(data);
  if (m.command === "watch-apply") {
    const skipped: string[] = [];
    if (!applyWebWallets(data, (m.changes || {}) as Parameters<typeof applyWebWallets>[1], skipped)) return { ...await status(), skipped };
    stillActive();
    if (!data.wallets.length) { await chrome.storage.local.remove(VAULT); await nockForgetAll(); return { ...await lock(), skipped }; }
    await save(data); await chrome.storage.session.remove([SNAPSHOT, REVIEW]); return { ...await status(), skipped };
  }
  // 移除只读钱包: only the address leaves this device, so no password (iOS: a confirmation only).
  if (m.command === "watch-remove") {
    const target = data.wallets.find((x) => x.id === m.id);
    if (!target?.watch) throw new Error("钱包不存在。");
    data.wallets = data.wallets.filter((x) => x.id !== target.id);
    if (!data.wallets.length) { await chrome.storage.local.remove(VAULT); await nockForgetAll(); return lock(); }
    if (data.selected === target.id) { data.selected = data.wallets[0].id; await chrome.storage.session.remove([SNAPSHOT, REVIEW]); }
    await save(data); return status();
  }
  // A read-only wallet has no keys: nothing that signs, derives or reveals a phrase works on it.
  if (w.watch && (m.command.startsWith("nock-") || ["receive", "backup", "prepare", "send", "retry", "discard", "fee"].includes(m.command))) throw new Error("只读钱包不能转账");
  if (m.command.startsWith("nock-")) return nock(m, w, stillActive);
  // Android home-screen widget: the public key and change addresses it refreshes the balance from. A read-only
  // wallet hands over its address instead (the widget reads either kind, like iOS WidgetFetch).
  if (ANDROID && m.command === "widget-keys") return w.watch ? { xpub: w.watch, changeAddresses: [] } : { xpub: xpub(w.mnemonic, data.network), changeAddresses: w.changeAddresses?.[data.network] || [] };
  if (m.command === "contact-save" || m.command === "contact-remove") {
    const raw = (await chrome.storage.local.get(CONTACTS))[CONTACTS];
    const contacts = m.command === "contact-save"
      ? saveContact(raw, { id: text(m.id) || undefined, name: text(m.name), address: text(m.address), note: text(m.note) }, data.network)
      : removeContact(raw, text(m.id));
    stillActive();
    await chrome.storage.local.set({ [CONTACTS]: contacts });
    return {};
  }
  if (m.command === "select" || m.command === "network") {
    if (m.command === "select") {
      if (!data.wallets.some((w) => w.id === m.id)) throw new Error("钱包不存在。"); data.selected = text(m.id);
    } else {
      if (!["mainnet", "testnet"].includes(text(m.network))) throw new Error("网络无效。"); data.network = m.network as Network;
    }
    await save(data); await chrome.storage.session.remove([SNAPSHOT, REVIEW]); return status();
  }
  if (m.command === "rename") {
    const name = text(m.name).trim(); if (!name || name.length > 40) throw new Error("钱包名称应为 1–40 个字符。");
    // The Android wallet list renames any wallet, as iOS's 管理钱包 does; otherwise the selected one.
    const target = ANDROID && m.id ? data.wallets.find((x) => x.id === m.id) : w;
    if (!target) throw new Error("钱包不存在。");
    target.name = name; await save(data); return status();
  }
  if (m.command === "receive") { w.receiveIndex = (w.receiveIndex + 1) % 10; await save(data); return status(); }
  // The iOS app's 回到主地址 (and its relaunch back to #0).
  if (ANDROID && m.command === "receive-main") { if (w.receiveIndex) { w.receiveIndex = 0; await save(data); } return status(); }
  if (m.command === "backup") {
    const verified = await passwordData(text(m.password));
    stillActive(); await session();
    return { mnemonic: verified.wallets.find((x) => x.id === w.id)!.mnemonic };
  }
  if (m.command === "delete") {
    await passwordData(text(m.password));
    stillActive(); await session();
    // The Android app's 管理钱包 removes any wallet without opening it first, as iOS's does; otherwise the selected one.
    const target = ANDROID && m.id ? data.wallets.find((x) => x.id === m.id) : w;
    if (!target) throw new Error("钱包不存在。");
    if (text(m.name) !== target.name) throw new Error("请输入准确的钱包名称。");
    if (data.pending.some((p) => p.walletId === target.id)) throw new Error("此钱包仍有待确认交易，请先核对链上状态。");
    data.wallets = data.wallets.filter((x) => x.id !== target.id);
    if (!data.wallets.length) { await chrome.storage.local.remove(VAULT); await nockForgetAll(); return lock(); }
    if (data.selected === target.id) { data.selected = data.wallets[0].id; await save(data); await chrome.storage.session.remove([SNAPSHOT, REVIEW]); }
    else await save(data);
    // The same seed's NOCK side goes with it: its address, history and sends in flight.
    await nockForget(target.id);
    return status();
  }
  if (m.command === "password") {
    await passwordData(text(m.password));
    const { envelope: next, key } = await createVault(data, text(m.nextPassword));
    try {
      stillActive();
      await chrome.storage.local.set({ [VAULT]: next });
      stillActive();
      await chrome.storage.session.set({ [SESSION]: { key: bytes64.encode(key), active: Date.now() } });
    } finally { key.fill(0); }
    await chrome.storage.session.remove(REVIEW); return status();
  }
  if (m.command === "refresh") { await refresh({ more: m.more === true, scan: m.scan === true }); return status(); }
  if (m.command === "sends") { await refreshSends(m.more === true); return status(); }
  if (m.command === "fee") {
    // From the index the balance on screen came from, like the native app's send screen.
    const shown = (await chrome.storage.session.get(SNAPSHOT))[SNAPSHOT] as Snapshot | undefined;
    return estimateFee(data.network, shown?.walletId === w.id && shown.network === data.network ? shown.indexer : undefined);
  }
  if (m.command === "tx-detail" || m.command === "tx-rebroadcast") {
    const txid = text(m.txid);
    if (!/^[0-9a-f]{64}$/.test(txid)) throw new Error("请输入交易 ID：64 位，由 0–9 和 a–f 组成。");
    // Every indexer at once; the copy furthest along is shown (on a tie the first, ours). Not found when one
    // says so and none has it: ours answers 503 while it catches up, which says nothing.
    const copies = await txCopies(data.network, txid);
    stillActive();
    const own = ownAddresses(w, data.network);
    let best: { tx: TxDetail; raw: Record<string, unknown> } | undefined;
    for (const c of copies) {
      const tx = c.state === "found" ? txDetail(c.raw, txid, own) : null;
      if (tx && (!best || tx.confirmations > best.tx.confirmations)) best = { tx, raw: (c as { raw: Record<string, unknown> }).raw };
    }
    if (!best) {
      if (!copies.some((c) => c.state === "missing")) throw new Error("操作未完成，请重试。");
      if (m.command === "tx-detail") return { found: false };
      throw new Error("没有找到这笔交易。刚发出的交易可能要稍等片刻才能查到。");
    }
    if (m.command === "tx-detail") return { found: true, tx: best.tx };
    // Mined since the page was drawn: the network has it.
    if (best.tx.confirmations > 0) return { outcome: "known" };
    // The signed bytes of any copy that has them (an indexer may omit them); pushTx checks they are this transaction.
    const signed = [best.raw, ...copies.flatMap((c) => c.state === "found" ? [c.raw] : [])].map((raw) => typeof raw.hex === "string" ? raw.hex.toLowerCase() : "").find((hex) => hex && rawTxid(hex) === txid);
    if (best.tx.coinbase || !signed) throw new Error("操作未完成，请重试。");
    return pushTx(data.network, signed, txid);
  }
  if (m.command === "prepare") {
    if (m.donation === true && !canDonate(data.network, derived(xpub(w.mnemonic, data.network), data.network, 0, 0).address!, derived(xpub(w.mnemonic, data.network), data.network, 0, w.receiveIndex).address!)) throw new Error("当前钱包不能捐赠。");
    const snapshot = await refresh({ scan: m.recovery === true });
    const refreshed = (await loaded()).data;
    const reserved = new Set(refreshed.pending.filter((p) => p.network === data.network).flatMap((p) => p.inputs));
    const utxos = snapshot.utxos.filter((u) => (u.confirmations || 0) > 0 && !reserved.has(outpoint(u)) && (m.recovery !== true || snapshot.changeAddresses.includes(u.address || "")));
    if (m.recovery === true && !utxos.length) throw new Error("没有可归集的已确认找零。");
    const fee = Number(m.fee);
    const amount = m.donation === true ? donationAmount(text(m.amount)) : m.max === true || m.recovery === true ? maxAmount(utxos, fee) : parseAmount(text(m.amount));
    // iOS 找回搁浅的找零 can send to another address too (Android: recoveryTo); otherwise the main address.
    const recoveryTo = ANDROID && m.recovery === true && m.recoveryTo ? text(m.recoveryTo).trim().toLowerCase() : "";
    const to = m.recovery === true ? recoveryTo || derived(xpub(w.mnemonic, data.network), data.network, 0, 0).address! : m.donation === true ? DONATION_ADDRESS : text(m.to).trim();
    const plan = planTransaction(xpub(w.mnemonic, data.network), data.network, to, amount, fee, utxos);
    const review: Review = { id: crypto.randomUUID(), walletId: w.id, network: data.network, to: plan.to, amount: amount.toString(), fee: plan.fee.toString(), change: plan.change.toString(), feePerKB: fee, utxos: plan.selected, expires: Date.now() + 3 * 60000 };
    if (m.donation === true) review.donation = true;
    await chrome.storage.session.set({ [REVIEW]: review });
    return { ...review, utxos: undefined, changeAddress: plan.changeAddress };
  }
  if (m.command === "send") {
    const review = (await chrome.storage.session.get(REVIEW))[REVIEW] as Review | undefined;
    if (!review || review.id !== m.id || review.expires < Date.now() || review.walletId !== w.id || review.network !== data.network) throw new Error("交易预览已过期，请重新确认。");
    if (review.donation && (review.to !== DONATION_ADDRESS || BigInt(review.amount) < 100000000n || !canDonate(data.network, derived(xpub(w.mnemonic, data.network), data.network, 0, 0).address!, derived(xpub(w.mnemonic, data.network), data.network, 0, w.receiveIndex).address!))) throw new Error("当前钱包不能捐赠。");
    await passwordData(text(m.password));
    stillActive();
    const snapshot = await refresh(), current = new Map(snapshot.utxos.map((u) => [outpoint(u), u]));
    for (const u of review.utxos) { const live = current.get(outpoint(u)); if (!live || live.value !== u.value || live.address !== u.address || !live.confirmations) throw new Error("可用输入已变化，请重新生成预览。"); }
    const plan = planTransaction(xpub(w.mnemonic, data.network), data.network, review.to, BigInt(review.amount), review.feePerKB, review.utxos);
    if (plan.fee.toString() !== review.fee || plan.change.toString() !== review.change) throw new Error("交易费用已变化，请重新确认。");
    const signed = signTransaction(w.mnemonic, data.network, plan);
    const latest = (await loaded()).data;
    const p: Pending = { ...signed, walletId: w.id, network: data.network, to: review.to, amount: review.amount, fee: review.fee, inputs: review.utxos.map(outpoint), time: Date.now(), status: "unknown" };
    if (latest.pending.some((old) => old.network === p.network && old.inputs.some((key) => p.inputs.includes(key)))) throw new Error("这些输入已有待确认交易。");
    latest.pending.push(p); await save(latest); await chrome.storage.session.remove(REVIEW);
    stillActive(); await session();
    p.status = await broadcast(p); await save(latest);
    return { ...await status(), sent: p.txid, outcome: p.status };
  }
  if (m.command === "check" || m.command === "retry" || m.command === "discard") {
    const p = data.pending.find((p) => p.txid === m.txid && p.walletId === w.id && p.network === data.network);
    if (!p) throw new Error("待确认交易不存在。");
    if (m.command === "discard") {
      if (m.acknowledge !== true) throw new Error("请确认移除记录的风险。");
      await passwordData(text(m.password));
      stillActive(); await session();
      data.pending = data.pending.filter((x) => x !== p);
      await chrome.storage.session.remove(REVIEW);
    } else if (m.command === "retry") {
      await passwordData(text(m.password));
      stillActive(); await session();
      p.status = await broadcast(p);
    }
    else {
      const state = await pendingState(p.network, p.txid);
      stillActive();
      if (state === null) throw new Error("链上服务暂时不可用。");
      // Not found alone cannot prove a broadcast failed. Keep its reservation
      // until the user explicitly discards it, including rejected transactions.
      if (state === "missing") { if (p.status !== "rejected") p.status = "unknown"; }
      else if (state > 0) data.pending = data.pending.filter((x) => x !== p);
      else p.status = "submitted";
    }
    await save(data); return status();
  }
  throw new Error("操作无效。");
}
/// The open wallet's NOCK (Nockchain) side, from the same seed (nock/service.ts). These run outside the PRL
/// queue: a slow Nockchain node must not hold up PRL, and the NOCK service orders its own changes.
async function nock(m: Message, w: Wallet, stillActive: () => void) {
  switch (m.command) {
    case "nock-status": return nockStatus(w.id);
    case "nock-refresh": return nockRefresh(w.id, w.mnemonic, typeof m.stale === "number" && Number.isFinite(m.stale) ? m.stale : 0, m.history === true);
    case "nock-shown": return nockShown(w.id, w.mnemonic);
    case "nock-check": return nockCheck(w.id, w.mnemonic, text(m.address));
    case "nock-prepare": return nockPrepare(w.id, w.mnemonic, text(m.to), text(m.amount), m.max === true);
    case "nock-max": return nockMax(w.id, w.mnemonic, text(m.to));
    // Signed when prepared; it leaves the device only after the password (Android: the lock screen) again.
    case "nock-send": return nockSend(w.id, text(m.id), async () => { await passwordData(text(m.password)); stillActive(); await session(); }, stillActive);
  }
  throw new Error("操作无效。");
}
// Only our packaged wallet page can invoke the signing interface. No web-page
// provider, content script, externally_connectable route or arbitrary URL relay.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url?.split("?")[0].split("#")[0] !== chrome.runtime.getURL("index.html") || !message || typeof message.command !== "string") return false;
  if (message.command === "lock") { lock().then((data) => reply({ ok: true, data }), () => reply({ ok: false, error: "锁定失败。" })); return true; }
  const epoch = lockEpoch;
  // Transaction lookups and the list of sends only read: they neither wait behind a refresh or send nor hold one up.
  const independent = ["account-login", "account-state", "contact-link", "sends", "tx-detail", "tx-rebroadcast"].includes(message.command) || message.command.startsWith("nock-");
  const work = independent ? handle(message, epoch) : enqueue(() => handle(message, epoch));
  work.then((data) => reply({ ok: true, data }), (error) => reply({ ok: false, error: error instanceof Error ? error.message : "操作失败。" }));
  return true;
});
async function setup() {
  await chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  if (!await chrome.alarms.get("wallet.lock")) await chrome.alarms.create("wallet.lock", { periodInMinutes: 1 });
}
chrome.runtime.onInstalled.addListener(() => { void setup(); });
chrome.runtime.onStartup.addListener(() => { void lock(); void setup(); });
chrome.alarms.onAlarm.addListener(() => { void session().catch(() => {}); });
void setup();
