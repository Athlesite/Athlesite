/*
 * Gallery "Album" (v1.16), from Astra's handoff. Runs once per page, after site.js, only on pages that show it.
 * render.js leaves the photos in an inert <template>, in the athlete's order; this builds the prints (four on a wide
 * screen, three on a phone or beside a tall front print), the arrows and swipe, and the full-size viewer.
 * It never moves the page and never plays by itself.
 *
 * Added to Astra's version: arrangements for tall photos, and a way for the Studio to bring any photo to the front
 * ("album:show", "album:lead"), since a page only has the visible prints in it.
 */
(() => {
  'use strict';
  const section = document.querySelector('#gallery.album');
  const source = section && section.querySelector('template');
  if (!source || section.hasAttribute('data-mounted')) return;
  const photos = [...source.content.children], n = photos.length;
  if (!n) return;
  section.setAttribute('data-mounted', '');
  const root = document.documentElement;
  // The Studio redraws the page after every edit: prints already on screen are simply there, they don't arrive again.
  const redrawn = root.classList.contains('studio-settle');
  const still = new URLSearchParams(location.search).get('static') === '1' || root.hasAttribute('data-still');
  const mode = still ? 'off' : root.dataset.motion || 'full', reduce = matchMedia('(prefers-reduced-motion:reduce)');
  const phone = matchMedia('(max-width:700px)'), tablet = matchMedia('(min-width:701px) and (max-width:900px)');
  const quiet = () => reduce.matches || mode === 'off' || !section.animate;
  const at = (i) => (i + n) % n, num = (i) => String(i + 1).padStart(2, '0');
  const key = (i) => photos[i].dataset.item || 'gallery:' + i;
  const cap = (i) => photos[i].dataset.caption, desc = (i) => cap(i) || photos[i].alt || '';
  const say = (i, verb = 'Open') => `${verb} photo ${i + 1} of ${n}${desc(i) ? ': ' + desc(i) : ''}`;

  // — Small builders. Captions only ever go in as text. —
  const ICONS = {
    arrow: '<path d="M3 12h17m-7-7 7 7-7 7"/>',
    expand: '<path d="M4 10V4h6 M14 4h6v6 M20 14v6h-6 M10 20H4v-6"/>',
    grid: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/>',
    close: '<path d="m5 5 14 14M19 5 5 19"/>',
  };
  function add(parent, tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text !== undefined) el.textContent = text;
    parent.append(el);
    return el;
  }
  const span = (p, cls, text) => add(p, 'span', cls, text);
  function icon(p, name) {
    const s = span(p, 'agicon');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  }
  /** tool: a control of the album itself. In the Studio it works as on the page instead of opening the editor. */
  function button(p, cls, label, fn, name, tool) {
    const b = add(p, 'button', cls);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.onclick = fn;
    if (tool) b.dataset.galleryTool = '';
    if (name) icon(b, name);
    return b;
  }
  function arrows(p, move) {
    const box = add(p, 'div', 'steps');
    button(box, 'previous', 'Previous photo', () => move(-1), 'arrow', true);
    button(box, 'next', 'Next photo', () => move(1), 'arrow', true);
  }
  const tall = []; // by photo, known once it has loaded: standing clearly taller than wide
  function photo(p, i, lazy) {
    const pic = span(p, 'scene'), img = photos[i].cloneNode();
    img.removeAttribute('data-item'); img.removeAttribute('data-caption');
    img.decoding = 'async'; img.draggable = false;
    if (lazy) img.loading = 'lazy';
    img.addEventListener('load', () => { const t = img.naturalHeight > img.naturalWidth * 1.1; if (tall[i] !== t) { tall[i] = t; arrange(); } });
    img.addEventListener('error', () => { pic.classList.add('failed'); span(pic, 'fallback', 'Photo unavailable'); }, { once: true });
    pic.append(img);
    return pic;
  }
  /** The photo either side of the ones showing loads ahead, so its shape is known before it's the one in front. */
  function peek(i) {
    if (tall[i] !== undefined) return;
    const img = new Image();
    img.onload = () => { if (tall[i] === undefined) tall[i] = img.naturalHeight > img.naturalWidth * 1.1; };
    img.src = photos[i].src;
  }
  const ahead = () => { if (n > 2) { peek(at(idx - 1)); peek(at(idx + cards.length)); } };
  function swipe(el, fn) {
    let start = null, quietUntil = 0;
    el.addEventListener('pointerdown', (e) => { if (e.isPrimary && e.pointerType !== 'mouse') start = [e.clientX, e.clientY, e.pointerId]; });
    el.addEventListener('pointercancel', () => { start = null; });
    el.addEventListener('pointerup', (e) => {
      if (!start || e.pointerId !== start[2]) return;
      const dx = e.clientX - start[0], dy = e.clientY - start[1];
      start = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > 1.4 * Math.abs(dy)) { quietUntil = performance.now() + 360; fn(dx < 0 ? 1 : -1); }
    });
    // The tap that ends a swipe doesn't also open the photo.
    el.addEventListener('click', (e) => { if (e.detail && performance.now() < quietUntil) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  }

  // — The prints —
  const wrap = add(section, 'div', 'wrap agwrap'), live = span(section, 'sr-only');
  live.setAttribute('aria-live', 'polite');
  const head = add(wrap, 'div', 'ghead'), wall = add(wrap, 'div', 'mounts'), tools = add(wrap, 'div', 'albumtools');
  add(head, 'h2', 'gtitle', section.dataset.title || 'Gallery').id = 'gallery-title';
  span(head, 'leader');
  const browse = button(head, 'browse', `View all ${n} photos`, () => openGrid(), 'grid', true);
  span(browse, '', 'View all'); span(browse, 'qty', n);
  browse.setAttribute('aria-haspopup', 'dialog');
  // With one or two photos everything is already in front of you.
  if (n > 2) { arrows(tools, step); swipe(wall, step); } else tools.hidden = true;

  const cards = [], playing = new Set();
  let idx = 0;
  function animate(el, frames, options) {
    if (quiet()) return;
    const a = el.animate(frames, { easing: 'cubic-bezier(.21,.72,.21,1)', ...options });
    playing.add(a);
    a.oncancel = a.onfinish = () => playing.delete(a);
  }
  function cancel() {
    for (const a of [...playing]) a.cancel();
    playing.clear();
    wall.querySelectorAll('.oldshot').forEach((x) => x.remove());
  }
  /** How many prints, and which arrangement: from the shapes of the photos now showing. Never changes the board's height. */
  function arrange() {
    const lead = !!tall[idx];
    const show = Math.min(n, phone.matches || (tablet.matches && lead) ? 3 : 4);
    while (cards.length > show) cards.pop().remove();
    const grew = cards.length < show;
    while (cards.length < show) cards.push(mount(cards.length));
    if (grew) cards.forEach((b, k) => { if (!b.dataset.item) fill(b, k, 0); });
    const rest = (show === 4 ? [2, 3] : show === 3 ? [1, 2] : show === 2 ? [1] : []).map((k) => !!tall[at(idx + k)]);
    wall.className = `mounts count${show}${lead ? ' lead-tall' : ''}${rest.length && rest.every(Boolean) ? ' rest-tall' : ''}${wall.classList.contains('before-entry') ? ' before-entry' : ''}`;
    browse.hidden = n <= show;
  }
  function mount(slot) {
    const b = button(wall, 'mount', 'Photo', () => openPhoto(at(idx + slot)));
    b.setAttribute('aria-haspopup', 'dialog');
    const mat = span(b, 'mat'), frame = span(mat, 'windowshot'), line = span(mat, 'imprint');
    span(line, 'serial'); span(line, 'printname');
    if (!slot) { icon(line, 'expand'); span(frame, 'glaze'); }
    return b;
  }
  function fill(b, k, dir) {
    const j = at(idx + k), frame = b.querySelector('.windowshot'), last = frame.querySelector('.scene');
    b.dataset.item = key(j);
    b.setAttribute('aria-label', say(j));
    b.querySelector('.serial').textContent = num(j);
    b.querySelector('.printname').textContent = cap(j);
    const next = photo(frame, j, !last); // the first ones load as the reader gets near
    if (!k) frame.append(frame.querySelector('.glaze'));
    if (!last) return;
    if (!dir || quiet()) return last.remove();
    const move = mode === 'calm' ? 0 : (phone.matches ? 4 : 9) * dir;
    const o = { duration: phone.matches ? 190 : 265, delay: mode === 'calm' ? 0 : k * 18, fill: 'backwards' };
    last.classList.add('oldshot');
    animate(next, [{ opacity: 0, transform: `translateX(${move}px)` }, { opacity: 1, transform: 'none' }], o);
    animate(b.querySelector('.imprint'), [{ opacity: 0.45 }, { opacity: 1 }], o);
    setTimeout(() => last.remove(), o.duration + o.delay + 50);
  }
  function show(i, dir) {
    cancel();
    idx = i;
    section.dataset.lead = key(i);
    cards.forEach((b, k) => fill(b, k, dir));
    arrange();
    if (dir) { live.textContent = say(i, 'Showing'); ahead(); }
  }
  function step(d) { show(at(idx + d), d); }
  /** The Studio's two asks, by row ("gallery:5"): "album:show" makes sure a photo is on the table, "album:lead" puts it in front. */
  for (const ask of ['album:show', 'album:lead']) section.addEventListener(ask, (e) => {
    const i = photos.findIndex((x) => x.dataset.item === e.detail);
    if (i >= 0 && (ask === 'album:lead' ? i !== idx : !cards.some((b) => b.dataset.item === e.detail))) show(i, 0);
  });
  section.addEventListener('keydown', (e) => {
    if (n < 3 || e.metaKey || e.altKey || e.ctrlKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault(); step(e.key === 'ArrowLeft' ? -1 : 1);
  });
  section.dataset.lead = key(0);
  arrange();
  phone.addEventListener('change', arrange); tablet.addEventListener('change', arrange);
  reduce.addEventListener('change', cancel);

  /** Once, when the reader gets there: the prints settle on the table and a soft light crosses the front one. */
  function settle() {
    cancel();
    wall.classList.remove('before-entry');
    if (quiet()) return;
    const light = phone.matches, calm = mode === 'calm';
    cards.forEach((card, k) => {
      const from = calm ? 'none' : `translateY(${light ? 5 : 10}px) rotate(${(k % 2 ? 1 : -1) * (light ? 0.45 : 1.05)}deg) scale(.99)`;
      animate(card, [{ opacity: calm ? 0.72 : 0.6, transform: from }, { opacity: 1, transform: 'none' }], { duration: calm ? 200 : light ? 295 : 415, delay: k * (calm ? 0 : light ? 25 : 42), fill: 'backwards' });
    });
    if (!calm) animate(wall.querySelector('.glaze'), [{ transform: 'translateX(-110%)', opacity: 0 }, { opacity: light ? 0.075 : 0.115, offset: 0.42 }, { transform: 'translateX(120%)', opacity: 0 }], { delay: light ? 125 : 190, duration: light ? 480 : 740, easing: 'cubic-bezier(.3,.15,.28,1)' });
  }
  if (window.IntersectionObserver) {
    if (!redrawn && !quiet()) wall.classList.add('before-entry');
    Promise.resolve(document.fonts && document.fonts.ready).then(() => requestAnimationFrame(() => {
      let first = true;
      const io = new IntersectionObserver((entries) => {
        const seen = entries.some((e) => e.isIntersecting), there = redrawn && first;
        first = false;
        if (seen) { io.disconnect(); ahead(); if (!there) settle(); }
      }, { threshold: 0.12 });
      io.observe(wall);
    }));
  }

  // — One photo, whole; and all of them —
  const dlg = add(document.body, 'dialog', 'viewer');
  dlg.setAttribute('aria-label', 'Photo viewer');
  const bar = add(dlg, 'div', 'vbar'), all = button(bar, 'all', 'All photos', () => openGrid(open), 'grid');
  span(all, '', 'All photos');
  const title = span(bar, 'vlabel'), counter = span(bar, 'meter');
  const close = button(bar, 'close', 'Close', () => dlg.close(), 'close');
  const body = add(dlg, 'div', 'vbody'), stage = add(body, 'div', 'fullscene'), grid = add(body, 'div', 'allgrid');
  const foot = add(dlg, 'div', 'vfoot'), note = span(foot, 'vnote');
  note.setAttribute('aria-live', 'polite');
  const turn = (d) => pick(at(open + d), d);
  if (n > 1) { arrows(foot, turn); swipe(stage, turn); }
  let open = 0, from = null, inGrid = false;

  function modal() {
    cancel();
    if (dlg.open) return;
    from = document.activeElement;
    dlg.showModal();
    root.classList.add('viewing');
  }
  function openGrid(i = 0) {
    if (!grid.childElementCount) photos.forEach((_, k) => {
      const b = button(grid, 'mini', say(k), () => openPhoto(k));
      photo(b, k, k > 5);
      const line = span(b, 'vline');
      span(line, 'serial', num(k));
      if (cap(k)) span(line, 'minicap', cap(k));
    });
    inGrid = true;
    modal();
    stage.replaceChildren();
    all.hidden = counter.hidden = stage.hidden = foot.hidden = true;
    grid.hidden = title.hidden = false;
    title.textContent = `All photos (${n})`;
    const target = grid.children[i];
    target.focus({ preventScroll: true });
    grid.scrollTop = Math.max(0, target.offsetTop - 10);
  }
  function pick(i, dir) {
    open = i;
    stage.replaceChildren();
    const shot = photo(stage, i), small = innerWidth <= 700;
    if (!quiet()) {
      if (dir) shot.animate([{ opacity: 0.58, transform: `translateX(${mode === 'calm' ? 0 : dir * (small ? 5 : 12)}px)` }, { opacity: 1, transform: 'none' }], { duration: small ? 175 : 260, easing: 'cubic-bezier(.2,.7,.25,1)' });
      else shot.animate([{ opacity: 0.4, transform: mode === 'calm' ? 'none' : 'scale(.988)' }, { opacity: 1, transform: 'none' }], { duration: small ? 160 : 230, easing: 'cubic-bezier(.22,.72,.18,1)' });
    }
    note.textContent = cap(i);
    counter.replaceChildren();
    span(counter, 'pos', num(i)); span(counter, 'slash', '/'); span(counter, 'total', num(n - 1));
    dlg.setAttribute('aria-label', say(i, 'Viewing'));
  }
  function openPhoto(i) {
    if (!dlg.open && section.hasAttribute('data-studio-pick')) return; // while editing, a photo opens its own row
    inGrid = false;
    modal();
    all.hidden = counter.hidden = n === 1;
    stage.hidden = foot.hidden = false;
    grid.hidden = title.hidden = true;
    pick(i, 0);
    close.focus({ preventScroll: true });
  }
  dlg.addEventListener('close', () => {
    root.classList.remove('viewing');
    stage.replaceChildren();
    // The photo they ended on is the one in front, unless it's already on the table.
    if (!inGrid && !cards.some((b) => b.dataset.item === key(open))) show(open, 0);
    (from && from.isConnected && from !== document.body ? from : cards[0]).focus({ preventScroll: true });
  });
  dlg.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the page (and the Studio around it) doesn't also act on it
    if (inGrid || n === 1 || e.altKey || e.metaKey || e.ctrlKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault(); turn(e.key === 'ArrowLeft' ? -1 : 1);
  });
})();
