// U-101 model test: thousands of random operations (legal and illegal) against the journal; after every step the
// invariants must hold, and every refusal must be a deliberate JournalError/TransitionError (never a crash).
// Reproduce a failure with SEED=<n> node --test broker/zvt2/test/model.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { Journal, JournalError } from "../journal.js";
import { ATTEMPT as A, BOOKING as B, TransitionError } from "../states.js";

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function run(seed, steps) {
  const r = rng(seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  let clock = 1_000_000;
  const j = new Journal(":memory:", { now: () => clock });
  const pays = [], atts = [];
  const terminals = ["t1", "t2"], poses = ["A", "B"], bills = ["1", "2", "3", "4"];
  const stats = { ok: 0, refused: 0, authAfterCancel: 0 };
  let n = 0;
  const ops = [
    () => { const id = "p" + (++n); j.createPayment({ commandId: r() < 0.2 ? "cmd" + Math.floor(r() * 20) : undefined, paymentId: id, queueIds: [pick(bills)], billTotalMinor: 1000, posId: pick(poses), terminalId: pick(terminals) }); pays.push(id); },
    () => { const p = pick(pays); if (p) j.reserveTerminal(j.getPayment(p).terminal_id, p); },
    () => { const p = pick(pays); if (p) j.releaseTerminal(pick(terminals), p); },
    () => { const p = pick(pays); if (p) { const id = "a" + (++n); j.createAttempt({ paymentId: p, attemptId: id, amountMinor: pick([900, 1000, 1200]) }); atts.push(id); } },
    () => { const a = pick(atts); if (a) j.transitionAttempt(a, pick(Object.values(A)), { retryTtlMs: r() < 0.5 ? 30000 : null }); },
    () => { // the dangerous sequence: cancel, then try to send
      const a = pick(atts); if (!a) return;
      j.requestCancel(a);
      try { j.transitionAttempt(a, A.AUTHORISATION_SENT); stats.authAfterCancel++; } catch (e) { if (!(e instanceof JournalError || e instanceof TransitionError)) throw e; }
    },
    () => { const a = pick(atts); if (a) j.resolveAttempt(a, pick([A.SUCCESS, A.CANCELLED, A.FAILED]), { byUser: "u", evidence: { seed } }); },
    () => { const p = pick(pays); if (p) j.transitionBooking(p, pick(Object.values(B)), { resolution: r() < 0.3, evidence: r() < 0.5 ? { x: 1 } : null, data: { billId: "b" + n } }); },
    () => { const p = pick(pays); if (p) j.closePayment(p, { posId: r() < 0.8 ? undefined : pick(poses) }); },
    () => { clock += pick([10, 1000, 31000]); },
    () => { if (r() < 0.05) j.recoverAfterRestart({ retryTtlMs: 30000 }); }
  ];
  for (let i = 0; i < steps; i++) {
    try { pick(ops)(); stats.ok++; }
    catch (e) {
      if (!(e instanceof JournalError || e instanceof TransitionError)) throw new Error(`seed ${seed} step ${i}: unexpected ${e.stack}`);
      stats.refused++;
    }
    const v = j.checkInvariants();
    if (v.length) throw new Error(`seed ${seed} step ${i}: invariants violated: ${v.join("; ")}`);
  }
  // extra global checks
  const reserved = j.db.prepare("SELECT terminal_id, COUNT(*) n FROM reservations GROUP BY terminal_id HAVING n>1").all();
  assert.deepEqual(reserved, [], "a terminal has at most one reservation");
  const activeBills = j.db.prepare("SELECT bill_key, COUNT(*) n FROM payments WHERE state<>'CLOSED' GROUP BY bill_key HAVING n>1").all();
  assert.deepEqual(activeBills, [], "a bill has at most one non-closed payment");
  j.close();
  return stats;
}

test("U-101 random operation sequences keep all invariants", () => {
  const seeds = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: 40 }, (_, i) => 1000 + i);
  let total = { ok: 0, refused: 0, authAfterCancel: 0 };
  for (const s of seeds) { const st = run(s, 1500); for (const k in total) total[k] += st[k]; }
  assert.equal(total.authAfterCancel, 0, "no authorisation was ever accepted after a cancel request");
  assert.ok(total.ok > 1000 && total.refused > 1000, `both legal and illegal operations exercised: ${JSON.stringify(total)}`);
});
