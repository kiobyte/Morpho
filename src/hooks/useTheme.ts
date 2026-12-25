import { useEffect, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'morpho-theme-v5';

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
    // The desktop window takes this for the strip that shows while it is being made larger
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#050506' : '#eceef2');
  }, [theme]);

  // The quick-convert window follows the main one
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setThemeState(read());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  /** With a place in the window, the other theme spreads from there. */
  const setTheme = (next: ThemeMode, from?: { x: number; y: number }) => {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (from && next !== theme && !calm && document.startViewTransition) {
      const reach = Math.hypot(Math.max(from.x, window.innerWidth - from.x), Math.max(from.y, window.innerHeight - from.y));
      const change = document.startViewTransition(() => flushSync(() => setThemeState(next)));
      change.ready
        .then(() =>
          document.documentElement.animate(
            { clipPath: [`circle(0px at ${from.x}px ${from.y}px)`, `circle(${reach}px at ${from.x}px ${from.y}px)`] },
            { duration: 620, easing: 'cubic-bezier(0.65, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' }
          )
        )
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
