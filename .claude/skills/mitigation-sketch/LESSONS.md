# mitigation-sketch: correction log

A record of what the user corrected on each job, and what a comparison with their own sketch showed. Read this before starting a new job.
Each entry: what was wrong → the rule now in SKILL.md (section).
When an entry repeats on another job, strengthen the rule or add it to the pre-send checklist.

## 2026-12-22 · 5859 Linden Creek Ct, Centreville VA (basement / 1F / 2F)
1. 2F bedroom and bath positions were guessed from photos, wrong twice → use the user's SimpleWorks sketch as the authority, ask early for a layout, and don't draw walls of rooms whose size is unknown (§2, §4).
2. The hallway was drawn past the boundary visible in the photos → only unknown directions get a fading edge (§4).
3. Demo just inside the bedroom door (carpet + wall, photo 22) was missed → look through every doorway for demo that continues (§3).
4. Floor protection was called ram board; it was paper + tape (§2).
5. Equipment photos of the same area showed two setups (2F [40,41] vs [46–48]) and weren't flagged → compare by time and put a red warning at the top (§2).
6. 1F containment was placed on the wrong side from a wide shot → overhead photos are the strongest evidence for containment (§2).
7. Bay window floor was guessed as hardwood; it was carpet → confirm floor material in overhead or post-demo photos (§3).
8. Ceiling cut direction was wrong → read it from photos looking up (joists, what sits under the opening) (§2).
9. The strip between the dining wall and the kitchen was left empty; the cabinet run could be inferred → fill gaps between rooms with common layouts (§4).
10. Bay window drawn narrower than the wall; its angled walls start at both room corners (§4).
11. Unclear whether the bay carpet was in the measurement → assume it isn't and add it separately (§3).
12. The dining room was drawn as the measured size; poly A actually splits a bigger room (bagged chandelier on the poly line, carpet still down outside) → the measurement may be the containment side only (§3).
13. Floor protection was one rough path per level → measure it run by run with numbered runs, roll width ≈ 3', strips side by side and stairs per tread (§2).
14. Protection runs were in the table but showed on the sketch only as faint blue bands → draw them as paper strips with tape borders and numbered markers (§2).
15. 2F protection was one rough strip → split it into the stair-top landing, the hall strip and the second strip under the equipment, also using drying photos (§2).
16. Drawing into SimpleWorks: the 2F drawing sat in the 1st Floor record, and its negative coordinates showed an empty canvas; to scale, run ② came out 19.7' (59 SF), not 18' → check records first, keep coordinates positive, lay out in feet and sync the PNG to the drawn lengths (§5).
17. Content manipulation was left out → compare each room before (containment/protection) vs after (drying) photos, add moves with labor HR and a matching move back, in the PNG and SimpleWorks (§2, §5).
18. The user resized a demo zone in SimpleWorks between turns → re-read each floor right before saving and keep their edits (§5).

## 2026-12-22 · 42538 Lewiston Dr, Chantilly VA (basement / 1F / 2F)
The user asked for a sketch made only from photos and the note, then for a comparison with their saved SimpleWorks sketch. 2F layout, kitchen equipment and 2F containment matched.

What worked:
1. Adding wall cuts and door openings along each side of the floor cut matched every 2F measurement and fixed the layout without a plan → do this first (§2).
2. Dates checked in the photo data showed 7 photos from 11 months earlier and day 1/2/3 readings all taken on one day → now automatic in `checks.txt` (§1, §2).

What my sketch got wrong:
3. 2F air mover left as "?" and out of the total, though its corner was visible in photo 42 → draw it and count it as partly visible (§2).
4. 2F hall rail side drawn straight; the plan has angled walls → check both sides of halls and stairs (§2).
5. The large living room beside the kitchen was missing → show what each open side leads to (§2).
6. Kitchen poly height assumed 9' without evidence; the user's sketch has 8' → use 8' unless a photo shows more, and state it (§2).
7. Plastic over the island and cabinets was only a note; the user's sketch lists it with SF → list plastic covers as their own item (§2).
8. First render had clipped labels and closed walls around rooms of unknown size → `sketch_svg.py` checks labels; unmeasured rooms fade out (§4).

What the saved sketch had different from the note (so a saved sketch is not the source for sizes, §6):
9. 2' flood cuts entered 8' high, a ceiling 20 SF short, overlapping carpet pieces, tile left out → common errors to look for (§6).
10. Basement equipment matched the photos with the old date; which setup is right was not confirmed.
