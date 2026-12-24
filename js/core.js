const SUPABASE_URL = "https://xqvqjkdxykowwpcmyudz.supabase.co";
const SUPABASE_KEY = "sb_publishable_JKSj0ngr9nwq-YmX7yncpg_8xk2i2vJ";
// With no connection a request is tried once. supabase-js repeats a failed read after one, two and four seconds. That
// helps on a weak signal, and on none it only cost time: a tab stood still for seven seconds, then stayed blank for
// seven more, before it could say there was no connection. The library never repeats an error that carries this code.
// What is thrown here is also what people read. The app shows a failed request's own words ("Could not save. …"), and they
// were the browser's: a parent logging a game at a field was told "TypeError: Failed to fetch", and so was anybody who
// tried to log in while the server was down. For the database the library shows the name, a colon and the message; for
// signing in and for files, only the message.
async function ppFetch(input, init){
  try{
    ppNotEnded(init);
    const answer = await fetch(input, init);
    ppNotEnded(init);
    return answer;
  }
  catch(err){
    if(err && err.name==='AbortError') throw err;
    throw navigator.onLine===false
      ? Object.assign(new Error('Check your signal and try again.'), { name:'No connection', code:'ABORT_ERR', cause:err })
      : Object.assign(new Error('We can\'t reach Parent Playbook. Check your connection, or try again in a minute.'), { name:'No answer', cause:err });
  }
}
// Sign-ins that ppSignOut() ended here without the server's answer. supabase-js is still waiting for it, for up to half a
// minute, and when it comes takes whatever sign-in is on the phone by then for the one it asked about: the next person to
// log in was logged out again, or a renewal that arrived late put the last account back. So the sign-in service is not
// asked anything more about one of these, and no answer about it is passed on.
const ppEnded = [];
function ppNotEnded(init){
  if(!ppEnded.length || !init) return;
  const speaks = JSON.stringify([init.headers, init.body]);
  if(ppEnded.some(token=>speaks.includes(token))) throw new Error('This sign-in has ended.');
}
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { global:{ fetch:ppFetch } });

// The sign-in kept on this phone, where supabase-js keeps it, whether or not it is due to be renewed.
function ppSessionKey(){ return 'sb-'+new URL(SUPABASE_URL).hostname.split('.')[0]+'-auth-token'; }
function ppKeptSession(){
  try{
    const kept = JSON.parse(localStorage.getItem(ppSessionKey())||'null');
    return kept && kept.user && kept.refresh_token ? kept : null;
  }catch(e){ return null; }
}
// A sign-in is renewed every hour. With no connection it cannot be, and supabase-js tried for 26 seconds before it
// answered that nobody was signed in. Opening the app at a field the day after using it was a spinner and then a
// log-in form, with the week saved on the phone never shown. With no connection the answer is now the sign-in kept
// here. Nothing can be done with it until there is a connection, and from then on it is renewed the usual way.
if(sb.auth && typeof sb.auth.getSession==='function'){
  const askSession = sb.auth.getSession;
  sb.auth.getSession = function(){
    const kept = navigator.onLine===false ? ppKeptSession() : null;
    return kept ? Promise.resolve({ data:{ session:kept }, error:null }) : askSession.apply(sb.auth, arguments);
  };
}
// Ends the sign-in on this phone, whatever the connection. supabase-js asks the server first, and with no answer it keeps
// the sign-in: the log-in form came up, and whoever opened the app on that phone next was in the account that had just
// been logged out. The server gets three seconds, and then the sign-in is taken off the phone without it.
async function ppSignOut(){
  const kept = ppKeptSession();
  const asked = sb.auth.signOut().catch(error=>({ error }));
  const r = await Promise.race([asked, new Promise(done=>setTimeout(done, navigator.onLine===false ? 0 : 3000))]);
  if(!r || r.error){
    if(r) console.error(r.error);
    // The one it was asked about, and the one it may have been renewed to since.
    for(const s of [kept, ppKeptSession()]) if(s) ppEnded.push(...[s.access_token, s.refresh_token].filter(Boolean));
    try{ localStorage.removeItem(ppSessionKey()); }catch(e){}
  }
  if(typeof owForgetWeek==='function') owForgetWeek();   // the saved week carries a child's first name
}

// ---- feature flags ----
// The trainer marketplace connects adults to other people's children, which needs a real
// screening vendor, FCRA-compliant consent and adverse-action handling, and insurance
// behind it — not just the database gate in B1. Off until that exists.
//
// Flip to true to bring it back: the Browse/Bookings and Become-a-Trainer entry points
// return, and the deep links start working again. The admin review queue and the drill
// library are NOT gated by this — they stay available either way. Nothing is deleted:
// no trainer, booking, or application data is touched by this flag.
const MARKETPLACE_ENABLED = false;
// Hiding the buttons isn't enough — the router made these screens linkable (E1), so a
// bookmark or a shared URL would still open them. Every entry point calls this first.
function marketplaceOff(){
  if(MARKETPLACE_ENABLED) return false;
  toast('Trainer booking isn\'t available yet');
  renderApp('profile');
  return true;
}

// Premium (item 8): billing, the price-point test, and both feature caps are fully
// wired and live-ready in Stripe — same "built but not imposed" posture as the
// marketplace flag above. The difference here is who it affects: flipping this on
// changes what EXISTING free families can already do (a second child, unlimited
// scans) the moment it's true, so it stays off until that's a deliberate call, not
// a side effect of a deploy. Nothing is deleted or blocked while it's false.
const PREMIUM_ENABLED = false;
const PREMIUM_PRICES = { a:499, b:699, c:999 }; // cents/mo — must match the Stripe Price objects
// Same deterministic bucketing the stripe-subscribe Edge Function uses server-side
// (SHA-256 of the guardian id, first byte mod 3), so the price shown here always
// matches what Checkout actually charges — no separate round trip just to display it.
async function premiumBucket(guardianId){
  const enc = new TextEncoder().encode(guardianId);
  const digest = await crypto.subtle.digest('SHA-256', enc);
  const n = new Uint8Array(digest)[0];
  return ['a','b','c'][n % 3];
}
async function loadPremium(){
  if(!PREMIUM_ENABLED || !state.user){ state.premium=false; return; }
  const { data } = await sb.from('subscriptions').select('status,current_period_end').eq('guardian_id',state.user.id).maybeSingle();
  state.premium = !!(data && data.status==='active' && (!data.current_period_end || new Date(data.current_period_end)>new Date()));
}
function isPremium(){ return !!state.premium; }

// Adult Training (a parent's own training record) is built behind two locks and is off for everyone in production.
// This flag would show it to every account. Until then, public.adult_training_access names the test accounts that
// see it, and the database refuses a write from anyone not on that list whatever this flag says. A parent's record is
// theirs alone: no co-parent, family viewer, coach or organization can read it. See js/screen-adult.js.
const ADULT_TRAINING_ENABLED = false;
async function loadAdultTrainingAccess(){
  state.adultTrainingAllowed = false;
  if(!state.user) return;
  // A database without the table answers with an error, which simply means "not allowed".
  const { data, error } = await sb.from('adult_training_access').select('guardian_id').eq('guardian_id',state.user.id).limit(1);
  state.adultTrainingAllowed = !error && !!(data && data.length);
}
function adultTrainingOn(){ return ADULT_TRAINING_ENABLED || !!state.adultTrainingAllowed; }
function adultTrainingOff(){
  if(adultTrainingOn()) return false;
  toast('Adult training isn\'t available yet');
  renderApp('profile');
  return true;
}
const SCAN_FREE_MONTHLY_CAP = 3;
// Approximates "scans this month" as distinct capture days in the last 30 days —
// there's no dedicated attempts log, and a single capture can write several
// measurement rows at once (body scan writes 5 lengths from one session), so
// counting raw rows would overcount. source in ('photo','guided') covers the
// on-device engines (photo = body scan, guided = jump/speed/sprint's video
// flows); 'manual'/'import' entries never counted against the cap.
async function scanCapOk(athleteId){
  athleteId = athleteId || state.active?.id;
  if(!PREMIUM_ENABLED || isPremium() || !athleteId) return true;
  const since=localDay(new Date(Date.now()-30*24*60*60*1000));
  const { data } = await sb.from('measurements').select('measured_on')
    .eq('athlete_id',athleteId).in('source',['photo','guided']).gte('measured_on',since);
  const days=new Set((data||[]).map(r=>r.measured_on));
  if(days.size < SCAN_FREE_MONTHLY_CAP) return true;
  await openPaywall(`Free accounts get ${SCAN_FREE_MONTHLY_CAP} scans a month — Premium removes the limit.`);
  return false;
}
// The paywall itself — shown wherever a free-tier cap is hit. `reason` is one short
// sentence naming what triggered it (e.g. "Free accounts can add one athlete.").
async function openPaywall(reason){
  if(!PREMIUM_ENABLED) return; // caps never fire while the flag is off, but stay defensive
  logUsageEvent('paywall_shown');
  const bucket = await premiumBucket(state.user.id);
  const price = (PREMIUM_PRICES[bucket]/100).toFixed(2);
  const bg = sheet(H`<h3>Parent Playbook Premium</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 14px">${esc(reason||'')}</p>
    <div class="card app-pad">
      <div class="mrow"><span>A second child (and beyond)</span><b>✓</b></div>
      <div class="mrow"><span>Unlimited on-device scans</span><b>✓</b></div>
      <div class="mrow"><span>Advanced growth insights</span><b>✓</b></div>
    </div>
    <p style="font-size:22px;font-weight:700;margin:16px 2px 0">$${price}<span style="font-size:13px;font-weight:500;color:var(--muted)">/month</span></p>
    <div class="err" id="pwErr"></div>
    <button class="btn amber" id="pwGo" style="margin-top:14px">Upgrade</button>
    <button class="btn ghost" id="pwCancel" style="margin-top:8px">Not now</button>`);
  bg.querySelector('#pwCancel').onclick=()=>bg.remove();
  bg.querySelector('#pwGo').onclick=async e=>{
    logUsageEvent('paywall_upgrade_clicked');
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled=true;
    const err=bg.querySelector('#pwErr'); err.textContent='';
    try{
      const { data, error } = await sb.functions.invoke('stripe-subscribe',{ body:(typeof nativeReturnTo==='function'?nativeReturnTo():{}) });
      if(error){ err.textContent=await fnError(error,'Could not start checkout'); e.target.innerHTML='Upgrade'; e.target.disabled=false; return; }
      if(data&&data.url){ if(typeof openCheckoutUrl==='function') openCheckoutUrl(data.url); else location.href=data.url; } else { err.textContent=(data&&data.error)||'Could not start checkout'; e.target.innerHTML='Upgrade'; e.target.disabled=false; }
    }catch(ex){ console.error(ex); err.textContent='Could not start checkout'; e.target.innerHTML='Upgrade'; e.target.disabled=false; }
  };
}

const $ = (s,el=document)=>el.querySelector(s);
const root = $("#root");
const esc = s => (s??"").toString().replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const H = (strings,...v)=>strings.reduce((a,s,i)=>a+s+(v[i]??''),'');
// client-side UUID so inserts don't need RETURNING (INSERT...RETURNING re-checks the
// SELECT policy, which fails on `families` because membership is added by an AFTER trigger)
const uuid = () => (self.crypto && crypto.randomUUID) ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.random()*16|0;return (c==='x'?r:(r&0x3|0x8)).toString(16);});

// A .chip is rendered identically across every screen that uses one — a plain
// <div class="chip" onclick=...> — so rather than touching every bind site
// individually, Enter/Space on a focused chip just re-fires the click already
// wired to it. Chips themselves still need role="button" tabindex="0" in their
// markup for this to matter; that's on the template, not here.
// Only where nothing else has handled the key. A chip that binds its own Enter/Space handler, or one that is a
// real <button> (which the browser clicks by itself), used to be clicked a second time here: a keyboard user
// switched it on and straight back off.
document.addEventListener('keydown', e=>{
  if(e.defaultPrevented) return;
  const t=e.target;
  if((e.key===' '||e.key==='Enter') && t && t.classList && t.classList.contains('chip') && t.tagName!=='BUTTON'){
    e.preventDefault(); t.click();
  }
});
// A .card used as a button (a banner, a tappable summary) needs the same role +
// keyboard handling .navrow already gets — this is that pattern, shared, so a
// card-as-button is never mouse/touch-only.
function clickableCard(el,fn){
  if(!el) return;
  el.setAttribute('role','button'); el.setAttribute('tabindex','0');
  el.onclick=fn;
  el.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); fn(); } };
}
// One toast at a time, on screen long enough to read: 2.6 seconds for a short line and about
// 50ms more per character after the first 40, to a ceiling of 7 seconds. The words are also written
// into a live region that is already in the page, because a screen reader does not reliably announce
// a status element that arrives with its text already in it.
function toast(msg){
  const text=String(msg==null?'':msg);
  document.querySelectorAll('.toast').forEach(old=>old.remove());
  const t=document.createElement('div');t.className='toast';t.setAttribute('aria-hidden','true');
  t.textContent=text;document.body.appendChild(t);
  let live=document.getElementById('ppLive');
  if(!live){
    live=document.createElement('div');live.id='ppLive';live.setAttribute('role','status');live.setAttribute('aria-live','polite');
    live.style.cssText='position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
    document.body.appendChild(live);
  }
  live.textContent='';
  setTimeout(()=>{ live.textContent=text; },60);
  setTimeout(()=>t.remove(),Math.min(7000,2600+Math.max(0,text.length-40)*50));
}

// ---------- icons ----------
// One line-icon family for the tiles in list rows, teaching cards and empty states. They were emoji,
// which draw differently on every phone, ignore the palette, and are read aloud by a screen reader
// ("direct hit", "light bulb") in front of the label they decorate.
const PP_ICON_PATHS={
  target:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".8"/>',
  bulb:'<path d="M9.5 18h5M10.5 21h3M12 3a6 6 0 00-4 10.5c.8.8 1.2 1.6 1.3 2.5h5.4c.1-.9.5-1.7 1.3-2.5A6 6 0 0012 3z"/>',
  book:'<path d="M4 5.5c2.5-1 5.5-1 8 .5 2.5-1.5 5.5-1.5 8-.5v13c-2.5-1-5.5-1-8 .5-2.5-1.5-5.5-1.5-8-.5zM12 6v13"/>',
  chart:'<path d="M4 5v14h16M7.5 15l3.5-4 3 3 5-6"/>',
  ruler:'<path d="M3 17L17 3l4 4L7 21zM7.5 12.5l2 2M10.5 9.5l2 2M13.5 6.5l2 2"/>',
  calendar:'<path d="M5 6h14a1 1 0 011 1v12a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1zM4 10.5h16M8 3.5v4M16 3.5v4"/>',
  user:'<path d="M12 12a4 4 0 100-8 4 4 0 000 8zM4 20a8 8 0 0116 0"/>',
  users:'<path d="M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.2a3.5 3.5 0 010 6.6M18 14.3a6.5 6.5 0 013.5 5.7"/>',
  userplus:'<path d="M10 12a4 4 0 100-8 4 4 0 000 8zM2.5 20a7.5 7.5 0 0112.5-5.5M19 14v6M16 17h6"/>',
  mail:'<path d="M4 6h16a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V7a1 1 0 011-1zM3.5 7.5L12 13l8.5-5.5"/>',
  help:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M6 6l3.5 3.5M14.5 14.5L18 18M18 6l-3.5 3.5M9.5 14.5L6 18"/>',
  lock:'<path d="M7.5 11V8a4.5 4.5 0 019 0v3M6 11h12a1 1 0 011 1v7a1 1 0 01-1 1H6a1 1 0 01-1-1v-7a1 1 0 011-1z"/>',
  key:'<circle cx="8" cy="15.5" r="4"/><path d="M11 12.5L19.5 4M16 7.5l3 3M13.5 10l2 2"/>',
  search:'<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  repeat:'<path d="M17 3l3 3-3 3M4 11V9a3 3 0 013-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 01-3 3H4"/>',
  phone:'<path d="M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2"/>',
  download:'<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14"/>',
  megaphone:'<path d="M4 10v4a1 1 0 001 1h2l6 4V5L7 9H5a1 1 0 00-1 1zM16.5 9a4 4 0 010 6M19 6.5a8 8 0 010 11"/>',
  clipboard:'<path d="M9 4h6a1 1 0 011 1v1.5H8V5a1 1 0 011-1zM8 5.5H6a1 1 0 00-1 1V19a1 1 0 001 1h12a1 1 0 001-1V6.5a1 1 0 00-1-1h-2M9 12h6M9 16h4"/>',
  doc:'<path d="M7 3h7l5 5v12a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1zM14 3v5h5M9 13h6M9 17h6"/>',
  dollar:'<path d="M12 3v18M16.5 8C16 6.3 14.3 5.3 12 5.3c-2.5 0-4.5 1.2-4.5 3.2 0 4.4 9 2.2 9 7.2 0 2-2 3.3-4.5 3.3S7.6 17.8 7 16"/>',
  cap:'<path d="M2.5 9L12 4.5 21.5 9 12 13.5zM6.5 11v5c1.5 1.5 3.4 2.2 5.5 2.2s4-.7 5.5-2.2v-5M21.5 9v6"/>',
  sparkle:'<path d="M12 3l1.9 5.6 5.6 1.9-5.6 1.9L12 18l-1.9-5.6-5.6-1.9 5.6-1.9zM19 16v4M17 18h4"/>',
  check:'<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  info:'<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.5v.3"/>',
  sliders:'<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>',
  star:'<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/>',
  arrowupright:'<path d="M7 17L17 7M9 7h8v8"/>',
  link:'<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  medal:'<circle cx="12" cy="15" r="5"/><path d="M9 10.5L6.5 3h4L12 6.5 13.5 3h4L15 10.5"/>',
  trophy:'<path d="M8 4h8v5a4 4 0 01-8 0zM8 6H5a3 3 0 003 4M16 6h3a3 3 0 01-3 4M12 13v4M8.5 20h7M10 17h4"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  dumbbell:'<path d="M3 10v4M6.5 7v10M17.5 7v10M21 10v4M6.5 12h11"/>',
  shield:'<path d="M12 3l7 3v5.5c0 4.3-2.9 7.6-7 9.5-4.1-1.9-7-5.2-7-9.5V6z"/>',
  tent:'<path d="M3 20L12 5l9 15zM9.5 20L12 15l2.5 5"/>',
  folder:'<path d="M3 7a1 1 0 011-1h5l2 2h9a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1z"/>',
  trash:'<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/>',
  moon:'<path d="M20 14.5A8.5 8.5 0 119.5 4a7 7 0 0010.5 10.5z"/>',
  wifi:'<path d="M3 9.5a13 13 0 0118 0M6 13a8.5 8.5 0 0112 0M9 16.5a4.5 4.5 0 016 0M12 19.8v.2"/>',
  speech:'<path d="M5 5h14a1 1 0 011 1v9a1 1 0 01-1 1h-7l-4.5 4v-4H5a1 1 0 01-1-1V6a1 1 0 011-1z"/>',
  bars:'<path d="M5 20V10M12 20V4M19 20v-7"/>',
  eye:'<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  camera:'<path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
};
function ppIcon(name){
  const p=PP_ICON_PATHS[name]; if(!p) return '';
  return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">'+p+'</svg>';
}
// The glyph each screen's template still writes, and the icon drawn in its place. A glyph that is not
// listed here is left exactly as written, so a new one degrades to what the app did before.
const PP_ICON_FOR={
  '🎯':'target','💡':'bulb','🧠':'bulb','📚':'book','📈':'chart','📊':'bars','📐':'ruler','📏':'ruler','📅':'calendar','🗓':'calendar',
  '👤':'user','🤝':'users','👨‍👩‍👧‍👦':'users','👧':'userplus','✉':'mail','🛟':'help','🔒':'lock','🔑':'key','🔎':'search','🔁':'repeat',
  '📲':'phone','📦':'download','📣':'megaphone','📋':'clipboard','📄':'doc','💵':'dollar','🎓':'cap','✦':'sparkle','✓':'check',
  '⚠':'info','⚙':'sliders','★':'star','⭐':'star','↗':'arrowupright','🔗':'link','🏅':'medal','🏆':'trophy','＋':'plus',
  '🏋':'dumbbell','💪':'dumbbell','🛡':'shield','🏕':'tent','🗂':'folder','🗑':'trash','🌙':'moon','📶':'wifi','🗣':'speech',
  '👁':'eye','📷':'camera','📸':'camera',
};
const PP_ICON_SLOTS='.gi,.teach .ic,.mcard .mi,.scan-ready-icon,.jrn-empty .rows i,.bs-promise .tick,.lg-saved .tick,.roview>i';
function ppIconize(scope){
  if(!scope||!scope.querySelectorAll) return;
  const slots=Array.from(scope.querySelectorAll(PP_ICON_SLOTS));
  if(scope.matches&&scope.matches(PP_ICON_SLOTS)) slots.push(scope);
  for(const el of slots){
    if(el.firstElementChild) continue;
    const name=PP_ICON_FOR[(el.textContent||'').trim().replace(/\uFE0F/g,'')];
    if(name) el.innerHTML=ppIcon(name);
  }
}
// Two things every screen needs and dozens of templates leave out, added once as a screen is drawn. An error
// line is announced when it fills in (role="alert": 66 of 71 had none, so a failed save said nothing to a screen
// reader). A field's label is tied to its control, or to its group of chips, so the box says what it is for.
let ppFieldSeq=0;
function ppEnhance(scope){
  if(!scope||!scope.querySelectorAll) return;
  const errs=Array.from(scope.querySelectorAll('.err:not([role])'));
  if(scope.matches&&scope.matches('.err:not([role])')) errs.push(scope);
  for(const e of errs) e.setAttribute('role','alert');
  for(const label of scope.querySelectorAll('.field>label:not([for]),.field>div>label:not([for])')){
    if(label.querySelector('input,select,textarea')) continue;
    const field=label.parentElement;
    const controls=field.querySelectorAll('input:not([type=hidden]),select,textarea');
    if(controls.length===1){
      const c=controls[0]; if(!c.id) c.id='ppField'+(++ppFieldSeq);
      label.htmlFor=c.id;
    }else if(controls.length===0){
      const group=field.querySelector('.chipgrid');
      if(group && !group.hasAttribute('role')){
        if(!label.id) label.id='ppLabel'+(++ppFieldSeq);
        group.setAttribute('role','group'); group.setAttribute('aria-labelledby',label.id);
      }
    }
  }
  // Which chip of a group is chosen was only a colour. The ones that do something instead are <button>s and are left
  // alone. The watcher below keeps this right as they are tapped.
  const chips=Array.from(scope.querySelectorAll('.chip[role="button"]:not([aria-pressed])'));
  if(scope.matches&&scope.matches('.chip[role="button"]:not([aria-pressed])')) chips.push(scope);
  chips.forEach(ppChosen);
  // The arrow at the end of a row was read out with the row: "single right-pointing angle quotation mark".
  for(const i of scope.querySelectorAll('.navrow>i:not([aria-hidden]),.opens>i:not([aria-hidden])'))
    if((i.textContent||'').trim()==='›') i.setAttribute('aria-hidden','true');
  // A button that shows only a symbol is read out as the symbol: "multiplication sign", "check mark". Where the
  // template gave it a title and no name, the title becomes the name. Templates that can say what the button acts
  // on ("Remove goal: Speed") set aria-label themselves and are left alone.
  const symbols=Array.from(scope.querySelectorAll('button[title]:not([aria-label])'));
  if(scope.matches&&scope.matches('button[title]:not([aria-label])')) symbols.push(scope);
  for(const b of symbols){
    if(b.firstElementChild || /[A-Za-z0-9]/.test(b.textContent||'')) continue;
    b.setAttribute('aria-label', b.getAttribute('title'));
  }
}
function ppChosen(chip){ chip.setAttribute('aria-pressed',String(chip.classList.contains('on'))); }
// Screens are written with innerHTML in dozens of places, so the swap watches the page rather than
// asking every template to call it. The callback runs before the browser paints, so no glyph is seen.
if(typeof MutationObserver==='function' && typeof document!=='undefined' && document.documentElement){
  new MutationObserver(list=>{
    for(const m of list){
      if(m.type==='attributes'){ if(m.target.matches('.chip[aria-pressed]')) ppChosen(m.target); continue; }
      for(const n of m.addedNodes){
        if(n.nodeType===1){ ppIconize(n); ppEnhance(n); }
        else if(n.nodeType===3 && n.parentElement) ppIconize(n.parentElement);
      }
    }
  }).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
}
// ---------- usage telemetry ----------
// Aggregate, first-party, non-identifying: a daily count per feature, never a user, a
// child, or a session. This is NOT the third-party analytics / session recording
// privacy.html promises the product doesn't do — it's a separate, disclosed practice
// (see privacy.html's "Aggregate feature usage" section). Fire-and-forget: a metrics
// call must never be able to break, slow, or be noticed by the screen that triggered
// it, so failures are swallowed silently rather than surfaced or retried.
function logUsageEvent(key){
  try{ sb.rpc('log_usage_event', { p_key: key }).then(()=>{}, ()=>{}); }catch(e){}
}

function ageFrom(bd){ if(!bd) return null;
  // Parse 'YYYY-MM-DD' as a LOCAL date (new Date('YYYY-MM-DD') is UTC midnight,
  // which reads back as the previous day in western timezones → age off by one).
  const p=String(bd).slice(0,10).split('-');
  const d=(p.length===3)?new Date(+p[0],+p[1]-1,+p[2]):new Date(bd);
  const n=new Date();
  let a=n.getFullYear()-d.getFullYear(); if(n.getMonth()<d.getMonth()||(n.getMonth()===d.getMonth()&&n.getDate()<d.getDate()))a--; return a; }

// ---------- app state ----------
const state = { user:null, ref:null, athletes:[], active:null, activeSportKey:null, coach:null, premium:false };
