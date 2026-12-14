/**
 * Payment engine v2: ZVT link = one TCP connection to one terminal with a SINGLE frame reader.
 *
 * Why a new layer (incident analysis, finding F1/KB-1): in v1, abort() read frames in parallel with the running
 * authorisation loop and swallowed the 04 0F that carried the result. Here every frame is consumed by the one
 * operation that is running; abort() only WRITES 06 B0 into that operation. Operations never overlap, and frames
 * that arrive between operations (for example a trailing 06 0F, finding E3) are acknowledged and logged as stray
 * before the next command is sent.
 *
 * Results distinguish what is KNOWN from what is uncertain:
 *   - before the terminal ACKed the command, nothing happened (LinkError.uncertain = false)
 *   - after the ACK and before a result, a lost connection or a timeout is UNCERTAIN (LinkError.uncertain = true)
 *   - once 04 0F arrived, the financial result is known even if 06 0F never comes (protocolComplete = false)
 */
import net from "node:net";
import { EventEmitter } from "node:events";
import {
  parseFrame, ACK, buildFrame, buildStatusEnquiry, buildRegistration, buildAuthorisation, buildEndOfDay,
  buildRepeatReceipt, encodePassword, bcdEncode, parseCompletion, parseStatusInformation, parsePrintCommand
} from "../zvt/zvt-codec.js";

export class LinkError extends Error {
  constructor(message, { phase, uncertain, partial = null } = {}) {
    super(message); this.name = "LinkError"; this.phase = phase; this.uncertain = !!uncertain; this.partial = partial;
  }
}

const hex = (b) => b.toString("hex").replace(/(..)/g, "$1 ").trim();
const key = (f) => (f.cmdClass << 8) | f.cmdInstr;
const K = { ACK: 0x8000, INTERMEDIATE: 0x04ff, STATUS: 0x040f, COMPLETION: 0x060f, ABORT_PT: 0x061e, D3: 0x06d3, D1: 0x06d1 };

export function buildReversal(password, receiptNumber) {
  // 06 30: password + BMP 87 receipt number (2 bytes BCD), per ZVT 13.09 (Portalum.Zvt ReversalAsync)
  const payload = Buffer.concat([encodePassword(password), Buffer.from([0x87]), bcdEncode(String(receiptNumber).padStart(4, "0"))]);
  return buildFrame(0x06, 0x30, payload);
}

export class ZvtLink extends EventEmitter {
  constructor(ip, port, opts = {}) {
    super();
    this.ip = ip; this.port = port;
    this.o = {
      password: "000000", configByte: 0x9a, currencyCode: 978, receiptParam1F04: null,
      registrationOpts: { includeCurrency: true, serviceByte: 0x01, tlvPermitPrint: true },
      connectTimeoutMs: 3000, ackTimeoutMs: 3000, maxRxBuffer: 1 << 20, log: () => {}, ...opts
    };
    this.socket = null; this.buf = Buffer.alloc(0); this.queue = []; this.waiter = null;
    this.op = null; this.closed = true; this.registered = false; this.lastRxAt = 0;
  }

  // ---------------------------------------------------------------- connection
  connect() {
    if (this.socket && !this.closed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = net.createConnection({ host: this.ip, port: this.port });
      const t = setTimeout(() => { s.destroy(); reject(new LinkError(`connect timeout ${this.ip}:${this.port}`, { phase: "connect" })); }, this.o.connectTimeoutMs);
      s.setNoDelay(true);
      s.once("connect", () => { clearTimeout(t); this.socket = s; this.closed = false; this.registered = false; this.buf = Buffer.alloc(0); this.queue = []; resolve(); });
      s.on("data", (d) => this._onData(d));
      s.on("error", (e) => { clearTimeout(t); if (this.closed) reject(new LinkError(`connect failed: ${e.message}`, { phase: "connect" })); });
      s.on("close", () => { clearTimeout(t); const was = !this.closed; this.closed = true; this.registered = false; this._wake(null); if (was) this.emit("close"); });
    });
  }

  close() { if (this.socket) this.socket.destroy(); this.closed = true; this.registered = false; }

  get isOpen() { return !!this.socket && !this.closed; }

  _onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    if (this.buf.length > this.o.maxRxBuffer) { this.o.log("RX buffer overflow, closing"); this.close(); return; }
    for (;;) {
      const f = parseFrame(this.buf);
      if (!f) break;
      const raw = this.buf.subarray(0, f.totalLength);
      this.buf = this.buf.subarray(f.totalLength);
      this.lastRxAt = Date.now();
      this.o.log("RX", hex(raw));
      const fr = { cmdClass: f.cmdClass, cmdInstr: f.cmdInstr, payload: Buffer.from(f.payload) };
      if (this.waiter) { const w = this.waiter; this.waiter = null; w(fr); } else this.queue.push(fr);
    }
  }
  _wake(v) { if (this.waiter) { const w = this.waiter; this.waiter = null; w(v); } }
  _write(buf) { if (!this.isOpen) throw new LinkError("not connected", { phase: "write" }); this.o.log("TX", hex(buf)); this.socket.write(buf); }
  /** next frame, or null on close, or "timeout" */
  _next(ms) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    if (!this.isOpen) return Promise.resolve(null);
    return new Promise((resolve) => {
      const t = setTimeout(() => { if (this.waiter === w) this.waiter = null; resolve("timeout"); }, ms);
      const w = (f) => { clearTimeout(t); resolve(f); };
      this.waiter = w;
    });
  }

  /** ACK and log frames left over from a previous operation (never mixed into the next one). */
  drainStray() {
    const stray = [];
    while (this.queue.length) {
      const f = this.queue.shift();
      if (key(f) !== K.ACK) { try { this._write(ACK); } catch (_) {} }
      stray.push(`${f.cmdClass.toString(16)} ${f.cmdInstr.toString(16)}`);
    }
    if (stray.length) { this.o.log("stray frames before command:", stray.join(", ")); this.emit("stray", stray); }
    return stray;
  }

  // ---------------------------------------------------------------- operations
  /**
   * Run one ZVT operation to its end. Only one at a time.
   * @param {Buffer} cmd
   * @param {object} p { name, ackTimeoutMs, idleTimeoutMs, postStatusMs, totalTimeoutMs, onIntermediate(text), onStatus(info), onPrint(block) }
   */
  async run(cmd, p = {}) {
    if (this.op) throw new LinkError(`operation ${this.op.name} still running`, { phase: "busy" });
    if (!this.isOpen) throw new LinkError("not connected", { phase: "connect" });
    const name = p.name || "op";
    const r = { name, acked: false, nak: null, status: null, completion: null, abortedByPt: null, intermediate: [],
      receipts: { merchant: [], customer: [], other: [] }, protocolComplete: false, stray: [], abortSent: false };
    const op = this.op = { name, r, abort: () => { if (!r.abortSent && this.isOpen) { r.abortSent = true; this._write(buildFrame(0x06, 0xb0, Buffer.alloc(0))); } } };
    const deadline = Date.now() + (p.totalTimeoutMs ?? 300000);
    try {
      r.stray = this.drainStray();
      this._write(cmd);
      // ---- wait for the ACK (nothing has happened at the terminal before it)
      const ackUntil = Date.now() + (p.ackTimeoutMs ?? this.o.ackTimeoutMs);
      while (!r.acked) {
        const f = await this._next(Math.max(1, ackUntil - Date.now()));
        if (f === null) throw new LinkError(`${name}: connection closed before ACK`, { phase: "before-ack", uncertain: false, partial: r });
        if (f === "timeout") throw new LinkError(`${name}: no ACK`, { phase: "before-ack", uncertain: false, partial: r });
        const k = key(f);
        if (k === K.ACK) { r.acked = true; break; }
        if (f.cmdClass === 0x84) { r.nak = f.payload[0] ?? 0xff; r.protocolComplete = true; return r; }
        // late frames of a previous operation or a harmless intermediate: ACK and keep waiting
        this._write(ACK); r.stray.push(`${f.cmdClass.toString(16)} ${f.cmdInstr.toString(16)}`);
      }
      // ---- after the ACK: the terminal is working; everything uncertain until a result arrives
      for (;;) {
        const wait = r.status ? (p.postStatusMs ?? 5000) : (p.idleTimeoutMs ?? 120000);
        const f = await this._next(Math.max(1, Math.min(wait, deadline - Date.now())));
        if (f === null || f === "timeout") {
          if (r.status || r.completion) return r;                 // financial result known, protocol end missing
          throw new LinkError(`${name}: ${f === null ? "connection lost" : "timeout"} after ACK`, { phase: "after-ack", uncertain: true, partial: r });
        }
        const k = key(f);
        if (k === K.ACK) continue;                                  // ACK of our abort
        if (f.cmdClass === 0x84) { r.nak = f.payload[0] ?? 0xff; r.protocolComplete = true; return r; }
        this._write(ACK);
        if (k === K.INTERMEDIATE) {
          const n = f.payload[7] ?? 0;
          const text = f.payload.length >= 8 ? f.payload.subarray(8, 8 + n).toString("latin1") : "";
          r.intermediate.push(text); p.onIntermediate?.(text);
        } else if (k === K.STATUS) {
          let info = null, comp = null;
          try { info = parseStatusInformation(Buffer.from(f.payload)); } catch (_) {}
          try { comp = parseCompletion(Buffer.from(f.payload)); } catch (_) {}
          r.status = { ...(info || {}), resultCode: info?.resultCode ?? comp?.resultCode ?? f.payload[1],
            terminalIdentifier: comp?.terminalIdentifier ?? info?.terminalId ?? null, deviceState: comp?.deviceState ?? null };
          p.onStatus?.(r.status);
        } else if (k === K.D3 || k === K.D1) {
          const b = parsePrintCommand(f.cmdInstr, f.payload);
          (b.receiptType === 0x01 ? r.receipts.merchant : b.receiptType === 0x02 ? r.receipts.customer : r.receipts.other).push(...b.lines);
          p.onPrint?.(b);
        } else if (k === K.COMPLETION) {
          try { r.completion = parseCompletion(Buffer.from(f.payload)); } catch (_) { r.completion = { resultCode: null }; }
          r.protocolComplete = true; return r;
        } else if (k === K.ABORT_PT) {
          r.abortedByPt = f.payload[0] ?? 0xff; r.protocolComplete = true; return r;
        }
        // other frames: ACKed above, ignored
      }
    } finally {
      this.op = null;
    }
  }

  /** Control event: abort the RUNNING operation. Writes 06 B0 only; the running operation reads the answer. */
  abort() { if (this.op) { this.op.abort(); return true; } return false; }
  get busy() { return !!this.op; }

  // ---------------------------------------------------------------- convenience
  async register(configByteOverride = null) {
    const r = await this.run(buildRegistration(this.o.password, configByteOverride ?? this.o.configByte, this.o.currencyCode, this.o.registrationOpts),
      { name: "registration", idleTimeoutMs: 5000, postStatusMs: 1500, totalTimeoutMs: 15000 });
    // Refused = negative reply, abort by the terminal, or a non-zero result in a 04 0F. The 06 0F payload of the A960's
    // registration answer starts with BMP 19 (status byte), which parseCompletion() would misread as a result code.
    const rc = r.nak ?? r.abortedByPt ?? r.status?.resultCode ?? 0;
    if (rc !== 0) throw new LinkError(`registration refused rc=0x${Number(rc).toString(16)}`, { phase: "registration" });
    this.registered = true;
    return r;
  }

  /** Status enquiry, normalised for isTerminalReady(): { resultCode, deviceState, terminalIdentifier, ackOnly } */
  async statusEnquiry() {
    let r;
    try {
      r = await this.run(buildStatusEnquiry(this.o.password), { name: "status", idleTimeoutMs: 3000, postStatusMs: 1500, totalTimeoutMs: 10000 });
    } catch (e) {
      if (e instanceof LinkError && e.phase === "after-ack") return { resultCode: null, deviceState: null, terminalIdentifier: null, ackOnly: true };
      throw e;
    }
    if (r.nak != null) return { resultCode: r.nak, deviceState: null, terminalIdentifier: null, ackOnly: false, nak: true };
    return {
      resultCode: r.completion?.resultCode ?? r.status?.resultCode ?? null,
      deviceState: r.completion?.deviceState ?? r.status?.deviceState ?? null,
      terminalIdentifier: r.completion?.terminalIdentifier ?? r.status?.terminalIdentifier ?? null,
      ackOnly: !r.completion && !r.status
    };
  }

  authorisation(amountMinor, hooks = {}, { transactionTimeoutMs = 120000 } = {}) {
    return this.run(buildAuthorisation(amountMinor, this.o.currencyCode, { receiptParam1F04: this.o.receiptParam1F04 }),
      { name: "authorisation", idleTimeoutMs: transactionTimeoutMs, postStatusMs: 5000, totalTimeoutMs: transactionTimeoutMs + 30000, ...hooks });
  }

  reversal(receiptNumber, hooks = {}, { transactionTimeoutMs = 120000 } = {}) {
    return this.run(buildReversal(this.o.password, receiptNumber),
      { name: "reversal", idleTimeoutMs: transactionTimeoutMs, postStatusMs: 5000, totalTimeoutMs: transactionTimeoutMs + 30000, ...hooks });
  }

  endOfDay(hooks = {}) {
    return this.run(buildEndOfDay(this.o.password), { name: "end-of-day", ackTimeoutMs: 15000, idleTimeoutMs: 60000, postStatusMs: 15000, totalTimeoutMs: 300000, ...hooks });
  }

  repeatReceipt(opts, hooks = {}) {
    return this.run(buildRepeatReceipt(this.o.password, opts), { name: "repeat-receipt", idleTimeoutMs: 8000, postStatusMs: 3000, totalTimeoutMs: 30000, ...hooks });
  }
}
