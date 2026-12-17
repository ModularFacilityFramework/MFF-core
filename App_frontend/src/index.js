import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import './core/styles/theme.css';
import './core/styles/shared.css';
import { applySavedMode } from './core/theme';
import App from './core/App.js';
import { getConfig } from './core/config/appConfig';

applySavedMode();

// Load runtime config from backend and inject into window for runtime access
(async () => {
  try {
    const config = await getConfig();
    // Store config in window object for runtime access
    window._runtimeConfig = config;
  } catch (err) {
    console.error('✗ Failed to load runtime config:', err);
    window._runtimeConfig = {};
  }

  const root = ReactDOM.createRoot(document.getElementById('root'));
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
})();
