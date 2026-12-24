async function afterLogin(){
  // Reference data (sports, positions, METRICS) is needed by every screen, not just
  // onboarding — without it the app shows raw keys, loses `lower_is_better` so trend
  // arrows point the wrong way, and "Record a measurement" renders an empty picker
  // and throws on save. Load it on every entry into the app, not just first-run.
  await Promise.all([ loadAthletes(), loadRef(), loadPremium(), loadAdultTrainingAccess() ]);
  if(state.athletes.length===0){
    // Coaches managing rosters need an account, not a child profile.
    if(location.hash==='#account' || /[?&]account=1(?:&|$)/.test(location.search||'')) return renderApp('account');
    // Account-last onboarding: the profile was built before the account existed and
    // stashed on this device. A session now exists, so finish the job silently — the
    // parent should land on the week they were already shown, not fill it in twice.
    const pending = pendingProfileForThisAccount();
    if(pending){
      document.body.classList.remove('auth'); setAppBg();
      root.innerHTML = H`<div class="center-screen"><span class="spinner" role="status" aria-label="Loading"></span><div>Building ${esc(pending.athlete.first)}'s playbook…</div></div>`;
      const familyId = await myFamilyId();
      obReset({ ...pending, mode: familyId?'addChild':'create', familyId: familyId||null });
      return finishOnboarding();
    }
    // A parent keeping only their own training has no child to open the app on. A link to #adult, or a return there
    // after signing in, opens Your training instead of child setup. Without Adult Training nothing here changes.
    if((location.hash||'')==='#adult' && adultTrainingOn()) return renderApp('adult');
    if(await hasOwnedRoster()) return renderApp('account');
    // No athletes doesn't mean no household. renderOnboarding() runs the `create` flow,
    // which mints a SECOND family and orphans the first along with its members and any
    // pending invites. If they already belong to one, add the child into it instead.
    const familyId = await myFamilyId();
    if(familyId){ document.body.classList.remove('auth'); setAppBg(); obReset({ mode:'addChild', familyId }); return obStep(); }
    // Someone who was invited to help and then had access revoked has no family and no
    // athletes — identical to a brand-new signup. Shoving them into "create your child's
    // profile" is wrong; tell them what happened and let them choose.
    if(await hadSharedAccess()) return renderNoAccess();
    return renderOnboarding();
  }
  state.active = state.active || state.athletes[0];
  // honour a deep link (#growth) on refresh; anything else — including leftover
  // Supabase token fragments — falls back to the week
  const tab=(location.hash||'').slice(1);
  const drawn=renderApp(APP_TABS.includes(tab)?tab:'week');
  // Anything saved with no signal is sent now. It waits for the first screen, so a Week that was read before the
  // ticks arrived is redrawn with them (owSync redraws the Week only when the Week is what is showing).
  if(typeof owSync==='function') Promise.resolve(drawn).then(()=>owSync(), ()=>owSync()).catch(()=>{});
  // If the last page life ended mid-scan, say so. Without this the parent is silently
  // dumped back on a settings screen with four photos taken and nothing to show for it,
  // which reads as the feature being broken rather than the OS reclaiming memory.
  if(typeof bodyScanWasInterrupted === 'function' && bodyScanWasInterrupted()){
    setTimeout(bsInterruptedNotice, 400);   // after the screen has painted
  }
  if(typeof jumpScanWasInterrupted === 'function' && jumpScanWasInterrupted()){
    setTimeout(jmpInterruptedNotice, 400);
  }
  if(typeof speedScanWasInterrupted === 'function' && speedScanWasInterrupted()){
    setTimeout(spdInterruptedNotice, 400);
  }
  offerPendingProfile();
  return drawn;   // boot() waits for the first screen, not only for the list of children (see bootSlow, js/init.js)
}

// A profile built before signing in is held on this device (onboarding.js), and a phone or laptop can be
// shared. It is finished only for the account whose email it was saved with. Until 2026-12-23 it was replayed
// for whichever account with no child signed in next on this browser within seven days: that account got
// someone else's child, with the consent boxes the other person ticked recorded as its own. Anyone else's is
// left where it is and never shown. The person it belongs to was told it is "held on this device until you
// confirm", and their partner signing in while they wait for the email must not lose it. It goes after seven
// days (OB_STASH_TTL). One with no email on it can never be matched to anybody, so that one goes now.
function pendingProfileForThisAccount(){
  const pending = (typeof obReadStash==='function') ? obReadStash() : null;
  if(!pending) return null;
  const saved = String(pending.email||'').trim().toLowerCase();
  const mine = String((state.user&&state.user.email)||'').trim().toLowerCase();
  if(saved && mine && saved===mine) return pending;
  if(!saved && typeof obClearStash==='function') obClearStash();
  return null;
}
// The same profile, for an account that already has a child. This is the parent who built a second child's
// profile from the public page, was told "you already have an account" and logged in: the profile used to be
// dropped without a word, because only an account with no child replayed it. They are asked, not signed up to
// it: the same child may have been entered again on another device since, and adding it unasked would make
// a duplicate.
function offerPendingProfile(){
  const pending = pendingProfileForThisAccount();
  if(!pending || typeof sheet!=='function') return;
  const first = String(pending.athlete.first||'').trim(), bd = String(pending.athlete.bd||'');
  const already = (state.athletes||[]).some(a=>String(a.first_name||'').trim().toLowerCase()===first.toLowerCase()
    && String(a.birthdate||'')===bd);
  if(already){ obClearStash(); return; }
  const nm = esc(first);
  const bg = sheet(H`<h3>Finish ${nm}'s profile?</h3>
    <p style="color:var(--muted);font-size:13.5px;margin:6px 0 16px;line-height:1.5">You started a profile for ${nm} on this
      device before you logged in. Add ${nm} to your account, or discard what you entered.</p>
    <button class="btn" id="pendingAdd">Add ${nm}</button>
    <button class="btn ghost" id="pendingDiscard" style="margin-top:10px">Discard it</button>`);
  bg.querySelector('#pendingDiscard').onclick=()=>{ obClearStash(); bg.remove(); };
  bg.querySelector('#pendingAdd').onclick=async()=>{
    let familyId;
    try{ familyId = await myFamilyId(); }
    catch(e){ toast('That did not load. Check your connection and try again.'); return; }
    if(bg.isConnected===false) return;        // closed again first. It is offered the next time the app opens
    bg.remove();
    obReset({ ...pending, mode: familyId?'addChild':'create', familyId: familyId||null });
    return finishOnboarding();
  };
}

// The household this user already belongs to, if any. `fm_select` exposes every member
// of a family you're in, so scope to your OWN row. Both family roles (owner, co_parent)
// satisfy private.is_family_editor, so either can add a child — prefer owner.
async function myFamilyId(){
  const { data, error } = await sb.from('family_members')
    .select('family_id,role,created_at').eq('guardian_id', state.user.id).order('created_at');
  // A lookup that failed is not "no household". Taken for that, a dropped connection sent a parent who has one into
  // setting up a second, which leaves the first one's members and invitations behind.
  if(error){ console.error(error); throw error; }
  if(!data || !data.length) return null;
  return (data.find(m=>m.role==='owner') || data[0]).family_id;
}

async function hasOwnedRoster(){
  const {data,error}=await sb.from('teams').select('id').eq('created_by',state.user.id).limit(1);
  if(error) throw error;
  return !!(data&&data.length);
}

// Were they ever granted access to someone else's athlete? Distinguishes a revoked
// co-parent/grandparent from a genuinely new signup.
async function hadSharedAccess(){
  const { data, error } = await sb.from('athlete_access')
    .select('athlete_id').eq('guardian_id', state.user.id).limit(1);
  if(error){ console.error(error); throw error; }   // not "never had any", for the same reason as myFamilyId()
  return !!(data && data.length);
}

function renderNoAccess(){
  document.body.classList.remove('auth'); setAppBg();
  root.innerHTML = H`<div class="app-pad" style="padding-top:64px;text-align:center">
    <div class="avatar" style="width:56px;height:56px;border-radius:16px;font-size:24px;margin:0 auto 16px;background:var(--amber)">🔒</div>
    <h2 style="font-size:22px">No athletes shared with you</h2>
    <p style="color:var(--muted);margin:10px auto 0;max-width:320px;line-height:1.5">
      The access you had has been removed, or the invite was revoked. Ask whoever invited you
      for a fresh link — or start your own household if you'd like to track your own athlete.</p>
    <div style="max-width:300px;margin:26px auto 0;display:grid;gap:10px">
      <button class="btn" id="naNew">Start my own household</button>
      ${adultTrainingOn()?'<button class="btn ghost" id="naAdult">Go to your training</button>':''}
      <button class="btn ghost" id="naOut">Log out</button>
    </div>
  </div>`;
  $("#naNew").onclick=renderOnboarding;
  { const b=$("#naAdult"); if(b) b.onclick=()=>renderApp('adult'); }
  $("#naOut").onclick=logOutOfApp;
}

// From Your training with no child profile yet: set one up, inside the household the parent already belongs to if
// there is one. The questions get an entry of their own with no section in its address, so finishing setup lands on the
// child's week, and Back from the first question comes back here.
async function startChildSetup(){
  let familyId;
  try{ familyId = await myFamilyId(); }
  catch(e){ toast('That did not load. Check your connection and try again.'); return; }
  try{
    const params=new URLSearchParams(location.search);
    params.delete('account'); params.delete('login');
    const query=params.toString();
    history.pushState(null,'',location.pathname+(query?'?'+query:''));
  }catch(e){}
  if(familyId){ document.body.classList.remove('auth'); setAppBg(); obReset({ mode:'addChild', familyId }); return obStep(); }
  return renderOnboarding();
}
// The one way out of the app, from every screen that offers it. This phone's reminders go first, while the sign-in still
// allows it, but with the server out of reach that is not waited on: it was half a minute in which nothing happened.
async function logOutOfApp(){
  await Promise.race([releasePushOnThisDevice(), new Promise(done=>setTimeout(done,3000))]);
  await ppSignOut();
  // The answers of the last sign-up or added child are the last person's too: a child's name and birth date, an email
  // address and the consents ticked for them. "Start free" went on from there for whoever used the phone next.
  obReset();
  state.user=null; state.athletes=[]; state.active=null; state.shownTab=null; renderAuth('login');
}

// The athletes this account is here FOR: children in a household it belongs to, and children it was
// invited to (co-parent, family view, coach). Until the migration 20261223184000 is applied, row-level security also
// returns every child on a roster this account runs, and those are another family's children. Left
// in state.athletes they showed up in the Switch list and opened in the full parent shell as "owner",
// with every save refused by the database, and a coach with no child of their own landed on one at login.
// The two lookups mirror private.can_view_athlete() and the coach grant; the roster screens query the
// roster themselves and do not read state.athletes.
async function loadAthletes(){
  const uid=state.user&&state.user.id;
  const [ath, fam, acc] = await Promise.all([
    sb.from('athletes')
      .select('id,first_name,nickname,birthdate,dominant_hand,family_id,created_at')
      .order('created_at'),
    uid ? sb.from('family_members').select('family_id').eq('guardian_id',uid) : Promise.resolve({ data:null, error:null }),
    uid ? sb.from('athlete_access').select('athlete_id').eq('guardian_id',uid).is('revoked_at',null) : Promise.resolve({ data:null, error:null }),
  ]);
  // Surface load failures instead of faking an empty list (which would misroute to onboarding). The same
  // goes for the two lookups: guessing here would either hide a parent's own child or show someone else's.
  for(const r of [ath, fam, acc]) if(r.error){ console.error(r.error); throw r.error; }
  const rows=ath.data||[];
  if(!uid){ state.athletes = rows; return; }
  const families=new Set((fam.data||[]).map(r=>r.family_id)), granted=new Set((acc.data||[]).map(r=>r.athlete_id));
  state.athletes = rows.filter(a=>(a.family_id&&families.has(a.family_id))||granted.has(a.id));
}

// ===================================================================
//  AUTH
// ===================================================================
// Where the confirmation email sends them back to. Must carry `?invite=` through:
// bare origin+pathname drops location.search, so a guardian who signs up from an
// invite link comes back tokenless and gets routed into creating a SECOND household
// instead of joining yours.
function authRedirectUrl(){
  const p=[];
  const t=inviteTokenFromUrl();  if(t)  p.push('invite='+encodeURIComponent(t));
  const tm=teamCodeFromUrl();    if(tm) p.push('team='+encodeURIComponent(tm));
  if(location.hash==='#account' || /[?&]account=1(?:&|$)/.test(location.search||'')) p.push('login=1','account=1');
  // Also kept on this device: an email sign-in link built from {{ .SiteURL }} and the token hash
  // (emails/confirm-email.html) does not carry these, and boot() puts them back after verifying it.
  try{ localStorage.setItem('pp_auth_return', JSON.stringify({ q:p.join('&'), at:Date.now() })); }catch(e){}
  // In the iOS / Android app location.origin is capacitor://localhost or https://localhost, which
  // no email client can open. The link must point at the website, where it opens the app.
  const origin = typeof publicOrigin==='function' ? publicOrigin() : location.origin;
  const path = typeof isNativeApp==='function' && isNativeApp() ? '/' : location.pathname;
  return origin+path+(p.length?('?'+p.join('&')):'');
}
function renderAuth(mode='login', prefill=''){
  const organizationEntry = location.hash==='#account' || /[?&]account=1(?:&|$)/.test(location.search||'');
  const invitedEntry = !!inviteTokenFromUrl();
  try{ sessionStorage.removeItem('pp_entry'); }catch(e){}       // a reload comes back to this form (boot, js/init.js)
  document.body.classList.add('auth'); setAppBg();
  root.innerHTML = H`
  <div class="authwrap">
    <div class="authbrand">
      <div class="brandmark">P</div>
      <h1 style="font-size:27px">Parent Playbook</h1>
      <p style="margin:7px 0 0;font-size:14px">Coach your young athlete with confidence.</p>
    </div>
    <div class="glass">
      <h2 style="font-size:20px;margin-bottom:2px">${mode==='signup'?'Create your account':'Welcome back'}</h2>
      <p style="color:var(--muted);font-size:13.5px;margin:0 0 16px">
        ${mode==='signup'?(invitedEntry?'Create your own account to accept the family\'s invitation.':organizationEntry?'Create an account to manage your team or organization. No child profile is required.':'You create the account. Your child gets a profile you own and control.'):'Log in to your dashboard.'}
      </p>
      <form id="authform" novalidate>
        <div class="field"><label for="email">Email</label><input id="email" type="email" autocomplete="email" placeholder="you@email.com" value="${esc(prefill)}"/></div>
        <div class="field"><label for="pw">Password</label><input id="pw" type="password" autocomplete="${mode==='signup'?'new-password':'current-password'}" placeholder="${mode==='signup'?'At least 8 characters':'Your password'}"/></div>
        ${mode==='signup' ? H`<label class="agree-row" for="agree" style="display:flex;align-items:flex-start;gap:9px;margin:14px 0 4px;font-size:13.5px;color:var(--muted);line-height:1.45;cursor:pointer">
          <input id="agree" type="checkbox" style="margin-top:3px;flex:none"/>
          <span>${organizationEntry||invitedEntry?'I agree to the':'I am the parent or legal guardian, and I agree to the'}
            <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>,
            <a href="/terms" target="_blank" rel="noopener">Terms of Service</a>, and
            <a href="/datadeletion" target="_blank" rel="noopener">Data Deletion</a> policy.</span>
        </label>` : ''}
        <div class="err" id="autherr" role="alert"></div>
        <button class="btn" id="go" type="submit">${mode==='signup'?'Create account':'Log in'}</button>
      </form>
      <p class="muted-note">
        ${mode==='signup'
          ? `Already have an account? <a href="#" id="swap">Log in</a>`
          : `New here? <a href="#" id="swap">${organizationEntry||invitedEntry?'Create a free account':"Start your athlete's playbook"}</a>`}
      </p>
      ${mode==='login' ? `<p class="muted-note" style="margin-top:2px"><a href="#" id="forgot">Forgot password?</a></p>` : ''}
      ${invitedEntry ? `<p class="muted-note" style="margin-top:2px"><a href="#" id="toInvite" data-back="1">Back to the invitation</a></p>` : ''}
    </div>
    ${mode==='login' ? `<p class="authlegal">By continuing you accept our
      <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a> and
      <a href="/terms" target="_blank" rel="noopener">Terms</a>.</p>` : ''}
  </div>`;

  // From login, "new here" goes to ONBOARDING, not a signup form — the account comes
  // last now, and a bare email box before they have seen anything converts far worse.
  $("#swap").onclick = e=>{ e.preventDefault();
    if(mode==='login') return organizationEntry||invitedEntry?renderAuth('signup'):renderOnboarding();
    renderAuth('login'); };
  { const f=$("#forgot"); if(f) f.onclick=e=>{ e.preventDefault(); renderForgot($("#email").value.trim()); }; }
  // Who sent it, for which child, and the code to keep handy are all on the invitation, and there was no way back to it.
  { const i=$("#toInvite"); if(i) i.onclick=e=>{ e.preventDefault(); renderRedeem(inviteTokenFromUrl()); }; }
  // A real <form> so Enter submits and password managers recognise the login.
  $("#authform").onsubmit = async (ev)=>{
    ev.preventDefault();
    const email=$("#email").value.trim(), pw=$("#pw").value;
    const errEl=$("#autherr"); errEl.textContent="";
    if(!email||!pw){ errEl.textContent="Enter your email and password."; return; }
    if(!validEmail(email)){ errEl.textContent="That email doesn't look right — check it for typos."; return; }
    if(mode==='signup'&&pw.length<8){ errEl.textContent="Password must be at least 8 characters."; return; }
    if(mode==='signup'){
      const agree=$("#agree");
      if(agree && !agree.checked){ errEl.textContent=organizationEntry||invitedEntry?'Please agree to the Privacy Policy and Terms.':"Please confirm you're the parent or legal guardian and agree to the Privacy Policy and Terms."; return; }
    }
    const btn=$("#go"); const label=btn.textContent; btn.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; btn.disabled=true;
    let entered=false;                       // logged in, and it is the app that is opening now
    try{
      let res;
      if(mode==='signup'){
        res = await sb.auth.signUp({email,password:pw,options:{emailRedirectTo:authRedirectUrl()}});
        if(res.error) throw res.error;
        const u=res.data.user;
        // Supabase returns a user with an EMPTY identities array when the email is
        // already registered (enumeration protection). Send them to log in instead.
        if(u && Array.isArray(u.identities) && u.identities.length===0){
          toast('You already have an account — please log in');
          return renderAuth('login', email);
        }
        logUsageEvent('signup_completed');
        if(!res.data.session){ renderConfirmNotice(email); return; }
      } else {
        try{ localStorage.setItem('pp_last_email',email); }catch(e){}
        res = await sb.auth.signInWithPassword({email,password:pw});
        if(res.error) throw res.error;
      }
      state.user = res.data.user;
      const token=inviteTokenFromUrl();
      // Back to the redeem screen rather than straight into accept. Invites now carry a
      // confirmation code, and this path has no way to know it — accepting blind here
      // would fail the code check and dead-end someone in the second after they created
      // an account. renderRedeem asks for the code and then accepts.
      if(token) return renderRedeem(token);
      entered=true;
      await afterLogin();
    }catch(err){
      // The form is gone once "Building …'s playbook" is up, and what went wrong was written into it: that page stayed for
      // good. It is said on a page of its own, as after a new password.
      if(entered && btn.isConnected===false){ console.error(err); return bootError(err); }
      const msg=err.message||'';
      errEl.textContent = friendlyAuthErr(msg);
      // Don't offer "resend" when the mail server is what failed — there is no account to
      // resend to, and /resend returns 200 for an unknown address, so the button would
      // look like it worked every time.
      const mailBroke=/sending.*email|smtp|mail server/i.test(msg);
      if(!mailBroke && /confirm/i.test(msg)) addResend(email, errEl);
      btn.innerHTML=label; btn.disabled=false;
    }
  };
}
// `type="email"` only validates on native form submission, and even then we submit via
// JS — so typos used to travel to Supabase and bounce back as a raw API string.
function validEmail(e){ return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e); }

// A configuration fault reaches a user as a generic apology, so the exact cause has to be
// recorded here: two of friendlyAuthErr's four call sites never logged the raw error, and
// without this the detail would be lost entirely rather than merely hidden.
function authConfigProblem(raw){
  try{ console.error('auth configuration problem:', raw); }catch(_){}
  try{ if(typeof reportError==='function') reportError(new Error(raw), 'auth:config'); }catch(_){}
}
function friendlyAuthErr(m){
  // MUST come before the "confirm" branch below. Supabase reports a mail-server failure
  // as "Error sending confirmation email", which contains the word "confirm" — so the
  // generic branch used to catch it and tell the parent to check an inbox for a message
  // that was never sent, for an account that was never created (GoTrue rolls the signup
  // back when the email fails). It looked like success. It was a 500.
  if(/sending.*email|smtp|mail server/i.test(m)){
    // A failed signup is rolled back; a failed reset simply didn't send. Say the right one.
    return /recovery|reset/i.test(m)
      ? "We couldn't send your reset email. That's a fault on our side, not yours — please try again in a few minutes, or email support@playbookbp.com."
      : "We couldn't send your confirmation email, so your account wasn't created. That's a fault on our side, not yours — please try again in a few minutes, or email support@playbookbp.com.";
  }
  if(/already registered/i.test(m)) return "That email already has an account. Try logging in.";
  if(/invalid login/i.test(m)) return "Email or password is incorrect.";
  if(/not confirmed|confirm/i.test(m)) return "Please confirm your email first — check your inbox and spam folder.";
  // These two are OUR misconfiguration, not anything the person signing in can act on. They
  // used to hand a parent an instruction that only the operator can carry out, naming our
  // infrastructure vendor to them — and it is the first thing a prospective buyer would see
  // if auth were misconfigured during a demo. Say what is true for them, and keep the
  // actionable detail where the operator will find it.
  if(/provider.*disabled|logins are disabled|redirect/i.test(m)){
    authConfigProblem(m);
    return "Sign-in is temporarily unavailable. That's a fault on our side, not yours — please try again shortly, or email support@playbookbp.com.";
  }
  if(/rate/i.test(m)) return "Too many tries — wait a moment and retry.";
  return m;
}
function addResend(email, errEl){
  const b=document.createElement('button');
  b.className='btn ghost'; b.style.marginTop='8px'; b.textContent='Resend confirmation email';
  b.onclick=async()=>{ b.disabled=true; b.textContent='Sending…';
    try{
      const { error }=await sb.auth.resend({ type:'signup', email, options:{ emailRedirectTo:authRedirectUrl() } });
      toast(error?'Could not resend — try again shortly':'Sent — check your inbox and spam');
    }catch(e){ toast('Could not resend — check your connection and try again'); }
    finally{ b.textContent='Resend confirmation email'; b.disabled=false; } };
  errEl.appendChild(b);
}
// ---- Forgot password: request a reset link ----
function renderForgot(prefill=''){
  document.body.classList.add('auth'); setAppBg();
  root.innerHTML = H`
  <div class="authwrap">
    <div class="authbrand">
      <div class="brandmark">P</div>
      <h1 style="font-size:27px">Parent Playbook</h1>
    </div>
    <div class="glass">
      <h2 style="font-size:20px;margin-bottom:2px">Reset your password</h2>
      <p style="color:var(--muted);font-size:13.5px;margin:0 0 16px">Enter your email and we'll send you a link to set a new password.</p>
      <form id="forgotform" novalidate>
        <div class="field"><label for="email">Email</label><input id="email" type="email" autocomplete="email" placeholder="you@email.com" value="${esc(prefill)}"/></div>
        <div class="err" id="autherr"></div>
        <button class="btn" id="send" type="submit">Send reset link</button>
      </form>
      <p class="muted-note"><a href="#" id="back" data-back="${inviteTokenFromUrl()?2:1}">Back to log in</a></p>
    </div>
  </div>`;
  $("#back").onclick=e=>{ e.preventDefault(); renderAuth('login', $("#email").value.trim()); };
  $("#forgotform").onsubmit=async(ev)=>{
    ev.preventDefault();
    const email=$("#email").value.trim(), errEl=$("#autherr"); errEl.textContent="";
    if(!email){ errEl.textContent="Enter your email."; return; }
    if(!validEmail(email)){ errEl.textContent="That email doesn't look right — check it for typos."; return; }
    const btn=$("#send"); const label=btn.textContent; btn.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; btn.disabled=true;
    const { error }=await sb.auth.resetPasswordForEmail(email,{ redirectTo:(typeof publicOrigin==='function'?publicOrigin():location.origin)+(typeof isNativeApp==='function'&&isNativeApp()?'/':location.pathname) });
    // resetPasswordForEmail returns success whether or not the account exists (no
    // enumeration), so any error here is a real config/rate problem — surface it.
    if(error){ console.error(error); errEl.textContent=friendlyAuthErr(error.message); btn.innerHTML=label; btn.disabled=false; return; }
    root.innerHTML = H`<div class="app-pad" style="padding-top:70px;text-align:center">
      <div class="avatar" style="width:56px;height:56px;border-radius:16px;font-size:24px;margin:0 auto 16px;background:var(--amber)">✉️</div>
      <h2 style="font-size:22px">Check your email</h2>
      <p style="color:var(--muted);margin:10px auto 0;max-width:320px">If an account exists for <b>${esc(email)}</b>, a password reset link is on its way. Open it, set a new password, and you'll be logged in.</p>
      <div style="max-width:300px;margin:26px auto 0"><button class="btn ghost" id="back2" data-back="${inviteTokenFromUrl()?2:1}">Back to log in</button></div>
    </div>`;
    $("#back2").onclick=()=>renderAuth('login', email);
  };
}

// ---- Set a new password (landed here from the reset link) ----
function renderResetPassword(){
  document.body.classList.add('auth'); setAppBg();
  try{ history.replaceState({},'',location.pathname); }catch(e){}
  root.innerHTML = H`
  <div class="authwrap">
    <div class="authbrand">
      <div class="brandmark">P</div>
      <h1 style="font-size:27px">Parent Playbook</h1>
    </div>
    <div class="glass">
      <h2 style="font-size:20px;margin-bottom:2px">Set a new password</h2>
      <p style="color:var(--muted);font-size:13.5px;margin:0 0 16px">Choose a new password for your account.</p>
      <form id="resetform" novalidate>
        <div class="field"><label for="np">New password</label><input id="np" type="password" autocomplete="new-password" placeholder="At least 8 characters"/></div>
        <div class="field"><label for="np2">Confirm password</label><input id="np2" type="password" autocomplete="new-password" placeholder="Re-enter it"/></div>
        <div class="err" id="autherr"></div>
        <button class="btn" id="save" type="submit">Update password</button>
      </form>
    </div>
  </div>`;
  $("#resetform").onsubmit=async(ev)=>{
    ev.preventDefault();
    const p=$("#np").value, p2=$("#np2").value, errEl=$("#autherr"); errEl.textContent="";
    if(p.length<8){ errEl.textContent="Password must be at least 8 characters."; return; }
    if(p!==p2){ errEl.textContent="Passwords don't match."; return; }
    const btn=$("#save"); const label=btn.textContent; btn.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; btn.disabled=true;
    const { data, error }=await sb.auth.updateUser({ password:p });
    if(error){ errEl.textContent=friendlyAuthErr(error.message); btn.innerHTML=label; btn.disabled=false; return; }
    state.user=data.user||state.user;
    toast('Password updated 🔒');
    document.body.classList.remove('auth');
    try{ await afterLogin(); }catch(err){ console.error(err); bootError(err); }   // the form is done with, so not on it
  };
}

function renderConfirmNotice(email){
  root.innerHTML = H`<div class="app-pad" style="padding-top:70px;text-align:center">
    <div class="avatar" style="width:56px;height:56px;border-radius:16px;font-size:24px;margin:0 auto 16px;background:var(--amber)">✓</div>
    <h2 style="font-size:22px">Check your email</h2>
    <p style="color:var(--muted);margin:10px auto 0;max-width:300px">We sent a confirmation link to <b>${esc(email)}</b>. Tap it, then come back and log in.</p>
    <div style="max-width:300px;margin:26px auto 0"><button class="btn ghost" id="back" data-back="${inviteTokenFromUrl()?2:1}">Back to log in</button></div>
  </div>`;
  $("#back").onclick=()=>renderAuth('login');
}

