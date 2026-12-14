#!/bin/bash
# Install the "printer that shows what was printed" on a TEST machine. Idempotent. Needs sudo.
#   - two CUPS queues PDFKASSE and PDFBAR (raw queues with the backend "pos-capture": job -> PDF/PNG/text)
#   - viewer page under /printed/ on the test Apache site (:8080)
# It does NOT touch the Javaprinter; use wire-javaprinter.sh (and unwire-javaprinter.sh to undo).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
LOG=$HOME/pos-dev/pos-capture-install.log
exec > >(tee -a "$LOG") 2>&1
echo "== install pos-capture $(date -Is)"

echo "-- 1. packages (python3-pil, python3-qrcode, fonts-dejavu-core)"
need=""
for p in python3-pil python3-qrcode fonts-dejavu-core; do dpkg -s $p >/dev/null 2>&1 || need="$need $p"; done
if [ -n "$need" ]; then sudo apt-get install -y $need >/dev/null && echo "installed:$need"; else echo "already installed"; fi

echo "-- 2. directories and files"
sudo install -d -m 0755 /usr/local/lib/pos-capture /opt/pos-capture/web
sudo install -m 0755 "$HERE/escpos_render.py" /usr/local/lib/pos-capture/escpos_render.py
sudo install -m 0755 -o root -g root "$HERE/pos-capture-backend" /usr/lib/cups/backend/pos-capture
sudo install -m 0644 "$HERE/index.php" /opt/pos-capture/web/index.php
sudo install -d -m 2775 -o lp -g www-data /var/spool/pos-capture /var/spool/pos-capture/PDFKASSE /var/spool/pos-capture/PDFBAR

echo "-- 3. CUPS queues (raw; paper = 80 mm roll, rendered by the backend)"
mk() {
  if lpstat -p "$1" >/dev/null 2>&1; then echo "queue $1 exists"; else
    sudo lpadmin -p "$1" -E -v "pos-capture:/$1" -m raw -D "$2" -L "test machine .117: output goes to /printed/" 2>&1 | grep -v -i deprecated || true
    echo "queue $1 created"
  fi
  sudo cupsenable "$1"; sudo cupsaccept "$1"
}
mk PDFKASSE "PDF capture, POS 80mm roll (Kasse / Javaprinter instance 2)"
mk PDFBAR   "PDF capture, POS 80mm roll (Bar / Javaprinter instance 3)"

echo "-- 4. apache: /printed and /printed-files on the test site (:8080)"
CONF=/etc/apache2/sites-available/002-pos-test.conf
if sudo grep -q "pos-capture-begin" $CONF; then echo "snippet already present"; else
  sudo cp -p $CONF $CONF.bak-pre-pos-capture
  sudo python3 - "$CONF" "$HERE/apache-printed.conf" <<'PY'
import sys
conf, snip = sys.argv[1], open(sys.argv[2]).read()
t = open(conf).read()
i = t.rindex("</VirtualHost>")
open(conf, "w").write(t[:i] + snip + t[i:])
PY
  echo "snippet added"
fi
sudo apache2ctl configtest 2>&1 | tail -1
sudo systemctl reload apache2

echo "-- 5. status"
lpstat -p PDFKASSE PDFBAR 2>&1 | sed 's/^/  /'
python3 -c "import PIL, qrcode; print('python: PIL', PIL.__version__, '+ qrcode ok')"
echo "viewer: http://$(hostname -I | awk '{print $1}'):8080/printed/"
echo "== done"
