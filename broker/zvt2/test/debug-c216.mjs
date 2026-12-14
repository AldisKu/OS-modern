// Debug helper (not a test): rerun the C-216 loop and print the frames around every mock protocol violation.
import { startMock } from "../../../tools/zvt-mock/server.mjs";
import { Journal } from "../journal.js";
import { TerminalController } from "../terminal-controller.js";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mock = await startMock({ port: 0, ctl: 0, tid: "69118151" });
Object.assign(mock.state.defaults, { cardDelayMs: 100, processMs: 80, abortReplyMs: 60 });
const j = new Journal(":memory:");
const log = [];
const ctl = new TerminalController({ terminal: { id: "t1", ip: "127.0.0.1", port: mock.port, tid: "69118151" }, journal: j, healthIntervalMs: 0,
  log: (...a) => log.push({ t: Date.now() - mock.state.startedAt, line: a.join(" ") }) });
let seed = 4242; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
for (let i = 0; i < 60; i++) {
  mock.state.queue.push({ count: 1, overrides: { cardMode: "auto", cardDelayMs: 50 + Math.floor(rnd() * 300), processMs: 30 + Math.floor(rnd() * 200),
    onAbort: ["cancel", "ignore", "success"][Math.floor(rnd() * 3)], statusAckDelayMs: Math.floor(rnd() * 150) } });
  const pid = "p" + i;
  j.createPayment({ paymentId: pid, queueIds: [pid], billTotalMinor: 1000 + i, posId: "A", terminalId: "t1" });
  j.reserveTerminal("t1", pid);
  j.createAttempt({ paymentId: pid, attemptId: pid + "a", amountMinor: 1000 + i });
  const p = ctl.pay(pid + "a");
  let r;
  if (rnd() < 0.6) { await sleep(Math.floor(rnd() * 500)); j.requestCancel(pid + "a"); log.push({ t: Date.now() - mock.state.startedAt, line: `CANCEL ${pid} -> ${ctl.cancel(pid + "a")}` }); }
  r = await p;
  log.push({ t: Date.now() - mock.state.startedAt, line: `RESULT ${pid} ${r.state}` });
  if (r.state === "SUCCESS") j.releaseTerminal("t1", pid); else j.closePayment(pid);
  if (mock.state.violations.length) break;
}
for (const v of mock.state.violations) {
  console.log("VIOLATION", JSON.stringify(v));
  const ev = [...mock.state.frames.map((f) => ({ t: f.t, line: `${f.dir === "in" ? "T<" : "T>"} ${f.summary}` })), ...log]
    .filter((e) => e.t > v.t - 2500 && e.t < v.t + 300).sort((a, b) => a.t - b.t);
  for (const e of ev) console.log(String(e.t).padStart(6), e.line.slice(0, 120));
}
console.log("violations:", mock.state.violations.length);
await ctl.stop(); await mock.close(); j.close();
