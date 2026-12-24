// ===================================================================
//  BOOT
// ===================================================================
// An email link that carries its own one-time token: https://playbookbp.com/?token_hash=…&type=…
// (emails/confirm-email.html, emails/reset-password.html). It is verified here instead of by a
// redirect through Supabase, because a redirect never opens the iOS / Android app: the link has to
// point straight at playbookbp.com for the phone to hand it to the app.
const PP_EMAIL_LINK_TYPES = ['email','signup','recovery','invite','magiclink','email_change'];
const PP_EMAIL_LINK = (function(){
  try{
    const p=new URLSearchParams(location.search), token_hash=p.get('token_hash'), type=p.get('type');
    return token_hash && PP_EMAIL_LINK_TYPES.includes(type) ? { token_hash, type } : null;
  }catch(e){ return null; }
})();
// Capture a password-recovery link before Supabase clears the URL hash.
const PP_RECOVERY = (typeof location!=='undefined' && location.hash && location.hash.indexOf('type=recovery')!==-1)
  || !!(PP_EMAIL_LINK && PP_EMAIL_LINK.type==='recovery');

// Verify the one-time token, then take it out of the address so a reload cannot replay it. The
// link is built from the site URL, so an ?invite= or ?team= the signup started from is not in it;
// authRedirectUrl() kept them on this device and they are put back before boot routes on them.
async function ppVerifyEmailLink(link){
  try{
    const p=new URLSearchParams(location.search);
    p.delete('token_hash'); p.delete('type');
    if(!p.has('invite') && !p.has('team')){
      const saved=JSON.parse(localStorage.getItem('pp_auth_return')||'null');
      if(saved && saved.q && Date.now()-saved.at < 30*864e5) new URLSearchParams(saved.q).forEach((v,k)=>{ if(!p.has(k)) p.set(k,v); });
    }
    const q=p.toString();
    history.replaceState(null,'',location.pathname+(q?'?'+q:'')+location.hash);
  }catch(e){}
  // A link signs in whoever's account its token belongs to, and asks for no password. So a link to SOMEONE
  // ELSE'S account, sent to a parent, would quietly put them in that account, and the child they then added
  // would be on a stranger's. Nothing here can tell such a link from a real one. What can be done is to say
  // whose account just opened, and to say outright when the link moved this browser off another account.
  let before=null;
  try{ before=(await sb.auth.getSession()).data.session?.user||null; }catch(e){}
  const { data, error } = await sb.auth.verifyOtp(link);
  if(error){
    console.error(error);
    toast(link.type==='recovery'
      ? 'That reset link has expired or was already used. Request a new one.'
      : 'That link has expired or was already used. Log in, or ask for a new one.');
    return false;
  }
  try{ localStorage.removeItem('pp_auth_return'); }catch(e){}
  // A reset link goes on to the new-password screen instead, which is its own announcement.
  const now=data&&data.user;
  if(link.type!=='recovery' && now && now.email){
    toast(before && before.id!==now.id && before.email
      ? 'Signed in as '+now.email+'. This link switched you from '+before.email+'.'
      : 'Signed in as '+now.email);
  }
  return true;
}

// Everything that runs on load lives here — see ARCHITECTURE.md.
// The service worker registers on every visit, marketing page included: it is what
// makes the install prompt available in the first place.
registerServiceWorker();
if(typeof initNativeShell==='function') initNativeShell();
if(typeof owInit==='function') owInit();

// boot() no longer self-invokes. index.html now paints a marketing landing page
// first, and js/landing.js calls enterApp() — which calls this — when a visitor taps
// a CTA, or immediately for anyone installed, signed in, or on an app link.
// `mode` is 'signup' or 'login': which form a brand-new visitor lands on.
async function boot(mode){
  // "Start free" asks for sign-up, and nothing in the address says so. When the first screen cannot load, the
  // "can't reach us" screen retries by reloading, and the reload used to come back as a log-in form: a new
  // visitor was asked for a password they had never made. So did a reload half way through the questions, which is what
  // a phone does to a page that was left for a while. The ask is kept for this tab until there is an account, or they
  // choose Log in. It is only for the address the questions run at: a link to log in, or to a coach's account, is not
  // answered with them.
  try{
    if(mode==='signup') sessionStorage.setItem('pp_entry','signup');
    else if(mode==='login') sessionStorage.removeItem('pp_entry');
    else if(sessionStorage.getItem('pp_entry')==='signup' && location.hash==='#app' && !/[?&]login=1/.test(location.search)) mode='signup';
  }catch(e){}
  const slow = setTimeout(bootSlow, 5000);
  try{
    let recovery = PP_RECOVERY;
    if(PP_EMAIL_LINK && !(await ppVerifyEmailLink(PP_EMAIL_LINK))) recovery = false;
    const { data:{ session }, error } = await sb.auth.getSession();
    // No answer is not "signed out". When the sign-in service cannot be reached the sign-in is still good, and the
    // log-in form this used to open could not have worked either.
    if(!session && error && error.name==='AuthRetryableFetchError') throw error;
    state.user = session?.user || null;
    if(recovery){ return renderResetPassword(); }
    const token = inviteTokenFromUrl();
    if(token){ return renderRedeem(token); }
    if(!state.user){
      // Account-last: "Start free" drops them straight into onboarding. They build the
      // profile, see a real week, and are only then asked for an email. Log-in still
      // goes to the form, because a returning parent has nothing to build.
      if(mode==='signup') return renderOnboarding();
      return renderAuth('login');
    }
    await afterLogin();
    owBackoffReset();
  }catch(err){ console.error(err); bootError(err); }
  finally{ clearTimeout(slow); }
}
// Nothing after five seconds. An email link or an invitation is on its way to a screen of its own, not to the week.
function bootSlow(){
  if(PP_RECOVERY || PP_EMAIL_LINK || inviteTokenFromUrl()) return;
  if(typeof owSlowWeek==='function') owSlowWeek();
}

// Safety net: if the landing markup is ever absent (a stripped-down deploy, a future
// /app route), nothing would call enterApp and the page would sit on the spinner
// forever. Boot directly in that case.
if(!document.getElementById('landing')){
  handleStripeReturn(); initInstallBanner(); boot();
}

function bootError(err){
  // One message used to cover offline, server-unreachable and signed-out. They need
  // different screens because the person reading them needs to do different things —
  // and for the first one, we may be able to show the week anyway.
  const kind = (typeof owFailureKind==='function') ? owFailureKind(err) : 'unreachable';

  // The saved week was only for a phone that knew it had no connection. One bar of signal, or a server that is down,
  // leaves the parent just as stuck, and they were shown an apology with the week sitting unused on the phone.
  if(kind==='offline' || kind==='unreachable'){
    const cache = (typeof owReadWeek==='function') ? owReadWeek() : null;
    if(cache){ owRenderCachedWeek(cache, kind); if(kind==='unreachable') owWatch(); return; }
  }
  if(kind==='offline'){
    // A saved week that belongs to a DIFFERENT week is not the same as never having saved
    // one. Since the cache became week-scoped, a parent who used the app all last week hits
    // this screen on Monday morning, and telling them nothing was ever saved would be false
    // and would read as the app having lost their week.
    const cacheState = (typeof owWeekCacheState==='function') ? owWeekCacheState() : 'none';
    return cacheState==='stale'
      ? owFailScreen('📡','No connection',
          "You're offline, and the week saved on this device is last week's. Open the app once with a connection and this week will be here too.",
          false)
      : owFailScreen('📡','No connection',
          // A coach's page and an organizer's rosters are never kept on the phone, and this used to promise they would be.
          "You're offline, and there is no saved week on this device to show. The app opens by itself when your signal is back.",
          false);
  }
  if(kind==='signed_out'){
    return owFailScreen('👋','You\'ve been signed out',
      'Your session expired. Log back in — anything you did offline is still queued and will sync.',
      false, 'Log in', ()=>renderAuth('login', (function(){ try{ return localStorage.getItem('pp_last_email')||''; }catch(e){ return ''; } })()));
  }
  return owFailScreen('🛠','We can\'t reach Parent Playbook',
    "This one's on us, not your connection. It usually clears in a minute.", true);
}

// Shared layout. `retry` turns on the backoff countdown — the progress bar IS the
// countdown, not a fake loader that implies work is happening.
function owFailScreen(glyph, title, body, retry, btnLabel, btnFn){
  const signedIn = !!((typeof state!=='undefined' && state.user) || (typeof ppKeptSession==='function' && ppKeptSession()));
  root.innerHTML = H`<div class="app-pad ow-fail">
    <div class="ow-glyph">${glyph}</div>
    <h1>${esc(title)}</h1>
    <p>${esc(body)}</p>
    <p id="owBadge" class="ow-queued" hidden></p>
    ${retry?'<div class="ow-count"><i></i></div><p class="ow-next" id="owNext"></p>':''}
    <div class="ow-acts">
      <button class="btn" id="owGo">${esc(btnLabel||'Try again')}</button>
      ${signedIn?'<button class="btn ghost" id="owOut">Log out</button>':''}
    </div>
    <p class="muted-note">Still stuck? <a href="mailto:support@playbookbp.com" style="color:var(--green-d)">support@playbookbp.com</a></p>
  </div>`;
  if(typeof owBadge==='function') owBadge();
  $("#owGo").onclick = btnFn || (()=>location.reload());
  { const o=$("#owOut"); if(o) o.onclick=logOutOfApp; }
  if(retry) owBackoff();
}

// 2s, 5s, 15s, then stop and leave it to them. Retrying forever on a server error is
// how you turn one outage into a hot loop across every open tab.
//
// Which step comes next is kept for the tab, not in a variable: each retry IS a reload, and a variable starts
// again from zero on every one. So the count never got past the first step, and a server that stayed down was
// reloaded every two seconds for as long as the tab was open, which is the loop described above. A count older
// than two minutes is forgotten, so a tab left on this screen and tried again later starts from the top.
const OW_STEPS=[2000,5000,15000];
const OW_STEP_KEY='pp_ow_step', OW_STEP_TTL=120000;
function owStepRead(){
  try{ const s=JSON.parse(sessionStorage.getItem(OW_STEP_KEY)||'null');
    return s && typeof s.n==='number' && Date.now()-s.at < OW_STEP_TTL ? s.n : 0;
  }catch(e){ return 0; }
}
function owStepWrite(n){ try{ sessionStorage.setItem(OW_STEP_KEY, JSON.stringify({ n, at:Date.now() })); }catch(e){} }
// A load that worked: the next failure, whenever it comes, is a new one.
function owBackoffReset(){ try{ sessionStorage.removeItem(OW_STEP_KEY); }catch(e){} }
function owBackoff(){
  const bar=document.querySelector('.ow-count i'), next=$("#owNext");
  if(!bar) return;
  const step=owStepRead();
  if(step>=OW_STEPS.length){
    if(next) next.textContent='Still not back. Tap Try again when you\'re ready.';
    bar.style.width='100%'; bar.style.transition='none';
    return;
  }
  const ms=OW_STEPS[step];
  owStepWrite(step+1);
  if(next) next.textContent='Retrying in '+Math.round(ms/1000)+'s…';
  bar.style.transition='none'; bar.style.width='0%';
  requestAnimationFrame(()=>{ bar.style.transition='width '+ms+'ms linear'; bar.style.width='100%'; });
  setTimeout(()=>{ if(navigator.onLine) location.reload(); else owBackoff(); }, ms);
}

// The saved week is up because nothing answered, and a phone that thinks it has a connection will not say when that
// changes. The server is asked quietly, three times and again whenever the app is returned to, and the app opens when it
// answers. Reloading to find out would put a spinner over the week each time. The reloads are counted with the ones
// above, so a server that answers this and then fails the app is not reloaded for ever either.
function owWatch(){
  const waits=[5000,15000,45000];
  const ask=async()=>{
    const step=owStepRead();
    if(step>=OW_STEPS.length || !document.getElementById('owRetry')) return;
    let up=false;
    try{ up=(await fetch(SUPABASE_URL+'/auth/v1/health', { headers:{ apikey:SUPABASE_KEY }, cache:'no-store' })).ok; }catch(e){}
    if(up){ owStepWrite(step+1); location.reload(); return; }
    if(waits.length) setTimeout(ask, waits.shift());
  };
  setTimeout(ask, waits.shift());
  document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState==='visible') ask(); });
}

sb.auth.onAuthStateChange((event,session)=>{
  // As the page loads supabase-js says who is signed in. If it could not renew an expired sign-in for want of a
  // connection it says nobody, up to half a minute in, while the sign-in is still kept here. That is not signing out.
  if(event==='INITIAL_SESSION' && !session && ppKeptSession()) return;
  state.user = session?.user || null;
  // The saved week carries a child's first name. It stayed on the phone after its owner logged out.
  if(event==='SIGNED_OUT' && typeof owForgetWeek==='function') owForgetWeek();
  if(event==='PASSWORD_RECOVERY') renderResetPassword(); // backup for the reset-link flow
});

// Back/forward between tabs. `fromPop` stops renderApp pushing the entry back on.
// Where the page is scrolled to afterwards is renderApp's to decide (js/shell.js).
window.addEventListener('popstate',()=>{
  if(overBack()) return;               // something was open over the section (js/sheets.js)
  if(typeof publicPageBack==='function' && publicPageBack()) return;    // to the public page, or in from it (js/landing.js)
  const tab=(location.hash||'').slice(1);
  // Somebody with no child here has two sections, and Back between them changed the address and nothing else.
  if(!state.user || (!state.active && tab!=='account' && tab!=='adult')) return;
  if(APP_TABS.includes(tab)) renderApp(tab,true);
  // The log-in form or the sign-up questions were here. Somebody signed in is past them, and so is their Back.
  else if(!tab || tab==='app') history.back();
});

