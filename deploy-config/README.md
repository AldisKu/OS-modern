# Server config snippets deployed on .33 (POS server)

| File in repo | Installed at | Purpose |
|---|---|---|
| `apache-modern-nocache.conf` | `/etc/apache2/conf-available/modern-nocache.conf` (`a2enconf`, needs `a2enmod headers`) | iPads always revalidate app files (no stale app.js) |
| `ordersprinter-broker.service.d/node22.conf` | `/etc/systemd/system/ordersprinter-broker.service.d/` | broker runs on Node 22 (`/opt/node22`), system Node 20 untouched |
| `ordersprinter-broker.service.d/wait-network-db.conf` | same directory | at boot, start the broker after the network and MariaDB |

After changing a drop-in: `sudo systemctl daemon-reload` (+ restart the broker if ExecStart changed).
| `ordersprinter-broker-safe-restart` | `/usr/local/sbin/` (755, root) | manual use: restarts the broker only when no card payment is in flight (waits up to 60 min); `--dry-run` reports idle state |
| `ordersprinter-morning-reset` (+ `.service`, `.timer`) | `/usr/local/sbin/`, `/etc/systemd/system/` (`systemctl enable --now ordersprinter-morning-reset.timer`) | every day 05:00: wait for idle, stop the broker, restart both terminals (ZVT 06 18), start the broker, verify READY. Log: `journalctl -t ordersprinter-morning-reset`. `--dry-run` checks only |
| `tools/terminal/reset-terminal.mjs` | `/usr/local/lib/ordersprinter/reset-terminal.mjs` | resets ONE terminal (used by the morning routine; manual: `sudo node reset-terminal.mjs terminal-1 --yes`) |
| `rollback-v2.sh` | `/home/ubuntu/backups/` | back to the backup files and engine v1 (on Node 22) |

Node: only Node 22 (`/opt/node22`, linked as `/usr/local/bin/node`). The system package Node 20 was removed on 2026-12-24.
A crashed broker is restarted by systemd (`Restart=always`); the nightly job only adds a clean restart.
