# design-v1.7: three athletes back, their own styles, combat sports (for CFul)

Your two notes from 2026-12-16. Design-only: no schema, RLS, Storage, auth, env or contract changes (sport is
free text on your side, so new sports need nothing from you).

**In short for the backend: nothing to do.** The examples gallery grows from 15 to 18, and the Studio's sport
list gains eight combat sports.

## Why three athletes were gone

In session 9 (2026-12-12) Willy asked to "replace some of the high schoolers" so the examples went past high
school (launch is 18+). To stay at 15, three new sports replaced three examples, and each new athlete took the
exact style of the one they replaced:

| New athlete | Replaced | Took their style |
| --- | --- | --- |
| Dane Kovac, gymnastics | Kenzie Morales, softball | Highlight, Crimson, Color block |
| Rhys Calloway, skiing & snowboarding | Owen Castellanos, lacrosse (the third one) | Highlight, Volt, Center poster |
| Naomi Sutton, dance | Mateo Ruiz, wrestling | Portrait, Charcoal, Side by side |

That's why the styles looked the same. Nothing was lost: the sports themselves stayed in the Studio.

## Examples (18 now)

- **Kenzie, Owen and Mateo are back,** with their photos and their own original styles. To fit the 18+
  launch and today's date:
  - **Kenzie** is now a college freshman pitcher at Gulfmont University (she'd committed in high school).
  - **Owen** is now a college freshman at Severn Bay College (NCAA Division III). His Class of 2026 had
    graduated, so his page was out of date anyway.
  - **Mateo** stays a high school senior, Class of 2027 (18, like Jordan).
  - Their bios, taglines and film titles were brought up to the v1.6 writing (no school or team in a bio).
    Both schools are fictional; neither name matches a real school.
- **Dane, Rhys and Naomi have styles of their own.** Each uses a palette no other example uses, so all 18
  look different:
  - **Dane:** Prospect, Maroon, Compact.
  - **Rhys:** Highlight, Daylight, Sideline. The only light Highlight page, and the first example on v1.6's
    new cover.
  - **Naomi:** Editorial, Evening, Magazine cover.
- **Fixed: Maya and Imani said "Class of 2026",** a class that has already graduated. Both are now Class of
  2027 seniors.
- **The looks stay balanced** (3 or 4 examples each, below). Dark and light cards are 9 and 9, so the
  homepage carousel still alternates all the way round, and no two neighbours share a look.

| Look | Examples |
| --- | --- |
| Cinematic | Jordan, Imani, Liam |
| Editorial | Maya, Hannah, Sofia, Naomi |
| Highlight | Aaliyah, Kenzie, Owen, Rhys |
| Portrait | Ethan, Grace, Mateo |
| Prospect | Cole, Priya, Tyler, Dane |

- **Homepage:** "Fifteen examples" becomes "Eighteen examples". The Studio's "Styles from the examples" shows
  all 18.

## Combat sports (new in the Studio)

Eight sports, next to Wrestling in the sport list, each with its own words, stats, links and results table:

| Sport | Asks for | Suggested stats | Results table |
| --- | --- | --- | --- |
| Boxing | Weight class | Record (W-L-D), wins by KO, titles, rounds boxed; stance; reach | Event, result, method, date |
| MMA | Weight class | Record (W-L-D), wins by KO/TKO, by submission, by decision; base style | Event, result, method, round, date |
| Muay Thai & kickboxing | Muay Thai, kickboxing or both | Record, wins by KO/TKO, titles | Event, result, method, date |
| Brazilian jiu-jitsu | Gi, no-gi or both | Medals, match record, submissions; belt | Tournament, division, place, date |
| Judo | Weight class | Medals, match record, ippons, national ranking; rank | Tournament, division, place, date |
| Taekwondo | Sparring, forms or both | Medals, national ranking, match record (sparring) | Tournament, division, place, date |
| Karate | Kumite, kata or both | Medals, national ranking, match record (kumite) | Tournament, division, place, date |
| Fencing | Foil, épée or sabre | National ranking, medals, rating | Tournament, event, place, date |

Fighters' pro pages say "Gym" where other pros say "Team" (BJJ says "Academy", the others "Club").
**Your side: none.** Sport is stored as text.

Not done yet: **a combat-sports example athlete.** It needs new photos, which means downloading stock images
(Willy's call). For now, combat sports work in the Studio but don't have a homepage example.

Small follow-up: pro fighters still see the "League" field that every pro sport has. "Promotion" would fit
boxing and MMA better. It's cosmetic, and they can leave it blank.
