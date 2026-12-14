/**
 * Known defects of the CURRENT payment engine ("v1"), reproduced with the mock terminal.
 * Each test asserts the CORRECT behaviour and is marked `todo`: it fails today (documenting the defect)
 * and must start passing when the redesign (S2/S3) is in. Remove `todo` then; they become regression guards.
 *
 *   node --test tools/incident/known-bugs.test.mjs          (on .117, needs `ws` in ~/pos-dev/node_modules)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { startMock } from "../zvt-mock/server.mjs";
import { ZvtSession } from "../../broker/zvt/zvt-session.js";
import { replay } from "./replay.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("KB-1 late abort must not swallow the financial result (session level)", { todo: "v1 defect: abort() takes the 04 0F frame, success is reported as false" }, async () => {
  const mock = await startMock({ port: 0, ctl: 0 });
  try {
    mock.state.queue.push({ count: 1, overrides: { cardMode: "auto", cardDelayMs: 300, processMs: 1500, onAbort: "ignore" } });
    const s = new ZvtSession("127.0.0.1", mock.port, { password: "000000", responseTimeout: 2000, transactionTimeout: 20000 });
    const p = s.authorisation(5500);
    await sleep(900);               // card already tapped (300 ms), terminal is processing
    await s.abort();                // the cashier's cancel arrives too late
    const res = await p;
    assert.equal(mock.state.txns.length, 1, "precondition: the terminal really charged the card");
    assert.equal(res.success, true, "the session must report the charge that happened");
    assert.equal(res.resultCode, 0x00);
    s.disconnect();
  } finally { await mock.close(); }
});

test("KB-2 broker: success during cancel must reach the POS as SUCCESS (not CANCELLED/DECLINED)", { todo: "v1 defect, see KB-1" }, async () => {
  // B: card taps 1.0 s after 06 01, cancel arrives 2.5 s after the request, i.e. after the tap
  const { result } = await replay({ verbose: false, observeMs: 6000 });
  assert.equal(result.mockTransactions.length, 1, "precondition: terminal charged 55.00");
  assert.ok(result.posResults.B.includes("SUCCESS"), `POS got ${JSON.stringify(result.posResults.B)} for the charged payment`);
});

test("KB-3 broker: a cancel during the readiness probe must prevent the authorisation", { todo: "v1 defect: payment is registered only after the probe, cancel finds NOT_FOUND" }, async () => {
  // B's readiness probe takes 3 s; the cancel arrives after 2.5 s (during the probe)
  const { result } = await replay({ verbose: false, bProbeMs: 3000, cancelBAfterMs: 2500, observeMs: 9000 });
  const sentForB = result.authorisations.filter((a) => a.startsWith("authorisation amount=5500"));
  assert.equal(sentForB.length, 0, `a cancelled payment must never reach the terminal, but: ${JSON.stringify(result.authorisations)}`);
  assert.equal(result.mockTransactions.filter((t) => t.amountMinor === 5500).length, 0, "no 55.00 charge");
});
