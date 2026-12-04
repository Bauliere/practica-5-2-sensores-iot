import { labels, pagesUrl } from './config.js';

const text = (node, value) => {
  if (node.textContent !== value) node.textContent = value;
};
const degrees = value => Number.isFinite(value) ? Math.round(value) + '°' : '—';
const displayTilt = (value = 0) => Math.abs(value) <= 2 ? '0deg' : Math.max(-44, Math.min(44, value)) + 'deg';
const number = value => Number.isFinite(value) ? value.toFixed(1) : '—';
const names = { LOCAL: 'Local · desarmado', DESARMADO: 'Desarmado', ARMADO: 'Armado', ENVIANDO: 'Enviando', ERROR: 'Error' };
const logSize = 4;

export class UI {
  constructor(doc = document) {
    this.document = doc;
    this.byId = id => doc.getElementById(id);
    this.logs = [];
    this.page = 0;
    this.compass = doc.querySelector('.compass');
    this.phone = this.byId('phone');
    this.byId('pages-link').href = pagesUrl;
    for (const button of doc.querySelectorAll('[data-dialog]')) {
      button.addEventListener('click', () => this.open(button.dataset.dialog));
    }
    for (const button of doc.querySelectorAll('[data-close]')) {
      button.addEventListener('click', () => button.closest('dialog').close());
    }
    this.byId('log-newer').addEventListener('click', () => { this.page--; this.drawLog(); });
    this.byId('log-older').addEventListener('click', () => { this.page++; this.drawLog(); });
  }

  open(id) {
    if (id === 'log') this.drawLog();
    const dialog = this.byId(id);
    if (!dialog.open) dialog.showModal();
  }
  notice(message) { text(this.byId('notice'), message); }
  connection(kind, value, tone = '') {
    const node = this.byId(kind + '-state');
    text(node, value);
    node.parentElement.dataset.tone = tone;
  }
  source(description, physical, canCalibrate) {
    text(this.byId('source-state'), description);
    text(this.byId('sensors'), physical ? 'Apagar sensores' : 'Activar sensores');
    this.byId('calibrate').disabled = !canCalibrate;
  }
  values(orientation, relative, motion) {
    for (const axis of ['alpha', 'beta', 'gamma']) text(this.byId(axis), degrees(orientation?.[axis]));
    const validLinear = ['x', 'y', 'z'].some(axis => Number.isFinite(motion?.linear?.[axis]));
    const measure = validLinear ? motion?.linear : motion?.gravity;
    const usesGravity = !validLinear && ['x', 'y', 'z'].some(axis => Number.isFinite(measure?.[axis]));
    text(this.byId('measure-source'), usesGravity ? 'Con gravedad · m/s²' : 'Aceleración · m/s²');
    for (const axis of ['x', 'y', 'z']) text(this.byId('a' + axis), number(measure?.[axis]));
    text(this.byId('heading'), degrees(relative?.yaw));
    this.compass.style.setProperty('--heading', -(relative?.yaw ?? 0) + 'deg');
    this.phone.style.setProperty('--pitch', displayTilt(relative?.pitch));
    this.phone.style.setProperty('--roll', displayTilt(relative?.roll));
  }
  gesture(candidate) {
    const name = candidate.label ?? labels[candidate.name] ?? 'Posición neutral';
    text(this.byId('gesture'), name);
  }
  controller(update) {
    const state = this.byId('control-state');
    text(state, names[update.state]);
    state.dataset.state = update.state;
    this.byId('hold').setAttribute('aria-pressed', String(update.armed));
    for (const mode of ['local', 'aws']) this.byId('mode-' + mode).setAttribute('aria-pressed', String(update.mode === mode));
    if (update.kind === 'notice' || update.message) this.notice(update.message);
    if (update.kind === 'request') {
      text(this.byId('request'), labels[update.name] ?? update.name);
      text(this.byId('http'), update.mode === 'local' ? 'Modo local' : 'Pendiente');
      this.addLog('Solicitud · ' + (labels[update.name] ?? update.name));
    }
    if (update.kind === 'accepted') {
      const status = update.result?.local ? 'Simulado' : 'HTTP ' + update.result.status;
      text(this.byId('http'), status);
      this.addLog(status + ' · ' + (labels[update.name] ?? update.name));
    }
    if (update.kind === 'failed') {
      const short = update.message.match(/^HTTP \d{3}/)?.[0] ?? 'Sin confirmar';
      text(this.byId('http'), short);
      this.addLog(update.message);
    }
  }
  event(summary) {
    text(this.byId('event'), summary);
    this.byId('event').title = summary;
    this.addLog('WSS · ' + summary);
  }
  addLog(message) {
    this.logs.unshift({ at: new Date(), message });
    if (this.logs.length > 48) this.logs.pop();
    if (this.byId('log').open) this.drawLog();
  }
  drawLog() {
    const rows = this.byId('log-lines');
    const pages = Math.max(1, Math.ceil(this.logs.length / logSize));
    this.page = Math.min(Math.max(0, this.page), pages - 1);
    const range = this.logs.slice(this.page * logSize, (this.page + 1) * logSize);
    rows.replaceChildren();
    for (const item of range) {
      const li = this.document.createElement('li');
      const time = this.document.createElement('time');
      const label = this.document.createElement('span');
      time.dateTime = item.at.toISOString();
      time.textContent = item.at.toLocaleTimeString('es-MX', { hour12: false });
      label.textContent = item.message;
      li.append(time, label);
      rows.append(li);
    }
    if (!range.length) {
      const empty = this.document.createElement('li');
      empty.textContent = 'Aún no hay eventos';
      rows.append(empty);
    }
    text(this.byId('log-page'), (this.page + 1) + ' / ' + pages);
    this.byId('log-newer').disabled = this.page < 1;
    this.byId('log-older').disabled = this.page + 1 >= pages;
  }
}
