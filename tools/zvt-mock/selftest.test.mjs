/**
 * C-001: the mock terminal behaves as specified. Drives it with the broker's REAL ZvtSession
 * (so the mock is checked against the code that will later talk to a terminal) and with raw frames
 * for commands the broker does not implement yet (reversal).
 * Run:  node --test tools/zvt-mock/
 */
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { startMock } from "./server.mjs";
import { ZvtSession } from "../../broker/zvt/zvt-session.js";
import { buildFrame, parseFrame, ACK, bcdEncode, buildRepeatReceipt, buildEndOfDay } from "../../broker/zvt/zvt-codec.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let mock, base;
const api = async (path, method = "GET", body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};
const sessionFor = () => new ZvtSession("127.0.0.1", mock.port, { password: "000000", responseTimeout: 2000, transactionTimeout: 20000 });
async function waitState(pred, ms = 3000) {
  const t0 = Date.now();
  for (;;) { const s = await api("/state"); if (pred(s)) return s; if (Date.now() - t0 > ms) throw new Error("state timeout: " + JSON.stringify(s.active)); await sleep(25); }
}
/** send raw frames, collect everything the mock answers until `done(frames)` or timeout */
function raw(frames, done, ms = 4000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(mock.port, "127.0.0.1");
    let buf = Buffer.alloc(0); const got = [];
    const t = setTimeout(() => { sock.destroy(); resolve(got); }, ms);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (let f; (f = parseFrame(buf)); ) {
        buf = buf.subarray(f.totalLength); got.push(f);
        if (!(f.cmdClass === 0x80)) sock.write(ACK);
        if (done(got)) { clearTimeout(t); sock.destroy(); resolve(got); }
      }
    });
    sock.on("error", reject);
    sock.on("connect", () => { for (const f of frames) sock.write(f); });
  });
}
const key = (f) => `${f.cmdClass.toString(16).padStart(2, "0")} ${f.cmdInstr.toString(16).padStart(2, "0")}`;

test.before(async () => { mock = await startMock({ port: 0, ctl: 0 }); base = `http://127.0.0.1:${mock.ctl}`; });
test.after(async () => { await mock.close(); });
test.beforeEach(async () => { await api("/reset", "POST", { hard: true }); });

test("registration and status enquiry like the real A960", async () => {
  const s = sessionFor();
  await s.connect();
  await s.registration();
  const st = await s.statusEnquiry();
  assert.equal(st.ackOnly, undefined, "completion must arrive (not ACK-only)");
  assert.equal(st.deviceState, 0x00);
  const state = await api("/state");
  assert.equal(state.registered, true);
  assert.equal(state.regConfigByte, 0x9a);
  s.disconnect();
});

test("authorisation success delivers status info and both receipts", async () => {
  const s = sessionFor(); const prints = [];
  const res = await s.authorisation(5070, { onPrint: (p) => prints.push(p) });
  assert.equal(res.success, true);
  assert.equal(res.resultCode, 0x00);
  assert.deepEqual(prints.map((p) => p.receiptType).sort(), [1, 2]);
  assert.ok(prints.every((p) => p.lines.length > 5));
  assert.ok(prints[0].lines.join("\n").includes("50,70"), "receipt carries the amount");
  const tx = await api("/transactions");
  assert.equal(tx.length, 1); assert.equal(tx[0].amountMinor, 5070);
  s.disconnect();
});

test("decline gives a failed result without a transaction", async () => {
  await api("/scenario", "POST", { outcome: "decline" });
  const s = sessionFor();
  const res = await s.authorisation(1000);
  assert.equal(res.success, false);
  assert.equal((await api("/transactions")).length, 0);
  s.disconnect();
});

test("clean abort while the card is awaited", async () => {
  await api("/scenario", "POST", { cardMode: "manual" });
  const s = sessionFor();
  const p = s.authorisation(5070);
  await waitState((st) => st.active?.state === "waiting-card");
  await s.abort();
  const res = await p;
  assert.equal(res.success, false);
  const st = await api("/state");
  assert.equal(st.last.result, "aborted"); assert.equal(st.last.abortSeen, true);
  assert.equal((await api("/transactions")).length, 0);
  s.disconnect();
});

test("success after abort: the card taps at the same moment", async () => {
  await api("/scenario", "POST", { cardMode: "manual", onAbort: "success" });
  const s = sessionFor();
  const p = s.authorisation(5500);
  await waitState((st) => st.active?.state === "waiting-card");
  await s.abort();
  const res = await p;
  assert.equal(res.success, true, "payment succeeds although abort was sent");
  const st = await waitState((x) => x.last?.result);
  assert.equal(st.last.result, "success-after-abort");
  assert.equal((await api("/transactions"))[0].amountMinor, 5500);
  s.disconnect();
});

test("abort ignored by the terminal: payment continues until the card is presented", async () => {
  await api("/scenario", "POST", { cardMode: "manual", onAbort: "ignore" });
  const s = sessionFor();
  const p = s.authorisation(2000);
  await waitState((st) => st.active?.state === "waiting-card");
  await s.abort();
  await sleep(150);
  assert.equal((await api("/state")).active.state, "waiting-card");
  await api("/card/present", "POST", {});
  assert.equal((await p).success, true);
  s.disconnect();
});

test("a command during an active operation is recorded as protocol violation", async () => {
  await api("/scenario", "POST", { cardMode: "manual" });
  const s = sessionFor();
  const p = s.authorisation(1500);
  await waitState((st) => st.active?.state === "waiting-card");
  const frames = await raw([buildFrame(0x05, 0x01, Buffer.from([0, 0, 0, 0x03, 0x06]))], (g) => g.some((f) => f.cmdClass === 0x84));
  assert.ok(frames.some((f) => f.cmdClass === 0x84), "terminal answers busy (84 9c)");
  const st = await api("/state");
  assert.equal(st.violations.length, 1);
  assert.match(st.violations[0].what, /0501 while authorisation/);
  await api("/card/present", "POST", {});
  assert.equal((await p).success, true, "the first operation is unharmed");
  s.disconnect();
});

test("connection drop during processing", async () => {
  await api("/scenario", "POST", { dropAt: "processing" });
  const s = sessionFor();
  await assert.rejects(() => s.authorisation(1000));
  assert.equal((await api("/state")).last.state, "dropped");
});

test("split frames and a duplicate completion are sent as scripted", async () => {
  await api("/scenario", "POST", { splitFrames: true, duplicateCompletion: true });
  const s = sessionFor();
  const res = await s.authorisation(900);
  assert.equal(res.success, true);
  await sleep(100);
  const completions = (await api("/frames")).filter((f) => f.dir === "out" && f.summary === "completion");
  assert.equal(completions.length, 2);
  s.disconnect();
});

test("reversal by receipt number: success, then refused, then refused after end of day", async () => {
  const s = sessionFor(); await s.authorisation(4200); s.disconnect();
  const tx = (await api("/transactions"))[0];
  const rev = (beleg) => buildFrame(0x06, 0x30, Buffer.concat([Buffer.from([0, 0, 0, 0x87]), bcdEncode(String(beleg).padStart(4, "0"))]));
  // success (card must be presented: mock auto-presents after cardDelayMs)
  await api("/defaults", "POST", { cardDelayMs: 100, processMs: 50 });
  let g = await raw([rev(tx.beleg)], (x) => x.some((f) => key(f) === "06 0f"));
  const info = g.find((f) => key(f) === "04 0f");
  assert.equal(info.payload[1], 0x00, "reversal accepted");
  assert.ok(g.some((f) => key(f) === "06 d3"), "reversal receipts are pushed");
  assert.equal((await api("/transactions"))[0].reversed, true);
  // second reversal of the same payment is refused
  g = await raw([rev(tx.beleg)], (x) => x.some((f) => key(f) === "06 1e"));
  assert.equal(g.find((f) => key(f) === "04 0f").payload[1], 0x68);
  // new payment, then end of day, then reversal is refused
  const s2 = sessionFor(); await s2.authorisation(1000); s2.disconnect();
  const tx2 = (await api("/transactions"))[1];
  await raw([buildEndOfDay("000000")], (x) => x.some((f) => key(f) === "06 0f"));
  g = await raw([rev(tx2.beleg)], (x) => x.some((f) => key(f) === "06 1e"));
  assert.equal(g.find((f) => key(f) === "04 0f").payload[1], 0x68);
  assert.equal((await api("/state")).epoch, 1);
});

test("repeat receipt returns the stored receipt for a TA number", async () => {
  const s = sessionFor(); await s.authorisation(777); s.disconnect();
  const tx = (await api("/transactions"))[0];
  const g = await raw([buildRepeatReceipt("000000", { type: 0x03, fromTA: tx.ta, toTA: tx.ta })], (x) => x.some((f) => key(f) === "06 0f"));
  assert.equal(g.filter((f) => key(f) === "06 d3").length, 1);
});

test("frame log records both directions with readable summaries", async () => {
  const s = sessionFor(); await s.authorisation(1234); s.disconnect();
  const fr = await api("/frames");
  assert.ok(fr.some((f) => f.dir === "in" && f.summary === "authorisation amount=1234"));
  assert.ok(fr.some((f) => f.dir === "out" && f.summary === 'intermediate "Karte bitte"'));
  assert.ok(fr.some((f) => f.dir === "out" && f.summary.startsWith("status-info rc=0x0")));
});
