import React from 'react';
// Antes que App: es el orden que tenían las hojas externas en index.html.
import './styles/fonts.css';
import './styles/iconos.css';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { I18nProvider } from './i18n/I18nContext.jsx';
import { initMetaPixel } from './lib/metaPixel.js';
import { captureLanding } from './lib/attribution.js';
import './styles/tokens.css';
import './styles/app.css';

// Las páginas privadas se cargan aparte: si tras un despliegue su fichero ya no existe (pestaña
// abierta desde antes), se recarga una vez para recibir la versión nueva.
window.addEventListener('vite:preloadError', (e) => {
  const clave = 'ledens.recarga';
  if (Date.now() - Number(sessionStorage.getItem(clave) || 0) < 60_000) return;
  sessionStorage.setItem(clave, String(Date.now()));
  e.preventDefault();
  window.location.reload();
});

initMetaPixel();
// Origen del tráfico (UTM, referrer), solo en memoria, para el formulario de /inmuebles.
captureLanding();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <I18nProvider>
      <AuthProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </AuthProvider>
    </I18nProvider>
  </React.StrictMode>
);
