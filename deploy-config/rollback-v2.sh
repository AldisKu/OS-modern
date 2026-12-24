#!/bin/bash
# Rollback of the payment engine v2 deployment: back to the files of the backup and engine v1.
# v1 runs on Node 22 as well (Node 20 was removed); the Node 22 drop-in and the boot-order drop-in stay.
# Installed at /home/ubuntu/backups/rollback-v2.sh.   Usage: sudo /home/ubuntu/backups/rollback-v2.sh
set -e
TS=20261222-105353
ARC=/home/ubuntu/backups/modern-before-v2-$TS.tar.gz
[ -f "$ARC" ] || { echo "backup $ARC missing"; exit 1; }
echo "stopping broker"; systemctl stop ordersprinter-broker
echo "restoring files from $ARC (app.js, config.json without zvt.engine = engine v1, broker code)"
tar -xzf $ARC -C /var/www/html modern
systemctl start ordersprinter-broker
sleep 4
systemctl is-active ordersprinter-broker
journalctl -u ordersprinter-broker --no-pager -n 40 | grep -E "Payment engine|listening|Initialized" || true
echo "rolled back. The v2 journal broker/payments-v2.sqlite is kept for inspection (v1 ignores it)."
echo "The iPads must reload the page (app.js is the old version again)."
