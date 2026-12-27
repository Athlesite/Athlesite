# v1.14: Folio, after CFul's feedback

One change: the Folio gallery layout. No new saved fields or settings.

## Folio (gallery layout)

From CFul's feedback after making a page ("finicky to scroll"), tried and accepted by Willy on 2026-12-27.

- **The page is never moved for anyone.** It used to glide on to the nearest photo after a pause. That is gone. Each photo lingers a little at its middle instead, and exactly one photo and one name are lit wherever the scroll stops.
- **Photos move up with the scroll**, like the names and the rest of the page. They used to run down.
- **About half the scrolling:** 35% of a screen per photo (was 70%).
- **Arrow buttons, and the left and right keys** while the gallery fills the screen.
- **An opened photo shows whole**, in its own shape. Arrows, keys and a sideways swipe go to the next one without closing.
- **Phones:** two photos across (was one). Phones have not pinned this layout since v1.9.
- **Tablets held upright** use the stacked arrangement. Photos used to run under the names and off the edge.

Fixed on the way: black and white and duotone never reached Folio; clicking a neighbouring photo could jump and open it; Escape on an opened photo inside a homepage example closed the example.

**For the port:** no new saved field and no new setting. `35svh` in `showcase.css` and `step` in `site.js` are the same number. `.folio-stage` needs `overflow:clip`: with `hidden`, focusing a photo below the screen scrolls the stage itself. The gallery is not public yet, so visitors do not see any of this at launch.

Test: `tools/folio.js` (desktop, phone, upright tablet, short window).
