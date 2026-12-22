#!/usr/bin/env python3
"""Download every photo of a SimpleWorks water mitigation job and build contact sheets.

Usage:
    python3 fetch_job_photos.py "<address or name search>" <out_dir>

Auth: the SimpleWorks auth token must be saved as a network secret (Bearer) for
mjestimate-backend.onrender.com. The proxy injects it; this script sends no token.
Uses curl so the request goes through the session's HTTPS proxy.

Output in <out_dir>:
    job.json       the matched job
    all.json       every photo record, sorted by captured_date
    list.txt       NN <tab> photo_id <tab> category <tab> captured_date
    img/NN_<category>.jpg    full-size photos
    sheets/sNN.jpg           6-up contact sheets labelled with the file name
    checks.txt               date problems to report (photos far from the job dates,
                             day-1/2/3 readings all taken on one day)
It never reads the job's saved sketch.
"""
import json
import os
import subprocess
import sys
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

API = "https://mjestimate-backend.onrender.com/api/water-mitigation"


def get_json(url):
    out = subprocess.run(["curl", "-s", "--max-time", "90", url], capture_output=True, text=True, check=True).stdout
    data = json.loads(out)
    if isinstance(data, dict) and data.get("detail"):
        sys.exit(f"API error for {url}: {data['detail']} (check the network secret for mjestimate-backend.onrender.com)")
    return data


def date_checks(ps):
    """Problems in the photo dates that an adjuster could question."""
    from collections import Counter
    from datetime import date
    days = [(i, date.fromisoformat(p["captured_date"][:10]), p.get("category") or "none")
            for i, p in enumerate(ps, 1) if p.get("captured_date")]
    if not days:
        return ["No captured dates on the photos."]
    counts = Counter(d for _, d, _ in days)
    out = ["Photos per date (UTC): " + ", ".join(f"{d}: {n}" for d, n in sorted(counts.items()))]
    main_day = counts.most_common(1)[0][0]
    far = [(i, d) for i, d, _ in days if abs((d - main_day).days) > 30]
    if far:
        out.append(f"WARNING: photos {[i for i, _ in far]} are more than 30 days from the main date {main_day}. "
                   "Confirm they belong to this job; leave them out of the counts until then.")
    far_ids = {i for i, _ in far}
    by_day = {}
    for i, d, cat in days:
        if cat.startswith("day-") and i not in far_ids:
            by_day.setdefault(cat, {}).setdefault(d, []).append(i)
    seen = {}
    for cat, ds in by_day.items():
        for d, ids in ds.items():
            seen.setdefault(d, {})[cat] = ids
    for d, cats in sorted(seen.items()):
        if len(cats) > 1:
            out.append(f"WARNING: readings filed as {', '.join(sorted(cats))} were all taken on {d}: "
                       + "; ".join(f"{c} {ids}" for c, ids in sorted(cats.items())))
    return out


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    query, out = sys.argv[1], sys.argv[2]
    os.makedirs(os.path.join(out, "img"), exist_ok=True)
    os.makedirs(os.path.join(out, "sheets"), exist_ok=True)

    jobs = get_json(f"{API}/jobs?search={urllib.parse.quote(query)}&active=false")["items"]
    if not jobs:
        jobs = get_json(f"{API}/jobs?search={urllib.parse.quote(query)}")["items"]
    if len(jobs) != 1:
        for j in jobs:
            print(j["id"], "|", j.get("property_address"), "|", j.get("homeowner_name"), "|", j.get("status"))
        sys.exit(f"{len(jobs)} jobs matched; narrow the search")
    job = jobs[0]
    json.dump(job, open(os.path.join(out, "job.json"), "w"), indent=1)
    print("Job:", job["id"], job.get("property_address"))

    photos, page = {}, 1
    while True:
        d = get_json(f"{API}/jobs/{job['id']}/photos?page={page}&page_size=200")
        for p in d["items"]:
            photos[p["id"]] = p
        if not d["items"] or page >= (d.get("total_pages") or page):
            break
        page += 1
    ps = sorted(photos.values(), key=lambda p: p.get("captured_date") or "")
    json.dump(ps, open(os.path.join(out, "all.json"), "w"))

    rows = []
    with open(os.path.join(out, "list.txt"), "w") as f:
        for i, p in enumerate(ps, 1):
            cat = p.get("category") or "none"
            f.write(f"{i:02d}\t{p['id']}\t{cat}\t{p.get('captured_date')}\n")
            rows.append((i, p["id"], cat))

    checks = date_checks(ps)
    with open(os.path.join(out, "checks.txt"), "w") as f:
        f.write("\n".join(checks) + "\n")
    print("\n".join(checks))

    def dl(row):
        i, pid, cat = row
        dest = os.path.join(out, "img", f"{i:02d}_{cat}.jpg")
        subprocess.run(["curl", "-s", "--max-time", "120", "-o", dest, f"{API}/photos/{pid}/download"], check=False)

    with ThreadPoolExecutor(8) as ex:
        list(ex.map(dl, rows))
    print(f"{len(ps)} photos downloaded")

    from PIL import Image, ImageDraw, ImageOps
    files = sorted(os.listdir(os.path.join(out, "img")))
    T, cols, rows_n = 560, 3, 2
    per = cols * rows_n
    for s in range(0, len(files), per):
        sheet = Image.new("RGB", (cols * T, rows_n * (T + 30)), "white")
        d = ImageDraw.Draw(sheet)
        for k, name in enumerate(files[s:s + per]):
            try:
                im = ImageOps.exif_transpose(Image.open(os.path.join(out, "img", name))).convert("RGB")
            except Exception:
                continue
            im.thumbnail((T, T))
            x, y = (k % cols) * T, (k // cols) * (T + 30)
            sheet.paste(im, (x + (T - im.width) // 2, y + 30 + (T - im.height) // 2))
            d.rectangle([x, y, x + T, y + 28], fill="black")
            d.text((x + 6, y + 8), name, fill="yellow")
        sheet.save(os.path.join(out, "sheets", f"s{s // per + 1:02d}.jpg"), quality=80)
    print("Contact sheets in", os.path.join(out, "sheets"))


if __name__ == "__main__":
    main()
