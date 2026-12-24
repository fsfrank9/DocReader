import React from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App.jsx';
import 'katex/dist/katex.min.css';
import './styles.css';
import './sidebar.css';
import './editor.css';

// Pinching never enlarges the whole interface; in a PDF it zooms the pages (PdfReader).
// Ctrl / ⌘ with + and − still zooms in the browser.
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (event) => event.preventDefault());
window.addEventListener('wheel', (event) => { if (event.ctrlKey) event.preventDefault(); }, { passive: false });

createRoot(document.getElementById('root')).render(<App />);

registerSW({
  onOfflineReady() { window.dispatchEvent(new Event('leaf:offline-ready')); },
});
