// What reaches a visitor (and their paper, and the "Publish changes" prompt) is only what the page shows.
// From Astra's audit of design-v1.3: B01 (print sheet), B02 (film with no working link), B03 (invented
// "Name"), B10 (private-only changes). usage: node check-visibility.js <studio-v1/src>
global.window = {};
const dir = process.argv[2];
for (const f of ['sports.js', 'profile.js', 'color.js', 'highlight-url.js', 'render.js', 'qr.js', 'public-view.js', 'looks/cinematic.js', 'looks/editorial.js', 'looks/highlight.js', 'looks/portrait.js', 'looks/prospect.js', 'athletes.js']) require(dir + '/' + f);
const A = window.Athlesite;
const problems = [];
const expect = (name, ok, got) => { if (!ok) problems.push(name + (got !== undefined ? ' (got ' + JSON.stringify(got).slice(0, 120) + ')' : '')); };
const LOOKS = ['cinematic', 'editorial', 'highlight', 'portrait', 'prospect'];
const page = (p, look) => A.renderSite(A.publicView(A.normalizeProfile(Object.assign({}, p, { design: Object.assign({}, p.design, { look }) }))), { intro: 'never' });
const base = () => structuredClone(A.ATHLETES.jordan);

// B02: film rows without a working link never reach a visitor.
for (const look of LOOKS) {
  const p = base();
  p.data.highlightLinks = [{ label: 'Title only', url: '' }, { label: 'Not secure', url: 'http://hudl.com/v/1' }];
  const html = page(p, look);
  expect(`${look}: no Film section without a working link`, !/id="film"/.test(html));
  expect(`${look}: no film button without a working link`, !/nav-cta-film/.test(html));
  p.data.highlightLinks = [{ label: 'Bad first', url: 'nope' }, { label: 'Good second', url: 'https://www.hudl.com/video/1' }];
  const h2 = page(p, look);
  expect(`${look}: a good second link leads`, /Good second/.test(h2) && !/Bad first/.test(h2));
}

// B01: a hidden section stays off the printed sheet.
for (const look of LOOKS) {
  const p = base();
  p.data.bio = 'UNIQUE-BIO-MARKER and more words here.';
  p.data.highlightLinks = [{ label: 'Clip', url: 'https://www.hudl.com/video/UNIQUE-FILM' }];
  p.design.hidden = ['story', 'film', 'details'];
  const sheet = (page(p, look).match(/<aside class="print-sheet"[\s\S]*?<\/aside>/) || [''])[0];
  expect(`${look}: hidden bio not printed`, !sheet.includes('UNIQUE-BIO-MARKER'));
  expect(`${look}: hidden film not printed`, !sheet.includes('UNIQUE-FILM'));
  expect(`${look}: hidden details not printed`, !/Height|Weight|Columbus/.test(sheet), sheet.slice(0, 200));
}

// B03: no surname never becomes "Name".
for (const look of LOOKS) {
  const p = base(); p.data.lastName = '';
  const html = page(p, look);
  expect(`${look}: no invented "Name"`, !/>\s*Name\s*</.test(html) && !/Jordan Name/.test(html));
}

// B10: hiding or moving a section that isn't public isn't a public change; hiding or moving a public one is.
{
  const p = A.normalizeProfile(base());
  const k0 = A.publicKey(p);
  const hideGallery = structuredClone(p); hideGallery.design.hidden = ['gallery'];
  const moveGallery = structuredClone(p); moveGallery.design.order = ['gallery', 'film', 'stats', 'results', 'story', 'custom', 'milestones', 'nil', 'details'];
  const inOrder = structuredClone(p); inOrder.design.order = ['film', 'stats', 'results', 'story', 'custom', 'milestones', 'gallery', 'nil', 'details'];
  const moveStats = structuredClone(p); moveStats.design.order = ['stats', 'film', 'story', 'gallery', 'details'];
  const hideStory = structuredClone(p); hideStory.design.hidden = ['story'];
  expect('hiding Gallery is not a public change', A.publicKey(hideGallery) === k0);
  expect('moving Gallery is not a public change', A.publicKey(moveGallery) === A.publicKey(inOrder));
  expect('moving Stats is a public change', A.publicKey(moveStats) !== k0);
  expect('hiding About is a public change', A.publicKey(hideStory) !== k0);
}

// v1.15 (both founders, 2026-12-28): everything an athlete adds is public; how to reach them and other photos never are;
// hiding a section takes what's in it off everything; a minor's page has none of what was added.
{
  const p = base(), d = p.data;
  Object.assign(d, { recruitingContact: 'REACH-ME@example.com', nilContact: 'NIL-REACH@example.com', recruitingNotes: 'NOTE-SECRET', nilContactRole: 'agent', nilOpen: true, nilInterests: 'PITCH-MARK', bio: 'BIO-MARK words', tagline: 'TAG-MARK', schoolOrTeam: 'SCHOOL-MARK', gpa: '3.91', intendedMajor: 'MAJOR-MARK', city: 'CITY-MARK', state: 'ST',
    heightIn: 73, weightLb: 187, stats: [{ label: 'STAT-MARK', value: '777', context: '' }], milestones: [{ year: '2025', title: 'MILE-MARK', detail: '' }], custom: { title: 'CUSTOM-MARK', body: 'CUSTOM-BODY' }, social: Object.assign({}, d.social, { instagram: 'IGMARK' }),
    results: [{ a: 'RES-MARK', b: '10.8' }], profileLinks: [{ url: 'https://www.maxpreps.com/PROFMARK', hint: 'HINT-SECRET' }], recruitingStatus: 'open', gallery: [{ src: 'assets/img/GALLERY-SECRET.webp', alt: 'ALT-SECRET', caption: 'CAP-SECRET' }], highlightLinks: [{ label: 'FILM-MARK', url: 'https://www.hudl.com/video/3/1/2', poster: 'assets/img/POSTER-SECRET.webp' }] });
  p.design.hidden = [];
  const NEVER = /REACH-ME|NIL-REACH|NOTE-SECRET|GALLERY-SECRET|ALT-SECRET|CAP-SECRET|POSTER-SECRET|HINT-SECRET/;
  const MARKS = { stats: ['STAT-MARK', '777'], results: ['RES-MARK'], story: ['BIO-MARK'], custom: ['CUSTOM-MARK', 'CUSTOM-BODY'], milestones: ['MILE-MARK'], nil: ['PITCH-MARK', 'Open to NIL'], film: ['FILM-MARK'], details: ['3.91', 'MAJOR-MARK', 'CITY-MARK', '187', 'IGMARK', 'PROFMARK', 'Open to recruiting'] };
  for (const look of LOOKS) {
    const html = page(p, look), words = html.replace(/<[^>]+>/g, ''); // (Editorial sets a first letter apart)
    expect(`${look}: contact details and other photos never reach a page`, !NEVER.test(html), (html.match(NEVER) || [])[0]);
    const gone = ['SCHOOL-MARK', ...(look === 'prospect' ? [] : ['TAG-MARK']), ...Object.values(MARKS).flat()].filter((m) => !html.includes(m) && !words.includes(m)); // (Prospect has no headline by design)
    expect(`${look}: what they added does`, !gone.length, gone);
    for (const k of Object.keys(MARKS)) {
      const q = structuredClone(p); q.design.hidden = [k];
      const left = MARKS[k].filter((m) => page(q, look).includes(m)), full = MARKS[k].filter((m) => A.renderSite(A.normalizeProfile(Object.assign({}, q, { design: Object.assign({}, q.design, { look }) })), { intro: 'never' }).includes(m));
      expect(`${look}: hiding ${k} takes it off the whole page`, !left.length && !full.length, [left, full]);
    }
  }
  for (const look of LOOKS) {
    const kid = A.renderSite(A.publicView(A.normalizeProfile(Object.assign({}, p, { design: Object.assign({}, p.design, { look }) })), 'minor'), { intro: 'never' });
    const seen = ['SCHOOL-MARK', 'TAG-MARK', 'CITY-MARK', '3.91', '187', '777', 'MILE-MARK', 'CUSTOM-MARK', 'PITCH-MARK', 'IGMARK', 'PROFMARK', 'RES-MARK', 'Open to'].filter((m) => kid.includes(m));
    expect(`${look}: a minor's page has none of what was added`, !seen.length && !NEVER.test(kid), seen);
  }
  // An answer they took back, or one from another level or sport, isn't in the public data (sweep, 2026-12-28).
  const old = structuredClone(p);
  Object.assign(old.data, { level: 'hs', sport: 'swimming', jerseyNumber: 'OLD-NO', academicYear: 'Junior', eligibility: 'OLD-ELIG', division: 'OLD-DIV', conference: 'OLD-CONF', league: 'OLD-LEAGUE', recruitingStatus: 'undecided', committedTo: 'OLD-COMMIT', nilOpen: false, nilOffers: ['OLD-OFFER'], sportDetails: { bats: 'OLD-BATS' },
    stats: [{ label: 'OLD-EMPTY', value: '', context: '' }], custom: { title: 'OLD-TITLE', body: '' } });
  const oldRaw = JSON.stringify(A.publicView(old).data);
  expect('answers the page no longer shows are not in the public data', !/OLD-|Junior|PITCH-MARK/.test(oldRaw), oldRaw.match(/OLD-\w+|Junior|PITCH-MARK/g));
  const more = structuredClone(p); more.data.stats.push({ label: '', value: '', context: '' }); more.data.milestones.push({ year: '', title: '', detail: '' });
  expect('an empty new row is not a change to publish', A.publicKey(more) === A.publicKey(p));
  const raw = JSON.stringify(A.publicView(p));
  expect('nor does the public data', !NEVER.test(raw), (raw.match(NEVER) || [])[0]);
  expect('Edit shows no contact details either', !/REACH-ME|NIL-REACH/.test(A.renderSite(A.editView(p), { intro: 'never', prompts: true })));
  expect('every field has a decision: public, contact, or a photo', Object.keys(A.createEmptyProfile().data).every((k) => A.PUBLIC_FIELDS.includes(k) || A.CONTACT_FIELDS.includes(k) || k === 'gallery'), Object.keys(A.createEmptyProfile().data).filter((k) => !A.PUBLIC_FIELDS.includes(k) && !A.CONTACT_FIELDS.includes(k) && k !== 'gallery'));
}

console.log('problems: ' + problems.length, JSON.stringify(problems));
