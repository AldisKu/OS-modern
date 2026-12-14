#!/bin/bash
# Point the two Javaprinter instances on the TEST machine at the capture queues and at the TEST instance.
#   instance 2 (config2.json)  -> CUPS queue PDFKASSE
#   instance 3 (config3.json)  -> CUPS queue PDFBAR
#   both poll http://127.0.0.1:8080 (the test instance) instead of :80 (the restored fallback)
# Before: both printed to the CUPS queue EpsonRaw = socket://192.168.0.32:9100 = the cafe's REAL receipt printer.
# Backups of every changed file go to ~/pos-dev/javaprinter-backup-<timestamp>/; undo with unwire-javaprinter.sh.
set -euo pipefail
TS=$(date +%Y%m%d-%H%M%S)
JP=/usr/local/bin/javaprinter
LAUNCH=/usr/local/bin/javaprinter2.bat
BK=$HOME/pos-dev/javaprinter-backup-$TS
LOG=$HOME/pos-dev/wire-javaprinter.log
exec > >(tee -a "$LOG") 2>&1
echo "== wire javaprinter $(date -Is)"

lpstat -p PDFKASSE PDFBAR >/dev/null || { echo "ABORT: queues PDFKASSE/PDFBAR missing (run install.sh first)"; exit 1; }
curl -s -m 8 -o /dev/null -w "test instance :8080 reachable: %{http_code}\n" http://127.0.0.1:8080/index.html

mkdir -p "$BK"
sudo cp -p $LAUNCH $JP/config2.json $JP/config3.json "$BK/"
echo "backup: $BK"

echo "-- launcher: add -cupsprinter per instance (active lines only)"
sudo python3 - "$LAUNCH" <<'PY'
import re, sys
p = sys.argv[1]
out = []
for line in open(p).read().split("\n"):
    if not line.lstrip().startswith("#") and "javaprinter.jar" in line and "-cupsprinter" not in line:
        name = "PDFKASSE" if "config2.json" in line else "PDFBAR" if "config3.json" in line else None
        if name:
            line = re.sub(r"\s*&\s*$", " -cupsprinter=%s &" % name, line)
    out.append(line)
open(p, "w").write("\n".join(out))
PY
grep -v "^#" $LAUNCH | grep javaprinter.jar

echo "-- configs: baseurl -> :8080"
sudo sed -i -E 's#("baseurl"[[:space:]]*:[[:space:]]*")http://127\.0\.0\.1(")#\1http://127.0.0.1:8080\2#' $JP/config2.json $JP/config3.json
grep -H baseurl $JP/config2.json $JP/config3.json

echo "-- restart javaprinter2 (two java processes)"
sudo systemctl restart javaprinter2
sleep 6
systemctl is-active javaprinter2
pgrep -af "javaprinter.jar" | sed 's#/usr/bin/java -jar /usr/local/bin/javaprinter/##' | cut -c1-200
echo "pending jobs in the test DB now: $(sudo mysql -N -e 'SELECT COUNT(*) FROM ordersprinter_test.ordersprinter_printjob')"
echo "== wired. Undo: bash unwire-javaprinter.sh $BK"
