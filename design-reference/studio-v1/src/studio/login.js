/*
 * Athlesite Studio: a returning athlete logs in (?login=1, the homepage's "Log in").
 * Their email, the 8-digit code sent to it, then their page. No age check or terms a second time.
 *
 *   S.firstRun.login({ hasPage, onIn() }) → { close() }
 *
 * The approved V6 "Reflection" design. It lives in its own shadow root inside the setup's full-screen dialog
 * (.fr), with its own styles (login.css), fonts and ids, so it can't change the setup or the editor.
 *
 * PROTOTYPE: nothing is emailed and no account is looked up. DEMO below stands in for the server, so the wrong,
 * expired and signed-in screens can be tried. In the product every one of these comes from the server's answer
 * (its codes, its wait, its expiry), known and unknown emails must look exactly the same, and DEMO must not exist.
 */
(function () {
  const S = window.Athlesite.studio;
  const DEMO = { code: '12345678', sending: 390, checking: 230, wait: 30000, expires: 600000 };
  const AUTO = 160; // after the eighth digit, a moment to see it before it's checked

  // The login's own type, under its own names: the Studio loads Geist too, in other weights.
  let fonts = null;
  const loadFonts = () => fonts || (fonts = Promise.all([
    ['Athlesite Login Sans', 'geist.woff2', { weight: '100 900' }],
    ['Athlesite Login Mono', 'geist-mono.woff2', { weight: '100 900' }],
    ['Athlesite Login Serif', 'instrument-serif-italic.ttf', { weight: '400', style: 'italic' }],
  ].map(([name, file, about]) => {
    const f = new FontFace(name, `url(assets/login/${file})`, { display: 'swap', ...about });
    document.fonts.add(f);
    return f.load().catch(() => {}); // a font that won't load never holds the page up
  })));

  const icon = (id, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
  const markup = (HOME) => `<link rel="stylesheet" href="src/studio/login.css">
    <div class="login" style="visibility:hidden">
      <svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;width:0;height:0" aria-hidden="true"><defs>
        <symbol id="arrow" viewBox="0 0 24 24"><path d="M4 12h16m-7-7 7 7-7 7"/></symbol>
        <symbol id="inbox" viewBox="0 0 24 24"><rect x="2.5" y="4.7" width="19" height="14.6" rx="3.2"/><path d="m3.5 6.5 7 5.2a2.6 2.6 0 0 0 3 0l7-5.2"/></symbol>
        <symbol id="check" viewBox="0 0 24 24"><path d="m4 12 5.5 5.5L20 6.5"/></symbol>
        <symbol id="warn" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.8"/><path d="M12 7.4v5.5m0 3.7v-.2"/></symbol>
      </defs></svg>
      <div class="scene">
        <div class="top">
          <a class="brand" href="${HOME}" aria-label="Athlesite homepage"><img class="word" src="assets/brand/athlesite-wordmark-on-light.png" width="369" height="28" alt=""></a>
          <a class="home" href="${HOME}">${icon('arrow')}Home</a>
        </div>
        <div class="main"><div class="auth">
          <div class="crest" aria-hidden="true">
          <svg viewBox="-5 -5 164 125">
          <defs>
          <linearGradient id="silver" x1=".1" y1="0" x2=".89" y2=".7"><stop stop-color="#273039"/><stop offset=".2" stop-color="#fcffff"/><stop offset=".36" stop-color="#778397"/><stop offset=".5" stop-color="#fdfefe"/><stop offset=".72" stop-color="#c8cfda"/><stop offset="1" stop-color="#4c5365"/></linearGradient>
          <linearGradient id="edge" x2=".15" y2=".83"><stop stop-color="#fff"/><stop offset=".5" stop-color="#bdc7d7"/><stop offset=".65" stop-color="#505765"/><stop offset=".72" stop-color="#f4f9ff"/><stop offset="1" stop-color="#606980"/></linearGradient>
          <linearGradient id="blue" x1="0" y1=".5" x2="1" y2=".2"><stop stop-color="#244ef4"/><stop offset=".32" stop-color="#0969ff"/><stop offset=".54" stop-color="#aedbff"/><stop offset=".7" stop-color="#2b73ff"/><stop offset=".96" stop-color="#0047ec"/></linearGradient>
          <clipPath id="silverFacets"><path d="M3 106 91 3 80 26 47 70 31 91Z"/>
          <path d="M3 106 91 3 84 19 20 96Z"/>
          <path d="m91 3 12 44-16 6-7-27Z"/>
          <path d="m47 70 33-44 4 15-22 27Z"/>
          <path d="m89 62 20-7 9 47-21-10Z"/></clipPath>
          <linearGradient id="reflectedLight" x1="0%" x2="100%" y1="0%" y2="0%" stop-color="#fcfeff"><stop offset="0" stop-color="#fcfeff" stop-opacity="0"/><stop offset="0.16" stop-color="#fcfeff" stop-opacity="0.05"/><stop offset="0.34" stop-color="#fcfeff" stop-opacity="0.15"/><stop offset="0.46" stop-color="#fcfeff" stop-opacity="0.32"/><stop offset="0.52" stop-color="#fcfeff" stop-opacity="0.43"/><stop offset="0.59" stop-color="#fcfeff" stop-opacity="0.27"/><stop offset="0.71" stop-color="#fcfeff" stop-opacity="0.11"/><stop offset="0.86" stop-color="#fcfeff" stop-opacity="0.04"/><stop offset="1" stop-color="#fcfeff" stop-opacity="0"/></linearGradient>
          </defs>
          <g transform="translate(1 3)" fill="#1f283c"><path d="M3 106 91 3 103 47 87 53 84 41 62 68 31 91ZM89 62l20-7 9 47-21-10Z"/></g>
          <path d="M3 106 91 3 80 26 47 70 31 91Z" fill="url(#silver)"/>
          <path d="M3 106 91 3 84 19 20 96Z" fill="url(#edge)"/>
          <path d="m91 3 12 44-16 6-7-27Z" fill="url(#silver)"/>
          <path d="m47 70 33-44 4 15-22 27Z" fill="url(#edge)"/>
          <path d="m89 62 20-7 9 47-21-10Z" fill="url(#silver)"/>
          <path d="m91 3-11 23 7 27m2 9 8 30 21 10" stroke="white" stroke-width=".65" fill="none"/>
          <g clip-path="url(#silverFacets)"><rect class="reflection" fill="url(#reflectedLight)" x="-29" width="58" y="-5" height="125"/></g>
          <path d="M2 107c54-24 110-52 144-67-40 26-88 52-136 66Z" fill="#0B3FBF"/>
          <path d="M2 104c55-26 105-51 148-69-41 22-83 44-136 66Z" fill="url(#blue)"/>
          <path d="M23 95c47-21 87-41 118-53-30 18-65 36-101 50Z" fill="#8dc7ff" opacity=".8"/>
          </svg></div>
          <div class="successIcon" aria-hidden="true"><svg class="icon"><use href="#check"/></svg></div>
          <h1 id="heading" tabindex="-1">Log in</h1>
          <div class="fields"><p class="desc" id="help"></p>
            <form novalidate>
              <div class="field">
                <div class="labelrow"><label for="entry">Email address</label><button type="button" id="change" hidden>Change email</button></div>
                <div class="inputbox">
                  ${icon('inbox', 'icon letter')}
                  <input id="entry" name="email" type="email" autocomplete="email" autocapitalize="none" inputmode="email" placeholder="you@example.com" spellcheck="false" enterkeyhint="send" required aria-describedby="help guidance error">
                  <div id="digits" aria-hidden="true"></div>
                  <svg class="icon warn" hidden aria-hidden="true"><use href="#warn"/></svg>
                </div>
              </div>
              <div class="sr" id="guidance"></div><div id="error" role="alert"></div>
              <button class="primary send" type="submit"><span>Send code</span>${icon('arrow')}</button>
              <div class="retry" hidden><button type="button" id="again">Send a new code</button><span id="wait" aria-live="off"></span></div>
            </form>
            <button class="primary done" type="button" hidden>Open Studio${icon('arrow')}</button>
            <div class="empty" hidden>
              <a class="primary" href="?start=1">Create your Athlesite${icon('arrow')}</a>
              <a class="quiet" href="${HOME}">Back to Athlesite</a>
              <p class="proto">Prototype: pages are saved on the device they were made on.</p>
            </div>
            <div class="new">New here? <a href="?start=1">Create your Athlesite${icon('arrow')}</a></div>
          </div>
        </div></div>
        <div role="status" class="sr" aria-atomic="true" id="status"></div>
      </div>
    </div>`;

  function login({ hasPage = false, onIn } = {}) {
    const host = document.createElement('div');
    host.className = 'fr fr-login is-in';
    host.setAttribute('role', 'dialog'); host.setAttribute('aria-modal', 'true'); host.setAttribute('aria-label', 'Log in');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = markup(S.firstRun.HOME);
    const $ = (sel) => shadow.querySelector(sel);
    const box = $('.login'), scene = $('.scene'), heading = $('#heading'), help = $('#help'), form = $('form'), entry = $('#entry');
    const send = $('.send'), sendText = send.querySelector('span'), change = $('#change'), retry = $('.retry'), again = $('#again');
    const wait = $('#wait'), err = $('#error'), guidance = $('#guidance'), statusBox = $('#status'), done = $('.done');
    const cells = Array.from({ length: 8 }, () => $('#digits').appendChild(document.createElement('i')));
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Everything that outlives a screen, so closing leaves nothing running: one signal for listeners, three timers.
    const life = new AbortController(), listen = (target, type, fn) => target.addEventListener(type, fn, { signal: life.signal });
    let closed = false, tick = 0, task = 0, auto = 0;
    const stopTimers = () => { clearInterval(tick); clearTimeout(task); clearTimeout(auto); };

    let step = 'email', email = '', readyAt = 0, expires = 0, busy = false, expired = false;
    const sent = new Map(); // when each address was last sent a code, so changing email and back keeps its wait

    // The Studio behind is out of reach until this closes; its live region and toasts still speak.
    const behind = [...document.body.children].filter((el) => !el.inert && !el.matches('script,#studio-live,.toast'));
    behind.forEach((el) => { el.inert = true; });
    document.body.append(host);
    document.body.classList.add('has-fr');

    function close() {
      if (closed) return;
      closed = true;
      stopTimers(); life.abort();
      behind.forEach((el) => { el.inert = false; });
      document.body.classList.remove('has-fr');
      document.documentElement.classList.remove('fr-boot');
      host.inert = true;
      host.classList.remove('is-in'); host.classList.add('is-out');
      setTimeout(() => host.remove(), reduced() ? 0 : 420);
      const title = document.querySelector('.panel-title h2');
      if (title) title.focus({ preventScroll: true });
    }

    // — The room really left: a phone's keyboard shrinks the visible part of the page, not always the window —
    // Pinch zoom shrinks it as well and must not count as a keyboard, so the scale is taken back out.
    function adapt() {
      const vv = window.visualViewport, zoomed = !!vv && vv.scale > 1.01;
      const h = Math.round(Math.min(vv ? vv.height * vv.scale : innerHeight, innerHeight));
      host.style.height = h + 'px';
      host.style.top = vv && !zoomed && vv.offsetTop ? vv.offsetTop + 'px' : '';
      box.style.setProperty('--vh', h + 'px');
      const is = { tall: h >= 715, short: h >= 571 && h <= 714, mid: h >= 651 && h <= 755, low: h <= 650, compact: h <= 570, tiny: h <= 345 };
      Object.entries(is).forEach(([name, on]) => box.classList.toggle(name, on));
    }
    listen(window, 'resize', adapt);
    if (window.visualViewport) { listen(visualViewport, 'resize', adapt); listen(visualViewport, 'scroll', adapt); }
    adapt();

    // — Words and motion —
    // On entry the greeting's ink and the light across the silver A run together, once. A later screen only
    // draws its new heading and settles the field: .changed keeps the light still (login.css).
    function play(changed) {
      scene.classList.remove('playing', 'changed');
      if (reduced()) return;
      void heading.offsetWidth;
      scene.classList.toggle('changed', changed);
      scene.classList.add('playing');
    }
    const announce = (text) => { statusBox.textContent = text; };
    function title(plain, accent, animate) {
      const em = document.createElement('em'), ink = document.createElement('span'), dot = document.createElement('span');
      ink.className = 'ink'; ink.textContent = accent;
      dot.className = 'dot'; dot.textContent = '.';
      em.append(ink, dot);
      heading.replaceChildren(plain + ' ', em);
      heading.setAttribute('aria-label', heading.textContent);
      if (animate) play(true);
    }
    const focusEntry = () => { entry.focus({ preventScroll: true }); entry.select(); paint(); };
    function issue(message = '') {
      err.textContent = message;
      $('.warn').toggleAttribute('hidden', !message);
      if (message) entry.setAttribute('aria-invalid', 'true'); else entry.removeAttribute('aria-invalid');
    }
    function loading(on, text) {
      busy = on; entry.readOnly = on; send.disabled = on; change.disabled = on;
      form.setAttribute('aria-busy', String(on));
      sendText.textContent = text;
      if (on) again.disabled = true;
      announce(on ? text : '');
    }

    // — The code: one real text field (paste, autofill, selection, screen readers), drawn as eight boxes —
    function paint() {
      if (step !== 'code') return;
      const focused = shadow.activeElement === entry, a = entry.selectionStart, b = entry.selectionEnd;
      cells.forEach((cell, i) => {
        const digit = entry.value[i] || '';
        if (cell.textContent !== digit) cell.textContent = digit;
        cell.classList.toggle('caret', focused && !expired && a === b && i === Math.min(7, a));
        cell.classList.toggle('selected', focused && !expired && i >= a && i < b);
      });
    }
    const paintSoon = () => requestAnimationFrame(() => { if (!closed) paint(); });
    ['focus', 'blur', 'mouseup', 'keyup', 'select', 'selectionchange'].forEach((type) => listen(entry, type, paintSoon));
    listen(document, 'selectionchange', paint);
    // A tap on a box puts the caret there.
    listen(entry, 'pointerup', (e) => {
      if (step !== 'code' || expired || entry.selectionStart !== entry.selectionEnd) return;
      const r = entry.getBoundingClientRect(), i = Math.max(0, Math.min(entry.value.length, Math.floor((e.clientX - r.x) / r.width * 8)));
      entry.setSelectionRange(i, i); paint();
    });
    listen(entry, 'input', () => {
      clearTimeout(auto);
      if (busy || expired) return;
      issue();
      if (step !== 'code') return;
      const raw = entry.value, at = entry.selectionStart, digits = raw.replace(/\D/g, '');
      if (digits.length > 8) { entry.value = digits.slice(0, 8); entry.select(); issue('Enter only the 8 digits of your latest code.'); paint(); return; }
      if (digits !== raw) { entry.value = digits; const x = raw.slice(0, at).replace(/\D/g, '').length; entry.setSelectionRange(x, x); }
      paint();
      if (digits.length === 8) auto = setTimeout(() => { if (!busy && step === 'code' && !expired && entry.value === digits) form.requestSubmit(); }, AUTO);
    });

    // — Screens —
    function reset() {
      stopTimers(); issue();
      expired = false;
      scene.classList.remove('expired', 'code', 'success', 'none');
      form.hidden = false; done.hidden = true; $('.empty').hidden = true;
      guidance.textContent = '';
    }
    function emailScreen(value = '', again_ = false) {
      reset(); step = 'email';
      change.hidden = true; retry.hidden = true;
      title('Welcome', 'back', again_);
      help.textContent = 'We’ll email you an 8-digit code to log in.';
      $('label').textContent = 'Email address';
      Object.assign(entry, { type: 'email', name: 'email', inputMode: 'email', autocomplete: 'email', enterKeyHint: 'send', placeholder: 'you@example.com', value });
      loading(false, 'Send code');
      if (again_) focusEntry();
    }
    function codeScreen() {
      reset(); step = 'code'; scene.classList.add('code');
      change.hidden = false; retry.hidden = false;
      title('Check your', 'email', true);
      guidance.textContent = 'Type or paste your code. It is checked automatically after eight digits.';
      const at = email.lastIndexOf('@'), to = document.createElement('b');
      to.textContent = email.charAt(0) + '•••' + email.slice(at);
      help.replaceChildren('Enter the 8-digit code for ', to, '.');
      $('label').textContent = 'Sign-in code';
      Object.assign(entry, { value: '', type: 'text', name: 'code', inputMode: 'numeric', autocomplete: 'one-time-code', enterKeyHint: 'go', placeholder: '' });
      loading(false, 'Log in');
      tick = setInterval(updateWait, 500); updateWait();
      focusEntry();
    }
    function expire() {
      clearInterval(tick); clearTimeout(auto);
      expired = true; guidance.textContent = '';
      scene.classList.add('expired'); entry.readOnly = true; retry.hidden = true;
      issue('This code has expired. Request a new one to log in.');
      sendText.textContent = 'Send a new code';
      if (shadow.activeElement === entry || shadow.activeElement === again) send.focus({ preventScroll: true });
      paint();
    }
    function updateWait() {
      if (busy || expired) return;
      if (Date.now() >= expires) { expire(); return; }
      const left = Math.max(0, Math.ceil((readyAt - Date.now()) / 1000)), was = again.disabled;
      again.disabled = left > 0;
      const label = left ? `in ${left}s` : '';
      if (wait.textContent !== label) wait.textContent = label;
      retry.style.setProperty('--time', left / (DEMO.wait / 1000) * 360 + 'deg');
      if (left) again.setAttribute('aria-describedby', 'wait'); else again.removeAttribute('aria-describedby');
      if (!left && was) announce('You can now send a new code.');
    }
    function requestCode() {
      if (busy) return;
      const key = email.toLowerCase(), resend = step === 'code', before = sent.get(key);
      if (before > Date.now() - DEMO.wait) {
        readyAt = before + DEMO.wait; expires = before + DEMO.expires;
        codeScreen(); announce('Use your latest code, or wait to send another.');
        return;
      }
      issue(); loading(true, 'Sending…');
      task = setTimeout(() => {
        const now = Date.now();
        sent.set(key, now); readyAt = now + DEMO.wait; expires = now + DEMO.expires;
        codeScreen(); announce(resend ? 'New code requested. Enter the latest 8-digit code.' : 'Check your email for an 8-digit code.');
      }, DEMO.sending);
    }
    function signedIn() {
      S.session = { email };
      reset(); form.hidden = true; entry.value = '';
      if (hasPage) {
        step = 'success'; scene.classList.add('success');
        title('You’re', 'signed in', true);
        help.textContent = 'Your Studio is ready.';
        done.hidden = false;
        announce('Signed in. Your Studio is ready.');
      } else {
        // The prototype keeps a page on the device it was made on, so a different device has nothing to open.
        step = 'none'; scene.classList.add('none');
        title('There’s no page on this device', 'yet', true);
        help.textContent = 'Start one now. It takes about a minute.';
        $('.empty').hidden = false;
        announce('');
      }
      heading.focus({ preventScroll: true });
    }
    listen(form, 'submit', (e) => {
      e.preventDefault(); clearTimeout(auto);
      if (busy) return;
      if (step === 'email') {
        const v = entry.value.trim();
        if (!v || !entry.validity.valid || !/^\S+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
          issue(v ? 'Enter a valid email, like you@example.com.' : 'Enter your email address.'); entry.focus(); return;
        }
        email = v; requestCode(); return;
      }
      if (step !== 'code') return;
      if (expired) { requestCode(); return; }
      if (Date.now() >= expires) { expire(); return; }
      if (entry.value.length !== 8) { issue('Enter all 8 digits.'); entry.focus(); return; }
      issue(); loading(true, 'Checking…');
      task = setTimeout(() => {
        if (entry.value === DEMO.code) { signedIn(); return; }
        loading(false, 'Log in'); updateWait();
        if (!expired) { issue('That code didn’t match. Try the latest one.'); focusEntry(); }
      }, DEMO.checking);
    });
    listen(again, 'click', requestCode);
    listen(change, 'click', () => emailScreen(email, true));
    listen(done, 'click', () => { close(); if (onIn) onIn(); });

    // — Entry: the whole screen at once, nothing sliding in, then the light and the ink when the type is ready —
    emailScreen();
    const styles = $('link');
    const show = () => {
      if (closed || box.style.visibility !== 'hidden') return;
      box.style.visibility = '';
      heading.focus({ preventScroll: true }); // not the field: on a phone that would raise the keyboard over the design
      loadFonts().then(() => requestAnimationFrame(() => { if (!closed && step === 'email' && !scene.classList.contains('playing')) play(false); }));
    };
    listen(styles, 'load', show); listen(styles, 'error', show);
    loadFonts();
    return { close };
  }

  S.firstRun.login = login;
})();
