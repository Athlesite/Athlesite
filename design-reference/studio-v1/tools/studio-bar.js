// Steps for drive.js on studio.html: the top bar. Nothing overlaps, the middle never moves (save message,
// Preview), the save status always reads in full, and File, Preview, Undo/Redo and Publish work from it.
// usage: node tools/drive.js tools/studio-bar.js file:///…/studio.html <absolute outDir> 1440 900
module.exports=async(t)=>{const{ev,shot,sleep,log,clickSel,key}=t;await ev("location.href=location.pathname+'?ex=jordan-bell'");await sleep(2500);const bad=[];const ok=(n,c,x='')=>{if(!c)bad.push(n+' '+x)};
const vis=(s)=>ev(`const e=document.querySelector(${JSON.stringify(s)});if(!e)return false;const c=getComputedStyle(e),r=e.getBoundingClientRect();return c.visibility!=='hidden'&&r.width>0&&r.right<=innerWidth+.5&&r.left>=0`);
const boxes=()=>ev(`return [...document.querySelectorAll('.brand-tile,.brand-id,#mode-slot .seg,#device-slot .seg,#play,#file-btn,#undo,#redo,#publish-btn')].filter(e=>e.offsetWidth&&getComputedStyle(e).visibility!=='hidden').map(e=>{const r=e.getBoundingClientRect();return [e.id||e.className||'seg',+r.left.toFixed(1),+r.right.toFixed(1),+r.top.toFixed(1),+r.height.toFixed(1)]})`);
const over=async(n)=>{const b=(await boxes()).sort((a,c)=>a[1]-c[1]);for(let i=1;i<b.length;i++)ok(n+' overlap',b[i][1]>=b[i-1][2]-.5,JSON.stringify([b[i-1],b[i]]));log(n+' '+JSON.stringify(b))};
const phone=await ev('return innerWidth<800');
ok('logo',await vis('.brand-tile'));let nm='';for(let i=0;i<30;i++){nm=await ev("const e=document.querySelector('#bar-name');return e?e.textContent:''");if(nm)break;await sleep(200)}ok('name',nm==='Jordan Bell',JSON.stringify(nm));
const clip=(n)=>ev("const e=document.querySelector('#save-state');return e.scrollWidth-e.clientWidth").then(v=>ok(n+' status cut off',v<=0,v));await clip('saved');
await shot('1-edit');await over('edit');ok('page scrolls sideways',await ev('return document.documentElement.scrollWidth<=innerWidth'));
const mid=()=>ev(`return document.querySelector('.bar-mid').getBoundingClientRect().left`);
const x0=await mid();
const setSave=async(st,tx,sh)=>ev(`const s=document.querySelector('#save-state');s.dataset.state='${st}';s.textContent='${tx}';s.dataset.short='${sh}'`);
await setSave('error','Paused · changed in another tab','Paused');await sleep(200);await shot('2-paused');await over('paused');await clip('paused');ok('middle moved',Math.abs(await mid()-x0)<.6);
await setSave('error','Couldn’t save your draft','Not saved');await over('failed');await clip('failed');await shot('2-failed');await setSave('saved','Draft saved','');
await clickSel('#file-btn');await sleep(350);await shot('3-file');ok('file menu on screen',await vis('#file-menu'));await key('Escape');await sleep(200);
if(!phone){ok('play hidden in edit',!(await vis('#play')));await clickSel('#mode-slot [data-v=visitor]');await sleep(1200);await shot('4-preview');ok('play shows',await vis('#play'));await over('preview');ok('middle moved in preview',Math.abs(await mid()-x0)<.6);
await clickSel('#device-slot [data-v=phone]');await sleep(1200);await shot('5-phoneview');ok('phone picked',(await ev(`return document.querySelector('#device-slot [data-v=phone]').getAttribute('aria-checked')`))==='true');await clickSel('#device-slot [data-v=desktop]');await clickSel('#mode-slot [data-v=edit]');await sleep(500);}
else{await ev(`document.querySelector('.dock-me').click()`);await sleep(1200);await shot('4-preview');await ev(`document.querySelector('.dock [data-tab=page]').click()`);await sleep(700);}
// a real edit: hide a section, then undo and redo from the bar
const off=await ev(`return [...document.querySelectorAll('#device-slot [role=radio]')].map(b=>{const p=b.getBoundingClientRect(),i=b.querySelector('svg').getBoundingClientRect();return [Math.abs(p.left+p.width/2-i.left-i.width/2),Math.abs(p.top+p.height/2-i.top-i.height/2)].map(x=>+x.toFixed(2))}).flat().filter(x=>x>.5)`);if(off.length)bad.push('device icons off center: '+off);const film=()=>ev(`return JSON.stringify(window.Athlesite.studio.store.get().design)`);const before=await film();await ev(`document.querySelector('.sec-row[data-key=film] .icon-btn,.sec-row[data-key=film] .eye').click()`);await sleep(500);const after=await film();ok('edit happened',before!==after);
await clickSel('#undo');await sleep(300);ok('undo',(await film())===before);await clickSel('#redo');await sleep(300);ok('redo',(await film())===after);await clickSel('#undo');await sleep(300);
await clickSel('#publish-btn');await sleep(900);await shot('6-publish');ok('publish opens',await ev(`return !!document.querySelector('dialog[open]')`));await key('Escape');await sleep(500);
await ev(`window.Athlesite.studio.store.commit(d=>{d.data.firstName='Bartholomew-Alexander';d.data.lastName='Fitzgerald-Montgomery'},{kind:'content',key:'n'})`);await sleep(500);await over('long name');await shot('7-longname');
log(bad.length?'PROBLEMS '+bad.join(' ; '):'PROBLEMS none');};
