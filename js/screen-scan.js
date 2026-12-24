// ===================================================================
//  SCAN — home for both on-device measurements, still tied into Growth
// ===================================================================
// This screen owns nothing new. Both triggers here call the exact same
// openBodyScan()/openJumpScan() the Growth screen used to hold directly, and every
// number either one produces still lands in the same `measurements` table Growth reads
// from — a scan run from here shows up on Growth's trend bars and the growth-read card
// exactly as if it had been started there. What moved is the ENTRY POINT, not the data:
// scanning is important enough to deserve its own tab, but it was never its own feature
// — it's how some of Growth's numbers get filled in, and this screen says so rather than
// pretending otherwise.
function scanHistorySessions(rows){
  const seen=new Map();
  (rows||[]).forEach(r=>{
    const record=typeof readScanRecord==='function'?readScanRecord(r):null;
    const key=record?.id||r.id;
    if(!seen.has(key)) seen.set(key,{ key, on:r.measured_on, source:r.source, record, rows:[] });
    seen.get(key).rows.push(r);
  });
  return [...seen.values()].sort((a,b)=>String(b.record?.captured_at||b.on||'').localeCompare(String(a.record?.captured_at||a.on||'')));
}

async function screenScan(){
  logUsageEvent('view_scan_hub');
  const a = state.active;
  const age=ageFrom(a.birthdate), minor=age!=null&&age<18, ageKnown=age!=null;

  // A body scan is one row in body_scan_assessments. Movement results and any photo row saved before
  // scan records existed are still grouped from measurements. On a database the scan-records migration
  // has not reached yet, the table does not exist, and every photo row is grouped as it was before.
  const { data: assessments, error: assessmentError } = await sb.from('body_scan_assessments')
    .select('id,captured_at,measured_on,output_count')
    .eq('athlete_id', a.id).order('captured_at', { ascending:false }).limit(6);
  const hasScanRecords=!assessmentError;
  let rowQuery=sb.from('measurements')
    .select('id,athlete_id,metric_key,value,unit,measured_on,source,created_at,note')
    .eq('athlete_id', a.id).in('source', ['photo','video','guided']);
  if(hasScanRecords) rowQuery=rowQuery.is('scan_assessment_id',null);
  const [{ data: recent, error: recentError },{ data: heightRows, error: heightError }] = await Promise.all([rowQuery
    // Order fully before taking six. measured_on is a DATE and one body scan writes
    // twenty-five rows sharing it, so ordering by date alone left the database to choose
    // which six appeared and the list changed between visits with no new data. created_at
    // breaks the tie by what was recorded last; id makes the order total.
    .order('measured_on', { ascending:false }).order('created_at', { ascending:false }).order('id', { ascending:false })
    .limit(80),
    sb.from('measurements').select('value,unit,measured_on').eq('athlete_id',a.id).eq('metric_key','height').eq('unit','in').order('measured_on',{ascending:false}).order('created_at',{ascending:false}).limit(1),
  ]);
  // A failed read used to look like an empty one: "Add a measured height in Growth before scanning" for a
  // child whose height is on file, and "Nothing yet" under Recent scans. Throwing lets the screen offer Retry.
  // (A failed read of body_scan_assessments above still falls back to the older grouping, because that error is
  // also how a database without the table answers. These two reads are the ones that say whether anything loads.)
  if(recentError || heightError) throw (recentError || heightError);
  const scanSessions=(hasScanRecords?assessments||[]:[]).map(s=>({ key:s.id, on:s.measured_on, at:s.captured_at, assessment:s }));
  const rowSessions=scanHistorySessions(recent).map(s=>({ ...s, at:s.record?.captured_at||s.on }));
  const recentSessions=[...scanSessions, ...rowSessions]
    .sort((x,y)=>String(y.at||y.on||'').localeCompare(String(x.at||x.on||''))).slice(0,6);
  const hasHeight=!!(heightRows&&heightRows.length);

  $("#screen").innerHTML = H`
    ${topBar('Body & movement assessments')}
    <div class="app-pad" style="padding-top:6px">

      ${playbookPath('scan')}

      <div class="scan-readiness ${minor?'youth':''}">
        <div class="scan-ready-icon">${minor?'🛡️':ageKnown?'✓':'!'}</div>
        <div><b>${minor?`Youth scan · age ${esc(String(age))}`:ageKnown?'Ready for an adult scan':'Birth date needed before scanning'}</b>
          <span>${minor?`A parent or legal guardian must give permission, ${esc(a.first_name)} must agree to the photos, and either person can stop at any point.`:ageKnown?'Permission is confirmed before the camera opens.':'Age decides which consent flow is required, so the camera stays closed until it is known.'}</span>
          <small class="${ageKnown&&hasHeight?'ok':'needs'}">${!ageKnown?'Add a birth date in Profile':hasHeight?'Height on file · scan can be scaled':'Add a measured height in Growth before scanning'}</small>
        </div>
      </div>
      ${minor?`<p class="muted-note scan-limit">The workflow accepts athletes under 18. Its outputs are estimates from clothed photos and have not been independently validated as pediatric body-composition or medical measurements.</p>`:''}

      <div class="card app-pad" style="margin-bottom:14px;background:#0b2429;color:#f5faf8">
        <h2 style="font-size:24px;margin:0 0 8px">Your body insights</h2>
        <p style="font-size:14px;line-height:1.6;color:#c2d9d7">Bring measurements, movement results and growth together. Compare recording dates and export your records.</p>
        <button class="btn amber" id="scanInsights">Open Body Insights →</button>
      </div>

      <div class="card app-pad">
        <div class="navrow" id="scanBody" role="button" tabindex="0">
          <div class="gi"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="2" y="8" width="20" height="8" rx="2"/><path d="M6 8v3M10 8v5M14 8v3M18 8v5"/></svg></div>
          <div class="gt"><b>Measure ${esc(a.first_name)} from four photos</b>
            <span>Wingspan, reach, shoulders and leg length. Measured on this phone — the photos are never
              uploaded and never saved.</span></div><i>›</i></div>
      </div>

      <div class="card app-pad" style="margin-top:10px">
        <div class="navrow" id="scanJump" role="button" tabindex="0">
          <div class="gi"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 4v10M12 4l-3.5 3.5M12 4l3.5 3.5"/><path d="M5 20c1.5-3 4-4 7-4s5.5 1 7 4"/></svg></div>
          <div class="gt"><b>Measure ${esc(a.first_name)}'s vertical jump</b>
            <span>About five seconds of video, three jumps. Measured on this phone — the video is never
              uploaded and never saved.</span></div><i>›</i></div>
      </div>

      <div class="card app-pad" style="margin-top:10px">
        <div class="navrow" id="scanReaction" role="button" tabindex="0">
          <div class="gi"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg></div>
          <div class="gt"><b>Measure ${esc(a.first_name)}'s reaction time</b>
            <span>A clap or "go," then their first move. Measured on this phone — the video is never uploaded
              and never saved.</span></div><i>›</i></div>
      </div>

      <div class="card app-pad" style="margin-top:10px">
        <div class="navrow" id="scanFootwork" role="button" tabindex="0">
          <div class="gi"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 20c0-4 2-6 2-9a2 2 0 10-4 0"/><path d="M18 20c0-4-2-6-2-9a2 2 0 114 0"/></svg></div>
          <div class="gt"><b>Measure ${esc(a.first_name)}'s footwork</b>
            <span>About five seconds of quick feet. Measured on this phone — the video is never uploaded and
              never saved.</span></div><i>›</i></div>
      </div>

      <div class="card app-pad" style="margin-top:10px">
        <div class="navrow" id="scanSprint" role="button" tabindex="0">
          <div class="gi"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg></div>
          <div class="gt"><b>Time ${esc(a.first_name)}'s sprint</b>
            <span>Choose a stopwatch or calibrated video. Video uses a stationary camera and marked
              start and finish lines to estimate time and speed.</span></div><i>›</i></div>
      </div>

      <p class="muted-note" style="margin-top:10px">The scans above each ask your permission first — a signed,
        revocable release — before the camera opens. Manage or withdraw any of them from Account. The sprint
        timer doesn't use the camera to measure, so it doesn't ask.</p>

      <div class="sec-title" style="margin-top:22px">Recent scans</div>
      ${recentSessions.length ? H`
      <div class="card app-pad">
        ${recentSessions.map(s=>{
          if(s.assessment){ const n=s.assessment.output_count;
            return H`<div class="mrow scan-history-row">
              <span><b>Body scan</b><small>${esc(fmtDate(s.on))} · ${n} output${n===1?'':'s'}</small></span>
              ${state.canEdit!==false&&s.assessment?H`<button class="btn sm ghost" data-del-scan="${esc(s.assessment.id)}" data-n="${n}">Delete</button>`:H`<b>${n} saved</b>`}</div>`; }
          const first=s.rows[0], body=!!s.record;
          return H`<div class="mrow scan-history-row">
            <span><b>${body?'Body scan':esc(metricName(first.metric_key))}</b><small>${esc(fmtDate(s.on))}${body?' · '+s.rows.length+' outputs':''}</small></span>
            <b>${body?s.rows.length+' saved':esc(fmtMeasure(first.metric_key, first.value, first.unit))}</b></div>`;}).join('')}
      </div>`
      : H`<p class="empty">Nothing yet — run either above and it shows here, and on Growth with everything
          else.</p>`}

      <div class="navrow" id="scanToGrowth" role="button" tabindex="0" style="margin-top:18px">
        <div class="gi">📈</div>
        <div class="gt"><b>See the full growth read</b>
          <span>Percentile, growth spurt, predicted height and every measurement together.</span></div><i>›</i></div>
    </div>`;
  bindTop();
  bindPlaybookPath();
  $("#scanInsights").onclick=()=>renderApp('insights');
  { const b=$("#scanBody");
    if(b){ const open=()=>openBodyScan(a);
      b.onclick=open; b.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } }; } }
  { const b=$("#scanJump");
    if(b){ const open=()=>openJumpScan(a);
      b.onclick=open; b.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } }; } }
  { const b=$("#scanReaction");
    if(b){ const open=()=>openReactionScan(a);
      b.onclick=open; b.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } }; } }
  { const b=$("#scanFootwork");
    if(b){ const open=()=>openFootworkScan(a);
      b.onclick=open; b.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } }; } }
  { const b=$("#scanSprint");
    if(b){ const open=()=>openSprintScan(a);
      b.onclick=open; b.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } }; } }
  { const b=$("#scanToGrowth"); if(b) b.onclick=()=>renderApp('growth'); }
  // Deleting one scan removes it and every output it saved, from here and from Growth. Only a guardian
  // who can edit sees the button; the database refuses anyone else regardless.
  document.querySelectorAll('#screen [data-del-scan]').forEach(btn=>{
    btn.onclick=async()=>{
      const n=Number(btn.dataset.n)||0;
      if(!confirm('Delete this body scan and its '+n+' measurement'+(n===1?'':'s')+'? This cannot be undone.')) return;
      btn.disabled=true;
      const { data, error }=await sb.from('body_scan_assessments').delete().eq('id',btn.dataset.delScan).eq('athlete_id',a.id).select('id');
      if(error || !data || !data.length){
        if(error){ console.error(error); if(typeof reportError==='function') reportError(error,'scan:delete'); }
        toast('Could not delete that scan'); btn.disabled=false; return;
      }
      toast('Scan deleted');
      showSaved('scan',btn.isConnected===false);
    };
  });
}
