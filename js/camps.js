// ===================================================================
//  CAMPS & PROGRAMS — a directory, not a marketplace
// ===================================================================
// No booking, no payment, no per-athlete access grant — every listing points OUT to
// the organization's own signup. The one real safety measure is the review gate: a
// listing is invisible to other families until an admin approves it, the same
// admin_camps-review shape the trainer queue already uses, just without the
// background-check machinery a 1:1 trainer booking needs and a program listing
// doesn't. See TEAM-CONNECT-EXPANSION-PLAN.md, Part A.

// Today as a plain YYYY-MM-DD in LOCAL time. Camp dates are plain dates with no timezone,
// so they have to be compared as strings — building a Date from one and comparing instants
// shifts the day across midnight for anyone west of UTC, which would hide a camp on its own
// opening day.
function campTodayISO(d){
  const t = d || new Date();
  return t.getFullYear()+'-'+String(t.getMonth()+1).padStart(2,'0')+'-'+String(t.getDate()).padStart(2,'0');
}
// A camp is over once its last day has passed. A listing with no dates at all is
// "Dates TBD", not expired, and stays visible.
function campIsOver(c, todayISO){
  const last = (c && (c.end_date || c.start_date)) || null;
  return !!last && last < todayISO;
}
function campWhen(c){
  if(!c.start_date) return 'Dates TBD';
  const s=new Date(c.start_date+'T00:00:00');
  // Without a year, a listing from last June is indistinguishable from one next June.
  const sameYear = c.start_date.slice(0,4) === campTodayISO().slice(0,4);
  const opts = {month:'short',day:'numeric'};
  // The year belongs once, at the end of the range — "Jan 5, 2027 – Jan 9, 2027" says it twice.
  const endOpts = sameYear ? opts : {month:'short',day:'numeric',year:'numeric'};
  if(!c.end_date || c.end_date===c.start_date) return s.toLocaleDateString(undefined,endOpts);
  return s.toLocaleDateString(undefined,opts)+' – '+new Date(c.end_date+'T00:00:00').toLocaleDateString(undefined,endOpts);
}
function campAges(c){
  if(c.age_min==null && c.age_max==null) return 'All ages';
  if(c.age_min!=null && c.age_max!=null) return `Ages ${c.age_min}–${c.age_max}`;
  return c.age_min!=null ? `Ages ${c.age_min}+` : `Up to age ${c.age_max}`;
}
// A sign-up link becomes an href only when it is a web address. Escaping cannot make a javascript: URL safe —
// there is nothing in it to escape — and pending listings, which any signed-in account can send straight to the
// API, are rendered as links on the admin review screen. The database refuses such a link as well
// (20260915120000_camp_listing_validation.sql); this holds wherever a link is rendered, whatever is stored.
function campSignupHref(url){
  return typeof url === 'string' && url.length <= 2048 && /^https?:\/\/\S+$/i.test(url) ? url : null;
}
// The rules public.camps enforces, checked before sending so a parent reads a sentence rather than a
// constraint name. Returns the first problem in form order, or '' when the listing can be submitted.
function campSubmissionProblem(f){
  const age = v => v === '' || (/^\d{1,2}$/.test(v) && Number(v) <= 19);
  if(!f.org) return 'Add the organization\'s name.';
  if(!f.contactName) return 'Add your name.';
  if(f.contactEmail.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.contactEmail)) return 'That email address doesn\'t look right.';
  if(!age(f.ageMin) || !age(f.ageMax)) return 'Ages go from 0 to 19.';
  if(f.ageMin !== '' && f.ageMax !== '' && Number(f.ageMin) > Number(f.ageMax)) return 'The youngest age can\'t be above the oldest.';
  if(!f.location) return 'Add a location.';
  if(f.start && f.end && f.end < f.start) return 'The camp can\'t end before it starts.';
  if(!campSignupHref(f.url)) return 'Add a sign-up link starting with https://';
  return '';
}

let campSport = '';

async function openCamps(){
  logUsageEvent('camps_viewed');
  document.body.classList.remove('auth'); setAppBg();
  root.innerHTML = H`<div class="center-screen"><div class="spinner" role="status" aria-label="Loading"></div><div>Finding camps…</div></div>`;
  // The spinner is this call's mark, as in openMyOrg (js/org.js): once anything else has redrawn the page, stop.
  const spin=root.firstElementChild, here=()=>root.firstElementChild===spin;
  const failed=err=>{ console.error(err); if(here()) adminError(openCamps,'Camps & programs'); };
  try{ await loadRef(); }catch(err){ return failed(err); }
  let camps=[];
  try{
    const { data, error } = await sb.from('camps')
      .select('id,org_name,sport_key,age_min,age_max,location_text,start_date,end_date,description,external_signup_url')
      .eq('status','approved').order('start_date',{ascending:true,nullsFirst:false});
    if(error) throw error; camps=data||[];
  }catch(err){ return failed(err); }
  if(!here()) return;
  const sports=(state.ref&&state.ref.sports)||[];
  // Drop camps that have already finished. The query orders by start_date ascending, so
  // without this the OLDEST listings sat at the top of the screen — a parent opening
  // Camps & programs met last year first, with no year shown to tell them apart, and could
  // follow a dead sign-up link.
  const today = campTodayISO();
  const current = camps.filter(c => !campIsOver(c, today));
  const shown = campSport ? current.filter(c=>c.sport_key===campSport) : current;
  root.innerHTML = H`<div class="app-pad" style="padding-top:26px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <h1 style="font-size:22px">Camps &amp; programs</h1>
      <button class="pill" id="cpDone" data-back="1">Done</button>
    </div>
    <p style="color:var(--muted);font-size:13px;margin:0 0 12px">Sign-up happens with the organization directly — nothing here is booked or paid through Parent Playbook.</p>
    <div class="chipgrid" id="cpsports" role="group" aria-label="Sport" style="margin-bottom:12px">
      <div class="chip ${!campSport?'on':''}" role="button" tabindex="0" data-s="">All</div>
      ${sports.map(s=>`<div class="chip ${campSport===s.key?'on':''}" role="button" tabindex="0" data-s="${s.key}">${esc(s.name)}</div>`).join('')}
    </div>
    ${shown.length ? shown.map(campCard).join('')
      : `<div class="card app-pad"><div class="empty">${campSport?'No listings for this sport yet.':'No approved listings yet — check back soon.'}</div></div>`}
    <div class="navrow" id="cpSubmit" role="button" tabindex="0" style="margin-top:18px">
      <div class="gi">＋</div><div class="gt"><b>Know a camp that should be here?</b>
        <span>List it — reviewed before other families see it.</span></div><i>›</i></div>
  </div>`;
  $("#cpDone").onclick=()=>renderApp('account');
  $("#cpsports").querySelectorAll('.chip').forEach(c=>c.onclick=()=>{ campSport=c.dataset.s; openCamps(); });
  $("#cpSubmit").onclick=openSubmitCamp;
}

function campCard(c){
  const sportName = state.ref?.sports.find(s=>s.key===c.sport_key)?.name || '';
  const href = campSignupHref(c.external_signup_url);
  return H`<div class="card app-pad" style="margin-bottom:10px">
    <div style="display:flex;justify-content:space-between;gap:10px">
      <div style="min-width:0">
        <b style="font-size:16px">${esc(c.org_name)}</b>
        <div style="font-size:12.5px;color:var(--muted);margin-top:4px">
          ${esc([sportName,c.location_text].filter(Boolean).join(' · '))}</div>
        <div style="font-size:12.5px;color:var(--muted);margin-top:2px">${esc(campWhen(c))} · ${esc(campAges(c))}</div>
        ${c.description?H`<p style="font-size:13.5px;margin:8px 0 0">${esc(c.description)}</p>`:''}
      </div>
    </div>
    ${href?H`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer"
       class="btn sm ghost" style="margin-top:10px;display:inline-block;text-decoration:none">Sign up on their site ↗</a>`:''}
  </div>`;
}

// ---------- submit ----------
function openSubmitCamp(){
  const sports=(state.ref&&state.ref.sports)||[];
  const bg = sheet(H`<h3>List a camp or program</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 14px">Reviewed before it's shown to other families —
      usually within a couple of days. Sign-up itself always stays on the organization's own site; this is a
      listing, not a booking.</p>

    <div class="field"><label>Organization name</label><input id="cOrg" maxlength="200" placeholder="e.g. Riverside Football Camp"/></div>
    <div class="field"><label>Your name</label><input id="cContactName" maxlength="120" placeholder="Who to ask about this listing"/></div>
    <div class="field"><label>Contact email</label><input id="cContactEmail" type="email" maxlength="254" placeholder="camp@example.com"/></div>
    <div class="field"><label>Sport</label>
      <select id="cSport"><option value="">Not sport-specific</option>
        ${sports.map(s=>`<option value="${esc(s.key)}">${esc(s.name)}</option>`).join('')}</select></div>
    <div class="row2">
      <div class="field"><label>Youngest age</label><input id="cAgeMin" type="number" min="0" max="19" inputmode="numeric"/></div>
      <div class="field"><label>Oldest age</label><input id="cAgeMax" type="number" min="0" max="19" inputmode="numeric"/></div>
    </div>
    <div class="field"><label>Location</label><input id="cLoc" maxlength="200" placeholder="City, State"/></div>
    <div class="row2">
      <div class="field"><label>Starts</label><input id="cStart" type="date"/></div>
      <div class="field"><label>Ends</label><input id="cEnd" type="date"/></div>
    </div>
    <div class="field"><label>Description</label><textarea id="cDesc" rows="3" maxlength="2000"></textarea></div>
    <div class="field"><label>Sign-up link</label><input id="cUrl" type="url" maxlength="2048" placeholder="https://…"/></div>

    <div class="err" id="cErr"></div>
    <button class="btn amber" id="cSend">Submit for review</button>`);

  bg.querySelector('#cSend').onclick = async e => {
    const val = id => (bg.querySelector(id).value||'').trim();
    const err = bg.querySelector('#cErr'); err.textContent='';
    const f = { org: val('#cOrg'), contactName: val('#cContactName'), contactEmail: val('#cContactEmail'),
      ageMin: val('#cAgeMin'), ageMax: val('#cAgeMax'), location: val('#cLoc'),
      start: val('#cStart'), end: val('#cEnd'), url: val('#cUrl') };
    const problem = campSubmissionProblem(f);
    if(problem) return err.textContent=problem;

    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled=true;
    const { error } = await sb.from('camps').insert({
      org_name: f.org, contact_name: f.contactName, contact_email: f.contactEmail,
      sport_key: val('#cSport')||null,
      age_min: f.ageMin?Number(f.ageMin):null, age_max: f.ageMax?Number(f.ageMax):null,
      location_text: f.location,
      start_date: f.start||null, end_date: f.end||null,
      description: val('#cDesc')||null, external_signup_url: f.url,
      created_by: state.user.id,
    });
    if(error){
      console.error(error);
      err.textContent = 'Could not submit that. ' + (error.message||'');
      e.target.innerHTML='Submit for review'; e.target.disabled=false;
      return;
    }
    logUsageEvent('camp_submitted');
    bg.remove();
    toast('Submitted — we\'ll review it soon');
  };
}

// ---------- admin review ----------
async function openCampsAdminQueue(){
  document.body.classList.remove('auth'); setAppBg();
  root.innerHTML = H`<div class="center-screen"><div class="spinner" role="status" aria-label="Loading"></div><div>Loading…</div></div>`;
  // The spinner is this call's mark, as in openMyOrg (js/org.js): once anything else has redrawn the page, stop.
  const spin=root.firstElementChild, here=()=>root.firstElementChild===spin;
  let rows=[];
  try{
    // This was one read of the oldest 200 listings of any status, so once 200 had ever been submitted a new one never
    // reached the admin. Listings still awaiting review are read on their own, longest waiting first, and the ones
    // already decided follow, newest first, so a decided listing can never push a pending one off the screen.
    const cols='id,org_name,contact_name,contact_email,sport_key,age_min,age_max,location_text,start_date,end_date,description,external_signup_url,status,created_at';
    const [waiting, decided] = await Promise.all([
      sb.from('camps').select(cols).eq('status','pending').order('created_at',{ascending:true}).limit(200),
      sb.from('camps').select(cols).neq('status','pending').order('created_at',{ascending:false}).limit(200),
    ]);
    if(waiting.error) throw waiting.error; if(decided.error) throw decided.error;
    rows=[...(waiting.data||[]), ...(decided.data||[])];
  }catch(err){ console.error(err); if(here()) adminError(openCampsAdminQueue,'Camps & programs review'); return; }
  if(!here()) return;
  const pending = rows.filter(r=>r.status==='pending');
  root.innerHTML = H`<div class="app-pad" style="padding-top:26px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <h1 style="font-size:22px">Camps &amp; programs review</h1>
      <button class="pill" id="ccDone" data-back="1">Done</button>
    </div>
    <p style="color:var(--muted);font-size:13px;margin:0 0 12px">${pending.length} awaiting review · ${rows.length} total</p>
    ${rows.length ? rows.map(campAdminCard).join('') : H`<div class="card app-pad"><div class="empty">Nothing submitted yet.</div></div>`}
  </div>`;
  $("#ccDone").onclick=()=>renderApp('account');
  rows.forEach(c=>{
    const ap=$("#cAppr"+c.id.replace(/[^a-zA-Z0-9]/g,'')), rj=$("#cRej"+c.id.replace(/[^a-zA-Z0-9]/g,''));
    if(ap) ap.onclick=()=>campAdminSet(c.id,'approved');
    if(rj) rj.onclick=()=>campAdminSet(c.id,'rejected');
  });
}
function campAdminCard(c){
  const idc = c.id.replace(/[^a-zA-Z0-9]/g,'');
  const map={ pending:['var(--line)','var(--ink)','Pending'], approved:['#E9F1EF','var(--good)','Approved'],
    rejected:['#FBE9DC','var(--danger)','Rejected'] };
  const [bg,col,txt]=map[c.status]||map.pending;
  const href = campSignupHref(c.external_signup_url);
  return H`<div class="card app-pad" style="margin-bottom:10px">
    <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
      <div style="min-width:0">
        <b style="font-size:15px">${esc(c.org_name)}</b>
        <div style="font-size:12.5px;color:var(--muted);margin-top:3px">${esc(c.location_text)} · ${esc(campWhen(c))} · ${esc(campAges(c))}</div>
        <div style="font-size:12.5px;color:var(--muted);margin-top:2px">Contact: ${esc(c.contact_name)} · ${esc(c.contact_email)}</div>
        ${c.description?H`<p style="font-size:13px;margin:6px 0 0">${esc(c.description)}</p>`:''}
        ${href?H`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" style="font-size:12.5px">${esc(href)}</a>`
          :H`<div style="font-size:12.5px;color:var(--danger);margin-top:2px;overflow-wrap:anywhere">Sign-up link is not a web address: ${esc(c.external_signup_url)}</div>`}
      </div>
      <span class="pill" style="background:${bg};color:${col};flex:none">${txt}</span>
    </div>
    ${c.status==='pending'?H`<div class="row2" style="margin-top:12px">
        <button class="btn danger ghost" id="cRej${idc}">Reject</button>
        <button class="btn" id="cAppr${idc}">Approve</button>
      </div>`:''}
  </div>`;
}
async function campAdminSet(id,status){
  const page=root.firstElementChild;
  // An update that row-level security filters down to no rows comes back with no error, and this toasted "Approved"
  // over a listing that had not changed. .select('id') makes the reply list the rows that changed, so none is a failure.
  const { data, error } = await sb.from('camps')
    .update({ status, reviewed_by: state.user.id, reviewed_at: new Date().toISOString() }).eq('id',id).select('id');
  if(error || !(data||[]).length){ console.error(error||'No listing was changed.'); toast('Could not update that'); return; }
  toast(status==='approved'?'Approved':'Rejected');
  if(root.firstElementChild===page) openCampsAdminQueue();   // unless they have gone back meanwhile
}
