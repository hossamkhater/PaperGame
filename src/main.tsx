import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import '@fontsource/cairo/400.css';
import '@fontsource/cairo/700.css';
import '@fontsource/cairo/900.css';
import './index.css';
import App from './App';
import { notifySwUpdateReady } from './core/utils/pwaUpdate';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let hadController = navigator.serviceWorker.controller !== null;
  let initialCheckDone = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    notifySwUpdateReady();
  });

  registerSW({
    immediate: true,
    onNeedReload: () => {
      notifySwUpdateReady();
    },
    onRegisteredSW: (_swUrl, registration) => {
      if (!registration || initialCheckDone) return;
      initialCheckDone = true;
      if (navigator.onLine) {
        void registration.update().catch(() => {});
      }
    },
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
