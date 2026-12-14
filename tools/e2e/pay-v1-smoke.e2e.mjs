/**
 * Regression smoke test: the SAME app.js against a broker with zvt.engine = "v1" must keep the old payment flow
 * (PAYMENT_REQUEST, POS books with paydesk_pay). Run on .117: node tools/e2e/pay-v1-smoke.e2e.mjs
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startMock } from "../zvt-mock/server.mjs";
import { startBroker } from "../harness/broker-runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const BASE = "http://127.0.0.1:8080/modern/";
const API = BASE + "modernapi.php";
const TABLE = 70;
const sql = (q) => execFileSync("sudo", ["mysql", "-N", "-B", "ordersprinter_test", "-e", q], { encoding: "utf8" }).trim();
const results = [];
const check = (id, ok, detail) => { results.push({ id, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"} ${id} ${detail ?? ""}`); };
let cookie = "";
async function api(cmd, fields = {}) {
  const r = await fetch(`${API}?cmd=${cmd}`, { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ cmd, ...fields }) });
  const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
  const t = await r.text(); try { return JSON.parse(t); } catch { return { raw: t.slice(0, 300) }; }
}
const prod = { name: "Latte macchiato", option: "", extras: [], prodid: 23, price: 4.6, changedPrice: "NO", togo: 0, unit: 0, unitamount: 1, phase: 0, isminusarticle: 0 };
const unpaid = () => Number(sql(`SELECT COUNT(*) FROM ordersprinter_queue WHERE tablenr=${TABLE} AND billid IS NULL AND COALESCE(toremove,0)=0`));

const mock = await startMock({ port: 0, ctl: 0, tid: "69118151" });
Object.assign(mock.state.defaults, { cardDelayMs: 500, processMs: 200 });
const broker = await startBroker({ srcBroker: path.resolve(here, "../../broker"), name: "e2e-v1-" + Date.now(), port: 3078,
  terminals: [{ id: "terminal-1", name: "Terminal 1", mockPort: mock.port, tid: "69118151" }],
  zvt: { engine: "v1", pollIntervalSeconds: 5 }, env: { BROKER_TOKEN: "" } });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
try {
  await api("login", { userid: 8, password: "test1234", modus: 0, time: Math.floor(Date.now() / 1000), device_id: "E2E-API" });
  const items = await api("paydesk_items", { tableid: TABLE });
  const left = (items.msg || []).map((i) => i.id);
  if (left.length) await api("paydesk_pay", { ids: left.join(","), tableid: TABLE, paymentid: 1, declareready: 0, host: 0, reservationid: "", guestinfo: "", intguestid: "", tip: 0 });
  await api("order", { tableid: TABLE, prods: [prod], print: 0, payprinttype: "s", orderoption: "" });
  check("broker runs v1", broker.log.some((l) => /Payment engine: v1/.test(l.line)), "");
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  if (await page.locator("#login-screen").isVisible()) {
    await page.selectOption("#login-user", "8"); await page.fill("#login-pass", "test1234"); await page.click("#login-btn");
  }
  await page.locator("#start-screen").waitFor({ state: "visible", timeout: 15000 });
  await page.locator('#start-screen [data-action="paydesk"]').click();
  await page.locator(`#confirm-actions button[data-id="${TABLE}"]`).click();
  await page.locator("#paydesk-open .paydesk-item").first().waitFor({ state: "visible", timeout: 10000 });
  await page.locator("#paydesk-add-all").click();
  const tb = page.locator('.zvt-terminal-btn[data-terminal-id="terminal-1"]');
  await tb.waitFor({ state: "visible", timeout: 20000 });
  for (let i = 0; i < 100 && await tb.isDisabled(); i++) await page.waitForTimeout(200);
  if (!(await tb.getAttribute("class")).includes("zvt-selected")) await tb.click();
  await page.locator('#paydesk-payments button[data-pay="3"][data-print="0"]').click();
  await page.locator("#zvt-pay-send").click();
  await page.locator("#rc-ok").waitFor({ state: "visible", timeout: 30000 });
  check("v1 flow: success popup", true, "");
  check("v1: no v2 dialog markup", (await page.locator(".v2pay").count()) === 0, "");
  await page.locator("#rc-ok").click();
  for (let i = 0; i < 30 && unpaid() > 0; i++) await page.waitForTimeout(300);
  check("v1: POS booked the bill (paydesk_pay)", unpaid() === 0, `unpaid ${unpaid()}`);
  check("v1: no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("run", false, e.stack);
  console.log(broker.logLines().filter((l) => !/ (RX|TX) /.test(l)).slice(-30).join("\n"));
} finally {
  await browser.close(); await api("logout", { device_id: "E2E-API" }); await broker.stop(); await mock.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
