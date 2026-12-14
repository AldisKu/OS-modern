/**
 * Payment engine v2: server-side fiscal booking (newtransactionhandling.md, Addendum A).
 *
 * After a card SUCCESS the broker books the bill through the Modern POS API (paydesk_pay) with the session of the
 * cashier who started the payment. The session ids live in MEMORY ONLY (SessionRegistry) and are never logged.
 *
 * Booking per payment is serialised. Rules:
 *   - BOOKING_IN_PROGRESS is persisted before the pay call.
 *   - Only a reply that proves "not booked" (not logged in, connection refused before sending) allows a new try.
 *   - A lost/garbled reply is BOOKING_UNKNOWN; queue_bill_lookup decides: all items in one bill -> BOOKED,
 *     no item billed -> retry allowed, anything else -> stays UNKNOWN for a cashier. Never a blind repeat.
 */
import { BOOKING as B, PAYMENT as P } from "./states.js";
import { JournalError } from "./journal.js";

export class SessionRegistry {
  constructor() { this.m = new Map(); }
  set(deviceId, s) { this.m.set(deviceId, { ...s, capturedAt: Date.now() }); }
  get(deviceId) { return this.m.get(deviceId) || null; }
  delete(deviceId) { this.m.delete(deviceId); }
  /** for logs and diagnostics: never the session id */
  describe() { return [...this.m.entries()].map(([d, s]) => ({ deviceId: d, userId: s.userId, sessionName: s.sessionName, capturedAt: s.capturedAt })); }
}

const euro = (minor) => (minor / 100).toFixed(2);

export class BookingWorker {
  constructor({ journal, sessions, apiUrl, timeoutMs = 30000, inflightMs = null, onChange = () => {}, log = () => {} }) {
    this.journal = journal; this.sessions = sessions; this.apiUrl = apiUrl; this.timeoutMs = timeoutMs;
    // how long a paydesk_pay may still be running in PHP after the broker stopped waiting (PHP max_execution_time margin)
    this.inflightMs = inflightMs ?? Math.max(timeoutMs, 60000);
    this.onChange = onChange; this.log = log; this.chains = new Map();
  }

  /** queue a booking run for a payment (runs of one payment never overlap) */
  enqueue(paymentId) {
    const prev = this.chains.get(paymentId) || Promise.resolve();
    const next = prev.then(() => this._run(paymentId)).catch((e) => this.log("booking error", paymentId, e.stack || e.message));
    this.chains.set(paymentId, next);
    next.finally(() => { if (this.chains.get(paymentId) === next) this.chains.delete(paymentId); });
    return next;
  }

  /** a cashier session (re)appeared: continue everything that waited for it */
  resumeFor(deviceId) {
    const rows = this.journal.db.prepare(`SELECT p.payment_id FROM payments p JOIN bookings b ON b.payment_id=p.payment_id
      WHERE p.pos_id=? AND p.state IN ('PAID','REVERSED') AND b.state IN ('BOOKING_PENDING','BOOKING_UNKNOWN')`).all(deviceId);
    return Promise.all(rows.map((r) => this.enqueue(r.payment_id)));
  }

  async _call(cmd, fields, s) {
    const body = JSON.stringify({ cmd, ...fields });
    try {
      const res = await fetch(`${this.apiUrl}?cmd=${encodeURIComponent(cmd)}`, {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: `${s.sessionName}=${s.sessionId}` }, body,
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch (_) {}
      return { sent: true, http: res.status, json, text: json ? null : text.slice(0, 300) };
    } catch (e) {
      const code = e?.cause?.code || e?.code || e?.name;
      // refused / unknown host: the request never reached PHP -> provably nothing booked
      const notSent = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(code);
      return { sent: !notSent, error: `${code || "error"}: ${e.message}` };
    }
  }

  _mv(paymentId, to, opts) {
    try { this.journal.transitionBooking(paymentId, to, opts); return true; }
    catch (e) { if (e instanceof JournalError && e.code === "STALE") return false; throw e; }
    finally { this.onChange(paymentId); }
  }

  async _run(paymentId) {
    const p = this.journal.getPayment(paymentId);
    if (!p || ![P.PAID, P.REVERSED].includes(p.state)) return;
    if (p.booking.state === B.BOOKING_UNKNOWN) { await this._lookup(p); return; }
    if (p.booking.state !== B.BOOKING_PENDING) return;
    const s = this.sessions.get(p.pos_id);
    if (!s) { this.log(`booking ${paymentId}: waiting for a session of ${p.pos_id}`); return; }

    const chk = await this._call("session", {}, s);                   // cheap: is the session still logged in?
    if (!chk.json) { this.log(`booking ${paymentId}: API not reachable (${chk.error || chk.http}), stays pending`); return; }
    if (chk.json.loggedIn !== true) { this.sessions.delete(p.pos_id); this.log(`booking ${paymentId}: session of ${p.pos_id} expired`); return; }

    const att = p.attempts.find((a) => a.attempt_id === p.paid_attempt_id);
    const charged = att?.outcome?.amountMinor ?? att?.amount_minor ?? p.bill_total_minor;
    const tipMinor = Math.max(0, charged - p.bill_total_minor);
    if (!this._mv(paymentId, B.BOOKING_IN_PROGRESS, { expectFrom: B.BOOKING_PENDING, data: { byParty: "broker" } })) return;

    const r = await this._call("paydesk_pay", {
      ids: p.queue_ids.join(","), tableid: p.table_id ?? 0,
      paymentid: /^\d+$/.test(String(p.payment_method ?? "")) ? Number(p.payment_method) : (p.payment_method ?? 3),
      declareready: 0, host: p.host ? 1 : 0,
      reservationid: "", guestinfo: "", intguestid: "", tip: tipMinor ? euro(tipMinor) : 0, camefromordering: 0
    }, s);
    const j = r.json;
    if (j && j.status === "OK" && j.msg && j.msg.billid != null) {
      this._mv(paymentId, B.BOOKED, { data: { billId: String(j.msg.billid), ebonRef: j.msg.ebonref || null, ebonUrl: j.msg.ebonurl || null } });
      this.log(`booking ${paymentId}: booked as bill ${j.msg.billid}`);
      return;
    }
    if (!r.sent || (j && j.status === "ERROR" && String(j.code) === "2")) {
      // provably not booked (request not delivered, or rejected by the login check before paying)
      this._mv(paymentId, B.BOOKING_FAILED, { data: { error: r.error || "not logged in" } });
      this._mv(paymentId, B.BOOKING_PENDING, { resolution: true, byUser: "system", evidence: { reason: r.error || "legacy: not logged in" } });
      if (j) this.sessions.delete(p.pos_id);
      this.log(`booking ${paymentId}: not booked (${r.error || "session expired"}), pending again`);
      return;
    }
    if (j && (j.status === "ERROR" || j.status === "Failed")) {
      this._mv(paymentId, B.BOOKING_FAILED, { data: { error: String(j.msg || j.code || "error").slice(0, 300) } });
      this.log(`booking ${paymentId}: legacy refused: ${j.msg}`);
      return;
    }
    // no usable answer: the bill may or may not have been created
    this._mv(paymentId, B.BOOKING_UNKNOWN, { data: { error: r.error || `http ${r.http}: ${r.text || ""}`.slice(0, 300) } });
    this.log(`booking ${paymentId}: outcome unknown, checking`);
    await this._lookup(this.journal.getPayment(paymentId));
  }

  /** print the payment's current bill (replacement bill after a conversion) with the owner's session */
  async printBill(paymentId, { useaddrecprinter = 1 } = {}) {
    const p = this.journal.getPayment(paymentId);
    if (!p || p.booking.state !== B.BOOKED) return { ok: false, code: "NOT_BOOKED" };
    const s = this.sessions.get(p.pos_id);
    if (!s) return { ok: false, code: "NO_SESSION" };
    const billId = p.booking.replacement_bill_id || p.booking.bill_id;
    const r = await this._call("bill_print", { billid: billId, useaddrecprinter }, s);
    return r.json?.status === "OK" ? { ok: true, billId } : { ok: false, code: "PRINT_FAILED", message: r.json?.msg || r.error };
  }

  /**
   * Convert the booked bill into a Bewirtungsbeleg (once). The journal guard runs first; a second request returns the
   * stored replacement id. A failed or uncertain conversion is never repeated automatically and never touches the payment.
   */
  async convertHost(paymentId, { print = true } = {}) {
    const p = this.journal.getPayment(paymentId);
    if (!p || p.booking.state !== B.BOOKED) return { ok: false, code: "NOT_BOOKED" };
    if (p.booking.replacement_bill_id) return { ok: true, duplicate: true, newBillId: p.booking.replacement_bill_id };
    if (this.converting?.has(paymentId)) return { ok: false, code: "IN_PROGRESS" };
    const s = this.sessions.get(p.pos_id);
    if (!s) return { ok: false, code: "NO_SESSION" };
    (this.converting ??= new Set()).add(paymentId);
    try {
      const r = await this._call("bill_make_host", { billid: p.booking.bill_id, print: print ? 1 : 0 }, s);
      const j = r.json;
      if (j?.status === "OK" && j.newBillId) {
        this.journal.setReplacementBill(paymentId, j.newBillId);
        this.onChange(paymentId);
        return { ok: true, newBillId: String(j.newBillId), printed: !!j.printed };
      }
      this.log(`convert ${paymentId}: ${j?.code || r.error} ${j?.msg || ""}`);
      return { ok: false, code: j?.code || "CONVERSION_UNCERTAIN", message: j?.msg || r.error };
    } finally { this.converting.delete(paymentId); }
  }

  async _lookup(p) {
    const s = this.sessions.get(p.pos_id);
    if (!s) return;
    const r = await this._call("queue_bill_lookup", { ids: p.queue_ids.join(",") }, s);
    if (!r.json || r.json.status !== "OK" || !Array.isArray(r.json.msg)) return;   // try again later
    const rows = r.json.msg;
    const bills = new Set(rows.map((x) => (x.billid == null ? null : String(x.billid))));
    if (rows.length === p.queue_ids.length && bills.size === 1 && !bills.has(null)) {
      const billId = [...bills][0];
      this._mv(p.payment_id, B.BOOKED, { resolution: true, byUser: "system", evidence: { lookup: rows }, data: { billId } });
      this.log(`booking ${p.payment_id}: lookup shows bill ${billId}`);
    } else if (rows.length === p.queue_ids.length && bills.size === 1 && bills.has(null)) {
      // "not booked" is only proof once the last paydesk_pay cannot still be running in PHP (broker restart / timeout while
      // the legacy request continued): wait until that request is surely over, then look again
      const started = this.journal.db.prepare(`SELECT MAX(ts) t FROM events WHERE payment_id=? AND entity='booking' AND to_state='BOOKING_IN_PROGRESS'`).get(p.payment_id)?.t;
      const wait = started ? started + this.inflightMs - Date.now() : 0;
      if (wait > 0) {
        this.log(`booking ${p.payment_id}: lookup shows no booking, but the last call may still run; checking again in ${Math.ceil(wait / 1000)} s`);
        const t = setTimeout(() => this.enqueue(p.payment_id), wait + 50); t.unref?.();
        return;
      }
      this._mv(p.payment_id, B.BOOKING_PENDING, { resolution: true, byUser: "system", evidence: { lookup: rows } });
      this.log(`booking ${p.payment_id}: lookup shows no booking, retrying once`);
      this.enqueue(p.payment_id);
    } else {
      this.log(`booking ${p.payment_id}: lookup inconclusive, needs a cashier`);
    }
  }
}
