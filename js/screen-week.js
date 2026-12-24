// ===================================================================
//  WEEK — one thing today, the week underneath
// ===================================================================
// Shape (design handoff, app screens §2): today's activity owns the top and the only
// primary button on the screen; the seven days follow; strength / speed / fuel collapse
// into a single reference row. Days can be checked off. A day that passes unchecked
// REBALANCES into the next open day instead of turning red, and the streak counts
// weeks, never days — a day-level streak makes a rest day read as a loss, which is the
// opposite of everything else this app says.

// ---- the week's reads, checked, and kept for when there is no signal ----
// screenWeek() used to look at the error of only one of its six reads. On a dropped connection
// the other five came back empty and were drawn as the truth: a child with no sport, a generic
// plan and no ticks, which was then saved over the good offline snapshot. Ticking a day with no
// signal did exactly that every time, because it redraws the Week. Now a read that fails stops
// the screen (renderApp shows Retry), and the last full set of reads is kept here so the Week
// can still be drawn from it, with the tick just made, while there is no signal.
let WEEK_READS=null;
function weekReadsKept(athleteId, weekStart){
  const k=WEEK_READS;
  // Only for the same account, child and week they were read for.
  return (k && !navigator.onLine && k.user===state.user?.id && k.athlete===athleteId && k.weekStart===weekStart) ? k.reads : null;
}
function weekReadsCheck(reads, athleteId, weekStart){
  // The sixth read, the parent's own change to a week, may be refused: until its migration
  // reaches a database the table is not there, and the screen leaves the Change button out
  // (see weekChangesAvailable). No answer at all, an error with no code, is a failed read.
  const failed=reads.find((r,i)=>r&&r.error&&(i<5||!r.error.code));
  if(failed) throw failed.error;
  // Kept only for someone who can change the week. With no signal the role cannot be checked
  // (it is assumed to be a parent's), and family view must never be drawn with tick buttons.
  WEEK_READS = state.canEdit===false ? null : { user:state.user?.id, athlete:athleteId, weekStart, reads };
}
// A tick made or undone with no signal, written into the kept reads so the redraw shows it.
// The change itself is in the outbox (js/offline.js); this is only what the screen draws from.
function weekNoteTick(athleteId, date, title, on){
  const k=WEEK_READS; if(!k || k.user!==state.user?.id || k.athlete!==athleteId || !k.reads[2]) return;
  const rows=(k.reads[2].data||[]).filter(r=>!(r.done_on===date && r.title===title));
  if(on) rows.push({ done_on:date, title });
  k.reads[2]={ ...k.reads[2], data:rows };
}

async function screenWeek(){
  logUsageEvent('view_week');
  const a=state.active; const age=ageFrom(a.birthdate);
  const weekStart=isoDay(mondayOfThisWeek()), weekEnd=dateForDayIndex(6);
  // far enough back for the streak counter; see weekStreak()
  // Calendar weeks back, not epoch milliseconds: see mondayWeeksBack(). Fetching from the
  // wrong Monday would drop the oldest week's sessions and cut the streak short.
  const histFrom=isoDay(mondayWeeksBack(26));
  // With no signal: what this week last read in full, plus any tick made since. See weekReadsKept().
  const kept=weekReadsKept(a.id, weekStart);
  const reads = kept || await Promise.all([
    sb.from('athlete_sports').select('*').eq('athlete_id',a.id),
    // order explicitly: goals[0] drives the big "This week's focus" headline, and
    // unordered Postgres rows made it change between page loads
    sb.from('goals').select('*').eq('athlete_id',a.id).eq('status','active').order('created_at'),
    // one query covers both this week's ticks and the streak history
    sb.from('sessions').select('done_on,title').eq('athlete_id',a.id)
      .gte('done_on',histFrom).lte('done_on',weekEnd),
    // Every week the streak looks back over, so each past week is rebuilt with its own cancellations.
    sb.from('schedule_exceptions').select('on_date,kind').eq('athlete_id',a.id)
      .gte('on_date',histFrom).lte('on_date',weekEnd),
    // Height history — the only measurement that changes the plan. See growthSignal().
    sb.from('measurements').select('metric_key,value,measured_on').eq('athlete_id',a.id)
      .eq('metric_key','height').order('measured_on',{ascending:false}).order('created_at',{ascending:false}).limit(HEIGHTS_READ),
    // A parent's one change per week, for this week's plan and for the streak. See applyWeekChange().
    sb.from('week_exceptions').select('week_start,op,from_day,from_title,to_day,replacement_title').eq('athlete_id',a.id)
      .gte('week_start',histFrom).lte('week_start',weekStart),
  ]);
  if(!kept) weekReadsCheck(reads, a.id, weekStart);
  const [{data:sports},{data:goals},{data:histRows},{data:cancelRows},{data:heightRows},{data:changeRows,error:changeError}] = reads;
  const thisWeekRows=(histRows||[]).filter(r=>r.done_on>=weekStart&&r.done_on<=weekEnd);
  const doneSet=new Set(thisWeekRows.map(r=>r.done_on+'|'+r.title));
  const cancelledDates=new Set((cancelRows||[]).filter(r=>r.on_date>=weekStart&&r.on_date<=weekEnd).map(r=>r.on_date));
  // Past weeks' cancellations and changes, keyed by Monday. Rebuilding every past week with THIS week's
  // cancellations let a practice called off today change whether last month's weeks counted.
  const cancelledByWeek={};
  (cancelRows||[]).forEach(r=>{ const day=new Date(r.on_date+'T00:00:00'), k=isoDay(mondayOf(day));
    (cancelledByWeek[k]=cancelledByWeek[k]||[]).push((day.getDay()+6)%7); });
  const changesByWeek={};
  (changeRows||[]).forEach(r=>{ changesByWeek[r.week_start]=r; });
  const weekChange=changesByWeek[weekStart]||null;
  // Until the week_exceptions migration reaches a database, the table does not exist and this read fails.
  // A change that cannot be saved is worse than no offer at all, so the button waits for the table.
  const weekChangesAvailable=!changeError;
  const cancelledIdx=[0,1,2,3,4,5,6].filter(i=>cancelledDates.has(dateForDayIndex(i)));
  const primary = sports?.find(s=>s.is_primary)||sports?.[0];
  state.activeSportKey = primary?.sport_key||'general'; setAppBg();
  state.athleteSports = sports||[];   // a game can be logged from the no-connection screen, before the Journey has loaded
  state.coach = primary?.parent_experience ? { sportKey:primary.sport_key, level:primary.parent_experience } : null;
  const nameOf = k => state.ref?.sports.find(s=>s.key===k)?.name || k;
  const sportName = primary ? nameOf(primary.sport_key) : 'Athlete';

  // This week's roster, season and generated plan. planForWeek() in program.js is shared with Google Calendar sync,
  // so a synced week is the week this screen shows.
  const weeksIn = weeksSince(a.created_at);
  const plan = planForWeek({ age, goals:goals||[], sports:sports||[], cancelledIdx, weekStart, weekEnd, heightRows:heightRows||[], weekIndex:weeksIn, nameOf });
  const { roster, sched, prog, seasonStart, seasonEnd, preseason, offseason, inSeason, growth } = plan;
  const multiSport = roster.length>1;
  // "Active" = games running OR practices on the calendar. Camp counts.
  const activeNames = roster.filter(s=>s.gamesOn||s.practiceDays.length).map(s=>s.sportName);
  // Week counter: weeks into the SEASON once one is set, otherwise weeks since the
  // profile was created. "Week 8" on opening day read as nonsense.
  const seasonRef = primary?.season_start || null;
  const seasonWeek = (seasonRef && weekStart>=seasonRef) ? weeksSince(seasonRef)+1 : null;

  // A parent's change to this week, applied to the generated plan before anything else reads it.
  const changed=applyWeekChange(prog.days, prog, weekChange);
  const planned=changed.days;
  // The athlete row now carries the season, because it is the single thing that most
  // changes what a week should look like.
  const sub = (multiSport
    ? `${(activeNames.length?activeNames:roster.map(s=>s.sportName)).join(' + ')}${age!=null?` · Age ${age}`:''}`
    : `${sportName}${primary?.positions?.length? ' · '+primary.positions.join('/'):''}${age!=null?` · Age ${age}`:''}`)
    + (prog.seasonLabel?` · ${prog.seasonLabel}`:'');
  const hasSchedule = roster.some(s=>s.practiceDays.length>0 || s.gameDay!=null);
  const weekEmoji = sportEmojiFor(primary?.sport_key||'general');
  const weekGrad = sportGradient(primary?.sport_key||'general');
  const todayIdx = (new Date().getDay()+6)%7; // Mon=0
  const focusLabel = goals?.[0]?.label || 'Build the basics';
  // The two cards that ask for something to be set up are for somebody who can. A grandparent in family view was shown
  // "Choose", given the whole goal form, and refused by the database when they saved it.
  const mayChange = state.canEdit!==false;
  const bandAges = {littles:'ages 3–6',youth:'ages 7–9',preteen:'ages 10–12',teen:'ages 13–15',older:'ages 16–19'}[prog.band];

  // ---- rebalance, then read the week ----
  const isDoneAt=i=>{ const d=planned[i]; return !!(d&&d.act&&doneSet.has(dateForDayIndex(i)+'|'+d.act.title)); };
  const days = rebalanceWeek(planned, { todayIdx, isDone:isDoneAt, gameDays:prog.gameDays||[] });
  // Rest and moved days are never "done" — there is nothing to complete. Without this
  // guard a rest day whose RECOVERY card shares a title with a logged session rendered
  // with a tick and a strikethrough, which is exactly the wrong message about rest.
  const done=i=>{ const d=days[i];
    if(!d||d.t==='rest'||d.t==='moved'||!d.act) return false;
    return doneSet.has(dateForDayIndex(i)+'|'+d.act.title); };
  // rest isn't a chore to tick off, and a moved day has already been counted where it landed
  const loggableIdx=days.map((w,i)=>({w,i})).filter(o=>o.w.t!=='rest'&&o.w.t!=='moved').map(o=>o.i);
  const loggable=loggableIdx.length;
  const doneCount=loggableIdx.filter(done).length;
  const movedIdx=days.map((w,i)=>({w,i})).filter(o=>o.w.t==='moved').map(o=>o.i);

  const streak = weekStreak(histRows||[], { age, goals:goals||[],
    sportKey:primary?.sport_key||'general', positions:primary?.positions||[],
    weekIndex:weeksIn, schedule:sched, cancelledByWeek, changesByWeek });

  // ---- today ----
  const todayW = days[todayIdx];
  const todayDate = dateForDayIndex(todayIdx);
  const todayDone = done(todayIdx);
  const dayName = i => new Date(dateForDayIndex(i)+'T00:00:00').toLocaleDateString(undefined,{weekday:'long'});
  const tomorrowIdx = todayIdx<6 ? todayIdx+1 : -1;
  const tomorrowW = tomorrowIdx>=0 ? days[tomorrowIdx] : null;

  // Where a missed day went, said once, in plain words. Never in red.
  const movedNote = movedIdx.length
    ? movedIdx.map(i=>days[i].movedTo!=null
        ? `${DAY_LABELS[i]}'s ${days[i].title.toLowerCase()} moved to ${DAY_LABELS[days[i].movedTo]}`
        : `${DAY_LABELS[i]}'s ${days[i].title.toLowerCase()} didn't happen — it comes back next week`).join('. ')+'.'
    : '';

  // Said once, in plain words, so the week reads as the family's plan and not as something gone wrong.
  const changeNote = !weekChange ? ''
    : !changed.applied ? "This week's change no longer fits the plan, so the week shows as planned. Undo it from the day you changed."
    : weekChange.op==='skip' ? `${DAY_LABELS[weekChange.from_day]}'s session is off this week. Undo it from that day.`
    : weekChange.op==='move' ? `${DAY_LABELS[weekChange.from_day]}'s session moved to ${DAY_LABELS[weekChange.to_day]}. Undo it from either day.`
    : `${DAY_LABELS[weekChange.from_day]} has a swapped session. Undo it from that day.`;
  const tomorrowCard = !tomorrowW ? '' : H`
      <div class="card app-pad" id="tomorrowCard" style="cursor:pointer;margin-bottom:14px">
        <div class="sec-title" style="margin:0 0 8px">Tomorrow</div>
        <div class="grow" style="border:none;padding:0">
          <div class="gi">${tomorrowW.t==='game'?'🏆':tomorrowW.t==='rest'?'🌙':tomorrowW.t==='practice'?'🏅':'💪'}</div>
          <div class="gt"><b>${esc(tomorrowW.title)}</b><span>${esc(tomorrowW.sub||'')}</span></div>
          ${tomorrowW.act?'<span class="pill">Open ›</span>':''}
        </div>
      </div>`;

  // Three states, one card. Rest takes the whole thing and offers nothing to complete —
  // that is the screen that proves the product means what it says about rest.
  let todayCard='';
  if(!todayW){ todayCard=''; }
  else if(todayW.t==='rest'){
    todayCard = H`
      <div class="today rest">
        <div class="k">Today · ${esc(dayName(todayIdx))}</div>
        <h3>Nothing today.</h3>
        <p>That's the plan, not a gap. ${doneCount>0
          ? H`${esc(a.first_name)} has trained <b>${doneCount}</b> ${doneCount===1?'day':'days'} this week`
          : H`Recovery is when the work from the last few days actually becomes strength`}${
          tomorrowW&&tomorrowW.t==='game'?' — tomorrow needs fresh legs':''}.</p>
        <p class="sub2">Bed early if you can. Sleep is where growing athletes build the speed you're after.</p>
      </div>`;
  } else if(todayDone){
    // "Undo" stands where "Mark done" was, and both have one name (data-today, ahead of the id: overName in
    // js/sheets.js reads the first of them), so that the focus goes from one to the other when the card is drawn again.
    todayCard = H`
      <div class="today done">
        <div class="k">Today · ${esc(dayName(todayIdx))}</div>
        <h3>✓ That's ${esc(dayName(todayIdx))} done</h3>
        <p>${doneCount} ${doneCount===1?'day':'days'} this week.${movedNote?' '+esc(movedNote):''}</p>
        <div class="acts">
          <button class="ghostlink" id="todayOpen">Open it again ›</button>
          <button class="ghostlink" data-today="tick" id="todayUndo">Undo</button>
        </div>
      </div>`;
  } else {
    todayCard = H`
      <div class="today">
        <div class="k">Today · ${esc(dayName(todayIdx))}</div>
        <h3>${esc(todayW.title)}</h3>
        <p>${esc(todayW.sub||'')}${state.canEdit?'':' · '+esc(ownerFirstName())+' marks these off'}</p>
        <div class="acts">
          ${!state.canEdit
            ? H`<button class="ghostlink" id="todayOpen">See how it's done ›</button>`
            : todayW.act
              ? H`<button class="btn sm amber" data-today="tick" id="todayDone">Mark done</button>
                  <button class="ghostlink" id="todayOpen">How to do it ›</button>`
              : '<span class="doneflag">Nothing to complete today</span>'}
        </div>
      </div>`;
  }

  const cards={};
  const reg=list=>list.forEach(x=>{ if(x&&x.title) cards[x.title]=x; });
  reg(days.map(d=>d.act)); reg(prog.strength); reg(prog.speed); reg(prog.fuel);
  const cardRow=x=>`<div class="day" data-act="${esc(x.title)}" style="cursor:pointer">
      <div class="body"><h4>${esc(x.title)}</h4><p>${x.dur?esc(x.dur)+' · ':''}${esc((x.why||'').slice(0,52))}…</p></div>
      <span class="pill">Open ›</span></div>`;
  const refCount=(prog.strength||[]).length+(prog.speed||[]).length+(prog.fuel||[]).length;

  // The design's week screen is header -> today -> the week -> one collapsed reference
  // row. Six teach cards could stack between today and the list, pushing the week —
  // the entire point of the screen — below the fold on a phone. These explain WHY the
  // week is shaped the way it is, which is worth reading once and never again, so they
  // collapse. The two that change what a parent does today (a heavy team week, a growth
  // spurt) stay inline above.
  const wkNotes = [];
  if(!prog.overloaded) wkNotes.push({ ic:'🛡️', h: hasSchedule?'Built around practice':'Safe by design',
    p: !hasSchedule
      ? H`Built for ${esc(bandAges)} — age-appropriate and rest-first. Tap any item for how-to, what to say, and when to stop.`
      : prog.cancelled.length
        ? H`A team session came off the schedule, so there's room for ${prog.homeDays===0?'<b>rest</b> — the week was already full':'<b>'+prog.homeDays+(prog.homeDays===1?'</b> session':'</b> sessions')+' at home instead'}. Tap any item for how-to and when to stop.`
        : H`Practice days are left alone — ${esc(a.first_name)} does ${prog.homeDays===0?'<b>nothing extra</b> at home this week':'<b>'+prog.homeDays+(prog.homeDays===1?'</b> home session':'</b> home sessions')} on top of the team's schedule. Tap any item for how-to and when to stop.` });
  if(prog.seasonState==='offseason') wkNotes.push({ ic:'🌱', h:'Offseason — this is the part that matters',
    p:"No games competing for the week, so there's room for <b>one more session</b> than in season. Skill and age-safe strength now is what shows up in September. Change the season in Profile whenever it moves." });
  if(prog.seasonState==='between_sports') wkNotes.push({ ic:'🔄', h:'Between sports',
    p:"One's finished and the next hasn't started, so the week leads with general athleticism — strength, speed and movement — instead of sport-specific work. It's the best window of the year for it." });
  if(prog.assumeTeamLoad) wkNotes.push({ ic:'🏅', h:"We've assumed a busy team week",
    p: H`At ${esc(primary?.level||'this level')}, ${esc(a.first_name)} is probably training more with the team than a rec season — so we've added <b>one session fewer</b> at home rather than stack on top of a week we can't see. Tell us the actual practice days and we'll use those instead of guessing.` });
  if((preseason||offseason)&&primary?.game_day!=null) wkNotes.push({ ic:'📆', h: preseason?'Preseason — no games yet':"Season's over",
    p: preseason
      ? H`Games start around <b>${esc(fmtDate(seasonStart))}</b>, so Saturdays are open until then. Practices still count as training.`
      : H`The season ended <b>${esc(fmtDate(seasonEnd))}</b> — game days are off the plan. Update the dates in Profile when the next one starts.` });

  $("#screen").innerHTML = H`
    ${topBar(sub, streak>0?H`<span class="streak" title="${streak} full ${streak===1?'week':'weeks'} in a row"><b>${streak}</b><span>${streak===1?'Week':'Weeks'}</span></span>`:'')}
    <div class="app-pad two-col" style="padding-top:6px">
      <div class="col-main">
      <p id="owBadge" class="ow-queued" role="status" style="margin:0 0 12px" hidden></p>
      ${playbookPath('week')}
      <div class="card app-pad" style="position:relative;overflow:hidden;background:${weekGrad};color:#fff;border:none">
        <div class="sportwm" style="background-image:${sportPattern(weekEmoji)}"></div>
        <div style="position:relative">
          <div class="k-mono">${preseason?'Camp':(seasonWeek?'Season week '+seasonWeek:'Week '+(weeksIn+1))} · This week's focus</div>
          <h2 style="font-size:21px;margin:6px 0 4px">${esc(focusLabel)}</h2>
          <p style="font-size:13px;opacity:.9;margin:0">${esc(sportName)}${age!=null?' · '+age+' yrs':''} — ${esc(BAND_LINE[prog.band])}.</p>
        </div>
      </div>

      <div style="margin-top:14px">${todayCard}</div>
      ${todayW&&(todayW.t==='rest'||todayDone)?tomorrowCard:''}

      ${prog.overloaded?H`<div class="teach" style="background:#FBE9DC;border-color:#E6C9BC"><div class="ic">⚠️</div><div>
        <h4>That's a heavy team week</h4>
        <p>${esc(a.first_name)}'s team has them going <b>${prog.committed} days</b> this week${prog.budget?` — for ${esc(bandAges)} the guidance we follow is about ${prog.budget}`:''}. We've added <b>nothing</b> at home, and we won't while it stays this full. Worth a conversation with the coach.</p></div></div>`:''}

      ${prog.growth?H`<div class="teach" style="background:#EAF3F0;border-color:#CFE3DC"><div class="ic">📏</div><div>
        <h4>${esc(a.first_name)} is growing fast right now</h4>
        <p><b>${esc(prog.growth.gainIn)}"</b> in the last ${esc(Math.round(prog.growth.days/30))} months — about ${esc(prog.growth.inPerYear)}" a year. During a stretch like this bone grows faster than the tendons attached to it, so knees and heels get sore easily and coordination can go backwards for a while. Both are normal.<br><br>
        We've taken <b>one session off</b> this week rather than adding to it. Keep an eye out for pain just below the kneecap or at the back of the heel — if it lasts more than a couple of weeks, or they're limping or swollen, see a doctor.</p></div></div>`:''}

      ${mayChange&&!(goals&&goals.length)?H`<div class="card app-pad" id="goalBanner" style="cursor:pointer;margin-top:14px">
        <div class="grow"><div class="gi">🎯</div>
          <div class="gt"><b>What should ${esc(a.first_name)} work toward?</b><span>Pick 1–3 and the week starts building around them.</span></div>
          <span class="pill">Choose ›</span></div>
      </div>`:''}

      ${mayChange&&!hasSchedule?H`<div class="card app-pad" id="schedBanner" style="cursor:pointer;margin-top:14px">
        <div class="grow"><div class="gi">📅</div>
          <div class="gt"><b>When does ${esc(a.first_name)} have practice?</b><span>So we plan around it instead of on top of it.</span></div>
          <span class="pill">Set ›</span></div>
      </div>`:''}

      <div style="display:flex;justify-content:space-between;align-items:center">
        <div class="sec-title">This week</div>
        <div style="display:flex;gap:7px;align-items:center">
          ${hasSchedule&&state.canEdit!==false?'<button class="btn sm ghost" id="editWeekSchedule">Change schedule</button>':''}
          ${loggable>0?`<span class="pill" style="${doneCount>=loggable?'background:#E9F1EF;color:var(--good)':''}">${doneCount} of ${loggable} done</span>`:''}
        </div>
      </div>
      ${days.map((w,idx)=>{
        const isDone=done(idx);
        const isMoved=w.t==='moved';
        const isToday=idx===todayIdx;
        // Family view gets a small dot, never a checkbox — a control that looks
        // tappable and then refuses is worse than no control at all.
        const tickable=w.t!=='rest'&&w.t!=='moved'&&!!w.act&&state.canEdit!==false
          &&(dateForDayIndex(idx)<=todayISO()||isDone);
        const cls=['day', isDone?'is-done':'', isMoved?'is-moved':'', isToday?'is-today':''].filter(Boolean).join(' ');
        return H`
        <div class="${cls}" data-day="${idx}">
          ${tickable
            ? H`<button class="chk ${isDone?'on':''}" data-tick="${idx}"
                  aria-pressed="${isDone?'true':'false'}"
                  aria-label="${isDone?'Mark not done':'Mark done'}: ${esc(w.title)}">${isDone?'✓':''}</button>`
            : H`<span class="chk static ${w.t==='rest'?'rest':''} ${isDone?'seen':''}" aria-hidden="true">${isDone?'✓':(w.t==='rest'?'z':(isMoved?'→':''))}</span>`}
          <div class="d"><b>${w.d}</b>${isToday?'<span>Today</span>':'<span>&nbsp;</span>'}</div>
          <div class="body"><h4>${w.act
            ? H`<span class="tasklink" data-open="${idx}" role="button" tabindex="0">${esc(w.title)}</span>`
            : esc(w.title)}</h4><p>${esc(w.t==='rest'?(w.sub||'')+' — counts as done':(w.sub||''))}</p></div>
          <span class="tag t-${w.t}">${esc(w.type)}</span>
        </div>`;}).join('')}
      ${changeNote?H`<p class="muted-note" style="margin-top:8px">${esc(changeNote)}</p>`:''}

      ${wkNotes.length?H`<div class="refbar" id="whyToggle" role="button" tabindex="0" aria-expanded="false" aria-controls="whyList">
        <div class="gi">💡</div>
        <div class="gt"><b>Why this week looks like this</b><span>How we sized it — read once, then forget it</span></div>
        <span class="pill"><b>${wkNotes.length}</b> <i class="caret">›</i></span>
      </div>
      <div id="whyList" hidden>
        ${wkNotes.map(n=>H`<div class="teach" style="background:#EAF3F0;border-color:#CFE3DC"><div class="ic">${n.ic}</div><div>
          <h4>${n.h}</h4><p>${n.p}</p></div></div>`).join('')}
      </div>`:''}

      <div class="refbar" id="refToggle" role="button" tabindex="0" aria-expanded="false" aria-controls="refList">
        <div class="gi">📚</div>
        <div class="gt"><b>Strength, speed &amp; fuel</b><span>Reference — read any time, not part of the plan</span></div>
        <span class="pill"><b>${refCount}</b> <i class="caret">›</i></span>
      </div>
      <div id="refList" hidden>
        <div class="sec-title">Strength &amp; movement</div>
        ${prog.strength.map(cardRow).join('')}
        <div class="sec-title">Speed &amp; conditioning</div>
        ${prog.speed.map(cardRow).join('')}
        <div class="sec-title">Fuel &amp; recovery</div>
        ${prog.fuel.map(cardRow).join('')}
      </div>

      <p class="muted-note" style="margin-top:18px">Parent Playbook gives general, age-appropriate guidance — not medical or nutrition advice. Check with your pediatrician, a registered dietitian, or your child's coach before starting new training, and stop any activity that causes pain.</p>
      </div>
      ${railSkeleton()}
    </div>`;
  // Snapshot for the offline screen. Small and non-sensitive: the plan, who it's for,
  // and which days are ticked. Never the journey.
  if(typeof owSaveWeek==='function') owSaveWeek({
    athlete_id:a.id, first_name:a.first_name, sub,
    days:days.map(w=>({d:w.d,t:w.t,type:w.type,title:w.title,sub:w.sub||''})),
    done:loggableIdx.filter(done),
  });
  // Publish which days are nudge-able so notify-daily never has to reimplement
  // buildProgram. Day indexes only — no titles, no names. Best-effort: a failure here
  // costs a nudge, never the week. Not tried with no signal: it cannot arrive, and every redraw of the Week from
  // its kept reads (a tick made offline, say) logged a failed request for it.
  if(state.canEdit!==false && navigator.onLine!==false){
    const nudge=days.map((w,i)=>({w,i}))
      .filter(o=>o.w.t==='train'||o.w.t==='gym')
      .filter(o=>!done(o.i))
      .map(o=>o.i);
    sb.from('week_plan_days').upsert({ athlete_id:a.id, week_start:weekStart,
      nudge_days:nudge, updated_at:new Date().toISOString() },{ onConflict:'athlete_id,week_start' })
      .then(r=>{ if(r&&r.error) console.error('week_plan_days',r.error); });
  }
  // The rail is secondary by design: rendered empty with the week, filled after. A
  // failure in here can never delay or break the screen a parent actually came for.
  if(typeof fillWeekRail === 'function'){
    fillWeekRail(a, goals, days, todayIdx).catch(e => console.error('rail', e));
  }
  bindTop();
  bindPlaybookPath();
  { const gb=$("#goalBanner"); clickableCard(gb,()=>openAddGoal(goals||[])); }
  { const sc=$("#schedBanner"); if(sc&&primary) clickableCard(sc,()=>openWeekScheduleEditor(sports||[],primary)); }
  { const sc=$("#editWeekSchedule"); if(sc&&primary) sc.onclick=()=>openWeekScheduleEditor(sports||[],primary); }

  // context for a day row — shared by the row, the tick, and today's card so the tally
  // can never disagree with whichever one the parent tapped
  const changeOptionsFor=i=>{ const o=weekChangeOptions(planned, prog, i, { todayIdx, isDone:isDoneAt });
    // A missed day the plan has already rebalanced into a rest day is not free any more.
    if(o) o.moveTo=o.moveTo.filter(j=>days[j]&&days[j].t==='rest');
    return o&&days[i]&&(days[i].t==='train'||days[i].t==='gym')?o:null; };
  const ctxFor=i=>{ const w=days[i]; if(!w||!w.act) return null;
    return { date:dateForDayIndex(i), kind:w.type, week:prog.week, title:w.act.title,
             loggable:w.t!=='rest'&&w.t!=='moved',
             teamSession:(w.t==='practice'||w.t==='game'),
             cancelled:cancelledDates.has(dateForDayIndex(i)), done:done(i),
             // A parent's change: offered on a future, unfinished home session when the week has none yet,
             // and undoable from either day it touched. See applyWeekChange().
             weekStart, dayIdx:i,
             changeOptions:(weekChangesAvailable && state.canEdit!==false && !weekChange)?changeOptionsFor(i):null,
             changedHere:!!(weekChange&&(weekChange.from_day===i||weekChange.to_day===i)) }; };

  { const tctx=ctxFor(todayIdx);
    const td=$("#todayDone"); if(td&&tctx) td.onclick=()=>markSessionDone(tctx,td);
    const tu=$("#todayUndo"); if(tu&&tctx) tu.onclick=()=>undoSessionDone(tctx,tu);
    const to=$("#todayOpen"); if(to&&todayW&&todayW.act) to.onclick=()=>openActivity(todayW.act,tctx); }

  { const tc=$("#tomorrowCard");
    if(tc&&tomorrowW&&tomorrowW.act) clickableCard(tc,()=>openActivity(tomorrowW.act,ctxFor(tomorrowIdx))); }

  // Ticking a day is the whole interaction — it must not also open the sheet.
  $("#screen").querySelectorAll('[data-tick]').forEach(btn=>{
    const i=+btn.getAttribute('data-tick'); const ctx=ctxFor(i); if(!ctx) return;
    btn.onclick=e=>{ e.preventDefault(); e.stopPropagation();
      ctx.done?undoSessionDone(ctx,btn):markSessionDone(ctx,btn); };
  });
  // Tapping the row is the common action — ticking the day off — and it must not
  // leave the screen: a parent standing in a kitchen ticking off Tuesday should not
  // be thrown into a how-to sheet they then have to back out of. It delegates to the
  // tick button rather than repeating its logic, so the spinner, the offline queue
  // and the re-render all stay in exactly one place.
  //
  // Reading how-to is the less frequent thing, so it gets the smaller target: the
  // task name, which is styled to look tappable. Rows with nothing to tick — rest,
  // moved, and family view — keep opening on a row tap, because there is no
  // competing action to protect.
  $("#screen").querySelectorAll('[data-day]').forEach(el=>{
    const i=+el.getAttribute('data-day'); const w=days[i]; if(!w) return;
    const tick=el.querySelector('[data-tick]');
    if(tick){ el.onclick=()=>tick.click(); el.style.cursor='pointer'; }
    else if(w.act){ el.onclick=()=>openActivity(w.act,ctxFor(i)); el.style.cursor='pointer'; }
  });
  $("#screen").querySelectorAll('[data-open]').forEach(h=>{
    const i=+h.getAttribute('data-open'); const w=days[i]; if(!w||!w.act) return;
    const go=e=>{ if(e) e.stopPropagation(); openActivity(w.act,ctxFor(i)); };
    h.onclick=go;
    h.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); e.stopPropagation(); go(); } };
  });

  // Reference material stays collapsed: it is not the plan, and seven days plus three
  // more lists was the reason the actual plan got scrolled past.
  { const t=$("#whyToggle"), l=$("#whyList");
    if(t&&l){ const go=()=>{ const open=l.hidden; l.hidden=!open;
        t.setAttribute('aria-expanded',String(open)); t.classList.toggle('open',open); };
      t.onclick=go; t.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); go(); } }; } }
  { const t=$("#refToggle"), l=$("#refList");
    const flip=()=>{ const open=l.hidden; l.hidden=!open; t.setAttribute('aria-expanded',String(open)); t.classList.toggle('open',open); };
    if(t&&l){ t.onclick=flip; t.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); flip(); } }; } }

  // A reference card is a <div>. It took a tap and nothing else: no Tab stop, no Enter, and a screen reader read it
  // as plain text. clickableCard (js/core.js) makes it a button for all three.
  $("#screen").querySelectorAll('[data-act]').forEach(el=>{ const k=el.getAttribute('data-act'); if(k&&cards[k]) clickableCard(el,()=>openActivity(cards[k])); });
}

// A merged multi-sport week must expose every schedule that shaped it. Previously the
// Week button silently opened only the primary sport even when another sport supplied
// the practice or game shown in the plan.
function openWeekScheduleEditor(sports,primary){
  const rows=(sports||[]).filter(Boolean);
  const openRow=row=>openPracticeSchedule(row.sport_key,
    { practiceDays:row.practice_days||[], gameDay:row.game_day,
      seasonStart:row.season_start, seasonEnd:row.season_end },()=>renderApp('week'));
  if(rows.length<=1){ if(primary) openRow(primary); return; }
  const nameOf=k=>state.ref?.sports.find(s=>s.key===k)?.name||k;
  const bg=sheet(H`<h3>Edit weekly schedules</h3>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 14px">Every sport shares one training load. Choose the schedule you need to change.</p>
    <div class="card app-pad">
      ${rows.map(row=>H`<button class="schedule-choice" data-week-sport="${esc(row.id)}">
        <span><b>${esc(nameOf(row.sport_key))}${row.is_primary?' · primary':''}</b>
          <small>${(row.practice_days||[]).length?esc(row.practice_days.map(i=>DAY_LABELS[i]).join(', ')):'No practice days set'}${row.game_day!=null?' · game '+esc(DAY_LABELS[row.game_day]):''}</small></span><i>›</i>
      </button>`).join('')}
    </div>`);
  bg.querySelectorAll('[data-week-sport]').forEach(b=>b.onclick=()=>{
    const row=rows.find(s=>String(s.id)===b.dataset.weekSport); if(!row) return;
    bg.remove(); openRow(row);
  });
}

// ---- GROWTH ----
