import React, { Suspense, lazy, useState } from 'react';
import { Routes, Route, useLocation, Navigate, useParams } from 'react-router-dom';
import Header from './components/Header.jsx';
import Hero from './components/Hero.jsx';
import Problema from './components/Problema.jsx';
import PromiseStrip from './components/PromiseStrip.jsx';
import Compromisos from './components/Compromisos.jsx';
import Proceso from './components/Proceso.jsx';
import Galeria from './components/Galeria.jsx';
import Testimonios from './components/Testimonios.jsx';
import Faq from './components/Faq.jsx';
import Cta from './components/Cta.jsx';
import Footer from './components/Footer.jsx';
import LeadModal from './components/LeadModal.jsx';
import ServicioPage from './components/ServicioPage.jsx';
import PrivacidadPage from './components/PrivacidadPage.jsx';
import TerminosPage from './components/TerminosPage.jsx';
import CookiesPage from './components/CookiesPage.jsx';
import CookieConsent from './components/CookieConsent.jsx';
import RequireAuth from './components/RequireAuth.jsx';
import RouteSeo from './components/RouteSeo.jsx';
import ScrollToHash from './components/ScrollToHash.jsx';

// Acceso y área privada: fuera del JavaScript inicial de la web pública.
const AuthPage = lazy(() => import('./components/AuthPage.jsx'));
const RegistroPage = lazy(() => import('./components/RegistroPage.jsx'));
const InvitacionPage = lazy(() => import('./components/InvitacionPage.jsx'));
const ContrasenaPage = lazy(() => import('./components/ContrasenaPage.jsx'));
const ObraCompartidaPage = lazy(() => import('./components/ObraCompartidaPage.jsx'));
const Plataforma = lazy(() => import('./components/plataforma/Plataforma.jsx'));
const diferida = (pagina) => <Suspense fallback={null}>{pagina}</Suspense>;

// Comercialización de inmuebles: se carga solo al entrar en /inmuebles (no pesa en la landing).
const InmueblesPage = lazy(() => import('./components/inmuebles/InmueblesPage.jsx'));
const InmueblePage = lazy(() => import('./components/inmuebles/InmueblePage.jsx'));

// Full-screen pages that bring their own logo/navigation instead of Header.
const NO_HEADER = ['/registro', '/plataforma', '/invitacion', '/contrasena', '/obra-compartida'];

/* A Ledens Tools label (QR): https://<app>/h/<token>. The token is opaque and
 * grants nothing — it only names the tool; /plataforma asks to log in first
 * (RequireAuth keeps the query) and the ficha then applies the user's own
 * permissions. Kept as its own short path so the QR stays easy to scan and
 * keeps working whatever changes inside /plataforma. */
function ToolLabel() {
  const { token } = useParams();
  const ok = /^[A-Za-z0-9_-]{8,40}$/.test(token || '');
  return <Navigate to={ok ? `/plataforma?herramienta=${encodeURIComponent(token)}` : '/plataforma'} replace />;
}

/* The full landing page */
function LandingPage({ onOpenLead }) {
  return (
    <>
      <Hero onOpenLead={onOpenLead} />
      <Problema />
      <PromiseStrip />
      <Compromisos />
      <Proceso />
      <Galeria />
      <Testimonios />
      <Faq />
      <Cta onOpenLead={onOpenLead} />
      <Footer />
      <a
        className="wa-float"
        href="https://wa.me/34655638219"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="WhatsApp"
      >
        <i className="ri-whatsapp-fill"></i>
      </a>
    </>
  );
}

export default function App() {
  const [leadOpen, setLeadOpen] = useState(false);
  const openLead  = () => setLeadOpen(true);
  const closeLead = () => setLeadOpen(false);
  const { pathname } = useLocation();

  // /sso-callback used to live here as a route excluded from Header — it's
  // gone (see CLAUDE.md "Frontend auth"): our own OAuth callbacks finish on
  // the backend, so the browser just lands on a normal page already logged
  // in, with no client-side callback step needed.
  return (
    <>
      <RouteSeo />
      {!NO_HEADER.includes(pathname) && !pathname.startsWith('/h/') && !/^\/inmuebles\/[^/]+/.test(pathname) && <Header />}
      <Routes>
        <Route path="/" element={<LandingPage onOpenLead={openLead} />} />
        <Route path="/auth" element={diferida(<AuthPage />)} />
        <Route path="/registro" element={diferida(<RegistroPage />)} />
        {/* Link of a client invitation: the token is in the #fragment */}
        <Route path="/invitacion" element={diferida(<InvitacionPage />)} />
        {/* Create or reset a password; the email's link carries the token in the #fragment */}
        <Route path="/contrasena" element={diferida(<ContrasenaPage />)} />
        {/* A link to share an obra («Compartir»): create an account or log in, then follow it read-only. */}
        <Route path="/obra-compartida" element={diferida(<ObraCompartidaPage />)} />
        <Route
          path="/plataforma"
          element={
            <RequireAuth>
              {diferida(<Plataforma onOpenLead={openLead} />)}
            </RequireAuth>
          }
        />
        {/* Ledens Tools QR label → its ficha in /plataforma */}
        <Route path="/h/:token" element={<ToolLabel />} />
        {/* Inmuebles en venta: listado y ficha (formulario de precualificación + visita) */}
        <Route path="/inmuebles" element={<Suspense fallback={null}><InmueblesPage /></Suspense>} />
        <Route path="/inmuebles/:slug" element={<Suspense fallback={null}><InmueblePage onOpenLead={openLead} /></Suspense>} />
        <Route path="/servicios/:slug" element={<ServicioPage onOpenLead={openLead} />} />
        <Route path="/privacidad" element={<PrivacidadPage />} />
        <Route path="/terminos" element={<TerminosPage />} />
        <Route path="/cookies" element={<CookiesPage />} />
        {/* Fallback: anything unknown → landing */}
        <Route path="*" element={<LandingPage onOpenLead={openLead} />} />
      </Routes>
      {leadOpen && <LeadModal onClose={closeLead} />}
      {/* Cookie consent modal — rendered on every page */}
      <CookieConsent />
      {/* After the routes, so the section it scrolls to is already on the page. */}
      <ScrollToHash />
    </>
  );
}
