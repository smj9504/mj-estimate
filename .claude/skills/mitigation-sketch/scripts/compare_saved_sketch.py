#!/usr/bin/env python3
"""Compare a job's saved SimpleWorks sketch with the demo measurement. Read-only.

Usage:
    python3 compare_saved_sketch.py <job_dir> [measurements.json]

<job_dir> is the folder made by fetch_job_photos.py (uses job.json).
measurements.json: one entry per line of the note, sizes in feet:
    [{"floor": "2nd Floor", "kind": "wall", "name": "Hall end wall", "a": 4.5, "b": 2}, ...]
    kind: wall (a = length, b = height), ceiling, carpet, wood_floor, tile, or any other
    material_type the editor uses. floor must match the sketch's floor label.

Prints every quantity in the saved sketch, then the differences, and writes
<job_dir>/saved_<floor>.png: the saved elements drawn over the background plan.
Do not run this when the user asked for a sketch made without looking at the saved one,
until that sketch is delivered.
"""
import base64
import html
import json
import os
import subprocess
import sys

HOST = "https://mjestimate-backend.onrender.com"
API = HOST + "/api/water-mitigation/sketch"


def curl(url, binary=False):
    r = subprocess.run(["curl", "-sf", "--max-time", "60", url], capture_output=True)
    if r.returncode:
        sys.exit(f"GET {url} failed (curl {r.returncode})")
    return r.stdout if binary else json.loads(r.stdout)


def kind_of(z):
    m = z.get("material_type") or ""
    if z.get("surface") == "wall" and "tile" not in m:
        return "wall"
    return m


def bounds(z, k):
    """Axis-aligned box of an unrotated floor/ceiling piece, else None."""
    if z.get("rotation") or z.get("render_mode") == "line":
        return None
    w = z.get("pixel_width") or (z.get("dimension1_ft") or 0) * k
    h = z.get("pixel_height") or (z.get("dimension2_ft") or 0) * k
    return z["x"], z["y"], z["x"] + w, z["y"] + h


def report(floors, meas):
    for f in floors:
        o, k = f["o"], f["scale_pixels_per_foot"]
        print(f"\n===== {f['floor_label']}")
        for z in o["demolition_zones"]:
            size = (f"{z['dimension1_ft']:.1f}' x {z.get('height_ft') or 0:g}' high" if z.get("render_mode") == "line"
                    else f"{z.get('dimension1_ft') or 0:.1f}' x {z.get('dimension2_ft') or 0:.1f}'")
            print(f"  demo {kind_of(z):12} {size:20} {z['calculated_sqft']:.1f} SF")
        for c in o["containment_zones"]:
            print(f"  containment {c['length_ft']:.1f}' x {c['height_ft']:g}'  {c['calculated_sqft']:.1f} SF, zippers {c.get('zipper_count') or 0}")
        for p in o["floor_protections"]:
            print(f"  protection {p['length_ft']:.1f}' x {p['paper_width_ft']:.1f}'  {p['calculated_sqft']:.1f} SF{' (stairs)' if p.get('is_stair') else ''}")
        for p in o["content_protections"]:
            print(f"  contents cover: {p.get('protection_type')} {p['calculated_sqft']:.1f} SF")
        eq = {}
        for e in o["equipment_placements"]:
            eq[e["equipment_type"]] = eq.get(e["equipment_type"], 0) + 1
        print("  equipment", eq or "none")
        print(f"  totals: containment {sum(c['calculated_sqft'] for c in o['containment_zones']):.1f} SF, "
              f"protection {sum(p['calculated_sqft'] for p in o['floor_protections']):.1f} SF")
        zs = [(z, bounds(z, k)) for z in o["demolition_zones"]]
        for i, (a, ba) in enumerate(zs):
            for b, bb in zs[i + 1:]:
                if ba and bb and a.get("surface") == b.get("surface"):
                    w, h = min(ba[2], bb[2]) - max(ba[0], bb[0]), min(ba[3], bb[3]) - max(ba[1], bb[1])
                    if w > 0 and h > 0 and w * h / k / k > 0.3:
                        print(f"  NOTE: two {kind_of(a)} pieces overlap by {w * h / k / k:.1f} SF (counted twice)")
    if not meas:
        return
    print("\n===== Saved sketch vs measurement (SF)")
    labels = {f["floor_label"] for f in floors}
    for m in meas:
        if m["floor"] not in labels:
            print(f"  MISSING FLOOR: {m['floor']} ({m['name']})")
    for f in floors:
        zs = f["o"]["demolition_zones"]
        ms = [m for m in meas if m["floor"] == f["floor_label"]]
        for kind in sorted({kind_of(z) for z in zs} | {m["kind"] for m in ms}):
            zk, mk = [z for z in zs if kind_of(z) == kind], [m for m in ms if m["kind"] == kind]
            s, t = sum(z["calculated_sqft"] for z in zk), sum(m["a"] * m["b"] for m in mk)
            flag = "ok" if abs(s - t) <= max(0.5, 0.03 * t) else "DIFFERENT"
            print(f"  {f['floor_label']:10} {kind:12} saved {s:7.1f} ({len(zk)} pcs)  measured {t:7.1f} ({len(mk)} pcs)  {s - t:+7.1f}  {flag}")
            hs = {z.get("height_ft") for z in zk if z.get("height_ft")}
            hm = {m["b"] for m in mk}
            if kind == "wall" and mk and hs - hm:
                print(f"      wall heights in sketch {sorted(hs)}, in note {sorted(hm)}")


def svg(f, bg):
    o, k, W, H = f["o"], f["scale_pixels_per_foot"], f["canvas_width"], f["canvas_height"]
    out = []
    if bg:
        # The editor fits the background inside the canvas, centered.
        out.append(f'<image x="{o.get("bg_offset_x") or 0}" y="{o.get("bg_offset_y") or 0}" width="{W}" height="{H}" '
                   f'preserveAspectRatio="xMidYMid meet" href="data:image/png;base64,{base64.b64encode(bg).decode()}"/>')

    def g(z, body, name=""):
        out.append(f'<g transform="translate({z["x"]},{z["y"]}) rotate({z.get("rotation") or 0})">{body}</g>'
                   f'<text x="{z["x"] + 2}" y="{z["y"] - 3}" font-size="9" font-weight="700" fill="#15803d">{html.escape(str(name))}</text>')

    def box(w, h, fill, st):
        return f'<rect width="{w}" height="{h}" fill="{fill}" fill-opacity=".35" stroke="{st}"/>'

    for p in o["floor_protections"]:
        g(p, box(p["paper_width_ft"] * k, p["length_ft"] * k, "#d9a441", "#1d4ed8"), f"{p['calculated_sqft']:.0f}")
    for p in o["content_protections"]:
        g(p, box(p["width_ft"] * k, p["length_ft"] * k, "#8b5cf6", "#8b5cf6"), "cover")
    for p in o["shapes"]:
        g(p, box(p["width"], p["height"], "#ccc", "#555"), p.get("label") or p.get("preset_id") or "")
    for w in o["walls"]:
        out.append(f'<line x1="{w["start_x"]}" y1="{w["start_y"]}" x2="{w["end_x"]}" y2="{w["end_y"]}" stroke="#333" stroke-width="4"/>')
    for z in o["demolition_zones"]:
        if z.get("render_mode") == "line":
            g(z, f'<line x2="{z["dimension1_ft"] * k}" stroke="#e11d48" stroke-width="6"/>', f"{z['calculated_sqft']:.1f}")
        else:
            w = z.get("pixel_width") or (z.get("dimension1_ft") or 0) * k
            h = z.get("pixel_height") or (z.get("dimension2_ft") or 0) * k
            g(z, box(w, h, "#a855f7" if z.get("surface") == "ceiling" else "#f97316", "#000"), f"{z['calculated_sqft']:.1f}")
    for c in o["containment_zones"]:
        n = c.get("zipper_count") or 0
        dots = "".join(f'<circle cx="{c["length_ft"] * k * (i + 1) / (n + 1)}" r="6" fill="red"/>' for i in range(n))
        g(c, f'<line x2="{c["length_ft"] * k}" stroke="red" stroke-width="4" stroke-dasharray="7 4"/>{dots}')
    for t in o["text_annotations"]:
        out.append(f'<text x="{t["x"]}" y="{t["y"]}" font-size="{t.get("font_size") or 12}">{html.escape(t.get("text") or "")}</text>')
    short = {"air_mover": "AM", "dehumidifier": "DH", "air_scrubber": "AS"}
    for e in o["equipment_placements"]:
        out.append(f'<circle cx="{e["x"]}" cy="{e["y"]}" r="9" fill="{"#2563eb" if e["equipment_type"] == "air_mover" else "#0d9488"}"/>'
                   f'<text x="{e["x"]}" y="{e["y"] + 3}" font-size="8" fill="#fff" text-anchor="middle">{short.get(e["equipment_type"], "?")}</text>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" '
            f'font-family="Arial" style="background:#fff;display:block">{"".join(out)}</svg>')


SHOT = """const {chromium}=require('playwright');(async()=>{const b=await chromium.launch();
const p=await b.newPage({viewport:{width:1300,height:1000},deviceScaleFactor:1.6});
for(const f of process.argv.slice(1)){await p.goto('file://'+f);await (await p.$('svg')).screenshot({path:f.replace(/html$/,'png')});}
await b.close()})().catch(e=>{console.error(e.message);process.exit(1)})"""

KEYS = ["demolition_zones", "containment_zones", "floor_protections", "content_protections",
        "equipment_placements", "shapes", "walls", "text_annotations"]


def main():
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    job_dir = os.path.abspath(sys.argv[1])
    job = json.load(open(os.path.join(job_dir, "job.json")))["id"]
    meas = json.load(open(sys.argv[2])) if len(sys.argv) == 3 else []
    floors = curl(f"{API}/jobs/{job}/floors")
    floors = floors if isinstance(floors, list) else floors.get("items", [])
    if not floors:
        sys.exit("No saved sketch floors on this job.")
    json.dump(floors, open(os.path.join(job_dir, "saved_floors.json"), "w"))
    pages = []
    for f in floors:
        f["o"] = {**{x: [] for x in KEYS}, **{a: b for a, b in (f.get("overlay_data") or {}).items() if b is not None}}
        url = f.get("background_image_url")
        bg = curl(url if url.startswith("http") else HOST + url, True) if url else None
        page = os.path.join(job_dir, "saved_" + f["floor_label"].replace(" ", "_") + ".html")
        open(page, "w").write('<!doctype html><body style="margin:0">' + svg(f, bg))
        pages.append(page)
    report(floors, meas)
    subprocess.run(["node", "-e", SHOT, *pages], check=True, timeout=60)
    print("\nDrawn:", ", ".join(p[:-4] + "png" for p in pages))


if __name__ == "__main__":
    main()
