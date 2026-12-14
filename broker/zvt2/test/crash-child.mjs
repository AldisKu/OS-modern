// Child process for crash.test.mjs: writes full payment cycles into the journal until it is killed.
import { Journal } from "../journal.js";
import { ATTEMPT as A, BOOKING as B } from "../states.js";

const j = new Journal(process.argv[2]);
let i = 0;
process.send("ready");
for (;;) {
  for (let k = 0; k < 5; k++) {
    const id = `p${process.pid}-${i++}`;
    // own terminal names per child: a terminal left blocked by an UNKNOWN attempt of the killed predecessor stays
    // blocked after recovery (correct), so a new child must not try to reserve it
    const t = `t${process.pid}-${i % 3}`;
    j.createPayment({ paymentId: id, queueIds: [id], billTotalMinor: 100, posId: "A", terminalId: t });
    j.reserveTerminal(t, id);
    j.createAttempt({ paymentId: id, attemptId: id + "a", amountMinor: 150 });
    j.transitionAttempt(id + "a", A.PREPARING);
    j.transitionAttempt(id + "a", A.AUTHORISATION_SENT);
    if (i % 4 === 0) { j.transitionAttempt(id + "a", A.DECLINED); j.closePayment(id); continue; }
    j.transitionAttempt(id + "a", A.SUCCESS);
    j.releaseTerminal(t, id);
    j.transitionBooking(id, B.BOOKING_IN_PROGRESS);
    j.transitionBooking(id, B.BOOKED, { data: { billId: String(i) } });
  }
  await new Promise((r) => setImmediate(r));
}
