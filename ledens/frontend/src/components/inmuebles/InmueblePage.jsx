import React, { useEffect } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import Header from '../Header.jsx';
import Footer from '../Footer.jsx';
import { useI18n, useT } from '../../i18n/I18nContext.jsx';
import { useProperty } from '../../lib/inmueblesApi.js';
import { captureForProperty } from '../../lib/attribution.js';
import PropertyView from './PropertyView.jsx';
import useSeo from '../../lib/useSeo.js';
import '../../styles/inmuebles.css';

const TXT = {
  es: {
    loading: 'Cargando inmueble…', notFoundTitle: 'Este inmueble no está disponible', notFoundText: 'Puede que ya no esté en venta o que el enlace no sea correcto.', seeAll: 'Ver todos los inmuebles',
    errorTitle: 'No hemos podido cargar el inmueble', errorText: 'Inténtalo de nuevo en unos minutos.', retry: 'Reintentar',
  },
  en: {
    loading: 'Loading property…', notFoundTitle: 'This property is not available', notFoundText: 'It may no longer be for sale, or the link may be wrong.', seeAll: 'See all properties',
    errorTitle: 'We could not load this property', errorText: 'Please try again in a few minutes.', retry: 'Try again',
  },
};

// Metadatos del <head> de la ficha: los calcula el backend (idioma incluido) con los datos
// guardados, así que cambian al editar sin desplegar la web.
function Seo({ property }) {
  const { lang } = useI18n();
  useSeo(property?.seo?.[lang] || null);
  return null;
}

export default function InmueblePage({ onOpenLead }) {
  const { slug } = useParams();
  const t = useT(TXT);
  const st = useProperty(slug);
  // La atribución (utm_*, procedencia) es de ESTA ficha: se captura al entrar, antes de cualquier registro o inicio de sesión.
  useEffect(() => { captureForProperty(slug); }, [slug]);

  if (st.state === 'redirect') return <Navigate to={`/inmuebles/${st.redirectTo}${window.location.search}${window.location.hash}`} replace />;
  if (st.state === 'ready') {
    return (
      <>
        <Seo property={st.property} />
        <PropertyView property={st.property} onOpenLead={onOpenLead} />
      </>
    );
  }
  return (
    <>
      <Header />
      <main className="inm-page inm-notfound" aria-busy={st.state === 'loading'}>
        {st.state === 'loading' && <p role="status">{t.loading}</p>}
        {st.state === 'notfound' && (<><h1>{t.notFoundTitle}</h1><p>{t.notFoundText}</p><Link className="btn btn-md btn-blue" to="/inmuebles">{t.seeAll}</Link></>)}
        {st.state === 'error' && (<><h1>{t.errorTitle}</h1><p>{t.errorText}</p><button type="button" className="btn btn-md btn-blue" onClick={() => window.location.reload()}>{t.retry}</button></>)}
      </main>
      <Footer />
    </>
  );
}
