"""Helpers to draw a mitigation sketch into a SimpleWorks floor (overlay JSON).

Usage (see SKILL.md section 5):
    from sw_overlay import Floor, put_overlay
    f = Floor(floor_id, ox=100, oy=80)        # feet -> canvas px: ox + ft*20
    f.wall((0,0),(12,0)); f.poly(10.7,3.2,12.42,9,90.0,1,'Poly A + zipper')
    f.path([(13.6,18.8),(5.5,15.0),(5.5,9.4)])  # paper strips along a run, 3' wide
    put_overlay(f)                              # PUT /sketch/floors/{id}/overlay (replaces ALL elements)
Coordinates are feet, x east, y south. Konva rotation is clockwise degrees around the element's x,y.
- Floor protection: rect paper_width x length from x,y; local +y runs along the strip. SF = width x length.
- Containment: a line of length_ft from x,y along local +x; zippers are spaced evenly along it (1 = middle).
- Demo area: rect dimension1_ft (x) x dimension2_ft (y). Wall demo: render_mode line, length dimension1_ft, height_ft.
"""
import json, math, uuid, subprocess
S=20.0
def nid(): return str(uuid.uuid4())
def r2(v): return round(v,2)

class Floor:
    def __init__(s, fid, ox=0, oy=0):
        s.fid=fid; s.ox=ox; s.oy=oy
        s.o={k:[] for k in ['demolition_zones','equipment_placements','containment_zones','floor_protections','content_protections','content_manipulations','text_annotations','shapes','walls','rooms']}
    def P(s,x,y): return (s.ox+x*S, s.oy+y*S)   # feet -> canvas px
    def wall(s,a,b):
        (x1,y1),(x2,y2)=s.P(*a),s.P(*b)
        s.o['walls'].append(dict(id=nid(),floor_sketch_id=s.fid,start_x=x1,start_y=y1,end_x=x2,end_y=y2,thickness=4.0,color='#333333',length_ft=r2(math.hypot(x2-x1,y2-y1)/S)))
    def text(s,x,y,t,size=13,color='#333333',bold=False):
        X,Y=s.P(x,y); s.o['text_annotations'].append(dict(id=nid(),floor_sketch_id=s.fid,x=X,y=Y,text=t,font_size=size,color=color,bold=bold))
    def shape(s,preset,x,y,w,h,label,fill,stroke):
        X,Y=s.P(x,y); s.o['shapes'].append(dict(id=nid(),floor_sketch_id=s.fid,preset_id=preset,shape_type='rectangle',x=X,y=Y,width=w*S,height=h*S,rotation=0.0,fill_color=fill,stroke_color=stroke,stroke_width=2.0,opacity=0.7,label=label,flip_x=False,door_type=None))
    def demo(s,mat,surface,color,x,y,d1,d2,sqft,rot=0.0,**kw):
        X,Y=s.P(x,y); z=dict(material_type=mat,surface=surface,color=color,x=X,y=Y,dimension1_ft=d1,dimension2_ft=d2,rotation=rot,calculated_sqft=r2(sqft),display_order=len(s.o['demolition_zones']))
        z.update(kw); s.o['demolition_zones'].append(z)
    def wall_demo(s,x,y,length,height,rot,label=None):
        s.demo('wall_drywall','wall','#FFB6C1',x,y,length,0,length*height,rot,height_ft=height,render_mode='line',label=label)
    def poly(s,x,y,length,height,rot,zippers,label=None):
        X,Y=s.P(x,y); s.o['containment_zones'].append(dict(id=nid(),floor_sketch_id=s.fid,containment_type='Containment',x=X,y=Y,length_ft=length,height_ft=height,rotation=rot,calculated_sqft=r2(length*height),color='#0066FF',label=label,zipper_count=zippers))
    def strip(s,p,q,w=3.0,stair=False):
        dx,dy=q[0]-p[0],q[1]-p[1]; L=math.hypot(dx,dy); th=math.atan2(-dx,dy)
        ox,oy=p[0]-w/2*math.cos(th),p[1]-w/2*math.sin(th); X,Y=s.P(ox,oy)
        s.o['floor_protections'].append(dict(id=nid(),floor_sketch_id=s.fid,protection_type='Heavy duty paper & tape',paper_width_ft=w,x=X,y=Y,length_ft=r2(L),rotation=r2(math.degrees(th)),calculated_sqft=r2(w*r2(L)),color='#FF8C00' if stair else '#FFD700',is_stair=stair))
    def move(s,typ,x,y,w,l,hours):
        """Content manipulation: rect w x l ft at (x,y) ft; typ 'Move within room' | 'Move out' | 'Move back'."""
        X,Y=s.P(x,y); s.o['content_manipulations'].append(dict(id=nid(),floor_sketch_id=s.fid,manipulation_type=typ,x=X,y=Y,width_ft=w,length_ft=l,rotation=0.0,hours=hours,color='#F97316'))
    def path(s,pts,w=3.0):
        for a,b in zip(pts,pts[1:]): s.strip(a,b,w)
    def equip(s,kind,x,y,label=None,raw=False):
        X,Y=(x,y) if raw else s.P(x,y)
        shape={'air_mover':'circle','air_scrubber':'triangle','dehumidifier':'cylinder'}[kind]
        color={'air_mover':'#4169E1','air_scrubber':'#191970','dehumidifier':'#228B22'}[kind]
        s.o['equipment_placements'].append(dict(id=nid(),floor_sketch_id=s.fid,equipment_type=kind,x=X,y=Y,icon_shape=shape,color=color,label=label))



def put_overlay(floor, base="https://mjestimate-backend.onrender.com/api/water-mitigation/sketch"):
    """Replace every overlay element of the floor. Back up the floor's current overlay_data first."""
    body = dict(floor.o, element_order=None)
    r = subprocess.run(["curl", "-s", "-w", "\n%{http_code}", "-X", "PUT", "-H", "Content-Type: application/json",
                        "--data-binary", "@-", f"{base}/floors/{floor.fid}/overlay"],
                       input=json.dumps(body), capture_output=True, text=True)
    code = r.stdout.rsplit("\n", 1)[-1]
    if code != "200":
        raise RuntimeError(f"overlay PUT failed {code}: {r.stdout[:500]}")
    return code
