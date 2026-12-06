function key(reference) {
  const scope = window.location.pathname.match(/^\/o\/([a-z][a-z0-9-]{2,39})(?:\/|$)/)?.[1] || window.location.hostname;
  return 'booking-access:' + scope + ':' + reference.toUpperCase();
}
export function rememberBookingAccess(reference, token) {
  if (typeof token !== 'string' || !token) throw new Error('The secure booking link is missing. Use Find my booking to request a new link.');
  sessionStorage.setItem(key(reference), token);
}
export function bookingAccess(reference) {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const token = hash.get('access');
  if (token) {
    rememberBookingAccess(reference, token);
    hash.delete('access');
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + (hash.size ? '#' + hash.toString() : ''));
  }
  return sessionStorage.getItem(key(reference));
}
export function forgetBookingAccess(reference) { sessionStorage.removeItem(key(reference)); }
