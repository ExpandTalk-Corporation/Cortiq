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

// If the root already contains SSG-rendered HTML, hydrate instead of overwriting.
if (root.innerHTML.trim() && root.innerHTML.trim() !== '<!--app-html-->') {
  hydrateRoot(root, <App />);
} else {
  createRoot(root).render(<App />);
}
