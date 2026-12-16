"""Natural Earth 10m lakes -> small per-area JSON pieces for the app (public/lakes/).

Each piece: {"lakes": [[ring, hole, ...], ...]} with rings as flat [lon, lat, ...] lists in 1e-4 degree units.
index.json: {"cell": 10, "cells": {"x_y": [west, south, east, north]}} (degrees), so the app loads only nearby pieces.
"""
import json, math, os, sys

SRC, OUT = sys.argv[1], sys.argv[2]
TOL = 0.0012   # degrees (~130 m): about Natural Earth 10m's own precision
CELL = 10      # degrees per piece
Q = 10000      # coordinates stored as integers in 1e-4 degrees

def dp(pts, tol):
    if len(pts) < 4:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]; bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy)
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            d = abs(dy * (px - ax) - dx * (py - ay)) / L if L > 0 else math.hypot(px - ax, py - ay)
            if d > best:
                best, bi = d, i
        if best > tol:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]

def ring_out(r):
    r = dp(r, TOL)
    out, last = [], None
    for x, y in r:
        q = (round(x * Q), round(y * Q))
        if q != last:
            out += q; last = q
    if len(out) >= 2 and out[:2] == out[-2:]:
        out = out[:-2]  # the app closes rings itself
    return out if len(out) >= 6 else None

d = json.load(open(SRC, encoding='utf8'))
cells, kept, points = {}, 0, 0
for f in d['features']:
    g = f['geometry']
    if not g:
        continue
    polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
    for poly in polys:
        rings = [ring_out(r) for r in poly]
        if not rings[0]:
            continue
        rings = [rings[0]] + [h for h in rings[1:] if h]
        xs = rings[0][0::2]; ys = rings[0][1::2]
        w, e, s, n = min(xs) / Q, max(xs) / Q, min(ys) / Q, max(ys) / Q
        key = f"{math.floor(((w + e) / 2 + 180) / CELL)}_{math.floor(((s + n) / 2 + 90) / CELL)}"
        c = cells.setdefault(key, {'lakes': [], 'box': [w, s, e, n]})
        c['lakes'].append(rings)
        b = c['box']; c['box'] = [min(b[0], w), min(b[1], s), max(b[2], e), max(b[3], n)]
        kept += 1; points += sum(len(r) // 2 for r in rings)

os.makedirs(OUT, exist_ok=True)
total = 0
for key, c in cells.items():
    path = os.path.join(OUT, key + '.json')
    with open(path, 'w', encoding='utf8') as fh:
        json.dump({'lakes': c['lakes']}, fh, separators=(',', ':'))
    total += os.path.getsize(path)
index = {'cell': CELL, 'q': Q, 'cells': {k: [round(v, 4) for v in c['box']] for k, c in cells.items()}}
with open(os.path.join(OUT, 'index.json'), 'w', encoding='utf8') as fh:
    json.dump(index, fh, separators=(',', ':'))
print(f"polygons {kept}, points {points}, pieces {len(cells)}, total {total/1e6:.2f} MB, largest "
      f"{max(os.path.getsize(os.path.join(OUT, k + '.json')) for k in cells)/1e3:.0f} KB")
