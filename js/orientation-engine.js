import { commands, tuning } from './config.js';

const rad = Math.PI / 180;
const clampUnit = value => Math.max(-1, Math.min(1, value));
export const angleDifference = (value, reference) => ((value - reference + 540) % 360) - 180;
export const validOrientation = sample => Number.isFinite(sample?.beta) && Number.isFinite(sample?.gamma)
  && Math.abs(sample.beta) <= 180 && Math.abs(sample.gamma) <= 90 && Number.isFinite(sample.at);
export const fresh = (sample, now, config = tuning) => Number.isFinite(sample?.at)
  && now - sample.at >= 0 && now - sample.at <= config.staleMs;

// Fila Z de la rotación intrínseca Z-X'-Y'': vertical del mundo en ejes del teléfono.
export function verticalAxis({ beta, gamma }) {
  const b = beta * rad;
  const g = gamma * rad;
  return { x: -Math.cos(b) * Math.sin(g), y: Math.sin(b), z: Math.cos(b) * Math.cos(g) };
}

function screenVertical(sample) {
  const { x, y, z } = verticalAxis(sample);
  const angle = sample.screen * rad;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: x * cos + y * sin, y: y * cos - x * sin, z };
}

function tilt({ x, y, z }) {
  return { pitch: Math.atan2(y, z) / rad, roll: Math.asin(clampUnit(-x)) / rad };
}

// Proyecta un eje de pantalla sobre el plano horizontal del mundo para medir rumbo.
function heading(sample, axis) {
  if (!Number.isFinite(sample.alpha)) return null;
  const angle = sample.screen * rad + (axis === 'top' ? Math.PI / 2 : 0);
  const u = Math.cos(angle);
  const v = Math.sin(angle);
  const b = sample.beta * rad;
  const g = sample.gamma * rad;
  const x = u * Math.cos(g);
  const y = u * Math.sin(b) * Math.sin(g) + v * Math.cos(b);
  if (Math.hypot(x, y) < 0.35) return null;
  return sample.alpha + Math.atan2(y, x) / rad;
}

export function smoothRelative(previous, next, config = tuning) {
  if (!next) return null;
  if (!previous) return next;
  if (next.at <= previous.at) return previous;
  if (!fresh(previous, next.at, config)) return next;
  const blend = 1 - Math.exp(-(next.at - previous.at) / config.filterMs);
  const blendAngle = (before, after) => angleDifference(before + angleDifference(after, before) * blend, 0);
  return {
    at: next.at,
    pitch: blendAngle(previous.pitch, next.pitch),
    roll: previous.roll + (next.roll - previous.roll) * blend,
    yaw: Number.isFinite(previous.yaw) && Number.isFinite(next.yaw)
      ? blendAngle(previous.yaw, next.yaw) : next.yaw
  };
}

export function createNeutral(samples, config = tuning) {
  if (samples.length < 4 || samples.some(sample => !validOrientation(sample))) return null;
  const first = samples[0];
  if (samples.at(-1).at - first.at < config.calibrationMs) return null;
  const reference = screenVertical(first);
  const minimumDot = Math.cos(config.calibrationSpread * rad);
  const sum = { x: 0, y: 0, z: 0 };
  for (const sample of samples) {
    if (sample.screen !== first.screen) return null;
    const { x, y, z } = screenVertical(sample);
    if (x * reference.x + y * reference.y + z * reference.z < minimumDot) return null;
    sum.x += x;
    sum.y += y;
    sum.z += z;
  }
  const length = Math.hypot(sum.x, sum.y, sum.z);
  const attitude = tilt({ x: sum.x / length, y: sum.y / length, z: sum.z / length });
  const axis = Math.abs(sum.x) <= Math.abs(sum.y) ? 'right' : 'top';
  const headings = samples.map(sample => heading(sample, axis)).filter(Number.isFinite);
  const sin = headings.reduce((total, value) => total + Math.sin(value * rad), 0);
  const cos = headings.reduce((total, value) => total + Math.cos(value * rad), 0);
  const yaw = headings.length && Math.hypot(sin, cos) >= headings.length / 2 ? Math.atan2(sin, cos) / rad : null;
  return { ...attitude, screen: first.screen, yaw, axis };
}

export function relativeOrientation(sample, neutral) {
  if (!validOrientation(sample) || !neutral || sample.screen !== neutral.screen) return null;
  const { pitch, roll } = tilt(screenVertical(sample));
  const yaw = heading(sample, neutral.axis);
  return {
    at: sample.at,
    pitch: angleDifference(pitch, neutral.pitch),
    roll: roll - neutral.roll,
    yaw: Number.isFinite(yaw) && Number.isFinite(neutral.yaw) ? angleDifference(yaw, neutral.yaw) : null
  };
}

export function interpretOrientation(relative, prior = '', config = tuning) {
  if (!relative) return { kind: 'invalid', label: 'Orientación no disponible' };
  const { pitch, roll, yaw } = relative;
  const longitudinal = pitch <= 0 ? commands.forward : commands.reverse;
  const lateral = roll >= 0 ? commands.right : commands.left;
  const magnitude = { pitch: Math.abs(pitch), roll: Math.abs(roll) };
  const longitudinalActive = magnitude.pitch >= (longitudinal === prior ? config.tiltExit : config.tiltEnter);
  const lateralActive = magnitude.roll >= (lateral === prior ? config.tiltExit : config.tiltEnter);
  if (longitudinalActive && lateralActive && Math.abs(magnitude.pitch - magnitude.roll) < config.axisLead) {
    return { kind: 'conflict', label: 'Gestos simultáneos', neutral: false };
  }
  const name = longitudinalActive && (!lateralActive || magnitude.pitch > magnitude.roll) ? longitudinal
    : lateralActive ? lateral : null;
  if (name) return { kind: 'movement', name, neutral: false };
  const neutral = Math.max(magnitude.pitch, magnitude.roll) <= config.neutral;
  if (neutral && Math.abs(yaw ?? 0) >= config.yawEnter) {
    return { kind: 'unsupported', neutral,
      label: yaw > 0 ? 'Rotar a la izquierda' : 'Rotar a la derecha' };
  }
  return { kind: 'idle', label: neutral ? 'Posición neutral' : 'Dentro de la zona muerta', neutral };
}
