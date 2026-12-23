import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import './index.css';
import { App } from './App';
import { QuickOverlay } from './components/QuickOverlay';

const isQuickOverlay = new URLSearchParams(window.location.search).get('mode') === 'quick-overlay';
if (isQuickOverlay) {
  document.documentElement.classList.add('morpho-overlay-mode');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isQuickOverlay ? <QuickOverlay /> : <App />}
  </StrictMode>
);
