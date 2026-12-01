import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Unsubscribe } from './Unsubscribe';
import { PayPage } from './PaymentsPanel';
import { initSpatial } from './spatial';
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

const optOut = /^\/u\/([A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{14})\/?$/.exec(window.location.pathname);
const pay = /^\/pay\/([A-Za-z0-9]{10,16})\/?$/.exec(window.location.pathname);
initSpatial();
createRoot(document.getElementById('root')!).render(<React.StrictMode>{optOut ? <Unsubscribe token={optOut[1]} /> : pay ? <PayPage code={pay[1]} /> : <App />}</React.StrictMode>);
