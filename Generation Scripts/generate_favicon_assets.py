#!/usr/bin/env python3
"""Generate German Bridge favicon and app icon assets.

This script intentionally uses only the Python standard library so a future
agent can regenerate the raster assets without installing image tooling.
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path
from typing import Iterable


ROOT = Path(__file__).resolve().parents[1]
PUBLIC_DIR = ROOT / "public"

BG = (6, 63, 49, 255)
ICON = (255, 247, 222, 255)
ACCENT = (214, 168, 76, 255)
TRANSPARENT = (0, 0, 0, 0)

SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="German Bridge">
  <rect width="64" height="64" rx="14" fill="#063f31"/>
  <g transform="translate(8 8)">
    <path d="M43 6H46V42H43V6Z" fill="#d6a84c"/>
    <path fill-rule="evenodd" clip-rule="evenodd" d="M34 2C37.3137 2 40 4.68629 40 8V40C40 43.3137 37.3137 46 34 46H12C8.68629 46 6 43.3137 6 40V8C6 4.68629 8.68629 2 12 2H34ZM30 41H35V38H30V41ZM27.7744 16C25.7472 16 24.2329 17.2701 23 18.6953C21.7692 17.268 20.2528 16 18.2256 16C15.1495 16 12.6563 18.4906 12.6562 21.5625C12.6562 26.8169 20.7058 32.5496 23 33.584C25.2942 32.5496 33.3438 26.8169 33.3438 21.5625C33.3437 18.4906 30.8484 16 27.7744 16ZM11 7V10H16V7H11Z" fill="#fff7de"/>
  </g>
</svg>
"""


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def in_rounded_rect(
    x: float,
    y: float,
    left: float,
    top: float,
    right: float,
    bottom: float,
    radius: float,
) -> bool:
    if x < left or x > right or y < top or y > bottom:
        return False
    cx = clamp(x, left + radius, right - radius)
    cy = clamp(y, top + radius, bottom - radius)
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius**2


def in_rect(x: float, y: float, left: float, top: float, right: float, bottom: float) -> bool:
    return left <= x <= right and top <= y <= bottom


def cubic(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    t: float,
) -> tuple[float, float]:
    u = 1 - t
    return (
        u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0],
        u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1],
    )


def flatten_cubics(
    start: tuple[float, float],
    curves: Iterable[
        tuple[tuple[float, float], tuple[float, float], tuple[float, float]]
    ],
    steps: int = 16,
) -> list[tuple[float, float]]:
    points = [start]
    current = start
    for c1, c2, end in curves:
        for step in range(1, steps + 1):
            points.append(cubic(current, c1, c2, end, step / steps))
        current = end
    return points


HEART = flatten_cubics(
    (35.7744, 24.0),
    [
        ((33.7472, 24.0), (32.2329, 25.2701), (31.0, 26.6953)),
        ((29.7692, 25.268), (28.2528, 24.0), (26.2256, 24.0)),
        ((23.1495, 24.0), (20.6563, 26.4906), (20.6562, 29.5625)),
        ((20.6562, 34.8169), (28.7058, 40.5496), (31.0, 41.584)),
        ((33.2942, 40.5496), (41.3438, 34.8169), (41.3438, 29.5625)),
        ((41.3437, 26.4906), (38.8484, 24.0), (35.7744, 24.0)),
    ],
)


def in_polygon(x: float, y: float, polygon: list[tuple[float, float]]) -> bool:
    inside = False
    j = len(polygon) - 1
    for i, point in enumerate(polygon):
        xi, yi = point
        xj, yj = polygon[j]
        crosses = (yi > y) != (yj > y)
        if crosses:
            x_at_y = (xj - xi) * (y - yi) / (yj - yi) + xi
            if x < x_at_y:
                inside = not inside
        j = i
    return inside


def color_at(x: float, y: float) -> tuple[int, int, int, int]:
    if not in_rounded_rect(x, y, 0, 0, 64, 64, 14):
        return TRANSPARENT

    color = BG
    if in_rect(x, y, 51, 14, 54, 50):
        color = ACCENT
    if in_rounded_rect(x, y, 14, 10, 48, 54, 6):
        color = ICON
    if (
        in_rect(x, y, 19, 15, 24, 18)
        or in_rect(x, y, 38, 46, 43, 49)
        or in_polygon(x, y, HEART)
    ):
        color = BG
    return color


def render_rgba(size: int, supersample: int = 4) -> bytes:
    pixels = bytearray()
    samples = supersample * supersample
    for py in range(size):
        for px in range(size):
            totals = [0, 0, 0, 0]
            for sy in range(supersample):
                for sx in range(supersample):
                    x = (px + (sx + 0.5) / supersample) * 64 / size
                    y = (py + (sy + 0.5) / supersample) * 64 / size
                    sample = color_at(x, y)
                    for channel in range(4):
                        totals[channel] += sample[channel]
            pixels.extend(round(channel / samples) for channel in totals)
    return bytes(pixels)


def png_chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + kind
        + payload
        + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    )


def png_bytes(size: int) -> bytes:
    rgba = render_rgba(size)
    stride = size * 4
    raw = b"".join(b"\x00" + rgba[row : row + stride] for row in range(0, len(rgba), stride))
    return b"".join(
        [
            b"\x89PNG\r\n\x1a\n",
            png_chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)),
            png_chunk(b"IDAT", zlib.compress(raw, 9)),
            png_chunk(b"IEND", b""),
        ]
    )


def write_ico(path: Path, sizes: tuple[int, ...] = (16, 32, 48)) -> None:
    images = [(size, png_bytes(size)) for size in sizes]
    offset = 6 + 16 * len(images)
    entries = []
    payloads = []
    for size, image in images:
        width = 0 if size >= 256 else size
        entries.append(
            struct.pack(
                "<BBBBHHII",
                width,
                width,
                0,
                0,
                1,
                32,
                len(image),
                offset,
            )
        )
        payloads.append(image)
        offset += len(image)

    path.write_bytes(struct.pack("<HHH", 0, 1, len(images)) + b"".join(entries) + b"".join(payloads))


def main() -> None:
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    (PUBLIC_DIR / "favicon.svg").write_text(SVG, encoding="utf-8")
    for filename, size in {
        "favicon-48x48.png": 48,
        "apple-touch-icon.png": 180,
        "icon-192.png": 192,
        "icon-512.png": 512,
    }.items():
        (PUBLIC_DIR / filename).write_bytes(png_bytes(size))
    write_ico(PUBLIC_DIR / "favicon.ico")
    print("Generated favicon.svg, favicon.ico, favicon-48x48.png, apple-touch-icon.png, icon-192.png, and icon-512.png")


if __name__ == "__main__":
    main()
