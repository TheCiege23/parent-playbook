const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {fakeSupabase}=require('./support/fake-supabase.cjs');
function ctx(sb){const c={sb,state:{ref:{sports:[{key:'football',name:'Football'}]}},esc:s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'),fmtDate:s=>s};vm.createContext(c);vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/athlete-story.js'),'utf8'),c);return c;}
test('story loader scopes every record to the chosen athlete',async()=>{
  const c=ctx(fakeSupabase({games:[{athlete_id:'a',season:'Fall'},{athlete_id:'b',season:'Secret'}],milestones:[],media:[],athlete_sports:[]}));
  const d=await c.storyLoad('a');assert.equal(d.games.length,1);assert.equal(d.games[0].season,'Fall');
});
test('story loader rejects partial failures instead of presenting missing achievements',async()=>{
  const c=ctx(fakeSupabase({}, {errors:{'select:milestones':{message:'offline'}}}));await assert.rejects(c.storyLoad('a'));
});
test('resume escapes entered titles and excludes notes, birthdays, measurements and media URLs',()=>{
  const c=ctx();const html=c.storyResumeHTML({first_name:'<script>alert(1)</script>',birthdate:'PRIVATE_BIRTHDAY'},
    {sports:[{sport_key:'football',positions:['RB']}],games:[{season:'Fall',notes:'PRIVATE_NOTE'}],achievements:[{title:'<img src=x>',milestone_date:'2026-09-26',note:'PRIVATE_NOTE'}],media:[{path:'SECRET_URL'}],measurements:[{value:'PRIVATE_MEASUREMENT'}]});
  assert.match(html,/&lt;script&gt;/);assert.match(html,/&lt;img/);assert.match(html,/Football/);
  for(const secret of ['PRIVATE_BIRTHDAY','PRIVATE_NOTE','SECRET_URL','PRIVATE_MEASUREMENT'])assert.equal(html.includes(secret),false);
});
// Somebody invited to follow the athlete cannot add to the story. They were told to add their first achievement, and to
// save a clip, with no button to do either.
test('an empty story asks a parent to add to it, and tells a follower there is nothing yet',async()=>{
  const {site,rows,PAT}=require('./support/stand-in-site.cjs');
  const read=async role=>{
    const s=await site({user:PAT,answer:call=>call.table==='athlete_access'?rows([{athlete_id:'kid-1',role}]):call.table==='family_members'?rows([]):null});
    s.ctx.openAthleteStory();await s.rest();
    const words=s.$('.story-sheet').textContent;
    return {words,buttons:['#storyAddAward','#storyAddHighlight','#storyExport','#storyCollab'].map(id=>!!s.$(id))};
  };
  const follower=await read('family_view'),parent=await read('co_parent');
  assert.match(follower.words,/No achievements saved yet\./);assert.match(follower.words,/Videos saved to the Journey, newest first\./);assert.match(follower.words,/No videos saved yet\./);
  assert.doesNotMatch(follower.words,/Your first achievement|Add a |Save a short game|highlight reel|AI coaching/);
  // One thing the note names, one button: the words are the button's own.
  assert.match(parent.words,/join clips into a highlight reel, or ask for an AI coaching review.*Edit a highlight reelAI coaching review/s);
  assert.deepEqual(follower.buttons,[false,false,false,false]);
  assert.match(parent.words,/Your first achievement belongs here\..*Save a short game or practice clip/s);
  assert.deepEqual(parent.buttons,[true,true,true,true]);
});
test('an empty resume says what is not recorded, and gives the person it is handed to no instructions',()=>{
  const html=ctx().storyResumeHTML({first_name:'QA'},{sports:[],games:[],achievements:[]});
  for(const words of [/0 games/,/No sport recorded yet/,/No games logged yet/,/No achievements recorded yet/])assert.match(html,words);
  assert.doesNotMatch(html,/\bAdd\b/);
});
test('the story counts one thing as one, and its links take the keyboard to the section',async()=>{
  const {site,rows,PAT}=require('./support/stand-in-site.cjs');
  const kept={games:[{id:'g1',athlete_id:'kid-1',game_date:'2026-12-01'}],milestones:[],media:[{id:'m1',athlete_id:'kid-1',kind:'video',path:'a',created_at:'2026-12-01T10:00:00Z'}]};
  const open=async()=>{const s=await site({user:PAT,answer:call=>kept[call.table]&&!call.one?rows(kept[call.table]):null});s.ctx.openAthleteStory();await s.rest();return s;};
  const counts=s=>s.$('.story-counts').children.map(el=>el.textContent);
  const s=await open();
  assert.deepEqual(counts(s),['0 achievements','1 highlight','1 game']);
  for(const id of ['storyHall','storyHighlights','storyResume']){
    const to=s.$('#'+id);let seen=0;to.scrollIntoView=()=>{seen++;};
    await s.tap(s.$('.story-links a[href="#'+id+'"]'));
    assert.deepEqual([s.page.document.activeElement===to,seen],[true,1],id);
  }
  kept.games.push({id:'g2',athlete_id:'kid-1',game_date:'2026-12-02'});kept.milestones.push({id:'w',title:'Champions',milestone_date:'2026-11-01'});
  assert.deepEqual(counts(await open()),['1 achievement','1 highlight','2 games']);
});
