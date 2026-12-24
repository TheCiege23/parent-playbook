// ===================================================================
//  RUN A PRACTICE — a roster owner's plan for a whole group of young kids
// ===================================================================
// The weekly plan is one parent and one child at home. This is the other half of a volunteer coach's week:
// a gym, a dozen six-year-olds and forty-five minutes. It gives a session laid out block by block, a library
// of group drills by skill, and notes on coaching the age.
//
// Three rules shape the content, and tests/coach-practice.test.cjs holds them:
//   1. Nobody sits out. No elimination games and no running as a consequence. A child who is "out" at six
//      is a child not practising, and laps teach them that moving is the punishment.
//   2. Every drill says how many kids it takes and what it needs, because a drill written for one child
//      turns into a line of eleven waiting.
//   3. Provenance, as ARCHITECTURE.md sets it for all training content: nothing here claims a source it
//      does not have. The drills are the Parent Playbook library and say so. The one outside fact, the ball
//      and basket for the age, names where it comes from and links to it.
//
// No child's data is read: the screen needs the team's name, sport and practice days, which the roster owner
// already holds. It renders into root and never touches state.active, the same way js/org-insights.js does.
// The only thing kept is two numbers on this device, how many kids came and how many balls there are, so a
// coach does not retype them at every practice.

const CP_CATS = [
  { key:'warmup',    label:'Warm-up' },
  { key:'dribbling', label:'Dribbling' },
  { key:'passing',   label:'Passing' },
  { key:'shooting',  label:'Shooting' },
  { key:'defense',   label:'Defense' },
  { key:'game',      label:'Game' },
  { key:'cooldown',  label:'Cool-down' },
];
const CP_SKILLS = ['dribbling','passing','shooting','defense'];
const CP_AGE_NOTE = 'Written for ages 5 to 8';

// sport:null is for any sport. `kids` and `need` are the group setup; `say` is one cue, in words a six-year-old
// can hold; `watch` is the thing that usually goes wrong; `easier` and `harder` let one drill fit a mixed group.
const CP_DRILLS = [
  // ---- warm-ups: any sport ----
  { id:'wu-lights', cat:'warmup', sport:null, title:'Red light, green light', minutes:4,
    kids:'Everyone, spread along one line', need:'Open floor',
    how:['Green light: jog to the far line. Red light: freeze on two feet, knees bent.',
         'Add yellow light for a slow walk and purple light for a skip.',
         'Nobody goes back to the start. A wobble just means "show me your best freeze".'],
    say:'Two feet, freeze like a statue.', watch:'Sending kids back to the start turns it into waiting. Keep everyone moving.',
    easier:'Walk instead of jog.', harder:'Freeze on one foot, or change direction on "blue light".' },
  { id:'wu-animals', cat:'warmup', sport:null, title:'Animal walks', minutes:4,
    kids:'Everyone, side by side', need:'Open floor, about half a court',
    how:['Bear walk across on hands and feet. Walk back.',
         'Frog jumps across. Walk back.',
         'Crab walk halfway, then gallop like a horse the rest.',
         'Let a child pick the last animal.'],
    say:'Big and slow, like the real animal.', watch:'Racing. It is a warm-up, so praise the best bear, not the fastest.',
    easier:'Halve the distance.', harder:'Go backwards for the bear walk.' },
  { id:'wu-coachsays', cat:'warmup', sport:null, title:'Coach says', minutes:4,
    kids:'Everyone, facing you with arm-width space', need:'Nothing',
    how:['Call "Coach says…" with a movement: jump and land soft, touch your toes, ready stance, slide two steps.',
         'A call without "Coach says" is a trick. Anyone caught does a silly dance and stays in.',
         'Finish with three calls in a row to get them listening.'],
    say:'Eyes on me, ears on.', watch:'Making caught players sit down. Everyone stays in the game.',
    easier:'No trick calls for the first minute.', harder:'Let a child be the caller.' },
  { id:'wu-leader', cat:'warmup', sport:null, title:'Follow the leader', minutes:4,
    kids:'Groups of four or five in a snake', need:'Open floor',
    how:['Each snake jogs around the space behind its leader.',
         'The leader chooses the move: high knees, side steps, big arm circles, tiptoes.',
         'On your whistle the leader goes to the back and the next child leads.'],
    say:'Copy the leader, keep your space.', watch:'One long line of twelve. Small snakes mean everyone leads once.',
    easier:'You lead the first round.', harder:'Leaders add a jump stop on every clap.' },

  // ---- dribbling ----
  { id:'dr-everybody', cat:'dribbling', sport:'basketball', title:'Everybody dribbles', minutes:5,
    kids:'Everyone, a ball each, spread out', need:'One ball per child',
    how:['Right hand, standing still. Then left hand.',
         'Call "low" for knee height and "high" for waist height.',
         'Hold up fingers while they dribble. They shout the number, which gets eyes off the ball.',
         'Finish with ten dribbles with the hand they find harder.'],
    say:'Fingertips push, eyes on my hand.', watch:'Slapping with a flat palm. Show soft fingers spread wide.',
    easier:'Bounce and catch with two hands.', harder:'Walk in a circle while dribbling.' },
  { id:'dr-lights', cat:'dribbling', sport:'basketball', title:'Red light, green light with a ball', minutes:6,
    kids:'Everyone, a ball each, along the baseline', need:'One ball per child',
    how:['Green light: dribble forward at a walk or jog.',
         'Red light: stop on two feet and hold the ball at the hip.',
         'Yellow light: dribble on the spot.',
         'Go to half court and turn around. Nobody is sent back.'],
    say:'Stop on two feet, hug the ball.', watch:'Running faster than they can control. Slow is fine.',
    easier:'Carry the ball on red light, dribble only on green.', harder:'Other hand on the way back.' },
  { id:'dr-tag', cat:'dribbling', sport:'basketball', title:'Dribble tag in the box', minutes:6,
    kids:'Everyone, a ball each, inside a marked box', need:'One ball per child, four cones',
    how:['Mark a box about the size of the key for six kids, half court for twelve.',
         'Two taggers dribble and try to touch others on the shoulder.',
         'Tagged players do five dribbles on the spot, then they are back in.',
         'Change taggers every minute.'],
    say:'Keep your dribble alive.', watch:'A box too big means nobody gets tagged; too small and they collide.',
    easier:'Taggers do not need a ball.', harder:'Everyone uses the harder hand.' },
  { id:'dr-sharks', cat:'dribbling', sport:'basketball', title:'Sharks and minnows', minutes:6,
    kids:'Everyone; two sharks without a ball, the rest with one', need:'One ball per minnow',
    how:['Minnows line up on the baseline with a ball. Sharks stand in the middle.',
         'On "swim", minnows dribble to the far line. Sharks try to tap a ball away.',
         'A minnow who loses the ball picks it up and keeps going. Nobody is out.',
         'New sharks every two crossings.'],
    say:'Body between the shark and the ball.', watch:'Sharks grabbing arms. Sharks may only touch the ball.',
    easier:'One shark.', harder:'Sharks hold hands as a pair.' },

  // ---- passing ----
  { id:'pa-partner', cat:'passing', sport:'basketball', title:'Partner passes', minutes:5,
    kids:'Pairs, about three big steps apart', need:'One ball per pair',
    how:['Chest pass: two hands, step toward your partner, thumbs finish pointing down.',
         'Bounce pass: aim for a spot two-thirds of the way across.',
         'The catcher shows ten fingers as a target before every pass.',
         'Count ten catches in a row together, then take one step back.'],
    say:'Step and push. Show me ten fingers.', watch:'Passing to a partner who is not looking. The target hands come first.',
    easier:'Stand closer and roll or bounce only.', harder:'One partner slides two steps before catching.' },
  { id:'pa-names', cat:'passing', sport:'basketball', title:'Name circle', minutes:5,
    kids:'Circles of five or six', need:'One ball per circle',
    how:['Say a teammate\'s name, then pass to them.',
         'After passing, clap twice so everyone stays switched on.',
         'Once it flows, add a second ball to the circle.'],
    say:'Name first, then pass.', watch:'The same two friends passing to each other. Ask for a new name every time.',
    easier:'Bounce passes only.', harder:'Pass, then jog to that teammate\'s spot.' },
  { id:'pa-middle', cat:'passing', sport:'basketball', title:'Three and one in the middle', minutes:6,
    kids:'Groups of four', need:'One ball and three cones per group',
    how:['Three passers stand on a triangle of cones about four steps apart.',
         'One defender in the middle tries to touch the ball.',
         'Passers may not throw over the top. Bounce or chest pass only.',
         'Swap the middle player every 30 seconds, touch or no touch.'],
    say:'Fake one way, pass the other.', watch:'Leaving a child in the middle until they win it. The clock swaps them.',
    easier:'The defender walks.', harder:'Passers have three seconds to pass.' },
  { id:'pa-move', cat:'passing', sport:'basketball', title:'Pass and slide', minutes:5,
    kids:'Pairs, travelling down the court', need:'One ball per pair',
    how:['Partners face each other three steps apart and side-step down the court.',
         'Pass back and forth as they go. No dribbling.',
         'Walk back down the outside and go again.'],
    say:'Catch, then pass. Feet keep moving.', watch:'Pairs drifting far apart. Keep them close enough to succeed.',
    easier:'Stop to pass, then move.', harder:'Finish with a shot close to the basket.' },

  // ---- shooting ----
  { id:'sh-form', cat:'shooting', sport:'basketball', title:'Close-in form shots', minutes:6,
    kids:'Threes at each basket, more baskets is better', need:'One ball per group, lowered basket if you have one',
    how:['Stand one big step from the basket, to the side so the backboard helps.',
         'Ball on the shooting hand, other hand on the side as a helper.',
         'Bend knees, push up, reach into the cookie jar on the high shelf.',
         'Two shots each, then the next child. Rebound your own ball.'],
    say:'Bend, push, reach high.', watch:'Backing up to shoot from far away. Close and correct beats far and flung.',
    easier:'Two hands from right under the basket.', harder:'One step further back after three makes as a group.' },
  { id:'sh-partner', cat:'shooting', sport:'basketball', title:'Shoot to a partner', minutes:5,
    kids:'Pairs, four steps apart, no basket needed', need:'One ball per pair',
    how:['Shoot the ball up in a rainbow so it lands in your partner\'s hands.',
         'Hold the finish, arm up and wrist floppy, until your partner catches it.',
         'Five each, then swap. Use it when you have one basket and twelve kids.'],
    say:'Rainbow, and freeze your finish.', watch:'Flat throws. Ask for a rainbow higher than their partner\'s head.',
    easier:'Stand closer.', harder:'Shooter starts with knees bent and the ball at the hip.' },
  { id:'sh-layup', cat:'shooting', sport:'basketball', title:'Layup steps', minutes:6,
    kids:'Two short lines, one at each side of a basket', need:'One ball per line',
    how:['Without a ball first: step, step, jump, and reach for the square on the backboard.',
         'Then with the ball held in two hands, starting two steps from the basket.',
         'Aim for the top corner of the square.',
         'Go to the back of the other line.'],
    say:'Step, step, up. Hit the square.', watch:'Adding the dribble too early. Footwork first, dribble another week.',
    easier:'Stand still and bank it in off the square.', harder:'One dribble before the two steps.' },
  { id:'sh-teamcount', cat:'shooting', sport:'basketball', title:'Team count', minutes:5,
    kids:'Groups of three or four at each basket', need:'One or two balls per basket',
    how:['Everyone shoots from close in, rebounds and passes to the next teammate.',
         'The whole team counts makes out loud for two minutes.',
         'Play it again and try to beat the team\'s own number.'],
    say:'Shoot, get your rebound, pass it on.', watch:'Baskets competing against each other. The only score to beat is their own.',
    easier:'Hitting the rim counts as a point.', harder:'Each child shoots from a different spot.' },

  // ---- defense ----
  { id:'de-stance', cat:'defense', sport:'basketball', title:'Stance and slide', minutes:5,
    kids:'Everyone, facing you with space to each side', need:'Open floor',
    how:['Ready stance: feet wide, knees bent, hands out, like sitting on a small chair.',
         'Point left or right. They slide two steps that way without crossing their feet.',
         'Point up for a jump with hands high, down for a floor touch.',
         'Keep it to short bursts with a shake-out in between.'],
    say:'Sit in your chair. Step, slide.', watch:'Standing up tall between slides. Praise the lowest chair.',
    easier:'One slide at a time.', harder:'Call two directions in a row.' },
  { id:'de-mirror', cat:'defense', sport:'basketball', title:'Mirror partner', minutes:5,
    kids:'Pairs, facing each other between two cones', need:'Two cones per pair, about four steps apart',
    how:['One child leads, sliding between the cones. No ball.',
         'The partner mirrors and tries to stay nose to nose.',
         'Swap leaders every 20 seconds.'],
    say:'Stay in front, like a mirror.', watch:'Leaders going flat out. It is a slide, and tricks count more than speed.',
    easier:'Leader walks.', harder:'Leader may add a jump.' },
  { id:'de-front', cat:'defense', sport:'basketball', title:'Stay in front', minutes:6,
    kids:'Pairs, one ball per pair, in lanes down the court', need:'One ball per pair',
    how:['The dribbler walks a zigzag down the court.',
         'The defender slides to stay in front with hands behind their back.',
         'No reaching for the ball. The job is to move feet.',
         'Swap jobs on the way back.'],
    say:'Feet first, no reaching.', watch:'Defenders swiping at the ball and losing their feet.',
    easier:'Dribbler carries the ball.', harder:'Dribbler may jog; defender shows hands.' },
  { id:'de-matchup', cat:'defense', sport:'basketball', title:'Find your player', minutes:5,
    kids:'Two groups of three to five in different colours', need:'Bibs or two shirt colours, one ball',
    how:['Give every defender one player to guard and have them say the name out loud.',
         'The attacking group jogs around without the ball. Defenders stay an arm away from their player.',
         'Shout "match up". Everyone points one hand at their player and one at the ball.',
         'Swap attack and defense after a minute.'],
    say:'One hand to your player, one to the ball.', watch:'Everyone chasing the ball. Each child has one player, and that is the whole job.',
    easier:'Attackers walk.', harder:'Add the ball and let attackers pass it.' },

  // ---- games ----
  { id:'ga-three', cat:'game', sport:'basketball', title:'Three on three, everybody touches', minutes:12,
    kids:'Teams of three on a half court; more courts if you have them', need:'One ball per game, bibs',
    how:['Two passes before anyone shoots.',
         'Play for two or three minutes, then rotate so nobody waits long.',
         'Each child guards one player. No stealing from a player holding the ball in two hands.',
         'Do not keep score. Call out good passes and good defense by name.'],
    say:'Find a teammate, then look for the basket.', watch:'Five on five full court. Half the kids never touch the ball.',
    easier:'Two on two.', harder:'Every teammate must touch the ball before a shot.' },
  { id:'ga-treasure', cat:'game', sport:'basketball', title:'Treasure dribble', minutes:10,
    kids:'Three or four small teams, one in each corner', need:'Every ball you have, placed in the centre circle',
    how:['On "go", one child from each team runs to the middle, takes one ball and dribbles it home.',
         'They tag the next teammate, who goes for another.',
         'When the middle is empty, count the treasure and put it all back.',
         'Play three rounds and mix the teams between rounds.'],
    say:'Dribble it home, no carrying.', watch:'Teams of six. Three or four per team keeps the wait short.',
    easier:'Walking only.', harder:'Dribble with the harder hand on the way home.' },
  { id:'ga-numbers', cat:'game', sport:'basketball', title:'Numbers game', minutes:12,
    kids:'Two teams along opposite sidelines, each child with a number', need:'One ball, bibs',
    how:['Give matching numbers to children of similar size on each team.',
         'Call two or three numbers. Those players come out and play to one basket, or 30 seconds.',
         'Roll a new ball in and call new numbers straight away.',
         'Make sure every number is called before any is called twice.'],
    say:'Listen for your number.', watch:'Favourite numbers getting called more. Tick them off as you go.',
    easier:'Call two numbers.', harder:'Call three, and ask for one pass before a shot.' },
  { id:'ga-cones', cat:'game', sport:null, title:'Builders and bulldozers', minutes:8,
    kids:'Two teams, everyone playing at once', need:'Twenty or more cones or markers',
    how:['Scatter the cones, half standing up and half tipped over.',
         'Builders stand cones up. Bulldozers tip them over, with hands only.',
         'After 60 seconds freeze and count, then swap jobs.'],
    say:'Find a cone, fix a cone.', watch:'Kicking cones. Hands only, and bend the knees to reach.',
    easier:'Fewer cones in a smaller space.', harder:'Side-step between cones instead of running.' },

  // ---- cool-downs: any sport ----
  { id:'cd-circle', cat:'cooldown', sport:null, title:'Circle and one good thing', minutes:3,
    kids:'Everyone sitting in a circle', need:'Nothing',
    how:['Reach for toes, then reach for the ceiling. Slow breath in, slow breath out.',
         'Go around the circle. Each child names one thing a teammate did well.',
         'Tell them the one thing you saw the team get better at today.'],
    say:'Who did something great today?', watch:'Skipping it when time is short. This is the part they repeat in the car.',
    easier:'You name the good things.', harder:'Each child names something they want to try next time.' },
  { id:'cd-walk', cat:'cooldown', sport:null, title:'Slow walk and high fives', minutes:3,
    kids:'Everyone together', need:'Nothing',
    how:['Walk once around the court together, slowly.',
         'High five three teammates on the way round.',
         'Hands in for a team cheer, then water.'],
    say:'Slow feet, big breaths.', watch:'Letting it turn into a race.',
    easier:'Walk halfway round.', harder:'Walk backwards down one side.' },
];

// Coaching notes for the age. Plain statements a volunteer can use on the day.
const CP_NOTES = [
  { title:'A ball in every pair of hands', body:'Plan each block so every child is moving or holding a ball. If you see a line of more than three, split it into two.' },
  { title:'Show it, don\'t explain it', body:'Thirty seconds of talking is about the limit at six. Demonstrate once, say one cue, and let them try. Fix things while they play.' },
  { title:'One cue at a time', body:'Each drill here has one line to say. Use that and nothing else until most of the group has it.' },
  { title:'Short blocks, and change early', body:'Five or six minutes per activity. Move on while they still like it, and bring a favourite back next week.' },
  { title:'Nobody sits out', body:'No elimination games and no laps for mistakes or for losing. A child who is out is not practising, and running should not feel like a punishment.' },
  { title:'Praise what they did, by name', body:'"Maya, you kept your eyes up" teaches more than "good job". Aim to name every child at least once a practice.' },
  { title:'The child who won\'t join in', body:'Let them hold a ball and watch from close by. Give them a job, such as counting or calling "green light", and invite them back in at the next change. Do not make it a public moment.' },
  { title:'Mixed ability is normal', body:'Use the easier and harder version of the same drill side by side, and pair children of similar size in defense and games.' },
  { title:'Water and stopping', body:'Stop for water at the halfway point and whenever it is hot. Stop any activity that causes pain and tell the parent at pick-up. Keep loose balls off the floor during running games.' },
  { title:'What to tell parents', body:'One line after practice goes a long way: what you worked on, and one thing to try at home for five minutes. Rest days still matter more than extra work.' },
];

// The one outside fact on the screen. Checked against the published guideline; if it is ever edited, edit
// the source with it, or remove both.
const CP_EQUIPMENT = {
  sport:'basketball',
  title:'Ball and basket for ages 7 and 8',
  points:['Size 5 ball, 27.5 inches around', 'Basket at 8 feet', 'Player-to-player defense, no zones', 'No three-point shots'],
  note:'Recommendations, not rules: your league or gym decides. Younger than 7, ask your league. Many go smaller and lower still.',
  source_name:'NBA and USA Basketball Youth Guidelines',
  source_url:'https://www.nba.com/news/nba-usa-basketball-youth-basektball-rules',
};

// How each drill uses the group and the balls, so the screen can say what to do with the kids who actually
// came and the balls actually in the bag. A drill written as "a ball each" is no use to a coach with fourteen
// kids and six balls unless it also says what the other eight do.
//   none            no ball; everyone at once
//   nogroup:n       no ball; groups of about n
//   each + share    a ball each when there are enough; otherwise share one per small group, and `share` is
//                   the job of whoever is not holding it
//   tag             kids with a ball dribble, the rest tag without one
//   waves           two sharks; minnows cross in waves, one ball per minnow
//   pair            one ball between two
//   group:n         one ball per group of about n
//   game3           small-sided games, one ball per game, everyone playing
//   one             one ball, two teams
//   all             every ball in the middle, small teams
const CP_SETUP = {
  'wu-lights':{ use:'none' }, 'wu-animals':{ use:'none' }, 'wu-coachsays':{ use:'none' }, 'wu-leader':{ use:'nogroup', n:5 },
  'dr-everybody':{ use:'each', share:'Whoever is waiting holds up fingers for the dribbler to call out. Swap every 30 seconds.' },
  'dr-lights':{ use:'each', share:'Whoever is waiting walks alongside as a shadow, hands behind their back. Swap at half court.' },
  'dr-tag':{ use:'tag' }, 'dr-sharks':{ use:'waves' },
  'pa-partner':{ use:'pair' }, 'pa-names':{ use:'group', n:6 }, 'pa-middle':{ use:'group', n:4 }, 'pa-move':{ use:'pair' },
  'sh-form':{ use:'group', n:3 }, 'sh-partner':{ use:'pair' }, 'sh-layup':{ use:'group', n:4 }, 'sh-teamcount':{ use:'group', n:4 },
  'de-stance':{ use:'none' }, 'de-mirror':{ use:'nogroup', n:2 }, 'de-front':{ use:'pair' }, 'de-matchup':{ use:'one' },
  'ga-three':{ use:'game3' }, 'ga-treasure':{ use:'all' }, 'ga-numbers':{ use:'one' }, 'ga-cones':{ use:'none' },
  'cd-circle':{ use:'none' }, 'cd-walk':{ use:'none' },
};
function cpCount(v, max){ const n=Math.floor(Number(v)); return (v===''||v==null||!isFinite(n)||n<0) ? null : Math.min(n,max); }
function cpSizeWord(size, count){
  if(size===1) return count===1?'child alone':'children alone';
  if(size===2) return count===1?'pair':'pairs';
  if(size===3) return count===1?'three':'threes';
  return (count===1?'group':'groups')+' of '+size;
}
// K kids into g groups as evenly as they go: 14 into 6 is "4 pairs and 2 threes".
function cpSplit(kids, groups, asTeams){
  const g=Math.max(1,Math.min(groups,kids)), base=Math.floor(kids/g), extra=kids%g;
  const word=asTeams ? (size,count)=>(count===1?'team':'teams')+' of '+size : cpSizeWord;
  if(!extra) return g+' '+word(base,g);
  return (g-extra)+' '+word(base,g-extra)+' and '+extra+' '+word(base+1,extra);
}
// The line for today. Returns '' until the coach has said how many kids came. Balls left blank means enough.
function cpTodayLine(drill, kidsIn, ballsIn){
  const K=cpCount(kidsIn,60); if(!K) return '';
  const set=CP_SETUP[drill&&drill.id]; if(!set) return '';
  const B=cpCount(ballsIn,60)==null ? K : cpCount(ballsIn,60);
  const balls=n=>n+(n===1?' ball':' balls');
  if(set.use==='none') return 'No ball needed. All '+K+' go at once.';
  if(set.use==='nogroup') return 'No ball needed. '+cpSplit(K, Math.max(1,Math.round(K/set.n)))+'.';
  if(B===0) return 'This one needs a ball. With none today, pick a drill marked "No ball needed".';
  if(set.use==='each'){
    if(B>=K) return 'A ball each. All '+K+' go at once.';
    const g=Math.min(B, Math.max(1,Math.floor(K/2))), big=Math.ceil(K/g)>3;
    return cpSplit(K,g)+', one ball per group. '+set.share+(big?' Groups this size mean waiting, so keep turns to 20 seconds.':'');
  }
  if(set.use==='tag'){
    if(B>=K) return 'A ball each. Pick two taggers.';
    if(K<4) return 'One tagger without a ball. The others dribble, taking turns if there is one ball.';
    if(B>=K-2) return (K-2)+' dribblers with a ball and 2 taggers without one. Change taggers every minute.';
    const many=(n,one,more)=>n+' '+(n===1?one:more);
    // A small group shares it out in one game: tagging a dribbler wins you the ball.
    if(K<8){ const d=Math.min(B,K-1); return many(d,'dribbler','dribblers')+' and '+many(K-d,'tagger','taggers')+'. A tagger who touches a dribbler takes over the ball, so everyone gets a turn.'; }
    // Too few balls for one game: more taggers than dribblers is a pile-up. Run it as two halves instead,
    // with the half that is not in the box doing a no-ball drill, so nobody stands looking on.
    const half=Math.ceil(K/2), dribblers=Math.max(1,Math.min(B,half-2));
    return 'Two halves of '+half+(K%2?' and '+(K-half):'')+'. One half plays in the box, '+many(dribblers,'dribbler','dribblers')+' and '+many(half-dribblers,'tagger','taggers')+', while the other half does Stance and slide beside it. Swap halves every minute.';
  }
  if(set.use==='waves'){
    if(K<4) return 'One shark. The others are minnows, taking turns if there is one ball.';
    if(B<3) return 'Too few balls for this one today. Play it with no ball, minnows running and sharks tagging gently, or pick another drill.';
    const minnows=K-2;
    if(B>=minnows) return '2 sharks and '+minnows+' minnows, a ball each.';
    return '2 sharks. The other '+minnows+' are minnows and cross in waves of '+B+', handing the ball to the next wave at the far line.';
  }
  if(set.use==='pair'){
    const g=Math.min(B, Math.max(1,Math.floor(K/2))), biggest=Math.ceil(K/g);
    return cpSplit(K,g)+', one ball each.'+(biggest===3?' In a three, pass around the triangle.':'')+(biggest>3?' Groups this size mean waiting, so make a circle and keep the ball moving.':'');
  }
  if(set.use==='group'){
    const need=Math.max(1,Math.ceil(K/set.n)), g=Math.min(B,need);
    return cpSplit(K,g)+', one ball each.'+(g<need?' Bigger groups than ideal, so keep turns short.':'');
  }
  // One child came. The three team games answered "One game, 1 against 0.", "Two teams, 1 and 0, with one ball." and,
  // with Balls left blank, "Too few balls for this one today". The coach is the other side.
  if(K===1 && (set.use==='game3'||set.use==='one'||set.use==='all')) return 'With one child here, you are the other team. Play one against one.';
  if(set.use==='game3'){
    if(K<6) return 'One game, '+Math.ceil(K/2)+' against '+Math.floor(K/2)+'.';
    // As many games as there are balls for, with teams of three or four so that everyone is on a court.
    const games=Math.max(1,Math.min(B, Math.floor(K/6))), teams=games*2;
    if(Math.ceil(K/teams)<=4) return games+(games===1?' game: ':' games at once: ')+cpSplit(K,teams,true)+'. Everyone plays.';
    const on=teams*4;
    return games+(games===1?' game':' games at once')+' of four on four, with '+(K-on)+' swapping in. Rotate every two minutes and never leave the same child out twice.';
  }
  if(set.use==='one') return 'Two teams, '+Math.ceil(K/2)+' and '+Math.floor(K/2)+', with one ball.';
  if(set.use==='all'){
    const teams=Math.max(2,Math.min(4,Math.round(K/4)));
    if(B<teams) return 'Too few balls for this one today: it needs at least one per team. Play the Numbers game instead.';
    const known=cpCount(ballsIn,60)!=null;
    return cpSplit(K,teams,true)+', with '+(known?(B===1?'your ball':'all '+balls(B)):'every ball you have')+' in the middle.'+(known&&B<teams*2?' With this few balls a round is over fast, so play more rounds.':'');
  }
  return '';
}
// Two numbers per roster, kept on this device only.
function cpRecall(teamId){
  try{ const v=JSON.parse(localStorage.getItem('pp_cp_'+teamId)||'null'); return { kids:cpCount(v&&v.kids,60), balls:cpCount(v&&v.balls,60) }; }
  catch(e){ return { kids:null, balls:null }; }
}
function cpRemember(teamId, kids, balls){
  try{ localStorage.setItem('pp_cp_'+teamId, JSON.stringify({ kids, balls })); }catch(e){}
}

function cpDrillsFor(sportKey, cat){
  return CP_DRILLS.filter(d=>d.cat===cat && (d.sport===null || d.sport===sportKey));
}
function cpHasSkills(sportKey){ return CP_SKILLS.some(c=>cpDrillsFor(sportKey,c).length>0); }
function cpPick(list, n){ return list.length ? list[((n%list.length)+list.length)%list.length] : null; }

// Which practice of the season this is, counted from the roster's first week: two practice days a week gives
// 0 and 1 in week one, 2 and 3 in week two. Before the week's first practice it is the one coming up; after
// that it is the most recent one, so the plan a coach opened on the day is still there that evening.
function cpPracticeNumber(team, today){
  const days=(team&&Array.isArray(team.practice_days)?team.practice_days:[]).slice().sort((a,b)=>a-b);
  const per=Math.max(1,days.length);
  const weeks=(typeof weeksSince==='function') ? weeksSince(team&&team.created_at) : 0;
  const d=today||new Date(), idx=(d.getDay()+6)%7;
  const passed=days.filter(x=>x<=idx).length;
  // The roster's first week was counted whole, so one made on a Thursday with practice on Monday and Wednesday opened
  // on "Practice 2" before it had held any. The practice days of that week that came before the roster did are taken
  // off, and its first practice is Practice 1. A bare YYYY-MM-DD is taken as that local day, the way weeksSince takes it.
  const made=team&&team.created_at ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(team.created_at) ? team.created_at+'T12:00' : team.created_at) : null;
  const missed=made&&!isNaN(made.getTime()) ? days.filter(x=>x<(made.getDay()+6)%7).length : 0;
  return Math.max(0, weeks*per + Math.max(0,passed-1) - missed);
}

// A session, block by block. Deterministic: the same practice number always gives the same plan, so two
// coaches of one team see the same thing and "next practice" means something.
//   45 minutes: warm-up, two skills, water, game, cool-down.
//   60 minutes: the same with a third skill after water.
// Skills rotate in pairs across four practices so each of the four comes round twice. A chosen focus takes
// the first skill slot and the rotation fills the rest without repeating it.
const CP_ROTATION=[['dribbling','passing'],['shooting','defense'],['dribbling','shooting'],['passing','defense']];
function cpBuildPractice(opts){
  const sportKey=opts&&opts.sportKey||null, n=Math.max(0,Math.floor(Number(opts&&opts.number)||0));
  const minutes=(opts&&Number(opts.minutes)===60)?60:45, focus=CP_SKILLS.includes(opts&&opts.focus)?opts.focus:null;
  const long=minutes===60;
  const blocks=[], used=new Set();
  const add=(label,mins,drill,cat)=>{ if(drill){ used.add(drill.id); blocks.push({ label, minutes:mins, cat, drill }); } };
  const round=Math.floor(n/CP_ROTATION.length);

  add('Warm-up', long?8:7, cpPick(cpDrillsFor(sportKey,'warmup'), n), 'warmup');
  const hasSkills=cpHasSkills(sportKey);
  if(hasSkills){
    let cats=CP_ROTATION[n%CP_ROTATION.length].slice();
    if(focus) cats=[focus].concat(cats.filter(c=>c!==focus)).slice(0,2);
    const third=CP_SKILLS.filter(c=>!cats.includes(c))[n%2];
    const skill=(cat,mins,label)=>add(label, mins, cpPick(cpDrillsFor(sportKey,cat), round + (cat===focus?n:0)), cat);
    skill(cats[0], long?11:10, 'Skill one');
    skill(cats[1], long?11:10, 'Skill two');
    blocks.push({ label:'Water', minutes:3, cat:'water', drill:null });
    if(long) skill(third, 10, 'Skill three');
  }else{
    // No skill drills written for this sport yet: movement games carry the middle rather than an empty plan.
    const extra=cpDrillsFor(sportKey,'warmup').filter(d=>!used.has(d.id));
    add('Movement game', long?11:10, cpPick(extra, n), 'warmup');
    add('Movement game', long?11:10, cpPick(extra.filter(d=>!used.has(d.id)), n), 'warmup');
    blocks.push({ label:'Water', minutes:3, cat:'water', drill:null });
    if(long) add('Movement game', 10, cpPick(extra.filter(d=>!used.has(d.id)), n), 'warmup');
  }
  add('Game', long?13:12, cpPick(cpDrillsFor(sportKey,'game'), n), 'game');
  add('Cool-down', long?4:3, cpPick(cpDrillsFor(sportKey,'cooldown'), n), 'cooldown');
  return { number:n, minutes, focus, sportKey, hasSkills, blocks, total:blocks.reduce((t,b)=>t+b.minutes,0) };
}

// ---- rendering ----
function cpCatLabel(key){ const c=CP_CATS.find(x=>x.key===key); return c?c.label:''; }
function cpDrillHTML(d, open, today){
  const line=today?cpTodayLine(d,today.kids,today.balls):'';
  return H`<details class="cp-drill"${open?' open':''}>
    <summary><span class="cp-t">${esc(d.title)}</span><span class="cp-m">${esc(cpCatLabel(d.cat))} · about ${d.minutes} min</span></summary>
    <div class="cp-body">
      ${line?H`<p class="cp-today"><b>Today:</b> ${esc(line)}</p>`:''}
      <p class="cp-setup"><b>Group:</b> ${esc(d.kids)}<br><b>You need:</b> ${esc(d.need)}</p>
      <ol>${d.how.map(s=>`<li>${esc(s)}</li>`).join('')}</ol>
      <p class="cp-say"><b>Say:</b> “${esc(d.say)}”</p>
      <p><b>Watch for:</b> ${esc(d.watch)}</p>
      <p><b>Easier:</b> ${esc(d.easier)}<br><b>Harder:</b> ${esc(d.harder)}</p>
    </div></details>`;
}
function cpPlanHTML(plan, today){
  return plan.blocks.map(b=>b.drill
    ? H`<div class="cp-block"><div class="cp-when"><b>${b.minutes}</b><span>min</span></div>
        <div class="cp-what"><div class="cp-label">${esc(b.label)}</div>${cpDrillHTML(b.drill,false,today)}${today&&cpTodayLine(b.drill,today.kids,today.balls)?H`<p class="cp-today cp-today-out">${esc(cpTodayLine(b.drill,today.kids,today.balls))}</p>`:''}</div></div>`
    : H`<div class="cp-block"><div class="cp-when"><b>${b.minutes}</b><span>min</span></div>
        <div class="cp-what"><div class="cp-label">${esc(b.label)}</div><p class="cp-water">Everyone drinks. Set up the next activity while they do.</p></div></div>`
  ).join('');
}
function cpEquipmentHTML(sportKey){
  const e=CP_EQUIPMENT; if(e.sport!==sportKey) return '';
  return H`<div class="card app-pad cp-card"><b>${esc(e.title)}</b>
    <ul>${e.points.map(p=>`<li>${esc(p)}</li>`).join('')}</ul>
    <p class="cp-fine">${esc(e.note)}</p>
    <p class="cp-fine"><b>Source:</b> <a href="${esc(e.source_url)}" target="_blank" rel="noopener noreferrer">${esc(e.source_name)}</a></p></div>`;
}
const CP_LIBRARY_NOTE='Drills and coaching notes are general guidance from the Parent Playbook library, not attributed to an outside source. They are not medical advice. Stop any activity that causes pain.';

// The line under the two boxes. One child is "1 kid": it read "how to split 1 kids".
function cpTodayNote(kids, balls){
  return kids ? 'Each drill below says how to split '+kids+(kids===1?' kid':' kids')+(balls!=null?' with '+balls+(balls===1?' ball':' balls'):'')+'.'
    : 'Enter who came and how many balls you have, and each drill says how to split the group.';
}

function cpMount(){ const host=document.createElement('div'); host.className='app-pad org-page cp-page'; host.style.paddingTop='22px'; root.replaceChildren(host); return host; }

async function openTeamPractice(teamId){
  if(typeof logUsageEvent==='function') logUsageEvent('team_practice_viewed');
  const actorId=state.user&&state.user.id, host=cpMount();
  const isCurrent=()=>(state.user&&state.user.id)===actorId&&root.contains(host);
  host.innerHTML='<div class="center-screen" role="status" style="min-height:70dvh"><div class="spinner" aria-hidden="true"></div><div>Loading practice…</div></div>';
  let team;
  try{
    const { data, error }=await sb.from('teams').select('id,name,sport_key,level,practice_days,created_by,created_at').eq('id',teamId).maybeSingle();
    if(error) throw error;
    team=data;
  }catch(err){
    console.error(err);
    if(isCurrent()) host.innerHTML='<p role="alert">Could not load this roster. Check your connection and try again.</p><button class="btn ghost" id="cpRetry">Try again</button><button class="btn ghost" id="cpBack" data-back="3" style="margin-top:8px">Back to roster</button>';
    const retry=host.querySelector('#cpRetry'); if(retry) retry.onclick=()=>openTeamPractice(teamId);
    const back=host.querySelector('#cpBack'); if(back) back.onclick=()=>{ if(isCurrent()) openOrgRoster(teamId); };
    return;
  }
  if(!isCurrent()) return;
  // Practice plans are for whoever runs the roster. RLS decides what is readable; this decides what is offered.
  if(!team||team.created_by!==actorId){ toast('Roster not found'); return renderApp('account'); }

  const sportKey=team.sport_key||null, sport=(typeof sportName==='function')?sportName(sportKey):(sportKey||'');
  const first=cpPracticeNumber(team);
  let tab='plan', number=first, minutes=45, focus=null, libCat='all';
  const kept=cpRecall(team.id); let kids=kept.kids, balls=kept.balls;

  function draw(){
    if(!isCurrent()) return;
    const plan=cpBuildPractice({ sportKey, number, minutes, focus });
    const today={ kids, balls };
    const todayHTML=H`<div class="cp-today-in">
        <label for="cpKids">Kids here today</label><input id="cpKids" type="number" inputmode="numeric" min="0" max="60" value="${kids==null?'':kids}" placeholder="e.g. 14"/>
        <label for="cpBalls">Balls</label><input id="cpBalls" type="number" inputmode="numeric" min="0" max="60" value="${balls==null?'':balls}" placeholder="enough"/>
      </div>
      <p class="cp-fine" id="cpTodayNote" style="margin-top:0">${cpTodayNote(kids,balls)}</p>`;
    const days=(Array.isArray(team.practice_days)?team.practice_days:[]).map(i=>DAY_LABELS[i]).filter(Boolean).join(', ');
    const tabBtn=(k,l)=>`<button type="button" class="chip ${tab===k?'on':''}" aria-pressed="${tab===k}" data-cp-tab="${k}">${l}</button>`;
    // lines(counts) is the part of this tab that depends on the two numbers; it sits in #cpLines so it can be rewritten alone.
    let body='', lines=null;
    if(tab==='plan'){
      lines=counts=>cpPlanHTML(plan,counts);
      const focusBtn=(k,l)=>`<button type="button" class="chip ${focus===k?'on':''}" aria-pressed="${focus===k}" data-cp-focus="${k||''}">${l}</button>`;
      body=H`${todayHTML}<div class="cp-controls">
          <div class="cp-row" role="group" aria-label="Practice length">
            <button type="button" class="chip ${minutes===45?'on':''}" aria-pressed="${minutes===45}" data-cp-min="45">45 min</button>
            <button type="button" class="chip ${minutes===60?'on':''}" aria-pressed="${minutes===60}" data-cp-min="60">60 min</button>
          </div>
          ${plan.hasSkills?H`<div class="cp-row" role="group" aria-label="Focus">${focusBtn(null,'Balanced')}${CP_SKILLS.map(c=>focusBtn(c,cpCatLabel(c))).join('')}</div>`:''}
        </div>
        <div class="cp-head"><button type="button" class="pill" id="cpPrev" ${number<=0?'disabled':''}>‹ Earlier</button>
          <b>Practice ${number+1}${number===first?' · this one':''}</b>
          <button type="button" class="pill" id="cpNext">Next ›</button></div>
        ${plan.hasSkills?'':H`<p class="cp-fine">Skill stations for ${esc(sport||'this sport')} are not written yet, so this plan uses movement games that suit any sport.</p>`}
        <div class="cp-plan" id="cpLines">${lines(today)}</div>
        <p class="cp-fine">${plan.total} minutes in all. Times are a guide: move on when attention drops, and finish with the game whatever happens.</p>`;
    }else if(tab==='drills'){
      const cats=CP_CATS.filter(c=>cpDrillsFor(sportKey,c.key).length);
      const list=cats.filter(c=>libCat==='all'||c.key===libCat);
      lines=counts=>list.map(c=>H`<div class="sec-title">${c.label}</div>${cpDrillsFor(sportKey,c.key).map(d=>cpDrillHTML(d,false,counts)).join('')}`).join('');
      body=H`${todayHTML}<div class="cp-row" role="group" aria-label="Skill">
          <button type="button" class="chip ${libCat==='all'?'on':''}" aria-pressed="${libCat==='all'}" data-cp-cat="all">All</button>
          ${cats.map(c=>`<button type="button" class="chip ${libCat===c.key?'on':''}" aria-pressed="${libCat===c.key}" data-cp-cat="${c.key}">${c.label}</button>`).join('')}
        </div>
        <div id="cpLines">${lines(today)}</div>`;
    }else{
      body=H`${cpEquipmentHTML(sportKey)}
        ${CP_NOTES.map(nt=>H`<div class="card app-pad cp-card"><b>${esc(nt.title)}</b><p>${esc(nt.body)}</p></div>`).join('')}`;
    }
    host.innerHTML=H`<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <button class="pill" id="cpBack" data-back="3">‹ Roster</button><button class="pill" id="cpDone">Done</button></div>
      <h1 style="font-size:22px;margin:0 0 2px">Run a practice</h1>
      <p style="color:var(--muted);font-size:13px;margin:0 0 14px">${esc(team.name)}${sport?' · '+esc(sport):''}${days?' · practices '+esc(days):''} · ${CP_AGE_NOTE}</p>
      <div class="cp-row cp-tabs" role="group" aria-label="Section">${tabBtn('plan','Practice plan')}${tabBtn('drills','Drills')}${tabBtn('notes','Coaching notes')}</div>
      ${body}
      <p class="cp-fine cp-foot">${CP_LIBRARY_NOTE}</p>`;
    host.querySelector('#cpBack').onclick=()=>{ if(isCurrent()) openOrgRoster(teamId); };
    host.querySelector('#cpDone').onclick=()=>{ if(isCurrent()) renderApp('account'); };
    host.querySelectorAll('[data-cp-tab]').forEach(b=>b.onclick=()=>{ tab=b.dataset.cpTab; draw(); });
    host.querySelectorAll('[data-cp-min]').forEach(b=>b.onclick=()=>{ minutes=Number(b.dataset.cpMin); draw(); });
    host.querySelectorAll('[data-cp-focus]').forEach(b=>b.onclick=()=>{ focus=b.dataset.cpFocus||null; draw(); });
    host.querySelectorAll('[data-cp-cat]').forEach(b=>b.onclick=()=>{ libCat=b.dataset.cpCat; draw(); });
    // The two numbers were taken on 'change' with a full redraw. 'change' fires as the next tap begins, so typing 14
    // and then tapping Balls, a chip or a drill rebuilt the whole screen under the finger: the field that was tapped
    // lost its focus and the tap was lost with it. Now only the note and the lines that depend on the numbers are
    // rewritten, as the numbers are typed, and nothing is rebuilt when the tap comes. The fields are never replaced,
    // so the cursor stays where it is.
    const kIn=host.querySelector('#cpKids'), bIn=host.querySelector('#cpBalls');
    if(kIn&&bIn){
      const retally=()=>{
        const k=cpCount(kIn.value,60), b=cpCount(bIn.value,60);
        if(k===kids&&b===balls) return;
        kids=k; balls=b; cpRemember(team.id,kids,balls);
        const note=host.querySelector('#cpTodayNote'), box=host.querySelector('#cpLines');
        if(note) note.textContent=cpTodayNote(kids,balls);
        if(box) box.innerHTML=lines({ kids, balls });
      };
      kIn.oninput=bIn.oninput=retally;
      // Leaving a field shows the number that was understood: 75 is taken as 60, and 14.9 as 14.
      kIn.onchange=()=>{ retally(); kIn.value=kids==null?'':kids; };
      bIn.onchange=()=>{ retally(); bIn.value=balls==null?'':balls; };
    }
    const prev=host.querySelector('#cpPrev'), next=host.querySelector('#cpNext');
    if(prev) prev.onclick=()=>{ if(number>0){ number--; draw(); } };
    if(next) next.onclick=()=>{ number++; draw(); };
  }
  draw();
}
