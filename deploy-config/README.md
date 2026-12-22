# Server config snippets deployed on .33 (POS server)

| File in repo | Installed at | Purpose |
|---|---|---|
| `apache-modern-nocache.conf` | `/etc/apache2/conf-available/modern-nocache.conf` (`a2enconf`, needs `a2enmod headers`) | iPads always revalidate app files (no stale app.js) |
| `ordersprinter-broker.service.d/node22.conf` | `/etc/systemd/system/ordersprinter-broker.service.d/` | broker runs on Node 22 (`/opt/node22`), system Node 20 untouched |
| `ordersprinter-broker.service.d/wait-network-db.conf` | same directory | at boot, start the broker after the network and MariaDB |

After changing a drop-in: `sudo systemctl daemon-reload` (+ restart the broker if ExecStart changed).
