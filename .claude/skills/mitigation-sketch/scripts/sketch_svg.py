#!/usr/bin/env python3
"""Drawing helpers for the sketch PNG (SKILL.md section 4). Coordinates are feet, y down.

    from sketch_svg import Sketch, legend, render
    s = Sketch(px_per_ft=40, ox=-14, oy=-11, w=26, h=18)   # ox, oy = feet at the top-left corner
    s.rect(0, 0, 12, 9, '#fff'); s.wall([(0, 0), (12, 0)])
    s.demo([(0, 0), (4, 0)]); s.ceiling(5, 0, 6.9, 7.3); s.floor(0, 0, 7.4, 4.7)
    s.paper([(1, 1), (9, 1), (9, 4), (1, 4)]); s.num(5, 2.5, 1)
    s.poly([(0, 6), (8, 6)]); s.zipper(4, 6); s.am(3, 3); s.dh(4, 3)
    s.label(8, 3, "Drywall 4' x 2'\\n= 8.0 SF [31]", '#be123c', to=(4, 0))
    s.fade(20, 0, 4, 9, 'right')                           # direction the photos don't show
    render('<h1>..</h1>' + legend() + s.svg(), 'out.png')  # also writes out.html, checks clipped labels

Draw in this order: floors, paper, cabinets, demo areas, walls, poly, fade, equipment, labels.
No Korean font is installed here, so keep text on the drawing in English.
"""
import html
import os
import subprocess

CSS = """body{margin:0;padding:26px;width:1500px;box-sizing:border-box;background:#eef1f5;font-family:"Liberation Sans",Arial,sans-serif;color:#1f2937}
h1{font-size:27px;margin:0 0 4px}h2{font-size:20px;margin:0 0 8px}svg{display:block}
.card{background:#fff;border:1px solid #d1d5db;border-radius:10px;padding:18px 20px;margin:0 0 18px}
.warn{background:#fef2f2;border:2px solid #dc2626;color:#7f1d1d;font-size:15px;line-height:1.45}
.row{display:flex;gap:20px;align-items:flex-start}.notes{font-size:14px;line-height:1.45;flex:1}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border:1px solid #d1d5db;padding:5px 8px;text-align:left}th{background:#f3f4f6}
.lg span{display:inline-flex;align-items:center;gap:6px;margin:3px 18px 3px 0;font-size:14px}.sw{width:26px;height:14px;display:inline-block}"""

DEFS = """<defs><pattern id="ceil" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="12" height="12" fill="#a855f7" fill-opacity=".13"/><line x1="0" y1="0" x2="0" y2="12" stroke="#7e22ce" stroke-width="2" stroke-opacity=".55"/></pattern>
<linearGradient id="fleft"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="fright"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient>
<linearGradient id="ftop" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="fbottom" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient></defs>"""


class Sketch:
    def __init__(s, px_per_ft, ox, oy, w, h):
        s.k, s.ox, s.oy, s.w, s.h, s.o = px_per_ft, ox, oy, w, h, []

    def X(s, x): return round((x - s.ox) * s.k, 1)
    def Y(s, y): return round((y - s.oy) * s.k, 1)
    def pts(s, p): return " ".join(f"{s.X(x)},{s.Y(y)}" for x, y in p)

    def rect(s, x, y, w, h, fill="none", stroke="none", sw=1, extra=""):
        s.o.append(f'<rect x="{s.X(x)}" y="{s.Y(y)}" width="{w * s.k:.1f}" height="{h * s.k:.1f}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}" {extra}/>')

    def line(s, p, stroke="#222", sw=5, extra=""):
        s.o.append(f'<polyline points="{s.pts(p)}" fill="none" stroke="{stroke}" stroke-width="{sw}" {extra}/>')

    # rooms
    def wall(s, p): s.line(p, "#333", 7)
    def opening(s, p): s.line(p, "#cbd5e1", 6)
    def fade(s, x, y, w, h, to): s.rect(x, y, w, h, f"url(#f{to})")

    # demo
    def demo(s, p): s.line(p, "#e11d48", 9)
    def floor(s, x, y, w, h, wood=False):
        s.rect(x, y, w, h, "#e9cfa8" if wood else "#f3d9a4", "#7c2d12" if wood else "#b45309", 2.5)
    def ceiling(s, x, y, w, h): s.rect(x, y, w, h, "url(#ceil)", "#7e22ce", 2.5, 'stroke-dasharray="7 4"')
    def source(s, x, y):
        s.o.append(f'<text x="{s.X(x)}" y="{s.Y(y) + 10}" font-size="30" fill="#dc2626" text-anchor="middle">&#9733;</text>')

    # protection and containment
    def paper(s, p):
        s.o.append(f'<polygon points="{s.pts(p)}" fill="#d9bc8c" fill-opacity=".85" stroke="#2563eb" stroke-width="2.5"/>')
    def stairs(s, x, y, w, n, tread=.88):
        for i in range(n):
            s.paper([(x, y + i * tread), (x + w, y + i * tread), (x + w, y + (i + 1) * tread), (x, y + (i + 1) * tread)])
    def poly(s, p): s.line(p, "#dc2626", 4, 'stroke-dasharray="11 6"')
    def _tag(s, x, y, t, body, size=14, fill="#fff"):
        s.o.append(f'<g transform="translate({s.X(x)},{s.Y(y)})">{body}<text y="5" font-size="{size}" font-weight="700" fill="{fill}" text-anchor="middle">{t}</text></g>')
    def zipper(s, x, y): s._tag(x, y, "Z", '<rect x="-10" y="-10" width="20" height="20" fill="#dc2626" rx="3"/>')
    def num(s, x, y, n): s._tag(x, y, n, '<circle r="12" fill="#1d4ed8" stroke="#fff" stroke-width="2"/>')

    # equipment
    def am(s, x, y): s._tag(x, y, "", '<polygon points="0,-13 13,10 -13,10" fill="#1d4ed8" stroke="#fff" stroke-width="2"/>')
    def axial(s, x, y): s._tag(x, y, "", '<polygon points="0,-14 14,0 0,14 -14,0" fill="#1d4ed8" stroke="#fff" stroke-width="2"/>')
    def dh(s, x, y): s._tag(x, y, "DH", '<rect x="-13" y="-13" width="26" height="26" fill="#0d9488" stroke="#fff" stroke-width="2"/>', 11)
    def scrubber(s, x, y): s._tag(x, y, "AS", '<circle r="14" fill="#0f766e" stroke="#fff" stroke-width="2"/>', 11)

    # text
    def text(s, x, y, t, size=13, fill="#222", bold=False):
        for i, l in enumerate(t.split("\n")):
            s.o.append(f'<text x="{s.X(x)}" y="{s.Y(y) + i * size * 1.25:.1f}" font-size="{size}" fill="{fill}" text-anchor="middle" font-weight="{700 if bold else 400}">{html.escape(l)}</text>')

    def label(s, x, y, t, color="#222", to=None, size=12):
        """Boxed label centered at x, y (first text line), with a leader to `to`."""
        lines = t.split("\n")
        w = max(map(len, lines)) * size * .55 + 12
        h = len(lines) * size * 1.25 + 6
        X, top = s.X(x), s.Y(y) - size - 2
        if to:
            tx, ty = s.X(to[0]), s.Y(to[1])
            s.o.append(f'<line x1="{X}" y1="{top + h / 2}" x2="{tx}" y2="{ty}" stroke="{color}" stroke-width="1.2"/><circle cx="{tx}" cy="{ty}" r="3" fill="{color}"/>')
        s.o.append(f'<rect class="lbl" x="{X - w / 2:.0f}" y="{top:.0f}" width="{w:.0f}" height="{h:.0f}" rx="4" fill="#fff" stroke="{color}" stroke-width=".8"/>')
        s.text(x, y, t, size, color, True)

    def svg(s):
        return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{s.w * s.k:.0f}" height="{s.h * s.k:.0f}" '
                f'font-family="Liberation Sans,Arial,sans-serif" style="flex-shrink:0">{DEFS}{"".join(s.o)}</svg>')


def legend():
    def sw(style): return f'<i class="sw" style="{style}"></i>'
    items = [(sw("background:#f3d9a4;border:2px solid #b45309"), "Carpet + pad removal"),
             (sw("background:#e9cfa8;border:2px solid #7c2d12"), "Wood floor removal"),
             (sw("background:#e11d48;height:8px"), "Drywall removal"),
             (sw("background:repeating-linear-gradient(45deg,#c084fc 0 3px,#f3e8ff 3px 8px);border:2px dashed #7e22ce"), "Ceiling demo"),
             (sw("height:0;border-top:4px dashed #dc2626"), "Containment poly"),
             (sw("background:#dc2626;width:16px;height:16px"), "Z = zipper door"),
             (sw("background:#d9bc8c;border:2px solid #2563eb"), "Floor protection (paper + tape)"),
             ('<b style="color:#1d4ed8">&#9650;</b>', "Air mover"), ('<b style="color:#1d4ed8">&#9670;</b>', "Axial air mover"),
             (sw("background:#0d9488;width:16px;height:16px"), "DH = dehumidifier"),
             (sw("background:#0f766e;width:16px;height:16px;border-radius:50%"), "AS = air scrubber"),
             ('<b style="color:#dc2626">&#9733;</b>', "Water source")]
    return '<div class="card lg">' + "".join(f"<span>{i}{t}</span>" for i, t in items) + "</div>"


SHOT = """const {chromium}=require('playwright');(async()=>{const [h,png]=process.argv.slice(1);const b=await chromium.launch();
const p=await b.newPage({viewport:{width:1500,height:900},deviceScaleFactor:2});await p.goto('file://'+h);
await p.screenshot({path:png,fullPage:true});
const bad=await p.evaluate(()=>{const out=[];document.querySelectorAll('svg').forEach((s,n)=>{const f=s.getBoundingClientRect();
const all=[...s.querySelectorAll('text')].map(t=>[t,t.getBoundingClientRect()]).filter(a=>a[1].width);
for(const [t,r] of all)if(r.left<f.left||r.right>f.right||r.top<f.top||r.bottom>f.bottom)out.push(`drawing ${n+1}: cut off "${t.textContent}"`);
const boxes=[...s.querySelectorAll('rect.lbl')].map(e=>e.getBoundingClientRect());
boxes.forEach((r,i)=>{if(r.left<f.left||r.right>f.right||r.top<f.top||r.bottom>f.bottom)out.push(`drawing ${n+1}: label ${i+1} box is cut off`);});
for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){const a=boxes[i],c=boxes[j];
if(Math.min(a.right,c.right)>Math.max(a.left,c.left)&&Math.min(a.bottom,c.bottom)>Math.max(a.top,c.top))out.push(`drawing ${n+1}: labels ${i+1} and ${j+1} overlap`);}});return out;});
console.log(bad.length?bad.join('\\n'):'No cut-off text or overlapping labels.');await b.close()})().catch(e=>{console.error(e.message);process.exit(1)})"""


def render(body, png):
    """Write <png> and the matching .html, and print text that is cut off or labels that overlap."""
    png = os.path.abspath(png)
    page = png[:-4] + ".html"
    with open(page, "w") as f:
        f.write(f'<!doctype html><meta charset="utf-8"><style>{CSS}</style>{body}')
    subprocess.run(["node", "-e", SHOT, page, png], check=True, timeout=60)
