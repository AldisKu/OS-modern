# pos-capture: "PDF printer" for the test machine

Test tool. Replaces the real receipt printers on the test machine (`.117`) with two CUPS queues that store every
job as raw ESC/POS and render it to PDF/PNG/text (80 mm roll, 72 mm printable, 203 dpi). Nothing is printed on paper.

| Queue | Fed by | Legacy printers |
|---|---|---|
| `PDFKASSE` | Javaprinter instance 2 (`config2.json`) | receipts and closings (`k1..k6prinstance = 2`) |
| `PDFBAR` | Javaprinter instance 3 (`config3.json`) | food, drinks, pickup tickets (`f*`, `d*`, `p1prinstance = 3`) |

Viewer: `http://192.168.0.117:8080/printed/` (auto-refresh, filter per queue, PDF / text / raw download,
"Alle löschen"). Machine readable for tests: `/printed/?json=1[&queue=PDFBAR]`.

Files: `escpos_render.py` (renderer), `pos-capture-backend` (CUPS backend, never fails a job),
`index.php` + `apache-printed.conf` (viewer on the test site :8080), `install.sh`, `make-sample.py` (sample job),
`wire-javaprinter.sh` / `unwire-javaprinter.sh` (point both Javaprinter instances at the queues and at :8080, and back).
Output: `/var/spool/pos-capture/<QUEUE>/<YYYYmmdd-HHMMSS>-j<cups job>.{bin,pdf,png,txt}`.

Renderer coverage: text, code pages, bold, underline, reverse, sizes, alignment, line spacing, raster and bit images,
QR codes, cuts. Placeholders: NV logo (`[LOGO]`, the logo stored in the printer), barcodes.

Install / wire / undo (on `.117`):
```
bash install.sh                 # packages, queues, viewer
bash wire-javaprinter.sh        # backup of launcher + configs to ~/pos-dev/javaprinter-backup-<ts>
bash unwire-javaprinter.sh      # restore the newest backup (CAUTION: original wiring prints on the cafe's
                                #  real printer 192.168.0.32 through the CUPS queue EpsonRaw)
lpr -P PDFKASSE -o raw <(python3 make-sample.py)    # manual test
```
