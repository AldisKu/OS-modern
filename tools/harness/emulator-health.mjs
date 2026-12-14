// Read-only check of the v2 TerminalController against real/emulated terminals: registration + status enquiry only.
//   node tools/harness/emulator-health.mjs 192.168.0.106:20011:99000001 192.168.0.106:20012:99000002
import { Journal } from "../../broker/zvt2/journal.js";
import { TerminalController } from "../../broker/zvt2/terminal-controller.js";

const j = new Journal(":memory:");
for (const arg of process.argv.slice(2)) {
  const [ip, port, tid] = arg.split(":");
  const strays = [];
  const ctl = new TerminalController({ terminal: { id: `${ip}:${port}`, ip, port: Number(port), tid }, journal: j, healthIntervalMs: 0 });
  const r = await ctl.health();
  ctl.link?.on("stray", (s) => strays.push(...s));
  const r2 = await ctl.health();                                   // second check on the same link: no leftover frames
  console.log(`${arg}: first=${r.ok} second=${r2.ok} state=${ctl.state} status=${JSON.stringify(r2.status || r2.error)} stray=${JSON.stringify(strays)}`);
  await ctl.stop();
}
j.close();
