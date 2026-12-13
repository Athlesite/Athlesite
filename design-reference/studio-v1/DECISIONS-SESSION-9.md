# Decisions in session 9 (for Willy to review)

Session 9 (2026-12-12). CFul's idea, Willy's go: launch is 18+ only, so the examples widen beyond high school
and college to pros, amateurs and Olympic-style sports. Willy: "replace some of the high schoolers".

## The lineup (still 15 examples, one per sport)
1. **Three stay high school:**
   - Jordan Bell (football), **Class of 2027**: a current senior, and 18, so he could sign up at launch.
     (Briefly changed to 2026 by mistake: in December 2026 the Class of 2027 are the seniors and 2026 have
     graduated. The homepage session caught it.)
   - Maya Rodriguez (soccer).
   - Imani Wallace (track).
2. **Three grow up and keep their sport and photos:**
   - **Tyler Brooks, pro:** a Double-A shortstop for the Sioux River Cranes, drafted out of high school in 2023.
   - **Priya Raman, pro:** a tennis pro, world #214, three pro titles.
   - **Ethan Whitaker, amateur:** a civil engineer and club champion at Briar Creek Golf Club.
3. **Three new sports replace three high schoolers.** Each takes the design of the athlete it replaces, so the
   wheel keeps its mix of looks.
   - **Dane Kovac, gymnastics (college):** an all-arounder at Westbrook State. Replaces Kenzie Morales
     (softball) and takes her Highlight crimson, which matches his red shorts.
   - **Rhys Calloway, skiing & snowboarding (pro):** a slopestyle and big air rider. Replaces Owen Castellanos
     (lacrosse) and takes his Highlight volt.
   - **Naomi Sutton, dance (pro):** a contemporary dancer with Harborline Dance Company. Replaces Mateo Ruiz
     (wrestling) and takes his Portrait charcoal.
4. **The mix is now:** 3 high school, 7 college (Dane included), 4 pro (Tyler, Priya, Rhys, Naomi) and 1
   amateur (Ethan). Wrestling, lacrosse and softball leave the wheel, but the Studio still supports them for
   real athletes.
5. **All teams, clubs, schools, companies and sponsors are fictional,** as before. Events use generic names
   ("Grand Prix", "State Amateur").

## The Studio
6. **Two new levels, Pro and Club & amateur,** next to High school and College in the setup (a 2×2 grid) and
   in the editor.
   - **Pros** list team and league. Pros and amateurs aren't recruited, so the recruiting controls give way
     to a short note.
   - **Amateurs** list their club.
   - **Both** say "Open to partnerships" where students say "Open to NIL".
   - **No year:** neither has a class or school year, so the setup skips that question for them.
7. **Three new sports in the catalog,** each with its own events, stats and results table:
   - **Gymnastics:** events (all-around, vault, bars, beam, floor, pommel horse, rings, parallel bars, high
     bar), event-best scores, meet results with score and place.
   - **Skiing & snowboarding:** disciplines (slopestyle, halfpipe, big air, cross, alpine, speed, moguls,
     freeride), podiums and best finish, contest results, and Rides and Stance details.
   - **Dance:** styles (ballet, contemporary, jazz, hip-hop, tap, ballroom/Latin, commercial), titles, years
     training, credits, competitions and credits. A dancer's page says "Company" where pros say "Team".
8. **New data field:** `league` for pros. It's private at launch like the other extras, and listed for CFul
   in `design-reference/02-VISIBILITY-MATRIX.md` and `04-TECHNICAL-HANDOFF.md`.

## Photos (Pexels, credited in PHOTO-CREDITS.md)
9. **Each new athlete comes from one photo series,** so the same person appears on the cover and in the
   gallery:
   - **Dane:** a training day, chalking up, on the pommel horse and rings.
   - **Rhys:** one rider in a Livigno snowpark, deep blue sky and the Alps.
   - **Naomi:** a dark stage, one spotlight and haze, mostly in silhouette.

   I turned down the bright, white-window gymnastics stock as too generic, a board with a brand logo, and a
   foggy series where the rider was tiny.
10. **Rhys's full-page cover is dark by design.** His Highlight "center poster" layout dims the photo behind
    the name, as it did for Owen. His card is bright. If you want his page brighter too, the fix is a
    different cover layout. Your call.

## Still to do elsewhere
11. **The homepage session:**
    - its wheel order lists the old example names (the new three go to the end until it's updated);
    - Jordan's window hard-codes "Class of 2027";
    - its "High school / College recruiting details" line only knows two levels.

## design-v1.1 (2026-12-13), after CFul's backend update
12. **The design object matches CFul's contract (`src/lib/design-settings.ts`, merged to the product's `main`).**
    The lab's look option ids, section keys, layout options and defaults already matched. The unused
    `design.mark` placeholder is removed, because his strict parser rejects unknown keys. `normalizeProfile` now
    drops any design or layout key the contract doesn't list.
13. **Save status reads "Draft saved"**, plus "Saving…" and "Couldn't save your draft". It matches the
    draft/published split.
14. **Computer view on phones (CFul's ask).** In visitor view on a phone, a Phone / Computer switch floats above
    the sheet. Computer shows the 1440-wide page shrunk to fit. Editing stays phone-only.
15. **No manual Save button (pushback, for Willy and CFul).** Autosave plus "Draft saved" plus Publish changes is
    clearer than Save next to Publish.
