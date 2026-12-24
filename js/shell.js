// `account` is a route, not a tab — it has no nav button and lives one level under
// Profile. It's in this list so the hash router and the Back button still handle it.
// `adult` is the signed-in parent's own training record, reached from Account and gated by adultTrainingOn().
const APP_TABS=['week','growth','scan','insights','journey','profile','account','activity','adult'];
// Whether this guardian can WRITE for the active athlete. RLS is the real gate —
// private.can_edit_athlete() only passes owner and co_parent — but the UI has to agree,
// or family view is a screen full of controls that silently fail.
//
// The answer is kept for each child and account. It used to be asked for, and waited for, on every tap of a tab, so
// nothing on screen moved until it came. With no connection it fell back to owner, and a grandparent with family view
// was offered controls that could not work. A child already asked about is drawn with the answer in hand while it is
// asked for again, and drawn once more only if the answer has changed.
async function loadRole(){
  const a=state.active, me=state.user;
  if(!a||!me){ useRole({ role:'owner' }); return; }
  const key=a.id+'|'+me.id, kept=state.roles||(state.roles={}), was=kept[key];
  if(was){
    useRole(was);
    readRole(a,me).then(now=>{
      if(!now) return;
      kept[key]=now;
      if(!(state.active && state.user && state.active.id===a.id && state.user.id===me.id)) return;
      useRole(now);
      if(now.role!==was.role) return renderApp(state.shownTab, true);
    }).catch(e=>console.error(e));
    return;
  }
  const now=await readRole(a,me);
  if(now) kept[key]=now;
  useRole(now||{ role:'owner' });                       // fail OPEN in the UI; RLS still refuses
}
// The owner's first name goes with the role, per child and per account. Kept on its own, it named the wrong parent
// after switching to another child or another person signing in on the same phone.
function useRole(r){
  state.role=r.role; state.canEdit=(r.role==='owner'||r.role==='co_parent'); state.ownerName=r.ownerName||null;
}
// What the server says, or null when it could not be asked.
async function readRole(a, me){
  // A guardian can reach an athlete two ways, and the HIGHEST privilege wins — exactly
  // what private.can_edit_athlete() does with an OR. Reading only athlete_access meant
  // an owner who accepted an invite to their OWN child (easy to do while testing) was
  // demoted to family view forever: the DB still allowed their writes, but every
  // control was hidden, which looks identical to the app being broken.
  const [acc, ath] = await Promise.all([
    sb.from('athlete_access').select('role').eq('athlete_id',a.id)
      .eq('guardian_id',me.id).is('revoked_at',null).limit(1),
    sb.from('athletes').select('family_id').eq('id',a.id).maybeSingle(),
  ]);
  if(acc.error||ath.error){ console.error(acc.error||ath.error); return null; }
  let fam=null;
  if(ath.data&&ath.data.family_id){
    const { data:m, error } = await sb.from('family_members').select('role')
      .eq('family_id',ath.data.family_id).eq('guardian_id',me.id).limit(1);
    if(error){ console.error(error); return null; }
    fam = (m&&m[0]) ? m[0].role : null;
  }
  const viaAccess = (acc.data&&acc.data[0]) ? acc.data[0].role : null;
  const RANK={ owner:3, co_parent:2, family_view:1 };
  const best = [viaAccess, fam].filter(Boolean).sort((x,y)=>(RANK[y]||0)-(RANK[x]||0))[0];
  // No row on either side means they got here through the household with no explicit
  // grant — treat as owner, which is what loadAthletes already allowed them to see.
  const r={ role:best||'owner', ownerName:null };
  if(r.role!=='owner' && r.role!=='co_parent'){
    const known=(state.roles||{})[a.id+'|'+me.id];
    r.ownerName=(known&&known.ownerName)||null;            // read once for each child and account
    if(!r.ownerName) try{
      const { data:n } = await sb.rpc('athlete_owner_first_name',{ p_athlete:a.id });
      if(n) r.ownerName=String(n);
    }catch(e){ console.error(e); }
  }
  return r;
}
// First name of whoever owns this athlete, for read-only copy. Falls back to a neutral
// noun rather than an empty string.
function ownerFirstName(){ return (state && state.ownerName) || 'Their parent'; }
// Whether a child profile is open. Your training asks only this, to choose its header; it never reads the child.
function hasActiveAthlete(){ return !!(state && state.active); }

// Keep the URL and the Back button in sync. Without this, Back exits the app
// entirely — badly wrong in an installed PWA. Hash-based because this deploys as
// static files with no rewrites, so /growth would 404 on refresh but #growth won't.
function showAddress(tab, instead){
  const h='#'+tab, here=history.state||{};
  if(location.hash===h) return false;
  // An activity, Account and Your training are opened out of a section and have a ← of their own. Leaving one for the
  // section it was opened from goes back to that section, as the device's own Back does. The section used to be added
  // again after it, so every activity looked at left two presses of Back that did nothing, and Back after Account's ←
  // opened Account again. True when that is what happened.
  if(here.from===tab){ overStep(1+(here.over||0)); return true; }
  const url=location.pathname+location.search+h;
  // The first section takes the place of the entry the app opened on ('#app', js/landing.js), or the first press of Back
  // did nothing. One opened from a sheet or a page takes the place of the entry that added (js/sheets.js), so Back goes
  // to the section before and not to a copy of it.
  const fresh=instead || !location.hash || location.hash==='#app' || here.over;
  const entry=['activity','account','adult'].includes(tab) ? { tab, from:location.hash.slice(1) } : { tab };
  try{ fresh ? history.replaceState(entry,'',url) : history.pushState(entry,'',url); }catch(e){}
  return false;
}
// A coach's view, and the account of somebody with no child here, take the whole page and have none of the tabs. They
// had no address of their own, so Back from a coach's account left the app instead of going back to the athlete.
function wholePage(tab, fromPop, draw){
  if(!fromPop) showAddress(tab);
  state.renderSeq=(state.renderSeq||0)+1; state.shownTab=tab;
  return draw();
}
// Opens the section that shows what was just saved. `left` says the parent did not wait for it. Closing the sheet while
// a clip uploaded, and going on, used to end with the Journey opening by itself over whatever they were doing by then.
// They stay where they are now. If that is the section, or the Week or the Journey, which gather what is saved
// elsewhere, it is drawn again with the change in it, at the same place on the page.
function showSaved(tab, left){
  if(!left) return renderApp(tab);
  const on=state.shownTab;
  if($("#screen") && (on===tab || on==='week' || on==='journey')) return renderApp(on, false, { stay:true });
}
async function renderApp(tab, fromPop, opts){
  if(state.leftSheet){ state.leftSheet=false; return showSaved(tab, true); }    // see sheet(), js/sheets.js
  // Adult Training is the parent's own record, not an athlete's: gated by its own flag and allowlist, and exempt from
  // the coach view, the family-view redirect and the family-view banner below, which are all about a child.
  if(tab==='adult' && adultTrainingOff()) return;
  // With no child profile there is nothing for the child-facing screens to show. Your training still opens; any other
  // route goes back through afterLogin(), which sends the parent to add a child.
  if(!state.active && tab==='account') return wholePage('account', fromPop, screenOrganizationAccount);
  if(!state.active && tab!=='adult'){ try{ return await afterLogin(); }catch(err){ console.error(err); return bootError(err); } }
  document.body.classList.remove('auth'); setAppBg();
  await loadRole();
  // A coach sees a narrower slice of ONE athlete's data than even family_view — no
  // games, journey, photos, or weekly plan (enforced at the RLS layer, not just here).
  // Reusing the normal 7-tab shell for that role would render tabs that quietly come
  // back empty rather than explain why, so this bypasses renderApp()'s shell entirely
  // rather than trying to retrofit every screen to hide itself from a coach.
  if(state.role==='coach' && tab==='account') return wholePage('account', fromPop, screenOrganizationAccount);
  if(state.role==='coach' && tab!=='adult') return wholePage('week', fromPop, renderCoachView);
  // Family view has no Growth or Scan tab: goals, measurements and starting a scan are
  // things a parent DOES, and an empty read-only version of them is just a locked door.
  if(!state.canEdit && (tab==='growth' || tab==='scan' || tab==='insights')) tab='week';
  const back = !fromPop && showAddress(tab);
  // On Back the app puts the page where it belongs (below). The browser's own attempt runs before the screen has been
  // drawn again, so it only ever landed short. This was set as js/init.js loaded, and the public page loads that too:
  // Back from the privacy policy landed at the top of it instead of where the reader had been.
  try{ if('scrollRestoration' in history) history.scrollRestoration='manual'; }catch(e){}
  // Each render is numbered, so one that finishes late can tell it has been overtaken (see the end of this function).
  const seq = state.renderSeq = (state.renderSeq||0)+1;
  const leaving = state.shownTab;
  const movedTab = leaving!==tab; state.shownTab=tab;
  // What somebody arriving at a section is owed once it is drawn: the focus, and their old place in it when they are
  // coming back. A save finishing behind them can draw the section again while it is still loading, and the draw that
  // is overtaken never gets as far as either. So this is kept until a draw of the section does.
  // The same for a page opened over the section (the rosters, the drill library, an athlete's details): closing it is
  // coming back, to where the section was left when it was opened. It was to the top, with the tools an admin or an
  // organizer opens one after another at the foot of Account.
  const over = typeof OVER_PAGE==='number' && OVER_PAGE ? OVER_LEFT[0]||null : null;
  if(movedTab) state.arriving={ back: !!(fromPop || back || leaving==='activity') };
  else if(over) state.arriving={ back:true, used:over.used };
  const arriving = state.arriving;
  // How far the page is scrolled belongs to the section being left. Nothing reset it, so a drill opened from a
  // reference card at the foot of the Week opened part way down its own page, past its title and its steps. A
  // section now opens at its top, and the place in the one being left is kept for coming back to it (below).
  const canScroll = typeof window!=='undefined' && typeof window.scrollTo==='function';
  const scrolls = state.scrollOf = state.scrollOf||{};
  if(movedTab && leaving && canScroll) scrolls[leaving] = over ? over.y : window.scrollY||0;
  else if(over) scrolls[tab] = over.y;
  // A redraw the parent did not ask for (the outbox syncing behind them, js/offline.js) keeps their place. Drawing
  // a section empties the page first, which sends a scrolled page back to its top, so the place is put back once
  // the section is drawn again.
  const stayAt = (opts && opts.stay && !movedTab && canScroll) ? (window.scrollY||0) : 0;
  // Where the keyboard or a screen reader is in the section. Drawing it again throws that control away, and the focus
  // went with it, to the top of the whole page, after every save. A button that is off while it saves has lost it
  // already, so then it is the last one that was used: ticking off a day gives it back to that day's tick. A redraw
  // nobody asked for does not bring the focus here when it was not here before.
  const on=document.activeElement, inside=!!(on && root.contains && root.contains(on)), named=typeof overName==='function';
  const held=inside ? (named && overName(on))||'#screen' : opts && opts.stay ? '' : (named && OVER_LEFT[0] && OVER_LEFT[0].used)||'#screen';
  // The page has one main region and one heading that names the section. Neither existed: a screen reader had
  // no landmark to jump to, and nothing was announced when the section changed.
  const title={ week:'This week', growth:'Growth', scan:'Scan', insights:'Body insights', journey:'Journey',
    profile:'Profile', account:'Account and settings', activity:'Activity', adult:'Your training' }[tab]||'Parent Playbook';
  root.innerHTML = H`
    <h1 class="sr-only" id="screenTitle">${title}</h1>
    ${state.canEdit||tab==='adult'?'':'<div class="roview" role="status"><i>👁</i> Family view · you can look, not change</div>'}
    <main id="screen" tabindex="-1" aria-labelledby="screenTitle"></main>
    <nav class="nav" id="nav">
      <div class="sb-brand" aria-hidden="true"><span class="mk">P</span><b>Parent Playbook</b></div>
      ${navBtn('week','Week','M4 5h16M4 12h16M4 19h10')}
      ${state.canEdit?navBtn('growth','Growth','M4 19V5m0 14l6-6 4 4 6-8'):''}
      ${state.canEdit?navBtn('scan','Scan','M4 8V4H8 M16 4H20V8 M4 16V20H8 M20 16V20H16'):''}
      ${navBtn('journey','Journey','M12 6.5C10 5 7 5 4 6v12c3-1 6-1 8 .5 2-1.5 5-1.5 8-.5V6c-3-1-6-1-8 .5z M12 6.5V19')}
      ${navBtn('profile','Profile','M12 12a4 4 0 100-8 4 4 0 000 8zM4 20a8 8 0 0116 0')}
      <div class="sb-foot" aria-hidden="true">
        <img src="/img/brownpig-logo-ondark.png" alt="" width="112" height="112"/>
        <span>A Brown Pig company</span>
      </div>
    </nav>`;
  if(movedTab && canScroll) window.scrollTo(0,0);
  // No child profile: Your training is the only screen, so the child-facing navigation comes off.
  if(!state.active){ const n=$("#nav"); if(n) n.remove(); }
  // And the page is told the rail is gone. On a wide screen the content kept the rail's 264px margin with nothing
  // in it, so Your training sat off-centre beside an empty strip.
  if(root.classList) root.classList.toggle('no-rail', !state.active);
  bindNav(tab);
  try{
    if(tab==='week'){
      const slow=setTimeout(()=>{ if(seq===state.renderSeq && typeof owSlowWeek==='function') owSlowWeek(); }, 5000);
      try{ await screenWeek(); }finally{ clearTimeout(slow); }
    }
    else if(tab==='growth') await screenGrowth();
    else if(tab==='scan') await screenScan();
    else if(tab==='insights') await screenBodyInsights();
    else if(tab==='journey') await screenJourney();
    else if(tab==='account') await screenAccount();
    else if(tab==='adult') await screenAdult();
    else if(tab==='activity') await screenActivity();
    else await screenProfile();
  }catch(err){ console.error(err); if(seq===state.renderSeq) screenError(tab); }
  const el=$("#screen");
  if(seq!==state.renderSeq){
    // This render was overtaken while it waited on the network, and a newer one has drawn its own screen. If
    // this one then wrote over it (the first element is no longer the one the newer render left there), draw
    // the current section again. Tapping Week and then Journey on a slow connection could otherwise leave the
    // week showing under the Journey tab until the next tap.
    const shown=state.renderShown;
    if(shown && shown.seq===state.renderSeq && el && el.firstElementChild!==shown.first) return renderApp(shown.tab, true, { stay:true });
    return;
  }
  state.renderShown={ seq, tab, first: el ? el.firstElementChild : null };
  state.arriving=null;
  if(stayAt) window.scrollTo(0, stayAt);
  // Coming back, by the browser's Back button or by the page's own ←, returns to where the parent was in
  // this section: closing a drill opened from the foot of the Week lands on the foot of the Week again. A tab
  // tapped in the bar is a fresh start and stays at the top.
  if(arriving && arriving.back && canScroll && scrolls[tab]) window.scrollTo(0, scrolls[tab]);
  // Moving to another section moves keyboard and screen-reader focus to it. Drawing the same one again (after a save,
  // say) gives it back to the control it was on, or to the section when that is gone. Not while a sheet is open over
  // the page: the sheet has it, and gives it back when it closes.
  const lost=!document.activeElement || document.activeElement===document.body;
  const to=arriving ? (arriving.used && root.querySelector(arriving.used))||el : held && lost ? root.querySelector(held)||el : null;
  if(to && typeof to.focus==='function' && !(typeof document.querySelector==='function' && document.querySelector('.modal-bg'))){
    try{ to.focus({ preventScroll:true }); }catch(e){}
  }
}
function screenError(tab){
  const s=$("#screen"); if(!s) return;
  const off = typeof navigator!=='undefined' && navigator.onLine===false;
  const week = tab==='week' && typeof owReadWeek==='function' ? owReadWeek() : null;
  // A game can be logged with no signal: it is kept on the phone and sent later. The way to it was on the Journey,
  // which cannot open without one, so a parent at the field was told to check their connection and offered nothing.
  const canLog = off && tab==='journey' && state.canEdit!==false && typeof openLogGame==='function';
  if(week && state.active && week.athlete_id===state.active.id) s.innerHTML = owCachedWeekHtml(week, off?'offline':'unreachable', 'ppRetry');
  else s.innerHTML = H`<div class="center-screen app-pad" style="min-height:60dvh">
    <div style="font-size:32px" aria-hidden="true">${off?'📡':'😕'}</div>
    <div role="status" style="text-align:center;color:var(--muted);max-width:290px;line-height:1.5">${off
      ? '<b style="display:block;color:var(--ink);font-size:17px;margin-bottom:6px">No connection</b>'+(canLog
        ? 'The Journey opens again when your signal is back. You can still log a game now. It is kept on this phone and sent for you.'
        : 'This screen opens again when your signal is back.')
      : 'Couldn\'t load this screen. Check your connection and retry.'}</div>
    <p id="owBadge" class="ow-queued" hidden></p>
    ${canLog?'<button class="btn amber" id="ppLog" style="max-width:240px">Log a game</button>':''}
    <button class="btn${canLog?' ghost':''}" id="ppRetry" style="max-width:240px">${off?'Try again':'Retry'}</button>
    ${tab==='account'?'<button class="logout-plain" id="ppLogOut">Log out</button>':''}</div>`;
  if(typeof owBadge==='function') owBadge();
  const log=$("#ppLog"); if(log) log.onclick=()=>openLogGame();
  const out=$("#ppLogOut"); if(out) out.onclick=()=>logOutOfApp();   // Account is where it lives, and it did not open
  const r=$("#ppRetry"); if(r) r.onclick=async()=>{
    r.disabled=true;
    await renderApp(tab);
    // When it fails again the same screen comes back at once, and the button looked as if it did nothing.
    if($("#ppRetry")) toast(navigator.onLine===false ? 'Still no connection' : 'Still not loading');
  };
}
function navBtn(id,label,path){ return H`<button data-t="${id}" aria-label="${esc(label)}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>${label}</button>`; }
function bindNav(active){
  if(active==='insights') active='scan';
  // Account & settings sits under Profile, so Profile stays lit while you're in it.
  if(active==='account'||active==='adult') active='profile';
  // The activity screen owns the whole viewport and has its own sticky action, so the
  // bottom nav comes off — two competing action bars is one too many.
  if(active==='activity'){ const n=$("#nav"); if(n) n.remove(); return; }
  // renderApp rebuilds the nav before every call, but the activity route removes it —
  // so this is no longer guaranteed to exist. Fail quietly rather than throwing and
  // taking the whole screen down with it.
  const nav=$("#nav"); if(!nav) return;
  // Named, so a screen reader can tell it from the playbook steps, which are a second nav on most screens.
  if(typeof nav.setAttribute==='function') nav.setAttribute('aria-label','Sections');
  nav.querySelectorAll('button').forEach(b=>{
    const on=b.dataset.t===active;
    b.classList.toggle('on',on);
    b.setAttribute('aria-current',on?'page':'false');
    b.onclick=()=>renderApp(b.dataset.t);
  });
}
// `extra` is pre-escaped HTML dropped in ahead of the switcher — the Week screen puts
// the weeks-in-a-row streak there. Callers own their own escaping.
function topBar(sub, extra){
  const a=state.active; const initials=(a.first_name||'?')[0].toUpperCase();
  const switcher = state.athletes.length>1
    ? `<button class="pill" id="switch">Switch ▾</button>` : '';
  return H`<div class="top">
    <div class="who"><div class="avatar" style="background:${sportGradient(state.activeSportKey||'general')}">${initials}</div>
      <div><h3>${esc(a.first_name)}</h3><span>${esc(sub)}</span></div></div>
    <div style="display:flex;gap:8px;align-items:center">${extra||''}${switcher}
      <button type="button" class="top-acct" id="topAccount" aria-label="Account and settings" title="Account and settings"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg></button></div>
  </div><div id="storyReviewAlert" hidden></div>`;
}
function bindTop(){
  // Log out is on Account & settings (and on the coach and organization account screen), which this opens.
  { const acct=$("#topAccount"); if(acct) acct.onclick=()=>renderApp('account'); }
  const sw=$("#switch"); if(sw) sw.onclick=openSwitch;
  if(typeof refreshStoryReviewAlert==='function') refreshStoryReviewAlert();
  // What is still waiting on this phone, on the two screens that have the line for it: the Week and the Journey.
  if(typeof owBadge==='function') owBadge();
}

// A small, consistent map of how the parent-facing product fits together. The bottom
// navigation names destinations; this names the job each destination does and includes
// Settings, which otherwise sits one level below Profile and was easy to miss.
function playbookPath(active){
  const steps=[
    { route:'week', label:'Plan', detail:'This week' },
    ...(state.canEdit===false ? [] : [{ route:'growth', label:'Growth', detail:'Measure' }]),
    { route:'journey', label:'Journey', detail:'Remember' },
    { route:'account', label:'Settings', detail:'Adjust' },
  ];
  const selected=(active==='scan'||active==='insights')?'growth':(active==='profile'?'account':active);
  return H`<nav class="playbook-path" aria-label="${esc(state.active?.first_name||'Athlete')}'s playbook">
    ${steps.map((s,i)=>H`<button type="button" data-flow="${s.route}" class="${s.route===selected?'on':''}"
      ${s.route===selected?(s.route===active?'aria-current="page"':'aria-current="true"'):''}>
      <i>${i+1}</i><span>${s.label}<small>${s.detail}</small></span>
    </button>`).join('')}
  </nav>`;
}
function bindPlaybookPath(){
  document.querySelectorAll('[data-flow]').forEach(b=>{ b.onclick=()=>renderApp(b.dataset.flow); });
}

// ---- WEEK ----
