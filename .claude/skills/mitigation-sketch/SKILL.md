---
name: mitigation-sketch
description: Use when the user asks for a water mitigation sketch built from a job's mitigation photos and demo measurements ("/mitigation-sketch 5859 Linden Creek", "mitigation 사진이랑 demo measurement로 sketch 그려줘", "containment, protection, equipment 위치랑 갯수 파악해줘"). Pulls the job's photos from SimpleWorks, works out containment and protection locations and SF, equipment counts and positions, and the type, location and area of each demo, then draws a schematic sketch per level and a quantity table. Can also tag the photos with level/room in SimpleWorks and add the job's sketch floors, and compare a saved SimpleWorks sketch with the measurements ("내가 그린 sketch와 비교해줘").
---

# Water mitigation sketch (photos + demo measurement → sketch)

Arguments: address or customer name. The user usually sends the demo measurement as a screenshot (e.g. `(carpet) floor: 12'5" x 8'6"`, `wall: 10'6" x 9 MINUS DOORWAY (3x8)`).

## What the user wants (fixed requirements)
- **Not a full floor plan.** Draw only enough to see containment and protection locations and SF, equipment counts and positions, the type, location and area of each demo, and **content manipulation (moved contents) with labor hours**.
- **Accuracy is not required.** Overestimating areas is fine. Round estimates up.
- **Don't draw room walls or sizes you can't read from the photos.** For a room whose size isn't known (e.g. the 2F bedroom), just mark its entrance and write "size unknown". Only draw the demo area and its immediate surroundings to scale.
- Show every level that had mitigation. A level with no demo (e.g. the basement) still gets its equipment shown.

**Before starting:** read `LESSONS.md` in this folder, the log of what went wrong on earlier jobs.

**Which source decides what:**
| Question | Source |
|---|---|
| Demo sizes and SF | The demo measurement note, always |
| Layout (which wall, door, room) | The user's own drawing or plan if you may use it, otherwise the photos |
| Equipment, containment, protection | The photos |

- A saved SimpleWorks sketch is good for layout, but its demo sizes can be wrong. Never copy SF from it without checking against the note.
- **If the user says not to look at the saved sketch**, don't open any `/sketch/` endpoint until your sketch is delivered. `fetch_job_photos.py` is safe: it never reads the sketch. When the user then asks for a comparison, go to §6.

## 1. Get the photos (SimpleWorks API)
SimpleWorks (simple-works.vercel.app) is this repo's own app. The API lives on the backend, **`mjestimate-backend.onrender.com`**.

- **Auth:** the user's login token (`auth_token` in Local Storage) must be saved as a network secret for `mjestimate-backend.onrender.com`.
  - If none is saved, or requests return 401/403, call `request_credential(host="mjestimate-backend.onrender.com", suggested_type="bearer", prefix="Bearer")`.
  - **Pitfall:** a secret saved for `simple-works.vercel.app` is never sent to the API, because Vercel doesn't proxy `/api`. Save it on the backend host only.
  - **Pitfall:** the response `{"detail":"Invalid authentication credentials"}` means the header arrived without the Bearer prefix, i.e. the secret is in the wrong format.
  - **How the user gets the token:** in Chrome on SimpleWorks, open F12 → Console and run `copy(localStorage.getItem('auth_token'))`. Paste it only into the form. It is valid for 90 days.
- **Script:** `python3 .claude/skills/mitigation-sketch/scripts/fetch_job_photos.py "<address>" <scratchpad>/<job>`
  - Searches the job, downloads every photo at full size, and builds 6-up contact sheets in `sheets/`.
  - Also writes `checks.txt` with date problems. Read it first; each WARNING goes in the red box on the sketch and in the report.
  - **Pitfall:** the photo list is paginated (default 50). The script handles this; if you call the API yourself, use `page_size=200` and follow `total_pages`.
- **API reference** (the proxy injects auth; send no token yourself):
  - `GET /api/water-mitigation/jobs?search=<addr>`
  - `GET /api/water-mitigation/jobs/{job_id}/photos?page=&page_size=`
  - `GET /api/water-mitigation/photos/{photo_id}/download` for the full-size image.
  - `POST /api/water-mitigation/photos/bulk-set-locations` with `{"updates":[{"photo_id","location_level","location_room"}]}`
  - `GET/POST /api/water-mitigation/sketch/jobs/{job_id}/floors` and `PUT /api/water-mitigation/sketch/floors/{id}`
- **Work files:** put them in the scratchpad. They are job documents, so don't commit them to the repo.

## 2. Read the photos
- **Pass 1:** skim the contact sheets in order. Then open the photos that decide layout and equipment counts, 2 side by side, with `scripts/pair_photos.py <job_dir> 59-24 49-50`. It also crops: `59:.36,.2,.72,.36` zooms into part of photo 59.
- **Check the dates (required).**
  - Photos far from the job dates may belong to another job or visit. Leave them out of the counts, say so, and ask. On Lewiston, basement photos dated 11 months earlier showed a different setup (5 AM + DH + AS) from the job-day photos (4 AM).
  - Readings filed as day 1 / 2 / 3 but all taken on one day don't support 3 days of drying. Report it, and don't write a number of monitoring days as fact.
  - A photo with no poly up over an open demo area, timed after the containment photos, also gets a warning.
- **Photo categories** (from CompanyCam): `containment`, `protection`, `demolition`, `drying-process`, `reading-wet/drying/dry` (moisture readings by what the meter shows), `day-1/2/3` (moisture readings filed before that), `wet-area`, `property-overview`. Categories are often missing or mixed, so judge from the content.
- **Telling equipment apart:**
  - Air mover (AM): blue low-profile Mounto-type units, lying flat or standing.
  - Axial AM: a larger square body with a round fan.
  - Dehumidifier (DH, LGR): teal, with the power cord coiled on top and a small display.
  - Air scrubber (AS): teal round body labeled "Clean Shield HEPA 550".
- **Avoid double counting:** use `captured_date` to group photos from the same time. One level's equipment should be counted from a set of photos taken a few minutes apart. On Linden Creek 2F, 1F and the basement were 17:30, 17:41 and 17:46. Photos of different levels taken minutes apart are separate units, so count them separately.
- **Check equipment photos for consistency (required).** Within one area (level/room), compare the equipment photos in `captured_date` order.
  - Look for differences in count, type or position of the same units (e.g. one upright unit vs two low-profile AMs, AMs moved, DH/AS appearing).
  - If any differ, the photos must not go to the carrier as they are: the adjuster can question the equipment count and placement. **Put a red warning at the top of the sketch and at the top of the report**, giving the photo numbers and times, how they differ, and which set to use (usually the last, final setup) and which to leave out.
  - Count equipment from the final setup only.
  - **A level with demo or containment but no equipment photo:** look for a unit partly in frame in the other photos (containment, demo). Draw that unit where it's seen, label it "partly visible [photo]", and count it separately from fully confirmed units. Don't leave the level at zero without saying so.
  - Before calling it inconsistent, rule out the same setup shot from a different angle (furnace, window, doors and other fixed objects as reference).
  - On Linden Creek, 2F [40,41] (17:30) and [46–48] (17:33) differed; 1F and the basement were consistent.
- **Containment:** clear poly + a red zipper door + blue tape. Count **free-standing poly walls** as containment. Poly taped over a window, opening, cabinets, counter or island is a separate item (contents protection / opening seal): list it with its own SF estimate, so the two aren't mixed. Use 8' for the height unless a photo shows a taller ceiling, and state the height used. Look from both sides. On Linden Creek the dining room was closed off from the living room side with a large poly wall, and from the kitchen side with a poly panel between the cabinet and the fridge.
- **Protection:** floor protection paper (brown paper printed with the Lowe's logo) + blue tape. It is **not ram board**, so call it "paper + tape" in the sketch, labels and table. Follow the path: front door → foyer → each containment zipper. Also check the stair treads and the upper-floor hallway.
  - **Measure protection run by run, not as one path.** Number each run (①②…) on the sketch and in the table: entry, each route to a zipper, stairs, upper hall.
  - Roll width ≈ 3' (35" paper). Count strips laid side by side (an entry often has 2 = 6' wide). Estimate length from doors (3'), stair treads (~10"–11") and furniture.
  - Stairs: count treads × width × ~1' per tread (risers usually not covered). Include the landing and the top-of-stairs piece.
  - Check every level's protection, not just the main floor. Upper floors usually have a stair-top landing piece, a hall strip to the work area, and often a second strip where the equipment sits. Drying photos taken later show the paper under the equipment, so use them too.
  - List the photo numbers for each run.
  - **Draw each run on the sketch, not only in the table:** kraft-paper color (#d9bc8c) strips about 3' wide with a blue tape border, a numbered marker (①②…) on each run, and side-by-side strips shown with a seam line. Stairs get the paper color per tread.
- **Content manipulation (labor HR):** there's usually no "contents" photo category, so compare the same spot before (containment/protection photos) and after (demo/drying photos).
  - Signs of a move: a room furnished before and empty during drying; furniture piled on the non-drying side of a poly, in a hall or the foyer; items pulled away from a demo wall or where the equipment now sits; framed art taken down and leaned on a wall.
  - Type: `Move within room` (same room, e.g. to the outside-poly side), `Move out` (to another room or the garage), `Move back` (after drying; the app records it but doesn't bill it). Record a move back with the same hours as the move.
  - Hours (man-hours, round up): a few light items 0.5; a hall's sofa + bins 1.0; a dining or living room (table, sideboard, bins, art) 2.0; a bedroom set or a full room of heavy furniture 3–4. Number the moves after the protection runs (⑥⑦…), and list what moved and the before/after photo numbers.
  - Don't count a room's own furniture that stayed put (e.g. the kitchen table), and don't add a move with no photo evidence; list it as a check instead.
- **Placing moisture-reading photos:** use what's behind the meter (wall paint color, furniture, floor material, window). Readings on the same day showing the same °F/RH were taken in the same space.
- **Layout pitfall** (Linden Creek's 2F mistake): before you draw, read each photo for the direction the camera faces, the rail, and each door opening.
  - On Linden Creek, from the top of the stairs, the rail was on the left, the bedroom entrance straight ahead, and the bathroom entrance on the right wall by the corner.
  - Don't guess two doors are side by side on the same wall. Check whether they're perpendicular, around a corner.
  - If something is ambiguous, say so in the report and ask the user to confirm.
  - **If the user drew the layout in the SimpleWorks sketch editor, that is the authority for layout only** (sizes come from the note), unless they asked you not to look. Read `overlay_data` with `GET /api/water-mitigation/sketch/floors/{id}`: `walls` (coordinates, length_ft), `text_annotations` (room names), and `demolition_zones` (dimensions, SF).
  - The floor may also have a measured plan as its background image (`background_image_url`), with room names and sizes. It shows angled walls and neighbor rooms the photos make easy to miss.
  - Check every floor record. On Linden Creek the 2F layout was drawn on the record named "1st Floor".
  - **Doors** are in `shapes`, with `preset_id: "door"`, 60×60 = 3'. They rotate about the (x, y) origin.
  - **Scale conversion:** the editor uses `scale_pixels_per_foot` (20). Convert linearly to this sketch's 22 px/ft: `svg = (v - origin) * 1.1 + offset`.
  - **Before drawing, re-read the latest data.** The user often adds walls as the conversation goes on (on Linden Creek, the 5' wall and the 1.15' stub were added later).
  - **Photos alone aren't enough.** They are good for which wall sits where, which way each door faces, and how the walls connect. Lengths are only rough estimates from known sizes (door 2'6"–3', tile 12"). Even one or two measurements from the user make the layout much more accurate.
  - **Reading a floor from the photos, in order:**
    1. Start from a wide shot from the front door or the stair landing: which rooms are left, ahead and right, and where the stairs are.
    2. Link rooms through fixed objects seen from both sides: a poly zipper, a doorway, a fridge or tall cabinet, a duct chase, a bay window, a painting or piece of furniture.
    3. **Lock the demo area by adding up its edges.** Along each side of a floor cut, wall cut lengths + door openings (door 2'6"–2'8" + trim ≈ 3') should equal the floor measurement. Try this before guessing from perspective.
       - On Lewiston it settled the whole 2F: 2'5" cut + bath door = 5'5"; bedroom door + 0'8" cut = 3'10"; 4' cut + bedroom door = 7'5"; and the 4'6" cut was the end wall of a 4'8.5" wide hall.
       - Pipes in an open wall show which room is behind it (vanity or tub), which fixes the bath side.
       - If the sums don't work, a cut is on the wrong wall. Move it before drawing.
    4. Find each demo wall's direction from the angle of overhead equipment photos (which wall is left, ahead or right of the camera).
       - **Overhead photos (taken from a ladder) are the strongest evidence for where containment is.** Pin the frame's orientation with a fixed object such as the bay window, then read which side the poly is on. On Linden Creek, the wide shot from the front door made the poly look like it was on the dining room's front side, but overhead photo 61 showed it was on the long side.
       - In wide shots, poly often looks like it faces the camera even when it runs along a side; perspective distorts it.
       - **The direction of an "A×B" ceiling measurement isn't given.** Read it from photos looking up at the ceiling:
         - Joists run along the long side of a cut opening, so the side parallel to the joists is the long one.
         - The things under the opening (doorway, duct) show where along the wall it is.
         - On Linden Creek, the 4×9 ceiling was 4' along the wall and 9' across the room.
         - If the photo shows intact ceiling past the end of the opening, the room is longer than that side of the cut. Use this to check which measured room side is which: here it showed that the demo wall is the 8'6" side and the distance from poly A to the demo wall is 12'5".
         - Don't assume a measured wall length equals the room side it sits on: the 10'6" demo wall here was on an 8'6" side, the extra likely being returns.
       - Label demo areas with full words such as "Ceiling demo", not abbreviations like CLG.
    5. **Look at both sides of a hallway or stair for angled walls**, and at each side of an open kitchen for the room beyond it. On Lewiston the hall's rail side was angled but drawn straight, and the large living room beside the kitchen was missing.
    6. Draw only the measured room to scale; other rooms are positions only, labeled "size unknown".
    7. Under the drawing, list which photos placed each item, so the user can check and correct it.
  - On Linden Creek the 2F turned out to be a 2'×7' passage off the main hallway (the carpet demo zone). The bedroom door is at the top end, the bathroom door on the right wall, and another door at the bottom end. The 2'×5' wall cut ran along the bath wall from the bath door to the bottom door.
  - Reading it from the photos alone, I got it wrong twice. If the layout isn't clear from the photos, ask the user early for a simple layout (screenshot or SimpleWorks sketch).
- **Tracing the water:** find the source first (wet-area, e.g. a tub valve opening). Then follow it down: ceiling and wall directly below → the basement joists/subfloor under them.

## 3. Interpreting the demo measurement
- **Make a list of every line in the note first** (floor, name, size, SF), including small ones like a tile cut around a valve. Every line must appear on the drawing and in the table with exactly the size in the note. Save it as `measurements.json` for §6.
- Read the height as written: `4' x 2'` is a 2' flood cut (8 SF), not a full wall. Confirm in a photo that drywall is still there above the cut.
- `floor: A x B` → carpet + pad (or hardwood) SF.
- `wall: L x H MINUS DOORWAY (3x8)` → L×H − 24 SF. If H is the full wall height (8–9'), it's a full-height removal. Otherwise it's a flood cut.
- `ceiling: A x B` → ceiling drywall SF. Place it along the wall that was demoed.
- `wall: 1' x 2' / 2' x 5'` → several small cuts. Total the SF, and use the photos for location.
- The note may not name the room (as with Linden Creek's 2F). Find the location in the photos.
- **Check whether demo continues past a doorway into the next room.** On Linden Creek, photo 22 showed carpet pulled up just inside the 2F bedroom door and a cut on the wall just inside it on the right. Neither was in the measurement.
  - Look through every doorway (often behind poly) for exposed pad/subfloor or cut drywall.
  - Mark what you find on the sketch as "est., not in measurement", with an area estimated from known sizes such as the door width.
- **Check for a different floor material at the room's edges** (but confirm the material in overhead or post-demo photos; on Linden Creek the bay window looked like hardwood but was carpet). Bay windows, doorway thresholds and hearths often have hardwood or tile instead of carpet. Once the carpet is pulled, that edge gets demoed too, and the measurement often leaves it out. On Linden Creek the dining bay window hardwood (≈ 10 SF) was missing.
- **Also list items not in the measurement** so the user can confirm them on site, rather than adding them yourself: baseboard LF, carpet tack strip LF, detach & reset of a chandelier or similar, and any extra openings seen in the photos.

## 4. Drawing the sketch (HTML + SVG → PNG)
- **One card per level**, plus a legend and a quantity table at the bottom. Send the PNG with `SendUserFile` (display: render).
- **Use `scripts/sketch_svg.py`** (feet coordinates; walls, demo, paper, poly, zipper, equipment, labels with leaders, fades, legend). Its `render()` writes the HTML and PNG and prints text that is cut off or labels that overlap. Write the job's drawing script in the scratchpad and import it.
- The red warning box is internal. Tell the user to take it off before the sketch goes to the carrier.
- **Scale:** draw only the demo room/area to scale (about 22 px/ft). Everything else is schematic.
- **Don't extend a space past what the photos show.** Where a boundary is visible, close it with a solid line.
  - Only a direction you can't see (e.g. the hallway may continue left) gets a fading edge plus "unknown".
- **Don't leave empty gaps between rooms; fill them with what you can reasonably infer.** Even when the photos don't show it directly, use common house layouts:
  - If poly hangs between kitchen tall cabinets and the fridge, that cabinet line backs onto the wall shared with the next room. The rest of that wall is usually the same cabinet run (counter cabinets → tall pantry → passage/doorway → fridge).
  - A doorway "passage" about 2' deep is the depth of the cabinets/fridge on either side of it.
  - **Bay windows:** check in the photos whether the angled walls start at the room's corners. If they do, the bay spans the full width of that wall.
    - Its floor is a trapezoid: (wall length + front width) / 2 × depth, usually 2'. It's easy to leave it out of the room measurement.
- **The demo measurement isn't the room size.** Carpet is often pulled only inside the containment, so "carpet 12'5"×8'6"" can be just the containment side of a bigger room.
  - Signs that poly splits a room: a bagged chandelier (normally at the room's center) sits right at the poly line; carpet with paper on it is still there outside the poly; the poly runs from wall to wall inside the room.
  - In that case, draw only the containment side to scale, mark the rest of the room "outside poly, size unknown", and size the poly from wall to wall.
  - On Linden Creek, I treated the dining room as the measured size and rotated it back and forth. The user asked "isn't the room actually bigger?" before I caught it.
- **If it's unclear whether an area is in the measurement, assume it isn't and add it as a separate item** (label it "not in measurement (added)"). This follows the user's preference that overestimating is fine. It also applies to bay windows, closets, doorway passages and similar areas.
    - If the demo wall that meets the bay is about 2' longer than the room side, the bay's angled wall was likely included.
  - Unmeasured rooms (living, dining) never get a closed outline: draw only the walls seen, and fade the rest.
  - Draw inferred items in a light color, and note under the drawing that they're inferred, not shown in the photos.
  - On Linden Creek the 2F hallway was the same depth as the passage (top wall to bottom door line). Drawing it deeper was wrong.
- **Colors and symbols:**
  - Carpet: `#f3d9a4`. Hardwood: `#a0522d`. Wall demo: thick red line `#e11d48`. Ceiling: purple hatch.
  - Containment: red dashed line, with a Z for each zipper door. Protection: semi-transparent blue band.
  - AM ▲, axial AM ◆, DH ■, AS ●, source ★.
- **Labels:** each label gives its SF and the photo numbers it came from, e.g. `[02,09,26]`, so the user can check against the original photo.
- **Review the render before sending.** Look at the PNG and fix overlapping labels or text running off the edge.
- **Quantity table:** demo (from measurements) / containment (estimated SF + zipper count) / protection (estimated SF) / content manipulation (HR, move back noted) / equipment per level and total / monitoring days.

## 5. SimpleWorks follow-ups (when asked)
- **Photo labels:** `bulk-set-locations` with level `Basement` / `1st Floor` / `2nd Floor` (the same names as the sketch floor labels).
  - Example room names: `Dining`, `Living`, `Kitchen`, `Foyer`, `Stairs`, `Hall`, `Hall Bath`, `Unfinished Area`.
  - Read the list back afterwards and compare the counts.
- **Sketch floors:** the sketch screen's reference photo filter only lists floors that exist in the job's sketch (fixed in [smj9504/mj-estimate#11](https://github.com/smj9504/mj-estimate/pull/11); before that merges it's needed for every job).
  - So create a sketch floor for each level that has labeled photos.
  - `floor_order: 0` means auto (max+1). Set an explicit order with PUT: Basement 1, 1st 2, 2nd 3.
- **Drawing the sketch into SimpleWorks** ("simpleworks에 그려줘"): use `scripts/sw_overlay.py` and `PUT /sketch/floors/{id}/overlay`.
  - The PUT replaces every element on that floor. Save the floor list JSON to the scratchpad first.
  - Check each floor record's contents before writing. A drawing can sit on the wrong floor (here the user's 2F drawing was in the "1st Floor" record): copy it to the right floor with new ids, then write the right floor. Tell the user it moved.
  - The canvas is to scale (20 px/ft) and strip length sets the SF, so lay out in feet. Rooms outside the measured area can stretch so each run keeps its photo length. Where a run can't fit, use the drawn length and update the PNG table to match.
  - Use the app's element types so the scope rolls up: demo zones (carpet `include_pad`, wall `render_mode: line` + `height_ft`, ceiling, `wood_floor` + sub_type), containment lines + `zipper_count`, paper strips (`is_stair` for treads), equipment, plus walls, shapes and text for context. Put each run's end on its zipper (a single zipper sits at the middle of the poly line).
  - Content moves: `content_manipulations` (`Floor.move(...)`): a rect where the contents ended up, `manipulation_type`, `hours`. The scope sums hours except `Move back`.
  - **Re-read the floor right before every save and build on that.** The user edits in the editor between turns (here the 2F bedroom carpet was resized 3' → 1.75'); saving an old payload would undo it. Diff old vs new, keep their edits, and sync the PNG to them.
  - Keep coordinates positive (about 100–1000 px). The editor doesn't pan to negative ones, so the floor looks empty.
  - Take demo sizes from the note, not from dragged shapes: set `dimension1_ft` / `dimension2_ft` / `height_ft` exactly, and don't cover one area with overlapping pieces.
  - Verify: run `scripts/compare_saved_sketch.py <job_dir> measurements.json` (every line should be `ok`) and look at the PNGs it draws. Then screenshot the real editor with `scripts/sw_editor_shot.js` and check the totals bar. If the site's app files return 403 through the proxy, the editor can't load here: say so and rely on the comparison.

## 6. Comparing with the user's saved sketch (when asked)
- Write `measurements.json` from the note and run `scripts/compare_saved_sketch.py <job_dir> measurements.json`. It only reads. It lists every saved quantity, flags differences and overlaps, and draws each floor over its background plan.
- Compare three things: saved sketch, note, photos. When the saved sketch and the note differ, check a photo to say which is right.
- Look first for the common errors:
  - wall height left at 8' for a 2' flood cut (Lewiston: 74.7 SF instead of 17)
  - a ceiling smaller than the note or drawn away from the wall it touches
  - floor pieces that overlap or run past the measured size
  - small note items never drawn (tile)
  - equipment placed from photos with another date
- Floors can be turned 90° against each other or against your drawing. Rotate before calling a layout different.
- Report in this order: differences from the note (table), points where the photos disagree, what matches, and what your own sketch got wrong. Don't edit the saved sketch unless the user asks.

## 7. Report (in Korean)
- Water path.
- Containment, protection and equipment per level.
- Demo quantities.
- Assumptions and things to check on site.
- File paths. Note that the scratchpad can be cleared.

## 8. Pre-send checklist (run before the first sketch goes to the user)
Every item here came from a mistake on an earlier job (`LESSONS.md`). Check each one and fix what fails before sending.
- [ ] Every line of the note on the drawing and in the table, at the note's size and height, small items included?
- [ ] Wall cuts + door openings add up to the floor measurements on each side?
- [ ] `checks.txt` read, and every date warning in the red box and the report?
- [ ] Every level with demo or containment has its equipment counted, or marked "partly visible" / "no photo"?
- [ ] Poly walls and plastic covers listed separately, with the poly height stated?
- [ ] Hall and stair sides checked for angled walls, and open rooms next to the kitchen shown?
- [ ] Is every room placed by photo evidence (overhead first, then fixed objects) or the user's sketch, and are those photos listed under the drawing?
- [ ] Containment: is its side and length checked in an overhead photo? Does the poly split a room (chandelier on the line, carpet outside)?
- [ ] Is the measured area possibly just the containment side of a bigger room?
- [ ] Ceiling cuts: is the direction read from joists and what's under the opening, with intact ceiling around it where the photo shows some?
- [ ] Demo past every doorway and at room edges (bay windows, thresholds) checked, with the floor material confirmed?
- [ ] Areas whose inclusion is unclear added separately as "not in measurement (added)"?
- [ ] No empty gaps between rooms; inferred items (cabinet runs etc.) drawn light and marked as inferred?
- [ ] No space drawn past a visible boundary; only unknown directions fade out?
- [ ] Equipment photos of each area compared by time, with a red warning at the top if setups differ?
- [ ] Protection called "paper + tape" unless the photos clearly show ram board?
- [ ] Content moves checked before vs after for each room, with hours and a move back for each?
- [ ] Labels in full words; `render()` reports nothing cut off or overlapping, and the PNG was looked at?

## 9. Keeping this skill up to date (every job)
The user wants this skill to keep improving. Do this without being asked:
1. **When the user corrects anything** (layout, material, quantity, naming, format):
   - Fix the sketch.
   - Turn the correction into a general rule in the right section of this file. Write it as a rule for any job; use this job only as an example.
   - Add a one-line entry to `LESSONS.md` under the job's heading: what was wrong → the rule (section).
   - If the same kind of mistake is already in `LESSONS.md` from an earlier job, also add or strengthen a pre-send checklist item (§8).
2. **Commit and push** to the session's branch right after each update, and tell the user in one line what was added.
3. **At the end of a job**, ask the user once whether anything else should be saved for next time.
4. **When this file passes about 250 lines**, consolidate: merge overlapping rules, move job-specific examples into `LESSONS.md`, and keep the checklist short.
5. Changes reach other sessions only after they merge into main. Remind the user to merge the PR when a batch of lessons is done.

