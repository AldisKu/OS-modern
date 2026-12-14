// U-103 crash consistency: a child process writes payments as fast as it can and is killed with SIGKILL at a random
// moment (no clean shutdown, like a power loss of the process). The journal must reopen, pass integrity_check and all
// invariants, and every payment must be complete (never a half-written attempt or booking).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Journal } from "../journal.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startChild(file) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;                      // the child is a plain program, not a test-runner child
  const child = spawn(process.execPath, [path.join(here, "crash-child.mjs"), file], { env, stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let errText = "";
  child.stderr.on("data", (d) => (errText += d));
  const exited = new Promise((res) => child.once("exit", (code, signal) => res({ code, signal, errText: () => errText })));
  const ready = new Promise((res, rej) => {
    child.once("message", res);
    exited.then(({ code, signal }) => rej(new Error(`child ended before ready (code ${code}, signal ${signal}) ${errText}`)));
  });
  return { child, ready, exited };
}

test("U-103 SIGKILL during writes leaves a consistent journal", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jcrash-"));
  const file = path.join(dir, "journal.sqlite");
  try {
    for (let round = 0; round < 5; round++) {
      const { child, ready, exited } = startChild(file);
      await ready;
      await sleep(150 + Math.floor(Math.random() * 400));
      child.kill("SIGKILL");
      const how = await exited;
      assert.equal(how.signal, "SIGKILL", `round ${round}: the child must be killed, not end by itself. code=${how.code} ${how.errText().slice(-600)}`);
      const j = new Journal(file);
      assert.equal(j.db.pragma("integrity_check", { simple: true }), "ok");
      const rep = j.recoverAfterRestart({ retryTtlMs: 30000 });
      assert.deepEqual(j.checkInvariants(), [], `round ${round}`);
      const torn = j.db.prepare(`SELECT p.payment_id FROM payments p LEFT JOIN bookings b ON b.payment_id=p.payment_id WHERE b.payment_id IS NULL`).all();
      assert.deepEqual(torn, [], "every payment has its booking row (written in the same transaction)");
      const count = j.db.prepare("SELECT COUNT(*) n FROM payments").get().n;
      assert.ok(count > 0, "child wrote something");
      j.close();
      if (round === 4) console.log(`  after 5 kills: ${count} payments, last recovery ${JSON.stringify(rep)}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
