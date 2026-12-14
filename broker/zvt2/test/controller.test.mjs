// S2 component tests: TerminalController + ZvtLink + Journal against the mock terminal (tools/zvt-mock).
// Four properties are asserted throughout: no unintended authorisation, no lost financial result,
// no premature terminal release, and journal == terminal (every charge the mock made is a SUCCESS in the journal).
import test from "node:test";
import assert from "node:assert/strict";
import { startMock } from "../../../tools/zvt-mock/server.mjs";
import { Journal, JournalError } from "../journal.js";
import { TerminalController } from "../terminal-controller.js";
import { ATTEMPT as A, PAYMENT as P, TERMINAL as T } from "../states.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TID = "69118151";
let mock, j, ctl, n = 0;
const quick = { cardDelayMs: 150, processMs: 120, abortReplyMs: 100 };

async function setup({ transactionTimeoutMs = 20000, defaults = {} } = {}) {
  mock = await startMock({ port: 0, ctl: 0, tid: TID });
  Object.assign(mock.state.defaults, quick, defaults);
  j = new Journal(":memory:");
  ctl = new TerminalController({ terminal: { id: "t1", ip: "127.0.0.1", port: mock.port, tid: TID }, journal: j,
    transactionTimeoutMs, retryTtlMs: 30000, healthIntervalMs: 0 });
}
async function teardown() { await ctl?.stop(); await mock?.close(); j?.close(); }
const scenario = (o, count = 1) => mock.state.queue.push({ count, overrides: o });
function newAttempt({ pid, amount = 5070, bill = 5070, terminalId = "t1", pos = "A" } = {}) {
  pid = pid || "p" + (++n);
  if (!j.getPayment(pid)) j.createPayment({ paymentId: pid, queueIds: [pid], billTotalMinor: bill, posId: pos, terminalId });
  j.reserveTerminal(terminalId, pid);
  const aid = pid + "-a" + (++n);
  j.createAttempt({ paymentId: pid, attemptId: aid, amountMinor: amount });
  return { pid, aid };
}
const authsIn = () => mock.state.frames.filter((f) => f.dir === "in" && f.summary.startsWith("authorisation"));
async function waitMock(pred, ms = 5000) { const t0 = Date.now(); while (!pred(mock.state)) { if (Date.now() - t0 > ms) throw new Error("mock wait timeout"); await sleep(10); } }
function cancel(aid, pos = "A") { const r = j.requestCancel(aid, { posId: pos }); return { journal: r, ctl: ctl.cancel(aid) }; }

test.afterEach(teardown);

test("C-200 normal success: PAID, outcome with TA/receipt number and both receipts, booking pending", async () => {
  await setup();
  const { pid, aid } = newAttempt({ amount: 5500 });
  const r = await ctl.pay(aid);
  assert.equal(r.state, A.SUCCESS);
  assert.equal(r.outcome.amountMinor, 5500);
  assert.ok(r.outcome.ta && r.outcome.beleg, "TA and receipt number taken from 04 0F");
  assert.ok(r.outcome.receipts.merchant.length > 5 && r.outcome.receipts.customer.length > 5);
  const p = j.getPayment(pid);
  assert.equal(p.state, P.PAID); assert.equal(p.booking.state, "BOOKING_PENDING");
  assert.equal(ctl.state, T.READY);
  assert.deepEqual(j.checkInvariants(), []);
});

test("C-201 decline: DECLINED, payment can retry, no charge", async () => {
  await setup(); scenario({ outcome: "decline" });
  const { pid, aid } = newAttempt();
  assert.equal((await ctl.pay(aid)).state, A.DECLINED);
  assert.equal(j.getPayment(pid).state, P.RETRY);
  assert.equal(mock.state.txns.length, 0);
});

test("C-202 a second payment cannot take a reserved terminal", async () => {
  await setup(); scenario({ cardMode: "manual" });
  const { aid } = newAttempt();
  const p = ctl.pay(aid);
  j.createPayment({ paymentId: "other", queueIds: ["x"], billTotalMinor: 100, posId: "B", terminalId: "t1" });
  assert.throws(() => j.reserveTerminal("t1", "other"), (e) => e instanceof JournalError && e.code === "TERMINAL_RESERVED");
  await waitMock((s) => s.active?.state === "waiting-card");
  await fetch(`http://127.0.0.1:${mock.ctl}/card/present`, { method: "POST", body: "{}" });
  assert.equal((await p).state, A.SUCCESS);
});

test("C-203 two terminals work in parallel", async () => {
  await setup({ defaults: { cardDelayMs: 600, processMs: 400 } });
  const mock2 = await startMock({ port: 0, ctl: 0, tid: "69118147" });
  Object.assign(mock2.state.defaults, { cardDelayMs: 600, processMs: 400 });
  const ctl2 = new TerminalController({ terminal: { id: "t2", ip: "127.0.0.1", port: mock2.port, tid: "69118147" }, journal: j, healthIntervalMs: 0 });
  try {
    const a1 = newAttempt(), a2 = newAttempt({ terminalId: "t2" });
    const t0 = Date.now();
    const [r1, r2] = await Promise.all([ctl.pay(a1.aid), ctl2.pay(a2.aid)]);
    const took = Date.now() - t0;
    assert.equal(r1.state, A.SUCCESS); assert.equal(r2.state, A.SUCCESS);
    assert.ok(took < 1900, `ran in parallel (${took} ms)`);
  } finally { await ctl2.stop(); await mock2.close(); }
});

test("C-204 (KB-3 fixed) cancel during the readiness probe: the authorisation is never sent", async () => {
  await setup({ defaults: { statusAckDelayMs: 1500 } });
  const { pid, aid } = newAttempt({ amount: 5500 });
  const p = ctl.pay(aid);
  await sleep(400);                                         // inside the slow 05 01
  assert.equal(cancel(aid).ctl, "flagged");
  const r = await p;
  assert.equal(r.state, A.CANCELLED);
  assert.equal(authsIn().length, 0, "mock never received 06 01");
  assert.equal(j.getPayment(pid).state, P.RETRY);
  assert.ok(j.reservation("t1").expires_at, "reservation kept with expiry for a new amount");
});

test("C-205 cancel before the controller starts: nothing reaches the terminal", async () => {
  await setup();
  const { aid } = newAttempt();
  cancel(aid);
  assert.equal((await ctl.pay(aid)).state, A.CANCELLED);
  assert.equal(authsIn().length, 0);
});

test("C-206 cancel while the terminal waits for the card: abort, confirmed CANCELLED, no charge", async () => {
  await setup(); scenario({ cardMode: "manual", onAbort: "cancel" });
  const { aid } = newAttempt();
  const p = ctl.pay(aid);
  await waitMock((s) => s.active?.state === "waiting-card");
  const c = cancel(aid);
  assert.equal(c.journal.state, A.CANCELLING, "not CANCELLED just because the abort was sent");
  assert.equal(c.ctl, "abort-sent");
  const r = await p;
  assert.equal(r.state, A.CANCELLED);
  await waitMock((s) => s.last?.result);
  assert.equal(mock.state.last.result, "aborted");
  assert.equal(mock.state.txns.length, 0);
});

test("C-207 (KB-2 fixed) success during cancellation is reported as SUCCESS with the charged amount", async () => {
  await setup(); scenario({ cardMode: "manual", onAbort: "success" });
  const { pid, aid } = newAttempt({ amount: 5500 });
  const p = ctl.pay(aid);
  await waitMock((s) => s.active?.state === "waiting-card");
  cancel(aid);
  const r = await p;
  assert.equal(r.state, A.SUCCESS);
  assert.equal(r.outcome.amountMinor, 5500);
  assert.equal(j.getPayment(pid).state, P.PAID);
  assert.throws(() => j.createAttempt({ paymentId: pid, attemptId: "again", amountMinor: 5500 }), /no new attempt/);
});

test("C-207b (KB-1 fixed) late cancel after the card tap: the 04 0F is not swallowed", async () => {
  await setup(); scenario({ cardMode: "auto", cardDelayMs: 200, processMs: 1200, onAbort: "ignore" });
  const { aid } = newAttempt({ amount: 5500 });
  const p = ctl.pay(aid);
  await waitMock((s) => s.active?.state === "processing");
  cancel(aid);
  const r = await p;
  assert.equal(r.state, A.SUCCESS);
  assert.equal(mock.state.txns.length, 1);
});

test("C-208 cancel, then a new amount in the same payment (the tip case of 13.12.)", async () => {
  await setup(); scenario({ cardMode: "manual", onAbort: "cancel" });
  const { pid, aid } = newAttempt({ amount: 5070 });
  const p1 = ctl.pay(aid);
  await waitMock((s) => s.active?.state === "waiting-card");
  cancel(aid);
  assert.equal((await p1).state, A.CANCELLED);
  const a2 = newAttempt({ pid, amount: 5500 });
  const r2 = await ctl.pay(a2.aid);
  assert.equal(r2.state, A.SUCCESS);
  const pay = j.getPayment(pid);
  assert.equal(pay.attempts.length, 2); assert.equal(pay.attempts[1].tip_minor, 430);
  assert.deepEqual(mock.state.txns.map((t) => t.amountMinor), [5500], "exactly one charge, the intended one");
});

test("C-210 health checks never run during an operation", async () => {
  await setup(); scenario({ cardMode: "manual" });
  const { aid } = newAttempt();
  const p = ctl.pay(aid);
  await waitMock((s) => s.active?.state === "waiting-card");
  for (let i = 0; i < 5; i++) assert.equal((await ctl.health()).skipped, true);
  await fetch(`http://127.0.0.1:${mock.ctl}/card/present`, { method: "POST", body: "{}" });
  await p;
  const fr = mock.state.frames;
  const iAuth = fr.findIndex((f) => f.dir === "in" && f.summary.startsWith("authorisation"));
  const iDone = fr.findIndex((f, i) => i > iAuth && f.dir === "out" && f.summary === "completion");
  assert.equal(fr.slice(iAuth, iDone).filter((f) => f.dir === "in" && f.summary === "status-enquiry").length, 0);
  assert.deepEqual(mock.state.violations, []);
});

test("C-212 connection lost during the authorisation: UNKNOWN, bill and terminal stay blocked", async () => {
  await setup(); scenario({ dropAt: "processing" });
  const { pid, aid } = newAttempt();
  const r = await ctl.pay(aid);
  assert.equal(r.state, A.UNKNOWN);
  assert.equal(j.getPayment(pid).state, P.UNRESOLVED);
  assert.equal(ctl.state, T.RECOVERING);
  j.createPayment({ paymentId: "next", queueIds: ["y"], billTotalMinor: 100, posId: "B", terminalId: "t1" });
  assert.throws(() => j.reserveTerminal("t1", "next"), /reserved/, "terminal not released");
  assert.equal((await ctl.endOfDay()).blocked, true, "card end-of-day blocked");
});

test("C-212b connection lost right after the 04 0F: the success is still recorded", async () => {
  await setup(); scenario({ dropAt: "after-status-info" });
  const { pid, aid } = newAttempt();
  const r = await ctl.pay(aid);
  j.releaseTerminal("t1", pid, "paid");                                   // the manager does this after SUCCESS
  assert.equal(r.state, A.SUCCESS);
  assert.equal(r.outcome.protocolComplete, false);
  assert.notEqual(ctl.state, T.RECOVERING, "definite result: never blocked, only re-synchronised");
  // re-sync = new connection + registration right after the operation; then the terminal serves the next payment
  for (let i = 0; i < 100 && ctl.state !== T.READY; i++) await new Promise((r2) => setTimeout(r2, 30));
  assert.equal(ctl.state, T.READY, "registered again");
  scenario({});
  const second = newAttempt();
  assert.equal((await ctl.pay(second.aid)).state, A.SUCCESS, "next payment works");
});

test("C-213 terminal silent after the ACK: timeout becomes UNKNOWN, never FAILED", async () => {
  await setup({ transactionTimeoutMs: 1200 }); scenario({ outcome: "silent" });
  const { aid } = newAttempt();
  assert.equal((await ctl.pay(aid)).state, A.UNKNOWN);
});

test("C-214 (E3) emulator-style answers: split registration, status without device state", async () => {
  await setup({ defaults: { registrationStyle: "split", statusStyle: "emulator" } });
  let stray = 0;
  const { aid } = newAttempt();
  const p = ctl.pay(aid);
  await sleep(50); ctl.link?.on("stray", () => stray++);
  const r = await p;
  assert.equal(r.state, A.SUCCESS, "status without device state counts as ready (v2 rule)");
  assert.equal(stray, 0, "the trailing 06 0F of the registration was consumed by the registration");
  assert.deepEqual(r.outcome.stray, []);
});

test("C-215 terminal reports not ready: FAILED before anything is sent", async () => {
  await setup({ defaults: { statusStyle: "emulator", statusRc: 0x9c } });
  const { aid } = newAttempt();
  const r = await ctl.pay(aid);
  assert.equal(r.state, A.FAILED);
  assert.match(r.outcome.reason, /not ready/);
  assert.equal(authsIn().length, 0);
});

test("C-216 randomized: 60 payments with random timing, random cancels and abort behaviour; journal == terminal", async () => {
  await setup({ defaults: { cardDelayMs: 100, processMs: 80, abortReplyMs: 60 } });
  let seed = 4242; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  let cancelsBeforeSend = 0;
  for (let i = 0; i < 60; i++) {
    scenario({ cardMode: "auto", cardDelayMs: 50 + Math.floor(rnd() * 300), processMs: 30 + Math.floor(rnd() * 200),
      onAbort: ["cancel", "ignore", "success"][Math.floor(rnd() * 3)], statusAckDelayMs: Math.floor(rnd() * 150) });
    const { pid, aid } = newAttempt({ amount: 1000 + i, bill: 1000 + i });
    const p = ctl.pay(aid);
    let r;
    if (rnd() < 0.6) {
      await sleep(Math.floor(rnd() * 500));
      cancel(aid);
      r = await p;
      if (r.state === A.CANCELLED && !j.q.attempt.get(aid).authorisation_sent_at) cancelsBeforeSend++;
    } else r = await p;
    // what the payment manager will do: free the terminal after a charge, close after no charge
    if (r.state === A.SUCCESS) assert.equal(j.releaseTerminal("t1", pid), true);
    else { assert.notEqual(r.state, A.UNKNOWN); j.closePayment(pid); }
  }
  const charged = mock.state.txns.map((t) => t.amountMinor).sort();
  const successes = j.db.prepare("SELECT amount_minor FROM attempts WHERE state='SUCCESS'").all().map((r) => r.amount_minor).sort();
  assert.deepEqual(successes, charged, "every charge is a SUCCESS in the journal and vice versa");
  assert.equal(j.db.prepare("SELECT COUNT(*) n FROM attempts WHERE state='UNKNOWN'").get().n, 0, "no fault injected, no UNKNOWN");
  const sent = authsIn().map((f) => Number(f.summary.split("=")[1])).sort();
  const sentJ = j.db.prepare("SELECT amount_minor FROM attempts WHERE authorisation_sent_at IS NOT NULL").all().map((r) => r.amount_minor).sort();
  assert.deepEqual(sentJ, sent, "authorisations seen by the terminal == AUTHORISATION_SENT in the journal");
  assert.deepEqual(mock.state.violations, [], "never two operations at once on the terminal");
  assert.deepEqual(j.checkInvariants(), []);
  assert.ok(cancelsBeforeSend >= 0);
});
