import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import './index.css';
import './App.css';
import App from './App.jsx';
import { AuthProvider } from './context/AuthContext';
import { DataProvider } from './context/DataContext';
import { MessageBoxProvider } from './context/MessageBoxContext';

// registerType is 'autoUpdate', so a new service worker activates immediately.
// Checking on focus/visibility makes a fresh deploy land as soon as the user
// returns to the app instead of waiting for the browser's own update cycle.
registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return;
    const checkForUpdate = () => {
      registration.update().catch(() => { });
    };
    window.addEventListener('focus', checkForUpdate);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
    setInterval(checkForUpdate, 60 * 60 * 1000);
  },
});

createRoot(document.getElementById('root')).render(
  <AuthProvider>
    <DataProvider>
      <MessageBoxProvider>
        <App />
      </MessageBoxProvider>
    </DataProvider>
  </AuthProvider>,
);
