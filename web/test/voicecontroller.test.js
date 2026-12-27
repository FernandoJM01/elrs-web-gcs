import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceCapture } from '../js/voicecapture.js';
import { VoiceManeuver } from '../js/voicemaneuver.js';
import { VoiceController, manualHeld } from '../js/voicecontroller.js';
const context={role:'pilot',engaged:true,visible:true,focused:true,connected:true,armed:true,mode:'Normal',voiceReady:true,voiceEpoch:1,statusAt:0,heldManual:false};
function setup(execution='enabled',trace=null,turn=undefined){let t=0,starts=0,presses=0,canceled=0,request,resolve;const states=[],infos=[];const maneuver={busy:false,configure(){},start(){starts++;this.busy=true;return true;},apply:m=>({...m,pitch:50}),cancel(){this.busy=false;},reset(){this.busy=false;}};const capture={press:async()=>{presses++;},release:async()=>({audio:new Blob(['a']),mime:'audio/webm;codecs=opus'}),cancel:()=>canceled++};const c=new VoiceController({capture,maneuver,trace,now:()=>t,onState:s=>states.push(s),onInfo:x=>infos.push(x),fetchImpl:async(url,options)=>{request=options;return new Promise(r=>resolve=r);}});c.configure({execution,shortMs:250,mediumMs:500,strength:50,...(turn?{turn}:{})});c.setSession({session:'s',capability:'c'});c.onReadiness({ready:true,reason:'ready',epoch:1});return {c,states,infos,time:v=>t=v,get starts(){return starts;},get presses(){return presses;},get request(){return request;},reply(data={},ok=true){resolve({ok,json:async()=>({session:'s',requestId:request.headers['X-Voice-Request'],choice:'forward_short',transcript:'adelante',...data})});}};}
const manual={roll:0,pitch:0,yaw:0,throttle:0,mode:0};
async function submitted(s){await s.c.press();const p=s.c.release();await new Promise(r=>setImmediate(r));return {p};}
test('result starts only inside apply with current context',async()=>{const s=setup();const {p}=await submitted(s);s.reply();await p;assert.equal(s.starts,0);s.c.apply(manual,context);assert.equal(s.starts,1);});
test('held manual input blocks result and dry-run never starts',async()=>{for(const execution of ['enabled','dry-run']){const s=setup(execution);const {p}=await submitted(s);s.reply();await p;s.c.apply(manual,{...context,heldManual:execution==='enabled'});assert.equal(s.starts,0);}});
test('busy presses ignored; cancel aborts and late result cannot start',async()=>{const s=setup();const {p}=await submitted(s);await s.c.press();assert.equal(s.presses,1);s.c.cancel('hidden');assert.equal(s.request.signal.aborted,true);s.reply();await p;s.c.apply(manual,context);assert.equal(s.starts,0);});
test('result at lifetime boundary and mismatched result rejected',async()=>{for(const mismatch of [false,true]){const s=setup();const {p}=await submitted(s);if(!mismatch)s.time(6000);s.reply(mismatch?{session:'other'}:{});await p;s.c.apply(manual,{...context,statusAt:6000});assert.equal(s.starts,0);assert.equal(s.c.busy,false);}});

test('HTTP fixed errors become idle state',async()=>{const s=setup();const {p}=await submitted(s);s.reply({error:'provider_timeout'},false);await p;assert.equal(s.c.busy,false);assert.equal(s.states.at(-1).error,'provider_timeout');});
test('capability rotation aborts old response',async()=>{const s=setup();const {p}=await submitted(s);s.c.setSession({session:'s',capability:'new'});assert.equal(s.request.signal.aborted,true);s.reply();await p;s.c.apply(manual,context);assert.equal(s.starts,0);});
test('repeated release and repeated apply never start twice',async()=>{const s=setup();const {p}=await submitted(s);await s.c.release();s.reply();await p;s.c.apply(manual,context);s.c.apply(manual,context);assert.equal(s.starts,1);});
test('hidden state cancels pending recognition',async()=>{const s=setup();const {p}=await submitted(s);s.c.apply(manual,{...context,visible:false});assert.equal(s.request.signal.aborted,true);s.reply();await p;s.c.apply(manual,context);assert.equal(s.starts,0);});
test('invalid choice never reaches maneuver',async()=>{const s=setup();const {p}=await submitted(s);s.reply({choice:'arm'});await p;s.c.apply(manual,context);assert.equal(s.starts,0);assert.equal(s.states.at(-1).error,'invalid_result');});

test('default browser fetch retains global receiver', async t => {
  t.mock.method(globalThis, 'fetch', async function(url, options) {
    assert.equal(this, globalThis, 'native Window.fetch requires its global receiver');
    return {ok:true,json:async()=>({session:1,requestId:options.headers['X-Voice-Request'],choice:'forward_short',transcript:'adelante'})};
  });
  const states=[];
  const c=new VoiceController({
    capture:{press:async()=>{},release:async()=>({audio:new Blob(['a']),mime:'audio/webm;codecs=opus'}),cancel(){}},
    maneuver:{busy:false,configure(){},cancel(){}},onState:s=>states.push(s),
  });
  c.configure({execution:'dry-run',shortMs:250,mediumMs:500,strength:50});
  c.setSession({session:1,capability:'capability'});
  await c.press();await c.release();
  assert.equal(states.at(-1).phase,'ready');
  assert.equal(states.at(-1).error,null);
  c.cancel('cleanup');
});


test('optional trace records release, recognition stages, start/end/cancel without speech or identity',async()=>{
 const events=[];const s=setup('enabled',{record:(event,data)=>events.push({event,...data})});
 const {p}=await submitted(s);s.reply({timing:{transcriptionMs:12,decisionMs:8}});await p;
 s.c.apply(manual,context);s.c.maneuver.busy=false;s.c.apply(manual,context);
 await s.c.press();s.c.cancel('manual_secret');
 assert.deepEqual(events.map(e=>e.event),['release','recognition_start','transcription','decision','recognition_end','maneuver_start','maneuver_end','cancel']);
 assert.equal(JSON.stringify(events).includes('secret'),false);
 assert.equal(JSON.stringify(events).includes('adelante'),false);
});

// The real capture/controller boundary must recover without a release gesture.
for (const failure of ['error', 'timeout']) {
  test(`current recorder ${failure} returns controller to idle and stale callbacks spare a fresh press`, async t => {
    const timers = [], recorders = [], states = [];
    let stopped = 0, uploads = 0;
    t.mock.method(globalThis, 'setTimeout', callback => { timers.push(callback); return timers.length; });
    t.mock.method(globalThis, 'clearTimeout', () => {});
    class Recorder {
      static isTypeSupported() { return true; }
      constructor() { this.state = 'inactive'; recorders.push(this); }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.onstop?.(); }
    }
    const capture = new VoiceCapture({mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){stopped++;}}]})}, MediaRecorderClass:Recorder});
    const controller = new VoiceController({capture, maneuver:new VoiceManeuver(), onState:state=>states.push(state), fetchImpl:async()=>{uploads++;throw new Error('unexpected upload');}});
    controller.configure({execution:'enabled',shortMs:250,mediumMs:500,strength:50});
    controller.setSession({session:'s',capability:'c'});
    controller.onReadiness({ready:true,reason:'ready',epoch:1});
    await controller.press();
    const fail = failure === 'error' ? () => recorders[0].onerror({message:'unsafe recorder detail'}) : timers[0];
    fail();
    assert.equal(controller.busy, false);
    assert.equal(states.at(-1).phase, 'idle');
    assert.equal(states.at(-1).error, failure === 'error' ? 'capture_failed' : 'recording_timeout');
    assert.equal(stopped, 1);
    await controller.release();
    assert.equal(uploads, 0);
    await controller.press();
    assert.equal(controller.phase, 'recording', 'another press works immediately');
    fail();
    assert.equal(controller.phase, 'recording', 'queued old failure cannot cancel the new press');
    assert.equal(stopped, 1);
    controller.cancel('cleanup');
    assert.equal(stopped, 2);
  });
}

test('valid responses at and beyond the lifetime boundary report stale_result', async () => {
  for (const age of [6000, 6001]) {
    const s = setup();
    const {p} = await submitted(s);
    s.time(age);
    s.reply();
    await p;
    assert.equal(s.states.at(-1).error, 'stale_result');
    assert.equal(s.c.busy, false);
    s.c.apply(manual, {...context,statusAt:age});
    assert.equal(s.starts, 0);
  }
});

for (const voiceReady of [undefined,false,1,'true',null]) test(`missing/invalid gateway readiness ${voiceReady} blocks live output`,async()=>{
  const s=setup();const {p}=await submitted(s);s.reply();await p;s.c.apply(manual,{...context,voiceReady});assert.equal(s.starts,0);
});
test('gateway readiness loss cancels an active maneuver with fresh local status',async()=>{
  const s=setup();const {p}=await submitted(s);s.reply();await p;s.c.apply(manual,context);assert.equal(s.starts,1);assert.equal(s.c.apply(manual,{...context,voiceReady:false}).pitch,0);assert.equal(s.c.busy,false);
});
for(const reason of ['link_lost','normal_unconfirmed','not_armed','unsafe_state','untrusted_provider_detail'])test(`HTTP readiness reason ${reason} is bounded for UI`,async()=>{
  const s=setup();const {p}=await submitted(s);s.reply({error:'not_ready',reason},false);await p;assert.equal(s.states.at(-1).reason,reason==='untrusted_provider_detail'?null:reason);
});

test('idle readiness feedback follows authoritative reason and clears without another utterance',async()=>{
  const s=setup();const {p}=await submitted(s);s.reply({error:'not_ready',reason:'link_stale'},false);await p;
  s.c.onReadiness({ready:false,reason:'normal_unconfirmed'});
  assert.equal(s.states.at(-1).error,'not_ready');assert.equal(s.states.at(-1).reason,'normal_unconfirmed');
  const count=s.states.length;s.c.onReadiness({ready:false,reason:'normal_unconfirmed'});
  assert.equal(s.states.length,count,'unchanged status does not repaint');
  s.c.cancel('state',{preserveReadiness:true});
  s.c.onReadiness({ready:false,reason:'unsafe_state'});
  assert.equal(s.states.at(-1).reason,'unsafe_state','core state transitions keep readiness feedback current');
  assert.equal(s.states.at(-1).error,'not_ready');
  s.c.onReadiness({ready:true,reason:'ready'});
  assert.equal(s.states.at(-1).phase,'idle');assert.equal(s.states.at(-1).error,null);
  s.c.onReadiness({ready:false,reason:'link_lost'});
  assert.equal(s.states.at(-1).error,null,'cleared feedback stays cleared');
});

test('readiness status preserves provider errors and dry-run active phases',async()=>{
  const s=setup('dry-run');const {p}=await submitted(s);s.reply({error:'provider_timeout'},false);await p;
  const count=s.states.length;s.c.onReadiness({ready:true,reason:'ready'});
  assert.equal(s.states.length,count);assert.equal(s.states.at(-1).error,'provider_timeout');
  await s.c.press();s.c.onReadiness({ready:false,reason:'link_lost'});
  assert.equal(s.states.at(-1).phase,'recording');
  const pending=s.c.release();await new Promise(r=>setImmediate(r));
  s.c.onReadiness({ready:true,reason:'ready'});assert.equal(s.states.at(-1).phase,'processing');
  s.reply();await pending;s.c.onReadiness({ready:false,reason:'link_lost'});
  assert.equal(s.states.at(-1).phase,'ready');s.c.apply(manual,context);
  s.c.onReadiness({ready:true,reason:'ready'});assert.equal(s.states.at(-1).phase,'idle');
  s.c.cancel('cleanup');
});

for(const phase of ['recording','processing','ready','executing'])test(`live ${phase} is discarded on a hidden recovered epoch change`,async()=>{
  const s=setup();s.c.onReadiness({ready:true,reason:'ready',epoch:1});await s.c.press();let p;
  if(phase!=='recording'){p=s.c.release();await new Promise(r=>setImmediate(r));}
  if(['ready','executing'].includes(phase)){s.reply();await p;}
  if(phase==='executing')s.c.apply(manual,{...context,voiceEpoch:1});
  s.c.onReadiness({ready:true,reason:'ready',epoch:2});
  assert.equal(s.c.phase,'idle');assert.equal(s.c.maneuver.busy,false);
  assert.equal(s.states.at(-1).error,'interrupted');
  if(phase==='processing'){s.reply();await p;assert.equal(s.c.pending,null,'late result ignored');}
  s.c.cancel('cleanup');
});
test('live capture binds its press epoch and false readiness aborts processing',async()=>{
  const s=setup();s.c.onReadiness({ready:true,reason:'ready',epoch:7});const {p}=await submitted(s);
  assert.equal(s.request.headers['X-Voice-Epoch'],'7');
  s.c.onReadiness({ready:false,reason:'link_lost',epoch:8});assert.equal(s.request.signal.aborted,true);
  s.reply();await p;assert.equal(s.c.pending,null);assert.equal(s.states.at(-1).error,'not_ready');
  s.c.onReadiness({ready:true,reason:'ready',epoch:8});
  const fresh=await submitted(s);assert.equal(s.request.headers['X-Voice-Epoch'],'8');s.reply();await fresh.p;
  s.c.apply(manual,{...context,voiceEpoch:8});assert.equal(s.starts,1,'new utterance after recovery starts');s.c.cancel('cleanup');
});

// Presentation commands
const TURN={strength:300,degPerS:90};
for(const execution of ['enabled','dry-run'])test(`${execution}: info commands are handed to the page once and never move`,async()=>{
 for(const choice of ['describe_view','status_report','take_photo']){
  // recorded and answered while disarmed: an info command does not need live flight readiness
  const s=setup(execution);s.c.onReadiness({ready:false,reason:'not_armed',epoch:1});const {p}=await submitted(s);s.reply({choice});await p;
  const disarmed={...context,armed:false,voiceReady:false};s.c.apply(manual,disarmed);s.c.apply(manual,disarmed);
  assert.deepEqual(s.infos,[choice]);assert.equal(s.starts,0);
  assert.deepEqual([s.states.at(-1).phase,s.states.at(-1).info,s.states.at(-1).error],['idle',choice,null]);assert.equal(s.c.busy,false);
 }
});
test('info result is dropped when the page is no longer safe to act on',async()=>{const s=setup();const {p}=await submitted(s);s.reply({choice:'take_photo'});await p;s.c.apply(manual,{...context,visible:false});s.c.apply(manual,context);assert.deepEqual(s.infos,[]);});
for(const execution of ['enabled','dry-run'])test(`${execution}: a turn without calibration reports it and does not start`,async()=>{const s=setup(execution);const {p}=await submitted(s);s.reply({choice:'turn_360'});await p;s.c.apply(manual,context);assert.equal(s.starts,0);assert.equal(s.states.at(-1).error,'turn_uncalibrated');});
test('a calibrated turn starts like any live maneuver',async()=>{const s=setup('enabled',null,TURN);const {p}=await submitted(s);s.reply({choice:'turn_right_90'});await p;s.c.apply(manual,context);assert.equal(s.starts,1);assert.equal(s.states.at(-1).phase,'executing');});
test('configure keeps a valid turn calibration and rejects a bad one',()=>{const s=setup('enabled',null,TURN);assert.deepEqual(s.c.config.turn,TURN);assert.throws(()=>s.c.configure({execution:'enabled',shortMs:250,mediumMs:500,strength:50,turn:{strength:1001,degPerS:90}}));});

for(const execution of ['enabled','dry-run'])test(`${execution}: a distance without its calibration reports it and does not start`,async()=>{const s=setup(execution,null,TURN);const {p}=await submitted(s);s.reply({choice:'up_1m'});await p;s.c.apply(manual,context);assert.equal(s.starts,0);assert.equal(s.states.at(-1).error,'distance_uncalibrated');});
test('configure keeps move and climb calibrations',()=>{const s=setup();s.c.configure({execution:'enabled',shortMs:250,mediumMs:500,strength:50,move:{strength:300,mPerS:1},climb:{strength:250,mPerS:0.5}});assert.deepEqual([s.c.config.move,s.c.config.climb],[{strength:300,mPerS:1},{strength:250,mPerS:0.5}]);});

test('a practice result is shown, never executed, even if the drone is armed and ready by then',async()=>{
 const s=setup('enabled',null,TURN);s.c.onReadiness({ready:false,reason:'not_armed',epoch:1});
 const {p}=await submitted(s);s.reply({choice:'turn_360',practice:true});await p;
 s.c.apply(manual,context);s.c.apply(manual,context);
 assert.equal(s.starts,0);
 const last=s.states.at(-1);assert.deepEqual([last.phase,last.practice,last.choice,last.error],['idle',true,'turn_360',null]);
});

// In flight the pilot's thumb rests on the throttle stick: a few per mille of yaw from finger
// pressure must not cancel voice, and holding the throttle stick is not "holding manual control".
test('a resting thumb (up to 6 % on roll/pitch/yaw) does not cancel; a deliberate stick input does',async()=>{
 const s=setup();const {p}=await submitted(s);
 s.c.apply({...manual,yaw:-41,roll:20},{...context});assert.equal(s.c.busy,true,'jitter cancelled the recognition');
 s.reply();await p;s.c.apply({...manual,yaw:60},context);assert.equal(s.starts,1);
 s.c.maneuver.busy=true;s.c.apply({...manual,yaw:61},context);assert.equal(s.c.busy,false,'a real yaw input must cancel');
});
// Pilots keep both thumbs on the on-screen sticks: a resting thumb is not held manual control (only
// a deflection beyond the neutral band is); a held flight key is.
test('only a held flight key is held manual control; thumbs resting on the sticks are not',()=>{
 assert.equal(manualHeld({keys:0}),false);
 assert.equal(manualHeld({keys:0,pointers:[{throttle:false},{throttle:true}]}),false);
 assert.equal(manualHeld({keys:1}),true);
});

// Flying while talking: the sticks never stop the listening, only a movement.
test('stick input during recording and interpreting does not cancel them',async()=>{
 const s=setup();await s.c.press();
 s.c.apply({...manual,yaw:500,pitch:-300},{...context,heldManual:true});assert.equal(s.c.phase,'recording');
 const p=s.c.release();await new Promise(r=>setImmediate(r));
 s.c.apply({...manual,roll:700},{...context,heldManual:true});assert.equal(s.c.phase,'processing');assert.equal(s.request.signal.aborted,false);
 s.reply();await p;
 s.c.apply({...manual,roll:700},{...context,heldManual:true});
 assert.equal(s.starts,0,'a result never starts under manual input');assert.equal(s.states.at(-1).error,'sticks_in_use');
});
test('a result starts once the hands are off; a stick during the movement stops it',async()=>{
 const s=setup();const {p}=await submitted(s);s.reply();await p;
 s.c.apply(manual,context);assert.equal(s.starts,1);assert.equal(s.c.phase,'executing');
 s.c.apply({...manual,pitch:400},context);assert.equal(s.c.busy,false,'manual stick input must stop the movement');
});
test('manualOverride stops only a running movement, never a recording',async()=>{
 const s=setup();await s.c.press();
 assert.equal(s.c.manualOverride(),false);assert.equal(s.c.phase,'recording');
 s.c.cancel('cleanup');
 const t=setup();const {p}=await submitted(t);t.reply();await p;t.c.apply(manual,context);
 assert.equal(t.c.manualOverride(),true);assert.equal(t.c.busy,false);
});
test('losing the pilot page still cancels a recording',async()=>{
 for(const lost of [{visible:false},{focused:false},{engaged:false},{connected:false}]){
  const s=setup();await s.c.press();s.c.apply(manual,{...context,...lost});assert.equal(s.c.phase,'idle',JSON.stringify(lost));
 }
});

// Test/calibration menu: a button runs a command through exactly the voice result path, without
// microphone or provider. Disarmed: practice (shown, spoken, never moves).
test('runChoice: armed and ready, the button command starts like a recognized result',async()=>{
 const s=setup('enabled',null,TURN);
 assert.equal(s.c.runChoice('turn_right_90'),true);
 s.c.apply(manual,context);assert.equal(s.starts,1);assert.equal(s.c.phase,'executing');
 assert.equal(s.presses,0);assert.equal(s.request,undefined,'no microphone, no provider call');
});
test('runChoice: disarmed is practice, dry-run is simulation, info goes to the page',async()=>{
 const a=setup('enabled',null,TURN);a.c.onReadiness({ready:false,reason:'not_armed',epoch:1});
 a.c.runChoice('turn_360');a.c.apply(manual,{...context,armed:false,voiceReady:false});
 assert.equal(a.starts,0);assert.deepEqual([a.states.at(-1).practice,a.states.at(-1).choice],[true,'turn_360']);
 const b=setup('dry-run',null,TURN);b.c.runChoice('turn_360');b.c.apply(manual,context);
 assert.equal(b.starts,0);assert.equal(b.states.at(-1).dryRun,true);
 const c=setup('enabled');c.c.runChoice('status_report');c.c.apply(manual,context);assert.deepEqual(c.infos,['status_report']);
});
test('runChoice: refused when busy, unknown, without config or session, or not ready for another reason',async()=>{
 const s=setup('enabled',null,TURN);
 assert.equal(s.c.runChoice('arm'),false);assert.equal(s.c.runChoice('none'),false);
 await s.c.press();assert.equal(s.c.runChoice('turn_360'),false);s.c.cancel('x');
 s.c.onReadiness({ready:false,reason:'link_lost',epoch:1});
 assert.equal(s.c.runChoice('turn_360'),false);assert.deepEqual([s.states.at(-1).error,s.states.at(-1).reason],['not_ready','link_lost']);
 s.c.setSession(null);s.c.onReadiness({ready:true,reason:'ready',epoch:1});assert.equal(s.c.runChoice('turn_360'),false);
});
test('runChoice: a stick touched when it is due to start keeps it from moving',async()=>{
 const s=setup('enabled',null,TURN);s.c.runChoice('turn_right_90');
 s.c.apply({...manual,pitch:300},{...context,heldManual:true});
 assert.equal(s.starts,0);assert.equal(s.states.at(-1).error,'sticks_in_use');
});

// Why a recognized command did not fly is always shown (and reported to the gateway log).
test('a result refused by flight state says why; a movement stopped by a stick says so',async()=>{
 const s=setup('enabled',null,TURN);const {p}=await submitted(s);s.reply({choice:'turn_right_90'});await p;
 s.c.apply(manual,{...context,statusAt:-1000});
 assert.equal(s.starts,0);assert.deepEqual([s.states.at(-1).error,s.states.at(-1).reason],['not_ready','core_stale']);
 const m=setup('enabled',null,TURN);const {p:q}=await submitted(m);m.reply({choice:'turn_right_90'});await q;
 m.c.apply(manual,{...context,mode:null});assert.deepEqual([m.states.at(-1).error,m.states.at(-1).reason],['not_ready','not_normal']);
 const t=setup('enabled',null,TURN);const {p:r}=await submitted(t);t.reply({choice:'turn_right_90'});await r;
 t.c.apply(manual,context);assert.equal(t.c.phase,'executing');
 t.c.apply({...manual,yaw:200},context);assert.equal(t.c.busy,false);assert.equal(t.states.at(-1).error,'stopped_by_sticks');
});

const FULL={turn:{strength:700,degPerS:37},move:{strength:450,mPerS:0.6},climb:{strength:400,mPerS:0.4}};
function live(armedCommands){let t=0;const states=[],infos=[];
 const c=new VoiceController({capture:{cancel(){}},maneuver:new VoiceManeuver({now:()=>t}),now:()=>t,onState:s=>states.push(s),onInfo:x=>infos.push(x)});
 c.configure({execution:'enabled',shortMs:250,mediumMs:500,strength:50,...FULL,...(armedCommands?{armedCommands}:{})});
 c.setSession({session:'s',capability:'c'});c.onReadiness({ready:true,reason:'ready',epoch:1});
 return {c,states,infos,at:v=>{t=v;},ctx:()=>({...context,statusAt:t})};}
test('armedCommands "presentation": in flight only the greeting routine moves; info and practice still work',()=>{
 const s=live('presentation');
 assert.equal(s.c.runChoice('turn_right_90'),true);s.c.apply(manual,s.ctx());
 assert.equal(s.c.busy,false);assert.equal(s.states.at(-1).error,'presentation_only');
 assert.equal(s.c.runChoice('take_photo'),true);s.c.apply(manual,s.ctx());assert.deepEqual(s.infos,['take_photo']);
 assert.equal(s.c.runChoice('wave'),true);s.c.apply(manual,s.ctx());assert.equal(s.c.phase,'executing');
 s.c.cancel('x');s.c.onReadiness({ready:false,reason:'not_armed',epoch:1});
 assert.equal(s.c.runChoice('turn_right_90'),true);s.c.apply(manual,{...s.ctx(),armed:false,voiceReady:false});
 assert.equal(s.states.at(-1).practice,true,'disarmed practice is unchanged');
 assert.throws(()=>s.c.configure({execution:'enabled',shortMs:250,mediumMs:500,strength:50,armedCommands:'some'}));
 assert.equal(live().c.config.armedCommands,'all');
});
test('armed on the floor, the greeting takes off, flies its steps, says welcome while photographing, photographs again and lands',()=>{
 const s=live('presentation');s.c.runChoice('wave');
 const floor={...manual,throttle:0};
 const seen=[];for(let t=0;t<=21000;t+=20){s.at(t);seen.push([t,s.c.apply(floor,s.ctx())]);}
 const at=ms=>seen.find(([t])=>t>=ms)[1];
 assert.equal(at(100).throttle,900,'take off and climb above the hold centre');
 assert.deepEqual([at(2700).pitch,at(2700).throttle],[0,500],'settle at the hold centre');
 assert.deepEqual([at(4000).pitch,at(4000).throttle],[450,500],'forward');
 assert.equal(at(6000).yaw,700,'turn right');
 assert.deepEqual([at(10000).yaw,at(10000).throttle],[0,500],'hover while greeting');
 assert.deepEqual(s.infos,['say_welcome','take_photo','take_photo']);
 assert.equal(at(13000).throttle,0,'land at minimum throttle');
 assert.equal(s.c.busy,false);assert.equal(at(21000).throttle,0,'the pilot has the throttle back');
 assert.equal(s.c.phase,'idle');
});
test('during the greeting the pilot takes over by moving the throttle stick (or any other stick)',()=>{
 const s=live('presentation');s.c.runChoice('wave');
 s.at(0);s.c.apply({...manual,throttle:0},s.ctx());assert.equal(s.c.phase,'executing');
 s.at(500);s.c.apply({...manual,throttle:50},s.ctx());assert.equal(s.c.busy,true,'a resting thumb is not a take-over');
 s.at(1000);const out=s.c.apply({...manual,throttle:300},s.ctx());
 assert.equal(s.c.busy,false);assert.equal(out.throttle,300);assert.equal(s.states.at(-1).error,'stopped_by_sticks');
});
test('the greeting needs the turn, move and climb calibrations',()=>{
 const s=setup('enabled',null,TURN);s.c.runChoice('wave');s.c.apply(manual,context);
 assert.equal(s.starts,0);assert.equal(s.states.at(-1).error,'sequence_uncalibrated');
});

// «Sube un metro» said armed on the floor (throttle stick at the bottom): climb from the hold centre,
// then hold the height until the pilot takes the throttle.
test('a climb from the floor takes off from the hold centre and then holds the height for the pilot',()=>{
 const s=live();const floor={...manual,throttle:0};
 assert.equal(s.c.runChoice('up_1m'),true);
 s.at(0);assert.equal(s.c.apply(floor,s.ctx()).throttle,900,'climb from the centre, not from the stick');
 s.at(2600);const after=s.c.apply(floor,s.ctx());
 assert.equal(after.throttle,500,'then hold at the centre');assert.equal(s.c.holding,true);
 assert.deepEqual([s.states.at(-1).phase,s.states.at(-1).holding],['idle',true]);
 s.at(3000);assert.equal(s.c.apply({...floor,throttle:40},s.ctx()).throttle,500,'a resting thumb keeps the hold');
 assert.equal(s.c.apply({...floor,yaw:300},s.ctx()).throttle,500,'steering keeps the hold');
 assert.equal(s.c.runChoice('up_1m'),true);s.at(3100);assert.equal(s.c.apply(floor,s.ctx()).throttle,900,'another climb is relative to the hold');
 s.at(6000);assert.equal(s.c.apply(floor,s.ctx()).throttle,500);
 s.at(6100);assert.equal(s.c.apply({...floor,throttle:450},s.ctx()).throttle,450,'picked up at the centre');assert.equal(s.c.holding,false);
});
test('the height hold ends with C, on disarm or a lost page, but not when a stick stops a movement',()=>{
 const start=()=>{const s=live();s.c.runChoice('up_1m');s.at(0);s.c.apply({...manual,throttle:0},s.ctx());s.at(2600);s.c.apply({...manual,throttle:0},s.ctx());assert.equal(s.c.holding,true);return s;};
 const a=start();a.c.cancel('local');assert.equal(a.c.apply({...manual,throttle:0},a.ctx()).throttle,0,'C: the throttle goes back to the stick');
 const b=start();assert.equal(b.c.apply({...manual,throttle:0},{...b.ctx(),armed:false}).throttle,0);assert.equal(b.c.holding,false);
 const c=start();c.c.apply({...manual,throttle:0},{...c.ctx(),visible:false});assert.equal(c.c.holding,false);
 const d=start();d.c.runChoice('forward_1m');d.at(2700);d.c.apply({...manual,throttle:0},d.ctx());
 d.at(2800);assert.equal(d.c.apply({...manual,throttle:0,pitch:300},d.ctx()).throttle,500,'a stick stops the movement, the height stays held');
 assert.equal(d.states.at(-1).error,'stopped_by_sticks');assert.equal(d.c.holding,true);
 const e=start();e.c.runChoice('wave');e.at(2700);e.c.apply({...manual,throttle:0},e.ctx());assert.equal(e.c.holding,false,'the greeting sets the throttle itself and lands');
});
test('a climb said while the pilot hovers on the stick stays relative to the stick, with no hold',()=>{
 const s=live();s.c.runChoice('up_1m');s.at(0);assert.equal(s.c.apply({...manual,throttle:520},s.ctx()).throttle,920);
 s.at(2600);assert.equal(s.c.apply({...manual,throttle:520},s.ctx()).throttle,520);assert.equal(s.c.holding,false);
});
