import { commands, tuning } from './config.js';

export class CommandController {
  constructor({ local, aws, onChange = () => {}, config = tuning }) {
    this.transports = { local, aws };
    this.onChange = onChange;
    this.config = config;
    this.mode = 'local';
    this.armed = false;
    this.error = false;
    this.active = null;
    this.pending = null;
    this.stopping = null;
    this.neutralSince = null;
    this.candidate = null;
    this.requiresNeutral = false;
    this.pulseUntil = null;
  }

  get state() {
    if (this.error) return 'ERROR';
    if (this.pending || this.stopping) return 'ENVIANDO';
    if (this.armed) return 'ARMADO';
    return this.mode === 'local' ? 'LOCAL' : 'DESARMADO';
  }
  emit(kind, details = {}) {
    this.onChange({ kind, mode: this.mode, state: this.state, armed: this.armed, ...details });
  }
  setMode(mode) {
    if (mode === this.mode || !this.transports[mode]) return;
    this.disarm('Cambio de modo');
    this.mode = mode;
    this.error = false;
    this.neutralSince = null;
    this.emit('state');
  }
  arm(now) {
    if (this.armed) return true;
    if (this.stopping || this.pending || !this.transports[this.mode].ready()
        || this.neutralSince === null || now - this.neutralSince < this.config.neutralMs) {
      this.emit('notice', { message: 'Vuelve a neutral y mantén la posición antes de habilitar.' });
      return false;
    }
    this.armed = true;
    this.error = false;
    this.requiresNeutral = false;
    this.emit('state');
    return true;
  }
  update(gesture, now) {
    this.neutralSince = gesture.neutral ? this.neutralSince ?? now : null;
    if (!this.armed) return;
    if (gesture.kind === 'invalid' || gesture.kind === 'conflict') {
      this.disarm(gesture.label);
      return;
    }
    if (this.pulseUntil !== null) {
      if (now >= this.pulseUntil) this.stop('Fin del pulso');
      return;
    }
    if (this.requiresNeutral) {
      if (!this.stopping && this.neutralSince !== null && now - this.neutralSince >= this.config.neutralMs)
        this.requiresNeutral = false;
      return;
    }
    const name = gesture.kind === 'movement' ? gesture.name : null;
    if (this.active && name !== this.active) {
      this.stop('Transición a neutral');
      return;
    }
    if (!name || name === this.active || this.stopping || this.pending) {
      this.candidate = null;
      return;
    }
    if (this.candidate?.name !== name) this.candidate = { name, since: now };
    if (now - this.candidate.since >= this.config.stableMs) this.send(name);
  }
  pulse(name, now) {
    if (!this.armed || this.active || this.pending || this.stopping || this.requiresNeutral
        || this.neutralSince === null || now - this.neutralSince < this.config.neutralMs) return false;
    this.pulseUntil = now + this.config.pulseMs;
    this.send(name);
    return true;
  }
  send(name) {
    const mode = this.mode;
    const transport = this.transports[mode];
    const operation = new AbortController();
    this.pending = operation;
    this.active = name;
    this.candidate = null;
    this.emit('request', { name });
    Promise.resolve().then(() => {
      if (operation.signal.aborted) return;
      return transport.send(name, operation.signal);
    }).then(result => {
      if (this.pending !== operation) return;
      this.pending = null;
      this.emit('accepted', { name, result });
    }).catch(error => {
      if (this.pending !== operation) return;
      this.pending = null;
      if (error.prevented) this.active = null;
      this.error = true;
      this.emit('failed', { name, message: error.message });
      this.disarm('Orden interrumpida');
    });
  }
  stop(reason, force = false) {
    const wasActive = this.active || this.pending;
    this.pending?.abort();
    this.pending = null;
    this.active = null;
    this.candidate = null;
    this.pulseUntil = null;
    this.requiresNeutral = true;
    if (this.stopping || (!wasActive && !force)) {
      this.emit('state');
      return this.stopping ?? Promise.resolve();
    }
    const mode = this.mode;
    const transport = this.transports[mode];
    this.stopping = Promise.resolve().then(() => transport.send(commands.stop));
    this.emit('request', { name: commands.stop, message: reason });
    const task = this.stopping;
    task.then(result => {
      this.stopping = null;
      if (this.mode === mode) this.emit('accepted', { name: commands.stop, result });
    }, error => {
      this.stopping = null;
      if (this.mode === mode) {
        this.armed = false;
        this.error = true;
        this.emit('failed', { name: commands.stop, message: error.message });
      }
    });
    return task.catch(() => {});
  }
  disarm(reason, force = false) {
    this.armed = false;
    this.candidate = null;
    this.neutralSince = null;
    return this.stop(reason, force);
  }
}
