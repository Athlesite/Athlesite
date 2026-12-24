// Two people, not a random clicker (v1.13): an athlete pasting what phones really give them, and a visitor on a weak
// signal, with huge text, or without the page's fonts. Opened on studio.html at 1440×900 and 390×844.
module.exports = async (t) => {
  const out = [], expect = (what, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + what + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) out.push(what); };
  const base = await t.ev(`return location.href.split('?')[0]`), W = await t.ev('return innerWidth'), H = await t.ev('return innerHeight');
  const go = async (u, ms = 1900) => { await t.send('Page.navigate', { url: u }); await t.sleep(ms); };
  const LOOKS = ['cinematic', 'editorial', 'highlight', 'portrait', 'prospect'];

  // — The athlete —
  await go(base + '?ex=jordan-bell');
  const H1 = `const st=Athlesite.studio.store, Z=ms=>new Promise(r=>setTimeout(r,ms));
    const open=async k=>{const b=document.querySelector('.back');if(b&&!b.hidden){b.click();await Z(450)}document.querySelector('.sec-row[data-key='+k+'] .sec-open').click();await Z(700)};
    const box=k=>document.querySelector('.screen:last-child [data-fieldkey="'+k+'"] :is(input,textarea)');
    const type=(e,v)=>{e.focus();e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))};
    const paste=(e,v)=>{e.focus();e.value='';const d=new DataTransfer();d.setData('text/plain',v);const go=e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));if(go){e.setRangeText(v,0,0,'end');e.dispatchEvent(new Event('input',{bubbles:true}))}return e.value};`;
  const ev = (x) => t.ev(H1 + x);
  const link = await ev(`await open('film'); const e=box('data.highlightLinks.0.url'); const r=[paste(e,'Check out my highlights! https://www.hudl.com/video/3/1/2.')]; r.push(st.get().data.highlightLinks[0].url);
    r.push(paste(e,'https://youtu.be/dQw4w9WgXcQ')); r.push(paste(e,'one https://a.com two https://b.com')); type(e,'https://www.hudl.com/video/3/1/2'); return r`);
  expect('a message with one link in it pastes as just the link', link[0] === 'https://www.hudl.com/video/3/1/2' && link[1] === link[0], link);
  expect('a plain link pastes as it is; two links are left for the athlete', link[2] === 'https://youtu.be/dQw4w9WgXcQ' && link[3] === 'one https://a.com two https://b.com', link);
  const contact = await ev(`await open('details'); const e=box('contact'), said=()=>e.closest('.field').innerText; type(e,'614-555-0134'); await Z(80); const a=said(); type(e,'(614) 555 0134'); await Z(80); const b=said(); type(e,'me@example.com'); await Z(80); return [a,b,said()]`);
  expect('a phone number in Contact is told what works instead', /phone number won’t show/.test(contact[0]) && /phone number won’t show/.test(contact[1]) && !/phone number/.test(contact[2]), contact);
  const spaces = await ev(`type(box('data.city'),'columbus '); type(box('data.state'),' Ohio '); await Z(900); const A=Athlesite, p=structuredClone(st.get()); p.data.firstName='Clarke '; p.data.lastName=' Fulton'; p.data.bio=' Hi \\n';
    const v=A.publicView(p), q=structuredClone(p); q.data.firstName='Clarke'; const text=h=>new DOMParser().parseFromString(h,'text/html').body.textContent.replace(/\\s+/g,' ');
    return {kept:box('data.city').value, city:v.data.city, name:A.fullName(p.data), page:/columbus, Ohio/.test(text(A.renderSite(p,{intro:'never'}))), card:!/columbus ,/.test(text(A.renderCard(p))), same:A.publicKey(p)===A.publicKey(q)}`);
  expect('stray spaces never reach the page, the card or the name, and the box keeps what was typed', spaces.kept === 'columbus ' && spaces.city === 'columbus' && spaces.name === 'Clarke Fulton' && spaces.page && spaces.card, spaces);
  expect('…and a stray space alone isn’t a change to publish', spaces.same, spaces);

  // — The visitor — (the published view of a page, in each look)
  const site = base.replace('studio.html', 'site.html');
  const show = async (look, wait = 900, intro = 'never') => {
    await go(site + '?ex=jordan-bell&intro=never&embed=1', 500);
    await t.ev(`const A=Athlesite,p=A.normalizeProfile(A.EXAMPLES['jordan-bell']); p.design={...p.design,look:'${look}',palette:'',type:'',layout:{},hidden:[]}; p.data.highlightLinks=[{label:'Junior highlights',url:'https://www.hudl.com/v/2PqXyZ'}]; p.data.bio='Three-year starter.\\n\\n• Captain\\n• 3.9 GPA\\n• All-state';
      const h=A.renderSite(A.publicView(p),{intro:'${intro}'}); document.open(); document.write(h); document.close(); return 1`); await t.sleep(wait);
  };
  const lines = [], nav = [], miss = [];
  for (const l of LOOKS) {
    await show(l);
    const n = await t.ev(`const p=[...document.querySelectorAll('#story p')].find(e=>/Captain/.test(e.textContent)); if(!p) return 'none'; const r=document.createRange(), tops=new Set(); const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);
      while(w.nextNode()){const s=w.currentNode.textContent;for(let i=0;i<s.length;i++)if(s[i]==='•'){r.setStart(w.currentNode,i);r.setEnd(w.currentNode,i+1);tops.add(Math.round(r.getBoundingClientRect().top))}} return tops.size`);
    if (n !== 3) lines.push([l, n]);
    const m = await t.ev(`const im=document.querySelector('.hero img, .hero-media img, .hero-photo img'), good=im.src; im.src='data:image/webp;base64,AAAA'; await new Promise(r=>setTimeout(r,250)); const a=getComputedStyle(im).opacity; im._tries=3; im.src=good; await im.decode().catch(()=>{}); await new Promise(r=>setTimeout(r,150)); return [a,getComputedStyle(im).opacity]`);
    if (m[0] !== '0' || m[1] === '0') miss.push([l, m]);
  }
  expect('bullet points in a bio stay one per line, in every look', !lines.length, lines);
  expect('a cover photo that didn’t load leaves no broken icon, and comes back when it does', !miss.length, miss);
  if (W < 800) {
    await t.send('Emulation.setDeviceMetricsOverride', { width: 195, height: 422, deviceScaleFactor: 2, mobile: true });
    for (const l of LOOKS) { await show(l); const r = await t.ev(`const f=document.querySelector('.nav-cta').getBoundingClientRect(), m=document.querySelector('.nav-menu').getBoundingClientRect(); return [Math.round(f.right), Math.round(m.left), innerWidth, document.querySelector('.nav-menu').textContent.trim()]`); if (r[0] > r[2] || r[1] < 0 || r[3] !== 'Menu') nav.push([l, r]); await t.shot('zoom-' + l); }
    expect('at 200% zoom on a phone, Menu and Film both fit', !nav.length, nav);
    await t.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: true });
  }
  // No fonts (a school network that blocks them): the opening still ends and the page is readable.
  await t.send('Network.enable'); await t.send('Network.setBlockedURLs', { urls: ['*fonts.googleapis.com*', '*fonts.gstatic.com*'] });
  const stuck = [];
  for (const l of LOOKS) { await show(l, 5200, 'always'); const s = await t.ev(`const n=document.querySelector('.hero-name:not(.intro-name)'), r=n.getBoundingClientRect(); return {running:document.documentElement.classList.contains('intro-running'), seen:r.width>40&&getComputedStyle(n).visibility==='visible', wide:document.documentElement.scrollWidth-innerWidth, right:Math.round(r.right-innerWidth)}`); if (s.running || !s.seen || s.wide > 1 || s.right > 1) stuck.push([l, s]); await t.shot('nofonts-' + l); }
  await t.send('Network.setBlockedURLs', { urls: [] });
  expect('without its fonts a page still opens, reads and fits', !stuck.length, stuck);
  t.log('PROBLEMS ' + (out.length ? out.join('; ') : 'none'));
};
