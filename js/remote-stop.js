// STOP se envía inmediatamente. Se reafirma solo si una orden anterior seguía
// pendiente y pudo llegar después. Un HTTP 4xx descarta esa aplicación tardía.
export async function attemptConfirmedStop(send, preceding) {
  const pending = preceding && !preceding.settled ? preceding.result : null;
  const first = send();
  if (!pending) return first;

  const stop = await first.then(value => ({ value }), error => ({ error }));
  const outcome = await pending.then(() => ({ uncertain: true }), error => ({
    uncertain: !(error.status >= 400 && error.status < 500)
  }));
  if (outcome.uncertain) return send();
  if (stop.error) throw stop.error;
  return stop.value;
}
