// C-900 restart-recovery matrix: the REAL broker (engine v2) is killed with SIGKILL (no clean shutdown) in each state of the
// payment, booking and Storno flows and started again on the same run directory (journal, receipts, registry kept).
// After every restart: journal invariants hold, the outcome is the safe one (never a silent charge, never a second booking),
// the POS gets the state back with PAY_ACTIVE, and the cashier can finish the case.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startMock } from "../../../tools/zvt-mock/server.mjs";
import { startApiStub } from "../../../tools/api-stub/server.mjs";
import { startBroker } from "../../../tools/harness/broker-runner.mjs";
import { Journal } from "../journal.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcBroker = path.resolve(here, "../..");
const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");
const TID = "69118151";
const SESSION = "POSTESTSESS=sess-c900";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let mock, stub, broker, pos;

async function up({ mockDefaults = {}, zvt = {} } = {}) {
  mock = await startMock({ port: 0, ctl: 0, tid: TID });
  Object.assign(mock.state.defaults, { cardDelayMs: 150, processMs: 80, abortReplyMs: 80, ...mockDefaults });
  stub = await startApiStub();
  broker = await startBroker({ srcBroker, name: "c900-" + Date.now() + "-" + Math.floor(Math.random() * 1e4),
    terminals: [{ id: "terminal-1", mockPort: mock.port, tid: TID }],
    zvt: { engine: "v2", legacyApiUrl: stub.url, pollIntervalSeconds: 3600, bookingTimeoutSeconds: 2, bookingInflightSeconds: 6, retryReservationSeconds: 30, ...zvt } });
  pos = await connect();
}
async function down() { try { pos?.close(); } catch (_) {} await broker?.stop(); await mock?.close(); await stub?.close(); }
test.afterEach(down);

async function announce() {
  stub.state.sessions.add(SESSION);
  const r = await fetch(`http://127.0.0.1:${broker.port}/session`, { method: "POST", headers: { "Content-Type": "application/json", "X-Broker-Token": "test" },
    body: JSON.stringify({ event: "SESSION", deviceId: "POS-C900", userId: "8", sessionName: "POSTESTSESS", sessionId: "sess-c900" }) });
  assert.equal(r.status, 200);
}
async function connect({ waitReady = true } = {}) {
  const p = await broker.connectPos({ deviceId: "POS-C900" });
  p.active = (await p.waitFor((m) => m.type === "PAY_ACTIVE", 10000)).msg;
  if (!waitReady) return p;
  for (let i = 0; i < 60; i++) {
    p.send({ type: "REQUEST_TERMINALS" });
    const e = await p.waitFor((m) => m.type === "TERMINAL_LIST" && m.ts > Date.now() - 400, 2000).catch(() => null);
    if (e?.msg.terminals?.[0]?.v2?.state === "READY") return p;
    await sleep(150);
  }
  throw new Error("terminal not ready");
}
/** SIGKILL the broker, start it again on the same run directory, reconnect the POS */
async function crashAndRestart({ waitReady = false } = {}) {
  try { pos.close(); } catch (_) {}
  const { runDir, port } = broker;
  await broker.stop({ keep: true, signal: "SIGKILL" });
  broker = await startBroker({ srcBroker, reuseRunDir: runDir, port });
  pos = await connect({ waitReady });
  return broker.logLines().find((l) => /recovery \{/.test(l)) || "";
}
const jq = (q, ...a) => { const db = new Database(path.join(broker.brokerDir, "payments-v2.sqlite"), { readonly: true }); try { return db.prepare(q).all(...a); } finally { db.close(); } };
const attemptState = () => jq("SELECT state FROM attempts ORDER BY created_at DESC LIMIT 1")[0]?.state;
async function until(fn, ms = 8000, what = "condition") { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error("timeout: " + what); await sleep(20); } }
function payReq(o = {}) {
  const r = { type: "PAY_REQUEST", commandId: randomUUID(), paymentId: randomUUID(), terminalId: "terminal-1", queueIds: [String(Math.floor(Math.random() * 1e9))],
    tableId: 9, billTotalMinor: 1000, amountMinor: 1000, paymentMethod: 3, ...o };
  pos.send(r); return r;
}
const payState = (paymentId, pred, ms = 10000) => pos.waitFor((m) => (m.type === "PAY_STATE" || m.type === "PAY_STATUS") && m.payment?.paymentId === paymentId && pred(m.payment), ms);
/** journal consistency after the run (broker stopped, journal opened by the real Journal class) */
async function assertConsistent() {
  const { runDir, port } = broker;
  await broker.stop({ keep: true });
  const j = new Journal(path.join(runDir, "broker", "payments-v2.sqlite"));
  try {
    assert.equal(j.db.pragma("integrity_check", { simple: true }), "ok");
    assert.deepEqual(j.checkInvariants(), []);
  } finally { j.close(); }
  broker = await startBroker({ srcBroker, reuseRunDir: runDir, port });     // afterEach stops and removes it
}
const authFrames = () => mock.state.frames.filter((f) => f.dir === "in" && f.cmd === "06 01");

test("C-900a killed while PREPARING (status check before the authorisation): FAILED never sent -> RETRY, no 06 01 on the wire", async () => {
  await up({ mockDefaults: { statusAckDelayMs: 4000 } });
  await announce();
  const r = payReq();
  await until(() => attemptState() === "PREPARING", 5000, "PREPARING");
  const rec = await crashAndRestart();
  assert.match(rec, /"failedNeverSent":\["/);
  assert.equal(authFrames().length, 0, "the authorisation was never sent");
  const s = pos.active.payments.find((p) => p.paymentId === r.paymentId);
  assert.equal(s.state, "RETRY");
  mock.state.defaults.statusAckDelayMs = 0;
  await announce();                                                         // the page re-announces its session on REGISTERED
  // the cashier can send again on the same payment
  await until(() => jq("SELECT 1 FROM reservations").length || true);
  for (let i = 0; i < 60; i++) { pos.send({ type: "REQUEST_TERMINALS" }); const e = await pos.waitFor((m) => m.type === "TERMINAL_LIST" && m.ts > Date.now() - 400, 2000).catch(() => null); if (e?.msg.terminals?.[0]?.v2?.state === "READY") break; await sleep(150); }
  const again = { ...r, commandId: randomUUID() };
  pos.send(again);
  const reply = (await pos.waitFor((m) => m.commandId === again.commandId)).msg;
  assert.equal(reply.type, "PAY_ACCEPTED", JSON.stringify({ type: reply.type, code: reply.code, message: reply.message }));
  const fin = (await payState(r.paymentId, (p) => p.attempts.length === 2 && ["SUCCESS", "FAILED", "DECLINED", "CANCELLED", "UNKNOWN"].includes(p.attempts.at(-1).state), 15000)
    .catch((e) => { console.log(broker.logLines().filter((l) => !/ (RX|TX)$| RX | TX /.test(l)).slice(-40).join("\n")); console.log(JSON.stringify(pos.msgs.slice(-8).map((x) => x.msg))); throw e; })).msg.payment;
  assert.equal(fin.attempts.at(-1).state, "SUCCESS", JSON.stringify(fin.attempts.at(-1).outcome));
  await payState(r.paymentId, (p) => p.booking.state === "BOOKED", 15000);
  assert.equal(stub.state.calls.filter((c) => c.cmd === "paydesk_pay").length, 1);
  await assertConsistent();
});

test("C-900b killed while waiting for the card: UNKNOWN, bill + terminal blocked, EOD blocked; resolve NOT_PERFORMED frees both", async () => {
  await up({ mockDefaults: { cardMode: "manual" } });
  await announce();
  const r = payReq();
  await until(() => mock.state.active?.state === "waiting-card", 5000, "waiting-card");
  const rec = await crashAndRestart();
  assert.match(rec, /"unknown":\["/);
  const s = pos.active.payments.find((p) => p.paymentId === r.paymentId);
  assert.equal(s.state, "UNRESOLVED");
  assert.ok(pos.active.unresolved.some((u) => u.payment_id === r.paymentId && u.unknown_attempt_id), "listed centrally with the attempt id");
  const t = pos.active.terminals.find((x) => x.id === "terminal-1");
  assert.equal(t.state, "RECOVERING"); assert.equal(t.available, false);
  // another bill on that terminal is refused, EOD is blocked
  const other = payReq({ queueIds: ["c900b-2"] });
  assert.equal((await pos.waitFor((m) => m.commandId === other.commandId)).msg.code, "TERMINAL_RECOVERING");
  pos.send({ type: "TERMINAL_EOD", terminalId: "terminal-1" });
  assert.equal((await pos.waitFor((m) => m.type === "EOD_RESULT", 8000)).msg.status, "BLOCKED");
  // same bill again (other payment id): refused, the bill is in an unresolved payment
  const again = payReq({ queueIds: r.queueIds });
  assert.equal((await pos.waitFor((m) => m.commandId === again.commandId)).msg.code, "BILL_BUSY");
  const res = { type: "RESOLVE_ATTEMPT", commandId: randomUUID(), attemptId: s.attempts.at(-1).attemptId, decision: "NOT_PERFORMED", evidence: { note: "terminal journal: nothing" } };
  pos.send(res);
  assert.equal((await pos.waitFor((m) => m.commandId === res.commandId)).msg.state, "CANCELLED");
  await payState(r.paymentId, (p) => p.state === "RETRY");
  await pos.waitFor((m) => m.type === "TERMINALS" && m.terminals.find((x) => x.id === "terminal-1")?.state === "READY", 10000);
  assert.equal(stub.state.calls.filter((c) => c.cmd === "paydesk_pay").length, 0, "nothing booked");
  await assertConsistent();
});

test("C-900c killed while CANCELLING (terminal ignores the abort): UNKNOWN, never silently CANCELLED", async () => {
  await up({ mockDefaults: { cardMode: "manual", onAbort: "ignore" } });
  await announce();
  const r = payReq();
  await until(() => mock.state.active?.state === "waiting-card", 5000, "waiting-card");
  pos.send({ type: "PAY_CANCEL", commandId: randomUUID(), paymentId: r.paymentId });
  await until(() => attemptState() === "CANCELLING", 5000, "CANCELLING");
  const rec = await crashAndRestart();
  assert.match(rec, /"unknown":\["/);
  assert.equal(pos.active.payments.find((p) => p.paymentId === r.paymentId).state, "UNRESOLVED");
  await assertConsistent();
});

test("C-900d killed with a paid payment waiting for a session: booking resumes after restart, exactly once", async () => {
  await up();
  const r = payReq();                                                       // no session announced yet
  await payState(r.paymentId, (p) => p.state === "PAID" && p.booking.state === "BOOKING_PENDING");
  await crashAndRestart();
  const s = pos.active.payments.find((p) => p.paymentId === r.paymentId);
  assert.equal(s.state, "PAID"); assert.equal(s.booking.state, "BOOKING_PENDING");
  await announce();
  await payState(r.paymentId, (p) => p.booking.state === "BOOKED");
  assert.equal(stub.state.calls.filter((c) => c.cmd === "paydesk_pay").length, 1);
  await assertConsistent();
});

test("C-900e killed while the legacy booking call runs: BOOKING_UNKNOWN -> lookup -> booked once (no second paydesk_pay)", async () => {
  await up();
  await announce();
  stub.state.payMode = "slow"; stub.state.slowMs = 2500;                   // the PHP request keeps running after the broker died
  const r = payReq();
  await until(() => stub.state.calls.some((c) => c.cmd === "paydesk_pay"), 8000, "pay call");
  await sleep(200);
  const rec = await crashAndRestart();
  assert.match(rec, /"bookingUnknown":\["/);
  stub.state.payMode = "ok";
  await announce();
  await payState(r.paymentId, (p) => p.booking.state === "BOOKED", 20000);
  await sleep(1500);
  assert.equal(stub.state.calls.filter((c) => c.cmd === "paydesk_pay").length, 1, "never a second booking call");
  assert.equal(new Set([...stub.state.bills.values()]).size, 1, "one bill");
  await assertConsistent();
});

test("C-900i restart while the legacy call is still running and the lookup comes first: no second booking (in-flight window)", async () => {
  await up({ zvt: { bookingInflightSeconds: 12 } });
  await announce();
  stub.state.payMode = "slow"; stub.state.slowMs = 9000;                   // PHP still busy for 9 s after the broker died
  const r = payReq();
  await until(() => stub.state.calls.some((c) => c.cmd === "paydesk_pay"), 8000, "pay call");
  await crashAndRestart();
  stub.state.payMode = "ok";
  await announce();                                                         // lookup runs at once: the stub has NOT booked yet
  await until(() => stub.state.calls.some((c) => c.cmd === "queue_bill_lookup"), 8000, "lookup");
  assert.equal([...stub.state.bills.values()].length, 0, "lookup came before the legacy finished");
  await payState(r.paymentId, (p) => p.booking.state === "BOOKED", 30000);
  await sleep(1000);
  assert.equal(stub.state.calls.filter((c) => c.cmd === "paydesk_pay").length, 1, "never a second booking call");
  assert.equal(new Set([...stub.state.bills.values()]).size, 1);
  await assertConsistent();
});

test("C-900f killed in RETRY: reservation gets an expiry, POS sees RETRY, PAY_CLOSE ends it", async () => {
  await up();
  await announce();
  mock.state.defaults.outcome = "decline";
  const r = payReq();
  await payState(r.paymentId, (p) => p.state === "RETRY");
  await crashAndRestart();
  const s = pos.active.payments.find((p) => p.paymentId === r.paymentId);
  assert.equal(s.state, "RETRY");
  assert.ok(s.reservationExpiresAt && s.reservationExpiresAt > Date.now(), "reservation still held with an expiry");
  const c = { type: "PAY_CLOSE", commandId: randomUUID(), paymentId: r.paymentId };
  pos.send(c);
  assert.equal((await pos.waitFor((m) => m.commandId === c.commandId)).msg.state, "CLOSED");
  assert.equal(jq("SELECT COUNT(*) n FROM reservations")[0].n, 0);
  await assertConsistent();
});

test("C-900g killed during a Storno at the card prompt: reversal UNKNOWN, terminal + EOD blocked until resolved", async () => {
  await up();
  await announce();
  const r = payReq({ amountMinor: 1200, billTotalMinor: 1200 });
  await payState(r.paymentId, (p) => p.booking.state === "BOOKED");
  pos.send({ type: "LIST_CARD_RECEIPTS" });
  const entry = (await pos.waitFor((m) => m.type === "CARD_RECEIPT_LIST")).msg.receipts.find((e) => e.amountMinor === 1200);
  mock.state.defaults.cardMode = "manual";
  pos.send({ type: "PAY_REVERSE", commandId: randomUUID(), receiptEntryId: entry.id });
  await until(() => mock.state.active?.state === "waiting-card", 5000, "reversal waiting-card");
  const rec = await crashAndRestart();
  assert.match(rec, /"reversalUnknown":\["/);
  const rv = pos.active.reversals.find((x) => x.state === "UNKNOWN");
  assert.ok(rv, "unknown reversal listed");
  pos.send({ type: "TERMINAL_EOD", terminalId: "terminal-1" });
  assert.equal((await pos.waitFor((m) => m.type === "EOD_RESULT", 8000)).msg.status, "BLOCKED");
  const res = { type: "RESOLVE_REVERSAL", commandId: randomUUID(), reversalId: rv.reversal_id, decision: "NOT_PERFORMED", evidence: { note: "terminal: no Storno" } };
  pos.send(res);
  assert.equal((await pos.waitFor((m) => m.commandId === res.commandId)).msg.type, "REVERSAL_RESOLVED");
  mock.state.defaults.cardMode = "auto";
  await pos.waitFor((m) => m.type === "TERMINALS" && m.terminals.find((x) => x.id === "terminal-1")?.state === "READY", 10000);
  pos.send({ type: "TERMINAL_EOD", terminalId: "terminal-1" });
  assert.equal((await pos.waitFor((m) => m.type === "EOD_RESULT" && m.status !== "BLOCKED", 15000)).msg.status, "SUCCESS");
  await assertConsistent();
});

test("C-900h killed while idle: clean start, nothing unresolved", async () => {
  await up();
  await announce();
  const r = payReq();
  await payState(r.paymentId, (p) => p.booking.state === "BOOKED");
  const rec = await crashAndRestart({ waitReady: true });
  assert.match(rec, /"failedNeverSent":\[\],"unknown":\[\],"bookingUnknown":\[\]/);
  assert.equal(pos.active.payments.length, 0);
  assert.equal(pos.active.unresolved.length, 0);
  await assertConsistent();
});
