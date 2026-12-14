/**
 * Exploratory replay of the 13.12.2026 16:20 incident against a broker copy and the mock terminal.
 *   node tools/incident/replay.mjs [brokerDir]        (run on .117: needs `ws` in ~/pos-dev/node_modules)
 * Prints one merged timeline (POS messages, mock frames, broker log) and a short verdict.
 *
 * Real sequence (terminal-2, journal times): A 50.70 at 0.0 s, cancel A at +3.2 s, B 55.00 at +5.7 s,
 * cancel B at +8.3 s, C 50.70 at +9.0 s. The terminal charged 55.00 at +12.3 s; the POS waited for C.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { startMock } from "../zvt-mock/server.mjs";
import { startBroker } from "../harness/broker-runner.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const srcBroker = path.resolve(process.argv[2] || new URL("../../broker", import.meta.url).pathname);

export async function replay({ verbose = true, cancelBAfterMs = 2500, cBAfterCancelMs = 700, observeMs = 9000, bProbeMs = 860, srcBrokerDir = srcBroker } = {}) {
  const mock = await startMock({ port: 0, ctl: 0, tid: "69118151" });
  const broker = await startBroker({
    srcBroker: srcBrokerDir, name: "replay-" + Date.now() + "-" + Math.floor(Math.random() * 1e4),
    terminals: [{ id: "terminal-2", name: "Terminal 2", mockPort: mock.port, tid: "69118151" }],
    zvt: { transactionTimeoutSeconds: 60 }
  });
  const pos = await broker.connectPos({ clientName: "POS-Theke", deviceId: "POS-2CRN" });
  const q = (o, count = 1) => mock.state.queue.push({ count, overrides: o });
  const ids = { A: randomUUID(), B: randomUUID(), C: randomUUID() };
  const label = (id) => Object.entries(ids).find(([, v]) => v === id)?.[0] || id?.slice(0, 8);
  const marks = {};
  const mark = (k) => { marks[k] = Date.now(); };

  // wait until the broker has the terminal ready
  for (let i = 0; i < 60; i++) {
    pos.send({ type: "REQUEST_TERMINALS" });
    await sleep(250);
    const l = [...pos.msgs].reverse().find((e) => e.msg.type === "TERMINAL_LIST");
    if (l?.msg.terminals?.some((t) => t.id === "terminal-2" && t.status === "AVAILABLE")) break;
  }
  mock.state.frames.length = 0; // timeline starts after startup traffic

  // scenario: A waits for the card until cancelled (abort answered after 1.4 s like the real terminal);
  // the next authorisation (B or C, whichever the broker really sends) taps the card after 1 s and succeeds 1.5 s later.
  q({ cardMode: "manual", onAbort: "cancel", abortReplyMs: 1400 });
  q({ cardMode: "auto", cardDelayMs: 1000, processMs: 1500, onAbort: "cancel" });
  mock.state.defaults.statusAckDelayMs = bProbeMs;        // slow status answer (observed 860 ms for B's readiness probe)

  mark("A");  pos.send({ type: "PAYMENT_REQUEST", requestId: ids.A, amountMinor: 5070, currency: "EUR", terminalId: "terminal-2", orderId: null });
  await sleep(3200);
  mark("cancelA"); pos.send({ type: "PAYMENT_CANCEL", requestId: ids.A });
  await sleep(2500);
  mark("B");  pos.send({ type: "PAYMENT_REQUEST", requestId: ids.B, amountMinor: 5500, currency: "EUR", terminalId: "terminal-2", orderId: null });
  await sleep(cancelBAfterMs);
  mark("cancelB"); pos.send({ type: "PAYMENT_CANCEL", requestId: ids.B });
  await sleep(cBAfterCancelMs);
  mark("C");  pos.send({ type: "PAYMENT_REQUEST", requestId: ids.C, amountMinor: 5070, currency: "EUR", terminalId: "terminal-2", orderId: null });
  await sleep(observeMs);

  // ---- merged timeline ----
  const T0 = marks.A;
  const ev = [];
  for (const [k, v] of Object.entries(marks)) ev.push({ at: v, src: "POS>", text: k.startsWith("cancel") ? `PAYMENT_CANCEL ${k.slice(6)}` : `PAYMENT_REQUEST ${k}` });
  for (const e of pos.msgs) {
    const m = e.msg;
    if (["PAYMENT_STATUS", "PAYMENT_RESULT"].includes(m.type)) {
      ev.push({ at: broker.t0 + e.abs, src: ">POS", text: `${m.type} ${label(m.requestId)} state=${m.state ?? ""} ${m.error ? "error=" + m.error : ""}`.trim() });
    }
  }
  for (const f of mock.state.frames) {
    if (f.cmd === "80 00") continue;
    ev.push({ at: mock.state.startedAt + f.t, src: f.dir === "in" ? "BRK>T" : "T>BRK", text: f.summary });
  }
  for (const l of broker.log) if (/PAYMENT|LOCK|HEALTH|registered|RECEIPTS/.test(l.line)) ev.push({ at: broker.t0 + l.t, src: "broker", text: l.line.replace(/^\[ZVT\]\s*/, "").slice(0, 110) });
  ev.sort((a, b) => a.at - b.at);
  const lines = ev.filter((e) => e.at >= T0 - 50).map((e) => `${((e.at - T0) / 1000).toFixed(2).padStart(7)} s  ${e.src.padEnd(6)} ${e.text}`);

  // ---- verdict ----
  const frames = mock.state.frames.map((f) => ({ ...f, at: mock.state.startedAt + f.t }));
  const auths = frames.filter((f) => f.dir === "in" && f.summary.startsWith("authorisation"));
  const authAfterCancelB = auths.filter((f) => f.at > marks.cancelB).map((f) => ({ summary: f.summary, afterCancelBs: +((f.at - marks.cancelB) / 1000).toFixed(2) }));
  const resultsFor = (k) => pos.msgs.filter((e) => e.msg.type === "PAYMENT_RESULT" && e.msg.requestId === ids[k]).map((e) => e.msg.state);
  const result = {
    authorisations: auths.map((f) => `${f.summary} at +${((f.at - T0) / 1000).toFixed(2)}s`),
    authorisationAfterCancelB: authAfterCancelB,
    posResults: { A: resultsFor("A"), B: resultsFor("B"), C: resultsFor("C") },
    mockTransactions: mock.state.txns.map((t) => ({ amountMinor: t.amountMinor, beleg: t.beleg })),
    violations: mock.state.violations
  };
  if (verbose) { console.log(lines.join("\n")); console.log("\nVERDICT", JSON.stringify(result, null, 2)); }
  await broker.stop(); await mock.close();
  return { result, lines, brokerLog: broker.logLines() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await replay();
  if (!r.result.authorisations.length || process.env.SHOW_BROKER_LOG) console.log("\n--- broker log ---\n" + r.brokerLog.join("\n"));
}
