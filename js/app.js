import { ApiClient } from './api-client.js';
import { CommandController } from './command-controller.js';
import { commands, labels, origins, tuning, vehicleId, wsUrl } from './config.js';
import { createNeutral, fresh, interpretOrientation, relativeOrientation, smoothOrientation, validOrientation } from './orientation-engine.js';
import { SensorManager } from './sensor-manager.js';
import { recognizeShake, shakeState, verticalAcceleration } from './shake-engine.js';
import { UI } from './ui.js';
import { SocketClient } from './ws-client.js';
import { attemptConfirmedStop } from './remote-stop.js';

const simPostures = Object.freeze({
  neutral: {}, forward: { beta: -32 }, reverse: { beta: 32 },
  left: { gamma: -32 }, right: { gamma: 32 }, yawLeft: { alpha: 46 }, yawRight: { alpha: 314 }
});
const keys = Object.freeze({
  ArrowUp: 'forward', ArrowDown: 'reverse', ArrowLeft: 'left', ArrowRight: 'right',
  q: 'yawLeft', e: 'yawRight', u: 'shakeUp', j: 'shakeDown'
});

class SensorControlApp {
  constructor() {
    this.ui = new UI();
    this.api = new ApiClient();
    this.apiAllowed = origins.has(location.origin);
    this.source = 'idle';
    this.socket = null;
    this.online = false;
    this.device = null;
    this.remoteMovement = null;
    this.reserved = false;
    this.hold = false;
    this.key = '';
    this.simulation = 'neutral';
    this.simStarted = null;
    this.orientation = null;
    this.filtered = null;
    this.motion = null;
    this.neutral = null;
    this.calibration = null;
    this.shake = shakeState();
    this.shakeCommand = null;
    this.shakeBusy = false;
    this.sensorScreen = null;
    this.lastPaint = 0;
    this.lastMatch = null;
    this.session = null;
    this.sensors = new SensorManager(
      sample => this.readOrientation(sample),
      sample => this.readMotion(sample),
      angle => this.changeOrientation(angle)
    );

    this.controller = new CommandController({
      local: {
        ready: () => this.neutral !== null,
        send: async () => ({ local: true })
      },
      aws: {
        ready: () => this.canDrive(),
        send: (name, signal) => this.sendAws(name, signal)
      },
      onChange: update => this.report(update)
    });
    this.ui.controller({ kind: 'state', mode: 'local', state: 'LOCAL', armed: false });
    this.bind();
    this.checkHealth();
    requestAnimationFrame(() => this.frame(performance.now()));
  }

  bind() {
    const $ = this.ui.byId;
    $('sensors').addEventListener('click', () => this.toggleSensors());
    $('calibrate').addEventListener('click', () => this.calibrate());
    $('mode-local').addEventListener('click', () => this.changeMode('local'));
    $('mode-aws').addEventListener('click', () => this.changeMode('aws'));
    $('stop').addEventListener('click', () => this.emergency());
    $('sim-start').addEventListener('click', () => {
      this.useSimulation();
      $('simulation').close();
    });
    for (const button of document.querySelectorAll('[data-sim]')) {
      button.addEventListener('click', () => {
        this.useSimulation(button.dataset.sim);
        $('sim-status').textContent = button.textContent + ' preparado para la siguiente pulsación.';
        $('simulation').close();
      });
    }
    for (const button of document.querySelectorAll('[data-aux]')) {
      button.addEventListener('click', () => this.touchAux(commands[button.dataset.aux]));
    }
    const hold = $('hold');
    hold.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      hold.setPointerCapture(event.pointerId);
      this.startHold();
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
      hold.addEventListener(event, () => this.release('Habilitación liberada'));
    hold.addEventListener('click', event => {
      if (event.detail === 0 && !this.hold)
        this.ui.notice('Mantén Espacio o Enter para habilitar el control.');
    });
    hold.addEventListener('contextmenu', event => event.preventDefault());
    $('login-form').addEventListener('submit', event => this.login(event));
    $('logout').addEventListener('click', () => this.disconnect());
    for (const dialog of document.querySelectorAll('dialog')) {
      dialog.addEventListener('close', () => this.release('Panel cerrado'));
      dialog.addEventListener('cancel', () => this.release('Panel cerrado'));
    }
    for (const button of document.querySelectorAll('[data-dialog]'))
      button.addEventListener('click', () => this.release('Panel abierto'));
    addEventListener('blur', () => this.release('Ventana sin foco'));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.release('Pantalla oculta');
    });
    addEventListener('pagehide', () => this.release('Página oculta'));
    addEventListener('offline', () => this.release('Red interrumpida'));
    addEventListener('online', () => this.checkHealth());
    addEventListener('keydown', event => this.keyDown(event));
    addEventListener('keyup', event => this.keyUp(event));
  }

  async toggleSensors() {
    if (this.source === 'real' || this.source === 'permission') {
      this.sensors.stop();
      this.resetSource('idle');
      this.ui.notice('Sensores apagados.');
      return;
    }
    this.resetSource('permission');
    this.ui.notice('Autoriza el acceso a los sensores.');
    try {
      const permissions = await this.sensors.start();
      if (!permissions || this.source !== 'permission') return;
      this.source = 'real';
      this.sensorScreen = this.sensors.screen();
      this.startedAt = performance.now();
      this.ui.notice(permissions.motion ? 'Coloca el teléfono en reposo y pulsa Calibrar.'
        : 'Sin acelerómetro. Puedes usar inclinación y botones táctiles.');
    } catch (error) {
      if (this.source !== 'permission') return;
      this.resetSource('idle');
      this.ui.notice(error.message);
      this.ui.addLog(error.message);
    }
  }

  resetSource(source) {
    this.release('Cambio de fuente');
    this.source = source;
    this.orientation = this.filtered = this.motion = this.neutral = this.calibration = null;
    this.sensorScreen = null;
    this.shake = shakeState();
    this.shakeBusy = false;
    this.shakeCommand = null;
  }

  useSimulation(posture = 'neutral') {
    this.sensors.stop();
    this.resetSource('sim');
    this.changeMode('local');
    this.simulation = posture;
    this.calibrate();
  }

  calibrate() {
    if (!['real', 'sim'].includes(this.source)) return;
    this.release('Calibración');
    this.neutral = null;
    this.shake = shakeState();
    this.shakeBusy = false;
    this.shakeCommand = null;
    this.calibration = { samples: [], began: performance.now() };
    this.ui.notice('Mantén el teléfono quieto hasta confirmar la posición neutral.');
  }

  readOrientation(sample) {
    if (!['real', 'sim'].includes(this.source)) return;
    if (this.sensorScreen !== null && sample.screen !== this.sensorScreen) this.changeOrientation(sample.screen);
    this.sensorScreen = sample.screen;
    this.orientation = validOrientation(sample) ? sample : null;
    this.filtered = smoothOrientation(this.filtered, sample);
    if (!this.orientation) {
      if (this.controller.armed) this.release('Orientación inválida');
      return;
    }
    if (!this.calibration) return;
    const samples = this.calibration.samples;
    const first = samples[0];
    if (first && Math.max(Math.abs(sample.beta - first.beta), Math.abs(sample.gamma - first.gamma)) > tuning.calibrationSpread)
      samples.length = 0;
    samples.push(sample);
    const stable = createNeutral(samples);
    if (stable) {
      this.neutral = stable;
      this.calibration = null;
      this.filtered = sample;
      this.ui.notice(this.source === 'sim' ? 'Simulador calibrado. Mantén Espacio y usa las flechas.'
        : 'Calibración lista. ' + (this.controller.mode === 'aws'
          ? this.driveMessage() : 'Desde neutral, mantén el control para mover.'));
      this.ui.addLog('Posición neutral calibrada.');
    } else if (samples.length > 6 && sample.at - samples[0].at > tuning.calibrationMs * 1.5) {
      samples.shift();
    }
  }

  readMotion(motion) {
    if (!['real', 'sim'].includes(this.source)) return;
    this.motion = motion;
    if (!this.hold || !this.controller.armed) return;
    const value = verticalAcceleration(motion.linear, this.orientation);
    const result = recognizeShake(this.shake, value, motion.linear.at);
    this.shake = result.state;
    this.shakeBusy = result.busy;
    if (result.name) this.shakeCommand = result.name;
  }

  changeOrientation(angle) {
    if (this.source !== 'real' || this.sensorScreen === angle) return;
    this.release('Cambió la orientación de pantalla');
    this.sensorScreen = angle;
    this.neutral = this.calibration = this.filtered = null;
    this.ui.notice('Pantalla girada. Calibra de nuevo en esta orientación.');
  }

  simulate(now) {
    const posture = this.hold && this.controller.armed ? this.key || this.simulation : 'neutral';
    this.readOrientation({ alpha: 0, beta: 0, gamma: 0, ...simPostures[posture], screen: 0, at: now });
    let z = 0;
    if (posture.startsWith('shake')) {
      this.simStarted ??= now;
      const elapsed = now - this.simStarted;
      const direction = posture === 'shakeUp' ? 1 : -1;
      z = elapsed < 72 ? direction * 9 : elapsed >= 124 && elapsed < 208 ? -direction * 5 : 0;
    } else {
      this.simStarted = null;
    }
    this.readMotion({ linear: { x: 0, y: 0, z, at: now }, gravity: null, rotation: null });
  }

  frame(now) {
    if (this.source === 'sim') this.simulate(now);
    if (this.calibration && now - this.calibration.began > 6000) {
      this.calibration = null;
      this.ui.notice('No se detectó una postura estable. Acerca el teléfono a neutral y pulsa Calibrar.');
    }
    if (!fresh(this.orientation, now) && this.controller.armed) this.release('Se perdieron las lecturas del sensor');
    const relative = fresh(this.filtered, now) ? relativeOrientation(this.filtered, this.neutral) : null;
    const motionFresh = fresh(this.motion?.linear, now) || fresh(this.motion?.gravity, now);
    if (this.shakeBusy && !motionFresh) {
      this.shakeBusy = false;
      this.shake = shakeState();
      this.release('Lectura de aceleración interrumpida');
    }
    let gesture = relative ? interpretOrientation(relative, this.controller.active ?? '') :
      { kind: 'invalid', label: this.calibration ? 'Calibrando' : 'Esperando calibración' };
    if (this.shakeCommand && gesture.kind !== 'invalid' && gesture.kind !== 'conflict') {
      const name = this.shakeCommand;
      this.shakeCommand = null;
      if (this.controller.pulse(name, now)) {
        gesture = { kind: 'idle', neutral: false, label: 'Sacudida · ' + labels[name] };
        this.shakeLabel = { name, until: now + tuning.pulseMs };
      }
    }
    if (this.shakeBusy && gesture.kind !== 'invalid' && gesture.kind !== 'conflict') {
      const label = this.shakeLabel && this.shakeLabel.until > now ?
        'Sacudida · ' + labels[this.shakeLabel.name] : 'Sacudida · espera neutral';
      gesture = { kind: 'idle', label, neutral: gesture.neutral && !this.controller.requiresNeutral };
    }
    this.controller.update(gesture, now);
    if (!this.hold && this.controller.armed && this.controller.pulseUntil === null) {
      this.controller.disarm('Pulso táctil terminado');
    }
    if (!this.controller.armed && this.hold) this.hold = false;
    if (now - this.lastPaint > 56) {
      this.lastPaint = now;
      this.paint(now, relative, gesture, motionFresh);
    }
    requestAnimationFrame(() => this.frame(performance.now()));
  }

  paint(now, relative, gesture, motionFresh) {
    const physical = this.source === 'real' || this.source === 'permission';
    let source = 'Sensores apagados';
    if (this.source === 'permission') source = 'Solicitando permiso';
    if (this.source === 'sim') source = 'Simulación local';
    if (this.source === 'real') {
      source = fresh(this.orientation, now) ? 'Sensores activos' :
        now - this.startedAt < 1600 ? 'Esperando lecturas' : 'Orientación sin datos';
    }
    this.ui.source(source, physical, fresh(this.orientation, now));
    this.ui.values(fresh(this.orientation, now) ? this.orientation : null, relative, motionFresh ? this.motion : null);
    this.ui.gesture(gesture);
    const available = Boolean(relative) && (this.controller.mode === 'local' || this.canDrive());
    this.ui.byId('hold').disabled = !available;
    for (const button of document.querySelectorAll('[data-aux]'))
      button.disabled = !available;
  }

  startHold() {
    if (!fresh(this.orientation, performance.now()) || !this.neutral) return;
    if (this.controller.mode === 'aws' && !this.canDrive()) return;
    this.hold = this.controller.arm(performance.now());
    if (this.hold) this.ui.notice('Habilitado. Inclina o sacude el teléfono.');
  }

  touchAux(name) {
    if (!fresh(this.orientation, performance.now()) || !this.neutral) return;
    if (this.controller.mode === 'aws' && !this.canDrive()) return;
    const now = performance.now();
    if (!this.controller.armed && !this.controller.arm(now)) return;
    if (!this.controller.pulse(name, now)) return;
    // El botón táctil tiene un pulso definido y requiere una postura neutral.
    this.ui.notice(labels[name] + ' · pulso de 500 ms.');
  }

  release(reason) {
    if (this.hold || this.controller.armed) this.ui.notice(reason + '. Vuelve a neutral para habilitar.');
    this.hold = false;
    this.key = '';
    this.simStarted = null;
    this.shake = shakeState();
    this.shakeBusy = false;
    this.shakeCommand = this.shakeLabel = null;
    return this.controller.disarm(reason);
  }

  emergency() {
    this.release('Detención prioritaria');
    this.controller.disarm('Detención prioritaria', true);
  }

  keyDown(event) {
    if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      if (!event.repeat) this.emergency();
      return;
    }
    if (document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
    if (event.target === this.ui.byId('hold') && [' ', 'Enter'].includes(event.key)) {
      event.preventDefault();
      if (!event.repeat) this.startHold();
    } else if (this.source === 'sim' && event.key === ' ' && !event.target.closest('button, a')) {
      event.preventDefault();
      if (!event.repeat) this.startHold();
    } else if (this.source === 'sim' && this.hold && (keys[event.key] ?? keys[event.key.toLowerCase()])) {
      event.preventDefault();
      this.key = keys[event.key] ?? keys[event.key.toLowerCase()];
    }
  }

  keyUp(event) {
    if ([' ', 'Enter'].includes(event.key) && this.hold) {
      event.preventDefault();
      this.release('Habilitación liberada');
    }
    if (keys[event.key] === this.key || keys[event.key.toLowerCase()] === this.key) this.key = '';
  }

  async checkHealth() {
    if (!this.apiAllowed) {
      this.ui.connection('api', 'Solo en Pages');
      this.ui.byId('connection-note').textContent = 'Esta URL ofrece el modo local. Abre GitHub Pages para probar AWS y WSS.';
      this.ui.byId('login-form').hidden = true;
      this.ui.byId('pages-link').hidden = false;
      return;
    }
    this.ui.connection('api', 'Comprobando', 'wait');
    const outcomes = await Promise.allSettled([this.api.request('/health'), this.api.request('/health/rds')]);
    const [api, rds] = outcomes;
    const available = api.status === 'fulfilled' && api.value.data?.status === 'ok';
    const db = rds.status === 'fulfilled' && rds.value.data?.status === 'ok' && rds.value.data?.database === 'RDS';
    this.ui.connection('api', available ? 'Disponible' : 'Sin conexión', available ? 'ok' : 'bad');
    this.ui.connection('rds', db ? 'Verificada' : 'Sin verificar', db ? 'ok' : '');
  }

  changeMode(mode) {
    if (mode === 'aws' && !this.haveChannel()) {
      this.ui.open('connection');
      return;
    }
    this.release('Cambio de modo');
    this.controller.setMode(mode);
    this.ui.notice(mode === 'local' ? 'Modo local. Los movimientos se simulan aquí.'
      : this.driveMessage());
  }

  haveChannel() {
    return Boolean(this.apiAllowed && this.online && this.api.channel && this.api.catalog
      && this.api.expires > Date.now());
  }

  canDrive() {
    return this.haveChannel() && this.source === 'real' && this.device === true && !this.reserved;
  }

  driveMessage() {
    if (this.device !== true) return 'ESP desconectada. AWS solo admite Detener.';
    if (this.reserved) return 'La unidad tiene una reserva de invitado activa.';
    if (this.source !== 'real') return 'Activa los sensores del teléfono para mover la unidad.';
    if (!this.neutral) return 'Pulsa Calibrar con el teléfono quieto.';
    return 'Listo. Desde neutral, mantén el control para mover.';
  }

  connectionMessage(message) { this.ui.byId('connection-message').textContent = message; }

  async login(event) {
    event.preventDefault();
    if (this.session || !this.apiAllowed) return;
    const form = event.currentTarget;
    const { correo, clave } = form.elements;
    const password = clave.value;
    clave.value = '';
    const attempt = new AbortController();
    this.session = attempt;
    this.ui.byId('login').disabled = true;
    this.connectionMessage('Validando comprador y catálogo…');
    try {
      await this.api.login(correo.value.trim(), password, attempt.signal);
      const catalog = await this.api.loadCatalog(attempt.signal);
      this.connectionMessage('Catálogo activo · ' + catalog.all().length + ' comandos. Abriendo WSS…');
      this.socket = new SocketClient(wsUrl, {
        protocols: ['iot.v1', 'auth.' + this.api.token],
        onStatus: status => this.socketStatus(status),
        onEvent: data => this.socketEvent(data),
        onError: message => this.ui.addLog(message),
        onPolicy: () => this.connectionMessage('La sesión WSS requiere volver a conectar.')
      });
      this.socket.start();
      form.hidden = true;
      this.ui.byId('logout').hidden = false;
      this.expiration = setTimeout(() => this.disconnect('La sesión AWS venció.'), Math.max(0, this.api.expires - Date.now()));
    } catch (error) {
      this.connectionMessage(error.message);
      await this.api.logout().catch(() => {});
      this.session = null;
    } finally {
      this.ui.byId('login').disabled = false;
    }
  }

  socketStatus(status) {
    this.online = status === 'connected';
    if (!this.online) {
      this.device = null;
      this.reserved = false;
      this.api.channel = '';
      if (this.controller.mode === 'aws') {
        this.release('Se perdió WSS');
        this.controller.setMode('local');
        this.ui.notice('Se perdió WSS. Reconecta y selecciona AWS manualmente.');
      }
    }
    const messages = { connected: 'En línea', connecting: 'Conectando', reconnecting: 'Reconectando', disconnected: 'Desconectado' };
    this.ui.connection('ws', messages[status], this.online ? 'ok' : status === 'disconnected' ? 'bad' : 'wait');
  }

  socketEvent(event) {
    if (event.id_vehiculo !== vehicleId) return;
    if (event.tipo === 'canal_control' && /^[A-Za-z0-9_-]{24}$/.test(event.canal ?? '')) {
      this.api.channel = event.canal;
      this.device = typeof event.dispositivo === 'boolean' ? event.dispositivo : null;
      this.reserved = event.reserva_invitado === true;
      this.connectionMessage('Sesión lista. ' + this.driveMessage());
      this.ui.event('Canal de unidad 1');
      return;
    }
    if (event.tipo === 'dispositivo' && typeof event.conectado === 'boolean') {
      this.device = event.conectado;
      this.updateAvailability();
      return;
    }
    if (event.tipo === 'reserva_invitado' && typeof event.activa === 'boolean') {
      this.reserved = event.activa;
      this.updateAvailability();
      return;
    }
    if (event.tipo === 'estado_inicial') {
      this.ui.event('Estado inicial');
      return;
    }
    if (event.tipo !== 'movimiento_individual') return;
    const match = this.lastMatch && event.id_comando === this.lastMatch.id && event.codigo === this.lastMatch.code
      && event.origen === 'API' && Math.abs(Date.parse(event.timestamp) - this.lastMatch.time) <= 9000;
    if (match) this.lastMatch = null;
    const name = labels[event.comando] ?? 'Movimiento';
    this.ui.event(name + (match ? ' · coincide' : ' · recibido'));
  }

  updateAvailability() {
    const message = this.driveMessage();
    if (this.controller.mode === 'aws') {
      if (!this.canDrive()) this.release(message);
      this.ui.notice(message);
    }
    this.connectionMessage(message);
  }

  sendAws(name, signal) {
    if (name !== commands.stop && (!this.canDrive() || signal?.aborted))
      throw Object.assign(Error('Movimiento bloqueado. ' + this.driveMessage()), { prevented: true });
    if (!this.api.catalog || this.api.expires <= Date.now() || navigator.onLine === false)
      throw Error('AWS no confirmó la solicitud. Comprueba la red y la sesión.');
    const command = this.api.catalog.all().find(row => row.nombre === name);
    if (!command) throw Object.assign(Error('La unidad carece de este comando activo.'), { prevented: true });
    const send = () => {
      this.lastMatch = { id: command.id_comando, code: command.codigo, time: Date.now() };
      return this.api.send(name);
    };
    if (name === commands.stop) return attemptConfirmedStop(send, this.remoteMovement);
    // Deja terminar el POST transmitido. Abortar el cliente no revierte una orden en AWS.
    const movement = { result: send(), settled: false };
    this.remoteMovement = movement;
    const finish = () => {
      movement.settled = true;
      if (this.remoteMovement === movement) this.remoteMovement = null;
    };
    movement.result.then(finish, finish);
    return movement.result;
  }

  async disconnect(message = 'Sesión cerrada.') {
    await this.release('Sesión AWS cerrada');
    this.controller.setMode('local');
    clearTimeout(this.expiration);
    this.session?.abort();
    this.session = null;
    this.socket?.stop();
    this.socket = null;
    this.device = null;
    this.reserved = false;
    await this.api.logout().catch(() => {});
    this.ui.byId('login-form').hidden = false;
    this.ui.byId('logout').hidden = true;
    this.connectionMessage(message);
  }

  report(update) { this.ui.controller(update); }
}

new SensorControlApp();
