import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
// Fonts are bundled and served by the platform itself: no requests to Google Fonts
// (visitor IP addresses are not shared with a third party; works offline and under strict CSP).
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/dm-mono/400.css';
import '@fontsource/dm-mono/500.css';
import './style.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
