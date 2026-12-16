/*
 * Athlesite — share images: what goes with an athlete's link.
 *
 *   A.shareImage(profile, 'link' | 'story', { base }) → HTML for one image (styles: src/share.css)
 *
 * Built from the public projection only (public-view.js), so a shared image never shows anything a
 * visitor can't see on the page. 'link' is the 1200×630 preview a text, DM or post shows; 'story' is a
 * 1080×1920 Instagram / TikTok story. Used by share.html (the design at full size) and the Studio's
 * Publish dialog (the preview, the story to save). In the product these are server routes that render
 * the same design to PNG (Next.js opengraph-image / ImageResponse) from the published copy.
 * Needs card.js, and the card's fonts loaded (A.cardFonts).
 */
(function () {
  const A = window.Athlesite;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function shareImage(profile, format = 'link', { base = '' } = {}) {
    const p = A.publicView(A.normalizeProfile(profile));
    const c = A.cardContext(p), pal = c.palette;
    const url = `athlesite.com/${p.data.slug || 'yourname'}`;
    const mark = `<span class="sh-mark"><img src="${base}assets/brand/athlesite-mark-on-${pal.dark ? 'dark' : 'light'}.svg" alt="">Athlesite</span>`;
    const line1 = [c.sportName, p.data.position].filter(Boolean).join(' · ');
    const line2 = [c.year && c.year.long, A.location(p.data)].filter(Boolean).join(' · ');
    const vars = `--bg:${pal.bg};--ink:${pal.ink};--muted:${pal.muted};--line:${pal.line}`;
    const card = `<div class="sh-card">${A.renderCard(p)}</div>`;
    return format === 'story'
      ? `<div class="shimg sh-story" style="${vars}">${card}<div class="sh-foot"><span class="sh-url">${esc(url)}</span>${mark}</div></div>`
      : `<div class="shimg sh-link" style="${vars}">${card}<div class="sh-side">${mark}
          <div class="sh-who"><p class="sh-name">${esc(c.name)}</p>${line1 ? `<p class="sh-meta">${esc(line1)}</p>` : ''}${line2 ? `<p class="sh-meta">${esc(line2)}</p>` : ''}</div>
          <div class="sh-foot"><span class="sh-url">${esc(url)}</span></div></div></div>`;
  }

  A.shareImage = shareImage;
})();
