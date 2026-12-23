import React from 'react';
import { Link } from 'react-router-dom';
import Footer from '../Footer.jsx';
import { useI18n, useT } from '../../i18n/I18nContext.jsx';
import { useCatalog } from '../../lib/inmueblesApi.js';
import { DEFAULT_SITE_URL, buildListingSeo } from '../../lib/seoMeta.js';
import Icon from './Icons.jsx';
import { CONDITION, STATUS_BADGE, pick } from './labels.js';
import useSeo from '../../lib/useSeo.js';
import '../../styles/inmuebles.css';

const SITE_URL = import.meta.env.VITE_PUBLIC_SITE_URL || DEFAULT_SITE_URL;
const TXT = {
  es: { kicker: 'Inmuebles', title: 'Inmuebles en venta', sub: 'Viviendas seleccionadas por Ledens en Málaga y la Costa del Sol.', see: 'Ver inmueble', beds: 'hab.', baths: 'baños', soon: 'Fotografías reales próximamente', loading: 'Cargando inmuebles…', empty: 'Ahora mismo no hay inmuebles publicados.', error: 'No hemos podido cargar los inmuebles. Inténtalo de nuevo en unos minutos.', rent: '/mes' },
  en: { kicker: 'Properties', title: 'Properties for sale', sub: 'Homes selected by Ledens in Málaga and the Costa del Sol.', see: 'View property', beds: 'bed', baths: 'bath', soon: 'Real photographs coming soon', loading: 'Loading properties…', empty: 'There are no published properties right now.', error: 'We could not load the properties. Please try again in a few minutes.', rent: '/month' },
};

export default function InmueblesPage() {
  const t = useT(TXT);
  const { lang, fmtMoney } = useI18n();
  const { state, items } = useCatalog();
  useSeo(buildListingSeo(lang, SITE_URL));
  return (
    <>
      <main className="inm-page">
        <header className="inm-list-head">
          <span className="inm-kicker">{t.kicker}</span>
          <h1>{t.title}</h1>
          <p>{t.sub}</p>
        </header>
        {state === 'loading' && <p role="status">{t.loading}</p>}
        {state === 'error' && <p role="alert">{t.error}</p>}
        {state === 'ready' && items.length === 0 && <p>{t.empty}</p>}
        <div className="inm-cards">
          {items.map((p) => {
            const badge = STATUS_BADGE[lang][p.status] || (p.condition === 'recently_renovated' ? CONDITION[lang].recently_renovated : null);
            return (
              <Link key={p.slug} to={`/inmuebles/${p.slug}`} className="inm-card">
                <div className="inm-card-img">
                  {p.cover
                    ? <img src={p.cover.thumb || p.cover.src} alt={pick(p.cover.alt, lang)} width={p.cover.width} height={p.cover.height} loading="lazy" />
                    : <div className="inm-card-empty"><Icon name="photo" size={32} /><span>{t.soon}</span></div>}
                  {badge && <span className="inm-badge"><Icon name="spark" size={14} /> {badge}</span>}
                </div>
                <div className="inm-card-body">
                  {p.price != null && <strong className="inm-card-price">{fmtMoney(p.price, { maximumFractionDigits: 0 })}{p.operation === 'rent' ? t.rent : ''}</strong>}
                  <h2>{pick(p.title, lang)}</h2>
                  {p.location?.label && <p><Icon name="pin" size={16} /> {p.location.label}</p>}
                  <ul>
                    {p.areaM2 != null && <li>{p.areaM2} m²</li>}
                    {p.bedrooms != null && <li>{p.bedrooms} {t.beds}</li>}
                    {p.bathrooms != null && <li>{p.bathrooms} {t.baths}</li>}
                  </ul>
                  <span className="inm-card-cta">{t.see} <Icon name="arrow" size={16} /></span>
                </div>
              </Link>
            );
          })}
        </div>
      </main>
      <Footer />
    </>
  );
}
