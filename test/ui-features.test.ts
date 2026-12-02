import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as wallet from "../src/wallet.ts";
import * as market from "../src/market.ts";
import * as contacts from "../src/contacts.ts";
import * as donation from "../src/donation.ts";
import * as webLinks from "../src/web-links.ts";
import * as featureCopy from "../src/feature-copy.ts";
import * as securityOverview from "../shared/security-overview.ts";
import * as accountCopy from "../shared/account-copy.ts";
import * as i18n from "../src/i18n/index.ts";
import * as transactions from "../src/transactions.ts";
import * as receipt from "../src/receipt.ts";
import androidCopy from "../src/android/copy.json" with { type: "json" };
const vectors = JSON.parse(readFileSync(new URL("./native-vectors.json", import.meta.url), "utf8"));
const compiled = ts.transpileModule(readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
// A BIP39 test vector with eleven different words, for the phrase check.
const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const base = { exists: true, locked: false, selected: "one", network: "mainnet", wallets: [{ id: "one", name: "A", address: vectors.addresses[0], primaryAddress: vectors.addresses[0], index: 0 }], pending: [] };
type Element = { type: any; props: any };
function mount(view: any = base, raw: any[] = [], android?: { deviceSecret: (title: string) => Promise<string> }) {
  const hooks: any[] = []; let cursor = 0, root: Element;
  const calls: any[] = [];
  const React = {
    createElement: (type: any, props: any, ...children: any[]) => ({ type, props: { ...props, children } }),
    useState(initial: any) { const at = cursor++; if (!(at in hooks)) hooks[at] = at === 2 ? view : Array.isArray(initial) ? raw : typeof initial === "function" ? initial() : initial; return [hooks[at], (value: any) => { hooks[at] = typeof value === "function" ? value(hooks[at]) : value; }]; },
    useRef(initial: any) { const at = cursor++; return hooks[at] ||= { current: initial }; }, useEffect() {},
  };
  vm.runInNewContext(compiled, {
    exports: {}, URLSearchParams, crypto, FormData: class { get() { return null; } }, document: { getElementById: () => ({}) }, navigator: { languages: ["zh-CN"] },
    // The Android build: main.tsx reads __PEARL_ANDROID__, and the vault password comes from the shell's fingerprint prompt.
    __PEARL_ANDROID__: !!android,
    chrome: { i18n: { getUILanguage: () => "zh-CN" }, runtime: { getManifest: () => ({ version: "0.2.0" }), async sendMessage(message: any) {
      calls.push(message); return { ok: true, data: message.command === "generate" ? { mnemonic: PHRASE } : ["select", "rename", "watch-remove", "delete"].includes(message.command) ? view : message.command === "fee" ? { fee: 50000, estimated: true } : message.donation ? { id: "review", to: donation.DONATION_ADDRESS, donation: true, network: "mainnet", amount: "500000000", fee: "12300", change: "1000" } : { id: "send", to: vectors.cases[0].to, network: "mainnet", amount: "123456789000", fee: "600000", change: "0" } };
    } } },
    require: (name: string) => name === "react" ? React : name === "react-dom/client" ? { createRoot: () => ({ render: (element: Element) => { root = element; } }) } : android && name.includes("android/native.ts") ? { ...android, walletCopy: () => ({ ...androidCopy["zh-Hans"], confirmNote: "Fingerprint" }), secureScreen() {}, forgetDeviceSecret: async () => {}, openSecuritySettings() {}, publishWalletWidget() {}, BridgeError: class extends Error {} } : android && name.includes("android-host.ts") ? { pearlHost: () => undefined } : name.includes("UpdateBanner.tsx") ? { useAndroidUpdate: () => ({ latest: undefined, dismiss() {} }), UpdateBanner: "UpdateBanner" } : name.includes("SendReceipt.tsx") ? { SendReceipt: "SendReceipt" } : name.includes("receipt.ts") ? receipt : name.includes("wallet.ts") ? wallet : name.includes("chain.ts") ? { origin: () => "https://unused.invalid" } : name.includes("i18n/") ? i18n : name.includes("market.ts") ? market : name.includes("feature-copy.ts") ? featureCopy : name.includes("contacts.ts") ? contacts : name.includes("donation.ts") ? donation : name.includes("web-links.ts") ? webLinks : name.includes("security-overview.ts") ? securityOverview : name.includes("account-copy.ts") ? accountCopy : name.includes("transactions.ts") ? transactions : {},
  });
  return { render: () => { cursor = 0; return root.type(); }, calls };
}
function all(tree: Element, predicate: (e: Element) => boolean): Element[] {
  if (!tree || typeof tree !== "object") return [];
  return [...(predicate(tree) ? [tree] : []), ...[tree.props?.children].flat(Infinity).flatMap((child) => all(child, predicate))];
}
const content = (tree: Element): string => [tree?.props?.children].flat(Infinity).map((child) => typeof child === "object" ? content(child) : child ?? "").join("");
const button = (tree: Element, text: string) => all(tree, (e) => e.type === "button" && content(e) === text)[0];
const tick = () => new Promise((resolve) => setImmediate(resolve));
test("donation UI stays closed until clicked; its receipt is the fixed developer address with fee/total and no fiat", async () => {
  const app = mount(); assert.equal(app.calls.length, 0);
  button(app.render(), "支持开发者").props.onClick(); await tick();
  assert.deepEqual(app.calls.map((m) => m.command), ["fee"]);
  button(app.render(), "5 PRL").props.onClick(); await tick();
  assert.equal(app.calls[1].command, "prepare"); assert.equal(app.calls[1].donation, true); assert.equal(app.calls[1].amount, "5");
  const receipts = all(app.render(), (e) => e.type === "SendReceipt");
  assert.equal(receipts.length, 1); assert.equal(receipts[0].props.review.to, donation.DONATION_ADDRESS); assert.equal(receipts[0].props.review.donation, true);
  assert.equal(receipts[0].props.payee, undefined); assert.equal(receipts[0].props.lang, "zh-Hans");
  assert.ok(button(app.render(), "确认捐赠"));
  assert.equal(all(app.render(), (e) => e.type === "dialog").some((e) => content(e).includes("$")), false);
  assert.equal(app.calls.some((m) => m.command === "send"), false);
});
test("a send previews as a receipt: the contact's name, and the amount on the confirm button", async () => {
  const app = mount(base, [{ id: "contact", name: "Saved name", address: vectors.cases[0].to, note: "" }]);
  all(app.render(), (e) => e.type === "button" && e.props?.["aria-label"] === "↑ 转账")[0].props.onClick(); await tick();
  all(all(app.render(), (e) => e.type === "dialog")[0], (e) => e.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: {} }); await tick();
  assert.equal(app.calls.at(-1).command, "prepare");
  const tree = app.render(), receipt = all(tree, (e) => e.type === "SendReceipt")[0];
  assert.equal(receipt.props.review.to, vectors.cases[0].to); assert.equal(receipt.props.payee, "Saved name");
  assert.ok(button(tree, "确认发送 1,234.56789 PRL")); assert.ok(button(tree, "返回修改"));
  assert.equal(all(tree, (e) => e.props?.className === "receipt-actions").length, 1);
});
test("send: the address book lists your other wallets (not read-only ones) before contacts, and names a pasted one", async () => {
  const view = { ...base, wallets: [...base.wallets,
    { id: "two", name: "Cold", address: vectors.addresses[2], primaryAddress: vectors.addresses[1], index: 3 },
    { id: "three", name: "Watched", address: vectors.addresses[3], primaryAddress: vectors.addresses[3], index: 0, watch: true }] };
  const app = mount(view, [{ id: "contact", name: "Saved name", address: vectors.cases[0].to, note: "" }]);
  all(app.render(), (e) => e.type === "button" && e.props?.["aria-label"] === "↑ 转账")[0].props.onClick(); await tick();
  const select = all(app.render(), (e) => e.type === "select" && e.props?.["aria-label"] === "地址簿")[0];
  const groups = all(select, (e) => e.type === "optgroup");
  assert.deepEqual(groups.map((g) => g.props.label), ["我的钱包", "通讯录"]);
  assert.deepEqual(all(groups[0], (e) => e.type === "option").map((o) => o.props.value), [vectors.addresses[1]]);
  assert.deepEqual(all(groups[1], (e) => e.type === "option").map((o) => o.props.value), [vectors.cases[0].to]);
  assert.equal(content(all(select, (e) => e.type === "option")[0]), "选择收款人");
  select.props.onChange({ target: { value: vectors.addresses[1] } });
  let tree = app.render();
  assert.equal(content(all(tree, (e) => e.props?.className === "payee")[0]), "钱包「Cold」");
  assert.equal(button(tree, "保存到地址簿"), undefined);
  all(tree, (e) => e.type === "input" && e.props?.["aria-label"] === "收款地址")[0].props.onChange({ target: { value: vectors.cases[0].to } });
  tree = app.render();
  assert.equal(content(all(tree, (e) => e.props?.className === "payee")[0]), "Saved name");
});
test("send: with no other wallet the address book is the contact list as before", async () => {
  const app = mount(base, [{ id: "contact", name: "Saved name", address: vectors.cases[0].to, note: "" }]);
  all(app.render(), (e) => e.type === "button" && e.props?.["aria-label"] === "↑ 转账")[0].props.onClick(); await tick();
  const select = all(app.render(), (e) => e.type === "select" && e.props?.["aria-label"] === "地址簿")[0];
  assert.equal(all(select, (e) => e.type === "optgroup").length, 0);
  assert.deepEqual(all(select, (e) => e.type === "option").map(content), ["选择联系人", `Saved name · ${vectors.cases[0].to.slice(0, 10)}…${vectors.cases[0].to.slice(-6)}`]);
});
test("Android: a second tap on confirm before the fingerprint prompt shows doesn't ask again or send twice", async () => {
  const asked: string[] = []; let grant!: (secret: string) => void;
  const app = mount(base, [], { deviceSecret: (title) => { asked.push(title); return new Promise((resolve) => { grant = resolve; }); } });
  const submit = () => all(all(app.render(), (e) => e.type === "dialog")[0], (e) => e.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: {} });
  all(app.render(), (e) => e.type === "button" && e.props?.["aria-label"] === "↑ 转账")[0].props.onClick(); await tick();
  submit(); await tick(); assert.equal(all(app.render(), (e) => e.type === "SendReceipt").length, 1);
  submit(); submit(); await tick();
  assert.deepEqual(asked, ["确认并发送"]); assert.equal(app.calls.some((m) => m.command === "send"), false);
  grant("s".repeat(43)); await tick(); await tick();
  const sends = app.calls.filter((m) => m.command === "send");
  assert.equal(sends.length, 1); assert.equal(sends[0].password, "s".repeat(43)); assert.equal(sends[0].id, "send");
});
test("testnet/developer wallets hide donation; testnet hides invalid web deep links", () => {
  assert.equal(button(mount({ ...base, network: "testnet" }).render(), "支持开发者"), undefined);
  assert.equal(all(mount({ ...base, network: "testnet" }).render(), (e) => e.props?.className === "web-links").length, 0);
  assert.equal(button(mount({ ...base, wallets: [{ ...base.wallets[0], primaryAddress: donation.DONATION_ADDRESS }] }).render(), "支持开发者"), undefined);
});
const historyView = { ...base, snapshot: { balance: "100000000", pending: "0", time: 1, history: [{ txid: "11".repeat(32), delta: "100000000", address: vectors.cases[0].to, sent: false, time: 1, confirmations: 2 }, { txid: "22".repeat(32), delta: "-1000", address: "", sent: true, time: 1, confirmations: 1 }] } };
const dialogTitle = (tree: Element) => content(all(all(tree, (e) => e.props?.className === "dialog-title")[0], (e) => e.type === "h2")[0]);
test("Android: recent transaction rows open the same transaction detail as the full history", () => {
  const app = mount(historyView, [], { deviceSecret: async () => "unused-test-secret" });
  const rows = all(app.render(), (e) => e.type === "button" && e.props?.className === "recent-row");
  assert.equal(rows.length, 2);
  rows[0].props.onClick();
  assert.equal(dialogTitle(app.render()), "交易详情");
});
test("history renders contact names and copy controls separately from opening the transaction details", () => {
  const app = mount(historyView, [{ id: "contact", name: "Saved name", address: vectors.cases[0].to, note: "" }]);
  button(app.render(), "交易记录").props.onClick();
  const tree = app.render(); assert.equal(all(tree, (e) => e.props?.className === "peer").length, 1);
  assert.equal(content(tree).includes("Saved name"), true);
  assert.ok(button(tree, "复制"));
  // Each row shows its txid with its own copy button and opens 交易详情; explorer links live in the details.
  assert.equal(all(tree, (e) => e.type === "button" && e.props?.["aria-label"] === "复制交易 ID").length, 2);
  assert.equal(all(tree, (e) => e.type === "button" && e.props?.["aria-label"] === "交易详情").length, 2);
  assert.equal(all(tree, (e) => e.type === "a" && e.props?.href?.includes("/tx/")).length, 0);
});
test("a history row opens its details; the lookup takes a txid or explorer link and refuses anything else", () => {
  const app = mount(historyView);
  button(app.render(), "交易记录").props.onClick();
  const rows = all(app.render(), (e) => e.type === "article" && e.props?.className === "transaction");
  // A click on the row opens it; one on its copy buttons doesn't.
  rows[1].props.onClick({ target: { closest: () => ({}) } }); assert.equal(dialogTitle(app.render()), "");
  rows[1].props.onClick({ target: { closest: () => null } });
  const tree = app.render(); assert.equal(dialogTitle(tree), "交易详情");
  const detail = () => all(app.render(), (e) => typeof e.props?.txid === "string" && typeof e.props?.load === "function");
  assert.deepEqual(detail().map((e) => [e.props.txid, e.props.explorer]), [["22".repeat(32), "https://unused.invalid/tx/" + "22".repeat(32)]]);
  assert.equal(detail()[0].props.label(vectors.addresses[0], true), "A");
  all(tree, (e) => e.props?.["aria-label"] === "关闭")[0].props.onClick();
  all(app.render(), (e) => e.props?.["aria-label"] === "交易查询")[0].props.onClick();
  assert.equal(dialogTitle(app.render()), "交易查询"); assert.equal(detail().length, 0);
  const input = () => all(app.render(), (e) => e.type === "input" && e.props?.["aria-label"] === "交易 ID（txid）或区块浏览器链接")[0];
  const submit = () => all(all(app.render(), (e) => e.type === "dialog")[0], (e) => e.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: {} });
  input().props.onChange({ target: { value: "not a txid" } }); submit();
  assert.equal(content(app.render()).includes("请输入交易 ID：64 位，由 0–9 和 a–f 组成。"), true); assert.equal(detail().length, 0);
  input().props.onChange({ target: { value: ` https://blockbook.pearlresearch.ai/tx/${"AB".repeat(32)} ` } }); submit();
  assert.equal(content(app.render()).includes("请输入交易 ID"), false);
  assert.equal(input().props.value, "ab".repeat(32)); assert.deepEqual(detail().map((e) => e.props.txid), ["ab".repeat(32)]);
  assert.equal(app.calls.length, 0, "the details component does its own loading");
});
test("settings open the Security Overview, which returns to settings and lists the public repositories", () => {
  const app = mount();
  const title = () => content(all(all(app.render(), (e) => e.props?.className === "dialog-title")[0], (e) => e.type === "h2")[0]);
  all(app.render(), (e) => e.props?.id === "wallet-settings")[0].props.onClick();
  assert.equal(title(), "钱包设置");
  button(app.render(), "安全性说明").props.onClick();
  assert.equal(title(), "安全性说明");
  const overview = all(app.render(), (e) => e.props?.sections !== undefined)[0];
  assert.equal(overview.props.sections, securityOverview.extensionSecurity);
  assert.equal(overview.props.lang, "zh-Hans");
  assert.equal(button(app.render(), "安全性说明"), undefined);
  button(app.render(), "返回设置").props.onClick();
  assert.equal(title(), "钱包设置");
  const repos = securityOverview.extensionSecurity.flatMap((s) => s.repos || []);
  assert.deepEqual(repos.map((r) => r.url), ["https://github.com/terryops/prl-hub-wallet", "https://github.com/terryops/prl-hub", "https://github.com/terryops/prl-hub-web", "https://github.com/terryops/prl-hub-server"]);
});
// The Android app's add / manage wallets, as the iOS app's (WalletSwitcher.swift, Onboarding.swift).
const words = PHRASE.split(" ");
const dialogOf = (tree: Element, className?: string) => all(tree, (e) => e.type === "dialog" && e.props?.className === className)[0];
const submitIn = (tree: Element) => all(dialogOf(tree), (e) => e.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: {} });
test("Android: 创建钱包 asks for the name first, makes the phrase only on 生成助记词, steps back, and checks three words before saving", async () => {
  const asked: string[] = [];
  const app = mount({ exists: false, locked: true }, [], { deviceSecret: async (title) => { asked.push(title); return "s".repeat(43); } });
  // The welcome screen (iOS WelcomeView): 创建新钱包, 用助记词恢复钱包, the read-only link.
  for (const label of ["创建新钱包", "用助记词恢复钱包", "添加只读钱包"]) assert.ok(button(app.render(), label), label);
  button(app.render(), "创建新钱包").props.onClick();
  let tree = app.render();
  assert.equal(dialogTitle(tree), "创建钱包");
  assert.equal(content(dialogOf(tree)).includes("步骤 1 / 3"), true);
  assert.equal(all(tree, (e) => e.type === "input" && e.props?.["aria-label"] === "钱包名称")[0].props.value, "Pearl Wallet");
  assert.equal(button(tree, "上一步"), undefined, "no 上一步 on the first step");
  assert.equal(all(tree, (e) => e.props?.className === "seed-grid").length, 0);
  assert.equal(app.calls.some((m) => m.command === "generate"), false, "no phrase before 生成助记词");
  // 生成助记词 → the phrase (12 words, no copy button).
  submitIn(tree); await tick();
  tree = app.render();
  assert.deepEqual(app.calls.map((m) => m.command), ["generate"]);
  assert.equal(content(dialogOf(tree)).includes("步骤 2 / 3"), true);
  assert.deepEqual(all(tree, (e) => e.props?.className === "seed-word").map(content), words);
  assert.equal(all(dialogOf(tree), (e) => e.type === "button" && /复制/.test(content(e))).length, 0);
  // 上一步 drops the phrase; 生成助记词 makes a new one.
  button(tree, "上一步").props.onClick();
  tree = app.render();
  assert.equal(content(dialogOf(tree)).includes("步骤 1 / 3"), true); assert.equal(all(tree, (e) => e.props?.className === "seed-word").length, 0);
  submitIn(tree); await tick();
  assert.equal(app.calls.filter((m) => m.command === "generate").length, 2);
  button(app.render(), "我已安全备份").props.onClick();
  tree = app.render();
  assert.equal(content(dialogOf(tree)).includes("步骤 3 / 3"), true);
  const groups = () => all(dialogOf(app.render()), (e) => e.props?.role === "group");
  assert.equal(groups().length, 3);
  for (const g of groups()) assert.equal(all(g, (e) => e.type === "button").length, 3, "three choices per word, as iOS");
  const confirm = () => button(app.render(), "确认并创建");
  assert.equal(confirm().props.disabled, true, "确认并创建 waits for all three");
  // One wrong word: refused, and nothing is saved.
  groups().forEach((g, n) => {
    const position = Number(g.props["aria-labelledby"].slice(5)), right = words[position];
    const pick = all(g, (e) => e.type === "button" && (n === 0 ? content(e) !== right : content(e) === right))[0];
    pick.props.onClick();
  });
  assert.equal(confirm().props.disabled, false);
  confirm().props.onClick(); await tick();
  assert.equal(content(app.render()).includes("选择有误，请重试"), true);
  assert.deepEqual(asked, []); assert.equal(app.calls.some((m) => m.command === "create"), false);
  const first = groups()[0], position = Number(first.props["aria-labelledby"].slice(5));
  all(first, (e) => e.type === "button" && content(e) === words[position])[0].props.onClick();
  assert.equal(content(app.render()).includes("选择有误，请重试"), false);
  confirm().props.onClick(); await tick(); await tick();
  assert.deepEqual(asked, ["保存钱包"]);
  const create = app.calls.find((m) => m.command === "create");
  assert.equal(create.mnemonic, PHRASE); assert.equal(create.name, "Pearl Wallet"); assert.equal(create.password, "s".repeat(43));
});
test("Android: 恢复钱包 needs 12 or 24 words and hands the phrase to the vault as typed", async () => {
  const app = mount({ exists: false, locked: true }, [], { deviceSecret: async () => "s".repeat(43) });
  button(app.render(), "用助记词恢复钱包").props.onClick();
  let tree = app.render();
  assert.equal(dialogTitle(tree), "恢复钱包");
  const save = () => all(dialogOf(app.render()), (e) => e.type === "button" && /恢复钱包/.test(content(e)) && e.props?.className === "primary wide")[0];
  assert.equal(save().props.disabled, true);
  all(tree, (e) => e.type === "textarea")[0].props.onChange({ target: { value: words.slice(0, 11).join(" ") } });
  assert.equal(save().props.disabled, true); assert.equal(content(app.render()).includes("已输入 11 个词"), true);
  all(app.render(), (e) => e.type === "textarea")[0].props.onChange({ target: { value: `  ${words.join("\n")} ` } });
  assert.equal(save().props.disabled, false);
  submitIn(app.render()); await tick(); await tick();
  assert.equal(app.calls.find((m) => m.command === "create").mnemonic, `  ${words.join("\n")} `, "the vault normalizes the phrase");
});
test("Android: the switcher lists every wallet with 添加钱包 and 管理钱包; 管理钱包 switches, renames and removes in alerts", async () => {
  const asked: string[] = [];
  const view = { ...base, wallets: [base.wallets[0], { id: "two", name: "Watched", address: vectors.addresses[1], primaryAddress: vectors.addresses[1], index: 0, watch: true }, { id: "three", name: "C", address: vectors.addresses[2], primaryAddress: vectors.addresses[2], index: 0 }] };
  const app = mount(view, [], { deviceSecret: async (title) => { asked.push(title); return "s".repeat(43); } });
  let tree = app.render();
  // The wallet page keeps no 管理钱包 grid: its actions are in the switcher and 设置 → 钱包与安全, as on iOS.
  assert.equal(all(tree, (e) => e.props?.className === "manage-grid").length, 0);
  all(tree, (e) => e.props?.id === "wallet-switcher")[0].props.onClick();
  tree = app.render();
  const items = all(tree, (e) => e.props?.role === "menuitemradio");
  assert.deepEqual(items.map((e) => [content(all(e, (x) => x.type === "strong")[0]), e.props["aria-checked"]]), [["A", true], ["Watched", false], ["C", false]]);
  assert.equal(content(items[1]).includes("只读 · "), true);
  assert.deepEqual(all(tree, (e) => e.props?.role === "menuitem").map(content), ["添加钱包", "管理钱包"]);
  all(tree, (e) => e.props?.role === "menuitem")[0].props.onClick();
  tree = app.render();
  assert.equal(dialogTitle(tree), "添加钱包");
  for (const label of ["创建新钱包", "用助记词恢复钱包", "添加只读钱包"]) assert.ok(button(tree, label), label);
  // 创建新钱包 from here: back (and ×) return to 添加钱包.
  button(tree, "创建新钱包").props.onClick();
  tree = app.render();
  assert.equal(dialogTitle(tree), "创建钱包");
  all(tree, (e) => e.props?.className === "icon-button dialog-back")[0].props.onClick();
  assert.equal(dialogTitle(app.render()), "添加钱包");
  all(app.render(), (e) => e.props?.["aria-label"] === "关闭")[0].props.onClick();
  assert.equal(dialogTitle(app.render()), "");
  // 管理钱包.
  all(app.render(), (e) => e.props?.id === "wallet-switcher")[0].props.onClick();
  all(app.render(), (e) => e.props?.role === "menuitem")[1].props.onClick();
  tree = app.render();
  assert.equal(dialogTitle(tree), "管理钱包");
  const rows = () => all(app.render(), (e) => e.props?.className === "manage-row");
  assert.equal(rows().length, 3);
  assert.deepEqual(rows().map((r) => all(r, (e) => e.props?.["aria-label"] === "当前钱包").length), [1, 0, 0]);
  assert.equal(content(rows()[1]).includes("只读"), true);
  // A tap switches.
  all(rows()[2], (e) => e.props?.className === "manage-open")[0].props.onClick();
  await tick();
  assert.deepEqual(app.calls.filter((m) => m.command === "select").map((m) => m.id), ["three"]);
  // ••• → 重命名 → an alert with the name to edit.
  const menu = (row: number) => { all(rows()[row], (e) => e.props?.className === "icon-button manage-more")[0].props.onClick(); return all(app.render(), (e) => e.props?.className === "row-menu")[0]; };
  button(menu(2), "重命名").props.onClick();
  tree = app.render();
  const alert = () => dialogOf(app.render(), "wallet-alert");
  assert.equal(content(all(alert(), (e) => e.type === "h2")[0]), "重命名钱包");
  const field = () => all(alert(), (e) => e.type === "input")[0];
  assert.equal(field().props.value, "C");
  field().props.onChange({ target: { value: " Savings " } });
  all(alert(), (e) => e.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: {} }); await tick();
  assert.deepEqual(app.calls.filter((m) => m.command === "rename").map((m) => [m.id, m.name]), [["three", "Savings"]]);
  // 删除 a read-only wallet: the address only, no device check.
  button(menu(1), "删除").props.onClick();
  assert.equal(content(all(alert(), (e) => e.type === "h2")[0]), "确定要移除钱包「Watched」吗？");
  assert.equal(content(alert()).includes("只从本机删除这个地址，不影响链上资产，之后可以再添加。"), true);
  button(alert(), "移除钱包").props.onClick(); await tick();
  assert.deepEqual(app.calls.filter((m) => m.command === "watch-remove").map((m) => m.id), ["two"]); assert.deepEqual(asked, []);
  // 删除 a wallet with a phrase: the phrase warning, 取消 keeps it, 移除钱包 asks for the device check first.
  button(menu(2), "删除").props.onClick();
  assert.equal(content(alert()).includes("助记词将从本机删除且无法恢复。请确认你已安全备份助记词，否则资产将永久丢失。"), true);
  button(alert(), "取消").props.onClick();
  assert.equal(all(alert(), (e) => e.type === "h2").length, 0);
  button(menu(2), "删除").props.onClick();
  button(alert(), "移除钱包").props.onClick(); await tick(); await tick();
  assert.deepEqual(asked, ["移除钱包"]);
  assert.deepEqual(app.calls.filter((m) => m.command === "delete").map((m) => [m.id, m.name, m.password]), [["three", "C", "s".repeat(43)]]);
  assert.equal(dialogTitle(app.render()), "管理钱包", "管理钱包 stays open");
});
