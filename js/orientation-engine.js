import { commands, tuning } from './config.js';

const rad = Math.PI / 180;
export const angleDifference = (value, reference) => ((value - reference + 540) % 360) - 180;
export const validOrientation = sample => Number.isFinite(sample?.beta) && Number.isFinite(sample?.gamma)
  && Math.abs(sample.beta) <= 180 && Math.abs(sample.gamma) <= 90 && Number.isFinite(sample.at);
export const fresh = (sample, now, config = tuning) => Number.isFinite(sample?.at)
  && now - sample.at >= 0 && now - sample.at <= config.staleMs;

export function smoothOrientation(previous, next, config = tuning) {
  if (!validOrientation(next)) return null;
  if (!previous || previous.screen !== next.screen || !fresh(previous, next.at, config)) return next;
  if (next.at <= previous.at) return previous;
  const blend = 1 - Math.exp(-(next.at - previous.at) / config.filterMs);
  return {
    ...next,
    beta: angleDifference(previous.beta + angleDifference(next.beta, previous.beta) * blend, 0),
    gamma: previous.gamma + (next.gamma - previous.gamma) * blend,
    alpha: Number.isFinite(previous.alpha) && Number.isFinite(next.alpha)
      ? (previous.alpha + angleDifference(next.alpha, previous.alpha) * blend + 360) % 360
      : next.alpha
  };
}

export function createNeutral(samples, config = tuning) {
  if (samples.length < 4 || samples.some(sample => !validOrientation(sample))) return null;
  const first = samples[0];
  if (samples.at(-1).at - first.at < config.calibrationMs) return null;
  const alphaValid = samples.every(sample => Number.isFinite(sample.alpha));
  const sum = { beta: 0, gamma: 0, alpha: 0 };
  for (const sample of samples) {
    const beta = angleDifference(sample.beta, first.beta);
    const gamma = sample.gamma - first.gamma;
    const alpha = alphaValid ? angleDifference(sample.alpha, first.alpha) : 0;
    if (sample.screen !== first.screen || Math.max(Math.abs(beta), Math.abs(gamma), Math.abs(alpha)) > config.calibrationSpread)
      return null;
    sum.beta += beta;
    sum.gamma += gamma;
    sum.alpha += alpha;
  }
  return {
    screen: first.screen,
    beta: angleDifference(first.beta + sum.beta / samples.length, 0),
    gamma: first.gamma + sum.gamma / samples.length,
    alpha: alphaValid ? (first.alpha + sum.alpha / samples.length + 360) % 360 : null
  };
}

export function relativeOrientation(sample, neutral) {
  if (!validOrientation(sample) || !neutral || sample.screen !== neutral.screen) return null;
  const angle = sample.screen * rad;
  const beta = angleDifference(sample.beta, neutral.beta);
  const gamma = sample.gamma - neutral.gamma;
  return {
    pitch: beta * Math.cos(angle) + gamma * Math.sin(angle),
    roll: gamma * Math.cos(angle) - beta * Math.sin(angle),
    yaw: Number.isFinite(sample.alpha) && Number.isFinite(neutral.alpha)
      ? angleDifference(sample.alpha, neutral.alpha) : null
  };
}

export function interpretOrientation(relative, prior = '', config = tuning) {
  if (!relative) return { kind: 'invalid', label: 'Orientación no disponible' };
  const { pitch, roll, yaw } = relative;
  const neutral = Math.max(Math.abs(pitch), Math.abs(roll), Math.abs(yaw ?? 0)) <= config.neutral;
  const axes = [
    { value: -pitch, pos: commands.forward, neg: commands.reverse, enter: config.tiltEnter, exit: config.tiltExit },
    { value: roll, pos: commands.right, neg: commands.left, enter: config.tiltEnter, exit: config.tiltExit },
    { value: yaw ?? 0, pos: 'CABINA_IZQUIERDA', neg: 'CABINA_DERECHA', enter: config.yawEnter, exit: config.yawExit }
  ];
  const active = axes.map(axis => {
    const name = axis.value >= 0 ? axis.pos : axis.neg;
    return Math.abs(axis.value) >= (name === prior ? axis.exit : axis.enter) ? name : null;
  }).filter(Boolean);
  if (active.length > 1) return { kind: 'conflict', label: 'Gestos simultáneos', neutral: false };
  const name = active[0];
  if (name?.startsWith('CABINA')) return {
    kind: 'unsupported', name, label: name.endsWith('IZQUIERDA') ? 'Rotar a la izquierda' : 'Rotar a la derecha', neutral: false
  };
  if (name) return { kind: 'movement', name, neutral: false };
  return { kind: 'idle', label: neutral ? 'Posición neutral' : 'Dentro de la zona muerta', neutral };
}
