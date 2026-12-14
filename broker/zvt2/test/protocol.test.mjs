// S3 protocol tests: the REAL broker process (engine v2) with the mock terminal and scripted POS clients.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { startMock } from "../../../tools/zvt-mock/server.mjs";
import { startBroker } from "../../../tools/harness/broker-runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcBroker = path.resolve(here, "../..");
const TID = "69118151";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let mock, broker;

async function up({ defaults = {}, retry = 30 } = {}) {
  mock = await startMock({ port: 0, ctl: 0, tid: TID });
  Object.assign(mock.state.defaults, { cardDelayMs: 150, processMs: 120, abortReplyMs: 100 }, defaults);
  broker = await startBroker({ srcBroker, name: "proto-" + Date.now() + "-" + Math.floor(Math.random() * 1e4),
    terminals: [{ id: "terminal-1", name: "Terminal 1", mockPort: mock.port, tid: TID }],
    zvt: { engine: "v2", pollIntervalSeconds: 3600, retryReservationSeconds: retry } });
}
async function down() { await broker?.stop(); await mock?.close(); broker = mock = null; }
test.afterEach(down);

async function readyPos(opts) {
  const pos = await broker.connectPos(opts);
  await pos.waitFor((m) => m.type === "PAY_ACTIVE", 8000);
  for (let i = 0; i < 60; i++) {                                          // controller connected + registered
    pos.send({ type: "REQUEST_TERMINALS" });
    const e = await pos.waitFor((m) => m.type === "TERMINAL_LIST" && m.ts > Date.now() - 400, 2000).catch(() => null);
    if (e?.msg.terminals?.[0]?.v2?.state === "READY") return pos;
    await sleep(150);
  }
  throw new Error("terminal never READY:\n" + broker.logLines().slice(-20).join("\n"));
}
const req = (o = {}) => ({ type: "PAY_REQUEST", commandId: randomUUID(), paymentId: o.paymentId || randomUUID(), terminalId: "terminal-1",
  queueIds: o.queueIds || [String(Math.floor(Math.random() * 1e9))], tableId: 5, billTotalMinor: 5070, amountMinor: 5070, paymentMethod: "card", ...o });
const finalState = (pos, paymentId, states, ms = 10000) => pos.waitFor((m) => m.type === "PAY_STATE" && m.payment.paymentId === paymentId && states.includes(m.payment.state), ms);
const authsIn = () => mock.state.frames.filter((f) => f.dir === "in" && f.summary.startsWith("authorisation"));
async function presentCard() {                                            // wait for the card prompt, then "tap"
  for (let i = 0; i < 250 && mock.state.active?.state !== "waiting-card"; i++) await sleep(20);
  const r = await fetch(`http://127.0.0.1:${mock.ctl}/card/present`, { method: "POST", body: "{}" });
  if (!r.ok) throw new Error("card present refused: " + (await r.text()));
}

test("C-300 request -> events with increasing revisions -> PAID; terminal free again; card receipt stored", async () => {
  await up();
  const pos = await readyPos();
  const r = req({ amountMinor: 5500 });
  pos.send(r);
  const acc = await pos.waitFor((m) => m.type === "PAY_ACCEPTED" && m.commandId === r.commandId);
  assert.ok(acc.msg.attemptId);
  const done = await finalState(pos, r.paymentId, ["PAID"]);
  assert.equal(done.msg.payment.attempts[0].outcome.amountMinor, 5500);
  assert.equal(done.msg.payment.booking.state, "BOOKING_PENDING");
  const revs = pos.msgs.filter((e) => e.msg.type === "PAY_STATE" && e.msg.payment.paymentId === r.paymentId).map((e) => e.msg.payment.revision);
  assert.deepEqual(revs, [...revs].sort((a, b) => a - b), "revisions never go backwards");
  const term = await pos.waitFor((m) => m.type === "TERMINALS" && m.terminals[0].available === true && m.ts >= done.msg.ts);
  assert.ok(term);
  pos.send({ type: "LIST_CARD_RECEIPTS" });
  const list = await pos.waitFor((m) => m.type === "CARD_RECEIPT_LIST");
  assert.ok(list.msg.receipts.some((x) => x.amountMinor === 5500), "receipt saved through the v1 receipt store");
});

test("C-301 the same command twice (double tap / resend) creates one attempt and one authorisation", async () => {
  await up();
  const pos = await readyPos();
  const r = req();
  pos.send(r); pos.send(r);
  await finalState(pos, r.paymentId, ["PAID"]);
  const replies = pos.msgs.filter((e) => e.msg.type === "PAY_ACCEPTED" && e.msg.commandId === r.commandId);
  assert.equal(replies.length, 2); assert.equal(replies[1].msg.duplicate, true);
  assert.equal(authsIn().length, 1);
});

test("C-302 the same bill from a second POS is rejected while the first payment is active", async () => {
  await up({ defaults: { cardMode: "manual" } });
  const a = await readyPos({ deviceId: "POS-A", clientName: "A" });
  const b = await broker.connectPos({ deviceId: "POS-B", clientName: "B" });
  const r = req({ queueIds: ["900", "901"] });
  a.send(r);
  await a.waitFor((m) => m.type === "PAY_ACCEPTED");
  const r2 = req({ queueIds: ["901", "900"], terminalId: "terminal-1" });
  b.send(r2);
  const rej = await b.waitFor((m) => m.type === "PAY_REJECTED" && m.commandId === r2.commandId);
  assert.equal(rej.msg.code, "BILL_BUSY");
  await presentCard();
  await finalState(a, r.paymentId, ["PAID"]);
});

test("C-303 another POS sees the reservation but cannot cancel or close the payment", async () => {
  await up({ defaults: { cardMode: "manual" } });
  const a = await readyPos({ deviceId: "POS-A", clientName: "A" });
  const b = await broker.connectPos({ deviceId: "POS-B", clientName: "B" });
  const r = req();
  a.send(r);
  await a.waitFor((m) => m.type === "PAY_ACCEPTED");
  const t = await b.waitFor((m) => m.type === "TERMINALS" && m.terminals[0].reservedByOther === true);
  assert.equal(t.msg.terminals[0].available, false);
  const c = { type: "PAY_CANCEL", commandId: randomUUID(), paymentId: r.paymentId };
  b.send(c);
  assert.equal((await b.waitFor((m) => m.commandId === c.commandId)).msg.code, "NOT_OWNER");
  const cl = { type: "PAY_CLOSE", commandId: randomUUID(), paymentId: r.paymentId };
  b.send(cl);
  assert.equal((await b.waitFor((m) => m.commandId === cl.commandId)).msg.code, "NOT_OWNER");
  const other = req();
  b.send(other);
  assert.equal((await b.waitFor((m) => m.commandId === other.commandId)).msg.code, "TERMINAL_BUSY", "no queuing of a second payment");
  await presentCard();
  await finalState(a, r.paymentId, ["PAID"]);
  assert.equal(b.msgs.filter((e) => e.msg.type === "PAY_STATE").length, 0, "payment details only go to the owner");
});

test("C-304/C-306 reload during the payment: the payment continues and is restored on reconnect", async () => {
  await up({ defaults: { cardMode: "manual" } });
  let pos = await readyPos({ deviceId: "POS-R" });
  const r = req();
  pos.send(r);
  await pos.waitFor((m) => m.type === "PAY_ACCEPTED");
  pos.close();                                                            // browser reload
  await sleep(200);
  await presentCard();
  await sleep(800);                                                       // payment completes with no POS connected
  pos = await broker.connectPos({ deviceId: "POS-R" });
  const act = await pos.waitFor((m) => m.type === "PAY_ACTIVE");
  const p = act.msg.payments.find((x) => x.paymentId === r.paymentId);
  assert.ok(p, "restored after reload");
  assert.equal(p.state, "PAID", "paid while disconnected, booking still pending -> still listed");
});

test("C-307 an old (v1) POS page is told to reload instead of paying", async () => {
  await up();
  const pos = await readyPos();
  pos.send({ type: "PAYMENT_REQUEST", requestId: "old-1", amountMinor: 1000, currency: "EUR", terminalId: "terminal-1" });
  const m = await pos.waitFor((x) => x.type === "PAYMENT_STATUS" && x.requestId === "old-1");
  assert.equal(m.msg.error, "UPGRADE_REQUIRED");
  assert.equal(authsIn().length, 0);
});

test("C-309 cancel with tip (13.12. flow): CANCELLING -> CANCELLED -> same payment, new amount -> PAID, one charge", async () => {
  await up({ defaults: { cardMode: "manual", onAbort: "cancel" } });
  const pos = await readyPos();
  const r = req({ amountMinor: 5070 });
  pos.send(r);
  await pos.waitFor((m) => m.type === "PAY_ACCEPTED");
  for (let i = 0; i < 100 && mock.state.active?.state !== "waiting-card"; i++) await sleep(20);
  const c = { type: "PAY_CANCEL", commandId: randomUUID(), paymentId: r.paymentId };
  pos.send(c); pos.send({ ...c });                                         // hammered cancel button
  const cr = await pos.waitFor((m) => m.type === "PAY_CANCEL_RESULT" && m.commandId === c.commandId);
  assert.equal(cr.msg.state, "CANCELLING"); assert.equal(cr.msg.how, "abort-sent");
  const retry = await finalState(pos, r.paymentId, ["RETRY"]);
  assert.equal(retry.msg.payment.attempts[0].state, "CANCELLED");
  assert.ok(retry.msg.payment.reservationExpiresAt, "terminal kept for the new amount");
  mock.state.defaults.cardMode = "auto";
  const r2 = { ...r, commandId: randomUUID(), amountMinor: 5500, queueIds: undefined, billTotalMinor: undefined };
  pos.send(r2);
  const paid = await finalState(pos, r.paymentId, ["PAID"]);
  assert.equal(paid.msg.payment.attempts.length, 2);
  assert.equal(paid.msg.payment.attempts[1].tipMinor, 430);
  assert.deepEqual(mock.state.txns.map((t) => t.amountMinor), [5500]);
});

test("C-309b closing after a cancel frees the terminal at once; the retry window frees it after expiry", async () => {
  await up({ defaults: { outcome: "decline" }, retry: 2 });
  const pos = await readyPos();
  const r = req(); pos.send(r);
  await finalState(pos, r.paymentId, ["RETRY"]);
  const t1 = await pos.waitFor((m) => m.type === "TERMINALS" && m.terminals[0].reservedBySelf === true);
  assert.ok(t1);
  await pos.waitFor((m) => m.type === "TERMINALS" && m.terminals[0].available === true, 5000);   // 2 s retry window
  const r2 = req(); pos.send(r2);
  await finalState(pos, r2.paymentId, ["RETRY"]);
  const cl = { type: "PAY_CLOSE", commandId: randomUUID(), paymentId: r2.paymentId };
  pos.send(cl);
  assert.equal((await pos.waitFor((m) => m.commandId === cl.commandId)).msg.state, "CLOSED");
});

test("C-308 broker killed during the authorisation: after restart UNKNOWN, terminal blocked, cashier resolves", async () => {
  await up({ defaults: { cardMode: "manual" } });
  let pos = await readyPos({ deviceId: "POS-K" });
  const r = req(); pos.send(r);
  await pos.waitFor((m) => m.type === "PAY_ACCEPTED");
  for (let i = 0; i < 100 && mock.state.active?.state !== "waiting-card"; i++) await sleep(20);
  const runDir = broker.runDir;
  await broker.stop({ keep: true, signal: "SIGKILL" });                     // power cut of the broker
  broker = await startBroker({ srcBroker, reuseRunDir: runDir, terminals: [{ id: "terminal-1", mockPort: mock.port, tid: TID }], zvt: { engine: "v2" } });
  pos = await broker.connectPos({ deviceId: "POS-K" });
  const act = await pos.waitFor((m) => m.type === "PAY_ACTIVE", 8000);
  const p = act.msg.payments.find((x) => x.paymentId === r.paymentId);
  assert.equal(p.state, "UNRESOLVED");
  assert.equal(p.attempts[0].state, "UNKNOWN");
  assert.ok(act.msg.unresolved.some((u) => u.payment_id === r.paymentId), "in the central unresolved list");
  const r2 = req(); pos.send(r2);
  const rej = await pos.waitFor((m) => m.commandId === r2.commandId);
  assert.ok(["TERMINAL_RECOVERING", "TERMINAL_BUSY"].includes(rej.msg.code), `blocked: ${rej.msg.code}`);
  assert.equal(broker.log.some((l) => /recovery .*"unknown":\["/.test(l.line)), true, "recovery ran before commands");
  const other = await broker.connectPos({ deviceId: "POS-OTHER" });       // any cashier may resolve
  const res = { type: "RESOLVE_ATTEMPT", commandId: randomUUID(), attemptId: p.attempts[0].attemptId, decision: "NOT_PERFORMED", evidence: { checkedTerminalJournal: true } };
  other.send(res);
  const rr = await other.waitFor((m) => m.commandId === res.commandId);
  assert.equal(rr.msg.state, "CANCELLED");
  other.send({ ...res });
  assert.equal((await other.waitFor((m) => m.commandId === res.commandId && m.duplicate)).msg.duplicate, true, "second click changes nothing");
});
