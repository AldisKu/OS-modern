// S8 Storno tests: real broker (engine v2) + mock terminal (06 30 by receipt number) + API stub for the booking.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { startMock } from "../../../tools/zvt-mock/server.mjs";
import { startApiStub } from "../../../tools/api-stub/server.mjs";
import { startBroker } from "../../../tools/harness/broker-runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const TID = "69118151";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let mock, stub, broker, pos;

async function up() {
  mock = await startMock({ port: 0, ctl: 0, tid: TID });
  Object.assign(mock.state.defaults, { cardDelayMs: 120, processMs: 80, abortReplyMs: 80 });
  stub = await startApiStub();
  stub.state.sessions.add("POSTESTSESS=sess-rev-1");
  broker = await startBroker({ srcBroker: path.resolve(here, "../.."), name: "rev-" + Date.now() + "-" + Math.floor(Math.random() * 1e4),
    terminals: [{ id: "terminal-1", mockPort: mock.port, tid: TID }], zvt: { engine: "v2", legacyApiUrl: stub.url, pollIntervalSeconds: 3600 } });
  await fetch(`http://127.0.0.1:${broker.port}/session`, { method: "POST", headers: { "Content-Type": "application/json", "X-Broker-Token": "test" },
    body: JSON.stringify({ event: "SESSION", deviceId: "POS-R1", userId: "8", sessionName: "POSTESTSESS", sessionId: "sess-rev-1" }) });
  pos = await broker.connectPos({ deviceId: "POS-R1" });
  await pos.waitFor((m) => m.type === "PAY_ACTIVE", 8000);
  for (let i = 0; i < 60; i++) {
    pos.send({ type: "REQUEST_TERMINALS" });
    const e = await pos.waitFor((m) => m.type === "TERMINAL_LIST" && m.ts > Date.now() - 400, 2000).catch(() => null);
    if (e?.msg.terminals?.[0]?.v2?.state === "READY") return;
    await sleep(150);
  }
  throw new Error("terminal not ready");
}
async function down() { await broker?.stop(); await mock?.close(); await stub?.close(); }
test.afterEach(down);

async function paidReceipt(amount = 4200) {
  const r = { type: "PAY_REQUEST", commandId: randomUUID(), paymentId: randomUUID(), terminalId: "terminal-1", queueIds: [String(Math.floor(Math.random() * 1e9))],
    tableId: 3, billTotalMinor: amount, amountMinor: amount, paymentMethod: 3 };
  pos.send(r);
  await pos.waitFor((m) => m.type === "PAY_STATE" && m.payment.paymentId === r.paymentId && m.payment.booking.state === "BOOKED", 10000);
  const list = await receipts();
  const entry = list.find((x) => x.amountMinor === amount && x.type === "MERCHANT_PAYMENT");
  return { paymentId: r.paymentId, entry };
}
async function receipts() {
  const t = Date.now();
  pos.send({ type: "LIST_CARD_RECEIPTS" });
  return (await pos.waitFor((m) => m.type === "CARD_RECEIPT_LIST" && m.ts >= t)).msg.receipts;
}
function reverse(entryId) { const c = { type: "PAY_REVERSE", commandId: randomUUID(), receiptEntryId: entryId }; pos.send(c); return c; }
const revFinal = (id, states, ms = 10000) => pos.waitFor((m) => m.type === "REVERSAL_STATE" && m.reversal.reversalId === id && states.includes(m.reversal.state), ms);
async function waitMock(pred, ms = 5000) { const t0 = Date.now(); while (!pred(mock.state)) { if (Date.now() - t0 > ms) throw new Error("mock wait"); await sleep(10); } }

test("C-800 Storno of a receipt: same terminal, receipt number, payment REVERSED, bill and booking untouched", async () => {
  await up();
  const { paymentId, entry } = await paidReceipt(4200);
  assert.equal(entry.reversible, true);
  const c = reverse(entry.id);
  const acc = await pos.waitFor((m) => m.commandId === c.commandId);
  assert.equal(acc.msg.type, "PAY_REVERSE_ACCEPTED");
  await revFinal(acc.msg.reversal.reversalId, ["SUCCESS"]);
  const rin = mock.state.frames.find((f) => f.dir === "in" && f.summary.startsWith("reversal"));
  assert.equal(rin.summary, `reversal beleg=${Number(entry.receiptNumber)}`, "06 30 with the receipt number of this receipt");
  assert.equal(mock.state.txns.find((t) => t.amountMinor === 4200).reversed, true);
  const ps = await pos.waitFor((m) => m.type === "PAY_STATE" && m.payment.paymentId === paymentId && m.payment.state === "REVERSED");
  assert.equal(ps.msg.payment.booking.state, "BOOKED", "booking state untouched");
  assert.equal(stub.state.calls.filter((x) => x.cmd !== "session").every((x) => x.cmd === "paydesk_pay"), true, "no legacy call for the Storno");
  const list = await receipts();
  const orig = list.find((x) => x.id === entry.id);
  assert.equal(orig.reversal.state, "SUCCESS"); assert.equal(orig.reversible, false);
  assert.ok(list.some((x) => x.type === "REVERSAL" && x.reversalOf === entry.id), "Storno receipt stored and linked");
});

test("C-801 a receipt can only be reversed once", async () => {
  await up();
  const { entry } = await paidReceipt(1500);
  const c1 = reverse(entry.id);
  const a1 = await pos.waitFor((m) => m.commandId === c1.commandId);
  await revFinal(a1.msg.reversal.reversalId, ["SUCCESS"]);
  const c2 = reverse(entry.id);
  const a2 = await pos.waitFor((m) => m.commandId === c2.commandId);
  assert.equal(a2.msg.code, "REVERSAL_EXISTS");
  assert.equal(mock.state.frames.filter((f) => f.dir === "in" && f.summary.startsWith("reversal")).length, 1);
});

test("C-802 terminal refuses (after its end of day): DECLINED, nothing else happens, may be tried again", async () => {
  await up();
  const { entry } = await paidReceipt(2300);
  mock.state.epoch++;                                                      // the terminal settled the day: no longer reversible
  const c = reverse(entry.id);
  const a = await pos.waitFor((m) => m.commandId === c.commandId);
  const d = await revFinal(a.msg.reversal.reversalId, ["DECLINED"]);
  assert.equal(d.msg.reversal.resultCode, 0x68);
  const list = await receipts();
  assert.equal(list.find((x) => x.id === entry.id).reversible, true);
});

test("C-803 cancel while the terminal waits for the card: CANCELLED, payment stays PAID", async () => {
  await up();
  const { paymentId, entry } = await paidReceipt(3100);
  mock.state.defaults.cardMode = "manual";
  const c = reverse(entry.id);
  const a = await pos.waitFor((m) => m.commandId === c.commandId);
  await waitMock((s) => s.active?.kind === "reversal" && s.active?.state === "waiting-card");
  const cc = { type: "PAY_REVERSE_CANCEL", commandId: randomUUID(), reversalId: a.msg.reversal.reversalId };
  pos.send(cc);
  assert.equal((await pos.waitFor((m) => m.commandId === cc.commandId)).msg.how, "abort-sent");
  await revFinal(a.msg.reversal.reversalId, ["CANCELLED"]);
  pos.send({ type: "PAY_STATUS_GET", paymentId });
  assert.equal((await pos.waitFor((m) => m.type === "PAY_STATUS")).msg.payment.state, "PAID");
});

test("C-804 unknown Storno blocks the terminal and the card end-of-day until a cashier resolves it", async () => {
  await up();
  const { entry } = await paidReceipt(2700);
  mock.state.queue.push({ count: 1, overrides: { dropAt: "processing" } });
  const c = reverse(entry.id);
  const a = await pos.waitFor((m) => m.commandId === c.commandId);
  const rid = a.msg.reversal.reversalId;
  await revFinal(rid, ["UNKNOWN"]);
  const t0 = Date.now();
  pos.send({ type: "TERMINAL_EOD", terminalId: "terminal-1" });
  const eod = await pos.waitFor((m) => m.type === "EOD_RESULT" && m.ts >= t0);
  assert.equal(eod.msg.status, "BLOCKED");
  const pr = { type: "PAY_REQUEST", commandId: randomUUID(), paymentId: randomUUID(), terminalId: "terminal-1", queueIds: ["x1"], billTotalMinor: 100, amountMinor: 100, paymentMethod: 3 };
  pos.send(pr);
  assert.equal((await pos.waitFor((m) => m.commandId === pr.commandId)).msg.code, "TERMINAL_RECOVERING");
  const res = { type: "RESOLVE_REVERSAL", commandId: randomUUID(), reversalId: rid, decision: "NOT_PERFORMED", evidence: { terminalJournalChecked: true } };
  pos.send(res);
  assert.equal((await pos.waitFor((m) => m.commandId === res.commandId)).msg.state, "CANCELLED");
  await sleep(1500);                                                       // controller re-synchronises
  const t1 = Date.now();
  pos.send({ type: "TERMINAL_EOD", terminalId: "terminal-1" });
  const eod2 = await pos.waitFor((m) => m.type === "EOD_RESULT" && m.ts >= t1, 15000);
  assert.equal(eod2.msg.status, "SUCCESS", JSON.stringify(eod2.msg).slice(0, 200));
});

test("C-805 successful Storno appears as follow-up until a cashier acknowledges it (does not block end-of-day)", async () => {
  await up();
  const { entry } = await paidReceipt(1900);
  const c = reverse(entry.id);
  const a = await pos.waitFor((m) => m.commandId === c.commandId);
  const rid = a.msg.reversal.reversalId;
  await revFinal(rid, ["SUCCESS"]);
  pos.send({ type: "UNRESOLVED_LIST" });
  const u = await pos.waitFor((m) => m.type === "UNRESOLVED" && (m.reversals || []).some((x) => x.reversal_id === rid));
  assert.ok(u);
  const ack = { type: "REVERSAL_ACK", commandId: randomUUID(), reversalId: rid };
  pos.send(ack);
  assert.equal((await pos.waitFor((m) => m.commandId === ack.commandId)).msg.acknowledged, true);
  const t = Date.now();
  pos.send({ type: "UNRESOLVED_LIST" });
  const u2 = await pos.waitFor((m) => m.type === "UNRESOLVED" && m.ts >= t);
  assert.equal((u2.msg.reversals || []).some((x) => x.reversal_id === rid), false);
});
