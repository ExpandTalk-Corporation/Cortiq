import { createRoot, hydrateRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// A tab opened before a release asks for page files that no longer exist. Reload once to get the new version; a page
// that was itself just reloaded is left alone, so this can never loop.
window.addEventListener('vite:preloadError', () => {
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (navigator.onLine && nav?.type !== 'reload') window.location.reload();
});

const root = document.getElementById('root')!;

// Hydrate only when the HTML in the root was prerendered for this address (scripts/prerender.mjs writes data-path; '*' is
// the 404 page). Sign-in, the dashboard and other client-only routes are served the home page's HTML: hydrating that
// would fail (React #418/#423), so it is replaced instead.
const prerenderedFor = root.dataset.path;
const here = window.location.pathname.replace(/\/*$/, '/');
if (prerenderedFor === '*' || prerenderedFor === here) {
  hydrateRoot(root, <App />);
} else {
  createRoot(root).render(<App />);
}
