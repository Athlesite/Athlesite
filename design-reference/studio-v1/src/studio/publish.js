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

  /**
   * Everything a visitor gets, in words the athlete can check, from the same public copy the page is made of (Astra B11).
   * One row for each thing: [key, name, what it says]. v1.15 (CFul: "make sure the publish review clearly shows them
   * what's going public"): the real words and numbers, not only that a section is there.
   */
  function rowsOf(v) {
    const d = v.data, look = (A.LOOKS || {})[v.design.look], secs = A.visibleSections ? A.visibleSections(v, look && look.order) : [], on = (k) => secs.includes(k);
    const t = (x) => String(x || '').trim(), join = (list, by = ', ') => list.map(t).filter(Boolean).join(by), many = (n, one, more) => `${n} ${n === 1 ? one : more || one + 's'}`;
    const cut = (x, n = 110) => (t(x).length > n ? t(x).slice(0, n).replace(/\s+\S*$/, '') + '…' : t(x));
    const sport = d.sport && d.sport !== 'other' && A.SPORTS[d.sport] ? A.SPORTS[d.sport].label : '', cat = A.sportOf(d), college = d.level === 'college';
    const titles = A.sectionTitles ? A.sectionTitles(v) : {};
    const status = [d.level === 'hs' && d.recruitingStatus === 'open' && 'Open to recruiting', d.level === 'hs' && d.recruitingStatus === 'committed' && (t(d.committedTo) ? `Committed to ${t(d.committedTo)}` : 'Committed'),
      college && d.transferPortal && 'In the transfer portal', college && d.draftEligible && 'Draft eligible'];
    const own = (cat.details || []).map((x) => d.sportDetails && t(d.sportDetails[x.key]) && `${x.label}: ${t(d.sportDetails[x.key])}`);
    const social = { instagram: 'Instagram', twitter: 'X', tiktok: 'TikTok', youtube: 'YouTube', hudl: 'Hudl', website: 'Website' };
    return [
      ['photo', 'Cover photo', d.heroPhotoUrl && join(['Yes', d.heroPhotoAlt && `described as “${cut(d.heroPhotoAlt, 60)}”`])],
      ['name', 'Name', A.fullName(d)],
      ['sport', 'Sport', join([sport, d.position, cat.number !== false && t(d.jerseyNumber) && `No. ${t(d.jerseyNumber)}`], ' · ')],
      ['school', college || d.level === 'hs' ? 'School' : 'Team', join([d.schoolOrTeam, d.level === 'pro' && d.league, d.level === 'hs' && t(d.classYear) && `Class of ${d.classYear}`,
        college && join([d.redshirt && 'Redshirt', d.academicYear], ' '), college && t(d.eligibility) && `${d.eligibility} left`, college && d.division, college && d.conference], ' · ')],
      ['headline', 'Headline', d.tagline],
      ['home', 'Hometown', A.location(d)],
      ['size', 'Height, weight', join([d.heightIn ? A.heightLabel(d.heightIn) : '', d.weightLb ? `${d.weightLb} lb` : ''], ' · ')],
      ['grades', 'GPA and major', join([d.gpa, d.intendedMajor], ' · ')],
      ['more', 'More details', join(own, ' · ')],
      ['recruiting', 'Recruiting', join(status)],
      ['film', 'Film', on('film') && join(d.highlightLinks.map((x, i) => t(x.label) || `Video ${i + 1}`))],
      ['stats', titles.stats && !/stat/i.test(titles.stats) ? `Stats (${titles.stats})` : 'Stats', on('stats') && join(d.stats.filter((x) => t(x.value)).map((x) => `${t(x.label)} ${t(x.value)}`.trim()))],
      ['results', 'Results', on('results') && many(d.results.filter((r) => Object.values(r).some((x) => typeof x === 'string' && t(x))).length, 'result')],
      ['story', 'Story', on('story') && `“${cut(d.bio)}” (${many(t(d.bio).split(/\s+/).length, 'word')})`],
      ['custom', 'Your section', on('custom') && `${t(d.custom.title)}: “${cut(d.custom.body, 80)}”`],
      ['milestones', 'Milestones', on('milestones') && join(d.milestones.filter((x) => t(x.title)).map((x) => x.title))],
      ['nil', 'NIL', on('nil') && join([`Open to ${d.level === 'pro' || d.level === 'amateur' ? 'partnerships' : 'NIL deals'}`, d.nilInterests && `“${cut(d.nilInterests, 80)}”`, join(d.nilOffers), join(d.nilAudience.filter((x) => t(x.value)).map((x) => `${t(x.label)} ${t(x.value)}`.trim())), d.nilPartners.length && `worked with ${join(d.nilPartners)}`], ' · ')],
      ['profiles', 'Profiles', join(d.profileLinks.map((x) => A.links && A.links.siteOf(x.url)))],
      ['social', 'Social', join(Object.keys(social).map((k) => t(d.social[k]) && `${social[k]} ${k === 'website' ? t(d.social[k]) : '@' + t(d.social[k]).replace(/^@/, '')}`))],
    ].filter((r) => r[2]);
  }

  // An email address or a phone number typed into something public. How to reach them stays off the page, so the review
  // points at the ones they wrote in themselves.
  // Shaped like a number people dial, so "2023 2024 2025" and race times don't set it off.
  const REACH = /[^\s@]+@[^\s@]+\.[a-z]{2,}|(?:^|\D)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)|\+\d[\d\s().-]{7,}\d/i;
  function reachIn(v) {
    const d = v.data, has = (...x) => x.some((s) => REACH.test(String(s || '')));
    return [has(d.bio) && 'Story', has(d.custom.title, d.custom.body) && 'Your section', has(d.tagline) && 'Headline', has(d.nilInterests, ...d.nilOffers, ...d.nilPartners) && 'NIL',
      has(...d.milestones.flatMap((x) => [x.title, x.detail])) && 'Milestones', has(...d.stats.flatMap((x) => [x.label, x.value, x.context])) && 'Stats', has(...d.highlightLinks.map((x) => x.label)) && 'Film',
      has(d.schoolOrTeam, d.heroPhotoAlt, d.intendedMajor) && 'Cover or Details'].filter(Boolean);
  }

  /** What the athlete filled in that visitors won't get: not public yet, hidden by them, or never shown. */
  function heldBack(p) {
    const src = p.data, d = A.publicView(p).data, off = (k) => p.design.hidden.includes(k), filled = (x) => (Array.isArray(x) ? x.length > 0 : !!(x && String(x).trim()));
    const names = { film: 'Film', stats: 'Stats', results: 'Results', story: 'Story', custom: 'Your section', milestones: 'Milestones', nil: 'NIL', details: 'Details' };
    return {
      notYet: [filled(src.gallery) && !off('gallery') && 'gallery', !off('film') && src.highlightLinks.some((x) => x.poster) && 'video pictures'].filter(Boolean),
      byYou: Object.keys(names).filter((k) => off(k) && A.sectionHasContent(k, src)).map((k) => names[k]),
      contact: filled(src.recruitingContact) || (src.nilOpen && filled(src.nilContact)),
      broken: off('film') ? 0 : src.highlightLinks.filter((x) => (x.label || x.url) && !d.highlightLinks.some((y) => y.url === x.url && y.label === x.label)).length,
    };
  }
  /** One line for Preview: what's filled in but missing from the page, and why ('' when nothing is). */
  S.leftOut = (p) => {
    const { notYet, byYou, contact } = heldBack(p);
    return [notYet.length ? `Not public yet, so visitors won’t see: ${notYet.join(', ')}.` : '', byYou.length ? `Hidden by you: ${byYou.join(', ')}.` : '', contact ? 'Your contact details never show.' : ''].filter(Boolean).join(' ');
  };

  const table = (rows) => `<dl class="pub-rows">${rows.map(([, name, words, tag]) => `<div><dt>${esc(name)}${tag ? `<span class="pub-tag">${tag}</span>` : ''}</dt><dd>${esc(words)}</dd></div>`).join('')}</dl>`;
  /** First, above the list: Publish is always in reach, so this can't wait at the bottom. */
  function reachHtml(p) {
    const reach = reachIn(A.publicView(p));
    return reach.length ? `<p class="pub-need">There’s an email address or phone number in: ${esc(reach.join(', '))}. Everyone will be able to see it.</p>` : '';
  }
  function warnings(p) {
    const { notYet, byYou, contact, broken } = heldBack(p);
    return `${broken ? `<p class="pub-note">${broken} film ${broken === 1 ? 'row has' : 'rows have'} no working link yet, so ${broken === 1 ? 'it doesn’t' : 'they don’t'} show.</p>` : ''}
      ${notYet.length ? `<p class="pub-note">Not public yet, so visitors won’t see: ${esc(notYet.join(', '))}.</p>` : ''}
      ${byYou.length ? `<p class="pub-note">Hidden by you: ${esc(byYou.join(', '))}.</p>` : ''}
      ${contact ? '<p class="pub-note">Your contact details stay private.</p>' : ''}`;
  }

  /** Before the first publish: everything that goes public. */
  function reviewHtml(p) {
    const rows = rowsOf(A.publicView(p));
    return `<h3 class="pub-h">Going public</h3>
      ${reachHtml(p)}
      ${rows.length ? table(rows) : ''}
      ${rows.length > 1 || !String(p.data.firstName || '').trim() ? '' : '<p class="pub-note">Only your name so far. Add more in the editor any time.</p>'}
      ${warnings(p)}
      <p class="pub-note">Don’t want something here? Hide its section with the eye, or empty the box.</p>`;
  }

  /** Before later publishes: what changes for visitors, against what is live now. */
  function changesHtml(p, liveView) {
    const now = A.publicView(p), was = new Map(rowsOf(liveView).map((r) => [r[0], r])), rows = rowsOf(now), have = new Set(rows.map((r) => r[0])), same = (k, a, b) => JSON.stringify(k(a)) === JSON.stringify(k(b));
    // A row's words can be cut short or only counted, so a change is looked for in the fields themselves.
    const parts = { photo: (d) => [d.heroPhotoUrl, d.heroPhotoPositionX, d.heroPhotoPositionY, d.heroPhotoZoom, d.heroPhotoAlt], film: (d) => d.highlightLinks, stats: (d) => d.stats, results: (d) => [d.results, d.resultsTitle, d.resultColumns], story: (d) => d.bio, custom: (d) => d.custom,
      milestones: (d) => d.milestones, nil: (d) => [d.nilOpen, d.nilInterests, d.nilOffers, d.nilAudience, d.nilPartners], profiles: (d) => d.profileLinks };
    const out = [
      ...rows.filter((r) => !was.has(r[0])).map((r) => [...r, 'New']),
      ...rows.filter((r) => was.has(r[0]) && (was.get(r[0])[2] !== r[2] || (parts[r[0]] && !same(parts[r[0]], now.data, liveView.data)))).map((r) => [...r, 'Changed']),
      ...[...was.values()].filter((r) => !have.has(r[0])).map((r) => [r[0], r[1], 'Comes off your page', 'Removed']),
    ];
    const order = (v) => { const look = (A.LOOKS || {})[v.design.look]; return A.visibleSections(v, look && look.order).filter((k) => !(A.PRIVATE_SECTIONS || []).includes(k)); };
    const kept = (a, b) => order(a).filter((k) => order(b).includes(k)).join(), style = (v) => JSON.stringify(Object.assign({}, v.design, { hidden: 0, order: 0, layout: Object.assign({}, v.design.layout, { gallery: '' }) }));
    if (style(now) !== style(liveView) || kept(now, liveView) !== kept(liveView, now)) out.push(['design', 'Design', 'The look, colors, layout or order of your page', 'Changed']);
    return `<h3 class="pub-h">What changes for visitors</h3>${reachHtml(p)}${out.length ? table(out) : '<p class="pub-note">Small changes to your page.</p>'}${warnings(p)}`;
  }

  function attach(button, { get, setSlug, visit, subscribe, editName }) {
    // The link name; what visitors see on it, as a page and as a comparable key; when it was published; and a
    // link name typed but not published yet (kept across "See it as a visitor", Astra B05). In memory only.
    let live = '', publishedView = null, publishedKey = '', publishedAt = 0, draftSlug = '';
    // The link this page was first published at. It's theirs from then on, also while unpublished: links and QR codes
    // already out there keep working, and nobody else gets the name (both founders, 2026-12-22).
    let claimed = '';
    const pending = () => !!live && A.publicKey(get()) !== publishedKey;
    // What the open sheet is asking the athlete to confirm: the page as a visitor would get it, and how to ask again.
    // If the page changes underneath (another tab), what's on the sheet is never what gets published.
    let review = null;
    const stale = () => !!review && A.publicKey(get()) !== review.key;
    const CHANGED = '<p class="pub-need pub-changed" role="alert">Your page changed in another tab. Check it again before you publish.</p>';
    const hasName = () => !!String(get().data.firstName || '').trim();
    const dlg = document.createElement('dialog');
    dlg.className = 'pub';
    // v1.10 (Astra #08): when a click replaces the sheet, the rest of that press (a double click, a second tap)
    // must not land on whatever now sits under the finger (it was Unpublish).
    let swappedAt = 0;
    const swapped = () => { swappedAt = performance.now(); };
    // The moment a page goes live: the sheet grows to its new size, the cover rises into place, then the link
    // and the buttons follow. Under a second, everything usable from the first frame. Calm, Off and reduced
    // motion: it just appears.
    let growing = null;
    const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || ['calm', 'off'].includes(get().design.motion);
    function arrive(fromHeight) {
      if (still() || !dlg.open) return;
      const card = dlg.querySelector('.pub-card'); if (!card) return;
      card.classList.add('is-arriving');
      const to = dlg.offsetHeight;
      if (growing) growing.cancel();
      if (fromHeight && Math.abs(to - fromHeight) > 2) {
        dlg.style.overflow = 'hidden'; // no scrollbar flashing by while it grows
        growing = dlg.animate([{ height: fromHeight + 'px' }, { height: to + 'px' }], { duration: 420, easing: 'cubic-bezier(.22,1,.36,1)' });
        const g = growing, end = () => { if (growing !== g) return; growing = null; dlg.style.overflow = ''; };
        g.onfinish = g.oncancel = end;
        setTimeout(end, 700); // whatever happens to the animation, the sheet scrolls again
      }
    }
    // The share image's own fonts, asked for while the setup is open, so the cover arrives in its real type.
    function warmFonts() {
      if (!A.cardFonts || !A.publicView) return;
      const fonts = A.cardFonts(A.publicView(get()));
      if (!fonts || document.querySelector(`link[data-card-fonts="${CSS.escape(fonts)}"]`)) return;
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = fonts; l.dataset.cardFonts = fonts; document.head.append(l);
    }
    dlg.addEventListener('click', (e) => { if (e.detail > 1 && performance.now() - swappedAt < 600 && !e.target.closest('.pub-x')) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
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
    // v1.10 (Astra #04): a different page (an opened file, a new page, an example) is never live at the last
    // page's link. Only the same page coming back from another tab keeps its publish state.
    if (subscribe) subscribe((p, change) => {
      // A different page: loaded here, from another tab (change.page), or by Undo/Redo back across an import.
      const otherPage = change && ((change.kind === 'load' && change.key !== 'other-tab') || change.page);
      // Published or not, everything typed or reviewed here was about the last page: its link and the open sheet go
      // too, or the next Publish would put a different athlete at the link confirmed for this one (Codex sweep #1).
      if (otherPage) {
        live = ''; publishedView = null; publishedKey = ''; publishedAt = 0; draftSlug = ''; claimed = ''; review = null;
        if (dlg.open) { dlg.close(); if (S.toast) S.toast('A different page is open here now. Choose Publish again to check it.'); }
        syncButton(); return;
      }
      if (live) syncButton();
      if (dlg.open && stale()) review.again(true);
    });
    // For the visitor view and the printed sheet: the real publish date, or none (Astra T23).
    S.publishState = { live: () => live, pending, publishedAt: () => publishedAt };

    const closeBtn = '<button type="button" class="icon-btn pub-x" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    const goVisit = (msg) => { dlg.close(); visit(); S.toast && S.toast(msg); };
    const publishNow = () => { const p = get(); publishedView = A.publicView(p); publishedKey = A.publicKey(p); publishedAt = Date.now(); draftSlug = ''; syncButton(); };
    // A page can't go live without a first name, on the first publish or any later one (Astra B04).
    const needName = '<p class="pub-need" role="alert">Add your first name to publish. <button type="button" class="link-btn pub-name">Add it</button></p>';
    const wireName = () => { const b = dlg.querySelector('.pub-name'); if (b) b.addEventListener('click', () => { dlg.close(); if (editName) editName(); }); };
    const focusTitle = () => { const t = dlg.querySelector('#pub-title'); t.tabIndex = -1; t.focus({ preventScroll: true }); dlg.querySelector('.pub-card').scrollTop = 0; dlg.scrollTop = 0; };

    function showSetup(changed) {
      swapped();
      review = { key: A.publicKey(get()), again: showSetup };
      warmFonts();
      const p = get(), d = p.data;
      // The suggestion is the name run together (jordanbell): the style the homepage and every example use.
      // The hyphenated form (jordan-bell) is the fallback when that one can't be had.
      const joined = slugify(`${d.firstName}${d.lastName}`.replace(/[\s-]+/g, '')), hyphened = slugify(`${d.firstName} ${d.lastName}`);
      const suggestion = draftSlug || d.slug || (check(joined).ok ? joined : check(hyphened).ok ? hyphened : joined || hyphened);
      dlg.innerHTML = `<div class="pub-card">
        <div class="pub-head"><h2 id="pub-title">Publish your page</h2>${closeBtn}</div>
        <p class="pub-sub">${claimed ? 'Check what visitors will see, then publish. You can unpublish any time.' : 'Choose your link, check what visitors will see, then publish. You can unpublish any time.'}</p>
        ${changed === true ? CHANGED : ''}
        ${claimed ? `<p class="pub-label">Your link</p>
        <p class="pub-mine">athlesite.com/${esc(claimed)}</p>
        <p class="pub-note">It’s the same link as before, so anything you’ve already shared works again.</p>` : `<label class="pub-label" for="pub-slug">Your link</label>
        <div class="pub-link"><span aria-hidden="true">athlesite.com/</span><input id="pub-slug" value="${esc(suggestion)}" maxlength="30" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="pub-check"></div>
        <p class="pub-check" id="pub-check" aria-live="polite"></p>
        <p class="pub-note">You can’t change your link after you publish.</p>`}
        ${reviewHtml(p)}
        <button type="button" class="link-btn pub-visit">See it as a visitor</button>
        ${hasName() ? '' : needName}
        <div class="pub-actions pub-stick"><button type="button" class="btn btn-go pub-go">Publish</button><button type="button" class="fr-skip pub-cancel">Not yet</button></div>
        <p class="pub-proto">Prototype: nothing goes online. The example pages’ names count as taken.</p>
      </div>`;
      const input = dlg.querySelector('#pub-slug'), out = dlg.querySelector('.pub-check'), go = dlg.querySelector('.pub-go');
      const sync = () => {
        if (claimed) { go.disabled = !hasName(); return { ok: true }; }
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
      if (input) input.addEventListener('input', sync);
      sync();
      wireName();
      dlg.querySelector('.pub-visit').addEventListener('click', () => goVisit(S.phoneDock && S.phoneDock.on() ? 'This is your page as a visitor sees it. My page takes you back to editing; your link name is kept.' : 'This is your page as a visitor sees it. Choose Publish again to come back: your link name is kept.'));
      dlg.querySelector('.pub-cancel').addEventListener('click', () => dlg.close());
      go.addEventListener('click', () => {
        if (!sync().ok || !hasName()) return;
        if (stale()) { showSetup(true); return; }
        review = null;
        claimed = claimed || input.value;
        setSlug(claimed);
        live = claimed;
        publishNow();
        showLive('Your page is live');
      });
    }

    // A published page: either up to date (the link first, then more ways to share), or with private changes
    // waiting (publishing them first, then the live page and its share kit, clearly labeled; Astra T07).
    function showLive(title, changed) {
      const changes = pending();
      review = { key: A.publicKey(get()), again: () => showLive('', true) };
      const before = dlg.open ? dlg.offsetHeight : 0;
      // v1.10 (Willy + Astra): publishing ends on the page itself, ready to send. The share image is the hero,
      // Link / Story / QR code switch what it shows, and Copy link (blue) sits next to the phone's own Share.
      const canShare = !!navigator.share;
      const actions = `<p class="pub-url">athlesite.com/${esc(live)}</p>
          <div class="pub-actions pub-send"><button type="button" class="btn pub-copy"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg>Copy link</button>${canShare ? '<button type="button" class="btn pub-share"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>Share</button>' : ''}</div>`;
      const status = '<p class="pub-status" role="status"></p>';
      const tail = `${status}<div class="pub-more"><button type="button" class="link-btn pub-print">Print a one-page sheet for coaches</button><button type="button" class="link-btn pub-unpub">Unpublish this page…</button></div>`;
      swapped();
      dlg.innerHTML = changes ? `<div class="pub-card">
          <div class="pub-head"><h2 id="pub-title">${title || 'Publish your changes?'}</h2>${closeBtn}</div>
          <p class="pub-sub">Your page is live. The changes you’ve made since are private until you publish them.</p>
          ${changed ? CHANGED : ''}
          ${changesHtml(get(), publishedView)}
          <button type="button" class="link-btn pub-visit">See the changes as a visitor</button>
          ${hasName() ? '' : needName}
          <div class="pub-actions pub-stick"><button type="button" class="btn btn-go pub-go pub-go-changes"${hasName() ? '' : ' disabled'}>Publish changes</button><button type="button" class="fr-skip pub-later">Not yet</button></div>
          <h3 class="pub-h pub-h-live">Share your live page (without these changes)</h3>
          <p class="pub-livenow"><i aria-hidden="true"></i>Live now · ${esc((A.fullName && A.fullName(shared().data)) || 'your page')}</p>
          ${shareBlock()}
          ${actions}
          ${tail}
        </div>` : `<div class="pub-card">
          <div class="pub-head"><h2 id="pub-title">${title || 'Your page is published'}</h2>${closeBtn}</div>
          <p class="pub-sub">Anyone with your link can view it. New changes stay private until you publish them.</p>
          ${shareBlock()}
          ${actions}
          ${tail}
          <div class="pub-actions pub-end"><button type="button" class="btn pub-done">Done</button></div>
        </div>`;
      // The dialog sits above the toasts, so the button itself says it worked.
      const copy = dlg.querySelector('.pub-copy'), copyHtml = copy.innerHTML;
      const check = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
      const say = (t) => { const st = dlg.querySelector('.pub-status'); if (st) st.textContent = t; };
      const selectUrl = () => { const u = dlg.querySelector('.pub-url'); if (!u) return; const r = document.createRange(); r.selectNodeContents(u); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); };
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(pageUrl()); copy.innerHTML = check + 'Link copied'; say('Link copied.'); setTimeout(() => { if (copy.isConnected) copy.innerHTML = copyHtml; }, 2400); }
        // No clipboard (permission, older browser): the link is selected, ready for the phone's own Copy.
        catch (e) { selectUrl(); say('Your link is selected. Copy it from here.'); }
      });
      const on = (sel, fn) => { const b = dlg.querySelector(sel); if (b) b.addEventListener('click', fn); };
      // The phone's own share sheet. Closing it without sharing says nothing (it isn't an error).
      // The title comes from the published page, like everything shared (Astra #01: it used the draft's name).
      on('.pub-share', async () => {
        const name = A.fullName ? A.fullName(shared().data) : '';
        try { await navigator.share({ title: `${name || 'My page'} · Athlesite`, url: pageUrl() }); say(''); }
        catch (e) { if (e && e.name !== 'AbortError') { selectUrl(); say('Sharing didn’t open. Your link is selected: copy it instead.'); } }
      });
      wireFormats();
      wireName();
      on('.pub-qr-dl', downloadQr);
      on('.pub-story', openStory);
      on('.pub-print', printSheet);
      on('.pub-visit', () => goVisit('This is how visitors will see your page once you publish.'));
      on('.pub-go', () => { if (!hasName()) return; if (stale()) { review.again(true); return; } publishNow(); showLive('Your changes are live'); });
      on('.pub-later', () => dlg.close());
      on('.pub-done', () => dlg.close());
      on('.pub-unpub', showUnpublish);
      if (title) { focusTitle(); arrive(before); } else (dlg.querySelector('.pub-go:not(:disabled)') || dlg.querySelector('.pub-copy')).focus({ preventScroll: true });
    }

    // Unpublishing is its own step, away from Done, saying exactly what stops working (Astra T08).
    function showUnpublish() {
      swapped();
      review = null;
      dlg.innerHTML = `<div class="pub-card">
        <div class="pub-head"><h2 id="pub-title">Unpublish athlesite.com/${esc(live)}?</h2>${closeBtn}</div>
        <p class="pub-sub">Your link and its QR code will stop opening your page. Images and PDFs you’ve already shared stay as they are. Your page stays saved here, and you can publish it again at this link any time.</p>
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
    function shareBlock() {
      if (!A.shareImage || !A.qrSvg) return '';
      const p = shared();
      const fonts = A.cardFonts(p);
      if (fonts && !document.querySelector(`link[data-card-fonts="${CSS.escape(fonts)}"]`)) {
        const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = fonts; l.dataset.cardFonts = fonts; document.head.append(l);
      }
      return `<div class="pub-show">
          <div class="pub-stage">
            <figure class="pub-pane pub-og" data-pane="link"><div class="pub-og-img">${A.shareImage(p, 'link')}</div><figcaption>How your link looks when you text it, DM it or post it.</figcaption></figure>
            <figure class="pub-pane pub-st" data-pane="story" hidden><div class="pub-st-img">${A.shareImage(p, 'story')}</div><figcaption>For Instagram and TikTok stories. <button type="button" class="link-btn pub-story">Save the story image</button></figcaption></figure>
            <figure class="pub-pane pub-qrp" data-pane="qr" hidden><div class="pub-qr">${A.qrSvg(pageUrl(), { label: `QR code for athlesite.com/${live}` })}</div><figcaption>For camps, showcases and printouts. <button type="button" class="link-btn pub-qr-dl">Download the QR code</button></figcaption></figure>
          </div>
          <div class="pub-fmt"></div>
        </div>`;
    }
    // Link / Story / QR code: one choice row; each preview is the real design, scaled to fit.
    function wireFormats() {
      const box = dlg.querySelector('.pub-fmt'); if (!box || !S.ui) { fitPreview(); return; }
      const show = (v) => { dlg.querySelectorAll('.pub-pane').forEach((x) => { x.hidden = x.dataset.pane !== v; }); fitPreview(); };
      const seg = S.ui.Seg({ label: 'Share as', onPick: show });
      seg.items([{ id: 'link', label: 'Link' }, { id: 'story', label: 'Story' }, { id: 'qr', label: 'QR code' }]);
      box.append(seg.el); seg.set('link', true);
      fitPreview();
      // Rotating or resizing with the sheet open refits the preview (Astra #09).
      if (dlg._fitRO) dlg._fitRO.disconnect();
      let lastW = 0;
      dlg._fitRO = new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width); if (w !== lastW) { lastW = w; fitPreview(); } });
      dlg._fitRO.observe(dlg.querySelector('.pub-show'));
    }
    // The previews are the real 1200×630 and 1080×1920 designs, scaled to the dialog.
    function fitPreview() {
      const fitOne = (box, w, h, byHeight) => {
        const img = box && box.firstElementChild; if (!img || !box.offsetParent) return;
        const k = byHeight ? Math.min(byHeight / h, box.parentElement.clientWidth / w) : box.clientWidth / w;
        img.style.transform = `scale(${k})`; box.style.height = `${h * k}px`; if (byHeight) box.style.width = `${w * k}px`;
      };
      const fit = () => { fitOne(dlg.querySelector('.pub-og-img'), 1200, 630); fitOne(dlg.querySelector('.pub-st-img'), 1080, 1920, Math.min(360, innerHeight * 0.42)); };
      fit();
      document.fonts.ready.then(() => { fit(); A.fitCards && A.fitCards(dlg); A.fitShare && A.fitShare(dlg); });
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
      if (live) return;
      const i = dlg.querySelector('#pub-slug'), go = dlg.querySelector('.pub-go');
      if (i) { i.focus(); i.select(); } else if (go.disabled) focusTitle(); else go.focus({ preventScroll: true }); // the link is fixed: straight to Publish
    });
  }

  S.publish = { attach, check, slugify };
})();
