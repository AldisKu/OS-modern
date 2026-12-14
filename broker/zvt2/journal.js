/**
 * Payment engine v2: persistent transaction journal (SQLite, better-sqlite3, synchronous API).
 *
 * The journal is the authoritative record for payment coordination and recovery (spec section 12). The legacy POS
 * stays authoritative for fiscal accounting. Every method is one SQLite transaction: a state change, its event row
 * and the payment revision are written together or not at all. Callers persist BEFORE they act externally:
 *   - AUTHORISATION_SENT is written before the 06 01 goes out (so a crash before it means "never sent"),
 *   - BOOKING_IN_PROGRESS is written before the legacy pay call.
 * Exactly-once of external operations is NOT possible with a database alone; uncertain outcomes become UNKNOWN.
 *
 * No card data is stored beyond what the receipt shows (brand, masked last digits, terminal TA/receipt numbers).
 * Session ids of the legacy POS are never stored here.
 */
import Database from "better-sqlite3";
import {
  ATTEMPT, BOOKING, PAYMENT, ATTEMPT_FINAL, ATTEMPT_SENT,
  assertAttempt, assertBooking, assertPayment, paymentStateForAttempt, TransitionError
} from "./states.js";

export const SCHEMA_VERSION = 1;

export class JournalError extends Error {
  constructor(code, message, details = {}) { super(message || code); this.name = "JournalError"; this.code = code; this.details = details; }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payments (
  payment_id TEXT PRIMARY KEY, bill_key TEXT NOT NULL, table_id TEXT, queue_ids TEXT NOT NULL,
  bill_total_minor INTEGER NOT NULL, pos_id TEXT NOT NULL, user_id TEXT, terminal_id TEXT NOT NULL,
  payment_method TEXT, host INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL, revision INTEGER NOT NULL,
  paid_attempt_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER);
-- a bill (set of queue ids) can be in at most one payment that is not CLOSED (spec 5: no parallel payments per bill)
CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_bill_active ON payments(bill_key) WHERE state <> 'CLOSED';
CREATE TABLE IF NOT EXISTS attempts (
  attempt_id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payments(payment_id), seq INTEGER NOT NULL,
  amount_minor INTEGER NOT NULL, tip_minor INTEGER NOT NULL, state TEXT NOT NULL, cancel_requested INTEGER NOT NULL DEFAULT 0,
  authorisation_sent_at INTEGER, outcome TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE(payment_id, seq));
-- at most one attempt per payment that is not final (UNKNOWN counts as not final)
CREATE UNIQUE INDEX IF NOT EXISTS ux_attempts_one_active ON attempts(payment_id)
  WHERE state NOT IN ('SUCCESS','DECLINED','CANCELLED','FAILED');
CREATE TABLE IF NOT EXISTS bookings (
  payment_id TEXT PRIMARY KEY REFERENCES payments(payment_id), state TEXT NOT NULL, bill_id TEXT, replacement_bill_id TEXT,
  ebon_ref TEXT, ebon_url TEXT, last_error TEXT, attempts INTEGER NOT NULL DEFAULT 0, by_party TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reservations (
  terminal_id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payments(payment_id), pos_id TEXT NOT NULL,
  reserved_at INTEGER NOT NULL, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS commands (
  command_id TEXT PRIMARY KEY, kind TEXT NOT NULL, payment_id TEXT, result TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, payment_id TEXT, entity TEXT NOT NULL, entity_id TEXT,
  from_state TEXT, to_state TEXT, revision INTEGER, data TEXT);
CREATE INDEX IF NOT EXISTS ix_events_payment ON events(payment_id, id);
-- Storno (ZVT 06 30) of a stored payment receipt (Addendum B). The legacy bill is never touched.
CREATE TABLE IF NOT EXISTS reversals (
  reversal_id TEXT PRIMARY KEY, receipt_entry_id TEXT NOT NULL, payment_id TEXT, attempt_id TEXT, terminal_id TEXT NOT NULL,
  receipt_number TEXT NOT NULL, amount_minor INTEGER, state TEXT NOT NULL, cancel_requested INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER, outcome TEXT, pos_id TEXT, user_id TEXT, acknowledged_by TEXT, acknowledged_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
-- one running, unknown or successful reversal per receipt (a declined one may be tried again)
CREATE UNIQUE INDEX IF NOT EXISTS ux_reversals_receipt ON reversals(receipt_entry_id) WHERE state NOT IN ('DECLINED','CANCELLED','FAILED');
CREATE TABLE IF NOT EXISTS resolutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, payment_id TEXT NOT NULL, entity TEXT NOT NULL,
  entity_id TEXT, from_state TEXT, decision TEXT NOT NULL, by_user TEXT, by_pos TEXT, evidence TEXT);
`;

const j = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
const pj = (s) => (s == null ? null : JSON.parse(s));
const billKeyOf = (queueIds) => [...new Set(queueIds.map((q) => String(q).trim()).filter(Boolean))]
  .sort((a, b) => (Number(a) - Number(b)) || a.localeCompare(b)).join(",");

export class Journal {
  /**
   * @param {string} file  path of the SQLite file, or ":memory:"
   * @param {object} opts  { now: () => ms } injectable clock for tests
   */
  constructor(file, { now = () => Date.now() } = {}) {
    this.now = now;
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = FULL");      // financial writes: fsync on commit
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(SCHEMA);
    const v = this.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get();
    if (!v) this.db.prepare("INSERT INTO meta(key,value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
    else if (Number(v.value) !== SCHEMA_VERSION) throw new JournalError("SCHEMA_VERSION", `journal schema ${v.value}, code expects ${SCHEMA_VERSION}`);
    this.q = {
      payment: this.db.prepare("SELECT * FROM payments WHERE payment_id=?"),
      attempt: this.db.prepare("SELECT * FROM attempts WHERE attempt_id=?"),
      attemptsOf: this.db.prepare("SELECT * FROM attempts WHERE payment_id=? ORDER BY seq"),
      activeAttemptOf: this.db.prepare("SELECT * FROM attempts WHERE payment_id=? AND state NOT IN ('SUCCESS','DECLINED','CANCELLED','FAILED')"),
      booking: this.db.prepare("SELECT * FROM bookings WHERE payment_id=?"),
      reservation: this.db.prepare("SELECT * FROM reservations WHERE terminal_id=?"),
      reservationOfPayment: this.db.prepare("SELECT * FROM reservations WHERE payment_id=?"),
      command: this.db.prepare("SELECT * FROM commands WHERE command_id=?"),
      activeByBill: this.db.prepare("SELECT * FROM payments WHERE bill_key=? AND state <> 'CLOSED'"),
      event: this.db.prepare("INSERT INTO events(ts,payment_id,entity,entity_id,from_state,to_state,revision,data) VALUES (?,?,?,?,?,?,?,?)"),
      bumpPayment: this.db.prepare("UPDATE payments SET revision=revision+1, updated_at=? WHERE payment_id=?")
    };
  }

  close() { this.db.close(); }

  // ------------------------------------------------------------------ helpers (run inside transactions)
  _bump(paymentId) { this.q.bumpPayment.run(this.now(), paymentId); return this.q.payment.get(paymentId).revision; }
  _event(paymentId, entity, entityId, from, to, data) {
    const rev = paymentId ? this.q.payment.get(paymentId)?.revision ?? null : null;
    this.q.event.run(this.now(), paymentId, entity, entityId, from, to, rev, j(data));
  }
  _payment(paymentId) {
    const p = this.q.payment.get(paymentId);
    if (!p) throw new JournalError("NOT_FOUND", `payment ${paymentId} not found`);
    return p;
  }
  _setPaymentState(p, to, { resolution = false, data } = {}) {
    if (p.state === to) return;
    assertPayment(p.state, to, { resolution });
    const now = this.now();
    this.db.prepare("UPDATE payments SET state=?, closed_at=?, updated_at=? WHERE payment_id=?")
      .run(to, to === PAYMENT.CLOSED ? now : p.closed_at, now, p.payment_id);
    this._bump(p.payment_id);
    this._event(p.payment_id, "payment", p.payment_id, p.state, to, data);
    p.state = to;
  }
  /** Idempotency wrapper: same commandId -> stored result; different kind/payment -> conflict. */
  _command(commandId, kind, paymentId, fn) {
    if (commandId) {
      const c = this.q.command.get(commandId);
      if (c) {
        if (c.kind !== kind || (paymentId && c.payment_id && c.payment_id !== paymentId)) {
          throw new JournalError("COMMAND_CONFLICT", `command ${commandId} was already used for ${c.kind}`);
        }
        return { ...pj(c.result), duplicate: true };
      }
    }
    const result = fn();
    if (commandId) {
      this.db.prepare("INSERT INTO commands(command_id,kind,payment_id,result,created_at) VALUES (?,?,?,?,?)")
        .run(commandId, kind, result.paymentId ?? paymentId ?? null, j(result), this.now());
    }
    return result;
  }
  _tx(fn) { return this.db.transaction(fn)(); }

  // ------------------------------------------------------------------ payments
  /**
   * Create a logical payment for a bill. Rejects a second active payment for the same bill (any POS).
   * @returns {{paymentId, revision, state}}
   */
  createPayment({ commandId, paymentId, queueIds, tableId = null, billTotalMinor, posId, userId = null, terminalId, paymentMethod = null, host = false }) {
    if (!paymentId || !Array.isArray(queueIds) || !queueIds.length || !Number.isInteger(billTotalMinor) || billTotalMinor <= 0 || !posId || !terminalId) {
      throw new JournalError("INVALID", "createPayment: paymentId, queueIds, billTotalMinor>0, posId and terminalId are required");
    }
    return this._tx(() => this._command(commandId, "createPayment", paymentId, () => {
      const billKey = billKeyOf(queueIds);
      const clash = this.q.activeByBill.get(billKey);
      if (clash) throw new JournalError("BILL_BUSY", "bill already has an active or paid payment", { paymentId: clash.payment_id, state: clash.state, posId: clash.pos_id });
      if (this.q.payment.get(paymentId)) throw new JournalError("DUPLICATE_ID", `payment ${paymentId} exists`);
      const now = this.now();
      this.db.prepare(`INSERT INTO payments(payment_id,bill_key,table_id,queue_ids,bill_total_minor,pos_id,user_id,terminal_id,payment_method,host,state,revision,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(paymentId, billKey, tableId == null ? null : String(tableId), j(billKey.split(",")),
        billTotalMinor, posId, userId == null ? null : String(userId), terminalId,
        // String(): a JS number bound to a TEXT column would be stored as "3.0"
        paymentMethod == null ? null : String(paymentMethod), host ? 1 : 0, PAYMENT.OPEN, now, now);
      this.db.prepare("INSERT INTO bookings(payment_id,state,created_at,updated_at) VALUES (?,?,?,?)").run(paymentId, BOOKING.NOT_BOOKED, now, now);
      this._event(paymentId, "payment", paymentId, null, PAYMENT.OPEN, { billKey, billTotalMinor, posId, terminalId });
      return { paymentId, revision: 1, state: PAYMENT.OPEN };
    }));
  }

  /** Close a payment that has no charge and no running attempt. Releases its reservation. */
  closePayment(paymentId, { commandId, posId } = {}) {
    return this._tx(() => this._command(commandId, "closePayment", paymentId, () => {
      const p = this._payment(paymentId);
      if (posId && p.pos_id !== posId) throw new JournalError("NOT_OWNER", "payment belongs to another POS", { owner: p.pos_id });
      if (p.state === PAYMENT.CLOSED) return { paymentId, state: p.state, revision: p.revision };
      if (this.q.activeAttemptOf.get(paymentId)) throw new JournalError("ATTEMPT_ACTIVE", "an attempt is still running");
      this._setPaymentState(p, PAYMENT.CLOSED);
      this.db.prepare("DELETE FROM reservations WHERE payment_id=?").run(paymentId);
      return { paymentId, state: PAYMENT.CLOSED, revision: this.q.payment.get(paymentId).revision };
    }));
  }

  // ------------------------------------------------------------------ terminal reservations (ownership-aware)
  /**
   * Reserve a terminal for a payment. Succeeds if free, already owned by this payment, or held by a RETRY payment whose
   * reservation expired (spec 9: after expiry the terminal may be taken). Never takes a reservation that has no expiry.
   */
  reserveTerminal(terminalId, paymentId) {
    return this._tx(() => {
      const p = this._payment(paymentId);
      if (![PAYMENT.OPEN, PAYMENT.RETRY].includes(p.state)) throw new JournalError("PAYMENT_STATE", `cannot reserve for a ${p.state} payment`);
      if (p.terminal_id !== terminalId) throw new JournalError("WRONG_TERMINAL", `payment is for ${p.terminal_id}`);
      const r = this.q.reservation.get(terminalId);
      const now = this.now();
      if (r && r.payment_id !== paymentId) {
        if (r.expires_at == null || r.expires_at > now) {
          throw new JournalError("TERMINAL_RESERVED", "terminal is reserved", { paymentId: r.payment_id, posId: r.pos_id, expiresAt: r.expires_at });
        }
        this.db.prepare("DELETE FROM reservations WHERE terminal_id=?").run(terminalId);
        this._event(r.payment_id, "reservation", terminalId, r.payment_id, null, { reason: "expired, taken by " + paymentId });
      }
      this.db.prepare(`INSERT INTO reservations(terminal_id,payment_id,pos_id,reserved_at,expires_at) VALUES (?,?,?,?,NULL)
        ON CONFLICT(terminal_id) DO UPDATE SET expires_at=NULL`).run(terminalId, paymentId, p.pos_id, now);
      if (!r || r.payment_id !== paymentId) { this._bump(paymentId); this._event(paymentId, "reservation", terminalId, null, paymentId, null); }
      return { terminalId, paymentId };
    });
  }

  /** Release only if the caller's payment owns the reservation (an outdated operation cannot free a newer one). */
  releaseTerminal(terminalId, paymentId, reason = null) {
    return this._tx(() => {
      const r = this.q.reservation.get(terminalId);
      if (!r || r.payment_id !== paymentId) return false;
      this.db.prepare("DELETE FROM reservations WHERE terminal_id=? AND payment_id=?").run(terminalId, paymentId);
      this._bump(paymentId);
      this._event(paymentId, "reservation", terminalId, paymentId, null, reason ? { reason } : null);
      return true;
    });
  }

  reservation(terminalId) { return this.q.reservation.get(terminalId) || null; }

  // ------------------------------------------------------------------ attempts
  /**
   * New authorisation attempt within a payment. Requires: payment OPEN or RETRY, no running attempt, the payment owns
   * the terminal reservation, amount >= bill total (difference = tip).
   */
  createAttempt({ commandId, paymentId, attemptId, amountMinor, posId }) {
    if (!attemptId || !Number.isInteger(amountMinor) || amountMinor <= 0) throw new JournalError("INVALID", "attemptId and amountMinor>0 required");
    return this._tx(() => this._command(commandId, "createAttempt", paymentId, () => {
      const p = this._payment(paymentId);
      if (posId && p.pos_id !== posId) throw new JournalError("NOT_OWNER", "payment belongs to another POS", { owner: p.pos_id });
      if (![PAYMENT.OPEN, PAYMENT.RETRY].includes(p.state)) throw new JournalError("PAYMENT_STATE", `no new attempt in state ${p.state}`);
      if (this.q.activeAttemptOf.get(paymentId)) throw new JournalError("ATTEMPT_ACTIVE", "an attempt is still running");
      const r = this.q.reservation.get(p.terminal_id);
      if (!r || r.payment_id !== paymentId) throw new JournalError("NOT_RESERVED", "payment does not hold the terminal");
      if (r.expires_at != null && r.expires_at <= this.now()) throw new JournalError("RESERVATION_EXPIRED", "reservation expired, reserve again");
      if (amountMinor < p.bill_total_minor) throw new JournalError("AMOUNT_BELOW_BILL", "amount is below the bill total");
      const seq = (this.db.prepare("SELECT COALESCE(MAX(seq),0) m FROM attempts WHERE payment_id=?").get(paymentId).m) + 1;
      const now = this.now();
      this.db.prepare(`INSERT INTO attempts(attempt_id,payment_id,seq,amount_minor,tip_minor,state,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(attemptId, paymentId, seq, amountMinor, amountMinor - p.bill_total_minor, ATTEMPT.ACCEPTED, now, now);
      this.db.prepare("UPDATE reservations SET expires_at=NULL WHERE terminal_id=?").run(p.terminal_id);
      if (p.state === PAYMENT.RETRY) this._setPaymentState(p, PAYMENT.OPEN);
      else this._bump(paymentId);
      this._event(paymentId, "attempt", attemptId, null, ATTEMPT.ACCEPTED, { seq, amountMinor });
      return { paymentId, attemptId, seq, state: ATTEMPT.ACCEPTED, revision: this.q.payment.get(paymentId).revision };
    }));
  }

  /**
   * Record a cancel request (spec 9). It is a flag the controller must honour: AUTHORISATION_SENT can no longer be
   * entered. If the authorisation was already sent, the attempt moves to CANCELLING (outcome still open).
   */
  requestCancel(attemptId, { commandId, posId } = {}) {
    return this._tx(() => {
      const a = this.q.attempt.get(attemptId);
      if (!a) throw new JournalError("NOT_FOUND", `attempt ${attemptId} not found`);
      return this._command(commandId, "requestCancel", a.payment_id, () => {
        const p = this._payment(a.payment_id);
        if (posId && p.pos_id !== posId) throw new JournalError("NOT_OWNER", "payment belongs to another POS", { owner: p.pos_id });
        if (ATTEMPT_FINAL.has(a.state) || a.state === ATTEMPT.UNKNOWN) {
          return { attemptId, state: a.state, cancelRequested: !!a.cancel_requested, revision: p.revision };
        }
        if (!a.cancel_requested) {
          this.db.prepare("UPDATE attempts SET cancel_requested=1, updated_at=? WHERE attempt_id=?").run(this.now(), attemptId);
          this._bump(p.payment_id);
          this._event(p.payment_id, "attempt", attemptId, a.state, a.state, { cancelRequested: true });
        }
        let state = a.state;
        if (a.state === ATTEMPT.AUTHORISATION_SENT || a.state === ATTEMPT.IN_PROGRESS) {
          this._moveAttempt(this.q.attempt.get(attemptId), ATTEMPT.CANCELLING, {});
          state = ATTEMPT.CANCELLING;
        }
        return { attemptId, state, cancelRequested: true, revision: this.q.payment.get(p.payment_id).revision };
      });
    });
  }

  /**
   * Move an attempt. Guards:
   *  - entering AUTHORISATION_SENT is refused when a cancel was requested (no authorisation after cancellation),
   *  - `expectFrom` (optional) protects against outdated callers,
   *  - leaving UNKNOWN requires `resolution`.
   * The payment state follows (SUCCESS -> PAID + booking pending; UNKNOWN -> UNRESOLVED; no charge -> RETRY).
   * @param {object} opts { expectFrom, data (outcome fields), resolution, retryTtlMs }
   */
  transitionAttempt(attemptId, to, opts = {}) {
    return this._tx(() => {
      const a = this.q.attempt.get(attemptId);
      if (!a) throw new JournalError("NOT_FOUND", `attempt ${attemptId} not found`);
      if (opts.expectFrom && (Array.isArray(opts.expectFrom) ? !opts.expectFrom.includes(a.state) : a.state !== opts.expectFrom)) {
        throw new JournalError("STALE", `attempt is ${a.state}, caller expected ${opts.expectFrom}`, { state: a.state });
      }
      if (to === ATTEMPT.AUTHORISATION_SENT && a.cancel_requested) {
        throw new JournalError("CANCEL_REQUESTED", "cancel was requested: authorisation must not be sent", { state: a.state });
      }
      return this._moveAttempt(a, to, opts);
    });
  }

  _moveAttempt(a, to, { data, resolution = false, retryTtlMs = null } = {}) {
    assertAttempt(a.state, to, { resolution });
    const now = this.now();
    const outcome = data ? { ...(pj(a.outcome) || {}), ...data } : pj(a.outcome);
    this.db.prepare(`UPDATE attempts SET state=?, outcome=?, updated_at=?,
      authorisation_sent_at = CASE WHEN ?='AUTHORISATION_SENT' THEN ? ELSE authorisation_sent_at END WHERE attempt_id=?`)
      .run(to, j(outcome), now, to, now, a.attempt_id);
    const p = this._payment(a.payment_id);
    this._bump(p.payment_id);
    this._event(p.payment_id, "attempt", a.attempt_id, a.state, to, data || null);
    const target = paymentStateForAttempt(to);
    if (target !== PAYMENT.OPEN && p.state !== target) {
      this._setPaymentState(p, target, { resolution });
    }
    if (to === ATTEMPT.SUCCESS) {
      this.db.prepare("UPDATE payments SET paid_attempt_id=? WHERE payment_id=?").run(a.attempt_id, p.payment_id);
      const b = this.q.booking.get(p.payment_id);
      if (b.state === BOOKING.NOT_BOOKED) this._moveBooking(p.payment_id, b, BOOKING.BOOKING_PENDING, {});
    }
    if (target === PAYMENT.RETRY && retryTtlMs != null) {
      this.db.prepare("UPDATE reservations SET expires_at=? WHERE payment_id=?").run(now + retryTtlMs, p.payment_id);
    }
    return { attemptId: a.attempt_id, paymentId: p.payment_id, state: to, paymentState: this.q.payment.get(p.payment_id).state,
      revision: this.q.payment.get(p.payment_id).revision };
  }

  /** Manual resolution of an UNKNOWN attempt (spec 15). Concurrent resolutions: the second one fails with STALE. */
  resolveAttempt(attemptId, to, { byUser = null, byPos = null, evidence = null, data = null, retryTtlMs = null } = {}) {
    return this._tx(() => {
      const a = this.q.attempt.get(attemptId);
      if (!a) throw new JournalError("NOT_FOUND", `attempt ${attemptId} not found`);
      if (a.state !== ATTEMPT.UNKNOWN) throw new JournalError("STALE", `attempt is ${a.state}, not UNKNOWN`, { state: a.state });
      if (!evidence) throw new JournalError("INVALID", "a resolution needs evidence (terminal record or receipt)");
      this.db.prepare(`INSERT INTO resolutions(ts,payment_id,entity,entity_id,from_state,decision,by_user,by_pos,evidence) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(this.now(), a.payment_id, "attempt", attemptId, a.state, to, byUser, byPos, j(evidence));
      return this._moveAttempt(a, to, { resolution: true, data: { ...(data || {}), resolvedBy: byUser }, retryTtlMs });
    });
  }

  // ------------------------------------------------------------------ booking
  transitionBooking(paymentId, to, { expectFrom, data = {}, resolution = false, byUser = null, byPos = null, evidence = null } = {}) {
    return this._tx(() => {
      const b = this.q.booking.get(paymentId);
      if (!b) throw new JournalError("NOT_FOUND", `booking ${paymentId} not found`);
      if (expectFrom && b.state !== expectFrom) throw new JournalError("STALE", `booking is ${b.state}, caller expected ${expectFrom}`, { state: b.state });
      if (resolution) {
        if (!evidence) throw new JournalError("INVALID", "a booking resolution needs evidence");
        this.db.prepare(`INSERT INTO resolutions(ts,payment_id,entity,entity_id,from_state,decision,by_user,by_pos,evidence) VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(this.now(), paymentId, "booking", paymentId, b.state, to, byUser, byPos, j(evidence));
      }
      return this._moveBooking(paymentId, b, to, { data, resolution });
    });
  }

  _moveBooking(paymentId, b, to, { data = {}, resolution = false }) {
    assertBooking(b.state, to, { resolution });
    const p = this._payment(paymentId);
    if (to !== BOOKING.BOOKING_PENDING && ![PAYMENT.PAID, PAYMENT.REVERSED].includes(p.state)) {
      throw new JournalError("NOT_PAID", "booking needs a successful card payment");
    }
    this.db.prepare(`UPDATE bookings SET state=?, bill_id=COALESCE(?,bill_id), replacement_bill_id=COALESCE(?,replacement_bill_id),
      ebon_ref=COALESCE(?,ebon_ref), ebon_url=COALESCE(?,ebon_url), last_error=?, by_party=COALESCE(?,by_party),
      attempts=attempts + CASE WHEN ?='BOOKING_IN_PROGRESS' THEN 1 ELSE 0 END, updated_at=? WHERE payment_id=?`)
      .run(to, data.billId ?? null, data.replacementBillId ?? null, data.ebonRef ?? null, data.ebonUrl ?? null,
        data.error ?? null, data.byParty ?? null, to, this.now(), paymentId);
    this._bump(paymentId);
    this._event(paymentId, "booking", paymentId, b.state, to, Object.keys(data).length ? data : null);
    return { paymentId, state: to, revision: this.q.payment.get(paymentId).revision };
  }

  /** Persist the replacement bill id after a Bewirtungsbeleg conversion (original bill id is kept). */
  setReplacementBill(paymentId, replacementBillId) {
    return this._tx(() => {
      const b = this.q.booking.get(paymentId);
      if (!b || b.state !== BOOKING.BOOKED) throw new JournalError("NOT_BOOKED", "only a booked payment can get a replacement bill");
      if (b.replacement_bill_id) throw new JournalError("ALREADY_CONVERTED", "bill was already converted", { replacementBillId: b.replacement_bill_id });
      this.db.prepare("UPDATE bookings SET replacement_bill_id=?, updated_at=? WHERE payment_id=?").run(String(replacementBillId), this.now(), paymentId);
      this._bump(paymentId);
      this._event(paymentId, "booking", paymentId, b.state, b.state, { replacementBillId: String(replacementBillId) });
      return { paymentId, replacementBillId: String(replacementBillId) };
    });
  }

  // ------------------------------------------------------------------ reversals (Storno)
  reversal(reversalId) {
    const r = this.db.prepare("SELECT * FROM reversals WHERE reversal_id=?").get(reversalId);
    return r ? { ...r, cancel_requested: !!r.cancel_requested, outcome: pj(r.outcome) } : null;
  }
  reversalsByReceipt() {
    const m = new Map();
    for (const r of this.db.prepare("SELECT * FROM reversals ORDER BY created_at").all()) m.set(r.receipt_entry_id, { ...r, outcome: pj(r.outcome) });
    return m;
  }

  createReversal({ commandId, reversalId, receiptEntryId, paymentId = null, attemptId = null, terminalId, receiptNumber, amountMinor = null, posId = null, userId = null }) {
    if (!reversalId || !receiptEntryId || !terminalId || !receiptNumber) throw new JournalError("INVALID", "reversal needs id, receipt, terminal and receipt number");
    return this._tx(() => this._command(commandId, "createReversal", paymentId, () => {
      const busy = this.db.prepare("SELECT reversal_id, state FROM reversals WHERE receipt_entry_id=? AND state NOT IN ('DECLINED','CANCELLED','FAILED')").get(receiptEntryId);
      if (busy) throw new JournalError("REVERSAL_EXISTS", "this receipt is already reversed or a reversal is running", { reversalId: busy.reversal_id, state: busy.state });
      if (paymentId) {
        const p = this._payment(paymentId);
        if (p.state !== PAYMENT.PAID) throw new JournalError("PAYMENT_STATE", `payment is ${p.state}, only a paid payment can be reversed`);
      }
      const now = this.now();
      this.db.prepare(`INSERT INTO reversals(reversal_id,receipt_entry_id,payment_id,attempt_id,terminal_id,receipt_number,amount_minor,state,pos_id,user_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(reversalId, receiptEntryId, paymentId, attemptId, terminalId, String(receiptNumber), amountMinor, ATTEMPT.ACCEPTED,
        posId, userId == null ? null : String(userId), now, now);
      if (paymentId) this._bump(paymentId);
      this._event(paymentId, "reversal", reversalId, null, ATTEMPT.ACCEPTED, { receiptEntryId, receiptNumber: String(receiptNumber), terminalId });
      return { reversalId, state: ATTEMPT.ACCEPTED, paymentId };
    }));
  }

  requestReversalCancel(reversalId) {
    return this._tx(() => {
      const r = this.reversal(reversalId);
      if (!r) throw new JournalError("NOT_FOUND", `reversal ${reversalId} not found`);
      if (ATTEMPT_FINAL.has(r.state) || r.state === ATTEMPT.UNKNOWN) return { reversalId, state: r.state };
      this.db.prepare("UPDATE reversals SET cancel_requested=1, updated_at=? WHERE reversal_id=?").run(this.now(), reversalId);
      this._event(r.payment_id, "reversal", reversalId, r.state, r.state, { cancelRequested: true });
      if (r.state === ATTEMPT.AUTHORISATION_SENT || r.state === ATTEMPT.IN_PROGRESS) return this._moveReversal(this.reversal(reversalId), ATTEMPT.CANCELLING, {});
      return { reversalId, state: r.state, cancelRequested: true };
    });
  }

  /** same rules as an attempt: no sending after a cancel request, UNKNOWN only with a resolution */
  transitionReversal(reversalId, to, { expectFrom, data, resolution = false } = {}) {
    return this._tx(() => {
      const r = this.reversal(reversalId);
      if (!r) throw new JournalError("NOT_FOUND", `reversal ${reversalId} not found`);
      if (expectFrom && (Array.isArray(expectFrom) ? !expectFrom.includes(r.state) : r.state !== expectFrom)) {
        throw new JournalError("STALE", `reversal is ${r.state}, caller expected ${expectFrom}`, { state: r.state });
      }
      if (to === ATTEMPT.AUTHORISATION_SENT && r.cancel_requested) throw new JournalError("CANCEL_REQUESTED", "cancel was requested: reversal must not be sent", { state: r.state });
      return this._moveReversal(r, to, { data, resolution });
    });
  }

  _moveReversal(r, to, { data, resolution = false }) {
    assertAttempt(r.state, to, { resolution });
    const now = this.now();
    const outcome = data ? { ...(r.outcome || {}), ...data } : r.outcome;
    this.db.prepare(`UPDATE reversals SET state=?, outcome=?, updated_at=?, sent_at = CASE WHEN ?='AUTHORISATION_SENT' THEN ? ELSE sent_at END WHERE reversal_id=?`)
      .run(to, j(outcome), now, to, now, r.reversal_id);
    if (r.payment_id) this._bump(r.payment_id);
    this._event(r.payment_id, "reversal", r.reversal_id, r.state, to, data || null);
    if (to === ATTEMPT.SUCCESS && r.payment_id) {
      const p = this._payment(r.payment_id);
      if (p.state === PAYMENT.PAID) this._setPaymentState(p, PAYMENT.REVERSED, { data: { reversalId: r.reversal_id } });
    }
    return { reversalId: r.reversal_id, state: to, paymentId: r.payment_id };
  }

  resolveReversal(reversalId, to, { byUser = null, byPos = null, evidence = null } = {}) {
    return this._tx(() => {
      const r = this.reversal(reversalId);
      if (!r) throw new JournalError("NOT_FOUND", `reversal ${reversalId} not found`);
      if (r.state !== ATTEMPT.UNKNOWN) throw new JournalError("STALE", `reversal is ${r.state}, not UNKNOWN`, { state: r.state });
      if (!evidence) throw new JournalError("INVALID", "a resolution needs evidence");
      this.db.prepare(`INSERT INTO resolutions(ts,payment_id,entity,entity_id,from_state,decision,by_user,by_pos,evidence) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(this.now(), r.payment_id || "-", "reversal", reversalId, r.state, to, byUser, byPos, j(evidence));
      return this._moveReversal(r, to, { resolution: true, data: { resolvedBy: byUser } });
    });
  }

  /** cashier confirms the manual follow-up of a successful Storno (bill handled by hand) */
  acknowledgeReversal(reversalId, byUser) {
    return this._tx(() => {
      const r = this.reversal(reversalId);
      if (!r || r.state !== ATTEMPT.SUCCESS) throw new JournalError("STATE", "only a successful reversal can be acknowledged");
      if (r.acknowledged_at) return { reversalId, acknowledged: true, duplicate: true };
      this.db.prepare("UPDATE reversals SET acknowledged_by=?, acknowledged_at=?, updated_at=? WHERE reversal_id=?").run(byUser == null ? null : String(byUser), this.now(), this.now(), reversalId);
      this._event(r.payment_id, "reversal", reversalId, r.state, r.state, { acknowledgedBy: byUser });
      return { reversalId, acknowledged: true };
    });
  }

  /** follow-ups (successful, not acknowledged) and unknown reversals for the central list */
  openReversals() {
    return this.db.prepare(`SELECT reversal_id, receipt_entry_id, payment_id, terminal_id, receipt_number, amount_minor, state, updated_at
      FROM reversals WHERE state='UNKNOWN' OR (state='SUCCESS' AND acknowledged_at IS NULL) OR state NOT IN ('SUCCESS','DECLINED','CANCELLED','FAILED')
      ORDER BY updated_at`).all();
  }

  // ------------------------------------------------------------------ queries
  getPayment(paymentId) {
    const p = this.q.payment.get(paymentId);
    if (!p) return null;
    return {
      ...p, queue_ids: pj(p.queue_ids), host: !!p.host,
      attempts: this.q.attemptsOf.all(paymentId).map((a) => ({ ...a, cancel_requested: !!a.cancel_requested, outcome: pj(a.outcome) })),
      booking: this.q.booking.get(paymentId),
      reservation: this.q.reservationOfPayment.get(paymentId) || null
    };
  }

  events(paymentId) { return this.db.prepare("SELECT * FROM events WHERE payment_id=? ORDER BY id").all(paymentId).map((e) => ({ ...e, data: pj(e.data) })); }

  /** Payments a POS must see again after reload / reconnect (owned, not yet settled for the UI). */
  activeForPos(posId) {
    return this.db.prepare(`SELECT p.payment_id FROM payments p JOIN bookings b ON b.payment_id=p.payment_id
      WHERE p.pos_id=? AND (p.state IN ('OPEN','RETRY','UNRESOLVED') OR (p.state='PAID' AND b.state <> 'BOOKED'))
      ORDER BY p.created_at`).all(posId).map((r) => this.getPayment(r.payment_id));
  }

  /** Central list of unresolved financial and fiscal items (spec 16). */
  unresolved() {
    return this.db.prepare(`SELECT p.payment_id, p.state, p.terminal_id, p.bill_key, p.bill_total_minor, p.pos_id, p.table_id, p.updated_at,
        b.state AS booking_state, b.last_error AS booking_error,
        (SELECT a.attempt_id FROM attempts a WHERE a.payment_id=p.payment_id AND a.state='UNKNOWN' ORDER BY a.seq DESC LIMIT 1) AS unknown_attempt_id,
        (SELECT a.amount_minor FROM attempts a WHERE a.payment_id=p.payment_id AND a.state='UNKNOWN' ORDER BY a.seq DESC LIMIT 1) AS unknown_amount_minor
      FROM payments p JOIN bookings b ON b.payment_id=p.payment_id
      WHERE p.state='UNRESOLVED' OR (p.state IN ('PAID','REVERSED') AND b.state IN ('BOOKING_PENDING','BOOKING_IN_PROGRESS','BOOKING_FAILED','BOOKING_UNKNOWN'))
      ORDER BY p.updated_at`).all();
  }

  /** True while card end-of-day must be blocked for a terminal (spec 17): UNKNOWN attempt or outstanding booking. */
  blocksEndOfDay(terminalId = null) {
    const rows = this.unresolved().filter((r) => !terminalId || r.terminal_id === terminalId);
    const running = this.db.prepare(`SELECT a.attempt_id, p.terminal_id FROM attempts a JOIN payments p ON p.payment_id=a.payment_id
      WHERE a.state NOT IN ('SUCCESS','DECLINED','CANCELLED','FAILED')`).all().filter((r) => !terminalId || r.terminal_id === terminalId);
    // a running or UNKNOWN Storno blocks; an unacknowledged follow-up does not (owner decision 2026-12-13)
    const reversals = this.db.prepare(`SELECT reversal_id, terminal_id, state FROM reversals WHERE state NOT IN ('SUCCESS','DECLINED','CANCELLED','FAILED')`)
      .all().filter((r) => !terminalId || r.terminal_id === terminalId);
    return { blocked: rows.length > 0 || running.length > 0 || reversals.length > 0, unresolved: rows, running, reversals };
  }

  // ------------------------------------------------------------------ recovery after a broker restart
  /**
   * Apply restart rules atomically and report what needs attention. Must run before any new operation is accepted.
   *  - ACCEPTED / PREPARING: AUTHORISATION_SENT is persisted before the 06 01, so these were never sent -> FAILED (no charge).
   *  - AUTHORISATION_SENT / IN_PROGRESS / CANCELLING: outcome unknown -> UNKNOWN (terminal and bill stay blocked).
   *  - BOOKING_IN_PROGRESS: legacy call may or may not have happened -> BOOKING_UNKNOWN.
   *  - Reservations of payments that are RETRY get an expiry (retryTtlMs); UNRESOLVED ones stay without expiry.
   */
  recoverAfterRestart({ retryTtlMs = 30000 } = {}) {
    return this._tx(() => {
      const report = { failedNeverSent: [], unknown: [], bookingUnknown: [] };
      const live = this.db.prepare("SELECT * FROM attempts WHERE state IN ('ACCEPTED','PREPARING','AUTHORISATION_SENT','IN_PROGRESS','CANCELLING')").all();
      for (const a of live) {
        if (a.state === ATTEMPT.ACCEPTED || a.state === ATTEMPT.PREPARING) {
          this._moveAttempt(a, ATTEMPT.FAILED, { data: { reason: "broker restart before authorisation" }, retryTtlMs });
          report.failedNeverSent.push(a.attempt_id);
        } else {
          this._moveAttempt(a, ATTEMPT.UNKNOWN, { data: { reason: "broker restart during authorisation" } });
          report.unknown.push(a.attempt_id);
        }
      }
      report.reversalFailed = []; report.reversalUnknown = [];
      for (const r of this.db.prepare("SELECT reversal_id FROM reversals WHERE state IN ('ACCEPTED','PREPARING','AUTHORISATION_SENT','IN_PROGRESS','CANCELLING')").all()) {
        const rv = this.reversal(r.reversal_id);
        if (rv.state === ATTEMPT.ACCEPTED || rv.state === ATTEMPT.PREPARING) {
          this._moveReversal(rv, ATTEMPT.FAILED, { data: { reason: "broker restart before the reversal was sent" } }); report.reversalFailed.push(r.reversal_id);
        } else {
          this._moveReversal(rv, ATTEMPT.UNKNOWN, { data: { reason: "broker restart during the reversal" } }); report.reversalUnknown.push(r.reversal_id);
        }
      }
      for (const b of this.db.prepare("SELECT * FROM bookings WHERE state='BOOKING_IN_PROGRESS'").all()) {
        this._moveBooking(b.payment_id, b, BOOKING.BOOKING_UNKNOWN, { data: { error: "broker restart during booking" } });
        report.bookingUnknown.push(b.payment_id);
      }
      this.db.prepare(`UPDATE reservations SET expires_at=? WHERE expires_at IS NULL AND payment_id IN (SELECT payment_id FROM payments WHERE state='RETRY')`)
        .run(this.now() + retryTtlMs);
      this.db.prepare(`DELETE FROM reservations WHERE payment_id IN (SELECT payment_id FROM payments WHERE state IN ('CLOSED','PAID','REVERSED'))`).run();
      return report;
    });
  }

  /** Consistency check used by tests and at startup. Returns a list of violated invariants (empty = consistent). */
  checkInvariants() {
    const v = [];
    const q = (sql) => this.db.prepare(sql).all();
    for (const r of q("SELECT payment_id, COUNT(*) n FROM attempts WHERE state='SUCCESS' GROUP BY payment_id HAVING n>1")) v.push(`payment ${r.payment_id}: ${r.n} successful attempts`);
    for (const r of q("SELECT a.attempt_id FROM attempts a JOIN attempts b ON a.payment_id=b.payment_id AND b.state='SUCCESS' AND b.seq < a.seq"))
      v.push(`attempt ${r.attempt_id}: created after a successful attempt`);
    for (const r of q("SELECT attempt_id FROM attempts WHERE state IN ('AUTHORISATION_SENT','IN_PROGRESS','CANCELLING','SUCCESS','DECLINED') AND authorisation_sent_at IS NULL"))
      v.push(`attempt ${r.attempt_id}: authorisation state without authorisation_sent_at`);
    for (const r of q("SELECT p.payment_id FROM payments p WHERE p.state='PAID' AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.payment_id=p.payment_id AND a.state='SUCCESS')"))
      v.push(`payment ${r.payment_id}: PAID without a successful attempt`);
    for (const r of q("SELECT p.payment_id FROM payments p WHERE p.state='UNRESOLVED' AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.payment_id=p.payment_id AND a.state='UNKNOWN')"))
      v.push(`payment ${r.payment_id}: UNRESOLVED without an UNKNOWN attempt`);
    for (const r of q("SELECT p.payment_id FROM payments p JOIN bookings b ON b.payment_id=p.payment_id WHERE b.state='BOOKED' AND p.state NOT IN ('PAID','REVERSED')"))
      v.push(`payment ${r.payment_id}: booked without a card payment`);
    for (const r of q("SELECT p.payment_id FROM payments p WHERE p.state IN ('CLOSED') AND EXISTS (SELECT 1 FROM attempts a WHERE a.payment_id=p.payment_id AND a.state IN ('SUCCESS','UNKNOWN'))"))
      v.push(`payment ${r.payment_id}: CLOSED although charged or unknown`);
    for (const r of q("SELECT r.reversal_id FROM reversals r JOIN payments p ON p.payment_id=r.payment_id WHERE r.state='SUCCESS' AND p.state<>'REVERSED'"))
      v.push(`reversal ${r.reversal_id}: successful but payment not REVERSED`);
    for (const r of q("SELECT reversal_id FROM reversals WHERE state IN ('AUTHORISATION_SENT','IN_PROGRESS','CANCELLING','SUCCESS','DECLINED') AND sent_at IS NULL"))
      v.push(`reversal ${r.reversal_id}: sent state without sent_at`);
    for (const r of q("SELECT r.terminal_id FROM reservations r JOIN payments p ON p.payment_id=r.payment_id WHERE p.state IN ('CLOSED')"))
      v.push(`terminal ${r.terminal_id}: reserved by a closed payment`);
    for (const r of q("SELECT a.attempt_id FROM attempts a WHERE a.cancel_requested=1 AND a.authorisation_sent_at IS NOT NULL AND a.authorisation_sent_at > (SELECT MIN(e.ts) FROM events e WHERE e.entity='attempt' AND e.entity_id=a.attempt_id AND e.data LIKE '%cancelRequested%')"))
      v.push(`attempt ${r.attempt_id}: authorisation sent after cancel was requested`);
    return v;
  }
}

export { billKeyOf, TransitionError };
