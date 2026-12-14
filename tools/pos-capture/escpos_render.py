#!/usr/bin/env python3
"""
ESC/POS -> PDF / PNG / text renderer for captured receipt jobs (TEST TOOL).

Input : a raw ESC/POS job as the Javaprinter sends it to a CUPS queue (<name>.bin)
Output: <name>.pdf  (one long page, 80 mm paper width, 203 dpi, true size)
        <name>.png  (same image, for previews)
        <name>.txt  (decoded text, images/QR/barcodes as placeholders, cuts as separator lines)

Paper: 80 mm roll, 72 mm printable = 576 dots at 203 dpi (Epson TM-T20II class). Font A cell 12x24 dots
(48 columns max), font B cell 9x24. Never used on production; never talks to a printer.
Supported: text, code pages (ESC t), bold, underline, reverse, size multipliers (ESC ! / GS !), alignment,
line spacing, feeds, raster images (GS v 0), bit images (ESC * 0/1/32/33), QR codes (GS ( k), cut (GS V).
Placeholders: NV logo (GS ( L), barcodes (GS k), unknown graphics.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

try:
    import qrcode
    from qrcode.constants import ERROR_CORRECT_M
except Exception:  # QR drawing is optional
    qrcode = None

DPI = 203
PRINT_DOTS = 576                 # 72 mm printable
PAGE_DOTS = 640                  # 80 mm paper (about 631 dots) with a small side margin
MARGIN = (PAGE_DOTS - PRINT_DOTS) // 2
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
CODEPAGES = {0: "cp437", 2: "cp850", 3: "cp860", 4: "cp863", 5: "cp865", 16: "cp1252",
             17: "cp866", 18: "cp852", 19: "cp858"}
MAX_PAGE_PX = 30000              # PDF pages are limited to 200 inch; longer jobs are split


class Renderer:
    def __init__(self):
        self.fonts = {}
        self.glyphs = {}
        self.lines = []          # list of PIL 'L' images, each PRINT_DOTS wide
        self.text = []           # parallel plain-text lines
        self.reset()
        self.items = []          # current line: ('g', mask, w, h, flags, ch) | ('i', mask, w, h, label)
        self.line_text = ""

    # ---------- state ----------
    def reset(self):
        self.codepage = "cp437"
        self.align = 0
        self.bold = False
        self.underline = False
        self.reverse = False
        self.wm = 1
        self.hm = 1
        self.font_b = False
        self.spacing = 30
        self.qr_data = b""
        self.qr_size = 4

    # ---------- glyphs ----------
    def font(self, bold, size):
        key = (bold, size)
        if key not in self.fonts:
            self.fonts[key] = ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)
        return self.fonts[key]

    def glyph(self, ch):
        cw, chh, size = (9, 24, 16) if self.font_b else (12, 24, 20)
        key = (ch, self.bold, self.wm, self.hm, self.font_b)
        g = self.glyphs.get(key)
        if g is None:
            base = Image.new("L", (cw, chh), 0)
            d = ImageDraw.Draw(base)
            d.text((cw / 2, chh / 2), ch, font=self.font(self.bold, size), fill=255, anchor="mm")
            g = base.resize((cw * self.wm, chh * self.hm), Image.NEAREST) if (self.wm, self.hm) != (1, 1) else base
            self.glyphs[key] = g
        return g

    def put_char(self, b):
        try:
            ch = bytes([b]).decode(self.codepage)
        except Exception:
            ch = "?"
        g = self.glyph(ch)
        self.items.append(("g", g, g.width, g.height, (self.underline, self.reverse), ch))
        self.line_text += ch

    def put_image(self, mask, label):
        self.items.append(("i", mask, mask.width, mask.height, None, label))
        self.line_text += label

    def placeholder(self, label):
        font = self.font(False, 16)
        w = max(len(label) * 10 + 16, 60)
        m = Image.new("L", (w, 28), 0)
        d = ImageDraw.Draw(m)
        d.rectangle([0, 0, w - 1, 27], outline=255)
        d.text((w / 2, 14), label, font=font, fill=255, anchor="mm")
        return m

    # ---------- lines ----------
    def flush(self, blank_ok=True):
        if not self.items:
            if blank_ok:
                self.lines.append(Image.new("L", (PRINT_DOTS, self.spacing), 255))
                self.text.append("")
            return
        total = sum(it[2] for it in self.items)
        h = max(it[3] for it in self.items)
        line_h = max(h, self.spacing)
        img = Image.new("L", (PRINT_DOTS, line_h), 255)
        x = {0: 0, 1: (PRINT_DOTS - total) // 2, 2: PRINT_DOTS - total}.get(self.align, 0)
        x = max(0, x)
        for kind, mask, w, gh, flags, _ in self.items:
            y = h - gh
            if kind == "g" and flags[1]:                     # reverse: black cell, white glyph
                img.paste(0, (x, y, x + w, y + gh))
                img.paste(255, (x, y), mask)
            else:
                img.paste(0, (x, y), mask)
            if kind == "g" and flags[0]:                     # underline
                ImageDraw.Draw(img).line([(x, y + gh - 2), (x + w, y + gh - 2)], fill=0, width=2)
            x += w
        self.lines.append(img)
        cols = 48
        t = self.line_text.rstrip()
        t = {0: t, 1: t.center(cols).rstrip(), 2: t.rjust(cols)}.get(self.align, t)
        self.text.append(t)
        self.items, self.line_text = [], ""

    def feed_dots(self, dots):
        self.flush(blank_ok=False)
        if dots > 0:
            self.lines.append(Image.new("L", (PRINT_DOTS, dots), 255))
            self.text.append("")

    def cut(self):
        self.flush(blank_ok=False)
        sep = Image.new("L", (PRINT_DOTS, 22), 255)
        d = ImageDraw.Draw(sep)
        for x in range(0, PRINT_DOTS, 16):
            d.line([(x, 11), (x + 8, 11)], fill=0, width=1)
        self.lines.append(sep)
        self.text.append("-" * 20 + " cut " + "-" * 20)

    # ---------- images ----------
    @staticmethod
    def bits_to_mask(width_px, rows, data, row_bytes):
        img = Image.frombytes("1", (row_bytes * 8, rows), bytes(data[: row_bytes * rows]))
        return img.convert("L").crop((0, 0, width_px, rows))   # bit 1 = ink = 255

    def esc_star(self, m, n, data):
        tall = m in (32, 33)
        bpc = 3 if tall else 1
        h = 24 if tall else 8
        img = Image.new("L", (max(n, 1), h), 0)
        px = img.load()
        for c in range(n):
            for k in range(bpc):
                idx = c * bpc + k
                if idx >= len(data):
                    break
                v = data[idx]
                for bit in range(8):
                    if v & (0x80 >> bit):
                        px[c, k * 8 + bit] = 255
        self.put_image(img, "")

    def draw_qr(self):
        if qrcode is None or not self.qr_data:
            self.put_image(self.placeholder("[QR]"), "[QR]")
            return
        try:
            q = qrcode.QRCode(error_correction=ERROR_CORRECT_M, box_size=1, border=0)
            q.add_data(self.qr_data)
            q.make(fit=True)
            mtx = q.get_matrix()
            s = max(2, min(self.qr_size, 8))
            n = len(mtx)
            img = Image.new("L", (n * s, n * s), 0)
            d = ImageDraw.Draw(img)
            for r, row in enumerate(mtx):
                for c, v in enumerate(row):
                    if v:
                        d.rectangle([c * s, r * s, c * s + s - 1, r * s + s - 1], fill=255)
            # a QR code occupies its own block: flush text, draw, no extra spacing
            self.flush(blank_ok=False)
            self.put_image(img, "[QR: " + self.qr_data[:60].decode("latin1", "replace") + "]")
            self.flush(blank_ok=False)
        except Exception:
            self.put_image(self.placeholder("[QR]"), "[QR]")

    # ---------- command interpreter ----------
    def run(self, data):
        n = len(data)
        i = 0
        while i < n:
            b = data[i]
            if b == 0x1B:
                i = self.esc(data, i + 1)
            elif b == 0x1D:
                i = self.gs(data, i + 1)
            elif b == 0x1C:
                i += 2                                    # FS command: skip command byte + 1
            elif b == 0x0A:
                self.flush()
                i += 1
            elif b == 0x09:
                self.put_char(0x20)
                i += 1
            elif b < 0x20:
                i += 1
            else:
                self.put_char(b)
                i += 1
        self.flush(blank_ok=False)

    def arg(self, data, i, k=1):
        return data[i:i + k]

    def esc(self, d, i):
        if i >= len(d):
            return i
        c = d[i]
        i += 1
        one = lambda: (d[i] if i < len(d) else 0)
        if c == 0x40:                                     # ESC @
            self.flush(blank_ok=False)
            self.reset()
            return i
        if c == 0x21:                                     # ESC ! n
            v = one()
            self.font_b = bool(v & 1)
            self.bold = bool(v & 8)
            self.hm = 2 if v & 16 else 1
            self.wm = 2 if v & 32 else 1
            self.underline = bool(v & 128)
            return i + 1
        if c == 0x45 or c == 0x47:                        # ESC E / ESC G
            self.bold = bool(one() & 1)
            return i + 1
        if c == 0x2D:                                     # ESC - n
            self.underline = bool(one() & 3)
            return i + 1
        if c == 0x61:                                     # ESC a n
            v = one()
            self.align = {0: 0, 48: 0, 1: 1, 49: 1, 2: 2, 50: 2}.get(v, 0)
            return i + 1
        if c == 0x4D:                                     # ESC M n
            self.font_b = one() in (1, 49)
            return i + 1
        if c == 0x74:                                     # ESC t n
            self.codepage = CODEPAGES.get(one(), "cp437")
            return i + 1
        if c == 0x32:                                     # ESC 2
            self.spacing = 30
            return i
        if c == 0x33:                                     # ESC 3 n
            self.spacing = max(1, one())
            return i + 1
        if c == 0x64:                                     # ESC d n
            self.flush(blank_ok=False)
            for _ in range(one()):
                self.flush()
            return i + 1
        if c == 0x4A:                                     # ESC J n
            self.feed_dots(one())
            return i + 1
        if c == 0x70:                                     # ESC p m t1 t2 (drawer kick)
            return i + 3
        if c == 0x2A and i + 2 < len(d):                  # ESC * m nL nH data
            m, nl, nh = d[i], d[i + 1], d[i + 2]
            cols = nl + nh * 256
            per = 3 if m in (32, 33) else 1
            data = d[i + 3:i + 3 + cols * per]
            self.esc_star(m, cols, data)
            return i + 3 + cols * per
        if c in (0x52, 0x56, 0x3D, 0x7B, 0x20, 0x69, 0x6D):  # ESC R/V/=/{/SP/i/m: one argument
            return i + 1
        if c in (0x24, 0x5C):                             # ESC $ / ESC \ : two arguments
            return i + 2
        return i

    def gs(self, d, i):
        if i >= len(d):
            return i
        c = d[i]
        i += 1
        one = lambda: (d[i] if i < len(d) else 0)
        if c == 0x21:                                     # GS ! n
            v = one()
            self.wm = (v >> 4 & 7) + 1
            self.hm = (v & 7) + 1
            return i + 1
        if c == 0x42:                                     # GS B n
            self.reverse = bool(one() & 1)
            return i + 1
        if c == 0x56:                                     # GS V m [n]
            m = one()
            i += 1
            if m in (65, 66, 97, 98):
                i += 1
            self.cut()
            return i
        if c in (0x48, 0x68, 0x77, 0x66, 0x61, 0x72, 0x49, 0x50):   # one argument
            return i + 1
        if c in (0x4C, 0x57):                             # GS L / GS W: two arguments
            return i + 2
        if c == 0x76 and i + 5 < len(d):                  # GS v 0 m xL xH yL yH data
            m = d[i + 1]
            xl, xh, yl, yh = d[i + 2], d[i + 3], d[i + 4], d[i + 5]
            rb, rows = xl + xh * 256, yl + yh * 256
            data = d[i + 6:i + 6 + rb * rows]
            self.flush(blank_ok=False)
            mask = self.bits_to_mask(rb * 8, rows, data, rb)
            if m & 1:
                mask = mask.resize((mask.width * 2, mask.height), Image.NEAREST)
            if m & 2:
                mask = mask.resize((mask.width, mask.height * 2), Image.NEAREST)
            self.put_image(mask, "[image %dx%d]" % (mask.width, mask.height))
            self.flush(blank_ok=False)
            return i + 6 + rb * rows
        if c == 0x6B:                                     # GS k barcode
            m = one()
            i += 1
            if m <= 6:
                j = i
                while j < len(d) and d[j] != 0:
                    j += 1
                code = d[i:j].decode("latin1", "replace")
                i = j + 1
            else:
                ln = one()
                code = d[i + 1:i + 1 + ln].decode("latin1", "replace")
                i += 1 + ln
            self.flush(blank_ok=False)                    # a barcode is its own block, like the QR code
            self.put_image(self.placeholder("[BARCODE " + code[:24] + "]"), "[BARCODE %s]" % code)
            self.flush(blank_ok=False)
            return i
        if c == 0x28 and i + 2 < len(d):                  # GS ( x pL pH ...
            sub = d[i]
            ln = d[i + 1] + d[i + 2] * 256
            body = d[i + 3:i + 3 + ln]
            nxt = i + 3 + ln
            if sub == 0x6B and len(body) >= 2:            # GS ( k : 2D codes
                cn, fn = body[0], body[1]
                if cn == 49 and fn == 80:                 # store QR data (cn fn m data)
                    self.qr_data = bytes(body[3:])
                elif cn == 49 and fn == 67 and len(body) >= 3:
                    self.qr_size = body[2]
                elif cn == 49 and fn == 81:               # print the stored QR code
                    self.draw_qr()
            elif sub == 0x4C:                             # GS ( L : NV graphics (logo) etc.
                self.flush(blank_ok=False)
                self.put_image(self.placeholder("[LOGO]"), "[LOGO]")
                self.flush(blank_ok=False)
            return nxt
        return i

    # ---------- output ----------
    def pages(self):
        total = sum(l.height for l in self.lines) + 40
        page = Image.new("L", (PAGE_DOTS, max(total, 64)), 255)
        y = 20
        for ln in self.lines:
            page.paste(ln, (MARGIN, y))
            y += ln.height
        pages = []
        if page.height <= MAX_PAGE_PX:
            pages.append(page)
        else:
            for top in range(0, page.height, MAX_PAGE_PX):
                pages.append(page.crop((0, top, PAGE_DOTS, min(top + MAX_PAGE_PX, page.height))))
        return pages


def render_file(path):
    base = path[:-4] if path.endswith(".bin") else path
    with open(path, "rb") as f:
        data = f.read()
    r = Renderer()
    err = None
    try:
        r.run(data)
    except Exception as e:                                # never lose the text we already have
        err = e
        r.flush(blank_ok=False)
    with open(base + ".txt", "w", encoding="utf-8") as f:
        f.write("\n".join(r.text).rstrip() + "\n")
        if err:
            f.write("\n[render error: %r]\n" % (err,))
    pages = r.pages()
    pages[0].save(base + ".png")
    if len(pages) == 1:
        pages[0].save(base + ".pdf", "PDF", resolution=float(DPI))
    else:
        pages[0].save(base + ".pdf", "PDF", resolution=float(DPI), save_all=True, append_images=pages[1:])
    return err is None


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: escpos_render.py JOB.bin", file=sys.stderr)
        sys.exit(2)
    sys.exit(0 if render_file(sys.argv[1]) else 1)
