import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, tuning } from '../js/config.js';
import { angleDifference, createNeutral, fresh, interpretOrientation, relativeOrientation, smoothRelative } from '../js/orientation-engine.js';
import { recognizeShake, shakeState, verticalAcceleration } from '../js/shake-engine.js';
import { CommandController } from '../js/command-controller.js';
import { ApiClient } from '../js/api-client.js';
import { Catalog } from '../js/catalog.js';
import { SensorManager } from '../js/sensor-manager.js';
import { attemptConfirmedStop } from '../js/remote-stop.js';

const sample = (at, extra = {}) => ({ at, beta: 35, gamma: 5, alpha: 359, screen: 0, ...extra });
const calibrateAt = (pose, changes = []) =>
  createNeutral([0, 220, 400, 580].map((at, index) => sample(at, { ...pose, ...changes[index] })));
const idle = { kind: 'idle', neutral: true };
const moving = name => ({ kind: 'movement', neutral: false, name });
const settles = () => new Promise(resolve => setImmediate(resolve));

test('calibración circular, muestras nulas, obsoletas e inclinación estable', () => {
  const neutral = createNeutral([sample(0), sample(220, { alpha: 0 }), sample(400), sample(580, { alpha: 1 })]);
  assert.ok(neutral);
  assert.equal(angleDifference(0, 359), 1);
  assert.equal(angleDifference(359, 0), -1);
  assert.ok(Math.abs(relativeOrientation(sample(630), neutral).yaw) < 1);
  assert.equal(fresh(sample(0), tuning.staleMs + 1), false);
  assert.equal(smoothRelative(relativeOrientation(sample(0), neutral), relativeOrientation(sample(32, { beta: null }), neutral)), null);
  assert.equal(relativeOrientation(sample(620, { screen: 90 }), neutral), null);
  assert.equal(createNeutral([sample(0), sample(220, { gamma: 28 }), sample(400), sample(580)]), null);
  assert.equal(createNeutral([sample(0), sample(220, { screen: 90 }), sample(400), sample(580)]), null);
});

test('ejes de pantalla, tolerancia, histéresis y conflictos', () => {
  for (const screen of [90, 270]) {
    const pose = { beta: 0, gamma: 0, screen };
    const zero = calibrateAt(pose);
    const forward = relativeOrientation(sample(620, { ...pose, gamma: screen === 90 ? -30 : 30 }), zero);
    const right = relativeOrientation(sample(630, { ...pose, beta: screen === 90 ? -30 : 30 }), zero);
    assert.equal(interpretOrientation(forward).name, commands.forward);
    assert.equal(interpretOrientation(right).name, commands.right);
  }
  assert.equal(interpretOrientation({ pitch: -24, roll: 0, yaw: 0 }).kind, 'idle');
  assert.equal(interpretOrientation({ pitch: 17, roll: 0, yaw: 0 }, commands.reverse).name, commands.reverse);
  assert.equal(interpretOrientation({ pitch: 0, roll: -26, yaw: null }).name, commands.left);
  assert.equal(interpretOrientation({ pitch: 0, roll: 26, yaw: null }).name, commands.right);
  assert.equal(interpretOrientation({ pitch: 29, roll: 28, yaw: 0 }).kind, 'conflict');
  assert.equal(interpretOrientation({ pitch: -38, roll: 28, yaw: 45 }).name, commands.forward);
  assert.deepEqual(interpretOrientation({ pitch: 0, roll: 0, yaw: 32 }), {
    kind: 'unsupported', neutral: true, label: 'Rotar a la izquierda'
  });
});

test('cerca de la vertical, los saltos de ángulos crudos no causan giros ni conflictos', () => {
  const pose = { beta: 92, gamma: 68, alpha: 182 };
  const jump = { beta: 90, gamma: -50, alpha: 300 };
  const neutral = calibrateAt(pose, [null, jump, jump]);
  assert.ok(neutral);
  const before = relativeOrientation(sample(600, pose), neutral);
  const after = smoothRelative(before, relativeOrientation(sample(640, jump), neutral));
  assert.equal(interpretOrientation(after).neutral, true);
  assert.ok(Math.abs(after.yaw) < 1);
  const small = relativeOrientation(sample(650, { beta: 69, gamma: -6, alpha: 308 }), neutral);
  assert.equal(interpretOrientation(small).label, 'Dentro de la zona muerta');
  const forward = relativeOrientation(sample(660, { beta: 60, gamma: 5, alpha: 320 }), neutral);
  assert.equal(interpretOrientation(forward).name, commands.forward);
  const left = relativeOrientation(sample(680, { beta: 58, gamma: -90, alpha: null }), neutral);
  assert.equal(interpretOrientation(left).name, commands.left);
  const right = relativeOrientation(sample(700, { beta: 58, gamma: 90, alpha: null }), neutral);
  assert.equal(interpretOrientation(right).name, commands.right);
});

test('la inclinación funciona con rumbo ausente o inestable', () => {
  const pose = { beta: 0, gamma: 0, alpha: null };
  const neutral = calibrateAt(pose, [{ alpha: 0 }, { alpha: 120 }, { alpha: 240 }]);
  assert.ok(neutral);
  const relative = relativeOrientation(sample(620, { ...pose, beta: 30, alpha: 45 }), neutral);
  assert.equal(relative.yaw, null);
  assert.equal(interpretOrientation(relative).name, commands.reverse);
});

test('proyección al eje vertical y sacudida con frenado y bloqueo', () => {
  assert.ok(Math.abs(verticalAcceleration({ x: 0, y: 8, z: 0, at: 40 }, sample(35, { beta: 90 })) - 8) < 0.001);
  assert.equal(verticalAcceleration({ x: null, y: 0, z: 9, at: 40 }, sample(35)), null);
  for (const sign of [1, -1]) {
    let gesture = recognizeShake(shakeState(), sign * 9, 0);
    assert.equal(gesture.busy, true);
    gesture = recognizeShake(gesture.state, -sign * 6, 44);
    assert.equal(gesture.name, null);
    gesture = recognizeShake(gesture.state, -sign * 5, 140);
    assert.equal(gesture.name, sign > 0 ? commands.boxUp : commands.boxDown);
    assert.equal(recognizeShake(gesture.state, -sign * 9, 500).name, null);
  }
  const noBrake = recognizeShake(recognizeShake(shakeState(), 9, 0).state, 2, 351);
  assert.equal(noBrake.name, null);
  assert.equal(recognizeShake(shakeState(), 4.8, 0).busy, false);
});

test('requiere neutral, deduplica y detiene antes de rearmar', async () => {
  const calls = [];
  const transport = { ready: () => true, send: async command => { calls.push(command); return { local: true }; } };
  const controller = new CommandController({ local: transport, aws: transport });
  controller.update(idle, 0);
  assert.equal(controller.arm(80), false);
  assert.equal(controller.arm(250), true);
  for (const stamp of [272, 450, 578, 640]) controller.update(moving(commands.forward), stamp);
  await settles();
  assert.deepEqual(calls, [commands.forward]);
  controller.update(moving(commands.left), 690);
  await settles();
  controller.update(moving(commands.left), 1200);
  assert.deepEqual(calls, [commands.forward, commands.stop]);
  controller.update(idle, 1300);
  controller.update(idle, 1540);
  controller.update(moving(commands.left), 1560);
  controller.update(moving(commands.left), 1560 + tuning.stableMs);
  await settles();
  assert.deepEqual(calls, [commands.forward, commands.stop, commands.left]);
  controller.disarm('Soltar');
  await settles();
  assert.equal(controller.armed, false);
  assert.equal(calls.at(-1), commands.stop);
});

test('pulso de caja dura 500 ms y bloqueo por señal inválida', async () => {
  const sent = [];
  const transport = { ready: () => true, send: async command => { sent.push(command); return { local: true }; } };
  const ctl = new CommandController({ local: transport, aws: transport });
  ctl.update(idle, 0);
  ctl.arm(250);
  assert.equal(ctl.pulse(commands.boxUp, 270), true);
  ctl.update(moving(commands.forward), 750);
  await settles();
  assert.deepEqual(sent, [commands.boxUp]);
  ctl.update(idle, 770);
  await settles();
  assert.deepEqual(sent, [commands.boxUp, commands.stop]);
  ctl.update({ kind: 'invalid', label: 'Sin datos' }, 800);
  assert.equal(ctl.armed, false);
});

test('STOP invalida una respuesta tardía y no reintenta órdenes', async () => {
  let late;
  const changes = [], calls = [];
  const transport = { ready: () => true, send: (command, signal) => {
    calls.push(command);
    if (command === commands.stop) return Promise.resolve({ status: 200 });
    signal.addEventListener('abort', () => calls.push('aborted'));
    return new Promise(resolve => { late = resolve; });
  } };
  const ctl = new CommandController({ local: transport, aws: transport, onChange: change => changes.push(change) });
  ctl.update(idle, 0);
  ctl.arm(250);
  ctl.update(moving(commands.forward), 280);
  ctl.update(moving(commands.forward), 280 + tuning.stableMs);
  await settles();
  await ctl.disarm('Se perdió WSS');
  late({ status: 200 });
  await settles();
  assert.deepEqual(calls, [commands.forward, 'aborted', commands.stop]);
  assert.deepEqual(changes.filter(c => c.kind === 'accepted').map(c => c.name), [commands.stop]);
  assert.equal(ctl.state, 'LOCAL');
});

test('permisos e instalación y retirada de listeners', async () => {
  const listeners = new Map();
  const fake = {
    isSecureContext: true,
    performance: { now: () => 42 },
    DeviceOrientationEvent: { requestPermission: async () => 'granted' },
    DeviceMotionEvent: { requestPermission: async () => 'denied' },
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name)
  };
  let received;
  const sensors = new SensorManager(value => { received = value; }, () => {}, () => {}, fake);
  assert.deepEqual(await sensors.start(), { motion: false });
  listeners.get('deviceorientation')({ beta: null, alpha: 359, gamma: 0 });
  assert.equal(received.beta, null);
  assert.equal(received.at, 42);
  sensors.stop();
  assert.equal(listeners.size, 0);
  fake.DeviceOrientationEvent.requestPermission = async () => 'denied';
  await assert.rejects(() => sensors.start(), /denegado/);
});

test('cliente usa id_comando, POST, sesión comprador y canal', async () => {
  let seen;
  const api = new ApiClient(async (url, options) => {
    seen = { url, ...options };
    return new Response(JSON.stringify({ id_vehiculo: 1, id_comando: 19, origen: 'API', estado: { codigo: 9 } }));
  });
  api.catalog = new Catalog([{ id_comando: 19, id_vehiculo: 1, nombre: commands.stop, codigo: 9, activo: true }]);
  api.token = 'c_demo';
  api.channel = 'canal-demo';
  await api.send(commands.stop);
  assert.ok(seen.url.endsWith('/vehiculos/1/movimientos'));
  assert.equal(seen.method, 'POST');
  assert.deepEqual(JSON.parse(seen.body), { id_comando: 19, origen: 'API' });
  assert.equal(seen.headers.Authorization, 'Bearer c_demo');
  assert.equal(seen.headers['X-IoT-Channel'], 'canal-demo');
});

test('STOP solo se reafirma si una orden transmitida puede llegar tarde', async () => {
  let finishMovement;
  let calls = 0;
  const sendStop = async () => ++calls;
  const movement = { settled: false, result: new Promise(resolve => { finishMovement = resolve; }) };
  const stopped = attemptConfirmedStop(sendStop, movement);
  assert.equal(calls, 1);
  finishMovement({ status: 200 });
  assert.equal(await stopped, 2);
  assert.equal(await attemptConfirmedStop(sendStop, { settled: true }), 3);
  assert.equal(await attemptConfirmedStop(sendStop, { settled: false,
    result: Promise.reject(Object.assign(Error('HTTP 409'), { status: 409 })) }), 4);
});
