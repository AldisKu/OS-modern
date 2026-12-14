// U-100 legal and illegal transitions of the state models; readiness rule.
import test from "node:test";
import assert from "node:assert/strict";
import { ATTEMPT as A, BOOKING as B, PAYMENT as P, canAttempt, canBooking, canPayment, paymentStateForAttempt, ALL } from "../states.js";
import { isTerminalReady, notReadyReason } from "../readiness.js";

test("final attempt states never change", () => {
  for (const f of [A.SUCCESS, A.DECLINED, A.CANCELLED, A.FAILED]) {
    for (const to of Object.values(A)) assert.equal(canAttempt(f, to, { resolution: true }), false, `${f} -> ${to}`);
  }
});

test("before the authorisation was sent, only no-charge endings are possible", () => {
  for (const from of [A.ACCEPTED, A.PREPARING]) {
    for (const to of [A.SUCCESS, A.DECLINED, A.UNKNOWN, A.CANCELLING, A.IN_PROGRESS]) assert.equal(canAttempt(from, to), false, `${from} -> ${to}`);
    assert.equal(canAttempt(from, A.CANCELLED), true);
    assert.equal(canAttempt(from, A.FAILED), true);
  }
  assert.equal(canAttempt(A.ACCEPTED, A.AUTHORISATION_SENT), false, "must pass PREPARING (readiness) first");
  assert.equal(canAttempt(A.PREPARING, A.AUTHORISATION_SENT), true);
});

test("a cancellation in progress may still end in SUCCESS; UNKNOWN only leaves with a resolution", () => {
  assert.equal(canAttempt(A.CANCELLING, A.SUCCESS), true);
  assert.equal(canAttempt(A.CANCELLING, A.CANCELLED), true);
  assert.equal(canAttempt(A.CANCELLING, A.IN_PROGRESS), false);
  for (const to of [A.SUCCESS, A.CANCELLED, A.DECLINED, A.FAILED]) {
    assert.equal(canAttempt(A.UNKNOWN, to), false);
    assert.equal(canAttempt(A.UNKNOWN, to, { resolution: true }), true);
  }
});

test("booking: never booked twice, uncertain states need a resolution", () => {
  assert.equal(canBooking(B.BOOKED, B.BOOKING_IN_PROGRESS, { resolution: true }), false);
  assert.equal(canBooking(B.BOOKING_IN_PROGRESS, B.BOOKING_IN_PROGRESS), false);
  assert.equal(canBooking(B.BOOKING_UNKNOWN, B.BOOKING_PENDING), false);
  assert.equal(canBooking(B.BOOKING_UNKNOWN, B.BOOKING_PENDING, { resolution: true }), true);
  assert.equal(canBooking(B.BOOKING_UNKNOWN, B.BOOKING_IN_PROGRESS, { resolution: true }), false, "no direct retry of an uncertain booking");
  assert.equal(canBooking(B.NOT_BOOKED, B.BOOKED), false);
});

test("payment: PAID never goes back to RETRY/OPEN/CLOSED; UNRESOLVED needs a resolution", () => {
  for (const to of [P.OPEN, P.RETRY, P.CLOSED, P.UNRESOLVED]) assert.equal(canPayment(P.PAID, to, { resolution: true }), false);
  assert.equal(canPayment(P.UNRESOLVED, P.PAID), false);
  assert.equal(canPayment(P.UNRESOLVED, P.PAID, { resolution: true }), true);
  assert.equal(paymentStateForAttempt(A.SUCCESS), P.PAID);
  assert.equal(paymentStateForAttempt(A.UNKNOWN), P.UNRESOLVED);
  assert.equal(paymentStateForAttempt(A.CANCELLED), P.RETRY);
});

test("every state of every model appears in its edge table", () => {
  for (const s of Object.values(A)) assert.ok(s in ALL.ATTEMPT_EDGES, s);
  for (const s of Object.values(B)) assert.ok(s in ALL.BOOKING_EDGES, s);
  for (const s of Object.values(P)) assert.ok(s in ALL.PAYMENT_EDGES, s);
});

test("readiness rule (owner decision 2026-12-14)", () => {
  assert.equal(isTerminalReady({ resultCode: 0, deviceState: 0 }), true, "A960");
  assert.equal(isTerminalReady({ resultCode: 0, deviceState: null }), true, "emulator without device state");
  assert.equal(isTerminalReady({ resultCode: 0 }), true, "device state undefined");
  assert.equal(isTerminalReady({ resultCode: 0, deviceState: 0, ackOnly: true }), false, "synthetic ACK-only fallback");
  assert.equal(isTerminalReady({ resultCode: 0x9c, deviceState: null }), false);
  assert.equal(isTerminalReady({ resultCode: 0, deviceState: 0x01 }), false);
  assert.equal(isTerminalReady(null), false);
  assert.equal(notReadyReason({ resultCode: 0, ackOnly: true }), "no-completion");
  assert.equal(notReadyReason({ resultCode: 0, deviceState: 3 }), "deviceState=0x3");
});
