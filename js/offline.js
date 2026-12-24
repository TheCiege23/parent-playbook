// ===================================================================
//  OFFLINE — the week survives, the journey doesn't
// ===================================================================
// Design handoff, platform §4. sw.js is network-first for the shell and passes Supabase
// straight through, so before this the app opened offline and showed nothing.
//
// Two deliberate asymmetries:
//   - The WEEK is cached. It's small, non-sensitive, and it's the thing a parent needs
//     standing on a field with one bar of signal.
//   - The JOURNEY is not. Photos and game history are private media on short-lived
//     signed URLs; sw.js deliberately never stores them and this doesn't either. The
//     tabs that can't work say why instead of pretending.

const OW_WEEK_KEY = 'pp_week_cache';
const OW_DB = 'pp_outbox';
const OW_STORE = 'ops';

// ---- the week snapshot ----------------------------------------------------------
// Written after every successful render. Holds only what the offline screen shows:
// the built plan, who it's for, and which days are ticked.
// The Monday of a given date, as a plain local YYYY-MM-DD. Computed here rather than
// borrowed from program.js so the offline path carries no load-order dependency, and by
// calendar arithmetic rather than epoch milliseconds so a DST week cannot shift it.
function owWeekStart(d){
  const t = d || new Date();
  const x = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  x.setDate(x.getDate() - ((x.getDay()+6) % 7));
  return x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0');
}
function owSaveWeek(snapshot){
  try{
    localStorage.setItem(OW_WEEK_KEY, JSON.stringify({ at: Date.now(), week_start: owWeekStart(), user_id: owWho(), ...snapshot }));
  }catch(e){ /* quota or private mode — the app just loses its offline copy */ }
}
// Whose phone it is just now: whoever is signed in, or whose sign-in is kept here.
function owWho(){
  const user = (typeof state!=='undefined' && state && state.user) || (typeof ppKeptSession==='function' && (ppKeptSession()||{}).user) || null;
  return user ? user.id : null;
}
function owForgetWeek(){ try{ localStorage.removeItem(OW_WEEK_KEY); }catch(e){} }
// A phone can be shared, so a saved week is shown only to the account that saved it, and to nobody who is not signed in.
// One saved by a build that did not say whose it was is taken as theirs; the next week loaded replaces it.
function owWeekIsTheirs(c){ const who=owWho(); return !!who && (!c.user_id || c.user_id===who); }
// Why there is no usable week, which is not the same question as whether there is one.
// 'none' means nothing was ever saved on this device; 'stale' means a week was saved and
// it belongs to a different week. The offline screen says different things for those two,
// and telling a parent who used the app all last week that nothing was ever saved is a
// small lie that makes the app look broken.
function owWeekCacheState(){
  try{
    const raw = localStorage.getItem(OW_WEEK_KEY); if(!raw) return 'none';
    const c = JSON.parse(raw);
    if(!c || !c.days || !c.at || !owWeekIsTheirs(c)) return 'none';
    return (c.week_start && c.week_start === owWeekStart()) ? 'current' : 'stale';
  }catch(e){ return 'none'; }
}
function owReadWeek(){
  try{
    const raw = localStorage.getItem(OW_WEEK_KEY); if(!raw) return null;
    const c = JSON.parse(raw);
    if(!c || !c.days || !c.at || !owWeekIsTheirs(c)) return null;
    // A plan is only valid for the week it was built for, and an elapsed-time check is not
    // that. At eight days, a plan cached last Monday was still served THIS Monday — a new
    // week, carrying last week's ticked days — which is exactly the "Monday's session on the
    // following Thursday" failure the age check was meant to prevent. Compare weeks instead.
    // A snapshot from a build that recorded none is refused rather than trusted; the next
    // online render writes a fresh one.
    if(!c.week_start || c.week_start !== owWeekStart()) return null;
    return c;
  }catch(e){ return null; }
}

// ---- the outbox -----------------------------------------------------------------
// One queue for everything that changes state while offline. Every op carries the
// client-side id the online path would have used, so replay is an upsert and running
// it twice is harmless.
function owOpen(){
  return new Promise((res,rej)=>{
    if(!self.indexedDB) return rej(new Error('no indexedDB'));
    const r = indexedDB.open(OW_DB, 1);
    r.onupgradeneeded = ()=>{
      const db=r.result;
      if(!db.objectStoreNames.contains(OW_STORE)) db.createObjectStore(OW_STORE,{ keyPath:'id' });
    };
    r.onsuccess = ()=>res(r.result);
    r.onerror = ()=>rej(r.error);
  });
}
async function owTx(mode, fn){
  const db = await owOpen();
  return new Promise((res,rej)=>{
    const tx = db.transaction(OW_STORE, mode);
    const store = tx.objectStore(OW_STORE);
    let out;
    try{ out = fn(store); }catch(e){ rej(e); return; }
    tx.oncomplete = ()=>res(out && out.result !== undefined ? out.result : out);
    tx.onerror = ()=>rej(tx.error);
    // A phone with no room left ends the write with this and not with an error. Nothing answered then, and "Mark done"
    // went on spinning instead of saying it could not be kept.
    tx.onabort = ()=>rej(tx.error||new Error('the write was stopped'));
  });
}
async function owQueue(op){
  op.id = op.id || uuid();
  op.queued_at = Date.now();
  // Whose change this is. The outbox belongs to the phone, not to an account, and it is sent with whoever is
  // signed in at the time: see owMine().
  if(op.queued_by===undefined) op.queued_by = (typeof state!=='undefined' && state.user && state.user.id) || null;
  try{ await owTx('readwrite', s=>s.put(op)); owBadge(); return true; }
  catch(e){ console.error('outbox write failed', e); return false; }
}
// A change is sent only by the account that made it. On a shared phone, one parent's ticks and photos used to be
// replayed under whoever signed in next: written under the wrong sign-in when that account could edit the child,
// and refused, with "could not be saved" said to the wrong person, when it could not. They wait for their own
// account now. A change queued before this was recorded names nobody and is sent as before.
function owMine(op){ const who=owWho(); return !op.queued_by || !who || op.queued_by===who; }
// Everything waiting, or nothing at all when the phone keeps no store for this site, as some private windows and in-app
// browsers do not. The store used to be opened inside the promise, where a failure went nowhere: this never answered,
// and whatever waited for it (sending, and saving, opening or deleting a game) waited for good.
async function owAll(){
  try{
    const db = await owOpen();
    return await new Promise((res,rej)=>{
      const req = db.transaction(OW_STORE,'readonly').objectStore(OW_STORE).getAll();
      req.onsuccess = ()=>res(req.result||[]);
      req.onerror = ()=>rej(req.error);
    });
  }catch(e){ return []; }
}
async function owDelete(id){ try{ await owTx('readwrite', s=>s.delete(id)); }catch(e){} }
async function owCount(){ return (await owAll()).length; }
// One change, as the store has it now, or null when it is no longer there.
async function owGet(id){ return (await owAll()).find(op=>op.id===id) || null; }

// Replay. Upsert-by-id everywhere, so a flush that half-succeeded and runs again
// cannot double-log a session or duplicate a game.
const OW_REPLAY = {
  async session_done(op){
    return sb.from('sessions').upsert({
      athlete_id:op.athlete_id, done_on:op.done_on, title:op.title,
      kind:op.kind||null, week_index:op.week_index??null, created_by:op.created_by,
    },{ onConflict:'athlete_id,done_on,title' });
  },
  async session_undo(op){
    return sb.from('sessions').delete()
      .eq('athlete_id',op.athlete_id).eq('done_on',op.done_on).eq('title',op.title);
  },
  // Games and milestones both carry a client-side id, so replay is an upsert and a
  // half-finished flush can run again without duplicating the game.
  async game_log(op){
    return sb.from('games').upsert(op.row,{ onConflict:'id' });
  },
  async milestone_add(op){
    return sb.from('milestones').upsert(op.row,{ onConflict:'id' });
  },
  // Media carries the actual bytes. IndexedDB stores Blobs, so the file survives a
  // reload and a flat battery — which a File held only in memory would not.
  async media_upload(op){
    const path = op.path;
    const { error:ue } = await sb.storage.from('athlete-media')
      .upload(path, op.blob, { contentType:op.content_type||'application/octet-stream', upsert:true });
    if(ue) return { error:ue };
    const row = {
      id:op.id, athlete_id:op.athlete_id, game_id:op.game_id||null, path,
      kind:op.kind, caption:op.caption||null, taken_on:op.taken_on||null,
      created_by:op.created_by,
    };
    const saved = await sb.from('media').upsert(row,{ onConflict:'id' });
    // The game a photo was for can be deleted while its file is still going up, which takes minutes for a video.
    // The database then refuses the row for naming a game that is not there (23503), and the photo was counted as
    // one that "could not be saved". It is kept without the link, which is what the database does itself for
    // photos already uploaded when their game is deleted.
    if(saved && saved.error && String(saved.error.code)==='23503' && row.game_id){
      return sb.from('media').upsert({ ...row, game_id:null },{ onConflict:'id' });
    }
    return saved;
  },
};

// ---- large files wait for Wi-Fi -------------------------------------------------
// A 60MB clip on a cellular plan at a football field is somebody's data allowance.
// Held by default with an explicit override, never silently dropped.
const OW_BIG_FILE = 10*1024*1024;
function owIsMetered(){
  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if(!c) return false;                       // unknown: assume unmetered, don't block
  if(c.saveData) return true;
  return ['cellular','2g','3g'].includes(c.type) || ['slow-2g','2g','3g'].includes(c.effectiveType);
}
function owShouldHold(file){ return file && file.size > OW_BIG_FILE && owIsMetered(); }

// Queue files for upload later — offline, or held back off Wi-Fi. The Blob goes into
// IndexedDB rather than being kept in memory, so the clip survives a reload, a tab
// close, and a flat battery. `force` is the "Send now" override.
// `athleteId` is whose they are, for a caller that has waited for something since: another child can be open by then.
async function owQueueMedia(files, { gameId=null, caption=null, takenOn=null, force=false, athleteId=null }={}){
  const child=athleteId||state.active.id; let n=0, held=0; const took=[];
  for(const file of [...files]){
    if(!force && navigator.onLine && !owShouldHold(file)) continue;   // caller uploads it directly
    const isVid=(file.type||'').startsWith('video');
    let ext=(file.name.split('.').pop()||'').toLowerCase().replace(/[^a-z0-9]/g,'');
    if(!ext) ext=isVid?'mp4':'jpg';
    const id=uuid();
    const ok=await owQueue({ id, kind_op:'media_upload',
      athlete_id:child, game_id:gameId, kind:isVid?'video':'photo',
      path:`${child}/${id}.${ext}`, blob:file, content_type:file.type||null,
      caption, taken_on:takenOn, created_by:state.user.id,
      // Held-for-Wi-Fi items are queued but not flushed until we're unmetered, unless
      // the parent said send now.
      hold_for_wifi: !force && owShouldHold(file) });
    // A file counts only when the outbox really took it. A failed write (storage full, private
    // mode) was counted as queued too, so the caller skipped the upload and the photo went nowhere.
    if(!ok) continue;
    if(!force && navigator.onLine && owShouldHold(file)) held++;
    n++; took.push(file);
  }
  // `files` names the ones taken, so uploadMedia uploads exactly the rest and nothing is sent twice.
  return { queued:n, heldForWifi:held, files:took };
}

// Send everything that was waiting for Wi-Fi, right now, on whatever connection.
async function owSendHeldNow(){
  const ops=(await owAll()).filter(owMine);
  for(const op of ops) if(op.hold_for_wifi){ op.hold_for_wifi=false; await owTx('readwrite', s=>s.put(op)); }
  return owFlush();
}

// Changes that nobody is waiting for any more: a child or an account that has been deleted, or a day ticked again since.
async function owForget(gone){
  for(const op of await owAll()) if(gone(op)) await owDelete(op.id);
  owBadge();
}
// What a waiting change is about, where a newer one can be saved straight to the server in the meantime: one game, or
// one session on one day.
function owTickKey(athleteId, date, title){ return ['tick',athleteId,date,title].join('|'); }
function owKey(op){
  if(op.kind_op==='game_log') return op.row ? op.row.id : null;
  return op.kind_op==='session_done' || op.kind_op==='session_undo' ? owTickKey(op.athlete_id, op.done_on, op.title) : null;
}

// A game deleted while changes for it were still waiting here. A queued edit would bring the
// game back, and a queued photo that names it would be refused. The edit is dropped. The photo
// is kept and only loses its link to the game, as the database does for photos already uploaded.
async function owForgetGame(gameId){
  for(const op of await owAll()){
    if(op.kind_op==='game_log' && op.row && op.row.id===gameId) await owDelete(op.id);
    else if(op.kind_op==='media_upload' && op.game_id===gameId){
      op.game_id=null; try{ await owTx('readwrite', s=>s.put(op)); }catch(e){}
    }
  }
}

// A game saved straight to the server makes any copy of it still waiting here out of date. Sent later, the older
// copy was written over the newer one: a game logged with no signal and given its stats once the signal was back
// lost them when the outbox finally ran.
async function owDropGameEdits(gameId){
  for(const op of await owAll()) if(op.kind_op==='game_log' && op.row && op.row.id===gameId) await owDelete(op.id);
}

// The newest copy of a game still waiting here, or null. Until it is sent, a game changed with no signal is newer
// on this phone than on the server: the editor starts from this copy, and "it will sync" is said only while there
// is one.
async function owQueuedGame(gameId){
  const waiting=(await owAll()).filter(op=>op.kind_op==='game_log' && op.row && op.row.id===gameId && owMine(op));
  waiting.sort((a,b)=>a.queued_at-b.queued_at);
  return waiting.length ? waiting[waiting.length-1] : null;
}

// What the pass under way is sending at this moment, and what is being saved or deleted straight to the server (owKey).
let owSending = null;
const owGuarded = new Map();
// A game saved or deleted straight to the server while a pass is under way. The pass must not send its own older
// copy of that game at the same moment: two requests can land in either order, and when the older one landed
// second the stats and notes just typed were gone, or a game just deleted came back. While `direct` runs the pass
// leaves that game's copies alone (owFlush), and a copy already on its way is allowed to land first. `direct` also
// drops or forgets the waiting copies itself, before the pass is let back at them. The same for a day that is ticked or
// unticked (tickDirectly, js/program.js), whose key is owTickKey().
async function owGameGuard(key, direct){
  owGuarded.set(key, (owGuarded.get(key)||0)+1);
  try{
    if(owSending && owSending.key===key) await owSending.done;
    return await direct();
  } finally {
    const left=(owGuarded.get(key)||1)-1;
    if(left>0) owGuarded.set(key, left); else owGuarded.delete(key);
  }
}

// A change the server refuses is tried this many times, on separate flushes, and then left
// alone. It stays in the outbox either way: set aside, never deleted.
const OW_REFUSED_MAX = 3;
// Whether a failed replay is the server saying no to this one change (access to that child was
// removed, the child was deleted, another account is signed in), as opposed to no answer at
// all, a server in trouble, or a sign-in that has lapsed. Those three say nothing about the
// change itself, so they are never counted against it.
function owRefused(error, status){
  if(!error || !navigator.onLine) return false;
  if(/jwt|jws|signature|refresh token|not authenticated|invalid claim/i.test(String(error.message||''))) return false;
  const code=String(error.code||'');
  // The database busy, restarting, read-only or unreachable, and PostgREST's own connection
  // and sign-in errors: trouble on the server's side, not a no to this change.
  if(/^(PGRST[03]|08|25|40|53|57|58|XX)/.test(code)) return false;
  const seen=[status, error.status, error.statusCode].map(Number).filter(Boolean);
  if(seen.some(s=>s===401||s===405||s===408||s===429||s>=500)) return false;
  // A no has to come from the server itself. The database always sends its own code with one;
  // a request that never arrived carries none, and neither does a bare 403 or 404 from
  // something in between answering for it (a Wi-Fi sign-in page, a network filter).
  if(/^(PGRST\d+|[0-9A-Z]{5})$/.test(code)) return true;
  // The file store has no such code. Its errors carry its own status instead.
  return error.statusCode!=null && seen.some(s=>s>=400);
}
// Refusals are counted per account, so a change one parent queued, refused while someone else
// was signed in on this phone, gets its tries back when that parent signs in again.
function owRefusals(op){ return (state.user && op.refused_by===state.user.id) ? (op.refused||0) : 0; }

let owFlushing = false;
async function owFlush(){
  if(owFlushing || !navigator.onLine || !state.user) return { sent:0, left:await owCount() };
  owFlushing = true;
  // The pass is for this account. Logging out in the middle of it left the rest to be sent by nobody. The database does
  // not refuse an undo from nobody, it finds no row to undo and says so with no error, and the undo was then crossed off.
  const who = state.user.id, stillWho = ()=>!!state.user && state.user.id===who;
  let sent = 0, refused = 0;
  try{
    const ops = await owAll();
    ops.sort((a,b)=>a.queued_at-b.queued_at);
    const metered = owIsMetered();
    for(const listed of ops){
      // The list was read when the pass began, and a pass can take minutes: a video goes up inside it. By the time
      // a change's turn comes it may have been dropped (its game was saved straight to the server, or deleted) or
      // altered (a photo unlinked from a deleted game, a held file released by Send now). The copy that was listed
      // used to be sent regardless: a game logged with no signal, then given its stats once the signal was back,
      // lost them to its own older copy when the pass reached it. Each change is read again when its turn comes.
      const op = await owGet(listed.id);
      if(!stillWho()) break;
      if(!op) continue;
      // A big clip held for Wi-Fi stays held until we're actually on Wi-Fi, or the
      // parent taps Send now. It is queued, never dropped.
      if(op.hold_for_wifi && metered) continue;
      if(!owMine(op)) continue;                           // another account's; it waits for that account
      if(owRefusals(op) >= OW_REFUSED_MAX) continue;      // set aside, see below
      const key = owKey(op);
      if(key && owGuarded.has(key)) continue;             // being saved or deleted directly: see owGameGuard()
      const fn = OW_REPLAY[op.kind_op];
      if(!fn){ await owDelete(op.id); continue; }        // unknown op from an older build
      const done = (async()=>{ try{ return (await fn(op)) || {}; }catch(e){ return { error:e }; } })();
      owSending = { key, done };
      const { error, status } = await done;
      owSending = null;
      if(!stillWho()) break;                              // whose it was sent as is not known. It is sent again, harmlessly
      if(error){
        console.error('replay failed', op.kind_op, error);
        // This used to stop at the first failure of any kind. One change the server would never
        // take then sat at the head of the queue for good, and every tick, game and photo behind
        // it never synced. A refusal is now counted against that one change, reported, and
        // stepped over so the rest go through.
        if(owRefused(error, status)){
          // Counted on the change as the store has it now. Writing back the copy read before the send undid
          // whatever had happened to it meanwhile: a photo unlinked from a deleted game got its link back, and
          // was then refused for good.
          const now = await owGet(op.id);
          if(now){
            now.refused = owRefusals(now)+1; now.refused_by = state.user.id;
            try{ await owTx('readwrite', s=>s.put(now)); }catch(e){}
          }
          if(typeof reportError==='function') reportError(error, 'outbox:refused:'+op.kind_op);
          refused++; continue;
        }
        // No answer, or a server in trouble: the network is probably still bad, and
        // hammering the rest achieves nothing. They stay queued.
        break;
      }
      await owDelete(op.id); sent++;
    }
  } finally { owFlushing = false; owSending = null; }
  owBadge();
  return { sent, left: await owCount(), refused };
}

// A quiet count, never a red badge. Queued work isn't an error. It is on the Week and the Journey (bindTop, js/shell.js,
// fills it in) and on the screens shown with no connection. Until 2026-12-23 it was only on those last ones, so the
// one place that offered to send a large file over mobile data was a phone with no connection to send it with.
async function owBadge(){
  const el=document.getElementById('owBadge'); if(!el) return;
  const ops=(await owAll()).filter(owMine);
  el.hidden = ops.length===0;
  if(!ops.length) return;
  // A change the server refused for good is not "waiting to sync", and saying so would be a
  // count that never goes down. It gets its own plain line.
  const stuck=ops.filter(o=>(o.refused||0)>=OW_REFUSED_MAX).length;
  const held=ops.filter(o=>o.hold_for_wifi && (o.refused||0)<OW_REFUSED_MAX).length;
  const other=ops.length-held-stuck;
  const bits=[];
  if(other) bits.push(other===1?'1 change waiting to sync':`${other} changes waiting to sync`);
  // Held files get their own line WITH the override, because "waiting" with no way to
  // act on it is just a nag.
  if(held) bits.push(held===1?'1 large file waiting for Wi-Fi':`${held} large files waiting for Wi-Fi`);
  if(stuck) bits.push(stuck===1?'1 change could not be saved':`${stuck} changes could not be saved`);
  el.innerHTML = esc(bits.join(' · ')) + (held?' <button class="owsend" id="owSendNow">Send now</button>':'');
  const b=document.getElementById('owSendNow');
  if(b) b.onclick=async()=>{
    // The button is switched off, and gone once the files are sent, and the focus would go with it to the top of the
    // whole page. The section has it instead.
    const section=document.getElementById('screen');
    if(section && document.activeElement===b) section.focus({preventScroll:true});
    b.disabled=true; b.textContent='Sending…';
    const r=await owSendHeldNow();
    if(r.sent||r.refused){ owSaid(r); return; }
    toast('Could not send. It will go the next time you have a connection.');
    owBadge();
  };
}

// Which of the two screens that show what the outbox sends is on screen: the Week (ticks) or the Journey (games,
// milestones, photos). Its own rows are on the page, or its own Retry screen is. Asked of the page and not only of
// the address, because a screen that takes over the whole page leaves the address as it was.
function owShowing(){
  if(document.querySelector('#screen [data-day]')) return 'week';
  if(document.querySelector('#screen #athleteStory')) return 'journey';
  if(document.querySelector('#screen #ppRetry')){
    if(location.hash==='#week') return 'week';
    if(location.hash==='#journey') return 'journey';
  }
  return null;
}

// Send what is waiting, and say what happened. The two moments it can work: when the connection comes back, and
// when the app opens with someone signed in.
async function owSync(){ return owSaid(await owFlush()); }
function owSaid(r){
  const said=[];
  if(r.sent) said.push(r.sent===1?'Synced 1 change':`Synced ${r.sent} changes`);
  // A change the server said no to is said out loud, never set aside without a word.
  if(r.refused) said.push(r.refused===1?'1 change could not be saved':`${r.refused} changes could not be saved`);
  if(said.length) toast(said.join('. '));
  // This used to redraw the Week whatever was on screen, so getting signal back threw away a
  // half-filled Profile, Account or add-a-child form. Only the Week and the Journey show these
  // changes, so one is redrawn only when it is what the parent is looking at. The Journey was
  // left out at first: a game logged with no signal was still missing from it after it had
  // synced, and got logged a second time. The parent did not ask for this redraw, so it keeps
  // their place on the page.
  const showing = owShowing();
  if((r.sent||r.refused) && typeof renderApp==='function' && state.active && showing) renderApp(showing, false, { stay:true });
  return r;
}

// The connection is back: what was waiting is sent, and a screen that could only say there was no connection opens
// again. It used to stay up, read-only, until someone thought to tap Try again.
async function owBack(){
  // A page that opened with no connection never loaded the account or the child, so it starts over.
  if(document.querySelector('#owRetry, .ow-fail')){ location.reload(); return; }
  const synced = owShowing();                              // if anything is sent, owSaid() draws this one again itself
  const r = await owSync();
  if(synced && (r.sent||r.refused)) return;
  if(document.querySelector('#screen #ppRetry')) renderApp(state.shownTab, true);
  // A coach's page says which of its parts could not be read. One press asks for all of it again, and keeps what is typed.
  const part=document.querySelector('#screen [data-tc-retry]'); if(part) part.click();
}
function owInit(){
  window.addEventListener('online', owBack);
  window.addEventListener('offline', owBadge);
  // The send at app open is not here. This runs as the page loads, before anyone is signed in, and owFlush does
  // nothing without an account: the flush that used to sit on this line never sent anything, so a tick made with
  // no signal stayed on the phone until the connection next dropped and came back. afterLogin() (js/auth.js) calls
  // owSync() once the first screen is drawn.
}

// ---- three distinct failure screens ---------------------------------------------
// bootError showed one message for offline, server-unreachable and signed-out. They
// need different screens because they need different actions from the person reading.
function owFailureKind(err){
  if(!navigator.onLine) return 'offline';
  const m = String(err && (err.message||err) || '').toLowerCase();
  if(/jwt|refresh token|not authenticated|invalid claim/.test(m)) return 'signed_out';
  return 'unreachable';
}

// No connection, or no answer, but we have a cached week — show it, read-only, and say so.
// This is the whole page, with no Account behind it, and a phone can be shared, so it has a way out of its own. Not while
// the app is still being opened behind it: that would draw the child again over the log-in form.
function owRenderCachedWeek(cache, why){
  root.innerHTML = owCachedWeekHtml(cache, why, 'owRetry', why!=='slow');
  owBadge();
  $("#owRetry").onclick=()=>location.reload();
  { const o=$("#owOut"); if(o) o.onclick=logOutOfApp; }
}
// Five seconds with no answer is a weak signal, or a server that is down. The week saved on this phone is more use at a
// field than a spinner, so it goes up while the app keeps trying behind it, and whatever loads then replaces it. If the
// app is already drawn around it, only the empty section is filled: the week on its way is written into that.
function owSlowWeek(){
  const s = document.getElementById('screen');
  if(s && (s.firstElementChild || state.shownTab!=='week' || state.role==='coach')) return;
  const cache = owReadWeek();
  if(!cache){
    const said = s ? null : document.querySelector('#root > .center-screen > div:last-child');
    if(said && said.textContent==='Loading…') said.textContent = 'Still connecting…';
    return;
  }
  if(!s) return owRenderCachedWeek(cache, 'slow');
  if(!state.active || cache.athlete_id!==state.active.id) return;
  s.innerHTML = owCachedWeekHtml(cache, 'slow', 'owRetry');
  owBadge();
  $("#owRetry").onclick=()=>location.reload();
}
function owCachedWeekHtml(cache, why, retryId, out){
  const days = cache.days||[];
  const head = { slow:'Still connecting', unreachable:'We can\'t reach Parent Playbook' }[why] || 'You\'re offline';
  const doneSet = new Set(cache.done||[]);
  const todayIdx = (new Date().getDay()+6)%7;
  return H`
    <div class="ow-bar" role="status"><i aria-hidden="true">📡</i><div><b>${head}</b><span>Showing the week we saved${cache.at?' · '+esc(owAgo(cache.at)):''}</span></div></div>
    <div class="app-pad" style="padding-top:8px">
      <div class="top" style="padding-left:0;padding-right:0">
        <div class="who"><div class="avatar">${esc((cache.first_name||'?')[0].toUpperCase())}</div>
          <div><h3>${esc(cache.first_name||'')}</h3><span>${esc(cache.sub||'')}</span></div></div>
      </div>
      <p id="owBadge" class="ow-queued" hidden></p>
      ${days.map((w,i)=>H`
        <div class="day ${doneSet.has(i)?'is-done':''} ${i===todayIdx?'is-today':''}">
          <span class="chk static ${w.t==='rest'?'rest':''} ${doneSet.has(i)?'seen':''}" aria-hidden="true">${doneSet.has(i)?'✓':(w.t==='rest'?'z':'')}</span>
          <div class="d"><b>${esc(w.d)}</b>${i===todayIdx?'<span>Today</span>':'<span>&nbsp;</span>'}</div>
          <div class="body"><h4>${esc(w.title)}</h4><p>${esc(w.sub||'')}</p></div>
          <span class="tag t-${esc(w.t)}">${esc(w.type)}</span>
        </div>`).join('')}
      <div class="card app-pad" style="margin-top:14px">
        <div class="grow" style="border:none;padding:0"><div class="gi">🔒</div>
          <div class="gt"><b>Journey and Growth need a connection</b><span>Photos and game history are never stored on this device — that's deliberate.</span></div></div>
      </div>
      <button class="btn ghost" id="${retryId}" style="margin-top:16px">Try again</button>
      ${out?'<button class="logout-plain" id="owOut">Log out</button>':''}
    </div>`;
}
function owAgo(ts){
  const m=Math.round((Date.now()-ts)/60000);
  if(m<2) return 'just now';
  if(m<60) return m+' minutes ago';
  const h=Math.round(m/60); if(h<24) return h===1?'an hour ago':h+' hours ago';
  const d=Math.round(h/24); return d===1?'yesterday':d+' days ago';
}
