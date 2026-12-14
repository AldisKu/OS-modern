/**
 * Payment engine v2: state models and legal transitions (pure, no I/O).
 *
 * Four independent models (spec section 7): terminal, authorisation attempt, fiscal booking, logical payment.
 * Financial outcome, protocol completion, terminal availability and booking are tracked separately.
 *
 * Rules encoded here (checked again by the journal and by the model tests):
 *  - FAILED and CANCELLED only when it is established that no charge happened. Once the authorisation was sent,
 *    the only ways out are a definite terminal answer (SUCCESS / DECLINED / CANCELLED / FAILED on a negative reply)
 *    or UNKNOWN.
 *  - A cancellation in progress (CANCELLING) may still end in SUCCESS.
 *  - UNKNOWN is never final: it is left only by a recovery result or a manual resolution (flag `resolution`).
 *  - Final attempt states never change again.
 */

export const TERMINAL = Object.freeze({
  OFFLINE: "OFFLINE", INITIALIZING: "INITIALIZING", READY: "READY", RESERVED: "RESERVED",
  BUSY: "BUSY", RECOVERING: "RECOVERING", ERROR: "ERROR"
});

export const ATTEMPT = Object.freeze({
  ACCEPTED: "ACCEPTED", PREPARING: "PREPARING", AUTHORISATION_SENT: "AUTHORISATION_SENT",
  IN_PROGRESS: "IN_PROGRESS", CANCELLING: "CANCELLING",
  SUCCESS: "SUCCESS", DECLINED: "DECLINED", CANCELLED: "CANCELLED", FAILED: "FAILED", UNKNOWN: "UNKNOWN"
});

export const BOOKING = Object.freeze({
  NOT_BOOKED: "NOT_BOOKED", BOOKING_PENDING: "BOOKING_PENDING", BOOKING_IN_PROGRESS: "BOOKING_IN_PROGRESS",
  BOOKED: "BOOKED", BOOKING_FAILED: "BOOKING_FAILED", BOOKING_UNKNOWN: "BOOKING_UNKNOWN"
});

/** Logical payment (one bill, possibly several attempts). */
export const PAYMENT = Object.freeze({
  OPEN: "OPEN",           // created, an attempt is running or about to start
  RETRY: "RETRY",         // last attempt confirmed without charge; reservation kept for a new amount (spec 9)
  PAID: "PAID",           // an attempt succeeded: no further charge ever
  UNRESOLVED: "UNRESOLVED", // an attempt is UNKNOWN: bill and terminal blocked
  CLOSED: "CLOSED",       // terminated without any charge
  REVERSED: "REVERSED"    // paid and later reversed (Storno); bill untouched, manual follow-up
});

const A = ATTEMPT, B = BOOKING, P = PAYMENT;

export const ATTEMPT_FINAL = new Set([A.SUCCESS, A.DECLINED, A.CANCELLED, A.FAILED]);
/** Attempt states in which the authorisation may already have reached the terminal. */
export const ATTEMPT_SENT = new Set([A.AUTHORISATION_SENT, A.IN_PROGRESS, A.CANCELLING, A.UNKNOWN]);

const ATTEMPT_EDGES = {
  [A.ACCEPTED]: [A.PREPARING, A.CANCELLED, A.FAILED],
  [A.PREPARING]: [A.AUTHORISATION_SENT, A.CANCELLED, A.FAILED],           // never sent yet: no charge possible
  [A.AUTHORISATION_SENT]: [A.IN_PROGRESS, A.CANCELLING, A.SUCCESS, A.DECLINED, A.CANCELLED, A.FAILED, A.UNKNOWN],
  [A.IN_PROGRESS]: [A.CANCELLING, A.SUCCESS, A.DECLINED, A.CANCELLED, A.FAILED, A.UNKNOWN],
  [A.CANCELLING]: [A.SUCCESS, A.DECLINED, A.CANCELLED, A.FAILED, A.UNKNOWN],
  [A.UNKNOWN]: [A.SUCCESS, A.DECLINED, A.CANCELLED, A.FAILED],            // only with `resolution`
  [A.SUCCESS]: [], [A.DECLINED]: [], [A.CANCELLED]: [], [A.FAILED]: []
};

const BOOKING_EDGES = {
  [B.NOT_BOOKED]: [B.BOOKING_PENDING],
  [B.BOOKING_PENDING]: [B.BOOKING_IN_PROGRESS],
  [B.BOOKING_IN_PROGRESS]: [B.BOOKED, B.BOOKING_FAILED, B.BOOKING_UNKNOWN],
  [B.BOOKING_UNKNOWN]: [B.BOOKED, B.BOOKING_PENDING],                     // only with `resolution` (lookup or cashier)
  [B.BOOKING_FAILED]: [B.BOOKING_PENDING, B.BOOKED],                       // only with `resolution`
  [B.BOOKED]: []
};
const BOOKING_NEEDS_RESOLUTION = new Set([B.BOOKING_UNKNOWN, B.BOOKING_FAILED]);

const PAYMENT_EDGES = {
  [P.OPEN]: [P.RETRY, P.PAID, P.UNRESOLVED, P.CLOSED],
  [P.RETRY]: [P.OPEN, P.CLOSED],
  [P.UNRESOLVED]: [P.PAID, P.RETRY, P.CLOSED],                             // only with `resolution`
  [P.PAID]: [P.REVERSED],
  [P.CLOSED]: [], [P.REVERSED]: []
};

export class TransitionError extends Error {
  constructor(model, from, to, why) {
    super(`${model}: illegal transition ${from} -> ${to}${why ? " (" + why + ")" : ""}`);
    this.name = "TransitionError"; this.model = model; this.from = from; this.to = to;
  }
}

export function canAttempt(from, to, { resolution = false } = {}) {
  if (!(ATTEMPT_EDGES[from] || []).includes(to)) return false;
  if (from === A.UNKNOWN && !resolution) return false;
  return true;
}
export function assertAttempt(from, to, opts) {
  if (!canAttempt(from, to, opts)) {
    throw new TransitionError("attempt", from, to, from === A.UNKNOWN ? "UNKNOWN needs a resolution" : null);
  }
}

export function canBooking(from, to, { resolution = false } = {}) {
  if (!(BOOKING_EDGES[from] || []).includes(to)) return false;
  if (BOOKING_NEEDS_RESOLUTION.has(from) && !resolution) return false;
  return true;
}
export function assertBooking(from, to, opts) {
  if (!canBooking(from, to, opts)) throw new TransitionError("booking", from, to, BOOKING_NEEDS_RESOLUTION.has(from) ? "needs a resolution" : null);
}

export function canPayment(from, to, { resolution = false } = {}) {
  if (!(PAYMENT_EDGES[from] || []).includes(to)) return false;
  if (from === P.UNRESOLVED && !resolution) return false;
  return true;
}
export function assertPayment(from, to, opts) {
  if (!canPayment(from, to, opts)) throw new TransitionError("payment", from, to, from === P.UNRESOLVED ? "needs a resolution" : null);
}

/**
 * Payment state implied by an attempt outcome. Used by the journal so both always move together.
 *   SUCCESS -> PAID, UNKNOWN -> UNRESOLVED, DECLINED/CANCELLED/FAILED -> RETRY (cashier may send another amount or close).
 */
export function paymentStateForAttempt(attemptState) {
  if (attemptState === A.SUCCESS) return P.PAID;
  if (attemptState === A.UNKNOWN) return P.UNRESOLVED;
  if (attemptState === A.DECLINED || attemptState === A.CANCELLED || attemptState === A.FAILED) return P.RETRY;
  return P.OPEN;
}

export const ALL = { TERMINAL, ATTEMPT, BOOKING, PAYMENT, ATTEMPT_EDGES, BOOKING_EDGES, PAYMENT_EDGES };
