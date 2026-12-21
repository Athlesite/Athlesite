/*
 * Athlesite Studio — Publish.
 *
 * The last step of the flow: choose the link name, see what visitors will get, publish. A page is
 * private until this explicit action (the product's rule), and the link name is chosen here, near
 * publish, rather than at the very start (CFul's porting response, 2026-11-10). The "Claim it" name from
 * the homepage arrives as a suggestion only.
 *
 * Link names follow the product exactly (src/lib/athlete-profile.ts on main): a letter first, then a–z,
 * 0–9 and hyphens, 3–30 long, no "--", and not a reserved name. Adults only for now, so there is no
 * guardian step here; for minors that approval comes before publishing, on the exact public version.
 *
 * After publishing, edits are a private draft until "Publish changes" (CFul, 2026-11-10: athletes edit,
 * try designs and preview without it showing publicly). Only what visitors would see counts as a change:
 * the public fields and the design, compared through public-view.js, so editing a private section (stats,
 * gallery…) changes nothing public. For a minor, a public change would go to the guardian first.
 *
 * Prototype: nothing goes to a server. The example pages' names count as taken, and the published state
 * lives in memory only (no device storage of anything new).
 *
 * Once live, the dialog is also the share kit: how the link looks when pasted (share.js), a QR code for
 * camps and printouts (qr.js), a story image to save, and the one-page coach sheet (render.js printSheet).
 * All of it is built from what is published, never the private draft.
 *
 *   S.publish.attach(button, { get(), setSlug(slug), visit(), subscribe(fn) })
 */
(function () {
  const A = window.Athlesite, S = A.studio;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const SLUG_PATTERN = /^[a-z][a-z0-9-]{2,29}$/;
  const RESERVED = new Set(['get-started', 'edit-profile', 'athletes', 'jordan-bell', 'example', 'api', 'admin', 'login', 'signup',
    'onboarding', 'guardian', 'privacy', 'terms', 'about', 'contact', 'support', 'help', 'pricing', 'blog', 'resources', 'account',
    'settings', 'dashboard', 'recruiting', 'nil', 'www', 'app']);
  const slugify = (v) => String(v || '').toLowerCase().trim().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  // While typing: lowercase, spaces become hyphens, anything else that can't be in a link is dropped.
  const typed = (v) => String(v || '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 30);
  const taken = () => new Set(Object.values(A.EXAMPLES || {}).map((x) => x.data && x.data.slug).filter(Boolean));

  function check(slug) {
    if (!slug) return { ok: false, msg: 'Choose a link name.' };
    if (!SLUG_PATTERN.test(slug) || slug.includes('--')) return { ok: false, msg: 'Use 3–30 lowercase letters, numbers and hyphens, starting with a letter.' };
    if (RESERVED.has(slug)) return { ok: false, msg: 'That name is reserved for Athlesite. Try another.' };
    if (taken().has(slug)) {
      const alt = [2, 3, 4, 5].map((n) => `${slug.slice(0, 28)}-${n}`).find((s) => !taken().has(s) && !RESERVED.has(s));
      return { ok: false, msg: `That one’s taken. Try ${alt}.`, alt };
    }
    return { ok: true, msg: `athlesite.com/${slug} is available.` };
  }

  // What a visitor gets, from the same projection and sections as the visitor view (Astra B11): real values,
  // what the athlete hid themselves, and what stays private in the Studio for now.
  function whatShows(p) {
    const v = A.publicView(p), d = v.data, look = (A.LOOKS || {})[v.design.look];
    const secs = A.visibleSections ? A.visibleSections(v, look && look.order) : [];
    const filled = (x) => Array.isArray(x) ? x.length > 0 : !!(x && String(x).trim());
    const sport = d.sport && d.sport !== 'other' && A.SPORTS[d.sport] ? A.SPORTS[d.sport].label : '';
    const words = String(d.bio || '').trim().split(/\s+/).filter(Boolean).length;
    const films = secs.includes('film') ? d.highlightLinks.length : 0;
    const shown = [
      A.fullName(d), [sport, d.position].filter(Boolean).join(' · '), d.classYear && `Class of ${d.classYear}`, A.location(d),
      [d.heightIn ? A.heightLabel(d.heightIn) : '', d.weightLb ? `${d.weightLb} lb` : ''].filter(Boolean).join(' · '),
      d.heroPhotoUrl && 'Your cover photo',
      secs.includes('story') && words && `Your bio (${words} ${words === 1 ? 'word' : 'words'})`,
      films && `${films} film ${films === 1 ? 'link' : 'links'}`,
    ].filter(Boolean);
    const src = p.data;
    const byYou = [['story', 'Your bio', filled(src.bio)], ['film', 'Film', filled(src.highlightLinks)], ['details', 'Details', true]]
      .filter(([k, , has]) => has && p.design.hidden.includes(k)).map((x) => x[1]);
    const broken = src.highlightLinks.filter((x) => (x.label || x.url) && !d.highlightLinks.some((y) => y.url === x.url && y.label === x.label)).length;
    const hidden = [
      ['stats', filled(src.stats)], ['results', filled(src.results)], ['milestones', filled(src.milestones)], ['gallery', filled(src.gallery)],
      ['your own section', filled(src.custom && src.custom.body)], ['contact', filled(src.recruitingContact)], ['social links', Object.values(src.social || {}).some(filled)],
      ['recruiting profiles', filled(src.profileLinks)], ['school or team', filled(src.schoolOrTeam)], ['number', filled(src.jerseyNumber)],
      ['tagline', filled(src.tagline)], ['GPA and major', filled(src.gpa) || filled(src.intendedMajor)], ['NIL', src.nilOpen || filled(src.nilOffers)],
    ].filter((x) => x[1]).map((x) => x[0]);
    return { shown, byYou, hidden, broken };
  }

  function reviewHtml(p) {
    const { shown, byYou, hidden, broken } = whatShows(p);
    return `<h3 class="pub-h">What visitors will see</h3>
      ${shown.length ? `<ul class="pub-list">${shown.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="pub-note">Only your name so far. Add more in the editor any time.</p>'}
      <p class="pub-note">Your bio, photo and film titles are public. Check them for school names, contact details or anything you’d rather keep private.</p>
      ${byYou.length ? `<p class="pub-note">Hidden by you: ${esc(byYou.join(', '))}.</p>` : ''}
      ${broken ? `<p class="pub-note">${broken} film ${broken === 1 ? 'row has' : 'rows have'} no working link yet, so ${broken === 1 ? 'it doesn’t' : 'they don’t'} show.</p>` : ''}
      ${hidden.length ? `<p class="pub-note">Private for now, only you can see: ${esc(hidden.join(', '))}.</p>` : ''}`;
  }

  function attach(button, { get, setSlug, visit, subscribe, editName }) {
    // The link name; what visitors see on it, as a page and as a comparable key; when it was published; and a
    // link name typed but not published yet (kept across "See it as a visitor", Astra B05). In memory only.
    let live = '', publishedView = null, publishedKey = '', publishedAt = 0, draftSlug = '';
    const pending = () => !!live && A.publicKey(get()) !== publishedKey;
    const hasName = () => !!String(get().data.firstName || '').trim();
    const dlg = document.createElement('dialog');
    dlg.className = 'pub';
    dlg.setAttribute('aria-labelledby', 'pub-title');
    document.body.append(dlg);
    const syncButton = () => {
      const changes = pending();
      button.classList.toggle('is-live', !!live && !changes);
      // Phones have room for one short word: there it's 'Publish' plus a dot for waiting changes.
      button.innerHTML = !live ? 'Publish' : changes ? '<span class="seg-long">Publish changes</span><span class="seg-short" aria-hidden="true">Publish<b class="pub-dot"></b></span>' : '<i aria-hidden="true"></i>Published';
      if (changes) button.setAttribute('aria-label', 'Publish changes'); else button.removeAttribute('aria-label');
    };
    syncButton();
    if (subscribe) subscribe(() => { if (live) syncButton(); });
    // For the visitor view and the printed sheet: the real publish date, or none (Astra T23).
    S.publishState = { live: () => live, pending, publishedAt: () => publishedAt };

    const closeBtn = '<button type="button" class="icon-btn pub-x" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    const goVisit = (msg) => { dlg.close(); visit(); S.toast && S.toast(msg); };
    const publishNow = () => { const p = get(); publishedView = A.publicView(p); publishedKey = A.publicKey(p); publishedAt = Date.now(); draftSlug = ''; syncButton(); };
    // A page can't go live without a first name, on the first publish or any later one (Astra B04).
    const needName = '<p class="pub-need" role="alert">Add your first name to publish. <button type="button" class="link-btn pub-name">Add it</button></p>';
    const wireName = () => { const b = dlg.querySelector('.pub-name'); if (b) b.addEventListener('click', () => { dlg.close(); if (editName) editName(); }); };
    const focusTitle = () => { const t = dlg.querySelector('#pub-title'); t.tabIndex = -1; t.focus({ preventScroll: true }); dlg.querySelector('.pub-card').scrollTop = 0; dlg.scrollTop = 0; };

    function showSetup() {
      const p = get(), d = p.data;
      // The suggestion is the name run together (jordanbell): the style the homepage and every example use.
      // The hyphenated form (jordan-bell) is the fallback when that one can't be had.
      const joined = slugify(`${d.firstName}${d.lastName}`.replace(/[\s-]+/g, '')), hyphened = slugify(`${d.firstName} ${d.lastName}`);
      const suggestion = draftSlug || d.slug || (check(joined).ok ? joined : check(hyphened).ok ? hyphened : joined || hyphened);
      dlg.innerHTML = `<div class="pub-card">
        <div class="pub-head"><h2 id="pub-title">Publish your page</h2>${closeBtn}</div>
        <p class="pub-sub">Choose your link, check what visitors will see, then publish. You can unpublish any time.</p>
        <label class="pub-label" for="pub-slug">Your link</label>
        <div class="pub-link"><span aria-hidden="true">athlesite.com/</span><input id="pub-slug" value="${esc(suggestion)}" maxlength="30" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="pub-check"></div>
        <p class="pub-check" id="pub-check" aria-live="polite"></p>
        ${reviewHtml(p)}
        <button type="button" class="link-btn pub-visit">See it as a visitor</button>
        ${hasName() ? '' : needName}
        <div class="pub-actions"><button type="button" class="btn btn-go pub-go">Publish</button><button type="button" class="fr-skip pub-cancel">Not yet</button></div>
        <p class="pub-proto">Prototype: nothing goes online. The example pages’ names count as taken.</p>
      </div>`;
      const input = dlg.querySelector('#pub-slug'), out = dlg.querySelector('.pub-check'), go = dlg.querySelector('.pub-go');
      const sync = () => {
        const v = typed(input.value);
        if (v !== input.value) input.value = v;
        draftSlug = v;
        const r = check(v);
        out.textContent = r.msg;
        out.classList.toggle('is-ok', r.ok);
        input.setAttribute('aria-invalid', String(!r.ok));
        go.disabled = !r.ok || !hasName();
        return r;
      };
      input.addEventListener('input', sync);
      sync();
      wireName();
      dlg.querySelector('.pub-visit').addEventListener('click', () => goVisit(S.phoneDock && S.phoneDock.on() ? 'This is your page as a visitor sees it. My page takes you back to editing; your link name is kept.' : 'This is your page as a visitor sees it. Choose Publish again to come back: your link name is kept.'));
      dlg.querySelector('.pub-cancel').addEventListener('click', () => dlg.close());
      go.addEventListener('click', () => {
        if (!sync().ok || !hasName()) return;
        setSlug(input.value);
        live = input.value;
        publishNow();
        showLive('Your page is live');
      });
    }

    // A published page: either up to date (the link first, then more ways to share), or with private changes
    // waiting (publishing them first, then the live page and its share kit, clearly labeled; Astra T07).
    function showLive(title) {
      const changes = pending();
      const linkRow = `<div class="pub-live"><span class="pub-url">athlesite.com/${esc(live)}</span><button type="button" class="btn pub-copy">Copy link</button></div>`;
      dlg.innerHTML = changes ? `<div class="pub-card">
          <div class="pub-head"><h2 id="pub-title">${title || 'Publish your changes?'}</h2>${closeBtn}</div>
          <p class="pub-sub">Your page is live. The changes you’ve made since are private until you publish them.</p>
          <button type="button" class="link-btn pub-visit">See the changes as a visitor</button>
          ${hasName() ? '' : needName}
          <div class="pub-actions"><button type="button" class="btn btn-go pub-go"${hasName() ? '' : ' disabled'}>Publish changes</button><button type="button" class="fr-skip pub-later">Not yet</button></div>
          <h3 class="pub-h pub-h-live">Your live page, without these changes</h3>
          ${linkRow}
          ${shareKit()}
          <button type="button" class="link-btn pub-unpub">Unpublish this page…</button>
        </div>` : `<div class="pub-card">
          <div class="pub-head"><h2 id="pub-title">${title || 'Your page is published'}</h2>${closeBtn}</div>
          <p class="pub-sub">Anyone with your link can view it. New changes stay private until you publish them.</p>
          ${linkRow}
          <div class="pub-actions"><button type="button" class="btn btn-go pub-done">Done</button></div>
          <h3 class="pub-h">More ways to share</h3>
          ${shareKit()}
          <button type="button" class="link-btn pub-unpub">Unpublish this page…</button>
        </div>`;
      // The dialog sits above the toasts, so the button itself says it worked.
      const copy = dlg.querySelector('.pub-copy');
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(`https://athlesite.com/${live}`); copy.textContent = 'Link copied'; }
        catch (e) { copy.textContent = 'Select the link to copy it'; }
        setTimeout(() => { if (copy.isConnected) copy.textContent = 'Copy link'; }, 2400);
      });
      const on = (sel, fn) => { const b = dlg.querySelector(sel); if (b) b.addEventListener('click', fn); };
      fitPreview();
      wireName();
      on('.pub-qr-dl', downloadQr);
      on('.pub-story', openStory);
      on('.pub-print', printSheet);
      on('.pub-visit', () => goVisit('This is how visitors will see your page once you publish.'));
      on('.pub-go', () => { if (!hasName()) return; publishNow(); showLive('Your changes are live'); });
      on('.pub-later', () => dlg.close());
      on('.pub-done', () => dlg.close());
      on('.pub-unpub', showUnpublish);
      if (title) focusTitle(); else (dlg.querySelector('.pub-go:not(:disabled)') || dlg.querySelector('.pub-done') || dlg.querySelector('.pub-copy')).focus({ preventScroll: true });
    }

    // Unpublishing is its own step, away from Done, saying exactly what stops working (Astra T08).
    function showUnpublish() {
      dlg.innerHTML = `<div class="pub-card">
        <div class="pub-head"><h2 id="pub-title">Unpublish athlesite.com/${esc(live)}?</h2>${closeBtn}</div>
        <p class="pub-sub">Your link and its QR code will stop opening your page. Images and PDFs you’ve already shared stay as they are. Your page stays saved here, and you can publish it again any time.</p>
        <div class="pub-actions"><button type="button" class="btn btn-go pub-keep">Keep it live</button><button type="button" class="fr-skip pub-unpub-yes">Unpublish</button></div>
      </div>`;
      dlg.querySelector('.pub-keep').addEventListener('click', () => showLive());
      dlg.querySelector('.pub-unpub-yes').addEventListener('click', () => {
        live = ''; publishedView = null; publishedKey = ''; publishedAt = 0;
        syncButton();
        dlg.close();
        S.toast && S.toast('Unpublished. Only you can see your page now.');
      });
      dlg.querySelector('.pub-keep').focus();
    }

    // — The share kit: always the published version (what the link shows), never the draft —
    const shared = () => {
      const pub = structuredClone(publishedView);
      pub.data.slug = live;
      return S.photos ? S.photos.resolve(pub) : pub;
    };
    const pageUrl = () => `https://athlesite.com/${live}`;
    function shareKit() {
      if (!A.shareImage || !A.qrSvg) return '';
      const p = shared();
      const fonts = A.cardFonts(p);
      if (fonts && !document.querySelector(`link[data-card-fonts="${CSS.escape(fonts)}"]`)) {
        const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = fonts; l.dataset.cardFonts = fonts; document.head.append(l);
      }
      return `<figure class="pub-og"><div class="pub-og-img">${A.shareImage(p, 'link')}</div>
          <figcaption>How your link looks when you text it, DM it or post it.</figcaption></figure>
        <div class="pub-kit">
          <div class="pub-qr">${A.qrSvg(pageUrl(), { label: `QR code for athlesite.com/${live}` })}</div>
          <div class="pub-kit-list">
            <button type="button" class="pub-kit-btn pub-qr-dl"><b>Download QR code</b><span>For camps, showcases and printouts</span></button>
            <button type="button" class="pub-kit-btn pub-story"><b>Story image</b><span>For Instagram and TikTok stories</span></button>
            <button type="button" class="pub-kit-btn pub-print"><b>One-page sheet</b><span>Print it, or save a PDF to email coaches</span></button>
          </div>
        </div>
        <p class="pub-proto">Prototype: the story image opens to save. The product downloads it as a picture.</p>`;
    }
    // The preview is the real 1200×630 design, scaled to the dialog's width.
    function fitPreview() {
      const box = dlg.querySelector('.pub-og-img'), img = box && box.firstElementChild;
      if (!img) return;
      const fit = () => { const k = box.clientWidth / 1200; img.style.transform = `scale(${k})`; box.style.height = `${630 * k}px`; };
      fit();
      document.fonts.ready.then(() => { fit(); A.fitCards && A.fitCards(box); A.fitShare && A.fitShare(box); });
    }
    function downloadQr() {
      const svg = A.qrSvg(pageUrl());
      const img = new Image();
      img.onload = () => {
        const cv = document.createElement('canvas'); cv.width = cv.height = 1200;
        const g = cv.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(img, 0, 0, 1200, 1200);
        cv.toBlob((blob) => {
          const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `athlesite-${live}-qr.png` });
          document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        }, 'image/png');
      };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }
    function openStory() {
      const p = shared(), base = location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
      const w = window.open('', '_blank');
      if (!w) { S.toast && S.toast('Allow pop-ups for the Studio to open the story image.', { error: true }); return; }
      w.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Story image · athlesite.com/${esc(live)}</title>
        <meta name="viewport" content="width=1080"><base href="${esc(base)}">
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap">
        <link rel="stylesheet" href="${esc(A.cardFonts(p))}"><link rel="stylesheet" href="src/card.css"><link rel="stylesheet" href="src/share.css">
        <style>html,body{margin:0;background:#111}</style></head><body>${A.shareImage(p, 'story', { base })}</body></html>`);
      w.document.close();
      w.document.fonts.ready.then(() => { A.fitCards && A.fitCards(w.document); A.fitShare && A.fitShare(w.document); });
    }
    // The coach sheet: the published page, printed (only its sheet prints, see base.css), from a hidden frame.
    function printSheet() {
      const f = document.createElement('iframe');
      f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
      Object.assign(f.style, { position: 'fixed', right: '0', bottom: '0', width: '816px', height: '1056px', border: '0', opacity: '0', pointerEvents: 'none' });
      f.srcdoc = A.renderSite(shared(), { intro: 'never', updated: publishedAt }); // the date it was published, never the print date (Astra T23)
      f.onload = () => setTimeout(() => {
        f.contentWindow.focus(); f.contentWindow.print();
        setTimeout(() => f.remove(), 1000);
      }, 400);
      document.body.append(f);
    }

    dlg.addEventListener('click', (e) => {
      if (e.target.closest('.pub-x') || e.target === dlg) dlg.close(); // the close button, or a click on the backdrop
    });
    button.addEventListener('click', () => {
      if (live) showLive(); else showSetup();
      dlg.showModal();
      if (!live) { const i = dlg.querySelector('#pub-slug'); i.focus(); i.select(); }
    });
  }

  S.publish = { attach, check, slugify };
})();
