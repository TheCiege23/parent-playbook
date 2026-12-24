// ===================================================================
//  EDIT ATHLETE
//  Everything onboarding captures, changeable afterwards. Before this
//  existed the only way to fix a typo'd birthdate or a changed position
//  was deleting the athlete — losing every game, milestone, photo and
//  measurement along with them.
// ===================================================================
const ed = { first:'', nick:'', bd:'', hand:'', sport:'', origSport:'', positions:[], level:'', sportRowId:null,
             sex:'', cutoff:'' };

async function openEditAthlete(){
  document.body.classList.remove('auth'); setAppBg();
  root.innerHTML = H`<div class="center-screen"><div class="spinner" role="status" aria-label="Loading"></div><div>Loading…</div></div>`;
  // The spinner is this call's mark, as in openMyOrg (js/org.js). Going Back while the form loaded drew the Profile
  // and then the form over it, and one failed read replaced the whole app with the "can't reach us" screen.
  const a=state.active, spin=root.firstElementChild, here=()=>root.firstElementChild===spin;
  const failed=err=>{ console.error(err); if(here()) adminError(openEditAthlete,'Edit '+a.first_name,'profile'); };
  try{ await loadRef(); }catch(err){ return failed(err); }
  if(!here()) return;
  let rows=[], fresh=null;
  try{
    // The form reads its own fields from the athlete's row. It used to fill them from state.active, which comes
    // from the athlete list and does not carry sex at birth: the form opened with that blank, and Save wrote
    // the blank over the stored value. Fixing a typo in a name cleared the input Growth uses for height
    // percentiles and the adult-height estimate.
    const [sp, at]=await Promise.all([
      sb.from('athlete_sports').select('*').eq('athlete_id',a.id).order('created_at'),
      sb.from('athletes').select('first_name,nickname,birthdate,dominant_hand,sex_at_birth').eq('id',a.id).maybeSingle(),
    ]);
    if(sp.error) throw sp.error;
    if(at.error) throw at.error;
    if(!at.data) throw new Error('athlete row could not be read for editing');
    rows=sp.data||[]; fresh=at.data;
  }catch(err){ return failed(err); }
  if(!here()) return;
  const primary=rows.find(s=>s.is_primary)||rows[0]||null;
  const sportKey=primary?(primary.sport_key||''):'';
  Object.assign(ed,{
    first:fresh.first_name||'',
    nick:fresh.nickname||'',
    bd:(fresh.birthdate||'').slice(0,10),
    hand:fresh.dominant_hand||'',
    sex:fresh.sex_at_birth||'',
    sport:sportKey,
    origSport:sportKey,
    positions:primary?[...(primary.positions||[])]:[],
    level:primary?(primary.level||''):'',
    cutoff:primary?(primary.age_cutoff_md||''):'',
    sportRowId:primary?primary.id:null,
  });
  edRender();
}

// live preview so a birthdate change doesn't silently move the training band
function edBandNote(bd){
  const age=ageFrom(bd);
  if(age==null) return '';
  const band=ageBand(age);
  const label={littles:'ages 3–6',youth:'ages 7–9',preteen:'ages 10–12',teen:'ages 13–15',older:'ages 16–19'}[band];
  const warn=(age<3||age>19);
  return `<p style="font-size:11.5px;color:${warn?'var(--danger)':'var(--muted)'};margin:6px 2px 0">
    ${warn?'That works out to '+age+' years old — check the date.'
          :'Age '+age+' → plans built for <b>'+label+'</b>.'}</p>`;
}

function edRender(){
  const a=state.active;
  const sports=(state.ref&&state.ref.sports)||[];
  const levels=ed.sport?(sports.find(s=>s.key===ed.sport)||{}).level_vocab||[]:[];
  const sportChanged=ed.sport&&ed.origSport&&ed.sport!==ed.origSport;
  root.innerHTML = H`<div class="app-pad" style="padding-top:22px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
      <button class="pill" id="edBack" data-back="1">‹ Profile</button>
      <span class="pill">Editing</span>
    </div>
    <h1 style="font-size:22px;margin:0 0 2px">Edit ${esc(a.first_name)}</h1>
    <p style="color:var(--muted);font-size:13px;margin:0 0 16px">Changes apply to the weekly plan right away. Games, milestones, photos and measurements are never affected.</p>

    <div class="sec-title">The athlete</div>
    <div class="field"><label for="edFirst">First name</label><input id="edFirst" value="${esc(ed.first)}" placeholder="Marcus"/></div>
    <div class="field"><label for="edNick">Nickname (optional)</label><input id="edNick" value="${esc(ed.nick)}" placeholder="What you actually call them"/></div>
    <div class="field"><label for="edBd">Birthdate</label>
      <input id="edBd" type="date" value="${esc(ed.bd)}" max="${todayISO()}"/>
      <div id="edBand">${edBandNote(ed.bd)}</div></div>
    <div class="field"><label>Sex at birth (optional)</label>
      <div class="chipgrid two" id="edSex">
        ${['male','female'].map(x=>`<div class="chip ${ed.sex===x?'on':''}" role="button" aria-pressed="${ed.sex===x}" tabindex="0" data-x="${x}">${x[0].toUpperCase()+x.slice(1)}</div>`).join('')}
      </div>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Only used for the growth chart on Growth —
        height percentiles and the adult-height estimate are different for boys and girls. Nothing else reads it.</p></div>

    <div class="field"><label>Dominant hand (optional)</label>
      <div class="chipgrid" id="edHand" style="grid-template-columns:repeat(3,1fr)">
        ${['left','right','both'].map(h=>`<div class="chip ${ed.hand===h?'on':''}" role="button" aria-pressed="${ed.hand===h}" tabindex="0" data-h="${h}">${h[0].toUpperCase()+h.slice(1)}</div>`).join('')}
      </div></div>

    <div class="sec-title">The sport</div>
    <div class="field"><label>Sport</label>
      <div class="chipgrid" id="edSport">
        ${sports.map(s=>`<div class="chip ${ed.sport===s.key?'on':''}" role="button" aria-pressed="${ed.sport===s.key}" tabindex="0" data-s="${esc(s.key)}">${esc(s.name)}</div>`).join('')}
      </div>
      ${sportChanged?`<p style="font-size:11.5px;color:#9a4a12;margin:6px 2px 0">Switching sport clears the positions below — pick new ones. Practice days and everything in the Journey stay put.</p>`:''}
    </div>
    ${ed.sport?H`
      <div class="field"><label>Position(s)</label>
        ${posChips(ed.sport, ed.positions, 'edPos')}
        <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Tap all that apply — the weekly drills follow these. Leave it blank if there isn't one yet.</p>
      </div>
      <div class="field"><label for="edCutoff">League age cut-off (optional)</label>
        <input id="edCutoff" placeholder="MM-DD — e.g. 08-01" value="${esc(ed.cutoff||'')}"/>
        <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">The date the league uses to set age groups —
          it's on the registration form. Lets Growth show how ${esc(ed.first||'your athlete')} sits against the
          oldest kids in the same band. Left blank, we don't guess.</p></div>

      <div class="field"><label for="edLevel">Level (optional)</label>
        <select id="edLevel"><option value="">Select level…</option>
          ${levels.map(l=>`<option ${ed.level===l?'selected':''}>${esc(l)}</option>`).join('')}
        </select></div>`:''}

    <div class="err" id="edErr"></div>
    <div class="row2" style="margin-top:8px">
      <button class="btn ghost" id="edCancel">Cancel</button><button class="btn" id="edSave">Save changes</button>
    </div>
    <p class="muted-note">Need to remove this athlete entirely? That's under Profile → Account &amp; settings.</p>
  </div>`;

  $("#edBack").onclick=()=>renderApp('profile');
  $("#edCancel").onclick=()=>renderApp('profile');
  $("#edFirst").oninput=e=>ed.first=e.target.value;
  $("#edNick").oninput=e=>ed.nick=e.target.value;
  $("#edBd").onchange=e=>{ ed.bd=e.target.value; const n=$("#edBand"); if(n) n.innerHTML=edBandNote(ed.bd); };
  $("#edHand").querySelectorAll('.chip').forEach(c=>c.onclick=()=>{
    ed.hand = ed.hand===c.dataset.h?'':c.dataset.h;
    $("#edHand").querySelectorAll('.chip').forEach(x=>{ const on=x.dataset.h===ed.hand; x.classList.toggle('on',on); x.setAttribute('aria-pressed',String(on)); });
  });
  $("#edSport").querySelectorAll('.chip').forEach(c=>c.onclick=()=>{
    if(ed.sport===c.dataset.s) return;
    ed.sport=c.dataset.s; ed.positions=[]; ed.level='';   // codes and levels are per-sport
    edRender();
  });
  { const p=$("#edPos"); if(p) p.querySelectorAll('.chip').forEach(c=>c.onclick=()=>{
      const code=c.dataset.p;
      ed.positions = ed.positions.includes(code)?ed.positions.filter(x=>x!==code):[...ed.positions,code];
      c.classList.toggle('on');
      c.setAttribute('aria-pressed',String(ed.positions.includes(code)));
    }); }
  { const g=$("#edSex");
    if(g) g.querySelectorAll('.chip').forEach(c=>c.onclick=()=>{
      ed.sex = ed.sex===c.dataset.x ? '' : c.dataset.x;
      g.querySelectorAll('.chip').forEach(x=>{ const on=x.dataset.x===ed.sex; x.classList.toggle('on',on); x.setAttribute('aria-pressed',String(on)); });
    }); }
  root.querySelectorAll('#edHand .chip,#edSport .chip,#edPos .chip,#edSex .chip').forEach(c=>c.onkeydown=e=>{
    if(e.key==='Enter'||e.key===' '){ e.preventDefault(); c.click(); }
  });
  { const c=$("#edCutoff"); if(c) c.oninput=()=>ed.cutoff=c.value.trim(); }
  { const l=$("#edLevel"); if(l) l.onchange=()=>ed.level=l.value; }
  $("#edSave").onclick=edSave;
}

async function edSave(){
  const errEl=$("#edErr"); errEl.textContent='';
  const first=(ed.first||'').trim();
  if(!first){ errEl.textContent="First name can't be empty."; return; }
  if(!ed.bd){ errEl.textContent='Add a birthdate so plans fit their age.'; return; }
  const age=ageFrom(ed.bd);
  if(age===null||age<3||age>19){ errEl.textContent='Enter a realistic birthdate (ages 3–19).'; return; }
  // Position and level are optional at setup (onboarding.js) and the plan copes with both unset. This form
  // demanded them anyway, so a parent who had skipped them could not fix a name or a birthdate without
  // inventing both.
  if(ed.sport && ed.cutoff && !/^\d{2}-\d{2}$/.test(ed.cutoff)){
    errEl.textContent='Cut-off should look like 08-01 (month-day).'; return; }
  const btn=$("#edSave"); const label=btn.textContent;
  btn.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; btn.disabled=true;
  // As it was when Save was tapped. Every Edit form is filled in from the same `ed`, so with another child's form open by
  // the time of the second write, that child's sport was saved again and this one's change was lost under "Saved ✓".
  const f={ ...ed, positions:[...ed.positions] }, athlete=state.active;
  try{
    const { error:ae }=await sb.from('athletes').update({
      first_name:first, nickname:(f.nick||'').trim()||null,
      birthdate:f.bd, dominant_hand:f.hand||null, sex_at_birth:f.sex||null,
    }).eq('id',athlete.id);
    if(ae) throw ae;

    if(f.sportRowId){
      const { error:se }=await sb.from('athlete_sports').update({
        sport_key:f.sport, positions:f.positions, level:f.level||null,
        age_cutoff_md:f.cutoff||null,
      }).eq('id',f.sportRowId);
      if(se) throw se;
    }

    // reload so every screen (and the plan) reflects the change immediately
    await loadAthletes();
    state.active = state.athletes.find(x=>x.id===state.active.id) || state.athletes[0];
    if(state.active && state.active.id===athlete.id) state.activeSportKey = f.sport || state.activeSportKey;
    toast('Saved ✓');
    // They may have gone back while it saved. The section they are in then shows the change, and nothing moves them.
    // A page opened since, such as another child's Edit form, is left as it is.
    if(btn.isConnected!==false) renderApp('profile'); else if($("#screen")) renderApp(state.shownTab,false,{stay:true});
  }catch(err){
    console.error(err);
    if(btn.isConnected===false) toast('Those changes were not saved. Open Edit and try again.');
    // athlete_sports has UNIQUE(athlete_id, sport_key) — switching to a sport the
    // athlete already has would surface as a raw Postgres 23505 otherwise.
    errEl.textContent = (err.code==='23505' || /duplicate key/i.test(err.message||''))
      ? `${esc(athlete.first_name)} already has that sport set up.`
      : 'Could not save. '+(err.message||'');
    btn.innerHTML=label; btn.disabled=false;
  }
}
