import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Footer from '../Footer.jsx';
import { useI18n, useT } from '../../i18n/I18nContext.jsx';
import { featureLabels, findProperty } from '../../data/inmuebles.js';
import { DEFAULT_SITE_URL, buildPropertySeo } from '../../lib/seoMeta.js';
import Gallery from './Gallery.jsx';
import Icon from './Icons.jsx';
import VisitFlow from './VisitFlow.jsx';
import useSeo from './useSeo.js';
import '../../styles/inmuebles.css';

const SITE_URL = import.meta.env.VITE_PUBLIC_SITE_URL || DEFAULT_SITE_URL;

const TXT = {
  es: {
    crumbHome: 'Inicio', crumbList: 'Inmuebles', renovated: 'Recién reformada', price: 'Precio', cta: 'Concertar visita', ctaSub: 'Visitas de 30 minutos · gratis y sin compromiso',
    area: 'Superficie', beds: 'Habitaciones', baths: 'Baños', about: 'Sobre la vivienda', equipment: 'Características y equipamiento',
    location: 'Ubicación', locationText: 'Mijas, Málaga · Costa del Sol', locationNote: 'Ubicación aproximada. Te confirmamos la dirección exacta al concertar la visita.', map: 'Ver la zona en el mapa',
    whoTitle: 'Presenta Ledens', who: 'Proptech malagueña que identifica buenas oportunidades de inversión inmobiliaria y ejecuta reformas con presupuesto cerrado y plazos por contrato.',
    trust: ['Presupuesto cerrado', 'Plazos por contrato', 'Un único interlocutor'],
    reformTitle: '¿Quieres reformar tu vivienda?', reformText: 'Cuéntanos tu proyecto y te preparamos un presupuesto cerrado.', reformCta: 'Pide tu presupuesto de reforma',
    notFoundTitle: 'Este inmueble no está disponible', notFoundText: 'Puede que ya no esté en venta o que el enlace no sea correcto.', seeAll: 'Ver todos los inmuebles',
    legal: 'La información es orientativa y no tiene carácter contractual.',
  },
  en: {
    crumbHome: 'Home', crumbList: 'Properties', renovated: 'Newly renovated', price: 'Price', cta: 'Book a viewing', ctaSub: '30-minute viewings · free, no obligation',
    area: 'Floor area', beds: 'Bedrooms', baths: 'Bathrooms', about: 'About the property', equipment: 'Features and equipment',
    location: 'Location', locationText: 'Mijas, Málaga · Costa del Sol', locationNote: 'Approximate location. We confirm the exact address when you book a viewing.', map: 'See the area on the map',
    whoTitle: 'Presented by Ledens', who: 'Málaga-based proptech that spots good property investment opportunities and carries out renovations with fixed-price quotes and deadlines by contract.',
    trust: ['Fixed-price quote', 'Deadlines by contract', 'A single point of contact'],
    reformTitle: 'Thinking of renovating your home?', reformText: 'Tell us about your project and we will prepare a fixed-price quote.', reformCta: 'Get your renovation quote',
    notFoundTitle: 'This property is not available', notFoundText: 'It may no longer be for sale, or the link may be wrong.', seeAll: 'See all properties',
    legal: 'The information is indicative and has no contractual value.',
  },
};

export default function InmueblePage({ onOpenLead }) {
  const { slug } = useParams();
  const property = findProperty(slug);
  const t = useT(TXT);
  const { lang, fmtMoney, fmtNumber } = useI18n();
  const seo = property ? buildPropertySeo(property, lang, SITE_URL) : null;
  useSeo(seo);
  const [barVisible, setBarVisible] = useState(true);

  // La barra fija de móvil se oculta cuando el formulario ya está a la vista.
  useEffect(() => {
    const el = document.getElementById('visita');
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => setBarVisible(!e.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, [property]);

  if (!property) {
    return (
      <>
        <main className="inm-page inm-notfound">
          <h1>{t.notFoundTitle}</h1>
          <p>{t.notFoundText}</p>
          <Link className="btn btn-md btn-blue" to="/inmuebles">{t.seeAll}</Link>
        </main>
        <Footer />
      </>
    );
  }

  const tx = property.text[lang];
  const price = fmtMoney(property.price, { maximumFractionDigits: 0 });
  const scrollToVisit = () => document.getElementById('visita')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${property.address.street}, ${property.address.locality}, ${property.address.province}`)}`;

  return (
    <>
      <main className="inm-page">
        <nav className="inm-crumbs" aria-label="breadcrumb">
          <Link to="/">{t.crumbHome}</Link><span>/</span><Link to="/inmuebles">{t.crumbList}</Link><span>/</span><span aria-current="page">Mijas</span>
        </nav>

        <div className="inm-layout">
          <div className="inm-main">
            <Gallery photos={property.photos} lang={lang} />

            <header className="inm-title">
              <span className="inm-badge"><Icon name="spark" size={16} /> {t.renovated}</span>
              <h1>{tx.title}</h1>
              <p className="inm-place"><Icon name="pin" size={18} /> {property.address.street}, {property.address.locality} ({property.address.province})</p>
            </header>

            <ul className="inm-facts" aria-label={tx.headline}>
              <li><Icon name="area" /><strong>{fmtNumber(property.areaM2)} m²</strong><span>{t.area}</span></li>
              <li><Icon name="bed" /><strong>{property.bedrooms}</strong><span>{t.beds}</span></li>
              <li><Icon name="bath" /><strong>{property.bathrooms}</strong><span>{t.baths}</span></li>
            </ul>

            <section className="inm-section" aria-labelledby="about-t">
              <h2 id="about-t">{t.about}</h2>
              {tx.description.map((p) => <p key={p}>{p}</p>)}
            </section>

            <section className="inm-section" aria-labelledby="eq-t">
              <h2 id="eq-t">{t.equipment}</h2>
              <ul className="inm-features">
                {property.features.map((f) => (
                  <li key={f}><span className="inm-feature-icon"><Icon name={f} /></span>{featureLabels[lang][f]}</li>
                ))}
              </ul>
            </section>

            <section className="inm-section" aria-labelledby="loc-t">
              <h2 id="loc-t">{t.location}</h2>
              <div className="inm-location">
                <Icon name="pin" size={26} />
                <div>
                  <strong>{t.locationText}</strong>
                  <p>{t.locationNote}</p>
                  <a href={mapUrl} target="_blank" rel="noopener noreferrer">{t.map} <Icon name="external" size={14} /></a>
                </div>
              </div>
            </section>
          </div>

          <aside className="inm-aside" aria-label={t.price}>
            <div className="inm-pricecard">
              <span className="inm-price-label">{t.price}</span>
              <strong className="inm-price">{price}</strong>
              <button type="button" className="btn btn-lg btn-pink" onClick={scrollToVisit}>{t.cta} <Icon name="calendar" size={18} /></button>
              <small>{t.ctaSub}</small>
            </div>
          </aside>
        </div>

        <VisitFlow property={property} />

        <section className="inm-who" aria-labelledby="who-t">
          <div>
            <h2 id="who-t">{t.whoTitle}</h2>
            <p>{t.who}</p>
            <ul>{t.trust.map((x) => <li key={x}><Icon name="check" size={16} /> {x}</li>)}</ul>
          </div>
          <div className="inm-reform">
            <Icon name="wrench" size={28} />
            <h3>{t.reformTitle}</h3>
            <p>{t.reformText}</p>
            <button type="button" className="btn btn-md btn-outline" onClick={onOpenLead}>{t.reformCta}</button>
          </div>
        </section>
        <p className="inm-disclaimer">{t.legal}</p>
      </main>

      <div className={`inm-sticky${barVisible ? '' : ' hidden'}`}>
        <div><span>{t.price}</span><strong>{price}</strong></div>
        <button type="button" className="btn btn-md btn-pink" onClick={scrollToVisit}>{t.cta}</button>
      </div>
      <Footer />
    </>
  );
}
