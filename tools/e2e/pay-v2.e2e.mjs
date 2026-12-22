/**
 * E-tests (S5/S7/S8 UI): the REAL Modern POS page (test instance :8080, app.js v2 path) in headless Chromium,
 * against the REAL broker (engine v2, port 3078) and the ZVT mock. Bills are booked in the legacy TEST DB.
 * Run on .117:  cd ~/pos-dev/orders-v35 && node tools/e2e/pay-v2.e2e.mjs      (HEADFUL=1 / SLOWMO=ms for debugging)
 * Test-only. Never run against production.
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
const Database = require("better-sqlite3");

const BASE = "http://127.0.0.1:8080/modern/";
const API = BASE + "modernapi.php";
const TABLE = 70;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (q) => execFileSync("sudo", ["mysql", "-N", "-B", "ordersprinter_test", "-e", q], { encoding: "utf8" }).trim();
const printed = async () => (await (await fetch("http://127.0.0.1:8080/printed/?json=1&queue=PDFKASSE&limit=500")).json());
const results = [];
const check = (id, ok, detail) => { results.push({ id, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"} ${id} ${detail ?? ""}`); };

// ------------------------------------------------------------ legacy API (separate session) for test orders
let cookie = "";
async function api(cmd, fields = {}) {
  const r = await fetch(`${API}?cmd=${cmd}`, { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ cmd, ...fields }) });
  const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
  const t = await r.text(); try { return JSON.parse(t); } catch { return { raw: t.slice(0, 300) }; }
}
const prod = { name: "Latte macchiato", option: "", extras: [], prodid: 23, price: 4.6, changedPrice: "NO", togo: 0, unit: 0, unitamount: 1, phase: 0, isminusarticle: 0 };
async function newOrder(n) {
  const ord = await api("order", { tableid: TABLE, prods: Array(n).fill(prod), print: 0, payprinttype: "s", orderoption: "" });
  return (ord.queueids || []).map(String);
}
const unpaidOnTable = () => Number(sql(`SELECT COUNT(*) FROM ordersprinter_queue WHERE tablenr=${TABLE} AND billid IS NULL AND COALESCE(toremove,0)=0`));
async function clearTable() {
  // pay leftovers of earlier runs in cash through the API so every scenario starts with exactly its own items
  const items = await api("paydesk_items", { tableid: TABLE });
  const ids = (items.msg || []).map((i) => i.id);
  if (ids.length) await api("paydesk_pay", { ids: ids.join(","), tableid: TABLE, paymentid: 1, declareready: 0, host: 0, reservationid: "", guestinfo: "", intguestid: "", tip: 0 });
}

// ------------------------------------------------------------ setup
const mock = await startMock({ port: 0, ctl: 0, tid: "69118151" });
Object.assign(mock.state.defaults, { cardDelayMs: 300, processMs: 200 });
const broker = await startBroker({ srcBroker: path.resolve(here, "../../broker"), name: "e2e-" + Date.now(), port: 3078,
  terminals: [{ id: "terminal-1", name: "Terminal 1", mockPort: mock.port, tid: "69118151" }],
  zvt: { engine: "v2", legacyApiUrl: API, pollIntervalSeconds: 3600, retryReservationSeconds: 20 }, env: { BROKER_TOKEN: "" } });
const journal = () => new Database(path.join(broker.brokerDir, "payments-v2.sqlite"), { readonly: true, fileMustExist: true });
const jq = (q, ...a) => { const db = journal(); try { return db.prepare(q).all(...a); } finally { db.close(); } };

const browser = await chromium.launch({ headless: !process.env.HEADFUL, slowMo: Number(process.env.SLOWMO || 0) });
const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
const page = await context.newPage();
const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("dialog", (d) => d.accept(page.__promptAnswer ?? ""));

const modal = page.locator("#confirm-modal");
const body = page.locator("#confirm-body");
const visible = (sel) => page.locator(sel).filter({ visible: true }).first();
async function waitText(re, ms = 15000) { await body.filter({ hasText: re }).first().waitFor({ state: "visible", timeout: ms }); }
async function mockActive(state, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (mock.state.active && (!state || mock.state.active.state === state)) return mock.state.active; await sleep(50); }
  throw new Error("mock never reached " + state + " (" + (mock.state.active?.state || "idle") + ")");
}
const presentCard = (outcome = "success") => mock.state.active?.resolveCard?.({ kind: "card", outcome });

async function login() {
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  const loginScreen = page.locator("#login-screen");
  await page.waitForTimeout(800);
  if (await loginScreen.isVisible()) {
    await page.selectOption("#login-user", "8");
    await page.fill("#login-pass", "test1234");
    await page.click("#login-btn");
  }
  await page.locator("#start-screen").waitFor({ state: "visible", timeout: 15000 });
}
async function reloadAndLogin() { await page.reload({ waitUntil: "domcontentloaded" }); await page.locator("#start-screen, #paydesk-screen").first().waitFor({ state: "visible", timeout: 15000 }); }
async function openPaydeskAndPay({ print = 0, host = false } = {}) {
  if (await modal.isVisible()) await page.keyboard.press("Escape");
  if (!(await page.locator("#start-screen").isVisible())) await visible('[data-action="start"]').click();
  await visible('#start-screen [data-action="paydesk"]').click();
  await page.locator(`#confirm-actions button[data-id="${TABLE}"]`).click({ timeout: 10000 });
  await page.locator("#paydesk-screen").waitFor({ state: "visible" });
  await page.locator("#paydesk-open .paydesk-item").first().waitFor({ state: "visible", timeout: 10000 });
  await page.locator("#paydesk-add-all").click();
  await page.locator("#paydesk-receipt .paydesk-item").first().waitFor({ state: "visible", timeout: 5000 });
  await page.locator(`#paydesk-payments button[data-pay="3"]`).first().waitFor({ state: "visible", timeout: 10000 });
  const tb = page.locator('.zvt-terminal-btn[data-terminal-id="terminal-1"]');
  await tb.waitFor({ state: "visible", timeout: 15000 });
  for (let i = 0; i < 50 && await tb.isDisabled(); i++) await sleep(200);       // terminal still finishing the last op
  if (!(await tb.getAttribute("class")).includes("zvt-selected")) await tb.click();
  if (host) await page.locator("#paydesk-host").click();
  await page.locator(`#paydesk-payments button[data-pay="3"][data-print="${host ? 1 : print}"]`).click();
  await page.locator("#v2-send").waitFor({ state: "visible", timeout: 5000 });
}
async function typeAmount(s) { for (const ch of s) await page.locator(`#confirm-body [data-k="${ch}"]`).click(); }

try {
  await api("login", { userid: 8, password: "test1234", modus: 0, time: Math.floor(Date.now() / 1000), device_id: "E2E-API" });
  await clearTable();
  await login();
  const deviceId = await page.evaluate(() => localStorage.getItem("modern_device_id"));
  check("setup: page logged in, device id", !!deviceId, deviceId);
  await page.waitForFunction(() => document.querySelector("#status-version, .status-version")?.textContent?.includes("76") ?? true, null, { timeout: 3000 }).catch(() => {});

  // ---------------------------------------------------------------- E-500 happy path, double tap, Kassenbon
  {
    const ids = await newOrder(2);                                        // 9,20
    await reloadAndLogin();
    mock.state.defaults.cardMode = "manual";
    await openPaydeskAndPay();
    const send = page.locator("#v2-send");
    await send.dblclick();                                                // double tap
    await send.click({ force: true, timeout: 1000 }).catch(() => {});
    await mockActive("waiting-card");
    await page.locator("#v2-cancel").waitFor({ state: "visible", timeout: 15000 });
    check("E-500 running dialog: no send button, cancel enabled", !(await page.locator("#v2-send").count()) && await page.locator("#v2-cancel").isEnabled(), "");
    const attempts = jq("SELECT COUNT(*) n FROM attempts")[0].n;
    check("E-501 double tap -> exactly one attempt", attempts === 1, `attempts ${attempts}`);
    const before = (await printed()).total;
    presentCard();
    await waitText(/Rechnung gebucht/, 20000);
    check("E-500 receipt popup after BOOKED", true, "");
    const pay = jq("SELECT p.state, b.state bs, b.bill_id FROM payments p JOIN bookings b USING(payment_id)")[0];
    check("E-500 journal PAID + BOOKED", pay.state === "PAID" && pay.bs === "BOOKED" && pay.bill_id, JSON.stringify(pay));
    check("E-500 legacy items paid with that bill", sql(`SELECT COUNT(DISTINCT billid) FROM ordersprinter_queue WHERE id IN (${ids.join(",")}) AND billid=${Number(pay.bill_id)}`) === "1", "");
    await page.locator("#rc-kassenbon").check();
    await page.locator("#rc-kartenbeleg").check();
    const logMark = broker.log.length;
    await page.locator("#rc-ok").click();
    for (let i = 0; i < 30 && !broker.log.slice(logMark).some((l) => /PAY_PRINT_CARD_RECEIPT/.test(l.line)); i++) await sleep(200);
    const seq = broker.log.slice(logMark).map((l) => l.line).filter((l) => /"type":"PAY_PRINT_(BILL|CARD_RECEIPT)"/.test(l)).map((l) => /PAY_PRINT_BILL/.test(l) ? "bill" : "card");
    check("E-502 Kassenbon first, Kartenbeleg last", seq.join(",") === "bill,card", seq.join(","));
    let cap = before;
    for (let i = 0; i < 30 && cap <= before; i++) { await sleep(500); cap = (await printed()).total; }
    check("E-500 Kassenbon printed (Javaprinter -> PDFKASSE)", cap === before + 1, `${before} -> ${cap}`);
    check("E-500 dialog closed, table empty", !(await modal.isVisible()) && unpaidOnTable() === 0, `unpaid ${unpaidOnTable()}`);
  }

  // ---------------------------------------------------------------- E-510 cancel: "Abbruch läuft", amount kept, countdown, close
  {
    await newOrder(1);                                                    // 4,60
    await reloadAndLogin();
    Object.assign(mock.state.defaults, { cardMode: "manual", onAbort: "cancel", abortReplyMs: 2500 });
    await openPaydeskAndPay();
    await typeAmount("5,50");
    await page.locator("#v2-send").click();
    await mockActive("waiting-card");
    await page.locator("#v2-cancel").click();
    await waitText(/Abbruch läuft/, 3000);
    check("E-510 'Abbruch läuft' shown, cancel disabled", await page.locator("#v2-cancel").isDisabled(), "");
    await waitText(/abgebrochen/, 10000);
    const shown = await page.locator("#zvt-amount-display").textContent();
    check("E-511 after cancel: amount entry with the sent amount kept", /5,50/.test(shown), shown);
    await page.locator("#v2-countdown").waitFor({ state: "visible", timeout: 3000 });
    check("E-512 reservation countdown visible", /noch \d+ s/.test(await page.locator("#v2-countdown").textContent()), await page.locator("#v2-countdown").textContent());
    const res = jq("SELECT pos_id FROM reservations");
    check("E-512 terminal still reserved for this POS", res.length === 1 && res[0].pos_id === deviceId, JSON.stringify(res));
    // second try with the kept amount: declined
    mock.state.defaults.abortReplyMs = 400;
    await page.locator("#v2-send").click();
    await mockActive("waiting-card");
    presentCard("decline");
    await waitText(/abgelehnt/, 10000);
    check("E-513 decline -> retry screen", await page.locator("#v2-send").isVisible(), "");
    await page.locator("#v2-close").click();
    await modal.waitFor({ state: "hidden", timeout: 5000 });
    const p = jq("SELECT state FROM payments ORDER BY created_at DESC LIMIT 1")[0];
    check("E-514 close -> payment CLOSED, terminal free", p.state === "CLOSED" && jq("SELECT * FROM reservations").length === 0, p.state);
    check("E-514 bill still open in legacy", unpaidOnTable() === 1, `unpaid ${unpaidOnTable()}`);
    await clearTable();
  }

  // ---------------------------------------------------------------- E-520 no "Ausblenden"; tap outside a running payment = Abbrechen
  {
    await newOrder(1);
    await reloadAndLogin();
    Object.assign(mock.state.defaults, { cardMode: "manual", onAbort: "cancel", abortReplyMs: 400 });
    await openPaydeskAndPay();
    await page.locator("#v2-send").click();
    await mockActive("waiting-card");
    await page.locator("#v2-cancel").waitFor({ state: "visible", timeout: 10000 });
    check("E-520 running dialog has no 'Ausblenden'", (await page.locator("#v2-hide").count()) === 0, "");
    await page.mouse.click(5, 5);                                         // tap outside the dialog
    await waitText(/abgebrochen/, 10000);
    check("E-521 tap outside -> abort sent, dialog stays (retry screen)", mock.state.last?.abortSeen === true && await modal.isVisible() && await page.locator("#v2-send").isVisible(), JSON.stringify(mock.state.last?.result));
    await page.locator("#v2-close").click();
    await modal.waitFor({ state: "hidden", timeout: 5000 });
    check("E-522 nothing charged, payment closed", jq("SELECT state FROM payments ORDER BY created_at DESC LIMIT 1")[0].state === "CLOSED" && unpaidOnTable() === 1, "");
    await clearTable();
  }

  // ---------------------------------------------------------------- E-530 reload while the card is pending -> dialog restored
  {
    await newOrder(1);
    await reloadAndLogin();
    mock.state.defaults.cardMode = "manual";
    await openPaydeskAndPay();
    await page.locator("#v2-send").click();
    await mockActive("waiting-card");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#v2-cancel").waitFor({ state: "visible", timeout: 15000 });
    check("E-530 after reload: running dialog restored", await page.locator("#v2-cancel").isVisible(), "");
    await page.locator("#paydesk-screen").waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
    check("E-530b after reload: cashier screen of that table behind the dialog", await page.locator("#paydesk-screen").isVisible() &&
      /D2|70/.test((await page.locator("#paydesk-table-label").textContent()) || ""), (await page.locator("#paydesk-table-label").textContent()) || "");
    presentCard();
    await waitText(/Rechnung gebucht/, 20000);
    await page.locator("#rc-ok").click();
    check("E-531 booked after reload", unpaidOnTable() === 0, "");
  }

  // ---------------------------------------------------------------- E-540 unknown outcome -> resolve as paid
  {
    await newOrder(1);
    await reloadAndLogin();
    Object.assign(mock.state.defaults, { cardMode: "auto", dropAt: "processing" });
    await openPaydeskAndPay();
    await page.locator("#v2-send").click();
    let unknown = false;
    try { await waitText(/Zahlungsstatus unklar/, 45000); unknown = true; } catch (_) {}
    mock.state.defaults.dropAt = null;
    const st = jq("SELECT state FROM payments ORDER BY created_at DESC LIMIT 1")[0].state;
    check("E-540 socket drop after the result -> UNRESOLVED shown", unknown && st === "UNRESOLVED", st);
    if (unknown) {
      const tb = await page.locator(".zvt-terminal-btn").first().getAttribute("class");
      await page.locator("#v2-res-yes").click();
      await page.locator("#v2-res-note").fill("E2E Beleg 0001");
      await page.locator("#v2-res-ok").click();
      await waitText(/Rechnung gebucht/, 20000);
      check("E-541 resolved PAID -> booked", unpaidOnTable() === 0, "");
      await page.locator("#rc-ok").click();
      const r = jq("SELECT decision, evidence FROM resolutions WHERE entity='attempt' ORDER BY id DESC LIMIT 1")[0];
      check("E-542 resolution with evidence stored", r && r.decision === "SUCCESS" && /E2E Beleg/.test(r.evidence), JSON.stringify(r));
    } else await clearTable();
  }

  // ---------------------------------------------------------------- E-550 Bewirtungsbeleg chosen after payment -> conversion
  {
    await newOrder(1);
    await reloadAndLogin();
    mock.state.defaults.cardMode = "auto";
    await openPaydeskAndPay();
    await page.locator("#v2-send").click();
    await waitText(/Rechnung gebucht/, 20000);
    const before = (await printed()).total;
    await page.locator("#rc-bewirtung").check();
    check("E-550 Bewirtung forces Kassenbon", await page.locator("#rc-kassenbon").isChecked() && await page.locator("#rc-kassenbon").isDisabled(), "");
    await page.locator("#rc-ok").click();
    let b = null;
    for (let i = 0; i < 40 && !(b && b.replacement_bill_id); i++) { await sleep(300); b = jq("SELECT bill_id, replacement_bill_id FROM bookings ORDER BY created_at DESC LIMIT 1")[0]; }
    check("E-550 replacement bill recorded", !!b?.replacement_bill_id, JSON.stringify(b));
    if (b?.replacement_bill_id) check("E-550 new bill is host=1", sql(`SELECT host FROM ordersprinter_bill WHERE id=${Number(b.replacement_bill_id)}`) === "1", "");
    let cap = before;
    for (let i = 0; i < 30 && cap <= before; i++) { await sleep(500); cap = (await printed()).total; }
    check("E-551 Bewirtungsbeleg printed", cap === before + 1, `${before} -> ${cap}`);
  }

  // ---------------------------------------------------------------- E-560 Storno from Kartenbelege (customer tab too)
  {
    if (await modal.isVisible()) await page.keyboard.press("Escape");
    await visible('[data-action="menu"]').click();
    await page.locator("button[data-cardreceipts]").click();
    await page.locator(".cr-row").first().waitFor({ state: "visible", timeout: 10000 });
    const merchantStorno = await page.locator(".cr-storno").count();
    await page.locator('.cr-tab[data-filter="customer"]').click();
    const customerStorno = await page.locator(".cr-storno").count();
    check("E-560 Storno buttons on both tabs", merchantStorno > 0 && customerStorno > 0, `merchant ${merchantStorno}, customer ${customerStorno}`);
    await page.locator(".cr-storno").first().click();
    await page.locator("#v2-rev-go").click();
    await waitText(/Storno erfolgreich/, 20000);
    const rv = jq("SELECT state FROM reversals ORDER BY created_at DESC LIMIT 1")[0];
    check("E-561 reversal SUCCESS in journal", rv?.state === "SUCCESS", rv?.state);
    await page.locator("#v2-rev-ack").click();
    await page.locator(".cr-row").first().waitFor({ state: "visible", timeout: 10000 });
    const txt = await body.textContent();
    check("E-562 list shows 'storniert' and the Storno receipt", /storniert/.test(txt) && /Storno-Beleg/.test(txt), "");
    const ack = jq("SELECT acknowledged_at FROM reversals ORDER BY created_at DESC LIMIT 1")[0];
    check("E-563 follow-up acknowledged", !!ack?.acknowledged_at, "");
  }

  // ---------------------------------------------------------------- E-570 central list: open count + resolve from the list
  {
    await newOrder(1);
    await reloadAndLogin();
    Object.assign(mock.state.defaults, { cardMode: "auto", dropAt: "processing" });
    await openPaydeskAndPay();
    await page.locator("#v2-send").click();
    let unknown = false;
    try { await waitText(/Zahlungsstatus unklar/, 45000); unknown = true; } catch (_) {}
    mock.state.defaults.dropAt = null;
    if (unknown) {
      await page.locator("#v2-hide").click();
      const badge = page.locator("#v2-open-badge");
      await badge.waitFor({ state: "visible", timeout: 5000 });
      check("E-570 open-items badge on the paydesk", /1 offen/.test(await badge.textContent()), await badge.textContent());
      await badge.click();
      await page.locator('.v2-list button[data-act="res-no"]').click();
      await page.locator("#v2-res-ok").click();
      let st = null;
      for (let i = 0; i < 30 && st !== "RETRY"; i++) { await sleep(200); st = jq("SELECT state FROM payments ORDER BY created_at DESC LIMIT 1")[0].state; }
      check("E-571 resolved NOT_PERFORMED from the list -> RETRY", st === "RETRY", st);
      await waitText(/Ohne Kartenzahlung|abgebrochen|Erneut senden/, 10000).catch(() => {});
      if (await page.locator("#v2-close").isVisible()) await page.locator("#v2-close").click();
      check("E-572 bill still open after NOT_PERFORMED", unpaidOnTable() === 1, `unpaid ${unpaidOnTable()}`);
    } else check("E-570 setup unknown", false, "no UNKNOWN reached");
    await clearTable();
  }

  // ---------------------------------------------------------------- E-580 bill paid elsewhere meanwhile -> booking fails, manual resolution
  {
    await newOrder(1);
    await reloadAndLogin();
    mock.state.defaults.cardMode = "manual";
    await openPaydeskAndPay();
    await page.locator("#v2-send").click();
    await mockActive("waiting-card");
    await clearTable();                                                   // someone pays the same items in cash meanwhile
    presentCard();
    let failedShown = false;
    try { await waitText(/Buchung fehlgeschlagen/, 20000); failedShown = true; } catch (_) {}
    const b = jq("SELECT state, last_error FROM bookings ORDER BY created_at DESC LIMIT 1")[0];
    check("E-580 booking refused by legacy -> 'Buchung fehlgeschlagen' shown", failedShown && b.state === "BOOKING_FAILED", JSON.stringify(b));
    if (failedShown) {
      await page.locator("#v2-hide").click();
      await visible("#v2-open-badge").click();
      page.__promptAnswer = "E2E: bar kassiert, Karte per Storno zurück";
      await page.locator('.v2-list button[data-act="book-manual"]').click();
      let st = null;
      for (let i = 0; i < 30 && st !== "BOOKED"; i++) { await sleep(200); st = jq("SELECT state FROM bookings ORDER BY created_at DESC LIMIT 1")[0].state; }
      page.__promptAnswer = undefined;
      check("E-581 'Manuell gebucht' from the list -> BOOKED with evidence", st === "BOOKED" &&
        /bar kassiert/.test(jq("SELECT evidence FROM resolutions WHERE entity='booking' ORDER BY id DESC LIMIT 1")[0]?.evidence || ""), st);
      await sleep(500);
      check("E-582 open-items badge gone", (await page.locator("#v2-open-badge").count()) === 0, "");
    }
    if (await modal.isVisible()) await page.keyboard.press("Escape");
  }

  const inv = (() => { const db = journal(); try { return db.prepare("SELECT COUNT(*) n FROM payments").get().n; } finally { db.close(); } })();
  check("journal has payments", inv > 0, `${inv}`);
  check("no page errors", consoleErrors.filter((e) => !/favicon|ERR_CONNECTION_REFUSED|WebSocket/.test(e)).length === 0, consoleErrors.slice(0, 5).join(" | "));
} catch (e) {
  check("run", false, e.stack);
  try { await page.screenshot({ path: "/tmp/e2e-fail.png" }); console.log("screenshot /tmp/e2e-fail.png"); } catch (_) {}
  console.log((await body.textContent().catch(() => "")).slice(0, 500));
  console.log(broker.logLines().slice(-40).join("\n"));
} finally {
  await browser.close();
  await api("logout", { device_id: "E2E-API" });
  await broker.stop({ keep: !!process.env.KEEP_RUN });
  await mock.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
