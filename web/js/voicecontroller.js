import { CHOICES, DISTANCE_CHOICES, INFO_CHOICES, SEQUENCE_CHOICES, THROTTLE_HOLD, TURN_CHOICES, distanceDurationMs, sequenceDurationMs, validatePresets } from './voicemaneuver.js';
const LIMITS = Object.freeze({recordingMs:5000,uploadBytes:524288,uploadMs:6000,processingMs:5000,resultMs:6000,statusMs:500});
const REASONS = new Set(['ready','core_stale','pilot_mismatch','not_armed','unsafe_state','not_normal','turtle_active','link_stale','link_lost','normal_unconfirmed']);
// A thumb resting on the sticks gives a few per mille of roll/pitch/yaw: up to 6 % counts as centred.
// A deliberate input beyond that still cancels at once.
const NEUTRAL_BAND = 60;
const neutral = manual => ['roll','pitch','yaw'].every(axis => Math.abs(manual[axis] ?? 0) <= NEUTRAL_BAND);
/** Held manual control for voice: a held flight key. A thumb resting on an on-screen stick is not:
 *  pilots keep both thumbs on the sticks in flight, so a stick counts only once it leaves the
 *  neutral band (neutral() below), which stops a movement at once. */
export const manualHeld = ({keys}) => keys > 0;
/** Which recognized movements may run in flight: every one, or only the presentation routine. */
const ARMED_COMMANDS = new Set(['all','presentation']);
const validEpoch = value => Number.isSafeInteger(value) && value>=0;
// «Sube N metros» said with the throttle stick below the hold centre (armed on the floor, stick at
// the bottom): the climb starts from the centre instead, and afterwards voice keeps the throttle at
// the centre (Normal mode holds that height) until the pilot takes it: throttle stick up to the
// centre (a smooth hand-over), C or the cancel button (the throttle goes back to the stick: Normal
// mode then comes down and lands), disarming, or losing the pilot page.
const UP_CHOICES = new Set(['up_1m','up_2m']);
const HOLD_RELEASES = new Set(['local','manual','reset','session_changed','configured']);

export class VoiceController {
  // onInfo(choice): the page answers a command that never moves (photo, spoken status, AI view).
  constructor({capture,maneuver,fetchImpl=(...args)=>globalThis.fetch(...args),now=()=>performance.now(),onState=()=>{},onInfo=()=>{},trace=null}) {
    Object.assign(this,{capture,maneuver,fetchImpl,now,onState,onInfo,trace});
    this.generation=0;
    this.phase='idle';
    this.config=null;
    this.session=null;
    this.pending=null;
    const captureState = capture.onState;
    capture.onState = state => {
      captureState?.call(capture, state);
      if (state.error && ['recording','processing'].includes(this.phase)) {
        this.cancel('capture');
        this.emit('idle', state.error);
      }
    };
  }
  emit(phase,error=null,extra={}) { this.phase=phase;this.error=error;this.reason=extra.reason??null; this.onState({phase,error,transcript:this.transcript||'',choice:this.choice||'none',...extra}); }
  onReadiness(readiness) {
    this.readiness=readiness;
    if(this.config?.execution==='enabled' && this.busy){
      if(!validEpoch(readiness?.epoch) || readiness.epoch!==this.captureEpoch || (this.captureReady && readiness.ready!==true)){
        this.interrupt(readiness);return;
      }
      if(readiness.ready===true)this.captureReady=true;
    }
    if (this.phase!=='idle' || this.error!=='not_ready') return;
    if (readiness?.ready===true) {this.emit('idle');return;}
    const reason=REASONS.has(readiness?.reason) && readiness.reason!=='ready' ? readiness.reason : null;
    if (reason!==this.reason) this.emit('idle','not_ready',{reason});
  }
  interrupt(readiness) {
    this.cancel('interrupted');
    if(readiness?.ready===false)this.emit('idle','not_ready',{reason:REASONS.has(readiness.reason)?readiness.reason:null});
    else this.emit('idle','interrupted');
  }
  configure(config) {
    if (config !== null) {
      validatePresets(config);
      if (!['enabled','dry-run'].includes(config.execution)) throw new TypeError('invalid_config');
      if (config.limits && Object.keys(LIMITS).some(k=>config.limits[k]!==LIMITS[k])) throw new TypeError('invalid_config');
      if (config.armedCommands!==undefined && !ARMED_COMMANDS.has(config.armedCommands)) throw new TypeError('invalid_config');
    }
    this.cancel('configured');
    this.config=config ? {...validatePresets(config),execution:config.execution,armedCommands:config.armedCommands??'all',limits:LIMITS} : null;
    if (this.config) this.maneuver.configure(this.config);
  }
  setSession(value) {
    if (value?.session===this.session?.session && value?.capability===this.session?.capability) return;
    this.cancel('session_changed');
    this.session=value?.session && value?.capability ? {...value} : null;
  }
  get busy() { return this.phase !== 'idle' || this.maneuver.busy; }
  async press() {
    if (!this.config || !this.session || this.busy) return;
    this.captureEpoch=this.readiness?.epoch;
    this.captureReady=this.readiness?.ready===true;
    if(this.config.execution==='enabled' && !validEpoch(this.captureEpoch)){this.emit('idle','interrupted');return;}
    const generation=++this.generation;
    this.transcript=''; this.choice='none';
    this.emit('recording');
    try { await this.capture.press(); }
    catch (error) { if (generation===this.generation) this.emit('idle',error.message==='unsupported_codec'?'unsupported_codec':'capture_failed'); }
  }
  async release() {
    if (this.phase!=='recording') return;
    const generation=this.generation, session={...this.session}, releasedAt=this.now();
    this.trace?.record('release');
    this.emit('processing');
    let timer;
    try {
      const recording=await this.capture.release();
      if (generation!==this.generation) return;
      if (!recording || recording.audio.size>LIMITS.uploadBytes) { this.emit('idle','recording_discarded'); return; }
      const requestId=crypto.randomUUID();
      const abort=new AbortController(); this.abort=abort;
      timer=setTimeout(()=>{if(generation===this.generation){this.cancel('timeout');this.emit('idle','timeout');}},LIMITS.resultMs);
      this.trace?.record('recognition_start');
      const response=await this.fetchImpl('/voice/command',{method:'POST',headers:{'Content-Type':recording.mime,'X-Voice-Request':requestId,'X-Voice-Session':session.session,'X-Voice-Capability':session.capability,...(this.config.execution==='enabled'?{'X-Voice-Epoch':String(this.captureEpoch)}:{})},body:recording.audio,signal:abort.signal});
      const data=await response.json();
      if (generation!==this.generation || session.session!==this.session?.session || session.capability!==this.session?.capability) return;
      if (!response.ok) {this.emit('idle',typeof data.error==='string' && /^[a-z_]{1,64}$/.test(data.error)?data.error:'request_failed',{reason:REASONS.has(data.reason)?data.reason:null});return;}
      if (this.now()-releasedAt>=LIMITS.resultMs) {this.emit('idle','stale_result');return;}
      if (data.requestId!==requestId || data.session!==session.session || !CHOICES.includes(data.choice) || typeof data.transcript!=='string' || data.transcript.length>1000) {this.emit('idle','invalid_result');return;}
      this.trace?.record('transcription',{durationMs:data.timing?.transcriptionMs});
      this.trace?.record('decision',{durationMs:data.timing?.decisionMs});
      this.trace?.record('recognition_end');
      this.choice=data.choice;this.transcript=data.transcript;
      this.pending={choice:data.choice,releasedAt,generation,practice:data.practice===true};
      this.emit('ready');
    } catch { if(generation===this.generation) this.emit('idle','request_failed'); }
    finally {clearTimeout(timer);if(generation===this.generation)this.abort=null;}
  }
  /** Whether voice is holding the throttle at the centre for the pilot (after a climb from the floor). */
  get holding() { return this.hold!=null; }
  cancel(reason,{clearRepeat=true,preserveReadiness=false}={}) {
    // A deliberate cancel (C, a flight control) gives the throttle back; a lost condition, a stick
    // that stops a movement or an interrupted recognition does not: the height stays held.
    if(HOLD_RELEASES.has(reason))this.hold=null;
    const readiness=preserveReadiness && this.phase==='idle' && this.error==='not_ready' ? {reason:this.reason} : null;
    if(this.phase!=='idle')this.trace?.record('cancel');
    ++this.generation;
    this.abort?.abort();this.abort=null;
    this.capture.cancel();this.pending=null;
    this.maneuver.cancel({clearRepeat});
    this.emit('idle',readiness?'not_ready':null,readiness??{});
  }
  /** Test/calibration menu: run a command as if it had been recognized, with no microphone and no
   *  provider. It then goes through apply() exactly like a voice result (readiness, hands off, practice
   *  when only disarmed, simulation in dry-run). Returns whether it was accepted. */
  runChoice(choice) {
    if (!this.config || !this.session || this.busy || !CHOICES.includes(choice) || choice==='none') return false;
    let practice=false;
    if (this.config.execution==='enabled') {
      // Bind the readiness epoch like a press does, info commands included (apply() checks it).
      const r=this.readiness;
      if (!validEpoch(r?.epoch)) {this.emit('idle','interrupted');return false;}
      if (r.ready!==true && !INFO_CHOICES.includes(choice)) {
        if (r.reason!=='not_armed') {this.emit('idle','not_ready',{reason:REASONS.has(r.reason)?r.reason:null});return false;}
        practice=true;
      }
      this.captureEpoch=r.epoch;this.captureReady=r.ready===true;
    }
    const generation=++this.generation;
    this.choice=choice;this.transcript='';
    this.pending={choice,releasedAt:this.now(),generation,practice};
    this.emit('ready');
    return true;
  }
  /** A deliberate stick or key input: stops a running movement (the pilot always wins) but never a
   *  recording or a recognition in progress. Returns whether a movement was stopped. */
  manualOverride() {
    if(!this.maneuver.busy) return false;
    this.cancel('manual');
    return true;
  }
  reset() {this.cancel('reset');this.session=null;this.transcript='';this.choice='none';this.maneuver.reset();this.emit('idle');}
  apply(manual,context={}) {
    // The engaged, visible, connected pilot page: losing it cancels everything, recording included.
    const sessionSafe=context.role==='pilot' && context.engaged===true && context.visible===true && context.focused===true && context.connected===true;
    const stick=manual.throttle ?? 0;   // the pilot's own throttle stick
    if(this.hold!=null && (!sessionSafe || context.armed!==true || stick>=THROTTLE_HOLD-NEUTRAL_BAND)){
      this.hold=null;   // the pilot has the throttle again (picked up at the centre, disarmed, page lost)
      if(this.phase==='idle' && !this.error)this.emit('idle');
    }
    if(this.hold!=null)manual={...manual,throttle:this.hold};
    // Hands off: sticks centred (within 6 %) and nothing held. Only a movement needs it: recording and
    // interpreting go on while the pilot flies; a result does not start, and a movement stops, under manual input.
    const handsOff=context.heldManual===false && neutral(manual);
    const age=this.now()-context.statusAt;
    const liveSafe=sessionSafe && context.voiceReady===true && context.armed===true && context.mode==='Normal' && age>=0 && age<LIMITS.statusMs;
    if(this.config?.execution==='enabled' && this.busy && (!validEpoch(context.voiceEpoch) || context.voiceEpoch!==this.captureEpoch)){
      this.interrupt({ready:context.voiceReady,reason:this.readiness?.reason});return {...manual};
    }
    if(this.config?.execution==='enabled' && this.busy && this.captureReady && !liveSafe){
      // Flight readiness lost since the press: say which condition (armed, Normal, fresh status...).
      this.cancel('context');this.emit('idle','not_ready',{reason:this.#notLive(context,age)});return {...manual};
    }
    if ((this.phase!=='idle'||this.maneuver.busy) && !sessionSafe) {this.cancel('context');return {...manual};}
    const pending=this.pending;
    if(pending){
      this.pending=null;
      if(pending.generation!==this.generation || this.now()-pending.releasedAt>=LIMITS.resultMs){this.emit('idle','stale_result');return {...manual};}
      // Never moves, so it needs the engaged visible pilot page but not live flight readiness.
      if(INFO_CHOICES.includes(pending.choice)){this.emit('idle',null,{info:pending.choice});this.onInfo(pending.choice);return {...manual};}
      // Recognized while disarmed: shown and spoken back, never executed, whatever the state is now.
      if(pending.practice){this.emit('idle',null,{practice:true});return {...manual};}
      // Only the presentation routine moves the aircraft in flight when the gateway says so.
      if(this.config?.armedCommands==='presentation' && pending.choice!=='none' && !SEQUENCE_CHOICES.includes(pending.choice)){this.emit('idle','presentation_only');return {...manual};}
      if(TURN_CHOICES.includes(pending.choice) && !this.config?.turn){this.emit('idle','turn_uncalibrated');return {...manual};}
      if(SEQUENCE_CHOICES.includes(pending.choice) && sequenceDurationMs(pending.choice,this.config)===null){this.emit('idle','sequence_uncalibrated');return {...manual};}
      if(DISTANCE_CHOICES.includes(pending.choice) && distanceDurationMs(pending.choice,this.config)===null){this.emit('idle','distance_uncalibrated');return {...manual};}
      if(this.config?.execution==='dry-run'){this.emit('idle',null,{dryRun:true});return {...manual};}
      if(!liveSafe){this.cancel('context');this.emit('idle','not_ready',{reason:this.#notLive(context,age)});return {...manual};}
      if(!handsOff){this.emit('idle','sticks_in_use');return {...manual};}
      if(pending.choice==='none' || !this.maneuver.start(pending.choice)){this.emit('idle');return {...manual};}
      // A sequence sets the throttle itself (and lands): then the pilot's throttle stick, wherever it
      // rests, takes over as soon as it moves beyond the neutral band from there.
      this.sequenceThrottle=this.maneuver.sequence ? stick : null;
      if(this.maneuver.sequence)this.hold=null;
      // A climb from below the hold centre (on the floor): climb from the centre, then hold there.
      if(UP_CHOICES.has(pending.choice) && this.hold==null && stick<THROTTLE_HOLD-NEUTRAL_BAND){this.hold=THROTTLE_HOLD;manual={...manual,throttle:THROTTLE_HOLD};}
      this.trace?.record('maneuver_start');
      this.emit('executing');
    }
    const throttleKept=this.sequenceThrottle==null || Math.abs(stick-this.sequenceThrottle)<=NEUTRAL_BAND;
    if(this.maneuver.busy && !(liveSafe && handsOff && throttleKept)){
      // Say why it stopped: the pilot's own sticks, or a lost flight condition.
      this.cancel('context');
      if(liveSafe)this.emit('idle','stopped_by_sticks');else this.emit('idle','not_ready',{reason:this.#notLive(context,age)});
      return {...manual};
    }
    if(this.phase==='executing'&&!this.maneuver.busy){this.trace?.record('maneuver_end');this.emit('idle',null,this.hold!=null?{holding:true}:{});}
    if(!this.maneuver.busy) return {...manual};
    const out=this.maneuver.apply(manual);
    for(const event of this.maneuver.takeEvents?.() ?? [])this.onInfo(event,{sequence:this.choice});
    return out;
  }
  #notLive(context,age) {
    if(context.armed!==true)return 'not_armed';
    if(context.mode!=='Normal')return 'not_normal';
    if(!(age>=0 && age<LIMITS.statusMs))return 'core_stale';
    return REASONS.has(this.readiness?.reason) && this.readiness.reason!=='ready' ? this.readiness.reason : null;
  }
}
