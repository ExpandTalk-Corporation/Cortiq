import { useEffect } from 'react';
import { toast } from 'sonner';
import { entryBundle, isNewBuild } from '@/lib/buildVersion';

// One cheap same-origin GET per tab at most every 10 minutes (and when the tab comes back into view):
// the web host rate-limits tight polling.
const CHECK_INTERVAL_MS = 10 * 60 * 1000;

/** Shows a persistent "New version" toast with a reload button once a newer build is deployed. */
export function useNewVersionNotice(): void {
  useEffect(() => {
    const current = entryBundle(
      Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]')).map(s => s.src).join(' '),
    );
    if (!current) return; // dev server or an unexpected build layout: never nag

    let lastCheck = Date.now();
    let notified = false;

    async function check() {
      if (notified) return;
      lastCheck = Date.now();
      try {
        const res = await fetch('/', { cache: 'no-store', credentials: 'omit' });
        if (!res.ok) return;
        if (!isNewBuild(current, entryBundle(await res.text()))) return;
        notified = true;
        toast('A new version of CortIQ is available', {
          description: 'Reload to get the latest changes.',
          duration: Infinity,
          action: { label: 'Reload', onClick: () => window.location.reload() },
        });
      } catch {
        // offline or blocked: try again next round
      }
    }

    const timer = window.setInterval(check, CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck >= CHECK_INTERVAL_MS) void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}
