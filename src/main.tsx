import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anybody/standard.css';
import '@fontsource-variable/noto-sans-sc/index.css';
import '@fontsource/jetbrains-mono/400.css';
import './index.css';
import { App } from './App';
import { QuickOverlay } from './overlay/QuickOverlay';
import { ErrorBoundary } from './ui/ErrorBoundary';

const overlay = new URLSearchParams(window.location.search).get('mode') === 'quick-overlay';
document.documentElement.classList.toggle('overlay', overlay);

createRoot(document.getElementById('root')!).render(<StrictMode>{overlay ? <QuickOverlay /> : <ErrorBoundary><App /></ErrorBoundary>}</StrictMode>);
