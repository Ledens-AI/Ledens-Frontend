import React from 'react';
import { Link } from 'react-router-dom';
import Footer from '../Footer.jsx';
import { useI18n, useT } from '../../i18n/I18nContext.jsx';
import { publishedProperties } from '../../data/inmuebles.js';
import { DEFAULT_SITE_URL, buildListingSeo } from '../../lib/seoMeta.js';
import Icon from './Icons.jsx';
import useSeo from './useSeo.js';
import '../../styles/inmuebles.css';

const SITE_URL = import.meta.env.VITE_PUBLIC_SITE_URL || DEFAULT_SITE_URL;
const TXT = {
  es: { kicker: 'Inmuebles', title: 'Inmuebles en venta', sub: 'Viviendas seleccionadas por Ledens en Málaga y la Costa del Sol.', see: 'Ver inmueble', beds: 'hab.', baths: 'baños', soon: 'Fotografías reales próximamente', renovated: 'Recién reformada' },
  en: { kicker: 'Properties', title: 'Properties for sale', sub: 'Homes selected by Ledens in Málaga and the Costa del Sol.', see: 'View property', beds: 'bed', baths: 'bath', soon: 'Real photographs coming soon', renovated: 'Newly renovated' },
};

export default function InmueblesPage() {
  const t = useT(TXT);
  const { lang, fmtMoney } = useI18n();
  useSeo(buildListingSeo(lang, SITE_URL));
  return (
    <>
      <main className="inm-page">
        <header className="inm-list-head">
          <span className="inm-kicker">{t.kicker}</span>
          <h1>{t.title}</h1>
          <p>{t.sub}</p>
        </header>
        <div className="inm-cards">
          {publishedProperties().map((p) => {
            const tx = p.text[lang];
            return (
              <Link key={p.slug} to={`/inmuebles/${p.slug}`} className="inm-card">
                <div className="inm-card-img">
                  {p.photos[0]
                    ? <img src={p.photos[0].src} alt={p.photos[0].alt?.[lang] || ''} loading="lazy" />
                    : <div className="inm-card-empty"><Icon name="photo" size={32} /><span>{t.soon}</span></div>}
                  <span className="inm-badge"><Icon name="spark" size={14} /> {t.renovated}</span>
                </div>
                <div className="inm-card-body">
                  <strong className="inm-card-price">{fmtMoney(p.price, { maximumFractionDigits: 0 })}</strong>
                  <h2>{tx.title}</h2>
                  <p><Icon name="pin" size={16} /> {p.address.street}, {p.address.locality}</p>
                  <ul><li>{p.areaM2} m²</li><li>{p.bedrooms} {t.beds}</li><li>{p.bathrooms} {t.baths}</li></ul>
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
