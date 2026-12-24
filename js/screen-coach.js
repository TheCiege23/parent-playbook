// ===================================================================
//  COACH VIEW — Team Connect's restricted screen, not a cut-down app shell
// ===================================================================
// A coach never sees renderApp()'s normal 7-tab shell. Not because a tab is hidden —
// because retrofitting Week/Journey/Activity to each notice "I'm being viewed by a
// coach, render nothing" is how a permission boundary quietly grows a hole in it over
// time. This screen shows exactly what a coach-role athlete_access row can actually
// reach: the athlete's core profile, their measurements, and the coach_updates thread
// (RLS enforces the same boundary server-side — see TEAM-CONNECT-EXPANSION-PLAN.md).
//
// Reuses topBar()/bindTop() from shell.js as-is: athlete switcher (for a coach
// connected to more than one athlete) and Log out already work exactly as they do
// everywhere else in the app, with no coach-specific branching needed in either.

const COACH_KIND = {
  general:      { label:'General',      pill:'' },
  workout:      { label:'Workout',      pill:'' },
  nutrition:    { label:'Nutrition',    pill:'' },
  announcement: { label:'Announcement', pill:'ann' },
};

// What one part of Team Connect shows when its read failed, on the coach's screen and on the parent's sheet: a plain
// line and a way to try again, in the muted style of the empty states it stands in for.
function coachLoadFailed(){
  return H`<div class="card app-pad"><div class="empty" role="alert">Could not load. Try again.</div>
    <button class="btn ghost" data-tc-retry style="margin-top:12px">Try again</button></div>`;
}

async function renderCoachView(){
  const a = state.active;
  if(!a){ return screenError('week'); }   // no athlete resolved — same fallback every other screen uses

  const seq = state.renderSeq, left = typeof OVER_LEFT!=='undefined' ? OVER_LEFT[0] : null;     // js/sheets.js
  // A coach has one screen, so what stands at the side of a wide one is the name of the app and nothing to go to.
  root.innerHTML = H`
    <h1 class="sr-only" id="screenTitle">Team Connect</h1>
    <main id="screen" tabindex="-1" aria-labelledby="screenTitle"></main>
    <div class="nav" id="nav" aria-hidden="true">
      <div class="sb-brand"><span class="mk">P</span><b>Parent Playbook</b></div>
      <div class="sb-foot">
        <img src="/img/brownpig-logo-ondark.png" alt="" width="112" height="112"/>
        <span>A Brown Pig company</span>
      </div>
    </div>`;
  if(typeof window.scrollTo==='function') window.scrollTo(0,0);
  await screenCoach();
  // The keyboard and the screen reader go to it, as to any section (renderApp, js/shell.js), and back to the button
  // that was pressed for somebody who comes back from their account.
  if(seq===state.renderSeq) coachFocus(left && left.used);
}
// Not out of a sheet that is over the page, and not away from something the coach is using by now.
function coachFocus(used){
  const on = document.activeElement, el = $("#screen"), to = (used && root.querySelector(used)) || el;
  if(!to || (on && on!==document.body) || (typeof document.querySelector==='function' && document.querySelector('.modal-bg'))) return;
  try{ to.focus({ preventScroll:true }); }catch(e){}
}

// ---------------------------------------------------------------------------
//  PARENT-SIDE VIEW — the read-only feed a guardian sees, opened from Growth.
//  Same table, same RLS, the other direction: a coach writes here, a guardian reads.
// ---------------------------------------------------------------------------
async function openTeamConnect(subject){
  logUsageEvent('team_connect_viewed');
  const a = subject || state.active;
  const bg = sheet(H`<div class="center-screen" style="min-height:24dvh">
    <span class="spinner" role="status" aria-label="Loading"></span><div>Loading…</div></div>`);

  const [updatesRead, accessRead] = await Promise.all([
    sb.from('coach_updates').select('id,sender_id,kind,body,created_at')
      .eq('athlete_id', a.id).order('created_at', { ascending:false }).limit(30),
    sb.from('athlete_access').select('guardian_id').eq('athlete_id', a.id)
      .eq('role','coach').is('revoked_at', null),
  ]);
  // A read that failed used to be taken as an empty one. On a bad connection a parent was told "No updates yet." and
  // offered "Invite a coach or trainer", as if nobody were connected. Each part now says when it could not load.
  for(const read of [updatesRead, accessRead]) if(read.error) console.error(read.error);
  const updates = updatesRead.data, access = accessRead.data;

  const senderName = new Map();
  // A sender whose account was deleted is null (20260916140000) and shows as "A coach"; a null in the lookup would
  // fail it and leave every sender unnamed.
  const ids = Array.from(new Set((updates||[]).map(u=>u.sender_id).filter(Boolean)));
  if(ids.length){
    const { data: gs } = await sb.from('guardians').select('id,display_name').in('id', ids);
    (gs||[]).forEach(g => senderName.set(g.id, (g.display_name||'').trim() || 'A coach'));
  }

  if(bg.isConnected===false) return;   // closed while it loaded, so it does not open by itself
  bg.remove();
  const bg2 = sheet(H`<h3>Team Connect</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 14px">Stats and measurements are shared with any
      coach or trainer you've connected below — never games, journey, or photos. Updates they send show up here.</p>

    ${updatesRead.error ? coachLoadFailed() : (updates||[]).length ? H`<div class="card app-pad">
        ${updates.map(u=>H`<div style="padding:10px 0;border-bottom:1px solid var(--line)">
          <div style="display:flex;justify-content:space-between;gap:10px;align-items:baseline">
            <b style="font-size:13px">${esc(senderName.get(u.sender_id) || 'A coach')}</b>
            <span style="font-size:11.5px;color:var(--muted)">${esc(fmtDate(localDay(new Date(u.created_at))))}</span>
          </div>
          ${u.kind==='announcement'?H`<span class="pill" style="background:var(--amber-pale,#FCEEDA);
            color:var(--amber-ink,#8A5A16);margin:4px 0;display:inline-block">Announcement</span>`
            : u.kind==='nutrition' ? H`<span class="pill" style="margin:4px 0;display:inline-block">Nutrition</span>` : ''}
          <p style="font-size:14px;margin:4px 0 0;white-space:pre-wrap">${esc(u.body)}</p>
          <button class="pill" data-report="${esc(u.id)}" style="background:transparent;color:var(--muted);
            font-size:11.5px;padding:4px 0;margin-top:4px">Report this message</button>
        </div>`).join('')}
      </div>`
      : H`<p class="empty">No updates yet.</p>`}

    <div class="sec-title" style="margin-top:18px">Connected</div>
    ${accessRead.error ? coachLoadFailed() : (access||[]).length
      ? H`<div class="card app-pad"><div class="mrow"><span>Coach / trainer access</span>
          <b>${access.length} connected</b></div>
          <p style="font-size:11.5px;color:var(--muted);margin:8px 2px 0">Manage or revoke from Profile, under
            "Who can see ${esc(a.first_name)}".</p></div>`
      : H`<div class="card app-pad"><div class="navrow" id="tcInvite" role="button" tabindex="0">
          <div class="gi">＋</div><div class="gt"><b>Invite a coach or trainer</b>
            <span>Someone you already work with — access is stats-only and revocable anytime.</span></div><i>›</i></div>
        </div>`}

    <button class="btn ghost" id="tcClose" style="margin-top:16px">Close</button>`);
  bg2.querySelector('#tcClose').onclick = () => bg2.remove();
  bg2.querySelectorAll('[data-tc-retry]').forEach(b => b.onclick = () => { bg2.remove(); openTeamConnect(a); });
  const inv = bg2.querySelector('#tcInvite');
  if(inv) inv.onclick = () => { bg2.remove(); openInvite(); };
  bg2.querySelectorAll('[data-report]').forEach(b => {
    b.onclick = () => openReportUpdate(b.getAttribute('data-report'));
  });
}

// A named report on one specific message — separate from revoking a coach's access
// entirely. A parent can flag something concerning without having to also cut off
// future stats sharing in the same moment, and a report is visible to an admin
// regardless of whether access ever gets revoked afterward.
function openReportUpdate(updateId){
  const bg = sheet(H`<h3>Report this message</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 14px">This goes to our team for review, not to the
      coach. If you're worried about immediate safety, contact local authorities first — this report is reviewed
      by a person, not instantly.</p>
    <div class="field"><label for="repReason">What's concerning about it?</label>
      <textarea id="repReason" rows="3" maxlength="1000"></textarea></div>
    <div class="err" id="repErr" role="alert"></div>
    <p id="repNote" role="status" style="font-size:13.5px;margin:0 0 12px"></p>
    <button class="btn amber" id="repSend">Send report</button>`);
  bg.querySelector('#repSend').onclick = async e => {
    const reason = (bg.querySelector('#repReason').value||'').trim();
    const err = bg.querySelector('#repErr'); err.textContent = '';
    if(!reason){ err.textContent = 'Say a bit about what concerned you.'; return; }
    e.target.innerHTML = '<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled = true;
    const { error } = await sb.from('coach_update_reports').insert({
      update_id: updateId, reported_by: state.user.id, reason,
    });
    if(error && error.code==='23505'){
      // One report per account for each message (coach_update_reports_once_each), so the first one is already with our
      // team. That is an answer, not a failure: it is also what a parent gets when the first try went through and only
      // the reply was lost. What they typed stays in the box, so it can be copied into an email.
      bg.querySelector('#repNote').textContent = 'You already reported this message, and our team has your report. To add something, email support@playbookbp.com.';
      e.target.innerHTML = 'Close'; e.target.disabled = false;
      e.target.onclick = () => bg.remove();
      return;
    }
    if(error){
      console.error(error);
      err.textContent = 'Could not send that. Try again.';
      e.target.innerHTML = 'Send report'; e.target.disabled = false;
      return;
    }
    bg.remove();
    toast('Reported — our team will review it');
  };
}

// The rest of one athlete's measurements, after the first hundred. One body scan writes up to 25 rows, so the single
// read of 100 held about four scans: a stat typed in by hand before them dropped off "Current stats". These pages
// use the same total order as the first one, so they join up. Forty pages of 500 is far more than one child has;
// the bound only stops a reply that never comes back short from being asked for again for ever.
async function coachOlderMeasurements(athleteId){
  const rows = [];
  for(let page=0; page<40; page++){
    const from = 100 + page*500;
    const { data, error } = await sb.from('measurements').select('id,metric_key,value,unit,measured_on,created_at')
      .eq('athlete_id', athleteId).order('measured_on', { ascending:false })
      .order('created_at', { ascending:false }).order('id', { ascending:false }).range(from, from+499);
    if(error) return { data:null, error };
    rows.push(...(data||[]));
    if((data||[]).length < 500) break;
  }
  return { data:rows, error:null };
}

// An update that could not be sent after the coach had gone on to their account. It is in the box again when they come
// back to that athlete, and is not shown to anybody else who signs in here.
let COACH_DRAFT = null;

const coachUpdates = athleteId => sb.from('coach_updates').select('id,sender_id,kind,body,created_at')
  .eq('athlete_id', athleteId).order('created_at', { ascending:false }).limit(30);
async function coachSenders(updates){
  const names = new Map();
  for(const u of updates) if(!names.has(u.sender_id)) names.set(u.sender_id, u.sender_id===state.user.id ? 'You' : null);
  // A deleted sender is null and stays "A parent"; it is never looked up, or the lookup fails for everyone.
  const unresolved = Array.from(names.entries()).filter(([k,v])=>k && v===null).map(([k])=>k);
  if(unresolved.length){
    const { data: gs } = await sb.from('guardians').select('id,display_name').in('id', unresolved);
    (gs||[]).forEach(g => names.set(g.id, (g.display_name||'').trim() || 'A parent'));
  }
  return names;
}
function coachUpdatesHtml(read, names){
  if(read.error) return coachLoadFailed();
  if(!(read.data||[]).length) return H`<p class="empty">No updates sent yet.</p>`;
  return H`<div class="card app-pad">
      ${read.data.map(u=>H`<div style="padding:10px 0;border-bottom:1px solid var(--line)">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:baseline">
          <b style="font-size:13px">${esc(names.get(u.sender_id) || 'A parent')}</b>
          <span style="font-size:11.5px;color:var(--muted)">${esc(fmtDate(localDay(new Date(u.created_at))))}</span>
        </div>
        ${u.kind==='announcement'?H`<span class="pill" style="background:var(--amber-pale,#FCEEDA);
          color:var(--amber-ink,#8A5A16);margin:4px 0;display:inline-block">Announcement</span>`
          : u.kind!=='general' ? H`<span class="pill" style="margin:4px 0;display:inline-block">${esc(COACH_KIND[u.kind]?.label||u.kind)}</span>` : ''}
        <p style="font-size:14px;margin:4px 0 0;white-space:pre-wrap">${esc(u.body)}</p>
      </div>`).join('')}
    </div>`;
}

// The parts of the page that are read, by the id each one is drawn in, and the line under the athlete's name. Null when
// the coach has gone on by then.
async function coachParts(a, isCurrent){
  const [sportsRead, measRead, updatesRead] = await Promise.all([
    sb.from('athlete_sports').select('sport_key,positions,level,is_primary').eq('athlete_id', a.id),
    sb.from('measurements').select('id,metric_key,value,unit,measured_on,created_at')
      .eq('athlete_id', a.id).order('measured_on', { ascending:false })
      .order('created_at', { ascending:false }).order('id', { ascending:false }).limit(100),
    coachUpdates(a.id),
  ]);
  if(!isCurrent()) return null;
  // A read that failed used to be taken as an empty one, so a coach on a bad connection saw "No measurements recorded
  // yet." and "No updates sent yet." for a child who has both. Each part below now says when it could not load.
  for(const read of [sportsRead, measRead, updatesRead]) if(read.error) console.error(read.error);
  const sports = sportsRead.data;
  let measRows = measRead.data||[], measFailed = !!measRead.error;
  if(!measFailed && measRows.length >= 100){
    const older = await coachOlderMeasurements(a.id);
    if(!isCurrent()) return null;
    // Stats built from some of the rows would be the old fault again, so a page that fails fails the whole list.
    if(older.error){ console.error(older.error); measFailed = true; } else measRows = measRows.concat(older.data);
  }

  const primary = (sports||[]).find(s=>s.is_primary) || (sports||[])[0];
  const sportName = state.ref?.sports.find(x=>x.key===primary?.sport_key)?.name || '';
  const age = ageFrom(a.birthdate);
  const sub = [sportName, (primary?.positions||[]).join('/'), primary?.level].filter(Boolean).join(' · ');

  // Newest reading per metric — a coach needs "where things stand," not a full history.
  const latest = {};
  for(const r of (measRows||[])) if(!latest[r.metric_key]) latest[r.metric_key] = r;
  const statRows = Object.values(latest).sort((x,y)=> (x.metric_key<y.metric_key?-1:1));

  const senders = await coachSenders(updatesRead.data||[]);
  if(!isCurrent()) return null;

  return { sub: sub||'Team Connect', html: {
    cuAbout: H`<div class="card app-pad">
        <h3 style="font-size:19px">${esc(a.first_name)}${age!=null?', '+age:''}</h3>
        <p style="font-size:13px;color:var(--muted);margin:3px 0 0">${esc(sub||(sportsRead.error?'':'No sport set'))}</p>
        <p style="font-size:12px;color:var(--muted-soft,var(--muted));margin:10px 0 0">You have Team Connect access —
          stats and measurements only. No games, journey, photos, or weekly plan.</p>
      </div>
      ${sportsRead.error && !measFailed && !updatesRead.error ? coachLoadFailed() : ''}`,
    cuStats: measFailed ? coachLoadFailed() : statRows.length ? H`<div class="card app-pad">
          ${statRows.map(r=>H`<div class="mrow">
            <span>${esc(metricName(r.metric_key))} · ${esc(fmtDate(r.measured_on))}</span>
            <b>${esc(fmtMeasure(r.metric_key, r.value, r.unit))}</b></div>`).join('')}
        </div>`
        : H`<p class="empty">No measurements recorded yet.</p>`,
    cuList: coachUpdatesHtml(updatesRead, senders),
  } };
}

async function screenCoach(){
  const a = state.active;
  // Nothing checked that this athlete was still the one on screen when the reads came back. Switching athlete while
  // one was loading could leave the first child's stats and updates under the second child's name. A call that has
  // been overtaken (another athlete, another account, or the screen redrawn) now stops without painting.
  const host = $("#screen"), actorId = state.user?.id;
  const isCurrent = () => state.active?.id===a.id && state.user?.id===actorId && $("#screen")===host;
  const read = await coachParts(a, isCurrent);
  if(!read) return;

  host.innerHTML = H`
    ${topBar(read.sub, '<span class="pill" style="background:var(--green-pale);color:var(--green-d)">Coach view</span>')}
    <div class="app-pad" style="padding-top:6px">
      <div class="row2" style="margin-bottom:14px">
        <button class="btn sm ghost" id="coachStory">Shared highlights</button>
        <button class="btn sm ghost" id="coachAccount">Account &amp; rosters</button>
      </div>

      <div id="cuAbout">${read.html.cuAbout}</div>

      <div class="sec-title" style="margin-top:18px">Current stats</div>
      <div id="cuStats">${read.html.cuStats}</div>

      <div class="sec-title" style="margin-top:22px">Send an update</div>
      <div class="card app-pad">
        <div class="chipgrid" id="cuKind" role="group" aria-label="Kind of update" style="grid-template-columns:repeat(2,1fr)">
          ${Object.entries(COACH_KIND).map(([k,v],i)=>H`<div class="chip ${i===0?'on':''}" role="button" tabindex="0" data-k="${k}">${esc(v.label)}</div>`).join('')}
        </div>
        <div class="err" id="cuNote" style="display:none;margin-top:10px;color:var(--amber-ink,#8A5A16);
          background:var(--amber-pale,#FCEEDA);border-radius:10px;padding:10px 12px;font-size:12.5px;line-height:1.5">
          This is your personal recommendation, not medical advice — the family should check with a
          pediatrician or dietitian before changing what ${esc(a.first_name)} eats.
        </div>
        <textarea id="cuBody" rows="3" maxlength="4000" aria-label="Your update" placeholder="What's next for ${esc(a.first_name)}…"
          style="width:100%;margin-top:12px;resize:vertical"></textarea>
        <div class="err" id="cuErr"></div>
        <button class="btn amber" id="cuSend" style="margin-top:10px">Send to the family</button>
      </div>

      <div class="sec-title" style="margin-top:22px">Updates</div>
      <div id="cuList">${read.html.cuList}</div>
    </div>`;
  bindTop();
  $('#coachAccount').onclick=()=>renderApp('account');
  $('#coachStory').onclick=openStoryCollaboration;
  // Trying again reads everything afresh, and draws the parts that are read. The form is not one of them: the whole page
  // used to be drawn again, with what had been written by the time the button was pressed and without what came after.
  const bindRetry = () => host.querySelectorAll('[data-tc-retry]').forEach(b => b.onclick = async () => {
    b.innerHTML = '<span class="spinner" role="status" aria-label="Loading"></span>'; b.disabled = true;
    const again = await coachParts(a, isCurrent);
    if(!again) return;
    { const line = host.querySelector('.who span'); if(line) line.textContent = again.sub; }
    for(const [id, html] of Object.entries(again.html)) $('#'+id).innerHTML = html;
    bindRetry(); coachFocus('[data-tc-retry]');
  });

  let kind = 'general';
  const kindBox = $("#cuKind"), note = $("#cuNote");
  const chips = [...kindBox.querySelectorAll('.chip')];
  const pickKind = k => {
    kind = k;
    chips.forEach(x=>x.classList.toggle('on', x.dataset.k===k));
    note.style.display = (k==='nutrition') ? 'block' : 'none';
  };
  chips.forEach(c => c.onclick = () => pickKind(c.dataset.k));
  const draft = COACH_DRAFT;
  if(draft && draft.athleteId===a.id && draft.by===actorId){ COACH_DRAFT = null; $("#cuBody").value = draft.body; pickKind(draft.kind); }
  bindRetry();

  $("#cuSend").onclick = async e => {
    const body = ($("#cuBody").value||'').trim();
    const err = $("#cuErr"); err.textContent = '';
    if(!body){ err.textContent = 'Write something before sending.'; return; }
    const send = e.target, box = $("#cuBody"), sent = kind;
    send.innerHTML = '<span class="spinner" role="status" aria-label="Loading"></span>'; send.disabled = true;
    const { error } = await sb.from('coach_updates').insert({
      athlete_id: a.id, sender_id: state.user.id, kind, body,
    });
    if(error){
      console.error(error);
      // Gone on to their account by now: what they wrote is in the box again when they come back.
      if(!isCurrent()){ COACH_DRAFT = { by: actorId, athleteId: a.id, kind: sent, body }; toast('Your update was not sent. It is still in the box.'); return; }
      err.textContent = 'Could not send that. What you wrote is still here.';
      send.innerHTML = 'Send to the family'; send.disabled = false; coachFocus('#cuSend');
      return;
    }
    logUsageEvent('team_connect_update_sent');
    toast('Sent');
    if(!isCurrent()) return;
    // The page used to be drawn again from its top, with an empty box: the next update, begun while this one was on its
    // way, was gone. Only the list under it is new.
    if((box.value||'').trim()===body){ box.value = ''; pickKind('general'); }
    send.innerHTML = 'Send to the family'; send.disabled = false; coachFocus('#cuSend');
    const read = await coachUpdates(a.id), names = await coachSenders(read.data||[]);
    if(!isCurrent()) return;
    if(read.error) console.error(read.error);
    $("#cuList").innerHTML = coachUpdatesHtml(read, names); bindRetry();
  };
}

// ===================================================================
//  ADMIN — Team Connect safety review
// ===================================================================
// Two independent signals feed one queue: a message the server-side keyword trigger
// flagged on its own (private.flag_coach_update(), see the migration), and a message a
// parent named specifically via "Report this message". Neither implies the other —
// an auto-flag with no report is still worth a human look, and a report on a message
// the trigger didn't catch is exactly why the report path exists at all.
async function openTeamConnectSafety(){
  document.body.classList.remove('auth'); setAppBg();
  root.innerHTML = H`<div class="center-screen"><div class="spinner" role="status" aria-label="Loading"></div><div>Loading…</div></div>`;
  // The spinner is this call's mark, as in openMyOrg (js/org.js): once anything else has redrawn the page, stop.
  const spin=root.firstElementChild, here=()=>root.firstElementChild===spin;

  let flagged = [], reports = [];
  const reportUpdates = {};
  try{
    const [{ data: f, error: fe }, { data: r, error: re }] = await Promise.all([
      sb.from('coach_updates').select('id,athlete_id,sender_id,kind,body,created_at,admin_reviewed')
        .eq('auto_flagged', true).eq('admin_reviewed', false)
        .order('created_at', { ascending:false }).limit(100),
      sb.from('coach_update_reports').select('id,update_id,reported_by,reason,status,created_at')
        .eq('status','open').order('created_at', { ascending:false }).limit(100),
    ]);
    if(fe) throw fe; if(re) throw re;
    flagged = f||[]; reports = r||[];
    // Reports point at coach_updates by id — fetch those bodies too, so a report reads
    // with its actual message content rather than just a reason and an opaque id. A read
    // that failed goes to the retry screen: a report shown without its message would be
    // closed by someone who never saw what it was about.
    const reportUpdateIds = Array.from(new Set(reports.map(r=>r.update_id)));
    if(reportUpdateIds.length){
      const { data: ru, error: rue } = await sb.from('coach_updates')
        .select('id,athlete_id,sender_id,kind,body,created_at').in('id', reportUpdateIds);
      if(rue) throw rue;
      (ru||[]).forEach(u => reportUpdates[u.id] = u);
    }
  }catch(err){ console.error(err); if(here()) adminError(openTeamConnectSafety,'Team Connect safety'); return; }

  // An administrator cannot read another household's children or accounts. This function gives the child's first name
  // and the sender's name for the messages in this queue, and nothing else about either. A card is still worth
  // reviewing without them, so a failure here leaves the names out rather than closing the queue.
  const queued = Array.from(new Set([...flagged.map(u=>u.id), ...Object.keys(reportUpdates)]));
  const names = {};
  if(queued.length){
    const { data, error } = await sb.rpc('coach_update_review_names', { update_ids: queued });
    if(error) console.error(error);
    (data||[]).forEach(n => names[n.update_id] = n);
  }
  if(!here()) return;
  const athleteName = u => names[u.id]?.athlete_name || 'Unknown athlete';
  const senderName = u => u.sender_id===null ? 'a deleted account' : (names[u.id]?.sender_name||'').trim() || 'Unknown sender';

  const flaggedCards = flagged.map(u => H`<div class="card app-pad" style="margin-bottom:10px">
    <div style="display:flex;justify-content:space-between;gap:10px"><b style="font-size:13px">Auto-flagged</b>
      <span style="font-size:11.5px;color:var(--muted)">${esc(fmtDate(localDay(new Date(u.created_at))))}</span></div>
    <p style="font-size:12.5px;color:var(--muted);margin:4px 0">${esc(athleteName(u))} · from ${esc(senderName(u))}</p>
    <p style="font-size:14px;margin:6px 0;white-space:pre-wrap">${esc(u.body)}</p>
    <button class="btn sm ghost" data-clearflag="${esc(u.id)}">Reviewed — clear flag</button>
  </div>`).join('');

  const reportCards = reports.map(r => { const u = reportUpdates[r.update_id]; return H`<div class="card app-pad" style="margin-bottom:10px">
    <div style="display:flex;justify-content:space-between;gap:10px"><b style="font-size:13px">Reported by a parent</b>
      <span style="font-size:11.5px;color:var(--muted)">${esc(fmtDate(localDay(new Date(r.created_at))))}</span></div>
    ${u?H`<p style="font-size:12.5px;color:var(--muted);margin:4px 0">${esc(athleteName(u))} · from ${esc(senderName(u))}</p>
      <p style="font-size:14px;margin:6px 0;white-space:pre-wrap">${esc(u.body)}</p>`
      :H`<p style="font-size:12.5px;color:var(--muted);margin:4px 0">The message itself could not be loaded.</p>`}
    <p style="font-size:12.5px;margin:6px 0"><b>Reason given:</b> ${esc(r.reason)}</p>
    <div class="row2">
      <button class="btn sm ghost" data-dismiss="${esc(r.id)}">Dismiss</button>
      <button class="btn sm" data-reviewed="${esc(r.id)}">Mark reviewed</button>
    </div>
  </div>`; }).join('');

  root.innerHTML = H`<div class="app-pad" style="padding-top:26px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <h1 style="font-size:22px">Team Connect safety</h1>
      <button class="pill" id="tcsDone" data-back="1">Done</button>
    </div>
    <p style="color:var(--muted);font-size:13px;margin:0 0 12px">${flagged.length} auto-flagged · ${reports.length} reported</p>
    <div class="sec-title">Reported by a parent</div>
    ${reportCards || H`<div class="card app-pad"><div class="empty">Nothing open.</div></div>`}
    <div class="sec-title" style="margin-top:18px">Auto-flagged, not yet reported</div>
    ${flaggedCards || H`<div class="card app-pad"><div class="empty">Nothing pending.</div></div>`}
  </div>`;

  $("#tcsDone").onclick = () => renderApp('account');
  const page = root.firstElementChild, again = () => { if(root.firstElementChild===page) openTeamConnectSafety(); };   // unless they have gone back
  // An update that row-level security filters down to no rows comes back with no error. These three took that as
  // done and reloaded the queue, where the item sat unchanged with nothing said. .select('id') makes the reply list
  // the rows that changed, so none is told apart from done.
  root.querySelectorAll('[data-clearflag]').forEach(b => b.onclick = async () => {
    const { data, error } = await sb.from('coach_updates').update({ admin_reviewed:true }).eq('id', b.getAttribute('data-clearflag')).select('id');
    if(error || !(data||[]).length){ console.error(error||'No row was changed.'); toast('Could not update that'); return; }
    again();
  });
  root.querySelectorAll('[data-dismiss]').forEach(b => b.onclick = async () => {
    const { data, error } = await sb.from('coach_update_reports')
      .update({ status:'dismissed', reviewed_by:state.user.id, reviewed_at:new Date().toISOString() })
      .eq('id', b.getAttribute('data-dismiss')).select('id');
    if(error || !(data||[]).length){ console.error(error||'No row was changed.'); toast('Could not update that'); return; }
    again();
  });
  root.querySelectorAll('[data-reviewed]').forEach(b => b.onclick = async () => {
    const { data, error } = await sb.from('coach_update_reports')
      .update({ status:'reviewed', reviewed_by:state.user.id, reviewed_at:new Date().toISOString() })
      .eq('id', b.getAttribute('data-reviewed')).select('id');
    if(error || !(data||[]).length){ console.error(error||'No row was changed.'); toast('Could not update that'); return; }
    again();
  });
}
