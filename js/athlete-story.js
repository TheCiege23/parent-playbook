// Private Journey records and parent-approved story contributions.
async function storyLoad(athleteId){
  const results=await Promise.all([
    sb.from('athlete_sports').select('sport_key,positions,level,is_primary').eq('athlete_id',athleteId),
    sb.from('games').select('*').eq('athlete_id',athleteId).order('game_date',{ascending:false}).order('created_at',{ascending:false}),
    sb.from('milestones').select('*').eq('athlete_id',athleteId).order('milestone_date',{ascending:false}).order('created_at',{ascending:false}),
    sb.from('media').select('*').eq('athlete_id',athleteId).order('created_at',{ascending:false}),
    sb.from('story_contributions').select('*').eq('athlete_id',athleteId).eq('status','approved').order('created_at',{ascending:false})
  ]);
  const failed=results.find(r=>r.error);if(failed)throw failed.error;
  const contributions=results[4].data||[];
  return {sports:results[0].data||[],games:results[1].data||[],achievements:results[2].data||[],media:[...(results[3].data||[]),...contributions.filter(c=>c.storage_path).map(c=>({id:c.id,kind:c.kind,path:c.storage_path,caption:c.title,created_at:c.created_at,storyBucket:'story-contributions'}))],contributions};
}
function storyResumeHTML(athlete,data){
  const name=k=>state.ref?.sports.find(s=>s.key===k)?.name||k;
  const logged=n=>n+' game'+(n===1?'':'s')+' logged', season=g=>g.season||'Season not set';
  return `<article class="story-resume"><span class="story-eyebrow">ATHLETE RÉSUMÉ</span><h2>${esc(athlete.first_name)}</h2>
    <p>Family-recorded sports history · ${logged(data.games.length)}</p>
    <h3>Sports &amp; positions</h3>${data.sports.length?'<ul>'+data.sports.map(s=>`<li>${esc(name(s.sport_key))}${s.positions?.length?' · '+esc(s.positions.join(', ')):''}${s.level?' · '+esc(s.level):''}</li>`).join('')+'</ul>':'<p>No sport recorded yet.</p>'}
    <h3>Achievements</h3>${data.achievements.length?'<ul>'+data.achievements.map(m=>`<li><strong>${esc(m.title)}</strong> · ${esc(fmtDate(m.milestone_date))}</li>`).join('')+'</ul>':'<p>No achievements recorded yet.</p>'}
    <h3>Seasons</h3>${data.games.length?'<ul>'+[...new Set(data.games.map(season))].map(sn=>`<li>${esc(sn)} · ${logged(data.games.filter(g=>season(g)===sn).length)}</li>`).join('')+'</ul>':'<p>No games logged yet.</p>'}
    <p class="muted-note">These records are entered by the family. They are not independently verified. Private notes, full birthdate, health measurements and media links are excluded from this résumé.</p></article>`;
}
// The day shown under a highlight. taken_on is already a calendar day. created_at is an instant, and cutting its text
// at the "T" gave the UTC day, so a clip saved in the evening in the Americas was dated tomorrow.
function storyClipDay(m){return m.taken_on||(m.created_at?localDay(new Date(m.created_at)):'');}
async function openAthleteStory(){
  const athlete={...state.active},userId=state.user?.id;
  if(!athlete.id||!userId)return;
  const sameSession=()=>state.user?.id===userId&&state.active?.id===athlete.id;
  const bg=sheet('<h3>Athlete Story</h3><p role="status">Loading the story…</p>');
  const card=bg.querySelector('.sheet');card.removeAttribute('aria-labelledby');card.setAttribute('aria-label','Athlete Story');
  let data,urls={};
  try{
    data=await storyLoad(athlete.id);
    if(!sameSession()||!bg.isConnected)return bg.remove();
    if(data.media.length){
      const signed=await storySigned(data.media);
      for(const m of data.media)urls[m.path]=signed[(m.storyBucket||'athlete-media')+':'+m.path];
    }
  }catch(error){
    console.error(error);if(!sameSession()||!bg.isConnected)return bg.remove();
    card.innerHTML='<h3>Could not load the story</h3><p role="alert">Check your connection and try again.</p><button class="btn ghost" id="storyRetry">Retry</button>';
    bg.querySelector('#storyRetry').onclick=()=>{bg.remove();openAthleteStory();};return;
  }
  if(!sameSession()||!bg.isConnected)return bg.remove();
  const editable=state.canEdit!==false,videos=data.media.filter(m=>m.kind==='video');
  const count=(n,what)=>`<span><b>${n}</b> ${what}${n===1?'':'s'}</span>`;
  const photoMarkup=m=>urls[m.path]?`<img src="${esc(urls[m.path])}" alt="${esc(m.caption||'Story photo')}" loading="lazy">`:'<p>Photo unavailable. Reopen the story to retry.</p>';
  card.classList.add('story-sheet');
  card.innerHTML=`<header class="story-hero"><span class="story-eyebrow">ATHLETE STORY · PRIVATE</span><h2>${esc(athlete.first_name)}’s story</h2><p>The wins, the work, and the moments worth keeping.</p><div class="story-counts">${count(data.achievements.length,'achievement')}${count(videos.length,'highlight')}${count(data.games.length,'game')}</div></header>
    <nav class="story-links" aria-label="Story sections"><a href="#storyHall">Hall of Fame</a><a href="#storyHighlights">Highlights</a><a href="#storyResume">Résumé</a></nav>
    <section id="storyHall"><div class="story-heading"><h3>Hall of Fame</h3>${editable?'<button class="btn sm amber" id="storyAddAward">＋ Achievement</button>':''}</div><p class="muted-note">Championships, awards, personal bests and milestones.</p>
    <div class="story-awards">${data.achievements.map(m=>`<article><span aria-hidden="true">🏆</span><time>${esc(fmtDate(m.milestone_date))}</time><h4>${esc(m.title)}</h4>${m.note?`<p>${esc(m.note)}</p>`:''}</article>`).join('')||(editable?'<p class="empty">Your first achievement belongs here. Add a title such as “League champions — Fall 2026.”</p>':'<p class="empty">No achievements saved yet.</p>')}</div>
    ${data.media.some(m=>m.kind==='photo')?'<h4>Story photos</h4><div class="story-photos">'+data.media.filter(m=>m.kind==='photo').map(photoMarkup).join('')+'</div>':''}</section>
    <section id="storyHighlights"><div class="story-heading"><h3>Highlights</h3>${editable?'<button class="btn sm ghost" id="storyAddHighlight">＋ Photo or video</button>':''}</div><p class="muted-note">${editable?'Your saved Journey videos, newest first. Add a caption such as “60-yard touchdown” and attach the clip to its game.':'Videos saved to the Journey, newest first.'}</p>
    <div class="story-clips">${videos.map(m=>`<article>${urls[m.path]?`<video controls playsinline preload="metadata" src="${esc(urls[m.path])}"></video>`:'<p>Video unavailable. Reopen the story to retry.</p>'}<h4>${esc(m.caption||'Untitled highlight')}</h4><p>${esc(fmtDate(storyClipDay(m)))}</p></article>`).join('')||(editable?'<p class="empty">Save a short game or practice clip to start your highlights.</p>':'<p class="empty">No videos saved yet.</p>')}</div>${editable?'<p class="muted-note">At the end of this page you can join clips into a highlight reel, or ask for an AI coaching review. A review is optional, and asks for your consent first.</p>':''}</section>
    ${data.contributions.length?'<section><h3>Approved story contributions</h3><div class="story-awards">'+data.contributions.map(c=>'<article><h4>'+esc(c.title)+'</h4><p>'+esc(c.note||'')+'</p><p class="muted-note">Approved by a parent</p></article>').join('')+'</div></section>':''}
    <section id="storyResume">${storyResumeHTML(athlete,data)}${editable?'<button class="btn ghost" id="storyExport">Save printable résumé</button><p class="muted-note">Downloads a text-only HTML file. Open it and use Print → Save as PDF. Review the contents before sharing.</p>':''}<p id="storyMessage" role="status"></p></section>
    ${editable?'<div class="story-links"><button class="btn ghost" id="storyCollab">Coach contributions &amp; sharing</button><button class="btn ghost" id="storyReel">Edit a highlight reel</button><button class="btn ghost" id="storyAI">AI coaching review</button></div>':''}
    <button class="btn ghost" id="storyClose">Back to Journey</button>`;
  bg.querySelectorAll('.story-links a').forEach(link=>link.onclick=e=>{
    // The keyboard and the screen reader go along, or the next press of Tab is back at the second link.
    const to=bg.querySelector(link.getAttribute('href'));
    e.preventDefault();to.tabIndex=-1;to.focus({preventScroll:true});
    to.scrollIntoView({behavior:(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches)?'auto':'smooth',block:'start'});
  });
  bg.querySelector('#storyClose').onclick=()=>bg.remove();
  if(editable){
    bg.querySelector('#storyCollab').onclick=()=>{if(!sameSession())return bg.remove();bg.remove();openStoryCollaboration();};
    bg.querySelector('#storyReel').onclick=()=>{if(!sameSession())return bg.remove();bg.remove();openStoryReel(data.media);};
    bg.querySelector('#storyAI').onclick=()=>{if(!sameSession())return bg.remove();bg.remove();openStoryAnalysis(data.media);};
    bg.querySelector('#storyAddAward').onclick=()=>{if(!sameSession())return bg.remove();bg.remove();openAddMilestone();};
    bg.querySelector('#storyAddHighlight').onclick=()=>{if(!sameSession())return bg.remove();bg.remove();openAddMedia(data.games);};
    bg.querySelector('#storyExport').onclick=async()=>{
      const button=bg.querySelector('#storyExport'),message=bg.querySelector('#storyMessage');button.disabled=true;
      try{
        const fresh=await storyLoad(athlete.id);
        if(!sameSession()||!bg.isConnected||state.canEdit===false)return;
        const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Athlete résumé</title><style>body{font:16px/1.6 system-ui;max-width:800px;margin:40px auto;padding:24px;color:#153a31}h2{font-size:32px}h3{margin-top:30px}.muted-note{font-size:13px;color:#53645e}</style><body>'+storyResumeHTML(athlete,fresh)+'</body></html>';
        assessmentDownload(html,'text/html;charset=utf-8','athlete-resume.html');message.textContent='Printable résumé saved.';
      }catch(error){console.error(error);if(sameSession()&&bg.isConnected)message.textContent='Could not export. Check your connection and try again.';}
      finally{button.disabled=false;}
    };
  }
}
