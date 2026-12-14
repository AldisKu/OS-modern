// U-102 to U-105: journal rules, idempotency, recovery, schema version.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Journal, JournalError, SCHEMA_VERSION } from "../journal.js";
import { ATTEMPT as A, BOOKING as B, PAYMENT as P } from "../states.js";

let clock = 1_000_000;
const now = () => clock;
const fresh = () => new Journal(":memory:", { now });
const err = (code) => (e) => e instanceof JournalError && e.code === code;

function paid(j, id = "p1", amount = 5500) {
  j.createPayment({ paymentId: id, queueIds: ["11", "12"], billTotalMinor: 5070, posId: "POS-A", terminalId: "t1", tableId: 5 });
  j.reserveTerminal("t1", id);
  j.createAttempt({ paymentId: id, attemptId: id + "-a1", amountMinor: amount });
  j.transitionAttempt(id + "-a1", A.PREPARING);
  j.transitionAttempt(id + "-a1", A.AUTHORISATION_SENT);
  return j.transitionAttempt(id + "-a1", A.SUCCESS, { data: { resultCode: 0, ta: 339, beleg: 257 } });
}

test("happy path: success makes the payment PAID, stores the tip and starts the booking", () => {
  const j = fresh();
  const r = paid(j);
  assert.equal(r.paymentState, P.PAID);
  const p = j.getPayment("p1");
  assert.equal(p.attempts[0].tip_minor, 430);
  assert.equal(p.booking.state, B.BOOKING_PENDING);
  assert.equal(p.paid_attempt_id, "p1-a1");
  assert.deepEqual(j.checkInvariants(), []);
});

test("a bill cannot be paid twice, from any POS, while not CLOSED", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["12", "11"], billTotalMinor: 1000, posId: "POS-A", terminalId: "t1" });
  assert.throws(() => j.createPayment({ paymentId: "p2", queueIds: ["11", "12"], billTotalMinor: 1000, posId: "POS-B", terminalId: "t2" }), err("BILL_BUSY"));
  j.closePayment("p1");
  j.createPayment({ paymentId: "p3", queueIds: ["11", "12"], billTotalMinor: 1000, posId: "POS-B", terminalId: "t2" });
});

test("terminal reservation is exclusive and only the owner can release it", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["1"], billTotalMinor: 100, posId: "A", terminalId: "t1" });
  j.createPayment({ paymentId: "p2", queueIds: ["2"], billTotalMinor: 100, posId: "B", terminalId: "t1" });
  j.reserveTerminal("t1", "p1");
  assert.throws(() => j.reserveTerminal("t1", "p2"), err("TERMINAL_RESERVED"));
  assert.equal(j.releaseTerminal("t1", "p2"), false, "an outdated/foreign operation cannot release");
  assert.equal(j.reservation("t1").payment_id, "p1");
  assert.equal(j.releaseTerminal("t1", "p1"), true);
  j.reserveTerminal("t1", "p2");
});

test("cancel before the authorisation blocks AUTHORISATION_SENT (fix for the 13.12. zombie)", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["1"], billTotalMinor: 5500, posId: "A", terminalId: "t1" });
  j.reserveTerminal("t1", "p1");
  j.createAttempt({ paymentId: "p1", attemptId: "a1", amountMinor: 5500 });
  j.transitionAttempt("a1", A.PREPARING);
  const c = j.requestCancel("a1", { posId: "A" });
  assert.equal(c.cancelRequested, true);
  assert.throws(() => j.transitionAttempt("a1", A.AUTHORISATION_SENT), err("CANCEL_REQUESTED"));
  j.transitionAttempt("a1", A.CANCELLED, { retryTtlMs: 30000 });
  const p = j.getPayment("p1");
  assert.equal(p.state, P.RETRY);
  assert.equal(p.reservation.expires_at, clock + 30000, "reservation kept for a new amount, with expiry");
  assert.deepEqual(j.checkInvariants(), []);
});

test("cancel after the authorisation: CANCELLING, and success during cancellation still counts", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["1"], billTotalMinor: 5070, posId: "A", terminalId: "t1" });
  j.reserveTerminal("t1", "p1");
  j.createAttempt({ paymentId: "p1", attemptId: "a1", amountMinor: 5500 });
  j.transitionAttempt("a1", A.PREPARING);
  j.transitionAttempt("a1", A.AUTHORISATION_SENT);
  assert.equal(j.requestCancel("a1", { posId: "A" }).state, A.CANCELLING);
  const r = j.transitionAttempt("a1", A.SUCCESS, { data: { amountMinor: 5500 } });
  assert.equal(r.paymentState, P.PAID);
  assert.throws(() => j.createAttempt({ paymentId: "p1", attemptId: "a2", amountMinor: 5500 }), err("PAYMENT_STATE"), "no further charge after success");
});

test("only the owning POS may cancel, modify or close", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["1"], billTotalMinor: 100, posId: "A", terminalId: "t1" });
  j.reserveTerminal("t1", "p1");
  j.createAttempt({ paymentId: "p1", attemptId: "a1", amountMinor: 100, posId: "A" });
  assert.throws(() => j.requestCancel("a1", { posId: "B" }), err("NOT_OWNER"));
  assert.throws(() => j.closePayment("p1", { posId: "B" }), err("NOT_OWNER"));
});

test("retry flow: new amount within the same payment, reservation expiry and re-reservation", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["1"], billTotalMinor: 5070, posId: "A", terminalId: "t1" });
  j.createPayment({ paymentId: "p2", queueIds: ["2"], billTotalMinor: 100, posId: "B", terminalId: "t1" });
  j.reserveTerminal("t1", "p1");
  j.createAttempt({ paymentId: "p1", attemptId: "a1", amountMinor: 5070 });
  j.transitionAttempt("a1", A.CANCELLED, { retryTtlMs: 30000 });
  assert.throws(() => j.reserveTerminal("t1", "p2"), err("TERMINAL_RESERVED"), "kept during the 30 s");
  j.createAttempt({ paymentId: "p1", attemptId: "a2", amountMinor: 5500 });     // tip entered, same payment
  assert.equal(j.getPayment("p1").attempts[1].seq, 2);
  j.transitionAttempt("a2", A.FAILED, { retryTtlMs: 30000 });
  clock += 30001;
  assert.throws(() => j.createAttempt({ paymentId: "p1", attemptId: "a3", amountMinor: 5500 }), err("RESERVATION_EXPIRED"));
  j.reserveTerminal("t1", "p2");                                                 // another payment takes the terminal
  assert.throws(() => j.reserveTerminal("t1", "p1"), err("TERMINAL_RESERVED"));
});

test("amount below the bill is refused; only one running attempt per payment", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["1"], billTotalMinor: 5070, posId: "A", terminalId: "t1" });
  j.reserveTerminal("t1", "p1");
  assert.throws(() => j.createAttempt({ paymentId: "p1", attemptId: "a0", amountMinor: 5000 }), err("AMOUNT_BELOW_BILL"));
  j.createAttempt({ paymentId: "p1", attemptId: "a1", amountMinor: 5070 });
  assert.throws(() => j.createAttempt({ paymentId: "p1", attemptId: "a2", amountMinor: 5070 }), err("ATTEMPT_ACTIVE"));
});

test("U-102 idempotent commands: same command id returns the first result, other use conflicts", () => {
  const j = fresh();
  const a = j.createPayment({ commandId: "c1", paymentId: "p1", queueIds: ["1"], billTotalMinor: 100, posId: "A", terminalId: "t1" });
  const b = j.createPayment({ commandId: "c1", paymentId: "p1", queueIds: ["1"], billTotalMinor: 100, posId: "A", terminalId: "t1" });
  assert.equal(b.duplicate, true); assert.equal(b.paymentId, a.paymentId);
  j.reserveTerminal("t1", "p1");
  j.createAttempt({ commandId: "c2", paymentId: "p1", attemptId: "a1", amountMinor: 100 });
  const again = j.createAttempt({ commandId: "c2", paymentId: "p1", attemptId: "a1", amountMinor: 100 });
  assert.equal(again.duplicate, true);
  assert.equal(j.getPayment("p1").attempts.length, 1, "double tap does not create a second attempt");
  assert.throws(() => j.closePayment("p1", { commandId: "c2" }), err("COMMAND_CONFLICT"));
});

test("stale callers are rejected (expectFrom)", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["1"], billTotalMinor: 100, posId: "A", terminalId: "t1" });
  j.reserveTerminal("t1", "p1");
  j.createAttempt({ paymentId: "p1", attemptId: "a1", amountMinor: 100 });
  j.transitionAttempt("a1", A.PREPARING);
  j.transitionAttempt("a1", A.CANCELLED);
  assert.throws(() => j.transitionAttempt("a1", A.AUTHORISATION_SENT, { expectFrom: A.PREPARING }), err("STALE"));
});

test("UNKNOWN blocks: no new attempt, no close; manual resolution needs evidence and is single", () => {
  const j = fresh();
  j.createPayment({ paymentId: "p1", queueIds: ["1"], billTotalMinor: 100, posId: "A", terminalId: "t1" });
  j.reserveTerminal("t1", "p1");
  j.createAttempt({ paymentId: "p1", attemptId: "a1", amountMinor: 100 });
  j.transitionAttempt("a1", A.PREPARING); j.transitionAttempt("a1", A.AUTHORISATION_SENT); j.transitionAttempt("a1", A.UNKNOWN);
  assert.equal(j.getPayment("p1").state, P.UNRESOLVED);
  assert.throws(() => j.closePayment("p1"), err("ATTEMPT_ACTIVE"));
  assert.throws(() => j.transitionAttempt("a1", A.SUCCESS), /resolution/);
  assert.throws(() => j.resolveAttempt("a1", A.SUCCESS, { byUser: "8" }), err("INVALID"));
  j.resolveAttempt("a1", A.SUCCESS, { byUser: "8", byPos: "B", evidence: { ta: 339, receipt: "merchant copy" } });
  assert.throws(() => j.resolveAttempt("a1", A.CANCELLED, { byUser: "9", evidence: { x: 1 } }), err("STALE"), "second resolution refused");
  assert.equal(j.getPayment("p1").state, P.PAID);
  assert.equal(j.db.prepare("SELECT COUNT(*) n FROM resolutions").get().n, 1);
});

test("booking: single booking, uncertain outcome needs a resolution before any retry", () => {
  const j = fresh();
  paid(j);
  j.transitionBooking("p1", B.BOOKING_IN_PROGRESS, { expectFrom: B.BOOKING_PENDING });
  assert.throws(() => j.transitionBooking("p1", B.BOOKING_IN_PROGRESS), /illegal/);
  j.transitionBooking("p1", B.BOOKING_UNKNOWN, { data: { error: "timeout" } });
  assert.throws(() => j.transitionBooking("p1", B.BOOKING_PENDING), /needs a resolution/);
  j.transitionBooking("p1", B.BOOKED, { resolution: true, evidence: { queueBillId: 48514 }, data: { billId: "48514" } });
  const p = j.getPayment("p1");
  assert.equal(p.booking.bill_id, "48514");
  assert.equal(p.booking.attempts, 1);
  j.setReplacementBill("p1", 48516);
  assert.throws(() => j.setReplacementBill("p1", 48517), err("ALREADY_CONVERTED"));
});

test("unresolved list, active list per POS and end-of-day block", () => {
  const j = fresh();
  paid(j, "p1");
  assert.equal(j.unresolved().length, 1, "paid but not booked");
  assert.equal(j.blocksEndOfDay("t1").blocked, true);
  assert.equal(j.activeForPos("POS-A").length, 1, "restored after reload");
  j.transitionBooking("p1", B.BOOKING_IN_PROGRESS);
  j.transitionBooking("p1", B.BOOKED, { data: { billId: "1" } });
  assert.equal(j.unresolved().length, 0);
  assert.equal(j.activeForPos("POS-A").length, 0);
  assert.equal(j.blocksEndOfDay("t1").blocked, false);
});

test("U-104 recovery after restart: never-sent -> FAILED, sent -> UNKNOWN, booking in progress -> UNKNOWN", () => {
  const j = fresh();
  for (const [id, bill] of [["p1", "1"], ["p2", "2"], ["p3", "3"]]) {
    j.createPayment({ paymentId: id, queueIds: [bill], billTotalMinor: 100, posId: "A", terminalId: "t" + bill });
    j.reserveTerminal("t" + bill, id);
    j.createAttempt({ paymentId: id, attemptId: id + "a", amountMinor: 100 });
  }
  j.transitionAttempt("p1a", A.PREPARING);
  j.transitionAttempt("p2a", A.PREPARING); j.transitionAttempt("p2a", A.AUTHORISATION_SENT);
  j.transitionAttempt("p3a", A.PREPARING); j.transitionAttempt("p3a", A.AUTHORISATION_SENT); j.transitionAttempt("p3a", A.SUCCESS);
  j.transitionBooking("p3", B.BOOKING_IN_PROGRESS);
  const rep = j.recoverAfterRestart({ retryTtlMs: 30000 });
  assert.deepEqual(rep.failedNeverSent, ["p1a"]);
  assert.deepEqual(rep.unknown, ["p2a"]);
  assert.deepEqual(rep.bookingUnknown, ["p3"]);
  assert.equal(j.reservation("t2").payment_id, "p2", "terminal stays blocked by the UNKNOWN payment");
  assert.equal(j.reservation("t2").expires_at, null);
  assert.ok(j.reservation("t1").expires_at > clock, "never-sent payment keeps a short reservation");
  assert.equal(j.reservation("t3"), null, "paid payment releases the terminal");
  assert.deepEqual(j.checkInvariants(), []);
});

test("U-105 schema version is stored and checked", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "jrn-")), "j.sqlite");
  const j = new Journal(f); j.close();
  const raw = new (j.db.constructor)(f); raw.prepare("UPDATE meta SET value='999' WHERE key='schema_version'").run(); raw.close();
  assert.throws(() => new Journal(f), err("SCHEMA_VERSION"));
  assert.equal(SCHEMA_VERSION, 1);
  fs.rmSync(path.dirname(f), { recursive: true, force: true });
});
