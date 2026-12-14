/**
 * Read-only: Registration-free status enquiry (05 01) with the broker's ZvtSession, prints every frame and the parsed result.
 *   node tools/harness/probe-status.mjs 192.168.0.106 20011 [--register]
 * --register additionally sends the broker's normal Registration (06 00) first (no payment, no money).
 */
import { ZvtSession } from "../../broker/zvt/zvt-session.js";

const [ip = "192.168.0.106", portStr = "20011", flag] = process.argv.slice(2);
const hex = (b) => (Buffer.isBuffer(b) ? b.toString("hex").replace(/(..)/g, "$1 ").trim() : String(b));
const s = new ZvtSession(ip, Number(portStr), {
  password: "000000", responseTimeout: 3000, connectTimeout: 3000,
  onLog: (dir, ...a) => console.log(`  ${dir}`, ...a.map(hex))
});
try {
  await s.connect();
  if (flag === "--register") {
    console.log("== registration 06 00");
    console.log("result:", JSON.stringify(await s.registration()));
  }
  console.log("== status enquiry 05 01");
  const st = await s.statusEnquiry();
  const { tlvRaw, ...rest } = st;
  console.log("parsed:", JSON.stringify(rest));
} catch (e) {
  console.log("ERROR:", e.message);
} finally {
  s.disconnect();
}
