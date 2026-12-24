// ===================================================================
//  GROWTH — the active goal, and the number that proves it's working
// ===================================================================
// Design handoff, app screens §5. The goal leads, paired with the one measurement
// that evidences it; measurements become trend bars; goals sit underneath. A parent
// opens this screen for a number, not for a list of intentions.

// Which metric best evidences which goal. Deliberately small — an unmapped goal falls
// back to the label on its own rather than showing an unrelated number, which would be
// worse than showing none.
const GOAL_METRIC = {
  speed:'dash_40', agility:'shuttle', strength:'broad_jump', endurance:'plank_hold',
  catching:'catch_pct', footwork:'shuttle',
  // confidence and iq have no honest number. They stay unmapped on purpose.
};

// The empty state suggests things worth measuring for THIS age, not the whole metrics
// table. Weight is deliberately absent under 13 — see the note in ARCHITECTURE.md.
// It stays available under "+ Record"; it is simply never suggested.
const SUGGEST_METRICS = {
  littles: ['height','broad_jump'],
  youth:   ['dash_40','height','broad_jump','shuttle'],
  preteen: ['dash_40','height','broad_jump','shuttle'],
  teen:    ['dash_40','height','broad_jump','shuttle','vertical'],
  older:   ['dash_40','height','broad_jump','shuttle','vertical'],
};
const METRIC_HINT = {
  dash_40:'Same stretch of grass, every time', height:'Once a month is plenty',
  broad_jump:'Power, without a gym', shuttle:'Change of direction, 5-10-5',
  vertical:'Standing reach to peak', plank_hold:'Core, held not counted',
  catch_pct:'Out of 20 throws', weight:'Ask your pediatrician first',
};
const METRIC_GLYPH = { dash_40:'40', height:'Ht', broad_jump:'▮', shuttle:'↕',
  vertical:'▲', plank_hold:'⏱', catch_pct:'%', weight:'lb' };

function metricMeta(key){ return (state.ref&&state.ref.metrics||[]).find(m=>m.key===key)||null; }
// A scan saves outputs that have no row in the metrics table (reaction_time, hip_width, the
// left_/right_ lengths). This used to fall back to the raw key, so Growth listed a measurement
// called "left_shoulder_hip_length". Use the label the app already has for that output, and
// failing that the key in plain words.
function metricName(key){
  const name=(metricMeta(key)||{}).name
    || (typeof BODY_OUTPUTS!=='undefined' && BODY_OUTPUTS[key] && BODY_OUTPUTS[key].label)
    || (typeof BI_LABELS!=='undefined' && BI_LABELS[key]);
  if(name) return name;
  const words=String(key??'').replace(/_/g,' ').trim();
  return words ? words[0].toUpperCase()+words.slice(1) : '';
}
// Which way is better. The metrics table answers for the metrics it lists. Reaction time is not
// listed, so nothing said lower is better and a faster reaction was drawn as "▼" while a slower
// one read "▲ better". Until it has a row, the app answers for it here.
const LOWER_IS_BETTER_UNLISTED = { reaction_time:true };
function metricLowerIsBetter(key){
  const m=metricMeta(key);
  return m ? !!m.lower_is_better : !!LOWER_IS_BETTER_UNLISTED[key];
}
// Body size is described, never judged. A child's height, weight and the lengths a scan estimates are not
// "better" when they go up or worse when they go down, and the metrics table cannot say so: it has one
// column, lower_is_better, and false there reads as "higher is better". So a child who gained three pounds was
// shown a green "▲ better 3 lb" and one who lost them a "▼". These readings get the change and nothing else.
function metricIsBodySize(key){
  return key==='height' || key==='weight' || key==='sitting_height' || (typeof BODY_OUTPUTS!=='undefined' && !!BODY_OUTPUTS[key]);
}
// The chip beside a measurement: how the latest reading compares with the last one taken the same way.
function changeChip(key, latest, prev, unit){
  const cur=Number(latest.value), prv=Number(prev.value);
  const diff=Math.round(Math.abs(cur-prv)*100)/100, u=unit?' '+esc(unit):'';
  // The same number twice used to read "▼ 0", a down arrow for nothing having moved.
  if(diff===0) return '<span class="pill flat">no change</span>';
  if(metricIsBodySize(key)) return `<span class="pill flat">${cur>prv?'+':'−'}${diff}${u}</span>`;
  const better = metricLowerIsBetter(key) ? cur<prv : cur>prv;
  return `<span class="pill ${better?'good':'flat'}">${better?'▲ better':'▼'} ${diff}${u}</span>`;
}

// Height in inches reads as a number nobody uses out loud. 54 -> 4′ 6″, 59.5 -> 4′ 11.5″. Rounding the inches by
// themselves printed 59.5 as 4′ 12″, which is no height at all, and dropped the half inch the parent had measured.
function fmtMeasure(key, value, unit){
  const n=Math.round(Number(value)*100)/100;
  if(key==='height' && unit==='in' && n>=24) return Math.floor(n/12)+'′ '+Math.round(n%12*100)/100+'″';
  return n+(unit?' '+unit:'');
}

// Last five readings for one metric, oldest→newest, scaled to that metric's OWN
// min/max. Scaling to zero would make a 7.9s and an 8.1s dash look identical; scaling
// to the range is what makes a 0.2s improvement visible at all.
//
// Taller ALWAYS means better. On a lower-is-better metric the scale is inverted —
// without that, a kid whose 40 went 8.6 → 7.9 sees his best time drawn as the
// shortest bar, which reads as getting worse. That is the whole screen backwards.
// Two readings are only a trend if they measured the same thing the same way. The teach
// card under these bars says "same test, same conditions"; this is what makes that true
// rather than advice. A vertical recorded in inches and later in centimetres, or a dash
// hand-timed and later app-timed, or a sprint on grass and later on track, are different
// quantities — charting them together produces a confident arrow pointing at nothing.
//
// Deliberately strict about nulls: a reading with no recorded conditions is not assumed
// to match one that has them. Body scans already work this way via scanCompatibility();
// this is the same rule for measurements a parent enters.
function sameMeasure(v){ const s=String(v??'').trim().toLowerCase(); return s; }
function movementComparable(a, b){
  if(!a || !b) return false;
  return a.metric_key===b.metric_key
    && sameMeasure(a.unit)===sameMeasure(b.unit)
    && sameMeasure(a.source)===sameMeasure(b.source)
    && sameMeasure(a.conditions)===sameMeasure(b.conditions);
}
// The readings from `list` that can honestly sit on one chart with the most recent one. One for each day: the later of
// two is the one that counts, and the other is not something to compare with. A slip of 95 inches put right to 59 said
// the child had lost 36, and stood in the chart between the real ones.
function comparableRun(list){
  if(!list || !list.length) return [];
  const latest=list[0], days=new Set();
  return list.filter(m=>movementComparable(m,latest) && Number.isFinite(Number(m.value))
    && !(m.measured_on && days.has(m.measured_on)) && days.add(m.measured_on));
}

function trendBars(list, lowerIsBetter){
  const pts=comparableRun(list).slice(0,5).reverse().map(m=>Number(m.value));
  if(pts.length<2) return '';                     // one reading is not a trend
  const min=Math.min(...pts), max=Math.max(...pts), span=(max-min)||1;
  return `<div class="bars">${pts.map((v,i)=>{
    const norm = lowerIsBetter ? (max-v)/span : (v-min)/span;
    const h=18+Math.round(norm*82);               // floor so the worst reading is still a bar
    const last=i===pts.length-1;
    return `<i style="height:${h}%" class="${last?'on':''}"></i>`;
  }).join('')}</div>`;
}

async function screenGrowth(){
  logUsageEvent('view_growth');
  const a=state.active; const age=ageFrom(a.birthdate); const band=ageBand(age);
  // Every reading, newest first, read in pages. This used to take only the newest 60 rows. One
  // body scan writes up to 25, so after two or three scans the height, weight and dash rows fell
  // out of the window: the hero went back to "Time one…", the height-for-age card vanished and
  // Pop Warner asked for a weight that was already recorded. created_at and id break ties so
  // same-day readings keep one order from page to page. A failed page throws, and the screen
  // offers Retry, because part of the record must never be shown as all of it.
  const everyMeasurement=async()=>{
    const rows=[];
    for(let offset=0;;offset+=500){
      const {data,error}=await sb.from('measurements').select('*').eq('athlete_id',a.id)
        .order('measured_on',{ascending:false}).order('created_at',{ascending:false}).order('id',{ascending:false})
        .range(offset,offset+499);
      if(error) throw error;
      rows.push(...(data||[]));
      if(!data || data.length<500) break;
    }
    return {data:rows};
  };
  const loaded = await Promise.all([
    sb.from('goals').select('*').eq('athlete_id',a.id).order('created_at'),
    everyMeasurement(),
    // The count is asked for because the line under this screen read "60 sessions logged" for
    // anyone with more than the 60 rows fetched here.
    sb.from('sessions').select('done_on,title',{count:'exact'}).eq('athlete_id',a.id).order('done_on',{ascending:false}).limit(60),
    sb.from('athlete_sports').select('sport_key,is_primary,age_cutoff_md,pw_ball_carrier_lb').eq('athlete_id',a.id),
    // sex + parent heights drive the maturity card. Read fresh rather than from
    // state.active, which is cached from a login that predates these columns.
    sb.from('athletes').select('sex_at_birth,mother_height_in,father_height_in,birthdate')
      .eq('id',a.id).maybeSingle(),
    sb.from('coach_updates').select('kind,body,created_at').eq('athlete_id',a.id)
      .order('created_at',{ascending:false}).limit(1),
    sb.from('games').select('game_date,opponent').eq('athlete_id',a.id).order('game_date',{ascending:false}).order('created_at',{ascending:false}).limit(1),
    sb.from('milestones').select('milestone_date,title').eq('athlete_id',a.id).order('milestone_date',{ascending:false}).order('created_at',{ascending:false}).limit(1),
  ]);
  // A failed read looks like an empty one, and this screen then asked for a goal that was already set and counted no
  // sessions. The last three only point to other screens, so those may be missing.
  loaded.forEach((r,i)=>{ if(r.error){ if(i<5) throw r.error; console.error(r.error); } });
  const [{data:goals},{data:meas},{data:sess,count:sessCount},{data:sports},{data:grow},{data:coachUp},{data:games},{data:miles}] = loaded;
  const latestCoachUp = (coachUp||[])[0] || null;
  const sessTotal = Number.isInteger(sessCount) ? Math.max(sessCount,(sess||[]).length) : (sess||[]).length;
  const latestGame=(games||[])[0]||null, latestMile=(miles||[])[0]||null;
  const journeyLatest=latestMile&&(!latestGame||latestMile.milestone_date>=latestGame.game_date)
    ? {kind:'milestone',date:latestMile.milestone_date,title:latestMile.title}
    : latestGame ? {kind:'game',date:latestGame.game_date,title:'Game'+(latestGame.opponent?' vs '+latestGame.opponent:'')} : null;
  const primary=(sports||[]).find(s=>s.is_primary)||(sports||[])[0];
  state.activeSportKey=primary?.sport_key||state.activeSportKey||'general'; setAppBg();

  // Growth & maturation. Arithmetic on self-reported numbers only — see js/maturity.js
  // for why there is no body scan here, and no early/late maturity band.
  const mat = maturityReport({ ...(grow||{}), birthdate:(grow&&grow.birthdate)||a.birthdate },
                             meas||[], primary||null);

  const byMetric={}; (meas||[]).forEach(m=>{ (byMetric[m.metric_key]=byMetric[m.metric_key]||[]).push(m); });
  const metricKeys=Object.keys(byMetric);

  // Pop Warner division/position guidance — football only, and only as far as the
  // national matrix can honestly go. See js/pop-warner.js for why there's no single
  // ball-carrier cutoff baked in here.
  const pwWeight = byMetric.weight && byMetric.weight[0] ? Number(byMetric.weight[0].value) : null;
  const pwDivisions = primary?.sport_key==='football' ? pwEligibleDivisions(age, pwWeight) : [];
  const pwLimit = primary?.pw_ball_carrier_lb!=null ? Number(primary.pw_ball_carrier_lb) : null;
  const pwNote = primary?.sport_key==='football' ? pwPositionNote(pwWeight, pwLimit, a.first_name) : '';
  const active=(goals||[]).filter(g=>g.status==='active');
  const lead=active[0]||null;
  const leadKey=lead?GOAL_METRIC[lead.key]:null;
  const leadList=leadKey?byMetric[leadKey]:null;

  // "since March" — when the record actually starts, not when the account was made
  const firstOn=(meas||[]).length?(meas[meas.length-1].measured_on):null;
  const sinceLabel=firstOn
    ? new Date(firstOn+'T00:00:00').toLocaleDateString(undefined,{month:'long'})
    : null;

  // ---- the hero: the goal, and the number that evidences it ----
  let heroBody;
  if(!lead){
    heroBody = H`<p class="gh-empty">No active goal yet. Pick one and the week starts building around it — and this screen starts tracking whether it's working.</p>
      <button class="btn sm amber" id="heroGoal">Choose a goal</button>`;
  } else if(leadList && leadList.length){
    const latest=leadList[0];
    // Same rule as the trend bars below: the hero number is the one a parent reads first,
    // so it must not claim an improvement over a reading taken a different way.
    const prev=comparableRun(leadList)[1];
    const mm=metricMeta(leadKey)||{}, lower=metricLowerIsBetter(leadKey);
    let delta='';
    if(prev){
      const cur=Number(latest.value), prv=Number(prev.value);
      const better = lower ? cur<prv : cur>prv;
      const diff=Math.round(Math.abs(cur-prv)*100)/100;
      // "0.4s faster" reads right for a time; "2in more" reads right for a distance.
      const word = lower ? (better?'faster':'slower') : (better?'more':'less');
      delta = `<span class="gh-delta ${better?'up':'down'}">${diff}${esc(mm.unit||'')} ${word}</span>`;
    }
    heroBody = H`<div class="gh-num"><b>${esc(String(Math.round(Number(latest.value)*100)/100))}</b><span>${esc(mm.unit||'')}</span></div>
      <div class="gh-meta">${esc(metricName(leadKey))}${delta?' · '+delta:''}</div>`;
  } else {
    const suggest=leadKey?metricName(leadKey):null;
    heroBody = H`<p class="gh-empty">${suggest
      ? H`Time one <b>${esc(suggest.toLowerCase())}</b> today and you've got a starting line. Everything after that is progress you can see.`
      : H`This one isn't a number — you'll see it on the field before you see it here. Keep the week going.`}</p>
      ${suggest?H`<button class="btn sm amber" id="heroRecord">Record ${esc(a.first_name)}'s first ${esc(suggest.toLowerCase())}</button>`:''}`;
  }

  const suggestions=(SUGGEST_METRICS[band]||SUGGEST_METRICS.youth).filter(k=>!metricKeys.includes(k));

  $("#screen").innerHTML = H`
    ${topBar(`Progress${sinceLabel?` · since ${sinceLabel}`:''}`)}
    <div class="app-pad" style="padding-top:6px">
      ${playbookPath('growth')}
      <button class="btn ghost" id="growthInsights" style="margin-bottom:14px;width:100%">Body Insights · compare measurements & export →</button>

      <div class="ghero">
        <div class="k">Working toward</div>
        <h2>${lead?esc(lead.label):'Nothing set yet'}</h2>
        ${heroBody}
      </div>

      ${metricKeys.length?H`
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div class="sec-title">Measurements</div>
        <button class="btn sm ghost" id="addMeas">＋ Record</button>
      </div>
      <div class="card app-pad">
        ${metricKeys.map(k=>{
          const list=byMetric[k], latest=list[0], mm=metricMeta(k)||{}, lower=metricLowerIsBetter(k);
          // Compare against the most recent reading taken the same way, not simply the
          // row before it. If there is no comparable one, say so instead of an arrow.
          const run=comparableRun(list), prev=run[1], earlier=list.some(m=>m.measured_on!==latest.measured_on);
          let chip='';
          if(prev){
            // The unit is the reading's own when the metrics table has no row for it (a scan output, a reaction
            // time), so the chip no longer reads "▲ better 0.4" with nothing after the number.
            chip=changeChip(k, latest, prev, mm.unit||latest.unit||'');
          } else if(earlier){
            chip=`<span class="pill flat">not compared</span>`;     // why is said under it
          }
          const bars=trendBars(list, lower);
          const oldest=run[Math.min(run.length,5)-1]||latest;
          return H`<div class="mtrend" data-measure-history="${esc(k)}" role="button" tabindex="0" aria-label="${esc(metricName(k))}: every reading">
            <div class="mt-h"><span class="mt-n"><b>${esc(metricName(k))}</b>${chip}</span>
              <span class="mt-v">${esc(fmtMeasure(k,latest.value,latest.unit||mm.unit))}</span></div>
            ${bars?H`${bars}<div class="mt-x"><span>${esc(new Date(oldest.measured_on+'T00:00:00').toLocaleDateString(undefined,{month:'short'}))}</span><span>${esc(new Date(latest.measured_on+'T00:00:00').toLocaleDateString(undefined,{month:'short'}))}</span></div>`
                 :`<div class="mt-x"><span>${run.length>1?'':(earlier
                     ? 'Earlier readings used a different unit, timing method or conditions — measure the same way again to see a trend'
                     : 'One reading — measure again in a few weeks to see a trend')}</span></div>`}
          </div>`;
        }).join('')}
      </div>
      <div class="teach" style="margin-top:14px"><div class="ic">📐</div><div>
        <h4>Same test, same conditions</h4>
        <p>Every few weeks is plenty. The trend is the point — one number means nothing.</p></div></div>
      ${growthCard(mat, a)}`
      :H`
      <div class="sec-title">Worth tracking for ${age!=null?'a '+age+'-year-old':'this age'}</div>
      <div class="card app-pad">
        ${suggestions.map(k=>H`<div class="grow"><div class="gi mglyph">${esc(METRIC_GLYPH[k]||'•')}</div>
          <div class="gt"><b>${esc(metricName(k))}</b><span>${esc(METRIC_HINT[k]||'')}</span></div>
          <button class="btn sm ghost" data-rec="${esc(k)}" aria-label="Record ${esc(metricName(k))}">＋</button></div>`).join('')}
        <div style="display:flex;gap:8px;margin-top:12px">
          <button class="btn sm ghost" id="addMeas" style="flex:1">Something else ›</button>
        </div>
      </div>
      ${age!=null&&age<13?`<p class="muted-note" style="margin-top:10px">No weigh-ins suggested for under-13s. Ask your pediatrician before tracking weight.</p>`:''}`}

      ${maturityOffsetPrompt(mat,a)}
      ${growthPrompt(mat)}

      <div class="section-head">
        <div class="sec-title">Goals</div>
        <button class="btn sm ghost" id="addGoal">＋ Goal</button>
      </div>
      <div class="card app-pad">
        ${(goals&&goals.length)?goals.map(g=>H`
          <div class="grow"><div class="gi">${g.status==='achieved'?'🏆':(g.type==='physical'?'💪':'🎯')}</div>
            <div class="gt"><b style="${g.status==='achieved'?'opacity:.6':''}">${esc(g.label)}</b><span>${esc(g.type)} · ${esc(g.status)}</span></div>
            <div style="display:flex;gap:6px">
              ${g.status==='active'?`<button class="btn sm ghost" data-achieve="${esc(g.id)}" title="Mark achieved" aria-label="Mark achieved: ${esc(g.label)}">✓</button>`:''}
              <button class="btn sm ghost" data-delgoal="${esc(g.id)}" title="Remove" aria-label="Remove goal: ${esc(g.label)}">✕</button>
            </div></div>`).join('')
          :`<p class="empty">No goals yet — add one to shape the week.</p>`}
      </div>

      <!-- The trigger itself now lives on its own tab (Scan) so it isn't crammed onto
           Growth alongside everything else — but the POINTER stays here, because these
           numbers still land right back in this screen's trend bars the moment they're
           saved. Editors only: a grandparent with family view cannot give a release for
           someone else's child. -->
      ${state.canEdit?H`<div class="card app-pad" style="margin-top:10px">
        <div class="navrow" id="growToScan" role="button" tabindex="0">
          <div class="gi"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="2" y="8" width="20" height="8" rx="2"/><path d="M6 8v3M10 8v5M14 8v3M18 8v5"/></svg></div>
          <div class="gt"><b>Body scan & vertical jump</b>
            <span>Four photos or a short video, measured on this phone — never uploaded, never saved.</span>
            </div><i>›</i></div>
      </div>`:''}

      ${state.canEdit?H`<div class="card app-pad" style="margin-top:10px">
        <div class="navrow" id="growToCoach" role="button" tabindex="0">
          <div class="gi">🎓</div>
          <div class="gt"><b>Team Connect</b>
            <span>${latestCoachUp
              ? esc(latestCoachUp.body.length>72 ? latestCoachUp.body.slice(0,72)+'…' : latestCoachUp.body)
              : 'Invite a coach or trainer you already work with — stats only, plus updates from them.'}</span>
            </div><i>›</i></div>
      </div>`:''}

      <div class="connection-card" id="growthToJourney" role="button" tabindex="0">
        <div><span class="connection-k">Journey</span>
          <b>${journeyLatest?esc(journeyLatest.title):`Start ${esc(a.first_name)}'s sports story`}</b>
          <small>${journeyLatest?esc(fmtDate(journeyLatest.date)):'Games, milestones, photos and videos live together.'}</small>
        </div><i>›</i>
      </div>

      ${primary?.sport_key==='football'?H`<div class="sec-title" style="margin-top:18px">Pop Warner divisions</div>
      <div class="card app-pad">
        ${pwWeight==null
          ?H`<p class="empty">Record a weight above and this shows which division${age!=null?' fits a '+age+'-year-old':''} at that weight.</p>`
          : pwDivisions.length
            ?pwDivisions.map(d=>H`<div class="mrow"><span>${esc(d.label)}${d.via==='older-lighter'?' (older/lighter)':''}</span>
                <b>${esc(pwDivisionRange(d,d.via))}</b></div>`).join('')
            :H`<p class="empty">${esc(String(pwWeight))} lb at age ${age} doesn't land in a standard division band —
                check the current matrix with your league; birth-date cutoffs shift each season.</p>`}
        <p style="font-size:12.5px;line-height:1.55;color:var(--muted);margin:${pwWeight==null?0:12}px 2px 0">${esc(pwNote)}</p>
      </div>`:''}

      ${MARKETPLACE_ENABLED?H`<div class="card app-pad" id="mpBanner" style="cursor:pointer;margin-top:14px">
        <div class="grow" style="border:none;padding:0"><div class="gi">🔎</div>
          <div class="gt"><b>Find a Pro Trainer</b><span>Book a verified coach for ${esc(a.first_name)}.</span></div>
          <span class="pill">Browse ›</span></div>
      </div>`:''}

      ${(sess||[]).length?`<p class="muted-note" style="margin-top:16px">${sessTotal} session${sessTotal===1?'':'s'} logged, most recently ${esc(fmtDate(sess[0].done_on))}.</p>`:''}
    </div>`;
  bindTop();
  bindPlaybookPath();
  $("#growthInsights").onclick=()=>renderApp('insights');
  { const b=$("#addGoal"); if(b) b.onclick=()=>openAddGoal(goals||[]); }
  { const b=$("#heroGoal"); if(b) b.onclick=()=>openAddGoal(goals||[]); }
  { const b=$("#growAsk"); clickableCard(b,()=>openGrowthInputs(grow||{}, primary||null)); }
  { const b=$("#phvEstimate"); clickableCard(b,()=>openMaturityInputs({...(grow||{}),birthdate:(grow&&grow.birthdate)||a.birthdate},meas||[])); }
  // `a` is the athlete this screen is rendering — the subject of the scan, and the row
  // measurements will be written against.
  { const s=$("#growToScan");
    if(s){ const open=()=>renderApp('scan');
      s.onclick=open; s.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } }; } }
  { const s=$("#growToCoach");
    if(s){ const open=()=>openTeamConnect(a);
      s.onclick=open; s.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } }; } }
  // Predicted height stays folded until asked for — same idiom as the other collapsers.
  { const t=$("#phToggle"), l=$("#phBody");
    if(t&&l){ const go=()=>{ const open=l.hidden; l.hidden=!open;
        t.setAttribute('aria-expanded',String(open)); t.classList.toggle('open',open); };
      t.onclick=go; t.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); go(); } }; } }
  { const b=$("#addMeas"); if(b) b.onclick=()=>openAddMeasure(); }
  // Tap a measurement to see every reading, and to delete one.
  $("#screen").querySelectorAll('[data-measure-history]').forEach(el=>clickableCard(el,()=>openMeasureHistory(el.dataset.measureHistory)));
  { const b=$("#heroRecord"); if(b&&leadKey) b.onclick=()=>openAddMeasure(leadKey); }
  { const b=$("#mpBanner"); clickableCard(b,openMarketplace); }
  { const j=$("#growthToJourney"); clickableCard(j,()=>renderApp('journey')); }
  $("#screen").querySelectorAll('[data-rec]').forEach(b=>b.onclick=()=>openAddMeasure(b.dataset.rec));
  // Achieving keeps the goal in the record; removing takes it out of the plan entirely.
  $("#screen").querySelectorAll('[data-achieve]').forEach(b=>b.onclick=async()=>{
    b.disabled=true;
    const { error }=await sb.from('goals').update({status:'achieved'}).eq('id',b.dataset.achieve);
    if(error){ console.error(error); reportError(error,'growth:achieve'); toast('Could not update'); b.disabled=false; return; }
    toast('Goal achieved 🏆'); showSaved('growth',b.isConnected===false);
  });
  $("#screen").querySelectorAll('[data-delgoal]').forEach(b=>b.onclick=async()=>{
    b.disabled=true;
    const { error }=await sb.from('goals').delete().eq('id',b.dataset.delgoal);
    if(error){ console.error(error); reportError(error,'growth:delgoal'); toast('Could not remove'); b.disabled=false; return; }
    toast('Goal removed'); showSaved('growth',b.isConnected===false);
  });
}

// ---- PROFILE ----
