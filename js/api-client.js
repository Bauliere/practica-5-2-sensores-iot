import { apiBase, commands, vehicleId } from './config.js';
import { Catalog } from './catalog.js';

export class ApiClient {
  constructor(fetchImpl = globalThis.fetch.bind(globalThis)) {
    this.fetch = fetchImpl;
    this.token = '';
    this.expires = 0;
    this.catalog = null;
    this.channel = '';
  }

  async request(path, { method = 'GET', body, signal, timeout = 8000 } = {}) {
    const headers = { Accept: 'application/json' };
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    if (body) {
      headers['Content-Type'] = 'application/json';
      if (this.channel) headers['X-IoT-Channel'] = this.channel;
    }
    const deadline = AbortSignal.timeout(timeout);
    const options = {
      method, headers, signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      cache: 'no-store', credentials: 'omit', redirect: 'error',
      body: body && JSON.stringify(body)
    };
    let response;
    try { response = await this.fetch(apiBase + path, options); }
    catch (error) {
      if (signal?.aborted) throw error;
      throw Error(deadline.aborted ? 'La API agotó el tiempo de espera.' : 'Sin respuesta de AWS o acceso de origen denegado.');
    }
    let data = null;
    if (response.status !== 204) {
      try { data = await response.json(); }
      catch { throw Error('HTTP ' + response.status + ' · JSON inválido'); }
    }
    if (!response.ok) {
      const detail = typeof data?.detail === 'string' ? ' · ' + data.detail.slice(0, 170) : '';
      throw Object.assign(Error('HTTP ' + response.status + detail), { status: response.status });
    }
    return { status: response.status, data };
  }

  async login(correo, clave, signal) {
    const { data } = await this.request('/plataforma/sesion', { method: 'POST', body: { correo, clave }, signal });
    const expires = Date.parse(data?.vence);
    if (!/^c_[A-Za-z0-9_-]{20,1000}$/.test(data?.token ?? '') || !(expires > Date.now()))
      throw Error('AWS no devolvió una sesión de comprador válida.');
    this.token = data.token;
    this.expires = expires;
  }

  async loadCatalog(signal) {
    const vehicle = '/vehiculos/' + vehicleId;
    const [{ data: details }, { data: rows }] = await Promise.all([
      this.request(vehicle, { signal }), this.request(vehicle + '/comandos', { signal })
    ]);
    if ((details?.vehiculo ?? details)?.id_vehiculo !== vehicleId ||
        !Array.isArray(rows) || rows.some(row => row?.id_vehiculo !== vehicleId))
      throw Error('La respuesta corresponde a otra unidad.');
    const catalog = new Catalog(rows);
    if (!catalog.all().some(row => row.nombre === commands.stop)) throw Error('Falta DETENER en el catálogo activo.');
    this.catalog = catalog;
    return catalog;
  }

  async send(name, signal) {
    const command = this.catalog?.all().find(row => row.nombre === name);
    if (!command) throw Error('Orden ausente del catálogo activo.');
    const response = await this.request('/vehiculos/' + vehicleId + '/movimientos', {
      method: 'POST', body: { id_comando: command.id_comando, origen: 'API' }, signal
    });
    const { status, data } = response;
    if (data?.id_vehiculo !== vehicleId || data.id_comando !== command.id_comando
        || data.origen !== 'API' || data.estado?.codigo !== command.codigo)
      throw Error('HTTP ' + status + ' · la respuesta no coincide con la orden.');
    return { status, data };
  }

  async logout() {
    try {
      if (this.token) await this.request('/plataforma/sesion', { method: 'DELETE', timeout: 3000 });
    } finally {
      this.token = '';
      this.channel = '';
      this.catalog = null;
      this.expires = 0;
    }
  }
}
