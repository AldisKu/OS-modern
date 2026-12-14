#!/usr/bin/env node
/**
 * Mock ZVT payment terminal (A960 look-alike) for automated tests.
 *
 * ZVT port (TCP):      --port 4010      the broker connects here like to a real terminal
 * Control API (HTTP):  --ctl  4011      scripts scenarios, triggers events, inspects every frame
 *
 * Test-only tool. Never deployed to production. No real card or money is involved.
 * See README.md for scenarios and the control API.
 */
import net from "node:net";
import http from "node:http";
import { buildFrame, parseFrame, ACK, bcdDecode } from "../../broker/zvt/zvt-codec.js";
import * as G from "./golden.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hexOf = (b) => Buffer.from(b).toString("hex").replace(/(..)/g, "$1 ").trim();

export const DEFAULTS = {
  ackDelayMs: 0,            // delay before the ACK of an authorisation / reversal
  statusAckDelayMs: 0,      // delay before the ACK of a status enquiry (observed 860 ms after an abort)
  cardMode: "auto",         // auto: card appears after cardDelayMs | manual: wait for POST /card/present
  cardDelayMs: 1500,
  processMs: 800,           // "Bitte warten ..." phase after the card
  outcome: "success",       // success | decline | silent (ACK only, then nothing)
  declineRc: 0x05,          // a decline (0x6c and 0xff are aborts in ZVT)
  onAbort: "cancel",        // cancel: clean abort | ignore: abort ACKed but ignored | success: card taps at the same moment, payment succeeds
  abortReplyMs: 400,        // delay between abort ACK and the abort result
  sendFinalCompletion: true,// send the closing 06 0F after a success
  duplicateCompletion: false,
  splitFrames: false,       // write every frame in two TCP chunks
  dropAt: null,             // null | "card-prompt" | "processing" | "after-status-info": destroy the socket there
  busyReply: "nak",         // reply to a command received while an operation is active: nak (84 9c 00)
  registrationStyle: "a960",// a960: ACK + 06 0F | split: ACK + 04 0F + 06 0F (like the user's emulator, finding E3)
  statusStyle: "a960",      // a960: 04 FF + 06 0F with device state | emulator: 04 0F (rc + TID) + 06 0F
  splitGapMs: 50,
  card: { brand: "VISA", last4: "0152" }
};

export function startMock(opts = {}) {
  const o = { port: 4010, ctl: 4011, tid: "69118151", cafe: "MOCK CAFE", ta: 1000, beleg: 100, ...opts };
  const S = {
    startedAt: Date.now(), frames: [], violations: [], conns: new Set(), authSeq: 0,
    registered: false, regConfigByte: null, ta: o.ta, beleg: o.beleg, epoch: 0, txns: [],
    active: null, defaults: structuredClone(DEFAULTS), queue: []
  };

  // ---------------- frame log ----------------
  function describe(dir, f) {
    const k = `${f.cmdClass.toString(16).padStart(2, "0")} ${f.cmdInstr.toString(16).padStart(2, "0")}`;
    const p = f.payload;
    if (dir === "in") {
      if (k === "80 00") return "ack";
      if (k === "06 01") return `authorisation amount=${p[0] === 0x04 ? Number(bcdDecode(p.subarray(1, 7))) : "?"}`;
      if (k === "05 01") return "status-enquiry";
      if (k === "06 b0") return "abort";
      if (k === "06 00") return `registration configByte=0x${(p[3] ?? 0).toString(16)}`;
      if (k === "06 20") return "repeat-receipt";
      if (k === "06 30") return `reversal beleg=${p[3] === 0x87 ? Number(bcdDecode(p.subarray(4, 6))) : "?"}`;
      if (k === "06 50") return "end-of-day";
      return `cmd ${k}`;
    }
    if (k === "80 00") return "ack";
    if (k === "04 ff") { const n = p[7]; return `intermediate "${p.subarray(8, 8 + n).toString("latin1")}"`; }
    if (k === "04 0f") return `status-info rc=0x${p[1].toString(16)}`;
    if (k === "06 0f") return "completion";
    if (k === "06 1e") return `abort-from-pt rc=0x${(p[0] ?? 0).toString(16)}`;
    if (k === "06 d3") return `receipt type=${p[7]}`;
    if (k.startsWith("84")) return "nak";
    return `frame ${k}`;
  }
  function logFrame(dir, f, connId) {
    S.frames.push({ n: S.frames.length, t: Date.now() - S.startedAt, dir, conn: connId,
      cmd: `${f.cmdClass.toString(16).padStart(2, "0")} ${f.cmdInstr.toString(16).padStart(2, "0")}`,
      summary: describe(dir, f), hex: hexOf(f.raw) });
  }
  async function send(sock, buf, sc) {
    if (!sock || sock.destroyed) return false;
    const f = parseFrame(buf);
    logFrame("out", { ...f, raw: buf }, sock._id);
    if (sc?.splitFrames && buf.length > 4) {
      sock.write(buf.subarray(0, 2)); await sleep(5); sock.write(buf.subarray(2));
    } else sock.write(buf);
    await sleep(2);
    return true;
  }

  // ---------------- scenarios ----------------
  function nextScenario() {
    const base = structuredClone(S.defaults);
    const q = S.queue[0];
    if (q) { Object.assign(base, q.overrides); if (--q.count <= 0) S.queue.shift(); }
    return base;
  }

  // ---------------- operation engine (authorisation and reversal share it) ----------------
  function newTxn(amountMinor, sc) {
    const ta = ++S.ta, beleg = ++S.beleg;
    const when = new Date();
    const tx = { ta, beleg, amountMinor, when: when.toISOString(), epoch: S.epoch, reversed: false,
      brand: sc.card.brand, last4: sc.card.last4 };
    const rl = (kind, storno) => G.receiptLines({ kind, amountMinor, ta, beleg, tid: o.tid, when, brand: tx.brand, last4: tx.last4, cafe: o.cafe, storno });
    tx.merchant = rl("merchant", false); tx.customer = rl("customer", false);
    tx.rl = rl;
    S.txns.push(tx);
    return tx;
  }

  async function waitForCard(a, sc) {
    return new Promise((resolve) => {
      let timer = null;
      const onClose = () => a.resolveCard?.({ kind: "dropped" });
      a.resolveCard = (how) => { clearTimeout(timer); a.sock.off("close", onClose); a.resolveCard = null; resolve(how); };
      a.onAbortEvent = () => {
        if (sc.onAbort === "cancel") a.resolveCard?.({ kind: "abort" });
        else if (sc.onAbort === "success") a.resolveCard?.({ kind: "card", outcome: "success", viaAbort: true });
        // "ignore": keep waiting
      };
      a.state = "waiting-card";                       // only now: the abort handler is installed
      if (sc.cardMode === "auto") timer = setTimeout(() => a.resolveCard?.({ kind: "card", outcome: sc.outcome }), sc.cardDelayMs);
      a.sock.once("close", onClose);
      if (a.earlyAbort) a.onAbortEvent();             // abort that arrived right after the 06 01, before the card prompt
    });
  }

  function finish(a, result) {
    a.state = "done"; a.result = result; a.endedAt = Date.now();
    if (S.active === a) { S.last = a; S.active = null; }
  }

  async function sendReceipts(sock, sc, lines) {
    await send(sock, buildFrame(0x06, 0xd3, G.printBlock(0x01, lines.merchant)), sc);
    await send(sock, buildFrame(0x06, 0xd3, G.printBlock(0x02, lines.customer)), sc);
  }

  async function runOperation(sock, kind, params) {
    const sc = nextScenario();
    const a = S.active = { id: ++S.authSeq, kind, amountMinor: params.amountMinor, sock, sc, state: "starting",
      startedAt: Date.now(), abortSeen: false, earlyAbort: false, lateAbort: false, resolveCard: null, onAbortEvent: null, result: null };
    try {
      await sleep(sc.ackDelayMs);
      await send(sock, ACK, sc);
      if (sc.outcome === "silent") { a.state = "silent"; return; }
      await send(sock, buildFrame(0x04, 0xff, G.TEXT.card()), sc);
      if (sc.dropAt === "card-prompt") { a.state = "dropped"; sock.destroy(); return; }
      const how = await waitForCard(a, sc);
      if (how.kind === "dropped") { a.state = "dropped"; return; }
      if (how.kind === "abort") {
        a.state = "aborting";
        await sleep(sc.abortReplyMs);
        await send(sock, buildFrame(0x04, 0x0f, G.statusInfoResult({ tid: o.tid, rc: 0xff })), sc);
        finish(a, "aborted");                         // a terminal is free the moment it sends its final frame
        await send(sock, buildFrame(0x06, 0x1e, Buffer.from([0xff])), sc);
        return;
      }
      a.state = "processing";
      await send(sock, buildFrame(0x04, 0xff, G.TEXT.wait()), sc);
      if (sc.dropAt === "processing") { a.state = "dropped"; sock.destroy(); return; }
      await sleep(sc.processMs);
      const outcome = how.outcome || sc.outcome;
      if (outcome === "decline") {
        await send(sock, buildFrame(0x04, 0x0f, G.statusInfoResult({ tid: o.tid, rc: sc.declineRc })), sc);
        finish(a, "declined");
        await send(sock, buildFrame(0x06, 0x1e, Buffer.from([sc.declineRc])), sc);
        return;
      }
      // success
      let tx, info;
      if (kind === "reversal") {
        tx = params.tx; tx.reversed = true;
        info = G.statusInfoOk({ tid: o.tid, amountMinor: tx.amountMinor, ta: ++S.ta, beleg: ++S.beleg });
      } else {
        tx = newTxn(params.amountMinor, sc);
        info = G.statusInfoOk({ tid: o.tid, amountMinor: tx.amountMinor, ta: tx.ta, beleg: tx.beleg, when: new Date(tx.when) });
      }
      a.txn = tx;
      await send(sock, buildFrame(0x04, 0x0f, info), sc);
      if (sc.dropAt === "after-status-info") { a.state = "dropped"; a.result = "success-dropped"; sock.destroy(); return; }
      await send(sock, buildFrame(0x04, 0xff, G.TEXT.done()), sc);
      const lines = kind === "reversal"
        ? { merchant: tx.rl("merchant", true), customer: tx.rl("customer", true) }
        : { merchant: tx.merchant, customer: tx.customer };
      await sendReceipts(sock, sc, lines);
      const res = "success" + (how.viaAbort ? "-after-abort" : "");
      if (sc.sendFinalCompletion) {
        finish(a, res);
        await send(sock, buildFrame(0x06, 0x0f, Buffer.alloc(0)), sc);
        if (sc.duplicateCompletion) await send(sock, buildFrame(0x06, 0x0f, Buffer.alloc(0)), sc);
      } else finish(a, res);
    } finally {
      if (S.active === a && a.state !== "silent") { a.endedAt = Date.now(); S.last = a; S.active = null; }
    }
  }

  // ---------------- command handlers ----------------
  async function onFrame(sock, f) {
    logFrame("in", f, sock._id);
    const k = `${f.cmdClass.toString(16).padStart(2, "0")}${f.cmdInstr.toString(16).padStart(2, "0")}`;
    if (k === "8000") return; // ACK from the ECR
    const busy = S.active && !["done", "dropped"].includes(S.active.state);
    if (k === "06b0") {
      await send(sock, ACK);
      const a = S.active;
      // an abort that crosses the final frame is legal in ZVT and ignored by the terminal: count it, it is no overlap
      if (!a) { S.lateAborts = (S.lateAborts || 0) + 1; return; }
      a.abortSeen = true;
      if (a.state === "starting") a.earlyAbort = true;
      else if (a.state === "waiting-card") a.onAbortEvent?.();
      else a.lateAbort = true;
      return;
    }
    if (busy) {
      S.violations.push({ t: Date.now() - S.startedAt, what: `command ${k} while ${S.active.kind} ${S.active.state}` });
      await send(sock, Buffer.from([0x84, 0x9c, 0x00]));
      return;
    }
    switch (k) {
      case "0600": // registration
        S.registered = true; S.regConfigByte = f.payload[3] ?? null;
        await send(sock, ACK);
        if (S.defaults.registrationStyle === "split") {            // like the user's emulator: 04 0F, then a separate 06 0F
          await send(sock, buildFrame(0x04, 0x0f, Buffer.concat([Buffer.from([0x27, 0x00, 0x29]), G.tidBcd(o.tid), Buffer.from([0x49, 0x09, 0x78])])));
          await sleep(S.defaults.splitGapMs ?? 50);
        }
        await send(sock, buildFrame(0x06, 0x0f, G.registrationCompletion(o.tid)));
        break;
      case "0501": { // status enquiry
        const sc = S.defaults;
        await sleep(sc.statusAckDelayMs);
        await send(sock, ACK);
        if (sc.statusStyle === "emulator") {                       // 04 0F with result + TID only (no device state), then 06 0F
          await send(sock, buildFrame(0x04, 0x0f, Buffer.concat([Buffer.from([0x27, sc.statusRc ?? 0x00, 0x29]), G.tidBcd(o.tid)])));
          await sleep(sc.splitGapMs ?? 50);
          await send(sock, buildFrame(0x06, 0x0f, Buffer.alloc(0)));
          break;
        }
        await send(sock, buildFrame(0x04, 0xff, G.TEXT.wait(0x1a)));
        await send(sock, buildFrame(0x06, 0x0f, G.statusCompletion(o.tid)));
        break;
      }
      case "0601": { // authorisation
        const p = f.payload;
        const amountMinor = p[0] === 0x04 ? Number(bcdDecode(p.subarray(1, 7))) : 0;
        runOperation(sock, "authorisation", { amountMinor }).catch((e) => console.error("mock op error", e));
        break;
      }
      case "0630": { // reversal by receipt number
        const p = f.payload;
        const beleg = p[3] === 0x87 ? Number(bcdDecode(p.subarray(4, 6))) : -1;
        const tx = S.txns.find((t) => t.beleg === beleg);
        if (!tx || tx.reversed || tx.epoch !== S.epoch) {
          await send(sock, ACK);
          const rc = 0x68;
          await send(sock, buildFrame(0x04, 0x0f, G.statusInfoResult({ tid: o.tid, rc })));
          await send(sock, buildFrame(0x06, 0x1e, Buffer.from([rc])));
        } else {
          runOperation(sock, "reversal", { amountMinor: tx.amountMinor, tx }).catch((e) => console.error("mock op error", e));
        }
        break;
      }
      case "0620": { // repeat receipt: TLV 1f01 type, 1f02 from-TA, 1f03 to-TA (1 byte each, as the broker sends them)
        await send(sock, ACK);
        const p = f.payload, tlv = p.subarray(3 + 2);
        let type = 2, from = null, to = null;
        for (let i = 0; i + 3 < tlv.length; ) {
          if (tlv[i] !== 0x1f) break;
          const tag = tlv[i + 1], len = tlv[i + 2], val = tlv[i + 3];
          if (tag === 0x01) type = val; if (tag === 0x02) from = val; if (tag === 0x03) to = val;
          i += 3 + len;
        }
        const hit = S.txns.filter((t) => from === null || ((t.ta & 0xff) === from && (to === null || (t.ta & 0xff) <= to)));
        for (const t of hit) await send(sock, buildFrame(0x06, 0xd3, G.printBlock(type === 3 ? 0x02 : 0x01, type === 3 ? t.customer : t.merchant)));
        await send(sock, buildFrame(0x06, 0x0f, Buffer.alloc(0)));
        break;
      }
      case "0650": { // end of day
        await send(sock, ACK);
        await send(sock, buildFrame(0x04, 0xff, G.TEXT.wait()));
        await sleep(300);
        const total = S.txns.filter((t) => t.epoch === S.epoch && !t.reversed).reduce((s, t) => s + t.amountMinor, 0);
        S.epoch++;
        await send(sock, buildFrame(0x04, 0x0f, G.statusInfoResult({ tid: o.tid, rc: 0x00 })));
        await send(sock, buildFrame(0x06, 0xd3, G.printBlock(0x01, [G.receiptLines({ kind: "merchant", amountMinor: total, ta: S.ta, beleg: S.beleg, tid: o.tid, cafe: o.cafe })[0], "KASSENSCHNITT", `Summe ${(total / 100).toFixed(2)} EUR`])));
        await send(sock, buildFrame(0x06, 0x0f, Buffer.alloc(0)));
        break;
      }
      case "0602": case "0603":
        await send(sock, ACK); await send(sock, buildFrame(0x06, 0x0f, Buffer.alloc(0))); break;
      default:
        await send(sock, Buffer.from([0x84, 0x83, 0x00]));
    }
  }

  // ---------------- TCP server ----------------
  let connSeq = 0;
  const zvt = net.createServer((sock) => {
    sock._id = ++connSeq; S.conns.add(sock);
    let buf = Buffer.alloc(0);
    let chain = Promise.resolve();
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const f = parseFrame(buf);
        if (!f) break;
        const raw = buf.subarray(0, f.totalLength);
        buf = buf.subarray(f.totalLength);
        const fr = { ...f, raw };
        chain = chain.then(() => onFrame(sock, fr)).catch((e) => console.error("mock frame error", e));
      }
    });
    sock.on("close", () => S.conns.delete(sock));
    sock.on("error", () => {});
  });

  // ---------------- control API ----------------
  const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  const ctl = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let b = {}; try { b = body ? JSON.parse(body) : {}; } catch { return json(res, 400, { error: "bad json" }); }
      const m = `${req.method} ${url.pathname}`;
      if (m === "GET /state") return json(res, 200, {
        registered: S.registered, regConfigByte: S.regConfigByte, tid: o.tid, epoch: S.epoch, connections: S.conns.size,
        active: S.active && { id: S.active.id, kind: S.active.kind, state: S.active.state, amountMinor: S.active.amountMinor, abortSeen: S.active.abortSeen },
        last: S.last && { id: S.last.id, kind: S.last.kind, state: S.last.state, result: S.last.result, abortSeen: S.last.abortSeen, lateAbort: S.last.lateAbort, amountMinor: S.last.amountMinor },
        violations: S.violations, queued: S.queue.length, defaults: S.defaults, frames: S.frames.length });
      if (m === "GET /frames") {
        const since = Number(url.searchParams.get("since") || 0);
        return json(res, 200, S.frames.filter((f) => f.n >= since));
      }
      if (m === "GET /transactions") return json(res, 200, S.txns.map(({ rl, merchant, customer, ...t }) => t));
      if (m === "POST /scenario") { const { count = 1, ...overrides } = b; S.queue.push({ count, overrides }); return json(res, 200, { queued: S.queue.length }); }
      if (m === "POST /defaults") { Object.assign(S.defaults, b); return json(res, 200, S.defaults); }
      if (m === "POST /card/present") {
        const a = S.active;
        if (!a || !a.resolveCard) return json(res, 409, { error: "no operation waiting for a card" });
        a.resolveCard({ kind: "card", outcome: b.outcome || a.sc.outcome });
        return json(res, 200, { ok: true });
      }
      if (m === "POST /fault/disconnect") { for (const s of S.conns) s.destroy(); return json(res, 200, { dropped: true }); }
      if (m === "POST /reset") {
        S.frames.length = 0; S.violations.length = 0; S.queue.length = 0; S.defaults = structuredClone(DEFAULTS); S.last = null;
        if (b.hard) { S.txns.length = 0; S.epoch = 0; S.ta = o.ta; S.beleg = o.beleg; S.registered = false; for (const s of S.conns) s.destroy(); }
        return json(res, 200, { ok: true });
      }
      json(res, 404, { error: "not found" });
    });
  });

  return new Promise((resolve) => {
    zvt.listen(o.port, "0.0.0.0", () => ctl.listen(o.ctl, "0.0.0.0", () => resolve({
      port: zvt.address().port, ctl: ctl.address().port, state: S, opts: o,
      close: async () => { for (const s of S.conns) s.destroy(); await new Promise((r) => zvt.close(r)); await new Promise((r) => ctl.close(r)); }
    })));
  });
}

// run as a program
if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2), opt = {};
  for (let i = 0; i < a.length; i += 2) opt[a[i].replace(/^--/, "")] = isNaN(a[i + 1]) ? a[i + 1] : Number(a[i + 1]);
  startMock({ port: opt.port ?? 4010, ctl: opt.ctl ?? 4011, tid: String(opt.tid ?? "69118151"), cafe: opt.cafe ?? "MOCK CAFE" })
    .then((m) => console.log(`zvt-mock listening: zvt=${m.port} control=${m.ctl} tid=${m.opts.tid}`));
}
