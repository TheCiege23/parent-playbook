// ===================================================================
//  LOG A GAME — fifteen seconds in a parking lot
// ===================================================================
// Design handoff, platform §2. This was one long sheet: date, season, opponent,
// home/away, two scores, arbitrary key/value stat rows, notes, and a file picker. A
// tired parent standing in a car park will not fill that in.
//
// Four rules this file is built on:
//   1. The score is the only required input. Everything else is a second screen that
//      can be skipped WITHOUT losing the game — so the row commits at the end of step 1.
//   2. Never make them type what we already know. Date, opponent, venue and season all
//      come from the week's plan.
//   3. Plenty of leagues don't keep score. Requiring two numbers quietly excludes every
//      under-8 league in the country, Mighty Mites included.
//   4. Media must never block the save. The row commits first; files follow, and a
//      failed upload is a queued retry rather than a lost game.

// Stat keys worth offering, by sport then position. Written to the same free-form
// `stats` JSON the app already stores — no schema change. "＋ Other" keeps the old
// key/value row for anything not listed, so nothing is lost.
const STAT_PRESETS = {
  football:  { _:['Tackles','Catches','Carries'], RB:['Rush yds','TD','Carries'],
               WR:['Rec yds','TD','Catches'], QB:['Pass yds','TD','Completions'],
               LB:['Tackles','Sacks','TFL'], DB:['Tackles','Pass def','INT'] },
  basketball:{ _:['Points','Rebounds','Assists','Steals'] },
  soccer:    { _:['Goals','Assists','Shots','Saves'] },
  baseball:  { _:['Hits','RBI','Runs','Strikeouts'] },
  softball:  { _:['Hits','RBI','Runs','Strikeouts'] },
  volleyball:{ _:['Kills','Digs','Aces','Blocks'] },
  hockey:    { _:['Goals','Assists','Shots','Saves'] },
  lacrosse:  { _:['Goals','Assists','Ground balls'] },
  wrestling: { _:['Takedowns','Escapes','Pins'] },
  track:     { _:['Place','Time','Distance'] },
  cheer:     { _:['Routine score','Stunts hit'] },
  gymnastics:{ _:['All-around','Vault','Beam','Floor'] },
  tennis:    { _:['Aces','Winners','Games won'] },
  swimming:  { _:['Time','Place','Split'] },
};
// The digits-only keypad of an iPhone has no point and no colon: a swim time, a throw or a gymnastics score could not
// be typed at all.
const STAT_KEYPAD = { Time:'text', Split:'text', Distance:'text', 'Routine score':'decimal',
                      'All-around':'decimal', Vault:'decimal', Beam:'decimal', Floor:'decimal' };
function statPresetsFor(sportKey, positions){
  const bySport = STAT_PRESETS[sportKey]; if(!bySport) return [];
  for(const p of (positions||[])) if(bySport[p]) return bySport[p];
  return bySport._ || [];
}

// The open child's sports. After switching children with no signal the list is still the other child's.
function lgSports(){ return (state.athleteSports||[]).filter(s=>!s.athlete_id || !state.active || s.athlete_id===state.active.id); }

// Everything the plan already knows about a game on/around this date. The four fields
// a parent should never have to type.
function lgPrefill(mine){
  const sports = lgSports();
  // `mine` is the sport being logged (see openLogGame), so a basketball game is dated from
  // basketball's game day. The primary sport only when the caller names none.
  const primary = mine || sports.find(s=>s.is_primary) || sports[0] || null;
  const today = new Date();
  const out = { date:isoDay(today), opponent:'', where:'', season:(typeof jrnLastSeason==='function'?jrnLastSeason():'')||'',
                fromPlan:false, dayLabel:'' };
  if(!primary || primary.game_day==null) return out;
  // A game day today or yesterday is almost certainly the fixture being logged. Tomorrow was
  // tried as well: the day before the usual game day the sheet said "From this week's plan",
  // hid the date, and saved a game that had not been played yet.
  for(const delta of [0,-1]){
    const d = new Date(today.getFullYear(),today.getMonth(),today.getDate()+delta);
    if(((d.getDay()+6)%7) === Number(primary.game_day)){
      out.date = isoDay(d);
      out.fromPlan = true;
      out.dayLabel = d.toLocaleDateString(undefined,{weekday:'long'});
      break;
    }
  }
  return out;
}

// ---- state for one run through the flow ----
const LG = { id:null, step:1, sport:null, positions:[], row:null, saved:null };

async function openLogGame(existing){
  // A game changed with no signal is still in the outbox, and that copy is newer than the one the Journey read from
  // the server. The editor used to open on the server's copy: the change made at the field was missing from it, and
  // saving wrote the older values back over the change once it had synced. A new game has nothing waiting, so it
  // opens without the wait.
  if(existing && typeof owQueuedGame==='function'){
    if(LG.opening) return;                                 // a second tap while the outbox is being read
    LG.opening = true;
    try{
      const waiting = await owQueuedGame(existing.id);
      if(waiting && waiting.row) existing = { ...existing, ...waiting.row };
    }catch(e){ console.error(e); }
    finally{ LG.opening = false; }
  }
  const sports = lgSports();
  // Not read for this child yet. The game is saved with no sport, which files it under their main one (js/journey.js).
  const unread = !state.athleteSports || (state.athleteSports.length>0 && !sports.length);
  const primary = sports.find(s=>s.is_primary) || sports[0] || null;
  // The sport this game belongs to: its own when editing, otherwise the tab Journey is showing
  // (Journey sets state.activeSportKey). It was always the primary, so on the Basketball tab of
  // a two-sport athlete "＋ Game" saved a football game and offered football stats.
  const want = (existing && existing.sport_key) || state.activeSportKey;
  const mine = sports.find(s=>s.sport_key===want) || primary;
  // A game being edited keeps its own sport, even one that is no longer among the athlete's.
  LG.sport = (existing && existing.sport_key) || mine?.sport_key || (unread ? null : 'general');
  LG.positions = (mine && mine.sport_key===LG.sport && mine.positions) || [];
  const pre = lgPrefill(mine);
  LG.id = existing ? existing.id : uuid();   // one id across both steps and every retry
  LG.step = 1;
  LG.saved = null;
  LG.files = [];                             // chosen on step 2, kept while step 1 is looked at again
  LG.row = existing ? { ...existing } : {
    id: LG.id, athlete_id: state.active.id, sport_key: LG.sport,
    game_date: pre.date, opponent: '', home_away: '', season: pre.season,
    our_score: null, their_score: null, result: 'na',
    notes: null, note_improve: null, stats: {}, created_by: state.user.id,
  };
  LG.prefill = pre;
  LG.editing = !!existing;
  lgRender();
}

function lgRender(){
  if(LG.step===1) return lgStepScore();
  if(LG.step===2) return lgStepExtras();
  return lgStepSaved();
}

// ===================================================================
//  1 · The score
// ===================================================================
function lgStepScore(){
  const r=LG.row, nm=esc(state.active.first_name);
  const opp = r.opponent ? esc(r.opponent) : 'Their team';
  const seasons = [r.season, (typeof jrnLastSeason==='function'?jrnLastSeason():'')].filter(Boolean);
  const bg = sheet(H`
    <div class="lg-head">
      <button class="iconbtn" id="lgClose" aria-label="Close">✕</button>
      <h3>How'd it go?</h3>
      <span class="lg-step">${LG.editing?'Edit':'1 of 2'}</span>
    </div>

    ${LG.prefill.fromPlan&&!LG.editing?H`<div class="lg-plan">
      <i>✓</i>
      <div><b>${esc(LG.prefill.dayLabel)}${r.opponent?' · vs. '+esc(r.opponent):''}</b>
        <span>From this week's plan${r.home_away?' · '+esc(r.home_away):''}${r.season?' · '+esc(r.season):''}</span></div>
      <button class="btn sm ghost" id="lgEdit">Edit</button>
    </div>`:''}

    <div id="lgDetails" ${LG.prefill.fromPlan&&!LG.editing?'hidden':''}>
      <div class="row2">
        <div class="field"><label for="lgDate">Date</label>
          <input id="lgDate" type="date" value="${esc(r.game_date)}" max="${isoDay(new Date())}"/></div>
        <div class="field"><label for="lgSeason">Season</label>
          <input id="lgSeason" value="${esc(r.season||'')}" placeholder="e.g. Fall 2026"/></div>
      </div>
      <div class="field"><label for="lgOpp">Opponent</label>
        <input id="lgOpp" value="${esc(r.opponent||'')}" placeholder="e.g. Northside Hawks"/></div>
    </div>

    <div class="lg-scores">
      <div class="lg-side">
        <label class="who" for="lgOur">${nm}</label>
        <div class="stepper" data-side="our">
          <button data-d="-1" aria-label="${nm}: one fewer">−</button>
          <input id="lgOur" aria-label="${nm}: score" inputmode="numeric" autocomplete="off" maxlength="3" placeholder="–" value="${r.our_score==null?'':r.our_score}"/>
          <button data-d="1" aria-label="${nm}: one more">＋</button>
        </div>
      </div>
      <span class="lg-vs">–</span>
      <div class="lg-side">
        <label class="who" for="lgTheir">${opp}</label>
        <div class="stepper" data-side="their">
          <button data-d="-1" aria-label="${opp}: one fewer">−</button>
          <input id="lgTheir" aria-label="${opp}: score" inputmode="numeric" autocomplete="off" maxlength="3" placeholder="–" value="${r.their_score==null?'':r.their_score}"/>
          <button data-d="1" aria-label="${opp}: one more">＋</button>
        </div>
      </div>
    </div>
    <p class="lg-result" id="lgResultLine" role="status">${lgResultLabel(r)}</p>

    <div class="field" style="margin-top:6px">
      <label>Didn't keep score?</label>
      <div class="chipgrid" id="lgRes" style="grid-template-columns:repeat(4,1fr)">
        ${[['win','Won'],['loss','Lost'],['tie','Tied'],['na','Skip']].map(o=>
          `<div class="chip ${r.our_score==null&&r.result===o[0]?'on':''}" role="button" tabindex="0" data-r="${o[0]}">${o[1]}</div>`).join('')}
      </div>
    </div>

    <div class="field"><label>Where</label>
      <div class="chipgrid" id="lgWhere" style="grid-template-columns:repeat(3,1fr)">
        ${['home','away','neutral'].map(w=>
          `<div class="chip ${r.home_away===w?'on':''}" role="button" tabindex="0" data-w="${w}">${w[0].toUpperCase()+w.slice(1)}</div>`).join('')}
      </div></div>

    ${LG.prefill.fromPlan&&!LG.editing?`<p class="muted-note" style="text-align:left;margin:2px 2px 12px">Pulled from ${esc(LG.prefill.dayLabel)}'s plan. Change any of it before you save.</p>`:''}
    <div class="err" id="lgErr"></div>
    <button class="btn amber" id="lgSave">${LG.editing?'Save changes':'Save the game'}</button>
    <p class="muted-note" style="margin-top:9px">Stats and photos next — or skip them</p>
    ${LG.editing?'<button class="btn danger" id="lgDelete" style="margin-top:18px">Delete game</button>':''}`);

  bg.querySelector('#lgClose').onclick=()=>bg.remove();
  // There was no way to delete a game anywhere in the app, so one logged twice stayed twice.
  { const del=bg.querySelector('#lgDelete');
    if(del) del.onclick=()=>{ bg.remove(); lgConfirmDelete(LG.row); }; }
  { const e=bg.querySelector('#lgEdit');
    if(e) e.onclick=()=>{ const d=bg.querySelector('#lgDetails'); d.hidden=!d.hidden; }; }

  // Steppers first: a number keypad in a car park with cold hands is the wrong control, and
  // two taps is right. But a 48 to 45 basketball game was 93 taps, so the number can be typed too.
  const box={ our:bg.querySelector('#lgOur'), their:bg.querySelector('#lgTheir') };
  const scored=(side,n,typing)=>{
    const other = side==='our' ? 'their' : 'our';
    LG.row[side+'_score'] = Math.max(0, n);
    // The side that was not touched is 0, not blank. A shutout left it null, so 3 to nothing
    // was a score on one side only: no result (or a stale Won/Lost pick), and Journey showed
    // "Game · Logged" with no score at all.
    if(LG.row[other+'_score']==null) LG.row[other+'_score']=0;
    // Entering a score means they DID keep score — clear any Won/Lost/Tied pick.
    bg.querySelectorAll('#lgRes .chip').forEach(c=>c.classList.remove('on'));
    if(!typing) box[side].value = LG.row[side+'_score'];
    box[other].value = LG.row[other+'_score'];
    LG.row.result = lgDerivedResult(LG.row);
    // A step changes a number the screen reader is not on, so the line under it says the score as well.
    bg.querySelector('#lgResultLine').innerHTML = (typing?'':`<span class="sr-only">${LG.row.our_score} to ${LG.row.their_score}. </span>`)+lgResultLabel(LG.row);
  };
  bg.querySelectorAll('.stepper').forEach(st=>{
    const side=st.dataset.side, key=side+'_score', b=box[side];
    st.querySelectorAll('button').forEach(step=>step.onclick=()=>scored(side,(LG.row[key]||0)+(+step.dataset.d)));
    b.onfocus=()=>b.select();
    b.oninput=()=>{ const n=b.value.replace(/\D/g,''); if(n!==b.value) b.value=n; scored(side,+n,true); };
    // Emptied and left: it counts as 0 by then, so it says 0.
    b.onchange=()=>{ b.value=LG.row[key]==null?'':LG.row[key]; };
  });

  // Result without a score — writes `result` directly with null scores. gameResult()
  // already falls back to the stored value, so the journey handles it unchanged.
  bg.querySelectorAll('#lgRes .chip').forEach(c=>c.onclick=()=>{
    const v=c.dataset.r;
    const already=c.classList.contains('on');
    bg.querySelectorAll('#lgRes .chip').forEach(x=>x.classList.remove('on'));
    // Deselecting has to actually clear the result. lgDerivedResult() returns the CURRENT
    // result unchanged when there are no scores — and selecting a chip nulls the scores —
    // so reassigning it here left the row recorded as a win with no chip selected and the
    // summary line still reading "Win". Tapping Won and tapping it again to undo saved a win.
    if(already){ LG.row.result='na'; }
    else{
      c.classList.add('on');
      LG.row.our_score=null; LG.row.their_score=null; LG.row.result=v;
      box.our.value=box.their.value='';
    }
    bg.querySelector('#lgResultLine').textContent = lgResultLabel(LG.row);
  });

  bg.querySelectorAll('#lgWhere .chip').forEach(c=>c.onclick=()=>{
    LG.row.home_away = (LG.row.home_away===c.dataset.w) ? '' : c.dataset.w;
    bg.querySelectorAll('#lgWhere .chip').forEach(x=>x.classList.toggle('on',x.dataset.w===LG.row.home_away));
  });

  bg.querySelector('#lgSave').onclick=async e=>{
    const errEl=bg.querySelector('#lgErr'); errEl.textContent='';
    const d=bg.querySelector('#lgDate'); if(d) LG.row.game_date=d.value;
    const se=bg.querySelector('#lgSeason'); if(se) LG.row.season=se.value.trim()||null;
    const op=bg.querySelector('#lgOpp'); if(op) LG.row.opponent=op.value.trim()||null;
    if(!LG.row.game_date){ errEl.textContent='Pick the game date.'; return; }
    // A game that has not been played cannot be logged. The date field has a max, but a typed
    // date can ignore it, and the prefill above once filled in tomorrow by itself.
    if(LG.row.game_date>isoDay(new Date())){ errEl.textContent='That date is in the future. Pick today or earlier.'; return; }
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; e.target.disabled=true;
    const ok = await lgCommit(errEl);
    if(!ok){ e.target.innerHTML=LG.editing?'Save changes':'Save the game'; e.target.disabled=false; return; }
    const gone=bg.isConnected===false;
    bg.remove();
    // Closed while it saved. The second step does not open by itself. It is reached from the Journey, by editing the game.
    if(gone){
      const waiting=!!(LG.saved&&LG.saved.offline);
      toast('Game saved'+(waiting?'. It will sync when you\'re back online':'')); if(!waiting) showSaved('journey',true);
      return;
    }
    // An edit used to end here ("Game updated"), so stats and notes skipped when the game was
    // logged could never be added. It goes on to the same second step, which opens filled in
    // with what the game already has.
    LG.step=2; lgRender();
    // The game is saved from this point, but Journey behind the sheet still showed what it did
    // before ("Log first game"). Closing step 2 or 3 by the backdrop or Esc left it that way,
    // and the parent logged the same game again. Redraw it now, under the sheet. Not when the
    // save only reached the outbox: Journey cannot be read back with no signal.
    if(!(LG.saved&&LG.saved.offline) && location.hash==='#journey') renderApp('journey');
  };
}

// Deleting a game. Its photos are not deleted with it: the database unlinks them (media.game_id
// is "on delete set null") and they stay in the gallery, where each can be deleted on its own.
// A game logged twice is the usual reason to be here, and taking a child's photos with it would
// be the wrong surprise.
function lgConfirmDelete(game){
  const athleteId=game.athlete_id||state.active.id;
  const bg=sheet(H`<h3>Delete this game?</h3>
    <p style="font-size:14px;line-height:1.55;margin:8px 0 0">${esc(fmtDate(game.game_date))}${game.opponent?' vs '+esc(game.opponent):''}. The score, stats and notes are removed from the Journey. Photos from this game stay in the gallery. This cannot be undone.</p>
    <div class="row2" style="margin-top:16px">
      <button class="btn ghost" id="lgDelNo">Keep it</button>
      <button class="btn danger" id="lgDelYes">Delete</button>
    </div>`);
  bg.querySelector('#lgDelNo').onclick=()=>bg.remove();
  bg.querySelector('#lgDelYes').onclick=async e=>{
    const btn=e.currentTarget; btn.disabled=true;
    const remove=async()=>{
      const r=await sb.from('games').delete().eq('id',game.id).eq('athlete_id',athleteId).select('id');
      // Anything still in the outbox for this game: see owForgetGame (js/offline.js). Inside the guard, so an
      // outbox pass under way cannot send a waiting copy of the game between the delete and this.
      if(!r.error && r.data && r.data.length && typeof owForgetGame==='function') await owForgetGame(game.id);
      return r;
    };
    const { data, error }=await (typeof owGameGuard==='function' ? owGameGuard(game.id, remove) : remove());
    // Row-level security refuses a delete silently, as zero rows, so an empty result is a failure too.
    if(error||!data||!data.length){
      if(error){ console.error(error); if(typeof reportError==='function') reportError(error,'journey:deleteGame'); }
      toast('Could not delete that game'); btn.disabled=false; return;
    }
    bg.remove(); toast('Game deleted'); renderApp('journey');
  };
}

function lgDerivedResult(r){
  if(r.our_score==null||r.their_score==null) return r.result==='na'?'na':r.result;
  return r.our_score>r.their_score?'win':r.our_score<r.their_score?'loss':'tie';
}
function lgResultLabel(r){
  const m={win:'Win',loss:'Loss',tie:'Tie',na:''};
  return m[lgDerivedResult(r)]||'';
}

// The commit. Same client id every time, so step 2 is a second upsert on the same row
// and a retry can never create a second game.
async function lgCommit(errEl){
  LG.row.result = lgDerivedResult(LG.row);
  LG.row.sport_key = LG.row.sport_key || LG.sport;
  LG.row.home_away = LG.row.home_away || null;
  const row={ ...LG.row };                    // this game, whatever is opened while it is saving
  if(!navigator.onLine && typeof owQueue==='function'){
    const kept=await owQueue({ kind_op:'game_log', row });
    // The phone can refuse to keep it (storage full, a private window). This went on to "In the book" anyway,
    // over a game that was nowhere.
    if(kept===false){ if(errEl) errEl.textContent='Could not save that with no signal. Try again when you\'re back online.'; return false; }
    LG.saved={ ...(LG.saved||{}), offline:true };
    return true;
  }
  const gameId = LG.row.id||LG.id;
  const save = async()=>{
    const r = await sb.from('games').upsert(row,{ onConflict:'id' });
    // The server now has this game as it is on screen. A copy saved earlier with no signal and still waiting in
    // the outbox is older than this one: sent later, it would be written over it, and the stats and notes added
    // in between would be gone. It is dropped here, inside the guard: an outbox pass that is running at this
    // moment would otherwise reach that copy between the save and the drop and send it.
    if(!r.error && typeof owDropGameEdits==='function') await owDropGameEdits(gameId);
    return r;
  };
  const { error } = await (typeof owGameGuard==='function' ? owGameGuard(gameId, save) : save());
  if(error){
    console.error(error); reportError(error,'logGame:commit');
    if(errEl) errEl.textContent='Could not save. '+(error.message||'');
    return false;
  }
  // And the game is no longer "waiting to sync".
  if(LG.saved&&LG.saved.offline) LG.saved={ ...LG.saved, offline:false };
  return true;
}

// Whether this game is still only on this phone. Asked of the outbox each time and not remembered from step 1: the
// signal can come back while step 2 is open, and the outbox then sends the game without this sheet hearing of it.
// The saved screen went on saying "It will sync when you're back online" about a game that already had, and left
// out its place in the season.
async function lgWaiting(){
  if(!(LG.saved&&LG.saved.offline)) return false;
  if(typeof owQueuedGame!=='function') return true;
  if(await owQueuedGame(LG.row.id||LG.id)) return true;
  LG.saved={ ...LG.saved, offline:false };
  return false;
}

// ===================================================================
//  2 · The rest, optional — the game is already saved by this point
// ===================================================================
function lgStepExtras(){
  const nm=esc(state.active.first_name);
  const presets=statPresetsFor(LG.sport, LG.positions);
  // What the game already has. Every field below opens filled in with it, because Done saves
  // exactly what is on this step: opened blank over an edited game, it would wipe its stats
  // and notes.
  const have=LG.row.stats||{};
  const posLabel=(LG.positions||[]).length
    ? (state.ref?.positions||[]).find(p=>p.code===LG.positions[0]&&p.sport_key===LG.sport)?.name || LG.positions[0]
    : (state.ref?.sports||[]).find(s=>s.key===LG.sport)?.name || '';

  const bg=sheet(H`
    <div class="lg-head">
      <button class="iconbtn" id="lgBack" aria-label="Back">←</button>
      <h3>Anything worth noting?</h3>
      <span class="lg-step">${LG.editing?'Edit':'2 of 2'}</span>
    </div>

    ${presets.length?H`<div class="field">
      <label>${esc(posLabel)}${posLabel?' · ':''}tap to add</label>
      <div class="lg-stats" id="lgStats">
        ${presets.map(k=>H`<div class="lg-stat" data-k="${esc(k)}">
          <span>${esc(k)}</span><input inputmode="${STAT_KEYPAD[k]||'numeric'}" autocomplete="off" placeholder="–" aria-label="${esc(k)}" value="${esc(have[k]??'')}"/></div>`).join('')}
      </div>
      <button class="btn sm ghost" id="lgOther" style="margin-top:9px">＋ Other</button>
      <div id="lgOtherRows"></div>
    </div>`:H`<div class="field"><label>Stats</label><div id="lgOtherRows"></div>
      <button class="btn sm ghost" id="lgOther">＋ Add a stat</button></div>`}

    <div class="field">
      <label for="lgNote">One thing ${nm} did well</label>
      <textarea id="lgNote" rows="2" placeholder="Broke two tackles on the counter.">${esc(LG.row.notes||'')}</textarea>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">${nm} will read this in ten years. Skip it if you're not up to it.</p>
    </div>

    <div class="field">
      <label for="lgImprove">One thing to work on</label>
      <textarea id="lgImprove" rows="2" placeholder="Ball security in traffic.">${esc(LG.row.note_improve||'')}</textarea>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Just for you — it shapes next week's plan.</p>
    </div>

    <div class="field"><label>Photos &amp; video</label>
      <input id="lgFiles" type="file" accept="image/*,video/*" multiple/>
      <p style="font-size:11.5px;color:var(--muted);margin:6px 2px 0">Photos stay private to your household and anyone you invite.</p></div>

    <div class="err" id="lgErr2"></div>
    <div class="row2">
      <button class="btn ghost" id="lgSkip">Skip</button>
      <button class="btn amber" id="lgDone">Done</button>
    </div>`);

  const picker=bg.querySelector('#lgFiles');
  // Back from step 1. A file field can only be filled in through a DataTransfer.
  if(LG.files.length && typeof DataTransfer==='function'){
    const again=new DataTransfer(); LG.files.forEach(f=>again.items.add(f)); picker.files=again.files;
  }
  // What was typed and chosen here is there again after a look at the score. It was thrown away without a word.
  bg.querySelector('#lgBack').onclick=()=>{ collect(); LG.files=[...picker.files]; bg.remove(); LG.step=1; lgRender(); };
  const otherRows=bg.querySelector('#lgOtherRows');
  const addOther=(k,v)=>{ const d=document.createElement('div'); d.className='row2'; d.style.marginTop='8px';
    d.innerHTML='<input class="ok" aria-label="Stat name" placeholder="Stat"/><input class="ov" aria-label="Stat value" placeholder="Value"/>';
    otherRows.appendChild(d);
    if(k!=null){ d.querySelector('.ok').value=k; d.querySelector('.ov').value=v; } };
  bg.querySelector('#lgOther').onclick=()=>addOther();
  // A stat the game already has that is not one of the presets above goes back in as its own
  // row, so it is still there after Done.
  Object.entries(have).filter(([k])=>!presets.includes(k)).forEach(([k,v])=>addOther(k,v));

  const collect=()=>{
    const stats={};
    bg.querySelectorAll('.lg-stat').forEach(s=>{
      const v=s.querySelector('input').value.trim();
      if(v) stats[s.dataset.k]=v;
    });
    otherRows.querySelectorAll('.row2').forEach(r=>{
      const k=r.querySelector('.ok').value.trim(), v=r.querySelector('.ov').value.trim();
      if(k&&v) stats[k]=v;
    });
    LG.row.stats=stats;
    LG.row.notes=bg.querySelector('#lgNote').value.trim()||null;
    LG.row.note_improve=bg.querySelector('#lgImprove').value.trim()||null;
  };

  // Done, Skip and ← are three ways out of the same step. Only the one tapped was switched off, and Skip tapped while a
  // photo was going up sent every photo a second time.
  const busy=on=>['#lgDone','#lgSkip','#lgBack'].forEach(id=>{ bg.querySelector(id).disabled=on; });
  const finish=async(e,withExtras)=>{
    const errEl=bg.querySelector('#lgErr2'); errEl.textContent='';
    // Which game the files belong to, and which child. A clip can take minutes to go up. Another game logged in the
    // meantime got the ones that had not gone up yet, and so did another child who was open by then.
    const gameId=LG.id, takenOn=LG.row.game_date, editing=LG.editing, athleteId=LG.row.athlete_id||state.active.id;
    if(withExtras) collect();
    e.target.innerHTML='<span class="spinner" role="status" aria-label="Loading"></span>'; busy(true);
    if(withExtras){
      const ok=await lgCommit(errEl);
      if(!ok){ e.target.innerHTML='Done'; busy(false); return; }
    }
    // Media never blocks the save — the row is already committed. Failures become a
    // queued retry, which is what owQueueMedia is for.
    // One file over the limit used to stop every file in the choice from being added, and the line that said so
    // was written into a sheet that closed in the same breath, so nobody ever read it. The files within the limit
    // are added now, and the ones left out are named on the screen that follows.
    const chosen=[...picker.files];
    const tooBig=chosen.filter(f=>f.size>MEDIA_MAX), files=chosen.filter(f=>!(f.size>MEDIA_MAX));
    let queued=0, held=0, lost=0;
    if(files.length){
      try{
        // With no signal uploadMedia puts the files in the outbox itself and does not throw.
        // Those are the "still uploading" ones; a file only held back for Wi-Fi is said apart,
        // by this flow and not by a toast of uploadMedia's that the next message would replace.
        const up=await uploadMedia(files,{gameId,takenOn,athleteId,quiet:true});
        if(up){ held=up.heldForWifi||0; queued=Math.max(0,(up.queued||0)-held); }
      }
      catch(err){
        console.error(err);
        // Only the files not dealt with yet (err.pending). This queued every file again, so
        // with no signal each photo sat in the outbox twice and uploaded twice, and a file
        // that had already gone up before the failure went up a second time.
        const pending=(err&&err.pending)||files;
        // What uploadMedia had put in the outbox before it failed is waiting as well (err.queued).
        held=(err&&err.heldForWifi)||0;
        const already=Math.max(0,((err&&err.queued)||0)-held);
        let later=0;
        if(typeof owQueueMedia==='function'){
          const r=await owQueueMedia(pending,{gameId,takenOn,athleteId,force:true});
          later=r.queued||0;
        }
        queued=already+later;
        // Neither uploaded nor kept for later. Nothing used to be said, and the photo was simply gone.
        lost=Math.max(0,pending.length-later);
      }
    }
    const left=[];
    if(tooBig.length) left.push(tooBig.length===1?'“'+tooBig[0].name+'” is over 100 MB and was not added':tooBig.length+' files are over 100 MB and were not added');
    if(lost) left.push(lost===1?'1 file could not be added':lost+' files could not be added');
    const gone=bg.isConnected===false;
    bg.remove();
    // An edit ends here. The saved screen counts the season's games ("Game 7, in the book"),
    // which says nothing true about a game that was already in it. So does a sheet closed while the files went up:
    // the saved screen would open by itself.
    if(editing||gone){
      // With no signal the change is in the outbox, and Journey cannot be read back to show it.
      const waiting=await lgWaiting();
      const said=[editing?'Game updated':'Game saved'];
      if(waiting) said.push('It will sync when you\'re back online');
      else if(queued) said.push(`${queued} file${queued===1?'':'s'} still uploading`);
      if(held) said.push(wifiHoldNote(held));
      toast(said.concat(left).join('. '));
      if(!waiting) showSaved('journey',gone);
      return;
    }
    // Added to what step 1 recorded, not in place of it. Replacing it dropped { offline:true },
    // and the saved screen then left out "It will sync when you're back online".
    LG.saved={ ...(LG.saved||{}), queued, held, left };
    LG.step=3; lgRender();
  };
  bg.querySelector('#lgSkip').onclick=e=>finish(e,false);
  bg.querySelector('#lgDone').onclick=e=>finish(e,true);
}

// ===================================================================
//  3 · Saved — a toast wastes the best moment in the app
// ===================================================================
async function lgStepSaved(){
  const nm=esc(state.active.first_name);
  const r=LG.row;
  let seasonCount=null, total=null;
  const waiting=await lgWaiting();
  // The count is only known when the read came back. The error was not read, so a failed read
  // (or no signal) counted as zero games and the screen said "Game 0, in the book" and "0th
  // game". A game that is still in the outbox is not in the count either, so then there is no
  // number at all and the screen is worded without one.
  if(!waiting){
    try{
      const { data, error } = await sb.from('games').select('id,season').eq('athlete_id',r.athlete_id||state.active.id);
      if(!error&&data){
        total=data.length;
        if(r.season) seasonCount=data.filter(g=>g.season===r.season).length;
      }
    }catch(e){}
  }
  const n = (seasonCount ?? total) || null;
  const ordinal = x => { if(x==null) return ''; const s=['th','st','nd','rd'], v=x%100; return x+(s[(v-20)%10]||s[v]||s[0]); };
  const scoreStr=(r.our_score!=null&&r.their_score!=null)?`${r.our_score}–${r.their_score}`:'';
  const rl={win:'Win',loss:'Loss',tie:'Tie',na:'Logged'}[lgDerivedResult(r)];
  const statEntries=Object.entries(r.stats||{});

  const bg=sheet(H`
    <div class="lg-saved">
      <div class="tick">✓</div>
      <h3>${n!=null?`Game ${n}, in the book.`:'In the book.'}</h3>
      <p>${n!=null&&r.season
        ? H`That's ${nm}'s ${esc(ordinal(n))} game logged in ${esc(r.season)}.`
        : H`${nm}'s game is saved.`}${waiting?' It will sync when you\'re back online.':''}</p>
    </div>

    <div class="gcard" style="margin-top:16px">
      <div class="gh"><div style="min-width:0">
        <div class="score">${scoreStr||'Game'}</div>
        <div class="meta">${esc(fmtDate(r.game_date))}${r.opponent?' · vs '+esc(r.opponent):''}${r.home_away?' · '+esc(r.home_away):''}</div>
      </div><span class="result-badge r-${lgDerivedResult(r)}">${rl}</span></div>
      ${statEntries.length?`<div class="statchips">${statEntries.map(s=>`<span class="statchip">${esc(s[0])} <b>${esc(s[1])}</b></span>`).join('')}</div>`:''}
      ${r.notes?`<p style="font-size:13px;margin:10px 0 0;line-height:1.5">${esc(r.notes)}</p>`:''}
    </div>

    ${LG.saved&&LG.saved.queued?H`<div class="teach" style="margin-top:14px"><div class="ic">📶</div><div>
      <h4>${LG.saved.queued} file${LG.saved.queued===1?'':'s'} still uploading</h4>
      <p>The signal dropped — nothing is lost. They're on your phone and we'll finish next time you open the app on Wi-Fi. You don't have to stand here.</p></div></div>`:''}
    ${LG.saved&&LG.saved.held?H`<div class="teach" style="margin-top:14px"><div class="ic">📶</div><div>
      <h4>${LG.saved.held===1?'1 large file is waiting for Wi-Fi':LG.saved.held+' large files are waiting for Wi-Fi'}</h4>
      <p>Kept back so ${LG.saved.held===1?'it doesn\'t':'they don\'t'} use your mobile data. Nothing is lost: we'll send ${LG.saved.held===1?'it':'them'} next time you open the app on Wi-Fi. To send ${LG.saved.held===1?'it':'them'} sooner, tap Send now on the Journey.</p></div></div>`:''}
    ${LG.saved&&LG.saved.left&&LG.saved.left.length?H`<p class="muted-note" role="status" style="text-align:left;margin:12px 2px 0">${esc(LG.saved.left.join('. '))}. The game is saved. You can add photos to it from the Journey.</p>`:''}

    <div class="card app-pad" style="margin-top:14px">
      <div class="grow" style="border:none;padding:0"><div class="gi">★</div>
        <div class="gt"><b>Was this a first?</b><span>Mark it as a milestone so it doesn't get lost among the games.</span></div></div>
      <button class="btn sm amber" id="lgMile" style="margin-top:12px">Add milestone</button>
    </div>

    <button class="btn ghost" id="lgJourney" style="margin-top:14px">See the journey</button>`);

  bg.querySelector('#lgMile').onclick=()=>{ bg.remove(); openAddMilestone(r.game_date); };
  bg.querySelector('#lgJourney').onclick=()=>{ bg.remove(); renderApp('journey'); };
}
