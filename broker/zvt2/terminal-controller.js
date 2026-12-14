/**
 * Payment engine v2: one controller (actor) per terminal. It alone owns the terminal's ZvtLink.
 *
 *  - Every terminal operation (payment, readiness, health check, end of day, reversal) runs through the mailbox,
 *    strictly one after another. Health checks are skipped while anything is queued or running.
 *  - Cancellation is NOT queued: it is a control event. The journal records the request (so a payment that has not
 *    been sent yet can never be sent), and if the authorisation is running, 06 B0 is written into that operation.
 *  - The journal is written BEFORE external actions (PREPARING, AUTHORISATION_SENT) and the outcome AFTER the terminal
 *    answered. A lost connection or a timeout after the ACK is UNKNOWN: the terminal goes to RECOVERING and stays
 *    blocked for new payments until the outcome is resolved.
 *  - The controller never releases a terminal reservation; that is the payment manager's decision (S3).
 */
import { EventEmitter } from "node:events";
import { ZvtLink, LinkError } from "./link.js";
import { isTerminalReady, notReadyReason } from "./readiness.js";
import { ATTEMPT as A, TERMINAL as T } from "./states.js";
import { JournalError } from "./journal.js";

const CANCEL_CODES = new Set([0x6c, 0xff]);            // 6C = aborted (timeout / abort key), FF = system error / cashier abort

export class TerminalController extends EventEmitter {
  /**
   * @param {object} p
   *   terminal: { id, ip, port, tid }
   *   journal:  Journal
   *   zvt:      link options (password, configByte, receiptParam1F04, ...)
   *   transactionTimeoutMs, retryTtlMs, healthIntervalMs, linkFactory (tests), log
   */
  constructor({ terminal, journal, zvt = {}, transactionTimeoutMs = 120000, retryTtlMs = 30000, healthIntervalMs = 60000,
    linkFactory = null, log = () => {} }) {
    super();
    this.t = terminal; this.journal = journal; this.zvt = zvt;
    this.transactionTimeoutMs = transactionTimeoutMs; this.retryTtlMs = retryTtlMs; this.healthIntervalMs = healthIntervalMs;
    this.linkFactory = linkFactory || ((log2) => new ZvtLink(terminal.ip, terminal.port, { ...zvt, log: log2 }));
    this.log = (...a) => log(`[${terminal.id}]`, ...a);
    this.state = T.OFFLINE; this.link = null; this.mailbox = Promise.resolve(); this.queued = 0;
    this.active = null;            // { attemptId, kind }
    this.healthTimer = null; this.stopped = false;
    // Sticky block: an UNKNOWN payment or Storno on this terminal. While set, every state is shown and treated as RECOVERING
    // (also across reconnects and broker restarts) until markRecovered() finds nothing unknown left in the journal.
    this.blocked = false;
  }

  /** UNKNOWN attempt or reversal recorded for this terminal? */
  _hasUnknown() {
    const db = this.journal?.db;
    if (!db) return false;
    const a = db.prepare("SELECT 1 FROM attempts a JOIN payments p ON p.payment_id=a.payment_id WHERE p.terminal_id=? AND a.state='UNKNOWN' LIMIT 1").get(this.t.id);
    const r = db.prepare("SELECT 1 FROM reversals WHERE terminal_id=? AND state='UNKNOWN' LIMIT 1").get(this.t.id);
    return !!(a || r);
  }

  /** the outcome is uncertain: block the terminal until a recovery or a cashier resolved it */
  _block(why) {
    this.blocked = true;
    this.link?.close();
    this._setState(T.RECOVERING, why);
  }

  /**
   * The result is definite but the protocol end (closing 06 0F / final ACK) is missing: drop the link and register again
   * right after the current operation, so the next one starts on a clean session. Never blocks the terminal.
   */
  _resync(why) {
    this.link?.close();
    this._setState(T.OFFLINE, why);
    this._enqueue("resync", () => this._ensureLink()).catch(() => {});
  }

  // ---------------------------------------------------------------- lifecycle
  start() {
    this.stopped = false;
    if (this._hasUnknown()) { this.blocked = true; this._setState(T.RECOVERING, "unresolved outcome in the journal"); }
    this._enqueue("init", () => this._ensureLink()).catch(() => {});
    if (this.healthIntervalMs > 0) {
      this.healthTimer = setInterval(() => this.health().catch(() => {}), this.healthIntervalMs);
      this.healthTimer.unref?.();
    }
    return this;
  }
  async stop() {
    this.stopped = true;
    if (this.healthTimer) clearInterval(this.healthTimer);
    await this.mailbox.catch(() => {});
    this.link?.close(); this._setState(T.OFFLINE);
  }

  _setState(s, why) {
    if (this.blocked) s = T.RECOVERING;            // nothing (reconnect, health, restart) un-blocks except markRecovered()
    if (this.state === s) return;
    const from = this.state; this.state = s;
    this.log(`state ${from} -> ${s}${why ? " (" + why + ")" : ""}`);
    this.emit("state", { terminalId: this.t.id, from, to: s, why: why || null });
  }

  _enqueue(kind, fn) {
    this.queued++;
    const run = this.mailbox.then(async () => {
      try { return await fn(); } finally { this.queued--; }
    });
    this.mailbox = run.catch(() => {});
    return run;
  }

  get idle() { return this.queued === 0 && !this.active; }

  async _ensureLink() {
    if (this.link?.isOpen && this.link.registered) return this.link;
    this._setState(T.INITIALIZING);
    this.link?.close();
    this.link = this.linkFactory((dir, ...a) => this.log(dir, ...a));
    this.link.on("close", () => { if (this.state !== T.RECOVERING) this._setState(T.OFFLINE, "connection closed"); });
    try {
      await this.link.connect();
      await this.link.register();
    } catch (e) {
      this.link.close(); this._setState(T.OFFLINE, e.message);
      throw e;
    }
    this._setState(T.READY);
    return this.link;
  }

  // ---------------------------------------------------------------- health (never during an operation)
  health() {
    if (!this.idle || this.stopped) return Promise.resolve({ skipped: true });
    return this._enqueue("health", async () => {
      if (this.state === T.RECOVERING) return { skipped: true, recovering: true };
      try {
        const link = await this._ensureLink();
        const st = await link.statusEnquiry();
        const ok = isTerminalReady(st) && (!this.t.tid || !st.terminalIdentifier || st.terminalIdentifier === this.t.tid);
        this._setState(ok ? T.READY : T.ERROR, ok ? null : notReadyReason(st));
        return { ok, status: st };
      } catch (e) {
        this.link?.close(); this._setState(T.OFFLINE, e.message);
        return { ok: false, error: e.message };
      }
    });
  }

  // ---------------------------------------------------------------- financial operations (payment attempt, Storno)
  /**
   * Both kinds run through the SAME guarded flow: PREPARING -> readiness on the serialized link -> cancel flag decides ->
   * AUTHORISATION_SENT persisted -> command written -> outcome. Only the journal table and the ZVT command differ.
   */
  _op(kind) {
    const j = this.journal;
    if (kind === "reversal") return {
      kind, event: "reversal",
      get: (id) => j.reversal(id),
      move: (id, to, o) => j.transitionReversal(id, to, o),
      run: (link, row, hooks) => link.reversal(row.receipt_number, hooks, { transactionTimeoutMs: this.transactionTimeoutMs }),
      amount: (row) => row.amount_minor
    };
    return {
      kind, event: "attempt",
      get: (id) => j.q.attempt.get(id),
      move: (id, to, o) => j.transitionAttempt(id, to, { retryTtlMs: this.retryTtlMs, ...o }),
      run: (link, row, hooks) => link.authorisation(row.amount_minor, hooks, { transactionTimeoutMs: this.transactionTimeoutMs }),
      amount: (row) => row.amount_minor
    };
  }

  /**
   * Execute an attempt that the payment manager created in the journal (state ACCEPTED, terminal reserved).
   * Resolves with { state, outcome } when the attempt reached a final state or UNKNOWN.
   */
  pay(attemptId) { return this._enqueue("payment", () => this._flow(this._op("payment"), attemptId)); }

  /** Execute a Storno (ZVT 06 30) recorded in the journal (state ACCEPTED). The legacy bill is not touched. */
  reverse(reversalId) { return this._enqueue("reversal", () => this._flow(this._op("reversal"), reversalId)); }

  _attempt(attemptId) { return this.journal.q.attempt.get(attemptId); }

  _final(op, id, to, data, opts = {}) {
    let res;
    try {
      res = op.move(id, to, { data, ...opts });
    } catch (e) {
      // a concurrent manual resolution or an outdated caller: report the journal's state, never overwrite it
      if (e instanceof JournalError && e.code === "STALE") res = { state: e.details.state, stale: true };
      else throw e;
    }
    this.emit(op.event, { terminalId: this.t.id, kind: op.kind, attemptId: id, reversalId: op.kind === "reversal" ? id : undefined, state: res.state, data: data || null });
    return { state: res.state, outcome: data || null };
  }

  async _flow(op, id) {
    const row0 = op.get(id);
    if (!row0) throw new Error(`${op.kind} ${id} not found`);
    try {
      op.move(id, A.PREPARING, { expectFrom: A.ACCEPTED });
    } catch (e) {
      if (e instanceof JournalError && e.code === "STALE") return { state: e.details.state, skipped: true };
      throw e;
    }
    this.active = { attemptId: id, kind: op.kind };
    this.emit(op.event, { terminalId: this.t.id, kind: op.kind, attemptId: id, state: A.PREPARING });
    try {
      if (op.get(id).cancel_requested) return this._final(op, id, A.CANCELLED, { reason: "cancelled before sending" });
      if (this.state === T.RECOVERING) return this._final(op, id, A.FAILED, { reason: "terminal recovering" });
      let link;
      try { link = await this._ensureLink(); } catch (e) { return this._final(op, id, A.FAILED, { reason: "terminal unreachable: " + e.message }); }
      this._setState(T.BUSY);
      // readiness right before the command, on the same serialized link
      let st;
      try { st = await link.statusEnquiry(); } catch (e) { link.close(); return this._final(op, id, A.FAILED, { reason: "readiness failed: " + e.message }); }
      if (!isTerminalReady(st)) { this._setState(T.READY); return this._final(op, id, A.FAILED, { reason: "terminal not ready: " + notReadyReason(st) }); }
      if (this.t.tid && st.terminalIdentifier && st.terminalIdentifier !== this.t.tid) {
        this._setState(T.ERROR, "identity mismatch");
        return this._final(op, id, A.FAILED, { reason: `identity mismatch ${st.terminalIdentifier}` });
      }
      // the cancel flag decides here: persisted BEFORE the command is written
      try {
        op.move(id, A.AUTHORISATION_SENT, { expectFrom: A.PREPARING });
      } catch (e) {
        if (e instanceof JournalError && e.code === "CANCEL_REQUESTED") { this._setState(T.READY); return this._final(op, id, A.CANCELLED, { reason: "cancelled before sending" }); }
        throw e;
      }
      this.emit(op.event, { terminalId: this.t.id, kind: op.kind, attemptId: id, state: A.AUTHORISATION_SENT });
      const row = op.get(id);
      const amountMinor = op.amount(row);
      let first = true;
      let r;
      try {
        const run = op.run(link, row, {
          onIntermediate: (text) => {
            if (first) {
              first = false;
              try { op.move(id, A.IN_PROGRESS, { expectFrom: A.AUTHORISATION_SENT }); } catch (_) { /* already CANCELLING */ }
            }
            this.emit("intermediate", { terminalId: this.t.id, kind: op.kind, attemptId: id, text });
          }
        });
        // a cancel that was recorded while the command was being written: abort right away
        if (op.get(id).cancel_requested) link.abort();
        r = await run;
      } catch (e) {
        if (e instanceof LinkError && !e.uncertain) {
          this.link?.close(); this._setState(T.OFFLINE, e.message);
          return this._final(op, id, A.FAILED, { reason: "not accepted by terminal: " + e.message });
        }
        // uncertain: the terminal may have executed the command
        this._block(e.message);
        return this._final(op, id, A.UNKNOWN, { reason: e.message, abortSent: !!e.partial?.abortSent, intermediate: e.partial?.intermediate || [] });
      }
      return this._outcome(op, id, amountMinor, r);
    } finally {
      this.active = null;
    }
  }

  _outcome(op, id, amountMinor, r) {
    const base = { abortSent: r.abortSent, protocolComplete: r.protocolComplete, intermediate: r.intermediate, stray: r.stray };
    const rcAny = r.nak ?? r.status?.resultCode ?? r.completion?.resultCode ?? r.abortedByPt ?? null;
    if (rcAny != null || r.abortSent) {             // a definite answer (see below): free the terminal, re-sync if needed
      if (!r.protocolComplete) this._resync("protocol end missing, registering again");
      else this._setState(T.READY);
    }
    if (r.nak != null) return this._final(op, id, A.FAILED, { ...base, reason: `rejected by terminal (84 ${r.nak.toString(16)})`, resultCode: r.nak });
    const rc = r.status?.resultCode ?? r.completion?.resultCode ?? null;
    if (rc === 0x00 && r.abortedByPt == null) {
      const s = r.status || {};
      return this._final(op, id, A.SUCCESS, {
        ...base, resultCode: 0, amountMinor: s.amountMinor ?? amountMinor, terminalId: s.terminalId ?? null,
        ta: s.traceNumber ?? null, beleg: s.receiptNumber ?? null, cardName: s.cardName ?? null,
        panMasked: s.cardPanMasked ?? null, authNumber: s.authNumber ?? null, date: s.date ?? null, time: s.time ?? null,
        receipts: r.receipts
      });
    }
    // both end without a charge (06 1E / non-zero result); the label tells the cashier why
    const code = rc ?? r.abortedByPt;
    if (r.abortSent || CANCEL_CODES.has(code)) return this._final(op, id, A.CANCELLED, { ...base, resultCode: code });
    if (code != null) return this._final(op, id, A.DECLINED, { ...base, resultCode: code });
    // completion without any result code: cannot prove that nothing happened
    this._block("no result code");
    return this._final(op, id, A.UNKNOWN, { ...base, reason: "completion without result code" });
  }

  /**
   * Control event (not queued). The caller has already recorded the request in the journal.
   * Returns "abort-sent" (the command is running) or "flagged" (it will not be sent).
   */
  cancel(id) {
    if (this.active?.attemptId === id && this.link?.busy) {
      const row = this._op(this.active.kind).get(id);
      if (row && (row.state === A.AUTHORISATION_SENT || row.state === A.IN_PROGRESS || row.state === A.CANCELLING)) {
        this.link.abort();
        this.log(`abort sent for ${id}`);
        return "abort-sent";
      }
    }
    return "flagged";
  }

  // ---------------------------------------------------------------- end of day (blocked while anything is unresolved)
  /**
   * Card end-of-day (06 50). Blocked while the journal has an UNKNOWN attempt, an outstanding booking or a running
   * attempt for this terminal (spec 17). Like v1: re-register with configByteEod (admin receipts on) for the 06 50 and
   * switch back afterwards, so the terminal sends its end-of-day receipt.
   * @returns { ok, blocked?, resultCode, lines, uncertain? }
   */
  endOfDay({ configByteEod = 0x9e } = {}) {
    return this._enqueue("end-of-day", async () => {
      const block = this.journal.blocksEndOfDay(this.t.id);
      if (block.blocked) return { ok: false, blocked: true, ...block };
      if (this.state === T.RECOVERING) return { ok: false, blocked: true, reason: "terminal recovering" };
      let link;
      try { link = await this._ensureLink(); } catch (e) { return { ok: false, offline: true, error: e.message }; }
      this._setState(T.BUSY);
      this.active = { kind: "end-of-day" };
      let switched = false;
      try {
        if (configByteEod != null && configByteEod !== link.o.configByte) { await link.register(configByteEod); switched = true; }
        const r = await link.endOfDay();
        const rc = r.nak ?? r.status?.resultCode ?? r.abortedByPt ?? (r.protocolComplete ? 0 : null);
        const lines = [...r.receipts.merchant, ...r.receipts.other, ...r.receipts.customer];
        if (switched) { try { await link.register(); switched = false; } catch (e) { this.log("re-register after EOD failed", e.message); } }
        // no money moves in an end-of-day: a missing protocol end or config switch only needs a fresh registration
        if (r.protocolComplete && !switched) this._setState(T.READY);
        else this._resync(switched ? "configuration not restored" : "protocol end missing");
        return { ok: rc === 0x00, resultCode: rc, lines, terminalIdentifier: r.status?.terminalIdentifier ?? this.t.tid ?? null };
      } catch (e) {
        const uncertain = e instanceof LinkError && e.uncertain;
        // an end-of-day of unclear result is reported as UNCERTAIN to the cashier; the terminal is re-registered
        this._resync(e.message);
        return { ok: false, error: e.message, uncertain };
      } finally { this.active = null; }
    });
  }

  /** Leave RECOVERING after the outcome was resolved (manual resolution or recovery, S7). */
  markRecovered() {
    return this._enqueue("recovered", async () => {
      if (this._hasUnknown()) return;                 // another unknown item on this terminal is still open
      this.blocked = false;
      this.link?.close();                             // start again on a fresh, newly registered session
      if (this.state === T.RECOVERING) this._setState(T.OFFLINE, "recovered");
      await this._ensureLink().catch(() => {});
    });
  }
}
