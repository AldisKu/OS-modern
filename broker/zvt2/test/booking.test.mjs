// S4 component tests: server-side booking by session capture. Real broker (engine v2) + mock terminal + API stub.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { startMock } from "../../../tools/zvt-mock/server.mjs";
import { startApiStub } from "../../../tools/api-stub/server.mjs";
import { startBroker } from "../../../tools/harness/broker-runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcBroker = path.resolve(here, "../..");
const TID = "69118151";
const SESSION_ID = "s3cr3tSess10n0123456789";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let mock, stub, broker;

async function up() {
  mock = await startMock({ port: 0, ctl: 0, tid: TID });
  Object.assign(mock.state.defaults, { cardDelayMs: 100, processMs: 80 });
  stub = await startApiStub();
  broker = await startBroker({ srcBroker, name: "book-" + Date.now() + "-" + Math.floor(Math.random() * 1e4),
    terminals: [{ id: "terminal-1", mockPort: mock.port, tid: TID }],
    zvt: { engine: "v2", legacyApiUrl: stub.url, bookingTimeoutSeconds: 2, bookingInflightSeconds: 3, pollIntervalSeconds: 3600 } });
}
async function down() { await broker?.stop(); await mock?.close(); await stub?.close(); }
test.afterEach(down);

async function postSession(deviceId, { event = "SESSION", token = "test", sessionId = SESSION_ID } = {}) {
  const r = await fetch(`http://127.0.0.1:${broker.port}/session`, { method: "POST", headers: { "Content-Type": "application/json", "X-Broker-Token": token },
    body: JSON.stringify({ event, deviceId, userId: "8", userName: "kasse", sessionName: "POSTESTSESS", sessionId }) });
  return r.status;
}
async function pos(deviceId = "POS-B1") {
  const p = await broker.connectPos({ deviceId });
  await p.waitFor((m) => m.type === "PAY_ACTIVE", 8000);
  for (let i = 0; i < 60; i++) {
    p.send({ type: "REQUEST_TERMINALS" });
    const e = await p.waitFor((m) => m.type === "TERMINAL_LIST" && m.ts > Date.now() - 400, 2000).catch(() => null);
    if (e?.msg.terminals?.[0]?.v2?.state === "READY") return p;
    await sleep(150);
  }
  throw new Error("terminal not ready");
}
const pay = (p, o = {}) => {
  const r = { type: "PAY_REQUEST", commandId: randomUUID(), paymentId: randomUUID(), terminalId: "terminal-1", queueIds: ["7001", "7002"],
    tableId: 12, billTotalMinor: 5070, amountMinor: 5500, paymentMethod: 3, ...o };
  p.send(r); return r;
};
const booking = (p, paymentId, states, ms = 10000) => p.waitFor((m) => m.type === "PAY_STATE" && m.payment.paymentId === paymentId && states.includes(m.payment.booking.state), ms);
const payCalls = () => stub.state.calls.filter((c) => c.cmd === "paydesk_pay");

test("C-400 success: booked with the cashier's session, tip is ALWAYS 0 even when the card amount is above the bill, e-bon returned", async () => {
  await up();
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`);
  assert.equal(await postSession("POS-B1"), 200);
  const p = await pos();
  const r = pay(p);
  const done = await booking(p, r.paymentId, ["BOOKED"]);
  assert.equal(done.msg.payment.booking.billId, "50001");
  assert.equal(done.msg.payment.booking.ebonRef, "ref-50001");
  const c = payCalls()[0];
  assert.equal(c.cookie, `POSTESTSESS=${SESSION_ID}`);
  assert.equal(c.body.ids, "7001,7002"); assert.equal(c.body.tip, 0, "tip must always be 0 (owner decision)"); assert.equal(c.body.paymentid, 3); assert.equal(c.body.tableid, "12");
});

test("C-401/C-402 no or expired session: booking waits (PENDING) and runs when a session is announced", async () => {
  await up();
  const p = await pos();
  const r = pay(p);
  await booking(p, r.paymentId, ["BOOKING_PENDING"]);
  await sleep(500);
  assert.equal(payCalls().length, 0, "nothing booked without a session");
  await postSession("POS-B1");                                             // session announced but not logged in at the API (expired)
  await sleep(600);
  assert.equal(payCalls().length, 0, "expired session: no pay call");
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`);
  await postSession("POS-B1");                                             // fresh login
  await booking(p, r.paymentId, ["BOOKED"]);
  assert.equal(payCalls().length, 1);
});

test("C-403 legacy refuses: BOOKING_FAILED, card payment preserved, bill in the unresolved list", async () => {
  await up();
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`); await postSession("POS-B1");
  stub.state.payMode = "error";
  const p = await pos();
  const r = pay(p);
  const f = await booking(p, r.paymentId, ["BOOKING_FAILED"]);
  assert.equal(f.msg.payment.state, "PAID");
  p.send({ type: "UNRESOLVED_LIST" });
  const u = await p.waitFor((m) => m.type === "UNRESOLVED" && m.items.some((x) => x.payment_id === r.paymentId && x.booking_state === "BOOKING_FAILED"));
  assert.equal(u.msg.items.find((x) => x.payment_id === r.paymentId).booking_state, "BOOKING_FAILED");
});

test("C-404 reply lost after booking: UNKNOWN, lookup finds the bill, no second pay call", async () => {
  await up();
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`); await postSession("POS-B1");
  stub.state.payMode = "lostBooked";
  const p = await pos();
  const r = pay(p);
  const done = await booking(p, r.paymentId, ["BOOKED"]);
  assert.equal(done.msg.payment.booking.billId, "50001");
  assert.equal(payCalls().length, 1, "never repeated");
  assert.ok(p.msgs.some((e) => e.msg.type === "PAY_STATE" && e.msg.payment.booking.state === "BOOKING_UNKNOWN"));
});

test("C-405 reply lost without booking: lookup proves nothing was booked, exactly one retry", async () => {
  await up();
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`); await postSession("POS-B1");
  stub.state.payMode = "lostNotBooked";
  const p = await pos();
  const r = pay(p);
  await p.waitFor((m) => m.type === "PAY_STATE" && m.payment.paymentId === r.paymentId && m.payment.booking.state === "BOOKING_UNKNOWN");
  stub.state.payMode = "ok";
  const done = await booking(p, r.paymentId, ["BOOKED"]);
  assert.ok(done);
  assert.equal(payCalls().length, 2);
  assert.deepEqual([...new Set(stub.state.bills.values())], [50001], "one bill");
});

test("C-407 the session id never appears in the broker log, the journal file or a POS message", async () => {
  await up();
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`); await postSession("POS-B1");
  const p = await pos();
  const r = pay(p);
  await booking(p, r.paymentId, ["BOOKED"]);
  await sleep(200);
  assert.ok(!broker.log.some((l) => l.line.includes(SESSION_ID)), "broker log");
  assert.ok(!p.msgs.some((e) => JSON.stringify(e.msg).includes(SESSION_ID)), "POS messages");
  const files = fs.readdirSync(broker.brokerDir).filter((f) => f.startsWith("payments-v2"));
  for (const f of files) assert.ok(!fs.readFileSync(path.join(broker.brokerDir, f)).includes(SESSION_ID), `journal file ${f}`);
});

test("C-408 /session needs the token; SESSION_END removes the session", async () => {
  await up();
  assert.equal(await postSession("POS-B1", { token: "wrong" }), 403);
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`);
  await postSession("POS-B1");
  await postSession("POS-B1", { event: "SESSION_END" });
  const p = await pos();
  const r = pay(p);
  await booking(p, r.paymentId, ["BOOKING_PENDING"]);
  await sleep(500);
  assert.equal(payCalls().length, 0, "logged out: no booking");
});

test("C-410 RESOLVE_BOOKING: FAILED -> RETRY books again; manual BOOKED needs a note; unresolved list carries the details", async () => {
  await up();
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`);
  await postSession("POS-B1");
  const p = await pos();
  stub.state.payMode = "error";                                            // legacy refuses -> BOOKING_FAILED
  const r = pay(p);
  await booking(p, r.paymentId, ["BOOKING_FAILED"]);
  const list = (await p.waitFor((m) => m.type === "UNRESOLVED" && m.items.some((u) => u.payment_id === r.paymentId && u.booking_state === "BOOKING_FAILED"))).msg;
  const item = list.items.find((u) => u.payment_id === r.paymentId);
  assert.equal(String(item.table_id), "12");
  assert.ok(item.booking_error && /Keine Artikel/.test(item.booking_error));
  // a wrong decision is refused
  const bad = { type: "RESOLVE_BOOKING", commandId: randomUUID(), paymentId: r.paymentId, decision: "NOPE" };
  p.send(bad);
  assert.equal((await p.waitFor((m) => m.commandId === bad.commandId)).msg.code, "INVALID");
  // manual BOOKED without a note is refused
  const noNote = { type: "RESOLVE_BOOKING", commandId: randomUUID(), paymentId: r.paymentId, decision: "BOOKED", evidence: {} };
  p.send(noNote);
  assert.equal((await p.waitFor((m) => m.commandId === noNote.commandId)).msg.code, "INVALID");
  // retry books once the legacy accepts again
  stub.state.payMode = "ok";
  const retry = { type: "RESOLVE_BOOKING", commandId: randomUUID(), paymentId: r.paymentId, decision: "RETRY", evidence: { note: "test" } };
  p.send(retry);
  assert.equal((await p.waitFor((m) => m.commandId === retry.commandId)).msg.type, "BOOKING_RESOLVED");
  const done = await booking(p, r.paymentId, ["BOOKED"]);
  assert.equal(done.msg.payment.booking.billId, "50001");
  assert.equal(payCalls().length, 2);
  // second payment: refused, then marked as booked by hand
  stub.state.payMode = "error";
  const r2 = pay(p, { queueIds: ["7101"], billTotalMinor: 460, amountMinor: 460 });
  await booking(p, r2.paymentId, ["BOOKING_FAILED"]);
  const man = { type: "RESOLVE_BOOKING", commandId: randomUUID(), paymentId: r2.paymentId, decision: "BOOKED", billId: "4711", evidence: { note: "von Hand in OrderSprinter gebucht" } };
  p.send(man);
  const ok = (await p.waitFor((m) => m.commandId === man.commandId)).msg;
  assert.equal(ok.type, "BOOKING_RESOLVED");
  assert.equal(ok.payment.booking.state, "BOOKED");
  assert.equal(ok.payment.booking.billId, "4711");
  // a settled booking cannot be resolved again
  const again = { type: "RESOLVE_BOOKING", commandId: randomUUID(), paymentId: r2.paymentId, decision: "RETRY", evidence: { note: "x" } };
  p.send(again);
  assert.equal((await p.waitFor((m) => m.commandId === again.commandId)).msg.code, "STALE");
});

test("C-411 PAY_PRINT_CARD_RECEIPT finds the receipt of the paid attempt; unknown payment -> NOT_FOUND", async () => {
  await up();
  stub.state.sessions.add(`POSTESTSESS=${SESSION_ID}`);
  await postSession("POS-B1");
  const p = await pos();
  const r = pay(p);
  const done = await booking(p, r.paymentId, ["BOOKED"]);
  assert.ok(done.msg.payment.paidAttemptId, "snapshot exposes paidAttemptId");
  p.send({ type: "PAY_PRINT_CARD_RECEIPT", paymentId: r.paymentId });
  const pr = (await p.waitFor((m) => m.type === "CARD_RECEIPT_PRINTED", 8000)).msg;
  // printing goes to a dead test printer: the request must reach the printer path with the stored entry id
  assert.equal(pr.copyType, "customer");
  assert.ok(pr.id && pr.error !== "NOT_FOUND", JSON.stringify(pr));
  p.send({ type: "PAY_PRINT_CARD_RECEIPT", paymentId: "no-such-payment" });
  const nf = (await p.waitFor((m) => m.type === "CARD_RECEIPT_PRINTED" && m.paymentId === "no-such-payment")).msg;
  assert.equal(nf.error, "NOT_FOUND");
});
