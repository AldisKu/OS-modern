/**
 * Payment engine v2: payment manager. Turns POS commands into journal records and terminal-controller runs, and
 * publishes state changes. The journal is the record; WebSocket messages are notifications (spec section 13).
 *
 * POS protocol v2 (all commands carry a client-generated commandId; duplicates return the stored result):
 *   PAY_REQUEST      { commandId, paymentId, terminalId, queueIds, tableId, billTotalMinor, amountMinor, paymentMethod, host }
 *                    first request creates the payment; later requests with the same paymentId are new attempts (new amount)
 *   PAY_CANCEL       { commandId, paymentId }       owner only; "cancellation in progress" until the terminal confirms
 *   PAY_CLOSE        { commandId, paymentId }       owner only; ends a payment without charge, frees the terminal
 *   PAY_STATUS_GET   { paymentId }
 *   PAY_LIST_ACTIVE  {}                             restore after reload / reconnect
 *   UNRESOLVED_LIST  {}                             any cashier
 *   RESOLVE_ATTEMPT  { commandId, attemptId, decision: "PAID"|"NOT_PERFORMED", evidence }   any cashier (spec 15)
 * Events (published after the journal write):
 *   PAY_STATE        { payment: snapshot }           to the owning POS (all its connections)
 *   PAY_TEXT         { paymentId, attemptId, text }  terminal display text, to the owner
 *   TERMINALS        { terminals }                   availability, to every POS
 *   UNRESOLVED       { items }                       to every POS when the list changes
 */
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { JournalError } from "./journal.js";
import { ATTEMPT as A, PAYMENT as P, TERMINAL as T, ATTEMPT_FINAL } from "./states.js";

const isId = (s) => typeof s === "string" && /^[A-Za-z0-9_.:-]{6,80}$/.test(s);

export class PaymentManager extends EventEmitter {
  constructor({ journal, controllers, retryTtlMs = 30000, log = () => {} }) {
    super();
    this.journal = journal; this.controllers = controllers; this.retryTtlMs = retryTtlMs; this.log = log;
    this.expiryTimers = new Map();
    for (const c of controllers.values()) this.attach(c);
  }

  /** Subscribe to a controller's events (also used after controllers were rebuilt by a discovery). */
  attach(c) {
    c.on("attempt", (e) => this._onAttemptEvent(e));
    c.on("reversal", (e) => { this.publishReversal(e.attemptId); if (e.state === "UNKNOWN" || e.state === "SUCCESS") this.publishUnresolved(); });
    c.on("intermediate", (e) => this._onText(e));
    c.on("state", () => this.publishTerminals());
  }

  // ------------------------------------------------------------------ views
  terminalsView(posId) {
    return [...this.controllers.values()].map((c) => {
      const r = this.journal.reservation(c.t.id);
      const expired = r && r.expires_at != null && r.expires_at <= Date.now();
      const reserved = r && !expired;
      return {
        id: c.t.id, name: c.t.name || c.t.id, state: c.state,
        available: c.state === T.READY && !reserved,
        reservedBySelf: !!(reserved && r.pos_id === posId),
        reservedByOther: !!(reserved && r.pos_id !== posId),
        reservedPaymentId: reserved && r.pos_id === posId ? r.payment_id : null,
        reservationExpiresAt: reserved ? r.expires_at : null
      };
    });
  }

  snapshot(paymentId) {
    const p = this.journal.getPayment(paymentId);
    if (!p) return null;
    return {
      paymentId: p.payment_id, state: p.state, revision: p.revision, terminalId: p.terminal_id, tableId: p.table_id,
      billTotalMinor: p.bill_total_minor, posId: p.pos_id, host: p.host, createdAt: p.created_at, updatedAt: p.updated_at,
      reservationExpiresAt: p.reservation?.expires_at ?? null, holdsTerminal: !!p.reservation, paidAttemptId: p.paid_attempt_id ?? null,
      booking: { state: p.booking.state, billId: p.booking.bill_id, replacementBillId: p.booking.replacement_bill_id,
        ebonRef: p.booking.ebon_ref, ebonUrl: p.booking.ebon_url, error: p.booking.last_error },
      attempts: p.attempts.map((a) => ({
        attemptId: a.attempt_id, seq: a.seq, amountMinor: a.amount_minor, tipMinor: a.tip_minor, state: a.state,
        cancelRequested: a.cancel_requested, sent: !!a.authorisation_sent_at,
        outcome: a.outcome ? {
          resultCode: a.outcome.resultCode ?? null, reason: a.outcome.reason ?? null, amountMinor: a.outcome.amountMinor ?? null,
          ta: a.outcome.ta ?? null, beleg: a.outcome.beleg ?? null, cardName: a.outcome.cardName ?? null,
          panMasked: a.outcome.panMasked ?? null, abortSent: a.outcome.abortSent ?? null
        } : null
      }))
    };
  }

  // ------------------------------------------------------------------ publishing
  _publish(to, msg, posId) { this.emit("publish", { to, posId, msg: { ...msg, ts: Date.now() } }); }
  publishPayment(paymentId) {
    const s = this.snapshot(paymentId);
    if (s) this._publish("owner", { type: "PAY_STATE", payment: s }, s.posId);
  }
  publishTerminals() { this._publish("all-pos", { type: "TERMINALS", terminalsFor: true }); }
  publishUnresolved() { this._publish("all-pos", { type: "UNRESOLVED", items: this.journal.unresolved(), reversals: this.journal.openReversals() }); }
  publishReversal(reversalId) {
    const r = this.journal.reversal(reversalId);
    if (r) this._publish("all-pos", { type: "REVERSAL_STATE", reversal: this.reversalView(r) });
  }
  reversalView(r) {
    return { reversalId: r.reversal_id, receiptEntryId: r.receipt_entry_id, paymentId: r.payment_id, terminalId: r.terminal_id,
      receiptNumber: r.receipt_number, amountMinor: r.amount_minor, state: r.state, cancelRequested: !!r.cancel_requested,
      acknowledged: !!r.acknowledged_at, resultCode: r.outcome?.resultCode ?? null, reason: r.outcome?.reason ?? null, updatedAt: r.updated_at };
  }

  _onAttemptEvent(e) {
    const a = this.journal.q.attempt.get(e.attemptId);
    if (!a) return;
    this.publishPayment(a.payment_id);
    if (e.state === A.UNKNOWN || e.state === A.SUCCESS) this.publishUnresolved();
  }
  _onText(e) {
    if (e.kind === "reversal") { this._publish("all-pos", { type: "REVERSAL_TEXT", reversalId: e.attemptId, text: e.text }); return; }
    const a = this.journal.q.attempt.get(e.attemptId);
    const p = a && this.journal.q.payment.get(a.payment_id);
    if (p) this._publish("owner", { type: "PAY_TEXT", paymentId: p.payment_id, attemptId: e.attemptId, text: e.text }, p.pos_id);
  }

  // ------------------------------------------------------------------ commands
  /** @returns {object} reply for the sender */
  handle(ctx, msg) {
    try {
      switch (msg.type) {
        case "PAY_REQUEST": return this.payRequest(ctx, msg);
        case "PAY_CANCEL": return this.payCancel(ctx, msg);
        case "PAY_CLOSE": return this.payClose(ctx, msg);
        case "PAY_STATUS_GET": return { type: "PAY_STATUS", payment: this._ownedSnapshot(ctx, msg.paymentId) };
        case "PAY_LIST_ACTIVE": return this.listActive(ctx);
        case "UNRESOLVED_LIST": return { type: "UNRESOLVED", items: this.journal.unresolved(), reversals: this.journal.openReversals() };
        case "RESOLVE_ATTEMPT": return this.resolve(ctx, msg);
        default: return { type: "PAY_ERROR", code: "UNKNOWN_COMMAND", command: msg.type };
      }
    } catch (e) {
      if (e instanceof JournalError) return { type: "PAY_REJECTED", command: msg.type, commandId: msg.commandId, code: e.code, message: e.message, details: e.details };
      this.log("manager error", e.stack);
      return { type: "PAY_ERROR", command: msg.type, commandId: msg.commandId, code: "INTERNAL", message: e.message };
    }
  }

  _ownedSnapshot(ctx, paymentId) {
    const s = this.snapshot(paymentId);
    if (!s) return null;
    if (s.posId !== ctx.posId && s.state !== P.UNRESOLVED) return { paymentId: s.paymentId, state: s.state, foreign: true };
    return s;
  }

  listActive(ctx) {
    return { type: "PAY_ACTIVE", payments: this.journal.activeForPos(ctx.posId).map((p) => this.snapshot(p.payment_id)),
      terminals: this.terminalsView(ctx.posId), unresolved: this.journal.unresolved(), reversals: this.journal.openReversals() };
  }

  payRequest(ctx, m) {
    const reject = (code, message, details) => ({ type: "PAY_REJECTED", command: m.type, commandId: m.commandId, paymentId: m.paymentId, code, message, details });
    if (!isId(m.commandId) || !isId(m.paymentId)) return reject("INVALID", "commandId and paymentId are required");
    if (!Number.isInteger(m.amountMinor) || m.amountMinor <= 0) return reject("INVALID", "amountMinor must be a positive integer");
    const ctl = this.controllers.get(m.terminalId);
    if (!ctl) return reject("TERMINAL_UNAVAILABLE", "unknown terminal");

    // same command again (double tap, resend after reconnect): stored result, nothing new happens
    const prev = this.journal.q.command.get(`${m.commandId}:attempt`);
    if (prev) return { type: "PAY_ACCEPTED", duplicate: true, commandId: m.commandId, ...JSON.parse(prev.result), payment: this.snapshot(m.paymentId) };

    let created = false;
    const existing = this.journal.getPayment(m.paymentId);
    if (!existing) {
      if (!Array.isArray(m.queueIds) || !m.queueIds.length || !Number.isInteger(m.billTotalMinor) || m.billTotalMinor <= 0) {
        return reject("INVALID", "queueIds and billTotalMinor are required for a new payment");
      }
      this.journal.createPayment({ commandId: `${m.commandId}:create`, paymentId: m.paymentId, queueIds: m.queueIds, tableId: m.tableId,
        billTotalMinor: m.billTotalMinor, posId: ctx.posId, userId: ctx.userId, terminalId: m.terminalId,
        paymentMethod: m.paymentMethod || null, host: !!m.host });
      created = true;
    } else if (existing.pos_id !== ctx.posId) return reject("NOT_OWNER", "payment belongs to another POS");
    else if (existing.terminal_id !== m.terminalId) return reject("WRONG_TERMINAL", "a payment stays on its terminal", { terminalId: existing.terminal_id });

    const undo = () => { if (created) { try { this.journal.closePayment(m.paymentId); } catch (_) {} } };
    if (ctl.state === T.RECOVERING) { undo(); return reject("TERMINAL_RECOVERING", "terminal has an unresolved transaction"); }
    try { this.journal.reserveTerminal(m.terminalId, m.paymentId); }
    catch (e) { undo(); if (e instanceof JournalError && e.code === "TERMINAL_RESERVED") return reject("TERMINAL_BUSY", "terminal is busy", { byOtherPos: e.details.posId !== ctx.posId }); throw e; }

    const attemptId = randomUUID();
    let res;
    try {
      res = this.journal.createAttempt({ commandId: `${m.commandId}:attempt`, paymentId: m.paymentId, attemptId, amountMinor: m.amountMinor, posId: ctx.posId });
    } catch (e) { undo(); throw e; }
    this._clearExpiry(m.paymentId);
    this.publishPayment(m.paymentId);
    this.publishTerminals();
    ctl.pay(res.attemptId)
      .then((r) => this._afterAttempt(m.paymentId, res.attemptId, r))
      .catch((e) => this.log("pay failed", res.attemptId, e.stack));
    return { type: "PAY_ACCEPTED", commandId: m.commandId, paymentId: m.paymentId, attemptId: res.attemptId, revision: res.revision, payment: this.snapshot(m.paymentId) };
  }

  _afterAttempt(paymentId, attemptId, r) {
    const p = this.journal.getPayment(paymentId);
    if (!p) return;
    if (r.state === A.SUCCESS) {
      // financial result is final: the terminal may serve other payments (a controller that lost the protocol end
      // re-synchronises itself before its next operation)
      this.journal.releaseTerminal(p.terminal_id, paymentId, "paid");
      this.emit("paid", { paymentId, attemptId });
    } else if (r.state === A.UNKNOWN) {
      // keep the reservation: bill and terminal stay blocked until resolved
    } else if (p.state === P.RETRY) {
      this._scheduleExpiry(paymentId);
    }
    this.publishPayment(paymentId);
    this.publishTerminals();
    this.publishUnresolved();
  }

  _scheduleExpiry(paymentId) {
    this._clearExpiry(paymentId);
    const t = setTimeout(() => {
      this.expiryTimers.delete(paymentId);
      const p = this.journal.getPayment(paymentId);
      if (p && p.state === P.RETRY && p.reservation && p.reservation.expires_at != null && p.reservation.expires_at <= Date.now()) {
        this.journal.releaseTerminal(p.terminal_id, paymentId, "retry window expired");
        this.publishPayment(paymentId);
        this.publishTerminals();
      }
    }, this.retryTtlMs + 50);
    t.unref?.();
    this.expiryTimers.set(paymentId, t);
  }
  _clearExpiry(paymentId) { const t = this.expiryTimers.get(paymentId); if (t) { clearTimeout(t); this.expiryTimers.delete(paymentId); } }

  payCancel(ctx, m) {
    const p = this.journal.getPayment(m.paymentId);
    if (!p) return { type: "PAY_REJECTED", command: m.type, commandId: m.commandId, code: "NOT_FOUND" };
    if (p.pos_id !== ctx.posId) return { type: "PAY_REJECTED", command: m.type, commandId: m.commandId, code: "NOT_OWNER", message: "payment belongs to another POS" };
    const active = p.attempts.find((a) => !ATTEMPT_FINAL.has(a.state) && a.state !== A.UNKNOWN);
    if (!active) return { type: "PAY_CANCEL_RESULT", commandId: m.commandId, paymentId: p.payment_id, nothingRunning: true, payment: this.snapshot(p.payment_id) };
    const r = this.journal.requestCancel(active.attempt_id, { commandId: m.commandId, posId: ctx.posId });
    const how = this.controllers.get(p.terminal_id)?.cancel(active.attempt_id) ?? "flagged";
    this.publishPayment(p.payment_id);
    return { type: "PAY_CANCEL_RESULT", commandId: m.commandId, paymentId: p.payment_id, attemptId: active.attempt_id, state: r.state, how, payment: this.snapshot(p.payment_id) };
  }

  payClose(ctx, m) {
    const r = this.journal.closePayment(m.paymentId, { commandId: m.commandId, posId: ctx.posId });
    this._clearExpiry(m.paymentId);
    this.publishPayment(m.paymentId);
    this.publishTerminals();
    return { type: "PAY_CLOSED", commandId: m.commandId, paymentId: m.paymentId, state: r.state };
  }

  resolve(ctx, m) {
    const to = m.decision === "PAID" ? A.SUCCESS : m.decision === "NOT_PERFORMED" ? A.CANCELLED : null;
    if (!to) return { type: "PAY_REJECTED", command: m.type, commandId: m.commandId, code: "INVALID", message: "decision must be PAID or NOT_PERFORMED" };
    const a = this.journal.q.attempt.get(m.attemptId);
    if (!a) return { type: "PAY_REJECTED", command: m.type, commandId: m.commandId, code: "NOT_FOUND" };
    const prevCmd = m.commandId && this.journal.q.command.get(m.commandId);
    if (prevCmd) return { type: "RESOLVED", duplicate: true, commandId: m.commandId, ...JSON.parse(prevCmd.result) };
    const r = this.journal.resolveAttempt(m.attemptId, to, { byUser: ctx.userId, byPos: ctx.posId, evidence: m.evidence, retryTtlMs: this.retryTtlMs });
    if (m.commandId) this.journal.db.prepare("INSERT INTO commands(command_id,kind,payment_id,result,created_at) VALUES (?,?,?,?,?)")
      .run(m.commandId, "resolveAttempt", a.payment_id, JSON.stringify({ attemptId: m.attemptId, state: r.state }), Date.now());
    const p = this.journal.getPayment(a.payment_id);
    const ctl = this.controllers.get(p.terminal_id);
    if (to === A.SUCCESS) { this.journal.releaseTerminal(p.terminal_id, p.payment_id, "resolved paid"); this.emit("paid", { paymentId: p.payment_id, attemptId: m.attemptId, resolved: true }); }
    else this._scheduleExpiry(p.payment_id);
    ctl?.markRecovered();
    this.publishPayment(p.payment_id); this.publishTerminals(); this.publishUnresolved();
    return { type: "RESOLVED", commandId: m.commandId, attemptId: m.attemptId, state: r.state, payment: this.snapshot(p.payment_id) };
  }

  async endOfDay(terminalId) {
    const ctl = this.controllers.get(terminalId);
    if (!ctl) return { ok: false, error: "unknown terminal" };
    const r = this.journal.reservation(terminalId);
    if (r && (r.expires_at == null || r.expires_at > Date.now())) return { ok: false, blocked: true, reason: "terminal reserved by a payment" };
    return ctl.endOfDay();
  }
}
