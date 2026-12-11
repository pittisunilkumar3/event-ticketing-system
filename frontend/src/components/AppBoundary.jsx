import { Component } from 'react';

// A tab opened before a deploy keeps asking for script files that the new build
// no longer ships. One reload moves it to the new build; checkout and confirmation
// restore their state from session storage.
const STALE_BUILD = /dynamically imported module|module script failed|Unable to preload CSS|Load failed/i;
const RELOADED_AT = 'stale-build-reloaded-at';

export function isStaleBuildError(error) {
  return STALE_BUILD.test(String(error?.message || error));
}

export function reloadStaleBuild() {
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RELOADED_AT)) || 0;
  } catch {
    /* storage can be unavailable; the guard below still limits reloads per page */
  }
  // Offline, or already reloaded for this page: a second reload would loop.
  if (!navigator.onLine || Date.now() - last < 15000) return false;
  try {
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  } catch {
    /* the reload still helps */
  }
  window.location.reload();
  return true;
}

// Vite reports a failed dependency preload before the import itself rejects.
window.addEventListener('vite:preloadError', reloadStaleBuild);

/** Keeps one failed page from blanking the whole site. */
export default class AppBoundary extends Component {
  state = { error: null, updating: false };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    if (!isStaleBuildError(error) || !reloadStaleBuild()) return;
    this.setState({ updating: true });
    // A reload that never happens (for example a pending prompt) must not stay on "Updating".
    this.timer = setTimeout(() => this.setState({ updating: false }), 10000);
  }

  componentDidUpdate(prev) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentWillUnmount() {
    clearTimeout(this.timer);
  }

  render() {
    const { error, updating } = this.state;
    if (updating) return <main className="site-opening" role="status">Updating page…</main>;
    if (!error) return this.props.children;
    const afterPayment = window.location.pathname.includes('/confirmation/');
    return (
      <main className="site-opening" role="alert">
        <p><strong>This page ran into an error.</strong></p>
        <p>{afterPayment ? 'Your payment is safe. Reload the page to see your tickets.' : 'Reloading the page fixes this in most cases.'}</p>
        <button onClick={() => window.location.reload()}>Reload page</button>
      </main>
    );
  }
}
