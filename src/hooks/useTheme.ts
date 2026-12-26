import { useEffect, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'mutabo-theme-v5';

function read(): ThemeMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Storage is blocked: follow the system
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useTheme() {
  const [theme, setThemeState] = useState<ThemeMode>(read);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  // The quick-convert window follows the main one
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setThemeState(read());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  /** With a place in the window, the dark theme spreads from there, and later draws back into it. */
  const setTheme = (next: ThemeMode, from?: { x: number; y: number }) => {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (from && next !== theme && !calm && document.startViewTransition) {
      const reach = Math.hypot(Math.max(from.x, window.innerWidth - from.x), Math.max(from.y, window.innerHeight - from.y));
      const root = document.documentElement;
      const spreads = next === 'dark';
      root.classList.toggle('dark-on-top', !spreads);
      const change = document.startViewTransition(() => flushSync(() => setThemeState(next)));
      change.ready
        .then(async () => {
          const circle = root.animate(
            { clipPath: [`circle(0px at ${from.x}px ${from.y}px)`, `circle(${reach}px at ${from.x}px ${from.y}px)`] },
            {
              duration: 620,
              easing: 'cubic-bezier(0.65, 0, 0.2, 1)',
              direction: spreads ? 'normal' : 'reverse', // the same movement, backwards
              fill: 'both',
              pseudoElement: spreads ? '::view-transition-new(root)' : '::view-transition-old(root)',
            }
          );
          await change.finished;
          circle.cancel(); // or it would hold the next change in its last state
        })
        .catch(() => {}); // the theme has changed all the same
    } else {
      setThemeState(next);
    }
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Not remembered, but still used
    }
  };

  return { theme, setTheme };
}
