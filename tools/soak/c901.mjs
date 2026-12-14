/**
 * C-901 soak run (TEST TOOL): randomized card payments against the REAL broker (engine v2) + ZVT mock + API stub, with
 * fault injection (declines, cancels, cancels racing a success, ignored aborts, socket drops, lost/refused/slow bookings,
 * duplicate commands, broker SIGKILL + restart). Every case is driven to its end like a cashier would (close, resolve by
 * the terminal's truth, retry a booking). At the end the journal must match the terminal and the legacy stub exactly.
 *
 *   N=300 SEED=42 node tools/soak/c901.mjs        (on .117; prints a summary, exit code 1 on any violation)
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { startMock } from "../zvt-mock/server.mjs";
import { startApiStub } from "../api-stub/server.mjs";
import { startBroker } from "../harness/broker-runner.mjs";
import { Journal } from "../../broker/zvt2/journal.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcBroker = path.resolve(here, "../../broker");
const N = Number(process.env.N || 200);
let seed = Number(process.env.SEED || Date.now() % 100000);
const SEED0 = seed;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (w) => { let x = rnd() * w.reduce((s, [, p]) => s + p, 0); for (const [v, p] of w) { if ((x -= p) <= 0) return v; } return w[0][0]; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TID = "69118151";
const SESSION = "POSTESTSESS=sess-soak";

const mock = await startMock({ port: 0, ctl: 0, tid: TID });
Object.assign(mock.state.defaults, { cardDelayMs: 60, processMs: 40, abortReplyMs: 60 });
const stub = await startApiStub();
stub.state.sessions.add(SESSION);
let broker = await startBroker({ srcBroker, name: "soak-" + Date.now(), terminals: [{ id: "terminal-1", mockPort: mock.port, tid: TID }],
  zvt: { engine: "v2", legacyApiUrl: stub.url, pollIntervalSeconds: 3600, bookingTimeoutSeconds: 2, bookingInflightSeconds: 4, retryReservationSeconds: 30 } });
let pos;

async function announce() {
  await fetch(`http://127.0.0.1:${broker.port}/session`, { method: "POST", headers: { "Content-Type": "application/json", "X-Broker-Token": "test" },
    body: JSON.stringify({ event: "SESSION", deviceId: "POS-SOAK", userId: "8", sessionName: "POSTESTSESS", sessionId: "sess-soak" }) });
}
async function connect() {
  pos = await broker.connectPos({ deviceId: "POS-SOAK" });
  await pos.waitFor((m) => m.type === "PAY_ACTIVE", 10000);
  await announce();
}
async function restart() {
  try { pos.close(); } catch (_) {}
  const { runDir, port } = broker;
  await broker.stop({ keep: true, signal: "SIGKILL" });
  broker = await startBroker({ srcBroker, reuseRunDir: runDir, port });
  await connect();
}
async function status(paymentId) {
  for (let i = 0; i < 3; i++) {
    const t = Date.now();
    try {
      pos.send({ type: "PAY_STATUS_GET", paymentId });
      return (await pos.waitFor((m) => m.type === "PAY_STATUS" && m.ts >= t && m.payment?.paymentId === paymentId, 3000)).msg.payment;
    } catch (_) { await sleep(200); }
  }
  return null;
}
async function until(paymentId, pred, ms = 40000) {
  const t0 = Date.now();
  for (;;) {
    const s = await status(paymentId);
    if (s && pred(s)) return s;
    if (Date.now() - t0 > ms) throw new Error(`payment ${paymentId}: timeout, last ${JSON.stringify(s && { state: s.state, b: s.booking.state, a: s.attempts.map((a) => a.state) })}`);
    await sleep(120);
  }
}
async function terminalReady(ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const t = Date.now();
    pos.send({ type: "REQUEST_TERMINALS" });
    const e = await pos.waitFor((m) => m.type === "TERMINAL_LIST" && m.ts >= t, 2000).catch(() => null);
    const v = e?.msg.terminals?.[0]?.v2;
    if (v?.available) return true;
    await sleep(150);
  }
  return false;
}
const reply = (commandId, ms = 8000) => pos.waitFor((m) => m.commandId === commandId, ms).then((e) => e.msg).catch(() => null);

const stats = {}; const bump = (k) => { stats[k] = (stats[k] || 0) + 1; };
const violations = [];
const cases = [];

await connect();
for (let i = 0; i < N; i++) {
  if (!(await terminalReady())) { violations.push(`iter ${i}: terminal not available`); break; }
  const kind = pick([["success", 40], ["decline", 10], ["cancel", 10], ["cancel-races-success", 6], ["abort-ignored", 6],
    ["drop-card", 5], ["drop-processing", 6], ["drop-after-result", 6], ["duplicate", 6], ["retry-then-success", 5]]);
  const bookMode = pick([["ok", 80], ["error", 5], ["lostBooked", 5], ["lostNotBooked", 5], ["slow", 5]]);
  const crash = rnd() < 0.05;
  bump(kind); bump("book:" + bookMode); if (crash) bump("crash");
  stub.state.payMode = bookMode; stub.state.slowMs = 2500;
  const ov = {};
  if (kind === "decline" || kind === "retry-then-success") ov.outcome = "decline";
  if (kind === "cancel") Object.assign(ov, { cardMode: "manual", onAbort: "cancel" });
  if (kind === "cancel-races-success") Object.assign(ov, { cardMode: "manual", onAbort: "success" });
  if (kind === "abort-ignored") Object.assign(ov, { cardMode: "manual", onAbort: "ignore" });
  if (kind === "drop-card") ov.dropAt = "card-prompt";
  if (kind === "drop-processing") ov.dropAt = "processing";
  if (kind === "drop-after-result") ov.dropAt = "after-status-info";
  mock.state.queue.length = 0;
  mock.state.queue.push({ count: 1, overrides: ov });
  const bill = 100 + Math.floor(rnd() * 9000);
  const amount = bill + (rnd() < 0.3 ? Math.floor(rnd() * 500) : 0);
  const req = { type: "PAY_REQUEST", commandId: randomUUID(), paymentId: randomUUID(), terminalId: "terminal-1",
    queueIds: [`q${i}a`, `q${i}b`], tableId: i % 20, billTotalMinor: bill, amountMinor: amount, paymentMethod: 3 };
  const c = { i, kind, bookMode, crash, paymentId: req.paymentId, queueIds: req.queueIds, txBefore: mock.state.txns.length };
  cases.push(c);
  try {
    pos.send(req);
    if (kind === "duplicate") { pos.send(req); await sleep(5); pos.send(req); }
    const acc = await reply(req.commandId);
    if (!acc || acc.type !== "PAY_ACCEPTED") { violations.push(`iter ${i}: not accepted ${JSON.stringify(acc && { type: acc.type, code: acc.code })}`); continue; }
    // lost / slow bookings are transient: after the first faulty legacy call the legacy behaves again ("error" stays until the cashier retries)
    if (["lostBooked", "lostNotBooked", "slow"].includes(bookMode)) {
      const n0 = stub.state.calls.filter((x) => x.cmd === "paydesk_pay").length;
      (async () => { for (let k = 0; k < 400; k++) { if (stub.state.calls.filter((x) => x.cmd === "paydesk_pay").length > n0) { await sleep(20); stub.state.payMode = "ok"; return; } await sleep(50); } })();
    }
    if (kind === "cancel" || kind === "cancel-races-success" || kind === "abort-ignored") {
      const t0 = Date.now();
      while (!(mock.state.active?.state === "waiting-card") && Date.now() - t0 < 5000) await sleep(10);
      await sleep(Math.floor(rnd() * 150));
      pos.send({ type: "PAY_CANCEL", commandId: randomUUID(), paymentId: req.paymentId });
      if (kind === "abort-ignored") { await sleep(300 + Math.floor(rnd() * 300)); mock.state.active?.resolveCard?.({ kind: "card", outcome: "success" }); }
    }
    if (crash) { await sleep(Math.floor(rnd() * 1200)); await restart(); }
    let s = await until(req.paymentId, (p) => ["PAID", "RETRY", "UNRESOLVED", "CLOSED"].includes(p.state));
    c.charged = () => mock.state.txns.length > c.txBefore;
    if (s.state === "UNRESOLVED") {
      bump("unresolved");
      const a = s.attempts.find((x) => x.state === "UNKNOWN");
      const charged = mock.state.txns.length > c.txBefore;
      const m = { type: "RESOLVE_ATTEMPT", commandId: randomUUID(), attemptId: a.attemptId, decision: charged ? "PAID" : "NOT_PERFORMED", evidence: { soak: "mock txns", charged } };
      pos.send(m);
      await reply(m.commandId);
      s = await until(req.paymentId, (p) => ["PAID", "RETRY"].includes(p.state));
    }
    if (s.state === "RETRY" && kind === "retry-then-success" && mock.state.txns.length === c.txBefore) {
      await terminalReady();
      const again = { ...req, commandId: randomUUID(), amountMinor: amount + 100 };
      pos.send(again);
      await reply(again.commandId);
      s = await until(req.paymentId, (p) => ["PAID", "RETRY", "UNRESOLVED"].includes(p.state) && p.attempts.length === 2);
      if (s.state === "UNRESOLVED") {
        const a = s.attempts.find((x) => x.state === "UNKNOWN");
        const m = { type: "RESOLVE_ATTEMPT", commandId: randomUUID(), attemptId: a.attemptId, decision: mock.state.txns.length > c.txBefore ? "PAID" : "NOT_PERFORMED", evidence: { soak: 1 } };
        pos.send(m); await reply(m.commandId);
        s = await until(req.paymentId, (p) => ["PAID", "RETRY"].includes(p.state));
      }
    }
    if (s.state === "RETRY") {
      const m = { type: "PAY_CLOSE", commandId: randomUUID(), paymentId: req.paymentId };
      pos.send(m); await reply(m.commandId);
      s = await until(req.paymentId, (p) => p.state === "CLOSED");
    }
    if (s.state === "PAID") {
      // booking: drive to BOOKED (a refused booking is retried by the "cashier" once the legacy accepts again)
      s = await until(req.paymentId, (p) => ["BOOKED", "BOOKING_FAILED"].includes(p.booking.state), 40000);
      if (s.booking.state === "BOOKING_FAILED") {
        bump("bookingFailed");
        stub.state.payMode = "ok";
        const m = { type: "RESOLVE_BOOKING", commandId: randomUUID(), paymentId: req.paymentId, decision: "RETRY", evidence: { note: "soak retry" } };
        pos.send(m); await reply(m.commandId);
        s = await until(req.paymentId, (p) => p.booking.state === "BOOKED", 40000);
      }
    }
    c.final = { state: s.state, booking: s.booking.state, attempts: s.attempts.map((a) => a.state) };
  } catch (e) {
    violations.push(`iter ${i} (${kind}/${bookMode}${crash ? "/crash" : ""}): ${e.message}`);
    // leave the terminal usable for the next case
    try { const s = await status(req.paymentId); if (s?.state === "RETRY") pos.send({ type: "PAY_CLOSE", commandId: randomUUID(), paymentId: req.paymentId }); } catch (_) {}
  }
  if ((i + 1) % 25 === 0) console.log(`${i + 1}/${N} cases, ${violations.length} violations, mock charges ${mock.state.txns.length}`);
}

// ------------------------------------------------------------------ final checks
const { runDir } = broker;
await broker.stop({ keep: true });
const j = new Journal(path.join(runDir, "broker", "payments-v2.sqlite"));
const integrity = j.db.pragma("integrity_check", { simple: true });
const inv = j.checkInvariants();
const successAttempts = j.db.prepare("SELECT COUNT(*) n FROM attempts WHERE state='SUCCESS'").get().n;
const unknownLeft = j.db.prepare("SELECT COUNT(*) n FROM attempts WHERE state='UNKNOWN'").get().n;
const paid = j.db.prepare("SELECT p.payment_id, p.queue_ids, b.state bs, b.bill_id FROM payments p JOIN bookings b USING(payment_id) WHERE p.state='PAID'").all();
j.close();
if (integrity !== "ok") violations.push("integrity_check: " + integrity);
for (const v of inv) violations.push("invariant: " + v);
const charges = mock.state.txns.filter((t) => !t.storno).length;
if (successAttempts !== charges) violations.push(`journal SUCCESS attempts ${successAttempts} != terminal charges ${charges}`);
if (unknownLeft) violations.push(`${unknownLeft} UNKNOWN attempts left`);
for (const p of paid) {
  const q = JSON.parse(p.queue_ids);
  const bills = new Set(q.map((x) => stub.state.bills.get(String(x))));
  if (p.bs !== "BOOKED") violations.push(`payment ${p.payment_id}: booking ${p.bs}`);
  if (bills.size !== 1 || bills.has(undefined)) violations.push(`payment ${p.payment_id}: legacy bills ${[...bills].join(",")}`);
  else if (String([...bills][0]) !== String(p.bill_id)) violations.push(`payment ${p.payment_id}: journal bill ${p.bill_id} != legacy ${[...bills][0]}`);
}
const payCalls = stub.state.calls.filter((c) => c.cmd === "paydesk_pay");
const billsPerSet = new Map();
for (const [q, b] of stub.state.bills) { const k = q.replace(/[ab]$/, ""); if (!billsPerSet.has(k)) billsPerSet.set(k, new Set()); billsPerSet.get(k).add(b); }
for (const [k, s] of billsPerSet) if (s.size > 1) violations.push(`bill set ${k}: booked ${s.size} times (${[...s].join(",")})`);
console.log(JSON.stringify({ seed: SEED0, cases: N, stats, charges, successAttempts, paid: paid.length, payCalls: payCalls.length, violations: violations.length }, null, 1));
for (const v of violations.slice(0, 30)) console.log("VIOLATION", v);
if (!process.env.KEEP_RUN && violations.length === 0) (await import("node:fs")).rmSync(runDir, { recursive: true, force: true });
else console.log("run dir kept:", runDir);
await mock.close(); await stub.close();
process.exit(violations.length ? 1 : 0);
