#!/usr/bin/env python3
"""Generate the extension icons. Pure stdlib: no Pillow needed.

Draws a rounded red square with a white "skip forward" glyph at 4x supersampling,
then downsamples each requested size.

Usage: python3 -I tools/gen_icons.py
"""

import os
import struct
import zlib

BG = (255, 0, 51)      # #ff0033
FG = (255, 255, 255)
SS = 4                 # supersampling factor per axis

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
SIZES = (16, 32, 48, 128)


def in_round_rect(u, v, radius):
    """Point-in-rounded-square test, u/v in [0,1]."""
    if u < 0.0 or u > 1.0 or v < 0.0 or v > 1.0:
        return False
    cx = min(max(u, radius), 1.0 - radius)
    cy = min(max(v, radius), 1.0 - radius)
    return (u - cx) ** 2 + (v - cy) ** 2 <= radius ** 2


def in_triangle(u, v, a, b, c):
    def cross(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    d1 = cross(a, b, (u, v))
    d2 = cross(b, c, (u, v))
    d3 = cross(c, a, (u, v))
    has_neg = d1 < 0 or d2 < 0 or d3 < 0
    has_pos = d1 > 0 or d2 > 0 or d3 > 0
    return not (has_neg and has_pos)


def glyph(u, v):
    """Skip-forward glyph: right-pointing triangle plus a vertical bar."""
    tri = in_triangle(u, v, (0.27, 0.25), (0.27, 0.75), (0.615, 0.50))
    bar = 0.655 <= u <= 0.735 and 0.25 <= v <= 0.75
    return tri or bar


def render(size):
    """Return RGBA bytes for one icon at `size` px."""
    n = size * SS
    buf = bytearray(size * size * 4)

    for y in range(size):
        for x in range(size):
            r = g = b = a = 0
            for sy in range(SS):
                for sx in range(SS):
                    u = (x * SS + sx + 0.5) / n
                    v = (y * SS + sy + 0.5) / n
                    if not in_round_rect(u, v, 0.22):
                        continue  # transparent outside the tile
                    if glyph(u, v):
                        r += FG[0]
                        g += FG[1]
                        b += FG[2]
                    else:
                        r += BG[0]
                        g += BG[1]
                        b += BG[2]
                    a += 255
            samples = SS * SS
            i = (y * size + x) * 4
            if a == 0:
                continue
            buf[i] = r // samples
            buf[i + 1] = g // samples
            buf[i + 2] = b // samples
            buf[i + 3] = a // samples

    return bytes(buf)


def write_png(path, size, rgba):
    raw = b"".join(
        b"\x00" + rgba[y * size * 4:(y + 1) * size * 4] for y in range(size)
    )

    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(
            ">I", zlib.crc32(body) & 0xFFFFFFFF
        )

    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as fh:
        fh.write(png)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size in SIZES:
        path = os.path.join(OUT_DIR, f"icon{size}.png")
        write_png(path, size, render(size))
        print(f"{path} ({os.path.getsize(path)} bytes)")


if __name__ == "__main__":
    main()
