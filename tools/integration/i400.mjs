/**
 * I-400..I-405: v2 booking against the REAL legacy 2.9.12 on the TEST instance (:8080, DB ordersprinter_test). Run on .117.
 *   node tools/integration/i400.mjs
 * Needs: /var/www/webapp-test/modern/modernapi.php with the v2 login hook, modern/config.json broker_internal_url
 * http://127.0.0.1:3078, test user kasse (8) with password test1234. Creates real test orders and bills in the clone.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMock } from "../zvt-mock/server.mjs";
import { startBroker } from "../harness/broker-runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const API = "http://127.0.0.1:8080/modern/modernapi.php";
const DEVICE = "POS-I400";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (q) => execFileSync("sudo", ["mysql", "-N", "-B", "ordersprinter_test", "-e", q], { encoding: "utf8" }).trim();
const results = [];
const check = (id, ok, detail) => { results.push({ id, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${id} ${detail ?? ""}`); };

let cookie = "";
async function api(cmd, fields = {}) {
  const r = await fetch(`${API}?cmd=${cmd}`, { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ cmd, ...fields }) });
  const sc = r.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const t = await r.text();
  try { return JSON.parse(t); } catch { return { raw: t.slice(0, 300) }; }
}

const mock = await startMock({ port: 0, ctl: 0, tid: "69118151" });
Object.assign(mock.state.defaults, { cardDelayMs: 200, processMs: 150 });
const broker = await startBroker({ srcBroker: path.resolve(here, "../../broker"), name: "i400-" + Date.now(), port: 3078,
  terminals: [{ id: "terminal-1", mockPort: mock.port, tid: "69118151" }],
  zvt: { engine: "v2", legacyApiUrl: API, pollIntervalSeconds: 3600 }, env: { BROKER_TOKEN: "" } });
try {
  // ---- login through the real modernapi: the hook must hand the session to the broker
  const login = await api("login", { userid: 8, password: "test1234", modus: 0, time: Math.floor(Date.now() / 1000), device_id: DEVICE });
  check("I-401 login", login.status === "YES", JSON.stringify(login).slice(0, 80));
  await sleep(300);
  check("I-401 session handed over", broker.log.some((l) => l.line.includes(`session for ${DEVICE} (user 8)`)), "");
  check("I-401 session id not in broker log", !broker.log.some((l) => l.line.includes(cookie.split("=")[1])), cookie.split("=")[0]);

  // ---- two items on table D1 (id 69)
  const prod = { name: "Cappuccino", option: "", extras: [], prodid: 21, price: 4, changedPrice: "NO", togo: 0, unit: 0, unitamount: 1, phase: 0, isminusarticle: 0 };
  const ord = await api("order", { tableid: 69, prods: [prod, prod], print: 0, payprinttype: "s", orderoption: "" });
  check("order", ord.status === "OK", JSON.stringify(ord).slice(0, 100));
  const items = await api("paydesk_items", { tableid: 69 });
  const list = (items.msg || items.items || []);
  const ids = (Array.isArray(list) ? list : []).map((x) => String(x.id ?? x.queueid)).filter(Boolean).slice(-2);
  check("queue ids", ids.length === 2, ids.join(","));
  const billTotal = 800, charged = 900;

  // ---- card payment through the v2 engine
  const pos = await broker.connectPos({ deviceId: DEVICE });
  await pos.waitFor((m) => m.type === "PAY_ACTIVE", 8000);
  for (let i = 0; i < 40; i++) { pos.send({ type: "REQUEST_TERMINALS" }); await sleep(150); if (pos.msgs.some((e) => e.msg.type === "TERMINAL_LIST" && e.msg.terminals[0]?.v2?.state === "READY")) break; }
  const req = { type: "PAY_REQUEST", commandId: randomUUID(), paymentId: randomUUID(), terminalId: "terminal-1", queueIds: ids, tableId: 69,
    billTotalMinor: billTotal, amountMinor: charged, paymentMethod: 3, host: false };
  pos.send(req);
  const booked = await pos.waitFor((m) => m.type === "PAY_STATE" && m.payment.paymentId === req.paymentId && ["BOOKED", "BOOKING_FAILED", "BOOKING_UNKNOWN"].includes(m.payment.booking.state), 20000);
  const bk = booked.msg.payment.booking;
  check("I-400 booked by the broker", bk.state === "BOOKED", `${bk.state} bill=${bk.billId} ${bk.error || ""}`);

  // ---- verify in the database
  const row = sql(`SELECT brutto, paymentid, userid, host, COALESCE(tip,''), COALESCE(billidoftip,'') FROM ordersprinter_bill WHERE id=${Number(bk.billId)}`).split("\t");
  check("I-400 bill brutto = bill total", row[0] === "8.00", `brutto=${row[0]}`);
  check("I-400 payment = Kreditkarte (3)", row[1] === "3", `paymentid=${row[1]}`);
  check("I-400 bill user = cashier (8)", row[2] === "8", `userid=${row[2]}`);
  const tipBill = row[5] ? sql(`SELECT brutto FROM ordersprinter_bill WHERE id=${Number(row[5])}`) : "";
  check("I-401 no tip bill: tip is always 0 (owner decision)", row[5] === "" && tipBill === "", `billidoftip=${row[5]} tip bill brutto=${tipBill}`);
  const qb = sql(`SELECT GROUP_CONCAT(DISTINCT COALESCE(billid,'null')) FROM ordersprinter_queue WHERE id IN (${ids.join(",")})`);
  check("I-400 queue items point to the bill", qb === String(bk.billId), `queue.billid=${qb}`);

  // ---- duplicate protection of legacy and the read-only lookup
  const again = await api("paydesk_pay", { ids: ids.join(","), tableid: 69, paymentid: 3, declareready: 0, host: 0, reservationid: "", guestinfo: "", intguestid: "", tip: 0, camefromordering: 0 });
  check("I-402 legacy refuses to pay the same items twice", again.status !== "OK", JSON.stringify(again).slice(0, 100));
  const look = await api("queue_bill_lookup", { ids: ids.join(",") });
  check("I-405 queue_bill_lookup", look.status === "OK" && look.msg.every((x) => String(x.billid) === String(bk.billId)), JSON.stringify(look).slice(0, 120));

  // ---- session_announce after a broker restart restores booking ability
  const ann = await api("session_announce", { device_id: DEVICE });
  check("I-403 session_announce", ann.status === "OK" && ann.announced === true, JSON.stringify(ann));
  const out = await api("logout", { device_id: DEVICE });
  await sleep(300);
  check("I-403 logout ends the broker session", broker.log.some((l) => l.line.includes(`session end for ${DEVICE}`)), JSON.stringify(out));
} catch (e) {
  check("run", false, e.stack);
} finally {
  await broker.stop(); await mock.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
