export const apiBase = 'https://vehiculo-iot.34-225-114-88.sslip.io';
export const vehicleId = 1;
export const wsUrl = apiBase.replace('https:', 'wss:') + '/ws/vehiculos/' + vehicleId;
export const pagesUrl = 'https://bauliere.github.io/practica-5-2-sensores-iot/';
export const vercelUrl = 'https://practica-5-2-sensores-iot-bauliere.vercel.app/';
export const origins = new Set([
  new URL(pagesUrl).origin, new URL(vercelUrl).origin, 'http://127.0.0.1:5500', 'http://localhost:5500'
]);

export const tuning = Object.freeze({
  tiltEnter: 25, tiltExit: 16, axisLead: 8,
  yawEnter: 28,
  neutral: 10, stableMs: 360, neutralMs: 220,
  filterMs: 140, staleMs: 450, calibrationMs: 520, calibrationSpread: 3.5,
  shakeStart: 7.2, shakeBrake: 3.2, shakeMinMs: 100, shakeMaxMs: 300,
  shakeLockMs: 950, pulseMs: 500
});

// Nombres del catálogo verificado de la unidad 1. Los IDs se resuelven desde REST.
export const commands = Object.freeze({
  forward: 'AVANZAR', reverse: 'RETROCEDER',
  left: 'GIRAR_IZQUIERDA', right: 'GIRAR_DERECHA',
  boxUp: 'SUBIR_CAJA', boxDown: 'BAJAR_CAJA',
  lights: 'ALTERNAR_LUCES', sound: 'ALTERNAR_SONIDO', stop: 'DETENER'
});
export const labels = Object.freeze({
  AVANZAR: 'Avanzar', RETROCEDER: 'Retroceder',
  GIRAR_IZQUIERDA: 'Girar a la izquierda', GIRAR_DERECHA: 'Girar a la derecha',
  SUBIR_CAJA: 'Subir caja', BAJAR_CAJA: 'Bajar caja',
  ALTERNAR_LUCES: 'Luces', ALTERNAR_SONIDO: 'Sonido', DETENER: 'Detener'
});
