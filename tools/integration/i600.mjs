/**
 * I-600..I-604: receipts after booking and Bewirtungsbeleg conversion against the REAL legacy 2.9.12 TEST instance.
 * Prints really go through Javaprinter instance 2 into the PDF capture queue PDFKASSE (viewer /printed/). Run on .117.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMock } from "../zvt-mock/server.mjs";
import { startBroker } from "../harness/broker-runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const API = "http://127.0.0.1:8080/modern/modernapi.php";
const DEVICE = "POS-I600";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (q) => execFileSync("sudo", ["mysql", "-N", "-B", "ordersprinter_test", "-e", q], { encoding: "utf8" }).trim();
const printed = async () => (await (await fetch("http://127.0.0.1:8080/printed/?json=1&queue=PDFKASSE&limit=500")).json());
const results = [];
const check = (id, ok, detail) => { results.push({ id, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"} ${id} ${detail ?? ""}`); };
let cookie = "";
async function api(cmd, fields = {}) {
  const r = await fetch(`${API}?cmd=${cmd}`, { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ cmd, ...fields }) });
  const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
  const t = await r.text(); try { return JSON.parse(t); } catch { return { raw: t.slice(0, 300) }; }
}
async function waitPrinted(before, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const p = await printed(); if (p.total > before) return p; await sleep(500); }
  return printed();
}

const mock = await startMock({ port: 0, ctl: 0, tid: "69118151" });
Object.assign(mock.state.defaults, { cardDelayMs: 200, processMs: 150 });
const broker = await startBroker({ srcBroker: path.resolve(here, "../../broker"), name: "i600-" + Date.now(), port: 3078,
  terminals: [{ id: "terminal-1", mockPort: mock.port, tid: "69118151" }],
  zvt: { engine: "v2", legacyApiUrl: API, pollIntervalSeconds: 3600 }, env: { BROKER_TOKEN: "" } });
try {
  await api("login", { userid: 8, password: "test1234", modus: 0, time: Math.floor(Date.now() / 1000), device_id: DEVICE });
  const prod = { name: "Latte macchiato", option: "", extras: [], prodid: 23, price: 4.6, changedPrice: "NO", togo: 0, unit: 0, unitamount: 1, phase: 0, isminusarticle: 0 };
  const ord = await api("order", { tableid: 70, prods: [prod, prod, prod], print: 0, payprinttype: "s", orderoption: "" });
  const ids = (ord.queueids || []).map(String);
  check("setup order", ids.length === 3, ids.join(","));
  const pos = await broker.connectPos({ deviceId: DEVICE });
  await pos.waitFor((m) => m.type === "PAY_ACTIVE", 8000);
  for (let i = 0; i < 40; i++) { pos.send({ type: "REQUEST_TERMINALS" }); await sleep(150); if (pos.msgs.some((e) => e.msg.type === "TERMINAL_LIST" && e.msg.terminals[0]?.v2?.state === "READY")) break; }
  const req = { type: "PAY_REQUEST", commandId: randomUUID(), paymentId: randomUUID(), terminalId: "terminal-1", queueIds: ids, tableId: 70,
    billTotalMinor: 1380, amountMinor: 1380, paymentMethod: 3, host: false };
  pos.send(req);
  const bk = (await pos.waitFor((m) => m.type === "PAY_STATE" && m.payment.paymentId === req.paymentId && m.payment.booking.state === "BOOKED", 20000)).msg.payment.booking;
  check("setup booked", !!bk.billId, `bill ${bk.billId}`);

  // I-600 standard receipt by bill id
  let before = (await printed()).total;
  const c1 = { type: "PAY_PRINT_BILL", commandId: randomUUID(), paymentId: req.paymentId };
  pos.send(c1);
  const pr = (await pos.waitFor((m) => m.commandId === c1.commandId)).msg;
  check("I-600 print request accepted", pr.ok === true && pr.billId === bk.billId, JSON.stringify({ ok: pr.ok, code: pr.code, billId: pr.billId }));
  let cap = await waitPrinted(before);
  check("I-600 receipt captured by Javaprinter -> PDFKASSE", cap.total === before + 1, `captures ${before} -> ${cap.total}`);
  check("I-600 captured receipt shows the bill amount", /13,80/.test(cap.jobs[0]?.text || ""), (cap.jobs[0]?.text || "").split("\n").find((l) => /Summe/.test(l)));

  // I-602 conversion into a Bewirtungsbeleg, with print
  before = cap.total;
  const c2 = { type: "PAY_CONVERT_HOST", commandId: randomUUID(), paymentId: req.paymentId, print: true };
  pos.send(c2);
  const cv = (await pos.waitFor((m) => m.commandId === c2.commandId, 20000)).msg;
  check("I-602 converted", cv.ok === true && cv.newBillId && cv.newBillId !== bk.billId, JSON.stringify({ ok: cv.ok, code: cv.code, newBillId: cv.newBillId, printed: cv.printed }));
  const orig = sql(`SELECT host, COALESCE(status,'') FROM ordersprinter_bill WHERE id=${Number(bk.billId)}`);
  const neu = sql(`SELECT host, COALESCE(status,''), brutto FROM ordersprinter_bill WHERE id=${Number(cv.newBillId)}`);
  const storno = sql(`SELECT COUNT(*) FROM ordersprinter_bill WHERE id > ${Number(bk.billId)} AND id < ${Number(cv.newBillId)} AND status='s' AND brutto='-13.80'`);
  check("I-602 original cancelled (status x)", orig === "0\tx", orig.replace("\t", " "));
  check("I-602 cancellation bill exists (status s, -13.80)", storno === "1", storno);
  check("I-602 new bill is a Bewirtungsbeleg (host 1, 13.80)", neu === "1\t\t13.80", neu.replace(/\t/g, " "));
  check("I-602 journal keeps original and replacement", cv.payment.booking.billId === bk.billId && cv.payment.booking.replacementBillId === String(cv.newBillId), "");
  cap = await waitPrinted(before);
  check("I-602 Bewirtungsbeleg printed and captured", cap.total === before + 1, `captures ${before} -> ${cap.total}`);

  // I-603 a second conversion is refused / returns the stored replacement; legacy-level guard too
  const c3 = { type: "PAY_CONVERT_HOST", commandId: randomUUID(), paymentId: req.paymentId, print: true };
  pos.send(c3);
  const dup = (await pos.waitFor((m) => m.commandId === c3.commandId)).msg;
  check("I-603 second conversion: stored id, nothing new", dup.duplicate === true && String(dup.newBillId) === String(cv.newBillId), JSON.stringify({ duplicate: dup.duplicate, newBillId: dup.newBillId }));
  const direct = await api("bill_make_host", { billid: bk.billId, print: 0 });
  check("I-603 API refuses converting the cancelled original", direct.status === "ERROR" && direct.code === "ALREADY_CONVERTED", JSON.stringify(direct).slice(0, 120));

  // I-600b print after conversion prints the replacement bill
  const c4 = { type: "PAY_PRINT_BILL", commandId: randomUUID(), paymentId: req.paymentId };
  pos.send(c4);
  const pr2 = (await pos.waitFor((m) => m.commandId === c4.commandId)).msg;
  check("I-600b reprint uses the replacement bill", pr2.ok && String(pr2.billId) === String(cv.newBillId), `printed bill ${pr2.billId}`);
  await api("logout", { device_id: DEVICE });
} catch (e) { check("run", false, e.stack); }
finally { await broker.stop(); await mock.close(); }
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
