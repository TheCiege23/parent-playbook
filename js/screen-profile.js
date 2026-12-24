// ===================================================================
//  PROFILE — the athlete, and who can see them
// ===================================================================
// Design handoff, app screens §5. screenProfile was doing eight jobs; it is now two
// routes. Profile keeps the athlete, Coach's Corner and access. Everything else —
// household, password, notifications, export, legal, deletion, log out — moved one
// level down into Account & settings, reachable but never in the way.
async function screenProfile(){
  logUsageEvent('view_profile');
  const a=state.active; const age=ageFrom(a.birthdate);
  const householdIds=(state.athletes||[]).filter(x=>x.family_id===a.family_id).map(x=>x.id);
  const loaded = await Promise.all([
    sb.from('athlete_sports').select('*').eq('athlete_id',a.id),
    sb.from('athlete_access').select('*').eq('athlete_id',a.id).is('revoked_at',null),
    sb.from('athlete_invites').select('*').in('athlete_id',householdIds.length?householdIds:[a.id]).is('accepted_at',null).is('revoked_at',null),
    sb.from('sessions').select('done_on,title').eq('athlete_id',a.id)
      .gte('done_on',isoDay(mondayOfThisWeek())).lte('done_on',dateForDayIndex(6)),
    sb.from('family_members').select('role').eq('family_id',a.family_id).eq('guardian_id',state.user.id).limit(1),
  ]);
  // A failed read looks like an empty one. With no signal this screen said "No sport set", and that nobody else could
  // see the child. Only this week's ticks, the "Lately" card, may be missing.
  loaded.forEach((r,i)=>{ if(r.error){ if(i!==3) throw r.error; console.error(r.error); } });
  const [{data:sports},{data:access},{data:invites},{data:doneRows},{data:membership}] = loaded;
  const _primary=(sports||[]).find(s=>s.is_primary)||(sports||[])[0];
  state.activeSportKey=_primary?.sport_key||state.activeSportKey||'general'; setAppBg();
  const myAccess=(access||[]).find(x=>x.guardian_id===state.user.id);
  const myRole=state.role||(myAccess?myAccess.role:'owner');
  const isOwner=(myRole==='owner');
  const canEdit=state.canEdit!==false;
  const canManageHousehold=!!(membership||[]).some(m=>m.role==='owner'||m.role==='co_parent');
  const sportName=state.ref?.sports.find(x=>x.key===_primary?.sport_key)?.name||'';
  const seasonLabel=(typeof seasonMeta==='function'&&_primary?.season_state)
    ? (seasonMeta(_primary.season_state)||{}).label : null;
  const visibleInvites=(invites||[]).filter(i=>i.scope==='family'||i.athlete_id===a.id);
  const sub=[sportName,(_primary?.positions||[]).join('/'),_primary?.level].filter(Boolean).join(' · ');

  $("#screen").innerHTML = H`
    ${topBar(sub||'Athlete')}
    <div class="app-pad" style="padding-top:6px">
      ${playbookPath('profile')}

      <div class="card app-pad">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
          <div style="min-width:0">
            <h3 style="font-size:19px">${esc(a.first_name)}${age!=null?', '+age:''}</h3>
            <p style="font-size:13px;color:var(--muted);margin:3px 0 0">${esc(sub||'No sport set')}</p>
          </div>
          ${canEdit?'<button class="btn sm ghost" id="editAthlete">Edit</button>':''}
        </div>
        ${seasonLabel||canEdit?H`<div style="display:flex;gap:8px;align-items:center;margin-top:12px;flex-wrap:wrap">
          ${seasonLabel?`<span class="pill good">${esc(seasonLabel)}</span>`:''}
          ${canEdit?'<button class="btn sm ghost" id="editSeason">'+(seasonLabel?'Change season':'Set the season')+'</button>':''}
          ${canEdit?'<button class="btn sm ghost" id="addSport">＋ Add a sport</button>':''}
        </div>`:''}
      </div>

      ${(sports||[]).length>1?H`
      <div class="sec-title">Sports</div>
      <div class="card app-pad">
        ${(sports||[]).map(s=>{const nm=state.ref?.sports.find(x=>x.key===s.sport_key)?.name||s.sport_key;
          return H`<div class="grow"><div class="gi">${s.is_primary?'⭐':'🏅'}</div>
            <div class="gt"><b>${esc(nm)}${s.is_primary?' · primary':''}</b>
              <span>${esc((s.positions||[]).join('/')||'no position')} · ${esc(s.level||'no level')}</span></div>
            <div style="display:flex;gap:5px">
              ${canEdit?`<button class="btn sm ghost" data-editsport="${esc(s.id)}" title="Positions &amp; level" aria-label="Positions and level: ${esc(nm)}">✎</button>`:''}
              ${canEdit?`<button class="btn sm ghost" data-schedsport="${esc(s.id)}" title="Practice schedule" aria-label="Practice schedule: ${esc(nm)}">📅</button>`:''}
              ${canEdit&&!s.is_primary?`<button class="btn sm ghost" data-primary="${esc(s.id)}" title="Make primary" aria-label="Make ${esc(nm)} the primary sport">⭐</button>`:''}
              ${canEdit&&(sports||[]).length>1?`<button class="btn sm ghost" data-rmsport="${esc(s.id)}" title="Remove" aria-label="Remove ${esc(nm)}">✕</button>`:''}
            </div></div>`;}).join('')}
        <p style="font-size:11.5px;color:var(--muted);margin:10px 2px 0">Practices and games from every sport share one weekly load budget — adding a sport never doubles the training.</p>
      </div>`:''}

      ${_primary?H`<div style="display:flex;justify-content:space-between;align-items:center">
        <div class="sec-title">${esc(sportName||'Primary')} schedule</div>
        ${canEdit?'<button class="btn sm ghost" id="editSched">Edit</button>':''}
      </div>
      <div class="card app-pad">
        <div class="mrow"><span>Practice days</span><b>${(_primary.practice_days||[]).length?esc(_primary.practice_days.map(i=>DAY_LABELS[i]).join(', ')):'Not set'}</b></div>
        <div class="mrow"><span>Game day</span><b>${_primary.game_day!=null?esc(DAY_LABELS[_primary.game_day]):'—'}</b></div>
        <div class="mrow"><span>Season</span><b>${_primary.season_start
          ? esc(fmtDate(_primary.season_start))+(_primary.season_end?' – '+esc(fmtDate(_primary.season_end)):' onward')
          : 'Not set'}</b></div>
        <p style="font-size:11.5px;color:var(--muted);margin:10px 2px 0">The weekly plan is built around these — update them whenever the season changes.</p>
      </div>`:''}

      ${_primary?H`<div class="sec-title">Coach's Corner</div>
      <div class="card app-pad">
        <div class="grow" style="border:none;padding:0"><div class="gi">✦</div>
          <div class="gt"><b>Did you play ${esc(sportName||'this sport')}?</b><span>We'll add notes written for someone who already knows the drill.</span></div></div>
        <div class="chipgrid" id="pexpEdit" role="group" aria-label="Did you play ${esc(sportName||'this sport')}?" style="grid-template-columns:repeat(3,1fr);margin-top:12px" ${canEdit?'':'aria-disabled="true"'}>
          ${PARENT_EXP.map(([v,l])=>`<div class="chip ${(_primary.parent_experience||'')===v?'on':''}" ${canEdit?'role="button" tabindex="0"':''} data-e="${v}">${esc(l)}</div>`).join('')}
        </div>
        ${_primary.sport_key==='football'&&canEdit?H`<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)">
          <div class="gt" style="margin-bottom:8px"><b>Your league's ball-carrier weight limit</b>
            <span>Pop Warner's "X-Man" rule is real but set locally — enter your league's number and it shows up on Growth. Leave it blank and Growth just explains the rule instead.</span></div>
          <div style="display:flex;gap:8px;align-items:center">
            <input id="pwLimit" aria-label="Ball-carrier weight limit in pounds" type="number" inputmode="numeric" min="1" max="400" placeholder="e.g. 130"
              value="${_primary.pw_ball_carrier_lb!=null?esc(String(_primary.pw_ball_carrier_lb)):''}"
              style="width:90px"/>
            <span style="font-size:13px;color:var(--muted)">lb</span>
            <button class="btn sm ghost" id="pwSave">Save</button>
          </div>
        </div>`:''}
      </div>`:''}

      <div style="display:flex;justify-content:space-between;align-items:center">
        <div class="sec-title" id="profileAccess" tabindex="-1" style="scroll-margin-top:calc(32px + var(--pp-top-inset, 0px))">Who can see ${esc(a.first_name)}</div>
        ${canEdit?'<button class="btn sm ghost" id="profileInvite">＋ Invite</button>':''}
      </div>
      <div class="card app-pad">
        <div class="grow"><div class="gi">👤</div><div class="gt"><b>You</b><span>${isOwner?'Owner · full control':esc(accessRoleLabel(myRole))+' access'}</span></div></div>
        ${(access||[]).filter(x=>x.guardian_id!==state.user.id).map(x=>H`
          <div class="grow"><div class="gi">🤝</div><div class="gt"><b>${x.role==='coach'?'Connected coach':'Shared guardian'}</b><span>${esc(accessRoleLabel(x.role))} · can ${x.role==='co_parent'||x.role==='owner'?'edit':'view'}</span></div>
            ${canEdit&&x.role!=='owner'?H`<button class="btn sm ghost" data-revoke-access="${esc(x.id)}" aria-label="Remove access: ${x.role==='coach'?'connected coach':'shared guardian, '+esc(accessRoleLabel(x.role))}">Remove access</button>`:''}</div>`).join('')}
        ${visibleInvites.map(i=>{ const went=canEdit?inviteWent(i):'', which=esc(accessRoleLabel(i.role)+(went?', '+went:'')); return H`
          <div class="grow"><div class="gi">✉️</div><div class="gt"><b>${i.scope==='family'?'Family invite pending':'Invite pending'}</b><span>${esc(accessRoleLabel(i.role))}${went?' · '+esc(went):''} · expires ${esc(fmtDate(localDay(new Date(i.expires_at))))}</span></div>
            <button class="btn sm ghost" data-copy="${esc(inviteLink(i.token))}" aria-label="Copy the link: ${which}">Copy</button>
            ${canEdit?H`<button class="btn sm ghost" data-revoke-invite="${esc(i.id)}" aria-label="Revoke: ${which}">Revoke</button>`:''}</div>`; }).join('')}
      </div>

      <div class="card app-pad" style="margin-top:14px">
        ${canManageHousehold?H`<div class="navrow" id="addChild" role="button" tabindex="0"><div class="gi">👧</div>
          <div class="gt"><b>Add another athlete</b><span>Different sport, different age, separate plan</span></div><i>›</i></div>`:''}
        <div class="navrow" id="toAccount" role="button" tabindex="0"><div class="gi">⚙️</div>
          <div class="gt"><b>Account &amp; settings</b><span>Household, notifications, your data</span></div><i>›</i></div>
      </div>

      ${(doneRows||[]).length?H`<div class="sec-title">Lately</div>
      <div class="card app-pad">
        <div class="mrow"><span>Done this week</span><b>${doneRows.length}</b></div>
        <div class="mrow"><span>Most recent</span><b style="font-weight:500">${esc(doneRows[doneRows.length-1].title)}</b></div>
      </div>`:''}
    </div>`;
  bindTop();
  bindPlaybookPath();
  state.athleteSports = sports||[];   // openSportEditor needs to know what's already added
  { const ea=$("#editAthlete"); if(ea) ea.onclick=openEditAthlete; }
  { const as=$("#addSport"); if(as) as.onclick=()=>openSportEditor(null,()=>renderApp('profile')); }
  { const es=$("#editSeason"); if(es&&_primary) es.onclick=()=>openSeasonState(_primary,()=>renderApp('profile')); }
  $("#screen").querySelectorAll('[data-editsport]').forEach(b=>b.onclick=()=>{
    const row=(sports||[]).find(s=>s.id===b.dataset.editsport);
    if(row) openSportEditor(row,()=>renderApp('profile'));
  });
  $("#screen").querySelectorAll('[data-schedsport]').forEach(b=>{
    const row=(sports||[]).find(s=>s.id===b.dataset.schedsport);
    if(row) b.onclick=()=>openPracticeSchedule(row.sport_key,
      { practiceDays:row.practice_days||[], gameDay:row.game_day,
        seasonStart:row.season_start, seasonEnd:row.season_end }, ()=>renderApp('profile'));
  });
  $("#screen").querySelectorAll('[data-primary]').forEach(b=>b.onclick=()=>setPrimarySport(b.dataset.primary,b));
  $("#screen").querySelectorAll('[data-rmsport]').forEach(b=>{
    const row=(sports||[]).find(s=>s.id===b.dataset.rmsport);
    const nm=state.ref?.sports.find(x=>x.key===row?.sport_key)?.name||'this sport';
    if(row) b.onclick=()=>confirmRemoveSport(row,nm);
  });
  { const es=$("#editSched"); if(es&&_primary) es.onclick=()=>openPracticeSchedule(_primary.sport_key,
      { practiceDays:_primary.practice_days||[], gameDay:_primary.game_day,
        seasonStart:_primary.season_start, seasonEnd:_primary.season_end }, ()=>renderApp('profile')); }
  { const iv=$("#profileInvite"); if(iv) iv.onclick=openInvite; }
  { const ac=$("#addChild"); if(ac) ac.onclick=startAddChild; }
  { const ta=$("#toAccount"); if(ta) ta.onclick=()=>renderApp('account'); }
  ['addChild','toAccount'].forEach(id=>{ const el=$('#'+id); if(el) el.onkeydown=e=>{
    if(e.key==='Enter'||e.key===' '){ e.preventDefault(); el.click(); }
  }; });
  { const pe=$("#pexpEdit"); if(pe&&_primary&&canEdit) pe.querySelectorAll('.chip').forEach(c=>c.onclick=async()=>{
      const v=c.dataset.e; pe.querySelectorAll('.chip').forEach(x=>x.classList.toggle('on',x===c));
      const { error }=await sb.from('athlete_sports').update({ parent_experience:v||null }).eq('athlete_id',a.id).eq('sport_key',_primary.sport_key);
      if(error){ console.error(error); reportError(error,'profile:parentExp'); toast('Could not save'); return; }
      state.coach = v ? { sportKey:_primary.sport_key, level:v } : null;
      toast(v?'Coach\'s Corner on ✦':'Coach\'s Corner off');
    }); }
  { const ps=$("#pwSave"); if(ps&&_primary) ps.onclick=async()=>{
      const raw=$("#pwLimit").value;
      const n = raw==='' ? null : Number(raw);
      if(raw!=='' && (!isFinite(n)||n<=0)){ toast('Enter a number in pounds'); return; }
      ps.disabled=true;
      const { error }=await sb.from('athlete_sports').update({ pw_ball_carrier_lb:n }).eq('athlete_id',a.id).eq('sport_key',_primary.sport_key);
      if(error){ console.error(error); reportError(error,'profile:pwLimit'); toast('Could not save'); ps.disabled=false; return; }
      toast(n!=null?'Saved':'Cleared'); showSaved('profile',ps.isConnected===false);
    }; }
  // "Link copied" used to be said whether or not anything was copied: with no clipboard on the device the optional call
  // did nothing, and a write the browser refused was never waited for. The toast now follows the write. When the link
  // cannot be copied it is shown instead, so it can be selected and copied by hand; this row never showed it.
  document.querySelectorAll('[data-copy]').forEach(b=>b.onclick=async()=>{
    try{ if(!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(b.dataset.copy); toast('Link copied');
    }catch(e){
      const bg=sheet(H`<h3>Invite link</h3>
        <p style="color:var(--muted);font-size:13px;margin:6px 0 4px">Could not copy automatically. Select the link below to copy it.</p>
        <div class="linkbox"><span style="flex:1">${esc(b.dataset.copy)}</span></div>
        <button class="btn ghost" id="copyClose" style="margin-top:6px">Close</button>`);
      bg.querySelector('#copyClose').onclick=()=>bg.remove();
    }
  });
  // The sheet says an invitation can be revoked at any time, and until now nothing here could: the screen only ever read
  // this table. An editor gets the control; a family viewer sees the pending invitation and cannot end it.
  document.querySelectorAll('[data-revoke-invite]').forEach(b=>b.onclick=()=>{
    const row=visibleInvites.find(i=>i.id===b.dataset.revokeInvite);
    if(row) confirmRevokeInvite(row);
  });
  $('#screen').querySelectorAll('[data-revoke-access]').forEach(b=>b.onclick=()=>{
    const grant=(access||[]).find(x=>x.id===b.dataset.revokeAccess);
    if(grant) confirmRemoveAthleteAccess(grant);
  });
  // Week's "＋ Invite someone" sets this flag before it opens Profile, which used to land at the top of the page, a long
  // scroll above the section the button is about. The section is brought to the top at once, with no glide, so nothing
  // moves for someone who asked for less motion. Focus goes to its title, so the next Tab is "＋ Invite". That waits a
  // tick: renderApp() puts focus on the page's main region as soon as this function returns (js/shell.js) and would
  // take it straight back. It is left alone when a sheet has opened over the page in the meantime.
  if(state.profileFocus==='invite'){
    state.profileFocus=null;
    const sec=$("#profileAccess");
    if(sec&&typeof sec.scrollIntoView==='function'){
      sec.scrollIntoView({block:'start'});
      setTimeout(()=>{ const t=$("#profileAccess"); if(t&&typeof t.focus==='function'&&!document.querySelector('.modal-bg')) t.focus({preventScroll:true}); },0);
    }
  }
}

// Sent to someone else, so it must be the website's address even from inside the iOS / Android app.
function inviteLink(token){ return typeof isNativeApp==='function' && isNativeApp() ? `${publicOrigin()}/?invite=${token}` : `${location.origin}${location.pathname}?invite=${token}`; }
// The words people read for an access role. Profile used to print the database's own values ("co_parent access",
// "family_view · expires 1/3/2027"). These are every value of access_role; one this list has not met is shown with its
// underscores turned into spaces, which is still not a database word.
// Where a pending invitation went, for whoever can end it. Several of them read the same, and only one is meant.
function inviteWent(i){
  const us=/^\+1(\d{3})(\d{3})(\d{4})$/.exec(i.invited_phone||'');
  return i.invited_email || (us?`(${us[1]}) ${us[2]}-${us[3]}`:i.invited_phone) || (i.sent_via==='link'?'shared as a link':'');
}
function accessRoleLabel(r){ return ({owner:'Owner',co_parent:'Co-parent',family_view:'Family view',coach:'Coach'})[r] || String(r||'Shared').replace(/_/g,' ').replace(/^./,c=>c.toUpperCase()); }
function trainerStatusLabel(s){ return ({draft:'In progress — tap to finish',submitted:'Submitted — under review',in_review:'Under review',needs_info:'Needs your attention',approved:'Approved ✓',suspended:'Paused',rejected:'Not approved'})[s]||'Submitted'; }
