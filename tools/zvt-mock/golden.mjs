/**
 * Golden payloads and builders for the mock ZVT terminal.
 *
 * The byte strings below are copied from REAL A960 traffic in the broker journal
 * (21.11.2026 and 13.12.2026). Fields that change per transaction (terminal id,
 * amount, TA number, time, date, receipt number) are patched at known offsets.
 * Frames are logged by the broker as "<class> <instr> <payload>" without the
 * length byte; the same convention is used here: these are PAYLOADS.
 */
import { bcdEncode } from "../../broker/zvt/zvt-codec.js";

export const hex = (s) => Buffer.from(String(s).replace(/\s+/g, ""), "hex");

// ---- 05 01 Status-Enquiry completion (06 0F payload), terminal 2, TID 69118151 ----
export const STATUS_COMPLETION = hex(`
00 06 82 01 2d 1f 44 04 69 11 81 51 1f 54 01 07 1f 55 02 00 00 e4 23 1f 40 04 41 39 36 30 1f 41 0e
70 30 33 2e 30 30 37 33 2e 31 33 2e 30 31 1f 42 04 39 04 80 64 1f 43 01 00 1f 59 0e 41 30 30 30 30
30 30 31 35 32 33 30 31 30 1f 59 0e 41 30 30 30 30 30 30 30 30 34 33 30 36 30 1f 59 0e 41 30 30 30
30 30 30 30 30 34 31 30 31 30 1f 59 14 41 30 30 30 30 30 30 33 35 39 31 30 31 30 30 32 38 30 30 31
1f 59 0e 41 30 30 30 30 30 30 30 36 35 31 30 31 30 1f 59 10 41 30 30 30 30 30 30 33 33 33 30 31 30
31 30 31 1f 59 10 41 30 30 30 30 30 30 33 33 33 30 31 30 31 30 32 1f 59 10 41 30 30 30 30 30 30 33
33 33 30 31 30 31 30 33 1f 59 0e 41 30 30 30 30 30 30 30 30 33 31 30 31 30 1f 59 0e 41 30 30 30 30
30 30 30 30 33 32 30 31 30 1f 59 0e 41 30 30 30 30 30 30 30 30 33 32 30 32 30 1f 59 04 30 30 30 34
1f 59 04 30 30 31 35 1f 59 04 30 30 30 31 1f 59 04 30 30 30 30 1f 59 04 30 30 30 35 1f 59 04 30 30
39 35 1f 59 04 30 30 30 33`);
// offset of the 4 TID bytes inside STATUS_COMPLETION (after "1f 44 04")
const STATUS_TID_OFFSET = 8;

// ---- 06 00 Registration completion: supported-command list as reported by the A960 ----
const SUPPORTED = [
  [0x05, 0x01], [0x06, 0x00], [0x06, 0x01], [0x06, 0x02], [0x06, 0x03], [0x06, 0x05], [0x06, 0x0a],
  [0x06, 0x0c], [0x06, 0x12], [0x06, 0x18], [0x06, 0x1a], [0x06, 0x1b], [0x06, 0x20], [0x06, 0x21],
  [0x06, 0x22], [0x06, 0x23], [0x06, 0x24], [0x06, 0x25], [0x06, 0x26], [0x06, 0x30], [0x06, 0x31],
  [0x06, 0x50], [0x06, 0x52], [0x06, 0x70], [0x06, 0x85], [0x06, 0x86], [0x06, 0x87], [0x06, 0x88],
  [0x06, 0x93], [0x06, 0xb0], [0x06, 0xc0], [0x06, 0xc1], [0x06, 0xc2], [0x06, 0xc3], [0x06, 0xc4],
  [0x06, 0xc5], [0x06, 0xc6], [0x06, 0xd1], [0x06, 0xd3], [0x06, 0xe0], [0x06, 0xe1], [0x06, 0xe2],
  [0x06, 0xe3], [0x06, 0xe5], [0x06, 0xe6], [0x06, 0xe7], [0x08, 0x01], [0x08, 0x10], [0x08, 0x11],
  [0x08, 0x12], [0x08, 0x13], [0x08, 0x30], [0x08, 0x50]
];
const REG_TAIL = hex(`1f 71 55 0f 12 14 1b 1d 25 26 27 2d 40 41 e3 e8 1f 01 1f 02 1f 03 1f 06 1f 0d 1f 15
1f 1f 1f 25 1f 2e 1f 2f 1f 32 1f 33 1f 35 1f 36 1f 46 1f 48 1f 49 1f 4a 1f 4b 1f 4c 1f 5b 1f 60 1f 61 1f 62
1f 63 1f 6b 1f 6d 1f 6e 1f 70 1f 72 1f 76 1f 77 1f 78 1f 80 00 1f 80 04`);

function berLen(n) {
  // BER length with 2 bytes, as the terminal sends: 82 hh ll
  return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
}

export function tidBcd(tid) {
  return bcdEncode(String(tid).padStart(8, "0"));
}

export function registrationCompletion(tid) {
  const list = [];
  for (const [c, i] of SUPPORTED) list.push(0x0a, 0x02, c, i);
  // container tag 06: 12 01 30 | 26 81 d4 <list> | tail (as seen on the real terminal)
  const cmdList = Buffer.concat([Buffer.from([0x26, 0x81, list.length]), Buffer.from(list)]);
  const inner = Buffer.concat([Buffer.from([0x12, 0x01, 0x30]), cmdList, REG_TAIL]);
  return Buffer.concat([
    Buffer.from([0x19, 0x00, 0x29]), tidBcd(tid), Buffer.from([0x49, 0x09, 0x78]),
    Buffer.from([0x06]), berLen(inner.length), inner
  ]);
}

export function statusCompletion(tid) {
  const b = Buffer.from(STATUS_COMPLETION);
  tidBcd(tid).copy(b, STATUS_TID_OFFSET);
  return b;
}

/** 04 FF intermediate status: <code> 03 06 <timeoutByte> 24 <len> 07 <len> <text> */
export function intermediate(code, timeoutByte, text) {
  const t = Buffer.from(text, "latin1");
  return Buffer.concat([Buffer.from([code, 0x03, 0x06, timeoutByte, 0x24, t.length + 2, 0x07, t.length]), t]);
}
export const TEXT = {
  card: () => intermediate(0x0a, 0x0f, "Karte bitte"),
  wait: (code = 0x17) => intermediate(code, 0x14, "Bitte warten ..."),
  done: () => intermediate(0xff, 0x19, "Autorisierung erfolgt")
};

// ---- 04 0F Status-Information of a successful MASTERCARD payment (13.20 EUR, TA 000285, Beleg 0216) ----
const STATUS_INFO_OK = hex(`
27 00 29 69 11 81 51 04 00 00 00 00 13 20 0b 00 02 85 0c 17 30 38 0d 11 21 0e 27 02 17 00 00 19 60 22 f0
f8 54 56 01 ee ee ee 31 62 87 02 16 3b 39 35 34 38 36 39 00 00 49 09 78 2a 20 20 20 20 20 20 31 35 30 38
33 35 36 39 36 8b f1 f1 4d 41 53 54 45 52 43 41 52 44 00 8a 06 3c f0 f5 f5 41 53 2d 50 72 6f 63 2d 43 6f
64 65 20 3d 20 30 30 20 30 37 35 20 30 30 2f 43 61 70 74 2e 2d 52 65 66 2e 3d 20 30 30 30 30 2f 41 49 44
35 39 3a 20 39 35 34 38 36 39 06 46 41 01 06 45 04 22 00 00 00 4e 1d 35 30 30 31 30 34 56 46 4e 58 49 31
44 49 4b 49 35 56 5a 4f 46 57 39 39 50 32 48 30 54 60 09 43 07 a0 00 00 00 04 10 10 2f 0c 1f 10 01 00 1f
11 01 01 1f 12 01 02 1f 1f 02 02 16`);

function pad(n, w) { return String(n).padStart(w, "0"); }

/** Successful 04 0F, patched with this transaction's values. */
export function statusInfoOk({ tid, amountMinor, ta, beleg, when = new Date() }) {
  const b = Buffer.from(STATUS_INFO_OK);
  tidBcd(tid).copy(b, 3);
  bcdEncode(pad(amountMinor, 12)).copy(b, 8);
  bcdEncode(pad(ta, 6)).copy(b, 15);
  bcdEncode(pad(when.getHours(), 2) + pad(when.getMinutes(), 2) + pad(when.getSeconds(), 2)).copy(b, 19);
  bcdEncode(pad(when.getMonth() + 1, 2) + pad(when.getDate(), 2)).copy(b, 23);
  bcdEncode(pad(beleg, 4)).copy(b, 45);
  return b;
}

/** 04 0F with a non-zero result code (cancelled by cashier = 0xff, or a decline). Simplified: no card data. */
export function statusInfoResult({ tid, rc }) {
  return Buffer.concat([Buffer.from([0x27, rc & 0xff, 0x29]), tidBcd(tid)]);
}

/** 06 D3 Print-Text-Block: outer 06 <len> | 1f 07 01 <type> | 25 <len> | 09 01 00 | (07 1e <30 bytes>)* | 09 01 ff */
export function printBlock(type, lines) {
  const parts = [Buffer.from([0x09, 0x01, 0x00])];
  for (const l of lines) {
    const t = Buffer.alloc(30, 0x20);
    Buffer.from(String(l), "latin1").copy(t, 0, 0, 30);
    parts.push(Buffer.from([0x07, 0x1e]), t);
  }
  parts.push(Buffer.from([0x09, 0x01, 0xff]));
  const body = Buffer.concat(parts);
  const mid = Buffer.concat([Buffer.from([0x1f, 0x07, 0x01, type, 0x25]), berLen(body.length), body]);
  return Buffer.concat([Buffer.from([0x06]), berLen(mid.length), mid]);
}

const eur = (m) => (m / 100).toFixed(2).replace(".", ",") + " EUR";
const c30 = (s) => s.length >= 30 ? s.slice(0, 30) : " ".repeat(Math.floor((30 - s.length) / 2)) + s;
const lr = (l, r) => (l + " ".repeat(Math.max(1, 30 - l.length - r.length)) + r).slice(0, 30);

export function receiptLines({ kind, amountMinor, ta, beleg, tid, when = new Date(), brand = "VISA", last4 = "0152", cafe = "MOCK CAFE", storno = false }) {
  const d = `${pad(when.getDate(), 2)}.${pad(when.getMonth() + 1, 2)}.${when.getFullYear()} ${pad(when.getHours(), 2)}:${pad(when.getMinutes(), 2)}`;
  return [
    c30(kind === "merchant" ? "H-A-E-N-D-L-E-R-B-E-L-E-G" : "K-U-N-D-E-N-B-E-L-E-G"),
    "", c30(cafe), "", c30(storno ? `STORNO ${brand}` : `Bezahlung ${brand}`), "",
    lr("Betrag", (storno ? "-" : "") + eur(amountMinor)), "",
    lr(d, `T-ID ${tid}`), lr(`TA-Nr. ${pad(ta, 6)}`, `Beleg-Nr. ${pad(beleg, 4)}`),
    lr("Kartennr.", `############${last4} 00`), lr("Kontaktlos Chip", "Online"),
    "", c30(storno ? "**  Storno erfolgt   **" : "**  Autorisierung erfolgt   **")
  ];
}

// ---- load-time self-check: the copied payloads must be internally consistent ----
(function selfCheck() {
  // status completion: "00 06 82 hh ll" then a container of exactly that many bytes
  const len = (STATUS_COMPLETION[3] << 8) | STATUS_COMPLETION[4];
  if (STATUS_COMPLETION.length !== 5 + len) {
    throw new Error(`golden STATUS_COMPLETION corrupt: container says ${len}, have ${STATUS_COMPLETION.length - 5}`);
  }
  if (STATUS_INFO_OK.length < 60 || STATUS_INFO_OK[0] !== 0x27 || STATUS_INFO_OK[2] !== 0x29 ||
      STATUS_INFO_OK[7] !== 0x04 || STATUS_INFO_OK[14] !== 0x0b || STATUS_INFO_OK[44] !== 0x87) {
    throw new Error("golden STATUS_INFO_OK corrupt: field markers not at the expected offsets");
  }
})();
