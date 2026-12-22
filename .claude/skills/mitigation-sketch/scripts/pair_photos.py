#!/usr/bin/env python3
"""Put job photos side by side, whole or cropped, to read layout and equipment.

Usage:
    python3 pair_photos.py <job_dir> 59-24 49-50                 # whole photos, by number
    python3 pair_photos.py <job_dir> 59:.36,.2,.72,.36-42:0,.6,1,1  # crops: left,top,right,bottom as 0-1

Reads <job_dir>/img/NN_*.jpg, writes <job_dir>/pairs/<n>.jpg and prints each path.
"""
import glob
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageOps


def load(job, spec):
    num, _, box = spec.partition(":")
    hits = glob.glob(os.path.join(job, "img", f"{int(num):02d}_*"))
    if not hits:
        sys.exit(f"photo {num} not found in {job}/img")
    im = ImageOps.exif_transpose(Image.open(hits[0])).convert("RGB")
    if box:
        a, b, c, d = (float(v) for v in box.split(","))
        im = im.crop((int(a * im.width), int(b * im.height), int(c * im.width), int(d * im.height)))
    s = min(1000 / im.width, 1150 / im.height)
    return im.resize((round(im.width * s), round(im.height * s)))


def make(args):
    job, spec = args
    ims = [load(job, p) for p in spec.split("-")]
    sheet = Image.new("RGB", (sum(i.width for i in ims) + 10 * (len(ims) - 1), max(i.height for i in ims)), "white")
    x = 0
    for im in ims:
        sheet.paste(im, (x, 0))
        x += im.width + 10
    path = os.path.join(job, "pairs", re.sub(r"[^0-9-]+", "_", spec) + ".jpg")
    sheet.save(path, quality=87)
    return path


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    os.makedirs(os.path.join(sys.argv[1], "pairs"), exist_ok=True)
    with ThreadPoolExecutor(4) as ex:
        print("\n".join(ex.map(make, [(sys.argv[1], s) for s in sys.argv[2:]])))
