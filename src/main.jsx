import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import { startPwaInstallCapture } from '@shared/utils/pwaInstallCapture.js';
import { isMobileWorkerOrStandalone, startPwaAutoReload } from '@shared/utils/pwaAutoReload.js';
import App from './App.jsx';
import './index.css';


startPwaInstallCapture();

const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    // admin di browser menunggu semua tab ditutup, supaya tidak reload mendadak
    if (isMobileWorkerOrStandalone()) updateSW(true);
  },
});

startPwaAutoReload();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);
