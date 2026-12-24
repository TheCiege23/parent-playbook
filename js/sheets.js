// What is said about files held back for Wi-Fi. One wording, for every screen that says it.
function wifiHoldNote(n){ return n===1 ? '1 large file will upload on Wi-Fi' : n+' large files will upload on Wi-Fi'; }

// `quiet` leaves that note to the caller. A caller that shows a message of its own straight after has to: only one
// toast shows at a time, so "Game updated" or "Added to the gallery" replaced the note before anyone could read it.
async function uploadMedia(files,{gameId=null,caption=null,takenOn=null,quiet=false,athleteId=null}={}){
  // Whose they are and who is adding them, as it was when they were chosen: the files can take minutes to go up.
  const child=athleteId||state.active.id, by=state.user.id;
  // A 60MB clip on a cellular plan at a football field is somebody's data allowance.
  // Queue those for Wi-Fi and upload the rest now; owSendHeldNow() is the override.
  let heldForWifi=0, queued=[];
  if(typeof owQueueMedia==="function"){
    const r=await owQueueMedia(files,{gameId,caption,takenOn,athleteId:child});
    heldForWifi=r.heldForWifi||0; queued=r.files||[];
  }
  // Only what the outbox did not take is uploaded here. With no signal it takes every file, and
  // this loop used to try them all again anyway and throw: Add media said "Upload failed" over
  // files that were safely queued (so a retry queued them twice), and Log a game queued them a
  // second time, so every photo uploaded twice.
  const todo=[...files].filter(f=>!queued.includes(f));
  let uploaded=0;
  try{
    for(const file of todo){
      const isVid=(file.type||'').startsWith('video');
      let ext=(file.name.split('.').pop()||'').toLowerCase().replace(/[^a-z0-9]/g,'');
      if(!ext) ext=isVid?'mp4':'jpg';
      const path=`${child}/${uuid()}.${ext}`;
      const up=await sb.storage.from('athlete-media').upload(path,file,{contentType:file.type||undefined,upsert:false});
      if(up.error) throw up.error;
      const { error }=await sb.from('media').insert({
        athlete_id:child, game_id:gameId, kind:isVid?'video':'photo', path,
        caption:caption||null, taken_on:takenOn||null, created_by:by });
      if(error){ await sb.storage.from('athlete-media').remove([path]); throw error; }
      uploaded++;
    }
  }catch(err){
    // Say which files are still unhandled, so a caller that queues them for later queues only
    // those and not the ones already uploaded or already in the outbox. And say how many the
    // outbox already holds, so the caller can count them as waiting: they were left out, and three
    // photos chosen with no signal, two kept and one refused by a full phone, read as "1 file
    // could not be added" with not a word about the two.
    if(err && typeof err==='object'){ err.pending=todo.slice(uploaded); err.queued=queued.length; err.heldForWifi=heldForWifi; }
    throw err;
  }
  if(heldForWifi && !quiet) toast(wifiHoldNote(heldForWifi));
  return { uploaded, queued:queued.length, heldForWifi };
}
function oversize(files){ return [...files].find(f=>f.size>MEDIA_MAX); }

// openLogGame moved to js/log-game.js — it is a two-step flow now, and the row
// commits at the end of step 1 so stats and photos can be skipped without losing it.

function openAddMilestone(onDate){
  const today=onDate||todayISO();
  const bg=sheet(H`<h3>Add a milestone</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 12px">A moment worth remembering — a first, a personal best, a big step.</p>
    <div class="field"><label for="md">Date</label><input id="md" type="date" value="${today}" max="${today}"/></div>
    <div class="field"><label for="mt">Title</label><input id="mt" placeholder="e.g. First goal of the season"/></div>
    <div class="field"><label for="mn">Note (optional)</label><textarea id="mn" rows="2" placeholder="What made it special?"></textarea></div>
    <div class="err" id="merr"></div>
    <button class="btn amber" id="save">Save milestone</button>`);
  bg.querySelector('#save').onclick=async(e)=>{
    const errEl=bg.querySelector('#merr'); errEl.textContent='';
    const t=bg.querySelector('#mt').value.trim(), d=bg.querySelector('#md').value;
    if(!t){ errEl.textContent='Give the milestone a title.'; return; }
    if(!d){ errEl.textContent='Pick a date.'; return; }
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled=true;
    const mrow={ id:uuid(), athlete_id:state.active.id, milestone_date:d, title:t,
      note:bg.querySelector('#mn').value.trim()||null, created_by:state.user.id };
    if(!navigator.onLine && typeof owQueue==='function'){
      const kept=await owQueue({ kind_op:'milestone_add', row:mrow });
      // The phone can refuse to keep it (storage full, a private window), and this said "Saved" anyway.
      if(kept===false){ errEl.textContent='Could not save that with no signal. Try again when you\'re back online.'; e.target.innerHTML='Save milestone'; e.target.disabled=false; return; }
      // Journey is left as it is. It cannot be read back with no signal, so redrawing it here replaced the page
      // with "Could not load" straight after saying "Saved".
      bg.remove(); toast('Saved — will sync when you\'re back online'); return;
    }
    const { error }=await sb.from('milestones').insert(mrow);
    if(error){ errEl.textContent='Could not save. '+(error.message||''); e.target.innerHTML='Save milestone'; e.target.disabled=false; return; }
    bg.remove(); toast('Milestone added ⭐'); renderApp('journey');
  };
}

function openAddMedia(games, preselect){
  const today=todayISO();
  // `preselect` is the game whose "＋ Photos" button was tapped — landing on "None"
  // after choosing a specific game is a small betrayal of the tap.
  const gopts=(games||[]).map(g=>`<option value="${g.id}" ${g.id===preselect?'selected':''}>${esc(fmtDate(g.game_date))}${g.opponent?' vs '+esc(g.opponent):''}</option>`).join('');
  const bg=sheet(H`<h3>Add photos or video</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 12px">From a game or practice. They stay private to your household and anyone you invite.</p>
    <div class="field"><label for="mf">Choose files</label><input id="mf" type="file" accept="image/*,video/*" multiple/>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Up to 100 MB each — short clips work best.</p></div>
    <div class="field"><label for="mc">Caption (optional)</label><input id="mc" placeholder="e.g. Championship game, 2026"/></div>
    <div class="row2">
      <div class="field"><label for="md">Taken on</label><input id="md" type="date" value="${today}" max="${today}"/></div>
      ${gopts?H`<div class="field"><label for="mg">Attach to a game</label><select id="mg"><option value="">— None —</option>${gopts}</select></div>`:''}
    </div>
    <div class="err" id="merr"></div>
    <button class="btn" id="save">Upload</button>`);
  // When one of several does not go up, the rest are in already. Upload tapped again sent them all again, and each of
  // those was in the gallery twice. It sends what is left, until other files are chosen.
  let rest=null, waiting=0;
  bg.querySelector('#mf').onchange=()=>{ rest=null; };
  bg.querySelector('#save').onclick=async(e)=>{
    const errEl=bg.querySelector('#merr'); errEl.textContent='';
    const files=rest||[...bg.querySelector('#mf').files];
    if(!files.length){ errEl.textContent='Choose at least one photo or video.'; return; }
    const big=oversize(files); if(big){ errEl.textContent=`“${big.name}” is over 100 MB — trim it and try again.`; return; }
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span> Uploading…'; e.target.disabled=true;
    try{
      const up=await uploadMedia(files,{ gameId:(bg.querySelector('#mg')?.value||null),
        caption:bg.querySelector('#mc').value.trim()||null, takenOn:bg.querySelector('#md').value||null, quiet:true });
      bg.remove();
      // One message for everything that happened. A large file held for Wi-Fi had a toast of its own, and "Added
      // to the gallery" replaced it at once, so a clip that had not gone up looked as if it had.
      const held=((up&&up.heldForWifi)||0)+waiting, holdNote=held?wifiHoldNote(held):'';
      // Nothing went up now: the files are in the outbox (no signal) or held for Wi-Fi. They are
      // not in the gallery yet, so this does not say they are, and it leaves Journey as it is,
      // because Journey cannot be read back with no signal.
      if(up && !up.uploaded){
        const said=[];
        if(up.queued>held) said.push('Saved. Will upload when you\'re back online.');
        if(holdNote) said.push(holdNote);
        if(said.length) toast(said.join(' '));
        return;
      }
      toast('Added to the gallery 📸'+(holdNote?'. '+holdNote:'')); renderApp('journey');
    }catch(err){
      console.error(err);
      const all=files.length, left=(err&&err.pending)||files, done=all-left.length;
      if(err&&err.pending){ rest=left; waiting+=err.heldForWifi||0; }
      errEl.textContent=(done?`${done} of ${all} added. Tap Upload again for the rest. `:'Upload failed. ')+(err.message||'');
      e.target.innerHTML='Upload'; e.target.disabled=false;
    }
  };
}

// Full-screen media viewer. Replaces the bottom sheet, and replaces the share composer
// that CHANGES-2026-08-13 removed from the product.
//
// The privacy rules ARE the spec here:
//   - nothing leaves the app: no share sheet, no export, no public link
//   - media stays on the short-lived signed URLs already batched by screenJourney,
//     from the private athlete-media bucket. A public object is never minted.
//   - invited viewers can look, not take. Download and delete belong to the owner.
//
// "Save to phone" is not sharing — it's a parent putting their own photo in their own
// camera roll. What happens after that is outside the product.
function openMediaViewer(id, fromStrip){
  const store=state.jrnMedia||{byId:{},urls:{},byGame:{}};
  const m=store.byId[id]; if(!m) return;
  const url=store.urls[m.path]||'';
  // The rest of this game's media, so you can thumb along without going back.
  const strip=(m.game_id&&store.byGame[m.game_id])?store.byGame[m.game_id]:[m];
  const canManage = state.jrnCanEdit!==false;

  const body = !url
    ? `<div class="empty" style="color:rgba(246,242,233,.7)">This file couldn't be loaded. Go back and try again.</div>`
    : m.kind==='video'
      ? `<video src="${esc(url)}" controls autoplay playsinline></video>`
      : `<img src="${esc(url)}" alt="${esc(m.caption||'')}"/>`;

  const bg=document.createElement('div');
  bg.className='mv';
  // A dialog, as every sheet is. It was a bare <div> over the page: a screen reader was left reading Journey
  // behind it, nothing said a photo had opened, and Tab walked out of the viewer into controls nobody could see.
  bg.setAttribute('role','dialog'); bg.setAttribute('aria-modal','true'); bg.setAttribute('tabindex','-1');
  bg.setAttribute('aria-label',(m.kind==='video'?'Video':'Photo')+(m.caption?': '+m.caption:(m.taken_on?' from '+fmtDate(m.taken_on):'')));
  bg.innerHTML = H`
    <div class="mv-top">
      <button class="iconbtn dark" id="mvClose" aria-label="Close">←</button>
      <span class="k-mono">${esc(m.kind==='video'?'Video':'Photo')}</span>
    </div>
    <div class="mv-stage">${body}</div>
    <div class="mv-meta">
      ${m.caption?H`<b>${esc(m.caption)}</b>`:''}
      <span>${m.taken_on?esc(fmtDate(m.taken_on)):esc(m.created_at?fmtDate(localDay(new Date(m.created_at))):'—')} · private to your household and anyone you invite</span>
    </div>
    ${strip.length>1?H`<div class="mv-strip">
      ${strip.map(x=>H`<button class="${x.id===m.id?'on':''}" ${x.id===m.id?'aria-current="true"':''} data-jump="${esc(x.id)}">
        ${mediaThumbInner(x,store.urls[x.path],'gth')}</button>`).join('')}
    </div>`:''}
    <div class="mv-acts">
      ${url?H`<a class="btn ghost dark" id="mvSave" href="${esc(url)}" download="${esc(m.path.split('/').pop()||'photo')}">Save to phone</a>`:''}
      ${canManage?H`<button class="btn danger dark" id="mvDel">Delete</button>`:''}
    </div>`;
  const opener=document.activeElement;
  const _remove=bg.remove.bind(bg);
  document.body.appendChild(bg); overOpened(bg);
  // Closing hands focus back to the photo that was opened, as closing a sheet does.
  let closed=false;
  const close=bg.remove=()=>{ if(closed) return; closed=true;
    _remove(); document.removeEventListener('keydown',onKey); overClosed(bg);
    if(opener && document.contains(opener) && typeof opener.focus==='function') opener.focus(); };
  function onKey(e){
    if(OVER[OVER.length-1]!==bg) return;      // a question is open over the photo, and the keys are for that
    if(e.key==='Escape'){ close(); return; }
    if(e.key==='Tab'){
      const items=Array.from(bg.querySelectorAll('a[href],button:not([disabled]),video[controls]')).filter(el=>el.offsetParent!==null);
      if(!items.length){ e.preventDefault(); return; }
      const first=items[0], last=items[items.length-1];
      if(e.shiftKey && (document.activeElement===first || document.activeElement===bg)){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey && document.activeElement===last){ e.preventDefault(); first.focus(); }
    }
  }
  document.addEventListener('keydown',onKey);
  bg.querySelector('#mvClose').onclick=close;
  bg.querySelectorAll('[data-jump]').forEach(b=>b.onclick=()=>{ close(); openMediaViewer(b.dataset.jump, true); });
  // Focus comes into the viewer: onto the picture just chosen from the strip, so arrowing along it keeps its
  // place, and otherwise onto the viewer itself, which is what gets it announced.
  { const at=fromStrip ? bg.querySelector('.mv-strip button.on') : null; (at||bg).focus(); }
  { const d=bg.querySelector('#mvDel'); if(d) d.onclick=()=>confirmDeleteMedia(m, !!url, close); }
}
// A photo or a clip cannot be entered again, and Delete sits beside Save to phone. It was gone at the first tap, though
// every other record the app deletes is asked about.
function confirmDeleteMedia(m, canSave, closeViewer){
  const bg=sheet(H`<h3>Delete this ${m.kind==='video'?'video':'photo'}?</h3>
    <p style="font-size:14px;line-height:1.55;margin:8px 0 0">It is removed from Journey for everyone who can see it. This cannot be undone.${canSave?' To keep a copy, save it to your phone first.':''}</p>
    <div class="row2" style="margin-top:16px">
      <button class="btn ghost" id="mvKeep">Keep it</button>
      <button class="btn danger" id="mvDelYes">Delete</button>
    </div>`);
  bg.querySelector('#mvKeep').onclick=()=>bg.remove();
  { const d=bg.querySelector('#mvDelYes');
    d.onclick=async()=>{
      d.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; d.disabled=true;
      // Storage first, then the row — the existing order, and now each step is checked. The
      // storage result used to be ignored: when it failed the row was deleted anyway and this
      // said "Deleted" while the child's photo was still in the bucket, with nothing left in
      // the app to delete it from. Stopping here keeps the photo listed, so Delete can be
      // tried again. (If the row delete below fails instead, Delete can be tried again too.)
      const { error:fileError }=await sb.storage.from('athlete-media').remove([m.path]);
      if(fileError){ console.error(fileError); reportError(fileError,'journey:deleteMedia');
        toast('Could not delete'); d.innerHTML='Delete'; d.disabled=false; return; }
      const { error }=await sb.from('media').delete().eq('id',m.id);
      if(error){ console.error(error); reportError(error,'journey:deleteMedia');
        toast('Could not delete'); d.innerHTML='Delete'; d.disabled=false; return; }
      const left=!document.contains(bg);
      bg.remove(); closeViewer(); toast('Deleted'); showSaved('journey',left);
    }; }
}

// ---------- Back ----------
// Back closes whatever was opened last: a sheet or a photo, then a page inside a section (a roster, the athlete's
// details, a sign-up question), and only then leaves the section. It used to change the section behind a sheet and leave
// the sheet up, to go straight past those pages, and to leave a half-finished sign-up with its form still showing.
// A browser goes back through its history and nothing else, so everything open adds an entry: the same address again,
// marked with how many are open by then (`over`). The entries go when the things do, however they were closed, so no
// press of Back is spent on nothing. A page is told from a section by its own Back button, which carries data-back and
// how deep that page is: the device's Back presses that button.
const OVER=[];            // sheets and photos, the newest last
let OVER_PAGE=0;          // how deep the page is; 0 for a section
let OVER_AT='';           // the address all of it is over
let OVER_STEP=null;       // the app is going back by itself: tidying up, or going past entries that have nothing left
let OVER_HEAD=null;       // the heading of the page that was drawn last
let OVER_LEFT=[];         // by how deep a page is: its name, how far down it was, and what was used on it last
let OVER_SHOWN=false;     // something has been shown: a section, a page, or the public page before them
const overHas=()=>(typeof history!=='undefined' && history.state && history.state.over)||0;
// The app goes back by itself. The popstate that follows is its own, and not somebody pressing Back.
function overStep(n){ OVER_STEP={ seq:state.renderSeq }; history.go(-n); }
// Brings the history into line with what is open.
function overFit(){
  if(typeof history==='undefined' || OVER_STEP) return;
  const open=OVER_PAGE+OVER.length, has=overHas();
  if(open<has) return overStep(has-open);
  if(!has) OVER_AT=location.hash;
  try{ for(let n=has+1;n<=open;n++) history.pushState({ ...history.state, over:n },''); }catch(e){}
}
function overOpened(el){ OVER.push(el); overFit(); }
function overClosed(el){
  const i=OVER.indexOf(el); if(i>=0) OVER.splice(i,1);
  // Not yet: whatever closed this often opens another sheet, or goes to a section, straight after. Another sheet uses
  // the same entry, and a section takes its place (showAddress, js/shell.js).
  setTimeout(overFit,0);
}
// A page opens at its top, with the keyboard and the screen reader at its name, as a section does (renderApp,
// js/shell.js). What was tapped to get there is gone by then: they were left at the top of the document with nothing
// said, and the next question of the sign-up opened as far down as the one before it had been read. Somebody who comes
// back to a page is where they left it, and so is somebody whose tap made it draw itself again, as every chip on the
// practice page does. In the sign-up, going back is to the question, from its start.
function overHead(was){
  const h=root.querySelector('h1,h2');
  if(!h || h===OVER_HEAD) return;
  OVER_HEAD=h;
  if(!OVER_SHOWN) return;       // the page the app opens on is read like any other on the web, from the top of it
  const left=OVER_LEFT[OVER_PAGE], here=was===OVER_PAGE || (was>OVER_PAGE && !root.querySelector('#obPage'));
  const back=left && left.name===h.textContent && here ? left : null;
  if(typeof window.scrollTo==='function') window.scrollTo(0, back ? back.y : 0);
  // Not out of a sheet that is over it, or a field the page has put them in itself.
  if(OVER.length || root.contains(document.activeElement)) return;
  let to=back && back.used ? root.querySelector(back.used) : null;
  if(!to || to.disabled){ to=h; h.tabIndex=-1; }
  try{ to.focus({ preventScroll:true }); }catch(e){}
}
// In from the public page (js/landing.js), for the first time or again: what was tapped is on the page that is hidden
// now, and the form is read from its top.
function overIn(){ OVER_HEAD=null; OVER_LEFT=[]; OVER_SHOWN=true; }
// A field is not kept: giving that back would bring a phone's keyboard up again after it was put away.
function overUse(e){
  const h=root.querySelector('h1,h2'), c=e.target.closest && e.target.closest('button,select,a,[role="button"]');
  OVER_LEFT[OVER_PAGE]={ name:h ? h.textContent : '', y:window.scrollY||0, used:overName(c) };
}
// How to find a control again once what it is on has been drawn again: by its id, or by what it is about.
function overName(c){
  const id=c && Array.from(c.attributes).find(a=>a.name==='id' || a.name.startsWith('data-'));
  return id ? '['+id.name+'='+JSON.stringify(id.value)+']' : '';
}
// What is on the page now. One that is still loading has no button yet, so how deep it will be is not known. Opened out
// of a section it is over that section already: Back while the list of rosters loaded went to the section before Account.
function overLook(){
  if(root.hidden) return;
  const b=root.querySelector('[data-back]'), was=OVER_PAGE;
  if(b || root.querySelector('button')){
    OVER_PAGE=b ? Number(b.getAttribute('data-back')) : 0;
    if(b || !root.querySelector('#screen')) overHead(was);
    OVER_SHOWN=true;
  }
  else if(!OVER_PAGE && state.shownTab && !root.querySelector('#screen')) OVER_PAGE=1;
  else return;
  OVER_LEFT.length=Math.min(OVER_LEFT.length,OVER_PAGE+1);     // a page that was closed is opened from its top the next time
  if(OVER_PAGE+OVER.length<overHas()) setTimeout(overFit,0); else overFit();
}
if(typeof MutationObserver==='function' && typeof root!=='undefined' && root){
  new MutationObserver(overLook).observe(root,{ childList:true, subtree:true });
  for(const type of ['click','change','keydown']) root.addEventListener(type,overUse,true);
}
// Every popstate comes here first (js/init.js). True when there is nothing more to do about it.
function overBack(){
  const step=OVER_STEP, has=overHas(); OVER_STEP=null;
  if(step && !step.past){
    // The app, tidying up. A section drawn while that was on its way keeps its own address.
    if(state.renderSeq!==step.seq && APP_TABS.includes(state.shownTab)) showAddress(state.shownTab);
    overFit(); return true;
  }
  const open=OVER_PAGE+OVER.length;
  // An older entry, or a link to somewhere else. The sheets close, and the page goes when what was asked for is drawn.
  if(open && location.hash!==OVER_AT){ for(const el of [...OVER].reverse()) el.remove(); return false; }
  // An entry of something that is closed already, left under a section that was opened from it, or ahead: on past it.
  if(open<has){ OVER_STEP={ past:true }; history.go(open-has); return true; }
  if(open===has) return has>0 || !!(step && location.hash==='#'+state.shownTab);
  while(OVER.length && OVER_PAGE+OVER.length>has){ const n=OVER.length; OVER[n-1].remove(); if(OVER.length===n) break; }
  if(!OVER.length && OVER_PAGE>has){
    const b=root.querySelector('[data-back]');
    if(b) b.click();
    else if(APP_TABS.includes(state.shownTab)) renderApp(state.shownTab,true);    // it is still loading: out of it
  }
  setTimeout(overLook,0);               // whatever would not close keeps its entry
  return true;
}

// ---------- sheets / modals ----------
let sheetIdSeq=0;
const SHEET_X='<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';
function sheet(html){
  // Wire the sheet's own heading up as its accessible name, reusing whatever <h1-4>
  // it already opens with rather than asking every call site to supply a label.
  let labelledby='';
  const withId=html.replace(/<(h[1-4])((?:\s+[^>]*)?)>/i,(m,tag,attrs)=>{
    const existing=/\bid=["']([^"']+)["']/.exec(attrs||'');
    if(existing){ labelledby=existing[1]; return m; }
    const id='sheetTitle'+(++sheetIdSeq);
    labelledby=id;
    return `<${tag}${attrs||''} id="${id}">`;
  });
  const bg=document.createElement('div');bg.className='modal-bg';
  bg.innerHTML=`<div class="sheet" tabindex="-1" role="dialog" aria-modal="true"${labelledby?` aria-labelledby="${labelledby}"`:''}><button type="button" class="sheet-x" aria-label="Close">${SHEET_X}</button>${withId}</div>`;
  const opener=document.activeElement;
  const card=bg.querySelector('.sheet');
  const focusables=()=>Array.from(card.querySelectorAll(
    'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
  )).filter(el=>el.offsetParent!==null);
  // Esc-to-close + a focus trap so Tab can't leave the sheet for the obscured page
  // behind it, + focus restore so closing doesn't strand keyboard users at <body>.
  // Override remove() so every existing bg.remove() call gets all three for free.
  const _remove=bg.remove.bind(bg);
  const onKey=e=>{
    // One press closes one sheet. Every open sheet hears it, so a question asked over a sheet took the sheet with it.
    if(e.key==='Escape'){ if(OVER[OVER.length-1]===bg){ e.stopImmediatePropagation(); bg.remove(); } return; }
    if(e.key==='Tab'){
      const items=focusables();
      if(!items.length){ e.preventDefault(); return; }
      const first=items[0], last=items[items.length-1];
      if(e.shiftKey && document.activeElement===first){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey && document.activeElement===last){ e.preventDefault(); first.focus(); }
    }
  };
  let closed=false;
  bg.remove=()=>{
    // Closed by the parent already, and closed again by a save that was still going. What it opens next must not move
    // them (renderApp, js/shell.js). It took the focus as well, out of whatever they were typing in by then.
    if(closed){ state.leftSheet=true; Promise.resolve().then(()=>{ state.leftSheet=false; }); return; }
    closed=true;
    document.removeEventListener('keydown',onKey); _remove(); overClosed(bg);
    // The section may have been drawn again behind the sheet. What it was opened from is then a new element with that id.
    const back=opener && (document.contains(opener) ? opener : opener.id && document.getElementById(opener.id));
    if(back && typeof back.focus==='function') back.focus();
    // A save that fails says why in its sheet. In one that was closed while it saved, nobody saw that, and the parent
    // had every reason to think it was saved. What a closed sheet has to say is shown as a message.
    if(typeof MutationObserver!=='function') return;
    const words=()=>Array.from(bg.querySelectorAll('.err')).map(el=>el.textContent.trim()).find(Boolean)||'';
    let said=words();
    new MutationObserver(()=>{ const now=words(); if(now && now!==said) toast(now); said=now; })
      .observe(bg,{ childList:true, characterData:true, subtree:true });
  };
  bg.onclick=e=>{ if(e.target===bg) bg.remove(); };
  // The way out, in the same corner of every sheet. Half of them had only a tap outside and Escape, which nobody finds
  // with a screen reader on a phone, under a handle that looked as if the sheet could be swiped away. Longer flows draw
  // the next step into the same sheet, so it is put back there. A step with its own ✕ or ← in that corner keeps that one.
  const out=card.querySelector('.sheet-x');
  const wayOut=()=>{ if(card.querySelector('.iconbtn')) out.remove(); else if(!card.contains(out)) card.prepend(out); };
  out.onclick=()=>bg.remove();
  wayOut();
  if(typeof MutationObserver==='function') new MutationObserver(wayOut).observe(card,{ childList:true });
  document.addEventListener('keydown',onKey);
  document.body.appendChild(bg); overOpened(bg);
  if(card) card.focus();
  return bg;
}
function openSwitch(){
  const open=state.active&&state.active.id;
  const bg=sheet(H`<h3>Switch athlete</h3><div style="margin-top:10px">
    ${state.athletes.map(a=>H`<button class="btn ghost kidopt${a.id===open?' on':''}" data-id="${a.id}" ${a.id===open?'aria-current="true"':''}>
      <span class="avatar sm" aria-hidden="true">${esc((a.first_name||'?')[0].toUpperCase())}</span><span class="kidname">${esc(a.first_name)}</span>${a.id===open?ppIcon('check'):''}</button>`).join('')}
  </div>`);
  bg.querySelectorAll('[data-id]').forEach(b=>b.onclick=()=>{ state.active=state.athletes.find(a=>a.id===b.dataset.id); bg.remove(); renderApp('week'); });
}

// US-centric on purpose: every family this ships to dials ten digits, and asking a
// grandmother for a country code to text her own daughter is a worse failure than not
// supporting Belgium yet. A number typed WITH a + is read exactly as given. Texts only go to
// US and Canada numbers (send-invite-sms refuses the rest), so openInvite stops any other
// number and points at Email or Just a link.
// Area codes inside +1 that are neither the United States nor Canada, and 900. The sender refuses them
// (NOT_US_OR_CANADA in supabase/functions/_shared/invite-guard.mjs, and tests/audit-offline-logging.test.cjs keeps
// the two lists the same), so the sheet stops them before an invite is made for a number that will not be texted.
const INVITE_NOT_US_OR_CANADA = new Set([
  '242', '246', '264', '268', '284', '345', '441', '473', '649', '658', '664', '721', '758', '767', '784',
  '809', '829', '849', '868', '869', '876', '900',
]);
function toE164(raw){
  const s=String(raw||'').trim();
  if(!s) return null;
  if(s[0]==='+'){ const d='+'+s.slice(1).replace(/\D/g,''); return /^\+[1-9]\d{7,14}$/.test(d)?d:false; }
  const d=s.replace(/\D/g,'');
  if(d.length===10) return '+1'+d;
  if(d.length===11 && d[0]==='1') return '+'+d;
  return false;                       // false means "typed something wrong", null means "left it blank"
}

// The Invite button hands its click event over here, so only a real true counts.
function openInvite(madeBefore){
  // Parent-facing invitations cover the household. `state.athletes` can also hold
  // athletes shared from another family, so only include siblings of the active child.
  // Coach access stays child-specific and uses the picker below.
  const kids = (state.athletes||[]).filter(a=>a.family_id===state.active.family_id);
  const multi = kids.length>1;
  const nm=esc(state.active.first_name);
  const bg=sheet(H`<h3>Invite someone to help</h3>
    <div id="invForm">
    <p style="color:var(--muted);font-size:13.5px;margin:6px 0 4px">Share a private link with a co-parent, grandparent, or coach. Family and co-parent invites include ${multi?'every child in this household':nm}; coach access stays tied to the child you choose.</p>
    <div class="teach" style="margin-top:12px"><div class="ic">🎓</div><div><h4>You stay in control</h4>
      <p>Family view can see the plan and Journey; co-parents can also edit. Team Connect starts with stats only. Sharing selected highlights or accepting a coach's Story contribution needs separate parent permission. You can revoke access anytime.</p></div></div>

    <div class="field"><label>Access level</label>
      <div class="chipgrid" id="role" style="grid-template-columns:1fr 1fr">
        <div class="chip on" role="button" tabindex="0" aria-pressed="true" data-r="family_view">Family view</div>
        <div class="chip" role="button" tabindex="0" aria-pressed="false" data-r="co_parent">Co-parent (edit)</div>
        <div class="chip" role="button" tabindex="0" aria-pressed="false" data-r="coach">Team Connect (coach)</div>
      </div></div>

    ${multi?H`<div class="field" id="kidScope" hidden><label>Which child is the coach helping?</label>
      <div id="kidPick" style="display:flex;flex-direction:column;gap:8px">
        ${kids.map(a=>H`<label class="kidrow" style="display:flex;align-items:center;gap:10px;padding:10px 12px;
          border:1px solid var(--line);border-radius:12px;cursor:pointer">
          <input type="checkbox" data-kid="${esc(a.id)}" ${a.id===state.active.id?'checked':''} style="width:18px;height:18px;flex:0 0 auto"/>
          <span class="avatar sm" aria-hidden="true">${esc((a.first_name||'?')[0].toUpperCase())}</span>
          <span>${esc(a.first_name)}</span>
        </label>`).join('')}
      </div>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Coach access is separate for each child. Check every child this coach actually trains.</p></div>`:''}

    <div class="teach" id="familyScope" style="margin-top:12px"><div class="ic">👨‍👩‍👧‍👦</div><div>
      <h4>${multi?'The whole household is included':nm+' is included'}</h4>
      <p>${multi?`Accepting this one invite adds all ${kids.length} children currently on this household account.`:`This household currently has one child. Any coach invite remains child-specific.`}</p></div></div>

    <div class="field"><label>How should it reach them?</label>
      <div class="chipgrid" id="chan" style="grid-template-columns:1fr 1fr 1fr">
        <div class="chip on" role="button" tabindex="0" aria-pressed="true" data-c="text">Text</div>
        <div class="chip" role="button" tabindex="0" aria-pressed="false" data-c="email">Email</div>
        <div class="chip" role="button" tabindex="0" aria-pressed="false" data-c="link">Just a link</div>
      </div></div>

    <div class="field" id="fPhone"><label for="invPhone">Their mobile number</label>
      <input id="invPhone" type="tel" inputmode="tel" autocomplete="off" placeholder="(201) 555-0134"/>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">US and Canada numbers only for now. Ten digits
        is enough. For anyone elsewhere, use Email or Just a link.</p></div>

    <div class="field" id="fEmail" hidden><label for="invEmail">Their email</label>
      <input id="invEmail" type="email" autocomplete="off" placeholder="grandma@email.com"/>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">We'll send it for you.</p></div>
    </div>

    <div id="linkout"></div>
    <div class="err" id="inverr" role="alert"></div>
    <button class="btn" id="gen">Create invite</button>
    <button class="btn ghost" id="inviteAgain" style="margin-top:10px" hidden>Invite someone else</button>
    <button class="btn ghost" id="inviteClose" style="margin-top:10px">Close</button>`);

  // The list on Profile shows who still has an invitation. A new one was missing from it until Profile was opened again.
  let made=madeBefore===true;
  const shut=bg.remove;
  bg.remove=()=>{ const redraw=made; made=false; shut(); if(redraw&&state.shownTab==='profile') renderApp('profile',false,{ stay:true }); };

  let role='family_view', chan='text';
  bg.querySelectorAll('#role .chip').forEach(c=>c.onclick=()=>{
    role=c.dataset.r;
    bg.querySelectorAll('#role .chip').forEach(x=>{ x.classList.toggle('on',x===c); x.setAttribute('aria-pressed',String(x===c)); });
    const coach=role==='coach';
    const kp=bg.querySelector('#kidScope'), fs=bg.querySelector('#familyScope');
    if(kp) kp.hidden=!coach;
    if(fs) fs.hidden=coach;
  });
  bg.querySelectorAll('#chan .chip').forEach(c=>c.onclick=()=>{
    chan=c.dataset.c; bg.querySelectorAll('#chan .chip').forEach(x=>{ x.classList.toggle('on',x===c); x.setAttribute('aria-pressed',String(x===c)); });
    bg.querySelector('#fPhone').hidden = chan!=='text';
    bg.querySelector('#fEmail').hidden = chan!=='email';
  });
  bg.querySelector('#inviteClose').onclick=()=>bg.remove();
  bg.querySelectorAll('#role .chip,#chan .chip').forEach(c=>c.onkeydown=e=>{
    if(e.key==='Enter'||e.key===' '){ e.preventDefault(); c.click(); }
  });
  // Each row is a label, so the browser already toggles its checkbox when the
  // name or avatar is tapped. An extra click handler would toggle it twice.

  bg.querySelector('#gen').onclick=async(e)=>{
    const btn=e.target; btn.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; btn.disabled=true;
    const errEl=bg.querySelector('#inverr'); errEl.textContent=''; bg.querySelector('#linkout').innerHTML='';
    const stop=msg=>{ errEl.textContent=msg; btn.innerHTML='Create invite'; btn.disabled=false; };

    const familyWide=role!=='coach';
    const kidIds = !familyWide&&multi
      ? Array.from(bg.querySelectorAll('#kidPick input:checked')).map(i=>i.dataset.kid)
      : [state.active.id];
    if(!kidIds.length) return stop('Pick at least one child.');

    const email = chan==='email' ? (bg.querySelector('#invEmail').value||'').trim() : '';
    let phone = null;
    if(chan==='text'){
      phone = toE164(bg.querySelector('#invPhone').value);
      if(phone===false) return stop("That number doesn't look right — ten digits for a US mobile.");
      if(phone===null)  return stop('Add their mobile number, or switch to Email or Just a link.');
      // A +1 number whose area code or exchange starts with 0 or 1 is nobody's number: it was typed wrong. It used
      // to be told "US and Canada only", as if 123-456-7890 were a foreign number.
      if(/^\+1/.test(phone) && !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(phone)) return stop("That number doesn't look right — ten digits for a US mobile.");
      // Texts go to US and Canada numbers only; the sender refuses any other (send-invite-sms). The hint under this
      // field used to say to type another country's number with a +, which made an invite and then failed to send it.
      // The Caribbean and 900 area codes inside +1 got through this check for the same reason: the invite was made,
      // the sender refused it, and the sheet said "Couldn't send automatically".
      if(!/^\+1/.test(phone) || INVITE_NOT_US_OR_CANADA.has(phone.slice(2,5))) return stop('We can only text US and Canada numbers. Switch to Email or Just a link.');
    }
    if(chan==='email'){
      if(!email) return stop('Add their email address, or switch to Text or Just a link.');
      if(!/.+@.+\..+/.test(email)) return stop("That email address doesn't look right.");
    }

    // One family/co-parent row expands to every sibling inside accept_invite(). Coach
    // rows remain one per selected child, each with an independent token and code.
    if(chan==='text'||chan==='email') btn.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span> Sending…';
    const results=[]; // { id, name, ok, sent, code, link, why }
    for(const kidId of kidIds){
      const kid = kids.find(k=>k.id===kidId) || state.active;
      const { data, error } = await sb.from('athlete_invites')
        .insert({ athlete_id:kidId, role,
                  scope:familyWide?'family':'athlete',
                  invited_email:email||null, invited_phone:phone||null,
                  sent_via:chan }).select().single();
      if(error){
        console.error(error); reportError(error,'invite:create');
        results.push({ name:kid.first_name, ok:false, why:'Could not create the invite' });
        continue;
      }
      if(role==='coach') logUsageEvent('team_connect_invite_sent');

      // The code is issued for EVERY invite, including a link the parent copies by hand.
      // The link on its own used to be the whole credential, which meant one forwarded
      // message handed a stranger standing access to a child's photos. Now the link gets
      // them to a door and the code opens it.
      let code=null;
      try{
        const { data:c, error:ce } = await sb.rpc('issue_invite_code',{ p_invite_id:data.id });
        if(ce) throw ce;
        code=c;
      }catch(err){
        console.error(err); reportError(err,'invite:code');
        const {error:revokeError}=await sb.from('athlete_invites').update({revoked_at:new Date().toISOString()}).eq('id',data.id);
        if(revokeError) reportError(revokeError,'invite:unissued-revoke');
        results.push({name:kid.first_name,ok:false,why:'Could not secure the invite with a code. Try again; no message was sent.'});
        continue;
      }

      const link=inviteLink(data.token);
      let sent=false, why='', detail='';                 // `why` is for the parent, and `detail` for whoever reads the report
      // Delivery is a convenience layered on top; the link and code exist either way, so a
      // gateway failure must never read as a failed invite.
      if(chan==='text' || chan==='email'){
        const fn = chan==='text' ? 'send-invite-sms' : 'send-invite';
        try{
          const { data:r, error:se } = await sb.functions.invoke(fn,{ body:{ invite_id:data.id, code } });
          if(se){
            // supabase-js puts se.message at "Edge Function returned a non-2xx status
            // code" for every failure — the actual reason the function wrote (missing
            // Twilio config, its rejection message, an unregistered sender) lives in the
            // response body, reachable only via se.context, a raw Response. Without this,
            // every carefully-worded error the function returns is invisible here.
            detail = se.message || '';
            try{
              // Read as text first, not .json() directly — a response the function itself
              // never wrote (a cold-start timeout, an infra-level gateway error page) isn't
              // valid JSON, and .json() throwing there fell into this catch and left the generic
              // supabase-js message with nothing to diagnose. Reading text works either way;
              // only the interpretation of it branches. Such a page is for the report: the
              // parent was shown the start of its HTML.
              const raw = se.context && typeof se.context.text==='function' ? await se.context.text() : null;
              if(raw){
                let body = null;
                try{ body = JSON.parse(raw); }catch(_){}
                why = (body && (body.message || body.error)) || '';
                detail = why || raw.slice(0, 300);
              }
            }catch(_){}
          }
          else if(r && r.ok) sent=true;
          else why=(r&&(r.message||r.error))||'';
        }catch(err){ console.error(err); detail=err.message||''; }
        if(!sent) reportError(new Error(fn+' failed: '+(why||detail)),'invite:send');
      }
      made=true;
      results.push({ id:data.id, name:kid.first_name, ok:true, sent, code, link, why });
    }

    const ok = results.filter(r=>r.ok), several = results.length>1;
    // By hand means the parent sends it: "Just a link", or a message the sender could not deliver.
    const unsent = chan==='link' ? [] : ok.filter(r=>!r.sent), byHand = chan==='link' ? ok : unsent;
    const reason = r=>r.why||'no answer from the message service';
    const sentWords = chan==='text' ? (ok.length>1?`${ok.length} texts sent`:'Text sent') : (ok.length>1?`${ok.length} invitations sent`:'Invitation sent');

    // Closed while it was being sent. A code is shown once, and there is no sheet left to show it in, so an invitation
    // the parent would have to send by hand can never be used. It is ended, and the parent is told.
    if(bg.isConnected===false){
      made=false;
      if(byHand.length){
        const {error}=await sb.from('athlete_invites').update({revoked_at:new Date().toISOString()}).in('id',byHand.map(r=>r.id));
        if(error) reportError(error,'invite:unseen-revoke');
      }
      // One per child for a coach, and some can have gone. "The invitation was not sent" was said over those as well, and
      // "sent" over a child whose invitation could not be made.
      const went=ok.filter(r=>!byHand.includes(r)), without=results.filter(r=>!went.includes(r)).map(r=>r.name);
      toast(!without.length ? sentWords : !went.length ? 'The invitation was not sent. Make a new one when you are ready.'
        : `${went.length} of ${results.length} invitations sent. Make a new one for ${without.length>1?without.slice(0,-1).join(', ')+' and '+without[without.length-1]:without[0]} when you are ready.`);
      if(state.shownTab==='profile') renderApp('profile',false,{ stay:true });
      return;
    }

    bg.querySelector('#linkout').innerHTML = results.map(r=>{
      if(!r.ok) return H`<div class="err" style="margin-top:10px">${esc(r.name)}: ${esc(r.why)}</div>`;
      return H`<div>
        ${r.code?H`<div class="sec-title" style="margin-top:18px">${several?esc(r.name)+' · their code':'Their code'}</div>
          <div class="code-show">${esc(r.code)}</div>
          <p style="font-size:11.5px;color:var(--muted);margin:0 2px 10px">Shown once here, and it goes with the link in the message.
            They'll be asked for it after they open the link.</p>`:''}
        <div class="linkbox"><span style="flex:1">${esc(r.link)}</span></div>
        ${several&&chan!=='link' ? (r.sent ? '<p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Sent</p>'
          : H`<p style="font-size:11.5px;color:var(--danger);margin:6px 2px 0">Couldn't send automatically (${esc(reason(r))}).</p>`) : ''}
      </div>`;
    }).join('');

    if(!ok.length) return stop('Nothing went through — try again.');
    if(unsent.length) errEl.textContent = !several
      ? `Couldn't send automatically (${reason(unsent[0])}) — copy the message below and send it yourself.`
      : unsent.length<ok.length ? 'Copy the rest below and send it yourself.'
      : "Couldn't send automatically — copy the message"+(ok.length>1?'s':'')+" below and send "+(ok.length>1?'them':'it')+" yourself.";

    // What was made takes the place of the form. The form used to stay above the link with every choice still working,
    // and changing one changed nothing: a parent who made a co-parent link and then tapped "Family view" sent the link
    // that lets them edit.
    const [access, gives] = { family_view:['Family view','They can see the plan and the Journey.'],
      co_parent:['Co-parent','They can see the plan and the Journey, and edit.'],
      coach:['Team Connect (coach)','They start with stats only.'] }[role];
    const names = ok.map(r=>r.name);
    const whom = familyWide&&multi ? 'your whole household'
      : names.length>1 ? names.slice(0,-1).join(', ')+' and '+names[names.length-1] : names[0];
    const sentTo = byHand.length ? '' : chan==='text' ? bg.querySelector('#invPhone').value.trim() : email;
    const form = bg.querySelector('#invForm');
    form.innerHTML = H`<p style="color:var(--muted);font-size:13.5px;margin:6px 0 0"><b style="color:var(--ink)">${access} for ${esc(whom)}.</b> ${gives}${sentTo?' Sent to '+esc(sentTo)+'.':''}</p>`;
    const head = bg.querySelector('h3');
    head.textContent = !byHand.length ? sentWords : byHand.length<ok.length ? `${ok.length-byHand.length} of ${ok.length} sent`
      : ok.length>1 ? 'Invitations ready to send' : 'Invitation ready to send';
    head.tabIndex=-1; head.focus(); bg.querySelector('.sheet').scrollTop=0;
    // These two stand where "Create invite" just was. The second tap of a double tap must not take away a code that is
    // shown once.
    { const again=bg.querySelector('#inviteAgain'), drawnAt=Date.now(), early=()=>Date.now()-drawnAt<600; again.hidden=false;
      again.onclick=()=>{ if(early()) return; const redraw=made; made=false; bg.remove(); openInvite(redraw); };
      bg.querySelector('#inviteClose').onclick=()=>{ if(!early()) bg.remove(); }; }
    if(!byHand.length){ btn.className='btn ghost'; const done=bg.querySelector('#inviteClose'); done.className='btn'; done.textContent='Done'; }

    // Everything still to be sent, in one paste — the fallback path a gateway failure
    // (or "Just a link") always lands on, for one child or several. Once all of it went out, a copy of the lot.
    const toCopy = byHand.length ? byHand : ok;
    const share = toCopy.map(r =>
      (familyWide
        ? `Follow our family's sports journey on Parent Playbook: ${r.link}`
        : `Follow ${r.name}'s season on Parent Playbook: ${r.link}`)
        + (r.code?`\n\nYour code is ${r.code}`:'')
    ).join('\n\n---\n\n');

    btn.textContent = toCopy.length>1 ? 'Copy the messages' : 'Copy the message';
    btn.disabled=false;
    btn.onclick=async()=>{
      try{ if(!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
        await navigator.clipboard.writeText(share); toast('Copied — paste it into a message');
      }catch(e){ errEl.textContent='Could not copy automatically. Select the link and code above to copy them.'; }
    };
  };
}

const GOAL_MAX = 3;   // onboarding caps at 3; this used to let you add unlimited duplicates
function openAddGoal(existing){
  // Goals already active for this athlete are shown as taken rather than silently
  // inserted a second time.
  const taken=new Set((existing||[]).filter(g=>g.status==='active').map(g=>g.key));
  const room=Math.max(0, GOAL_MAX-taken.size);
  // Same sport-aware wording as onboarding — a cheerleader shouldn't be offered
  // "Read the game better" here either.
  const lib=goalLibFor(state.activeSportKey||null);
  const grp=t=>lib[t].map(g=>taken.has(g.key)
    ? `<div class="chip" style="opacity:.45;cursor:default" aria-disabled="true" title="Already a goal">${esc(g.label)} ✓</div>`
    // With no room left they do nothing, and looked as if they would.
    : !room ? `<div class="chip" style="opacity:.45;cursor:default" aria-disabled="true">${esc(g.label)}</div>`
    : `<div class="chip" role="button" tabindex="0" data-k="${g.key}" data-t="${t}" data-l="${esc(g.label)}">${esc(g.label)}</div>`).join('');
  const bg=sheet(H`<h3>Add a goal</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 0">${room
      ? `Up to ${GOAL_MAX} at a time — room for ${room} more. Focus beats a long list.`
      : `You already have ${GOAL_MAX} active goals. Tick one off on the Growth screen to make room.`}</p>
    <div class="sec-title" style="margin-top:12px">Skill</div><div class="chipgrid two" id="gs" role="group" aria-label="Skill">${grp('skill')}</div>
    <div class="sec-title">Physical</div><div class="chipgrid two" id="gp" role="group" aria-label="Physical">${grp('physical')}</div>
    <div class="err" id="goalerr"></div>
    ${room?`<button class="btn" id="save" style="margin-top:16px">Save goal</button>`:''}
    <button class="btn ghost" id="gclose" style="margin-top:${room?'8px':'16px'}">Close</button>`);
  bg.querySelector('#gclose').onclick=()=>bg.remove();
  if(!room) return;
  const picks=[];
  bg.querySelectorAll('#gs .chip[data-k],#gp .chip[data-k]').forEach(c=>c.onclick=()=>{
    const k=c.dataset.k, i=picks.findIndex(p=>p.key===k);
    if(i>=0) picks.splice(i,1);
    else{
      if(picks.length>=room){ bg.querySelector('#goalerr').textContent=`That's the limit — ${GOAL_MAX} active goals.`; return; }
      picks.push({key:k,type:c.dataset.t,label:c.dataset.l});
    }
    bg.querySelector('#goalerr').textContent='';
    c.classList.toggle('on');
  });
  bg.querySelector('#save').onclick=async(e)=>{
    if(!picks.length){toast('Pick a goal first');return;}
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>';e.target.disabled=true;
    const athleteId=state.active.id;        // the child it was picked for, whoever is open by the time the sport is known
    // Which sport it is for. When that could not be read the goal was saved all the same, for no sport.
    const main=await sb.from('athlete_sports').select('sport_key').eq('athlete_id',athleteId).eq('is_primary',true).maybeSingle();
    const sport=main.data?.sport_key||null;
    const { error }=main.error ? main : await sb.from('goals').insert(picks.map(p=>({athlete_id:athleteId,type:p.type,sport_key:sport,key:p.key,label:p.label,created_by:state.user.id})));
    // restore the button on failure — bailing out early left it a disabled spinner
    // forever, with no way to retry short of losing the picks
    if(error){ console.error(error); toast('Could not save'); e.target.innerHTML='Save goal'; e.target.disabled=false; return; }
    bg.remove(); toast('Goal added'); renderApp('growth');
  };
}

// presetKey preselects a metric so "+ Height" lands on height instead of dropping the
// parent into a 14-item dropdown defaulted to a 40-yard dash time.
function openAddMeasure(presetKey){
  const today=todayISO();
  const metrics=state.ref?.metrics||[];
  // Guard the empty case: with no reference data the picker renders zero options and
  // `selectedOptions[0]` throws on save. afterLogin() now always loads it, but don't
  // hand back a form that can't work if that ever fails.
  if(!metrics.length){
    const b=sheet(H`<h3>Record a measurement</h3>
      <p style="color:var(--muted);font-size:13.5px;margin:8px 0 0">We couldn't load the list of measurements. Check your connection and reopen this screen.</p>
      <button class="btn ghost" id="close" style="margin-top:16px">Close</button>`);
    b.querySelector('#close').onclick=()=>b.remove();
    return;
  }
  const preset=presetKey?metrics.find(m=>m.key===presetKey):null;
  const bg=sheet(H`<h3>${preset?'Record '+esc(preset.name.toLowerCase()):'Record a measurement'}</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 12px">Keep conditions the same each time so the trend is honest.</p>
    <div class="field"><label for="mk">What did you measure?</label>
      <select id="mk">${metrics.map(m=>`<option value="${m.key}"${m.key===presetKey?' selected':''} data-u="${esc(m.unit||'')}">${esc(m.name)}${m.unit?' ('+esc(m.unit)+')':''}</option>`).join('')}</select>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Tap to change what you're recording — height, weight, sprint times and more.</p></div>
    <div class="row2">
      <div class="field"><label for="mv">Value</label><input id="mv" type="number" step="0.01" inputmode="decimal" placeholder="0"/></div>
      <div class="field"><label for="md">Date</label><input id="md" type="date" value="${today}" max="${today}"/></div>
    </div>
    <div class="err" id="xerr"></div>
    <button class="btn" id="save">Save measurement</button>`);
  bg.querySelector('#save').onclick=async(e)=>{
    const errEl=bg.querySelector('#xerr'); errEl.textContent='';
    const sel=bg.querySelector('#mk'), key=sel.value, unit=sel.selectedOptions[0]?.dataset.u;
    const val=parseFloat(bg.querySelector('#mv').value), date=bg.querySelector('#md').value;
    if(isNaN(val)){ errEl.textContent='Enter a value.'; return; }
    if(val<=0){ errEl.textContent='Enter a value greater than zero.'; return; }
    // A cleared date went to the database as '' and came back as a raw Postgres error.
    if(!date){ errEl.textContent='Pick a date.'; return; }
    if(date>today){ errEl.textContent="That date is in the future — pick today or earlier."; return; }
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>';e.target.disabled=true;
    const { error }=await sb.from('measurements').insert({athlete_id:state.active.id,metric_key:key,value:val,unit:unit||null,measured_on:date,source:'manual',created_by:state.user.id});
    if(error){ console.error(error); errEl.textContent='Could not save. '+(error.message||''); e.target.innerHTML='Save measurement'; e.target.disabled=false; return; }
    bg.remove(); toast('Recorded'); renderApp('growth');
  };
}

// Every reading of one measurement, newest first, with Delete where a single reading can be deleted. See
// measurementDeleteRule() for why a body scan's outputs are deleted from the scan hub instead. On a database the
// scan-records migration has not reached yet there is no scan link column, so the read and the delete leave it out.
async function openMeasureHistory(key){
  const a=state.active; if(!a||!key) return;
  const read=cols=>sb.from('measurements').select(cols).eq('athlete_id',a.id).eq('metric_key',key)
    .order('measured_on',{ascending:false}).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(200);
  const base='id,metric_key,value,unit,source,measured_on,created_at,note';
  let hasScanColumn=true;
  let { data:rows, error }=await read(base+',scan_assessment_id');
  if(error){ hasScanColumn=false; ({ data:rows, error }=await read(base)); }
  const canEdit=state.canEdit!==false;
  const methodLabel=r=>({manual:'Entered by hand',guided:'Timed with the stopwatch',video:'Measured from video',photo:'Body scan',import:'Imported'})[r.source]||'Recorded';
  const bg=sheet(H`<h3>${esc(metricName(key))}</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 12px">Every reading, newest first.${canEdit?' A deleted reading is gone from Growth, Body Insights and anyone you have shared stats with.':''}</p>
    ${error?H`<p class="err">Could not load the readings. Check your connection and try again.</p>`
      :!(rows||[]).length?H`<p class="empty">No readings.</p>`
      :H`<div class="card app-pad">${rows.map(r=>{ const rule=measurementDeleteRule(r);
        return H`<div class="mrow measure-history-row">
          <span><b>${esc(fmtMeasure(key,r.value,r.unit))}</b><small>${esc(fmtDate(r.measured_on))} · ${esc(methodLabel(r))}</small></span>
          ${!canEdit?''
            :rule.kind==='scan'?H`<button class="btn sm ghost" data-measure-scan="1">Open in Scans ›</button>`
            :rule.kind==='single'?H`<button class="btn sm ghost" data-measure-delete="${esc(r.id)}">Delete</button>`:''}
        </div>`; }).join('')}</div>`}
    <button class="btn ghost" id="measureHistoryClose" style="margin-top:14px">Close</button>`);
  bg.querySelector('#measureHistoryClose').onclick=()=>bg.remove();
  bg.querySelectorAll('[data-measure-scan]').forEach(b=>b.onclick=()=>{ bg.remove(); renderApp('scan'); });
  bg.querySelectorAll('[data-measure-delete]').forEach(b=>b.onclick=()=>{
    const row=(rows||[]).find(r=>r.id===b.dataset.measureDelete);
    if(row) confirmDeleteMeasurement(row, hasScanColumn, ()=>{ bg.remove(); renderApp('growth'); });
  });
}
function confirmDeleteMeasurement(row, hasScanColumn, onDeleted){
  const rule=measurementDeleteRule(row); if(rule.kind!=='single') return;
  const bg=sheet(H`<h3>Delete this ${esc(metricName(row.metric_key).toLowerCase())} reading?</h3>
    <p style="font-size:14px;line-height:1.55;margin:8px 0 0">${esc(fmtMeasure(row.metric_key,row.value,row.unit))} on ${esc(fmtDate(row.measured_on))}. It is removed from Growth, Body Insights and anyone you have shared stats with. This cannot be undone.</p>
    ${rule.maturityInput?H`<div class="teach" style="margin-top:12px"><div class="ic">📏</div><div>
      <h4>Part of the growth-spurt estimate</h4>
      <p>This reading is one of the three used for that estimate. Deleting it removes the estimate, or uses an earlier complete set if there is one.</p></div></div>`:''}
    <div class="row2" style="margin-top:16px">
      <button class="btn ghost" id="deleteMeasureNo">Keep it</button>
      <button class="btn danger" id="deleteMeasureYes">Delete</button>
    </div>`);
  bg.querySelector('#deleteMeasureNo').onclick=()=>bg.remove();
  bg.querySelector('#deleteMeasureYes').onclick=async e=>{
    const btn=e.currentTarget; btn.disabled=true;
    let q=sb.from('measurements').delete().eq('id',row.id).eq('athlete_id',state.active.id);
    // A reading that belongs to a scan is never deleted on its own, even from a sheet opened before it was linked.
    if(hasScanColumn) q=q.is('scan_assessment_id',null);
    const { data, error }=await q.select('id');
    // Row-level security refuses a delete silently, as zero rows, so an empty result is a failure too.
    if(error||!data||!data.length){
      if(error){ console.error(error); if(typeof reportError==='function') reportError(error,'growth:deleteMeasurement'); }
      toast('Could not delete that reading'); btn.disabled=false; return;
    }
    bg.remove(); toast('Reading deleted'); if(onDeleted) onDeleted();
  };
}

// ---- add / edit a sport ----
// Everything about one sport in one place: positions, level, practice days, season.
// `row` null = adding. Load is shared across every sport, so adding a second one never
// doubles the training — it just gives the week more to draw from.
function openSportEditor(row, onSaved){
  const adding=!row;
  const existingKeys=(state.athleteSports||[]).map(s=>s.sport_key);
  let sportKey=row?row.sport_key:'';
  let positions=row?[...(row.positions||[])]:[];
  let level=row?(row.level||''):'';
  const draw=()=>{
    const all=state.ref?.sports||[];
    const pick=adding?all.filter(s=>!existingKeys.includes(s.key)):all.filter(s=>s.key===sportKey);
    const levels=sportKey?(all.find(s=>s.key===sportKey)||{}).level_vocab||[]:[];
    return H`<h3>${adding?'Add a sport':'Edit '+esc((all.find(s=>s.key===sportKey)||{}).name||'sport')}</h3>
      <p style="color:var(--muted);font-size:13px;margin:6px 0 12px">${adding
        ? 'Playing more than one is good for young athletes — and the weekly load is shared across both, never doubled.'
        : 'Positions and level for this sport.'}</p>
      ${adding?H`<div class="field"><label>Sport</label>
        <div class="chipgrid" id="spk">
          ${pick.length?pick.map(s=>`<div class="chip ${sportKey===s.key?'on':''}" role="button" tabindex="0" data-k="${esc(s.key)}">${esc(s.name)}</div>`).join('')
            :'<p style="color:var(--muted);font-size:13px;grid-column:1/-1">Every sport is already added.</p>'}
        </div></div>`:''}
      ${sportKey?H`
        <div class="field"><label>Position(s)</label>${posChips(sportKey, positions, 'spp')}</div>
        <div class="field"><label>Level</label>
          <select id="spl"><option value="">Select level…</option>
            ${levels.map(l=>`<option ${level===l?'selected':''}>${esc(l)}</option>`).join('')}
          </select></div>`:''}
      <div class="err" id="sperr"></div>
      ${sportKey?`<button class="btn" id="spsave">${adding?'Add sport':'Save'}</button>`:''}
      <button class="btn ghost" id="spclose" style="margin-top:8px">Cancel</button>`;
  };
  const bg=sheet(draw());
  const wire=()=>{
    bg.querySelector('#spclose').onclick=()=>bg.remove();
    const k=bg.querySelector('#spk');
    if(k) k.querySelectorAll('.chip').forEach(c=>c.onclick=()=>{
      sportKey=c.dataset.k; positions=[]; level='';
      bg.querySelector('.sheet').innerHTML=draw(); wire();
      const same=bg.querySelector('#spk .on'); if(same) same.focus({preventScroll:true});
    });
    const p=bg.querySelector('#spp');
    if(p) p.querySelectorAll('.chip').forEach(c=>c.onclick=()=>{
      const code=c.dataset.p;
      positions=positions.includes(code)?positions.filter(x=>x!==code):[...positions,code];
      c.classList.toggle('on');
    });
    const l=bg.querySelector('#spl'); if(l) l.onchange=()=>level=l.value;
    const s=bg.querySelector('#spsave');
    if(s) s.onclick=async(e)=>{
      const errEl=bg.querySelector('#sperr'); errEl.textContent='';
      if(!positions.length){ errEl.textContent='Choose at least one position.'; return; }
      if(!level){ errEl.textContent='Select a level.'; return; }
      e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled=true;
      let error;
      if(adding){
        ({ error }=await sb.from('athlete_sports').insert({
          athlete_id:state.active.id, sport_key:sportKey, positions, level, is_primary:false }));
      } else {
        ({ error }=await sb.from('athlete_sports').update({ positions, level }).eq('id',row.id));
      }
      if(error){
        console.error(error);
        errEl.textContent=(error.code==='23505'||/duplicate key/i.test(error.message||''))
          ? 'That sport is already set up.' : 'Could not save. '+(error.message||'');
        e.target.innerHTML=adding?'Add sport':'Save'; e.target.disabled=false; return;
      }
      bg.remove(); toast(adding?'Sport added':'Saved');
      if(onSaved) onSaved(); else renderApp('profile');
    };
  };
  wire();
}

async function setPrimarySport(rowId, star){
  const athleteId=state.active.id;          // another child can be open by the time a step has to be taken back
  // One primary per athlete: clear the old one, then set the new one. Neither result used to be
  // read. A failed second call left the child with no primary sport at all, and a failed first
  // call followed by a working second left two.
  // Both are checked now, and a failed second call puts the old primary back. The order is kept
  // on purpose, though nothing in the schema forbids two for a moment: set first, and a dropped
  // connection leaves two primaries, which the Profile cannot undo (it offers "Make primary"
  // only on a sport that is not one). Clear first, and the worst a dropped connection can leave
  // is none: the Week, Journey and Profile then go by the first sport, and one more tap on the
  // star puts it right.
  const { data:was, error:clearError }=await sb.from('athlete_sports').update({ is_primary:false })
    .eq('athlete_id',athleteId).eq('is_primary',true).select('id');
  if(clearError){ console.error(clearError); toast('Could not update'); return; }
  // An update the database refuses, or one for a sport that is no longer there, comes back as
  // no rows and no error, so no rows is a failure too.
  const { data, error }=await sb.from('athlete_sports').update({ is_primary:true }).eq('id',rowId).select('id');
  if(error||!data||!data.length){
    if(error) console.error(error);
    // Put the old primary back. The new one is cleared first, in case that change was made and
    // only its reply was lost, so this can never end with two.
    const old=was&&was[0]&&was[0].id;
    if(old){
      const { error:undoError }=await sb.from('athlete_sports').update({ is_primary:false })
        .eq('athlete_id',athleteId).neq('id',old);
      if(!undoError) await sb.from('athlete_sports').update({ is_primary:true }).eq('id',old);
    }
    toast('Could not update'); return;
  }
  toast('Primary sport updated'); showSaved('profile', !!star && star.isConnected===false);
}

// Irreversible and total, so it asks for the word to be typed rather than a tap that can
// happen by accident. The list is specific on purpose — "delete your account" understates
// what actually goes, and a parent should see the photos named before they lose them.
function confirmDeleteAccount(){
  const kids=(state.athletes||[]).map(a=>a.first_name).filter(Boolean);
  const bg=sheet(H`<h3>Delete your account?</h3>
    <p style="color:var(--muted);font-size:14px;margin:8px 0 12px;line-height:1.55">
      This permanently erases <b>everything</b>, for good:</p>
    <ul style="margin:0 0 14px;padding-left:20px;font-size:13.5px;line-height:1.7;color:var(--ink)">
      <li>Your login — the email becomes free to sign up with again, from scratch</li>
      <li>${kids.length?H`<b>${esc(kids.join(', '))}</b>'s profile${kids.length>1?'s':''}`:'Any child profiles you own'} and all their history</li>
      <li>Every photo and video you have uploaded</li>
      <li>Measurements, goals, games, milestones and completed sessions</li>
      ${adultTrainingOn()?'<li>Your own training record</li>':''}
    </ul>
    <p style="color:var(--muted);font-size:13px;margin:0 0 14px;line-height:1.55">
      If another adult shares your household, their children stay with them — only your access is removed.
      There is no undo and no backup we can restore from.</p>
    ${adultTrainingOn()?`<p style="color:var(--muted);font-size:13px;margin:0 0 14px;line-height:1.55">
      Only want to stop using Your training? Delete your training record at the foot of Your training instead, and keep your account.</p>`:''}
    <div class="field"><label for="delWord">Type DELETE to confirm</label><input id="delWord" autocapitalize="characters" placeholder="DELETE"/></div>
    <div class="err" id="delErr"></div>
    <button class="btn danger" id="delGo" style="margin-bottom:10px">Permanently delete everything</button>
    <button class="btn ghost" id="delNo">Keep my account</button>`);
  bg.querySelector('#delNo').onclick=()=>bg.remove();
  bg.querySelector('#delGo').onclick=async(e)=>{
    const errEl=bg.querySelector('#delErr'); errEl.textContent='';
    if((bg.querySelector('#delWord').value||'').trim().toUpperCase()!=='DELETE'){
      errEl.textContent='Type DELETE to confirm.'; return;
    }
    const btn=e.target; btn.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; btn.disabled=true;
    let res;
    try{ res=await sb.functions.invoke('delete-account',{ body:{ confirm:'DELETE' } }); }
    catch(err){ console.error(err); res={ error:err }; }
    if(res.error){
      console.error(res.error);
      errEl.textContent=await fnError(res.error,'Could not delete your account. Please email support@playbookbp.com.');
      btn.innerHTML='Permanently delete everything'; btn.disabled=false; return;
    }
    // Sign out locally too — the token is dead server-side, but leaving it in storage
    // would show a stale, half-loaded app until the next reload.
    // The cascade on guardians already removed the push row; this is here for the
    // browser-side unsubscribe, so a deleted account leaves no live delivery channel.
    await releasePushOnThisDevice();
    // Nor does anything of theirs stay on this phone: photos, games and ticks still waiting to be sent, which nobody will
    // ever sign in to send, and a child's profile held for them or still being filled in.
    const who=state.user&&state.user.id;
    if(who) await owForget(op=>op.queued_by===who);
    obClearMyStash(); obReset();
    await ppSignOut();
    state.user=null; state.athletes=[]; state.active=null; state.ref=null;
    bg.remove();
    toast('Your account and all data have been deleted');
    renderAuth('signup');
  };
}

// An invitation nobody has accepted yet can be called back. The row stays and takes a revoked_at: Profile stops listing
// it, public.invite_preview() reports it as revoked, and public.accept_invite() refuses it — so a link already sitting in
// somebody's messages stops working, and the record of who invited whom survives. Access somebody has already accepted
// is a different thing, lives in athlete_access, and is not touched here.
function confirmRevokeInvite(invite){
  const bg=sheet(H`<h3>Revoke this invitation?</h3>
    <p style="color:var(--muted);font-size:14px;margin:8px 0 16px">
      The link and its code stop working straight away, so nobody can still use them to join${invite.scope==='family'?' your household':''}.
      Anyone who has already accepted keeps the access you gave them.</p>
    <button class="btn danger" id="yes" style="margin-bottom:10px">Revoke invitation</button>
    <button class="btn ghost" id="no">Keep it</button>`);
  bg.querySelector('#no').onclick=()=>bg.remove();
  bg.querySelector('#yes').onclick=async(e)=>{
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled=true;
    // Only while it is still live: a second tap, or a co-parent revoking the same invitation a moment earlier, must not
    // move the time it was revoked.
    const { data, error }=await sb.from('athlete_invites').update({ revoked_at:new Date().toISOString() })
      .eq('id',invite.id).is('revoked_at',null).select('id');
    if(error){
      console.error(error); reportError(error,'profile:revokeInvite'); toast('Could not revoke the invitation');
      e.target.innerHTML='Revoke invitation'; e.target.disabled=false; return;
    }
    bg.remove();
    toast((data||[]).length?'Invitation revoked':'That invitation was already revoked');
    renderApp('profile');
  };
}

function confirmRemoveAthleteAccess(grant){
  const athleteId=state.active?.id,userId=state.user?.id;
  if(!athleteId||!userId||state.canEdit===false||grant.athlete_id!==athleteId||grant.guardian_id===userId||grant.role==='owner') return;
  const bg=sheet(H`<h3>Remove ${grant.role==='coach'?'coach':'shared'} access?</h3>
    <p>This ends this person's access to ${esc(state.active.first_name)}. Their approved Story contributions stay in the athlete's story. Previously downloaded files or already loaded media cannot be recalled.</p>
    <p>Access to other athletes is unchanged. A new invitation is needed to reconnect.</p>
    <p class="err" id="accessRemoveError" role="alert"></p>
    <button class="btn danger" id="accessRemoveYes">Remove access</button>
    <button class="btn ghost" id="accessRemoveNo">Keep access</button>`);
  const current=()=>bg.isConnected&&state.active?.id===athleteId&&state.user?.id===userId&&state.canEdit!==false;
  bg.querySelector('#accessRemoveNo').onclick=()=>bg.remove();
  bg.querySelector('#accessRemoveYes').onclick=async()=>{
    if(!current())return bg.remove();
    const button=bg.querySelector('#accessRemoveYes'),errorEl=bg.querySelector('#accessRemoveError');button.disabled=true;errorEl.textContent='';
    try{
      const result=await sb.from('athlete_access').update({revoked_at:new Date().toISOString()})
        .eq('id',grant.id).eq('athlete_id',athleteId).eq('guardian_id',grant.guardian_id).is('revoked_at',null).select('id');
      if(result.error)throw result.error;
      if(state.user?.id!==userId)return;
      if(!result.data?.length)throw Error('Access could not be changed. Reload Profile and try again.');
      // Closed while it was removed, this used to say nothing, whether the access had gone or not.
      const left=!current();
      bg.remove();toast('Access removed');showSaved('profile',left);
    }catch(error){console.error(error);if(state.user?.id===userId)errorEl.textContent='Could not remove access. Reload Profile or check your connection, then retry.';}
    finally{button.disabled=false;}
  };
}

function confirmRemoveSport(row, name){
  const athleteId=row.athlete_id||state.active.id;
  const bg=sheet(H`<h3>Remove ${esc(name)}?</h3>
    <p style="color:var(--muted);font-size:14px;margin:8px 0 16px">
      This takes ${esc(name)} off ${esc(state.active.first_name)}'s weekly plan along with its practice schedule.
      Games, milestones, photos and measurements are all kept.</p>
    <button class="btn danger" id="yes" style="margin-bottom:10px">Remove sport</button>
    <button class="btn ghost" id="no">Keep it</button>`);
  bg.querySelector('#no').onclick=()=>bg.remove();
  bg.querySelector('#yes').onclick=async(e)=>{
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled=true;
    const { error }=await sb.from('athlete_sports').delete().eq('id',row.id);
    if(error){ console.error(error); toast('Could not remove'); e.target.innerHTML='Remove sport'; e.target.disabled=false; return; }
    // never leave the athlete with no primary
    if(row.is_primary){
      const { data }=await sb.from('athlete_sports').select('id').eq('athlete_id',athleteId).order('created_at').limit(1);
      if(data&&data.length) await sb.from('athlete_sports').update({ is_primary:true }).eq('id',data[0].id);
    }
    bg.remove(); toast('Removed'); renderApp('profile');
  };
}

// ---- practice schedule: the week is planned AROUND these days ----
function schedChips(sel,id){
  return `<div class="chipgrid" id="${id}" role="group" aria-label="Practice days" style="grid-template-columns:repeat(4,1fr)">
    ${DAY_LABELS.map((d,i)=>`<button type="button" class="chip ${sel.includes(i)?'on':''}" aria-pressed="${sel.includes(i)}" data-d="${i}">${d}</button>`).join('')}</div>`;
}
// A parent's one change to this week: take a home session off, move it to a rest day, or swap it for another
// like it. applyWeekChange() in js/program.js decides what the plan does with it; this only offers what
// weekChangeOptions() allowed and records the choice. Online only: a change that sat in a queue while the
// week moved on could land against a day that has already passed.
function openWeekChange(ctx){
  const o=ctx&&ctx.changeOptions; if(!o||!ctx.weekStart) return;
  const bg=sheet(H`<h3>Change ${esc(DAY_LABELS[o.day])}</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 14px">One change a week, and rest days stay rest. Take this session off, move it to a rest day later this week, or swap it for another one like it.</p>
    <div class="card app-pad">
      <button class="schedule-choice" data-change-skip="1"><span><b>Take it off this week</b><small>${esc(o.title)} becomes a rest day</small></span><i>›</i></button>
      ${o.moveTo.length?H`<div class="field" style="margin-top:12px"><label>Move it to</label>
        <div class="chipgrid" style="grid-template-columns:repeat(3,1fr)">${o.moveTo.map(j=>H`<button class="chip" data-change-move="${j}">${esc(DAY_LABELS[j])}</button>`).join('')}</div></div>`
        :H`<p class="muted-note" style="margin-top:12px">No rest day later this week can take it without landing the evening before a game.</p>`}
      ${o.swapFor.length?H`<div class="field" style="margin-top:12px"><label>Swap it for</label>
        <div class="chipgrid" style="grid-template-columns:1fr">${o.swapFor.map(t=>H`<button class="chip" data-change-swap="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>`:''}
    </div>
    <div class="err" id="weekChangeErr"></div>`);
  const save=async(btn,change)=>{
    const err=bg.querySelector('#weekChangeErr'); err.textContent='';
    if(!navigator.onLine){ err.textContent='Connect to the internet to change this week.'; return; }
    btn.disabled=true;
    const { error }=await sb.from('week_exceptions').insert({ athlete_id:state.active.id, week_start:ctx.weekStart,
      op:change.op, from_day:o.day, from_title:o.title, to_day:change.to_day==null?null:change.to_day,
      replacement_title:change.replacement_title||null, created_by:state.user.id });
    if(error){
      console.error(error); btn.disabled=false;
      err.textContent=error.code==='23505'?'This week already has a change. Undo that one first.':'Could not save the change.';
      return;
    }
    toast('This week is updated'); weekChanged(ctx,btn);
  };
  bg.querySelector('[data-change-skip]').onclick=e=>save(e.currentTarget,{op:'skip'});
  bg.querySelectorAll('[data-change-move]').forEach(b=>b.onclick=()=>save(b,{op:'move',to_day:+b.dataset.changeMove}));
  bg.querySelectorAll('[data-change-swap]').forEach(b=>b.onclick=()=>save(b,{op:'swap',replacement_title:b.dataset.changeSwap}));
}
async function undoWeekChange(ctx, btn){
  if(!ctx||!ctx.weekStart) return;
  btn.disabled=true;
  const { error }=await sb.from('week_exceptions').delete().eq('athlete_id',state.active.id).eq('week_start',ctx.weekStart);
  if(error){ console.error(error); toast('Could not undo the change'); btn.disabled=false; return; }
  toast('Back to the plan'); weekChanged(ctx, btn);
}

function openPracticeSchedule(sportKey, current, onSaved){
  let picked=[...(current?.practiceDays||[])];
  const gameDay=current?.gameDay;
  const bg=sheet(H`<h3>Practice schedule</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 12px">We plan the week <b>around</b> practice, not on top of it. Change it any time the season does.</p>
    <div class="teach" style="margin-bottom:14px"><div class="ic">🎓</div><div><h4>Why this matters most</h4>
      <p>Stacking home training onto practice days is the main way young athletes get overused. The more the team trains, the less we add — and if the week is already full, we add nothing.</p></div></div>
    <div class="field"><div class="field-label">Practice days</div>${schedChips(picked,'pd')}
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Tap all that apply. None? Leave them all off.</p></div>
    <div class="field"><label for="gd">Usual game day (optional)</label>
      <select id="gd"><option value="">— No regular game day —</option>
        ${DAY_LABELS.map((d,i)=>`<option value="${i}" ${gameDay===i?'selected':''}>${d}</option>`).join('')}
      </select></div>
    <div class="row2">
      <div class="field"><label for="ss">First game (approx.)</label>
        <input id="ss" type="date" value="${esc(current?.seasonStart||'')}"/></div>
      <div class="field"><label for="se">Last game (optional)</label>
        <input id="se" type="date" value="${esc(current?.seasonEnd||'')}"/></div>
    </div>
    <p style="font-size:11.5px;color:var(--muted);margin:-4px 2px 14px">
      Before the first game we treat the week as camp — no game day on the plan. A rough date is fine; change it when you know.</p>
    <div class="err" id="serr"></div>
    <button class="btn" id="save">Save schedule</button>`);
  bg.querySelectorAll('#pd .chip').forEach(c=>c.onclick=()=>{
    const i=+c.dataset.d;
    picked=picked.includes(i)?picked.filter(x=>x!==i):[...picked,i];
    c.classList.toggle('on',picked.includes(i));
    c.setAttribute('aria-pressed',String(picked.includes(i)));
  });
  bg.querySelector('#save').onclick=async(e)=>{
    const errEl=bg.querySelector('#serr'); errEl.textContent='';
    const raw=bg.querySelector('#gd').value;
    const gd=raw===''?null:parseInt(raw,10);
    if(gd!=null&&picked.includes(gd)){ errEl.textContent="That day is already a practice day — pick a different game day."; return; }
    if(picked.length>=6){ errEl.textContent="Six or more practice days doesn't leave room to recover. Double-check that with the coach."; return; }
    const ss=bg.querySelector('#ss').value||null, se=bg.querySelector('#se').value||null;
    if(ss&&se&&se<ss){ errEl.textContent="The last game can't be before the first one."; return; }
    if(gd==null&&ss){ errEl.textContent="Pick a game day too, or clear the season dates."; return; }
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled=true;
    const { error }=await sb.from('athlete_sports')
      .update({ practice_days:picked.sort((a,b)=>a-b), game_day:gd, season_start:ss, season_end:se })
      .eq('athlete_id',state.active.id).eq('sport_key',sportKey);
    if(error){ console.error(error); errEl.textContent='Could not save. '+(error.message||''); e.target.innerHTML='Save schedule'; e.target.disabled=false; return; }
    bg.remove(); toast('Schedule saved 📅');
    if(onSaved) onSaved(); else renderApp('week');
  };
}

function confirmDelete(){
  const a=state.active;
  const bg=sheet(H`<h3>Delete ${esc(a.first_name)}?</h3>
    <p style="color:var(--muted);font-size:14px;margin:8px 0 16px">This permanently removes ${esc(a.first_name)}'s profile, plans, goals, and measurements for everyone with access. This cannot be undone.</p>
    <button class="btn danger" id="yes" style="margin-bottom:10px">Yes, delete permanently</button>
    <button class="btn ghost" id="no">Keep it</button>`);
  bg.querySelector('#no').onclick=()=>bg.remove();
  bg.querySelector('#yes').onclick=async(e)=>{
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>';e.target.disabled=true;
    // Server-side: verifies ownership, deletes the athlete (cascades all rows),
    // AND purges the child's photos/videos from storage so nothing is left behind.
    const { data, error }=await sb.functions.invoke('delete-athlete',{ body:{ athlete_id:a.id } });
    if(error||(data&&data.error)){ toast('Could not delete'); e.target.innerHTML='Yes, delete permanently'; e.target.disabled=false; return; }
    const familyId=a.family_id;
    // The sheet can have been closed while it was deleted, and another child opened since.
    const left=bg.isConnected===false;
    if(!left) bg.remove();
    if(typeof owForget==='function') await owForget(op=>(op.athlete_id||(op.row&&op.row.athlete_id))===a.id);
    // The child is gone whether or not the list can be read again. When it could not be, nothing was said at all and the
    // deleted child stayed on the screen.
    try{ await loadAthletes(); }
    catch(err){ console.error(err); state.athletes=state.athletes.filter(x=>x.id!==a.id); }
    if(state.athletes.length===0){
      state.active=null; toast('Deleted');
      // Keep the household. renderOnboarding() runs the `create` flow, which sets
      // p_new_family=true and mints a SECOND family — orphaning this one along with
      // its members and anyone already invited into it.
      if(familyId){ obReset({ mode:'addChild', familyId }); return obStep(); }
      return renderOnboarding();
    }
    toast('Deleted');
    // Finishing late, this opened the first child over whichever one the parent had gone on to, and what they were
    // filling in by then was saved on the wrong one.
    if(state.active && state.active.id!==a.id) return showSaved('profile', left);
    state.active=state.athletes[0];
    // Account and Your training are the parent's own. Every other section is the deleted child's.
    if(!(left && ['account','adult'].includes(state.shownTab))) renderApp('week');
  };
}

// add another athlete into the household currently being viewed
async function startAddChild(){
  if(PREMIUM_ENABLED && state.athletes.length>=1 && !isPremium()){
    return openPaywall('Free accounts can add one athlete — Premium adds every child after the first.');
  }
  try{ await loadRef(); }catch(err){ console.error(err); toast('Could not load — check your connection'); return; }
  const familyId = state.active?.family_id;
  if(!familyId){ return renderOnboarding(); }
  obReset({ mode:'addChild', familyId });
  obStep();
}

