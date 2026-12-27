// Per-mille input deflections only: these presets do not describe travel distance.
const DIRECTIONS = Object.freeze({
  forward: ['pitch', 1], backward: ['pitch', -1],
  left: ['roll', -1], right: ['roll', 1],
  turn_left: ['yaw', -1], turn_right: ['yaw', 1],
});
// Presentation turns: yaw-only, timed from a calibrated rate (turn.degPerS at turn.strength).
// Each step is [yaw sign, degrees].
export const TURN_ANGLES = Object.freeze([45, 90, 120, 180]);
const TURNS = Object.freeze({
  ...Object.fromEntries(TURN_ANGLES.flatMap((deg) => [[`turn_left_${deg}`, [[-1, deg]]], [`turn_right_${deg}`, [[1, deg]]]])),
  turn_360: [[1, 360]],
  turn_left_360: [[-1, 360]],
});
// «Saluda al público» (choice "wave") is the presentation routine, said after arming on the floor:
// take off and climb 1 m, forward 1 m, turn right 90°, a photo while the page says «¡Bienvenidos!»
// aloud, a second photo once it has finished (both shown on the desktop), then land. The drone hovers
// through the photos.
// It sets the throttle itself, not relative to the pilot's stick (left at the bottom after arming):
// Normal mode holds height at the stick centre (THROTTLE_HOLD), climbs above it, and at minimum
// throttle comes down and lands itself, then idles (first flights; the core's LANDING uses the same).
// Open loop like every voice maneuver: metres come from the calibrations. LAND_MS matches the core's
// land_ms. On the floor the throttle goes back to the pilot's stick; the pilot disarms.
const SETTLE_MS = 500;
export const THROTTLE_HOLD = 500;
export const LAND_MS = 8000;
// Taking off from the floor costs time before the climb starts (spin-up, leaving the ground). Flown on
// 2026-12-02: the greeting's 3.75 s climb (throttle 900, climb 0.4 m/s) reached only ~30 cm, i.e.
// ~0.75 s of real climb, so ~3 s went on the takeoff. takeoffMs adds that time to the greeting's
// climb only (it starts on the floor). Bounded: at most 5 s more of climb.
export const TAKEOFF_MAX_MS = 5000;
// Long enough for «¡Bienvenidos!» to finish before the second photo.
export const WELCOME_MS = 2500;
const SEQUENCES = Object.freeze({
  wave: [
    ['climb', 1], ['hover', SETTLE_MS], ['move', 1], ['hover', SETTLE_MS], ['turn', 1, 90],
    ['hover', 1000], ['welcome', WELCOME_MS], ['photo', 1000], ['land', LAND_MS],
  ],
});
export const SEQUENCE_CHOICES = Object.freeze(Object.keys(SEQUENCES));
// Calibrated distances (open loop). In Normal mode the Aquila20 turns stick deflection into speed,
// so metres = seconds x the m/s measured in flight. Up pushes the throttle above the pilot's own
// hover stick (Normal holds height at that stick) and gives it back after. Down (1 m only) pulls it
// below by its own calibration, never the climb's: the drone reports no height, so a descent is
// only as safe as the pilot's starting height (fly it from 2 m or higher).
const DISTANCES = Object.freeze({
  forward_1m: ['move', 'pitch', 1, 1], forward_2m: ['move', 'pitch', 1, 2],
  backward_1m: ['move', 'pitch', -1, 1], backward_2m: ['move', 'pitch', -1, 2],
  up_1m: ['climb', 'throttle', 1, 1], up_2m: ['climb', 'throttle', 1, 2],
  down_1m: ['descend', 'throttle', -1, 1],
});
export const DISTANCE_CHOICES = Object.freeze(Object.keys(DISTANCES));
/** Commands that never move the aircraft: the page answers them (photo, spoken status, AI view). */
export const INFO_CHOICES = Object.freeze(['describe_view', 'status_report', 'take_photo']);
export const TURN_CHOICES = Object.freeze(Object.keys(TURNS));
export const CHOICES = Object.freeze([
  ...Object.keys(DIRECTIONS).flatMap((direction) => [`${direction}_short`, `${direction}_medium`]),
  'repeat_short', ...TURN_CHOICES, ...SEQUENCE_CHOICES, ...DISTANCE_CHOICES, ...INFO_CHOICES, 'none',
]);
const DEFAULTS = Object.freeze({ shortMs: 250, mediumMs: 500, strength: 50 });
// A full turn must finish within 12 s: degPerS >= 30. Up to full yaw stick: on the Aquila20 (speed
// Slow) 30 % gave only ~15 deg/s. A turn is yaw in place; any stick input stops it.
const TURN_LIMITS = Object.freeze({ strength: 1000, minDegPerS: 30, maxDegPerS: 720 });
// Flown on 2026-12-02 at speed Slow: 45 % pitch for 1.7 s moved only ~20 cm (~0.12 m/s with the
// start-up lag), so horizontal moves may use up to the full stick and as slow as 0.1 m/s (2 m within
// 20 s). Climb and descent keep their limits (2 m within 8 s); the descent was right as flown.
const RATE_LIMITS = Object.freeze({
  move: { strength: 1000, min: 0.1, max: 3 }, climb: { strength: 400, min: 0.25, max: 2 },
  descend: { strength: 400, min: 0.25, max: 2 },
});

function validateRate(rate, { strength: cap, min, max }) {
  if (!rate || typeof rate !== 'object' || Array.isArray(rate)) throw new TypeError('Invalid voice distance calibration');
  const { strength, mPerS } = rate;
  if (Object.keys(rate).some((key) => !['strength', 'mPerS'].includes(key)) ||
      !Number.isInteger(strength) || strength <= 0 || strength > cap ||
      !Number.isFinite(mPerS) || mPerS < min || mPerS > max) {
    throw new RangeError('Voice distance calibration must be within hard limits');
  }
  return { strength, mPerS };
}

function validateTurn(turn) {
  if (!turn || typeof turn !== 'object' || Array.isArray(turn)) throw new TypeError('Invalid voice turn calibration');
  const { strength, degPerS } = turn;
  if (Object.keys(turn).some((key) => !['strength', 'degPerS'].includes(key)) ||
      !Number.isInteger(strength) || strength <= 0 || strength > TURN_LIMITS.strength ||
      !Number.isFinite(degPerS) || degPerS < TURN_LIMITS.minDegPerS || degPerS > TURN_LIMITS.maxDegPerS) {
    throw new RangeError('Voice turn calibration must be within hard limits');
  }
  return { strength, degPerS };
}

/** Validate independently of gateway limits and return an owned preset snapshot. */
export function validatePresets(presets = DEFAULTS) {
  if (!presets || typeof presets !== 'object') throw new TypeError('Invalid voice presets');
  const { shortMs, mediumMs, strength, turn, move, climb, descend, takeoffMs } = presets;
  for (const [value, cap] of [[shortMs, 1000], [mediumMs, 1000], [strength, 100]]) {
    if (!Number.isInteger(value) || value <= 0 || value > cap) {
      throw new RangeError('Voice presets must be positive integers within hard limits');
    }
  }
  if (shortMs > mediumMs) throw new RangeError('Short duration exceeds medium duration');
  const out = { shortMs, mediumMs, strength };
  if (turn != null) out.turn = validateTurn(turn);
  if (move != null) out.move = validateRate(move, RATE_LIMITS.move);
  if (climb != null) out.climb = validateRate(climb, RATE_LIMITS.climb);
  if (descend != null) out.descend = validateRate(descend, RATE_LIMITS.descend);
  if (takeoffMs != null) {
    if (!Number.isInteger(takeoffMs) || takeoffMs < 0 || takeoffMs > TAKEOFF_MAX_MS) throw new RangeError('Voice takeoff time must be within hard limits');
    out.takeoffMs = takeoffMs;
  }
  return out;
}

const stepMs = (degrees, turn) => Math.round((degrees / turn.degPerS) * 1000);
const metresMs = (metres, rate) => Math.round((metres / rate.mPerS) * 1000);

/** The timed steps of a sequence ({axis, value, throttle, ms, events}; throttle is absolute), or null
 *  when a calibration is missing. */
function sequenceSteps(choice, presets) {
  if (!Object.hasOwn(SEQUENCES, choice)) return null;
  const { turn, move, climb, takeoffMs = 0 } = presets ?? {};
  if (!turn || !move || !climb) return null;
  const hold = { axis: null, throttle: THROTTLE_HOLD };
  return SEQUENCES[choice].map(([kind, a, b]) => {
    switch (kind) {
      case 'climb': return { axis: null, throttle: THROTTLE_HOLD + climb.strength, ms: takeoffMs + metresMs(a, climb) };
      case 'land': return { axis: null, throttle: 0, ms: a };
      case 'move': return { ...hold, axis: 'pitch', value: move.strength, ms: metresMs(a, move) };
      case 'turn': return { ...hold, axis: 'yaw', value: a * turn.strength, ms: stepMs(b, turn) };
      case 'photo': return { ...hold, ms: a, events: ['take_photo'] };
      case 'welcome': return { ...hold, ms: a, events: ['say_welcome', 'take_photo'] };
      default: return { ...hold, ms: a };
    }
  });
}

/** Total duration of a sequence, or null (not one, or a calibration is missing). */
export function sequenceDurationMs(choice, presets) {
  const steps = sequenceSteps(choice, presets);
  return steps ? steps.reduce((sum, s) => sum + s.ms, 0) : null;
}

/** Total duration of a named turn, or null (not a turn, or no calibration). */
export function turnDurationMs(choice, turn) {
  if (!Object.hasOwn(TURNS, choice) || !turn) return null;
  return TURNS[choice].reduce((sum, [, degrees]) => sum + stepMs(degrees, turn), 0);
}

/** Duration of a calibrated distance command, or null (not one, or its calibration is missing). */
export function distanceDurationMs(choice, presets) {
  if (!Object.hasOwn(DISTANCES, choice)) return null;
  const [kind, , , metres] = DISTANCES[choice];
  const rate = presets?.[kind];
  return rate ? Math.round((metres / rate.mPerS) * 1000) : null;
}

export class VoiceManeuver {
  #presets;
  #now;
  #active = null;
  #events = [];
  #lastCompletedDirection = null;

  constructor({ presets, now = () => performance.now() } = {}) {
    this.#presets = validatePresets(presets);
    this.#now = now;
  }

  #expire() {
    if (this.#active && this.#now() >= this.#active.deadline) {
      // Only the plain directions can be repeated; a turn leaves the history alone.
      if (this.#active.direction) this.#lastCompletedDirection = this.#active.direction;
      this.#active = null;
    }
  }

  get busy() {
    this.#expire();
    return this.#active !== null;
  }

  get lastCompletedDirection() {
    this.#expire();
    return this.#lastCompletedDirection;
  }

  start(choice) {
    this.#expire();
    if (this.#active || !CHOICES.includes(choice) || choice === 'none' || INFO_CHOICES.includes(choice)) return false;
    if (Object.hasOwn(TURNS, choice)) return this.#startTurn(choice);
    if (Object.hasOwn(SEQUENCES, choice)) return this.#startSequence(choice);
    if (Object.hasOwn(DISTANCES, choice)) return this.#startDistance(choice);
    const tier = choice.endsWith('_medium') ? 'medium' : 'short';
    const direction = choice === 'repeat_short'
      ? this.#lastCompletedDirection
      : choice.slice(0, -(tier.length + 1));
    if (!direction) return false;
    const [axis, sign] = DIRECTIONS[direction];
    const deadline = this.#now() + this.#presets[`${tier}Ms`];
    this.#active = { direction, deadline, steps: [{ axis, value: sign * this.#presets.strength, end: deadline }] };
    return true;
  }

  #startTurn(choice) {
    const { turn } = this.#presets;
    if (!turn) return false;
    let end = this.#now();
    const steps = TURNS[choice].map(([sign, degrees]) => {
      end += stepMs(degrees, turn);
      return { axis: 'yaw', value: sign * turn.strength, end };
    });
    this.#active = { direction: null, deadline: end, steps };
    return true;
  }

  #startSequence(choice) {
    const timed = sequenceSteps(choice, this.#presets);
    if (!timed) return false;
    let end = this.#now();
    const steps = timed.map(({ ms, ...step }) => ({ ...step, end: (end += ms) }));
    this.#active = { direction: null, deadline: end, steps, sequence: true };
    return true;
  }

  /** Whether the running maneuver is a sequence (it sets the throttle itself). */
  get sequence() {
    this.#expire();
    return this.#active?.sequence === true;
  }

  /** Events reached since the last call (a sequence's photos and greeting), each once. */
  takeEvents() {
    const events = this.#events;
    this.#events = [];
    return events;
  }

  #startDistance(choice) {
    const ms = distanceDurationMs(choice, this.#presets);
    if (ms === null) return false;
    const [kind, axis, sign] = DISTANCES[choice];
    const { strength } = this.#presets[kind];
    const end = this.#now() + ms;
    const step = axis === 'throttle' ? { axis, delta: sign * strength, end } : { axis, value: sign * strength, end };
    this.#active = { direction: null, deadline: end, steps: [step] };
    return true;
  }

  apply(manualCommand) {
    this.#expire();
    if (!this.#active) return { ...manualCommand };
    const now = this.#now();
    const step = this.#active.steps.find((s) => now < s.end) ?? this.#active.steps.at(-1);
    if (step.events && !step.fired) { step.fired = true; this.#events.push(...step.events); }
    if (step.throttle !== undefined) {
      const out = { ...manualCommand, roll: 0, pitch: 0, yaw: 0, throttle: step.throttle };
      if (step.axis) out[step.axis] = step.value;
      return out;
    }
    if (step.axis === 'throttle') {
      // relative to the live hover stick, so the push ends exactly where the pilot left it
      const throttle = Math.min(1000, Math.max(0, (manualCommand.throttle ?? 0) + step.delta));
      return { ...manualCommand, roll: 0, pitch: 0, yaw: 0, throttle };
    }
    return {
      ...manualCommand, roll: 0, pitch: 0, yaw: 0,
      [step.axis]: step.value,
    };
  }

  cancel({ clearRepeat = true } = {}) {
    this.#active = null;
    this.#events = [];
    if (clearRepeat) this.#lastCompletedDirection = null;
  }

  reset() {
    this.cancel();
  }

  configure(presets) {
    const validated = validatePresets(presets);
    this.reset();
    this.#presets = validated;
  }
}
