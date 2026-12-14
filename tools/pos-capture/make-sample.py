#!/usr/bin/env python3
"""Write a sample ESC/POS job (like the Javaprinter produces) to stdout or a file, to test the renderer and the queues.
Covers: init + code page 858 (umlauts, euro), bold, double size, alignment, an image (ESC * stripes), QR, barcode, NV logo, cut."""
import sys

out = bytearray()
w = out.extend
w(bytes([27, 64, 27, 116, 19, 29, 40, 76, 6, 0, 48, 69, 32, 32, 1, 1]))   # escinits of Javaprinter config2.json
def cp(s): return s.encode("cp858")
def line(s=""): w(cp(s)); w(b"\n")
w(bytes([27, 97, 1])); w(bytes([29, 33, 0x11])); w(bytes([27, 69, 1])); line("TEST-CAFE"); w(bytes([27, 69, 0])); w(bytes([29, 33, 0]))
line("Weiserstr. 13, 10777 Berlin")
w(bytes([27, 97, 0]))
line("-" * 42)
line("Tisch M2          Kellner: kasse")
line("2x Kaffee                   7,60 EUR")
line("1x Käsekuchen / Süße Torte  4,90 EUR")
line("1x Crème brûlée             5,80 EUR")
line("-" * 42)
w(bytes([27, 97, 2])); w(bytes([27, 33, 0x30])); line("Summe 18,30 €"); w(bytes([27, 33, 0]))
w(bytes([27, 97, 0]))
w(bytes([27, 45, 1])); line("unterstrichen"); w(bytes([27, 45, 0]))
w(bytes([29, 66, 1])); line(" invertiert "); w(bytes([29, 66, 0]))
# small image as ESC * 33 stripes (24 dots high), 48 columns: a frame with a diagonal
w(bytes([27, 97, 1])); w(bytes([27, 51, 24]))
cols = 96
stripe = bytearray()
for c in range(cols):
    col = [0, 0, 0]
    for y in range(24):
        on = (c in (0, cols - 1)) or (y in (0, 23)) or (c // 4 == y)
        if on: col[y // 8] |= 0x80 >> (y % 8)
    stripe += bytes(col)
w(bytes([27, 42, 33, cols & 255, cols >> 8])); w(bytes(stripe)); w(b"\n")
w(bytes([27, 50]))
# QR code with the GS ( k sequence
data = b"https://example.invalid/ebon/ABC123"
w(bytes([29, 40, 107, 4, 0, 49, 65, 50, 0]))
w(bytes([29, 40, 107, 3, 0, 49, 67, 4]))
w(bytes([29, 40, 107, 3, 0, 49, 69, 49]))
n = len(data) + 3
w(bytes([29, 40, 107, n & 255, n >> 8, 49, 80, 48])); w(data)
w(bytes([29, 40, 107, 3, 0, 49, 81, 48]))
# barcode (GS k 4 = CODE39 terminated by NUL)
w(bytes([29, 107, 4])); w(b"12345"); w(b"\x00")
w(bytes([27, 97, 0]))
line("Danke / Thank you")
w(bytes([29, 86, 66, 10, 27, 64]))                                           # cut + init (escposts)
# a second slip in the same job (like a work ticket)
w(bytes([27, 116, 19])); w(bytes([27, 33, 0x10])); line("KÜCHE  Tisch 5"); w(bytes([27, 33, 0]))
line("1x Frühstück Variante B")
line("   ohne Zwiebeln")
w(bytes([29, 86, 66, 10, 27, 64]))

if len(sys.argv) > 1:
    open(sys.argv[1], "wb").write(out)
else:
    sys.stdout.buffer.write(out)
