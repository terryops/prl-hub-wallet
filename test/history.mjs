// 交易记录 in a real browser, on a mining wallet: a payout every few hours, and sends dozens of rows apart.
// The isolated extension worker answers every indexer request the way Blockbook does; nothing leaves it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixtureWallet, fits } from "./qa-support.mjs";
const output = "out/history";
const { page, worker, vectors, errors, rpc, close } = await fixtureWallet({ output, viewport: { width: 360, height: 900 } });
await page.emulateMedia({ reducedMotion: "reduce" });
const pass = (text) => console.log(`PASS ${text}`);
try {
  // 100 transactions back from 2026-12-20, eight hours apart (blocks 150 apart); every 24th, from the 6th, is a send.
  await worker.evaluate(({ own, pool, to }) => {
    const chain = Array.from({ length: 100 }, (_, i) => {
      const sent = i % 24 === 5, value = String(1234567890 + i * 7654321);
      return { txid: (i + 1).toString(16).padStart(64, "0"), blockHeight: 200000 - i * 150, confirmations: i * 150 + 1, blockTime: Date.UTC(2026, 11, 20, 4) / 1000 - i * 8 * 3600, fees: "1000",
        vin: [{ addresses: [sent ? own : pool], value }], vout: [{ addresses: [sent ? to : own], value: String(BigInt(value) - 1000n) }] };
    });
    const previous = globalThis.fetch;
    fixture.chain = chain; fixture.asked = [];
    globalThis.fetch = async (url, init) => {
      const u = new URL(String(url)), p = u.pathname;
      if (!p.includes("/xpub/")) return previous(url, init);
      const sends = u.searchParams.get("filter") === "inputs", list = sends ? fixture.chain.filter((tx) => tx.vin[0].addresses[0] === own) : fixture.chain;
      const page = Number(u.searchParams.get("page")), size = Number(u.searchParams.get("pageSize")), last = Math.max(1, Math.ceil(list.length / size)), at = Math.min(page, last);
      if (size === 10) fixture.asked.push(`${sends ? "sends" : "all"} ${page}`);
      if (sends && size === 10 && fixture.failSends) return Response.json({ error: "unhealthy" }, { status: 400 });
      return Response.json({ balance: fixture.amount, page: at, totalPages: sends && list.length >= size ? -1 : last, transactions: list.slice((at - 1) * size, at * size) });
    };
  }, { own: vectors.addresses[0], pool: vectors.cases[0].to, to: "prl1pmkyxyht58rzhe7cj9ha7ncpm6r28x6g0htq93ffs5hsh7lqsxj7qw9pyjv" });
  assert.equal((await rpc("contact-save", { name: "矿池", address: vectors.cases[0].to })).ok, true);
  const button = (name) => page.getByRole("button", { name, exact: true }), rows = page.locator(".history-row");
  const count = (n) => page.waitForFunction((n) => document.querySelectorAll(".history-row").length === n, n);
  const directions = async () => [...new Set(await rows.locator("strong").allInnerTexts())];
  const asked = () => worker.evaluate(() => fixture.asked.splice(0));
  await page.getByRole("button", { name: "刷新 ↻" }).click();
  await button("交易记录").click(); await count(10);
  assert.deepEqual(await page.locator(".history-month h3").allInnerTexts(), ["2026年12月"]);
  assert.equal(await rows.first().locator("b").innerText(), "+12.3456");
  assert.match(await rows.first().locator("small").innerText(), /矿池[\s\S]*1 确认/);
  assert.equal(await rows.nth(1).locator(".history-conf").count(), 0, "settled rows don't count confirmations");
  assert.equal(await button("全部").getAttribute("aria-pressed"), "true");
  await button("加载更多").click(); await count(20); assert.deepEqual(await directions(), ["收到", "发出"]);
  await page.screenshot({ path: `${output}/all-360.png`, fullPage: true });
  pass("全部: a page at a time, by month, contact names, four-decimal amounts");

  await asked();
  await button("发出").click(); await count(4);
  assert.deepEqual(await directions(), ["发出"]); assert.deepEqual(await asked(), ["sends 1"], "read apart from the history");
  assert.deepEqual(await page.locator(".history-month h3").allInnerTexts(), ["2026年12月", "2026年11月"]);
  assert.equal(await button("加载更多").count(), 0); await fits(page, "sends at 360 px");
  await page.screenshot({ path: `${output}/sent-360.png`, fullPage: true });
  await button("全部").click(); await count(20);
  pass("发出: every send of the wallet at once; 全部 stays as loaded, with no gap");

  await button("收到").click(); await count(19); assert.deepEqual(await directions(), ["收到"]);
  await button("加载更多").click(); await count(28);
  await page.screenshot({ path: `${output}/received-360.png`, fullPage: true });
  pass("收到: receipts only, loading on through the history");

  // A send made on another device while 发出 is open.
  await button("发出").click(); await count(4);
  await worker.evaluate(() => { const tx = structuredClone(fixture.chain[5]); fixture.chain.unshift({ ...tx, txid: "ee".repeat(32), blockHeight: -1, confirmations: 0, blockTime: tx.blockTime + 5 * 86400 }); });
  await page.getByRole("button", { name: "刷新 ↻" }).click(); await count(5);
  assert.match(await rows.first().innerText(), /待确认/); assert.ok((await rows.first().boundingBox()).height < 70);
  await rows.first().click(); await page.locator("dialog[open] code", { hasText: "ee".repeat(32) }).waitFor(); await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.screenshot({ path: `${output}/pending-360.png`, fullPage: true });
  pass("a new unconfirmed send joins 发出 and opens its details");

  // Receipts further down than the first page: 收到 loads on until it has some.
  await worker.evaluate(() => { const send = fixture.chain.find((tx) => tx.confirmations && tx.vout[0].value !== tx.vin[0].value && tx.vin[0].addresses[0] !== fixture.chain[1].vin[0].addresses[0]);
    fixture.chain = Array.from({ length: 34 }, (_, i) => i < 25 ? { ...send, txid: (i + 500).toString(16).padStart(64, "0"), blockHeight: 300000 - i, confirmations: i + 1, blockTime: Date.UTC(2026, 11, 24) / 1000 - i * 600 } : { ...fixture.chain[1], txid: (i + 500).toString(16).padStart(64, "0"), blockHeight: 300000 - i, confirmations: i + 1, blockTime: Date.UTC(2026, 11, 24) / 1000 - i * 600 }); });
  await button("全部").click(); await page.getByRole("button", { name: "刷新 ↻" }).click(); await count(10); await asked();
  await button("收到").click(); await count(5); assert.deepEqual(await asked(), ["all 2", "all 3"]);
  await button("加载更多").click(); await count(9); assert.equal(await button("加载更多").count(), 0);
  await button("发出").click(); await count(25);
  await worker.evaluate(() => { fixture.failSends = true; });
  await button("钱包").click(); await button("交易记录").click(); assert.equal(await button("全部").getAttribute("aria-pressed"), "true");
  await button("发出").click(); await count(25); assert.equal(await page.locator(".message").count(), 0);
  await worker.evaluate(() => { fixture.failSends = false; });
  pass("收到 keeps reading past pages of sends; a failed read of the sends keeps what is there");

  await page.evaluate(() => scrollTo(0, 0));
  for (const lang of ["en", "ru", "zh-Hans", "zh-Hant", "vi", "id", "es", "pt-BR", "fr", "de", "it", "tr", "ja", "ko", "hi", "th"]) {
    const copy = JSON.parse(await readFile(new URL(`../src/i18n/${lang}.json`, import.meta.url), "utf8"));
    await page.evaluate((language) => chrome.storage.local.set({ language }), lang);
    await button(copy["全部交易"]).click(); await page.locator(".history-row strong", { hasText: copy["发出"] }).first().waitFor();
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 900 }); await fits(page, `${lang} ${width}`);
      // The filter's labels, the time and the confirmations are never cut off; only the counterparty is.
      const cut = await page.evaluate(() => [...document.querySelectorAll(".history-filter button, .history-lines strong, .history-lines b, .history-lines time, .history-conf")].filter((e) => { const line = e.closest(".history-lines, .history-filter").getBoundingClientRect(), box = e.getBoundingClientRect(); return e.scrollWidth > e.clientWidth + 1 && e.clientWidth || box.left < line.left - 1 || box.right > line.right + 1; }).map((e) => e.textContent));
      assert.deepEqual(cut, [], `${lang} ${width}`);
    }
    await page.screenshot({ path: `${output}/lang-${lang}.png` });
  }
  pass("16 languages at 320 and 360 px: no overflow, nothing cut off");
  for (const scheme of ["light", "dark"]) for (const width of [390, 1280]) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" }); await page.setViewportSize({ width, height: 900 }); await fits(page, `${scheme} ${width}`); await page.waitForTimeout(250); // the buttons' colour transition
    await page.screenshot({ path: `${output}/${scheme}-${width}.png` });
  }
  assert.deepEqual(errors, []);
  pass("light and dark, 390 and 1280 px; no page errors");
} finally { await close(); }
