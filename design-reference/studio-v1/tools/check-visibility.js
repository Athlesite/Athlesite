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

// B10: hiding or moving a private section isn't a public change; hiding a public one is.
{
  const p = A.normalizeProfile(base());
  const k0 = A.publicKey(p);
  const hideGallery = structuredClone(p); hideGallery.design.hidden = ['gallery'];
  const moveStats = structuredClone(p); moveStats.design.order = ['stats', 'film', 'story', 'gallery', 'details'];
  const hideStory = structuredClone(p); hideStory.design.hidden = ['story'];
  expect('hiding Gallery is not a public change', A.publicKey(hideGallery) === k0);
  expect('moving Stats is not a public change', A.publicKey(moveStats) === k0);
  expect('hiding About is a public change', A.publicKey(hideStory) !== k0);
}

console.log('problems: ' + problems.length, JSON.stringify(problems));
