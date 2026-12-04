import { commands, tuning } from './config.js';
import { fresh, validOrientation, verticalAxis } from './orientation-engine.js';

export const shakeState = () => ({ phase: 0, started: 0, until: 0 });
export function verticalAcceleration(vector, orientation, config = tuning) {
  if (![vector?.x, vector?.y, vector?.z].every(Number.isFinite)
      || !validOrientation(orientation) || !fresh(orientation, vector.at, config)) return null;
  const { x, y, z } = verticalAxis(orientation);
  return x * vector.x + y * vector.y + z * vector.z;
}

export function recognizeShake(state, value, now, config = tuning) {
  if (now < state.until) return { state, busy: true, name: null };
  if (state.phase) {
    const elapsed = now - state.started;
    if (elapsed > config.shakeMaxMs || !Number.isFinite(value)) {
      return { state: { ...shakeState(), until: now + config.shakeLockMs }, busy: true, name: null };
    }
    if (elapsed >= config.shakeMinMs && value * state.phase <= -config.shakeBrake) {
      return {
        state: { ...shakeState(), until: now + config.shakeLockMs }, busy: true,
        name: state.phase > 0 ? commands.boxUp : commands.boxDown
      };
    }
    return { state, busy: true, name: null };
  }
  if (Number.isFinite(value) && Math.abs(value) >= config.shakeStart) {
    return { state: { phase: Math.sign(value), started: now, until: 0 }, busy: true, name: null };
  }
  return { state: shakeState(), busy: false, name: null };
}
