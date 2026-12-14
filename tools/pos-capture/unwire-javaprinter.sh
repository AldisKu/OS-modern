#!/bin/bash
# Restore the Javaprinter launcher and configs from a backup made by wire-javaprinter.sh and restart it.
#   bash unwire-javaprinter.sh [backup-dir]      (default: the newest ~/pos-dev/javaprinter-backup-*)
# CAUTION: the original wiring printed to EpsonRaw = the cafe's real printer (192.168.0.32:9100) and polled :80.
set -euo pipefail
BK=${1:-$(ls -d $HOME/pos-dev/javaprinter-backup-* | sort | tail -1)}
JP=/usr/local/bin/javaprinter
[ -f "$BK/javaprinter2.bat" ] || { echo "ABORT: no backup in $BK"; exit 1; }
echo "restoring from $BK"
sudo cp -p "$BK/javaprinter2.bat" /usr/local/bin/javaprinter2.bat
sudo cp -p "$BK/config2.json" "$BK/config3.json" $JP/
sudo systemctl restart javaprinter2
sleep 5
systemctl is-active javaprinter2
pgrep -af "javaprinter.jar" | sed 's#/usr/bin/java -jar /usr/local/bin/javaprinter/##' | cut -c1-200
