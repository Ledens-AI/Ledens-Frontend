import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { I18nProvider } from './i18n/I18nContext.jsx';
import { initMetaPixel } from './lib/metaPixel.js';
import { captureLanding } from './lib/attribution.js';
import './styles/tokens.css';
import './styles/app.css';

initMetaPixel();
// Origen del tráfico (UTM, referrer), solo en memoria, para el formulario de /inmuebles.
captureLanding();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <I18nProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </I18nProvider>
    </BrowserRouter>
  </React.StrictMode>
);
