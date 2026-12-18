import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n, useT } from '../../i18n/I18nContext.jsx';
import Gallery from './Gallery.jsx';
import Icon from './Icons.jsx';
import VisitFlow from './VisitFlow.jsx';
import { CONDITION, DOC_TYPE, FURNISHED, STATUS_BADGE, TYPE, pick } from './labels.js';

const TXT = {
  es: {
    crumbHome: 'Inicio', crumbList: 'Inmuebles', price: 'Precio', rent: '/mes', cta: 'Concertar visita', ctaSub: (m) => `Visitas de ${m} minutos · gratis y sin compromiso`, ctaOff: 'Pide información sin compromiso',
    area: 'Superficie', beds: 'Habitaciones', baths: 'Baños', about: 'Sobre el inmueble', equipment: 'Características y equipamiento', details: 'Datos del inmueble',
    location: 'Ubicación', locationNote: 'Ubicación aproximada. Te confirmamos la dirección exacta al concertar la visita.', map: 'Ver la zona en el mapa',
    energy: 'Certificado energético', energyRating: 'Consumo', emissionsRating: 'Emisiones', energyInProcess: 'Certificado energético en trámite.', energyExempt: 'Inmueble exento de certificado energético.', expired: 'caducado',
    expenses: 'Gastos', ibi: 'IBI (anual)', community: 'Comunidad (mensual)', waste: 'Basuras (anual)', pendingAssessments: 'Derramas pendientes', yes: 'Sí', no: 'No', extra: 'Otros gastos', garageIn: 'Garaje incluido en el precio', storageIn: 'Trastero incluido en el precio', parkingSpaces: 'Plazas de aparcamiento',
    documents: 'Documentación', open: 'Abrir', deposit: 'Fianza', months: (n) => `${n} ${n === 1 ? 'mes' : 'meses'}`, was: 'Antes',
    built: 'Superficie construida', usable: 'Superficie útil', terrace: 'Terraza', plot: 'Parcela', toilets: 'Aseos', floor: 'Planta', year: 'Año de construcción', renovated: 'Reformado en', condition: 'Estado', furnished: 'Mobiliario', orientation: 'Orientación', exterior: 'Exterior', kitchen: 'Cocina equipada', accessible: 'Accesible',
    whoTitle: 'Presenta Ledens', who: 'Proptech malagueña que identifica buenas oportunidades de inversión inmobiliaria y ejecuta reformas con presupuesto cerrado y plazos por contrato.',
    trust: ['Presupuesto cerrado', 'Plazos por contrato', 'Un único interlocutor'],
    reformTitle: '¿Quieres reformar tu vivienda?', reformText: 'Cuéntanos tu proyecto y te preparamos un presupuesto cerrado.', reformCta: 'Pide tu presupuesto de reforma',
    legal: 'La información es orientativa y no tiene carácter contractual.', previewBanner: 'Vista previa — así se verá en la web. No es público.',
    visitInstructions: 'Instrucciones para la visita',
  },
  en: {
    crumbHome: 'Home', crumbList: 'Properties', price: 'Price', rent: '/month', cta: 'Book a viewing', ctaSub: (m) => `${m}-minute viewings · free, no obligation`, ctaOff: 'Request information, no obligation',
    area: 'Floor area', beds: 'Bedrooms', baths: 'Bathrooms', about: 'About the property', equipment: 'Features and equipment', details: 'Property details',
    location: 'Location', locationNote: 'Approximate location. We confirm the exact address when you book a viewing.', map: 'See the area on the map',
    energy: 'Energy certificate', energyRating: 'Consumption', emissionsRating: 'Emissions', energyInProcess: 'Energy certificate in progress.', energyExempt: 'Property exempt from an energy certificate.', expired: 'expired',
    expenses: 'Costs', ibi: 'Property tax (yearly)', community: 'Community fees (monthly)', waste: 'Waste fee (yearly)', pendingAssessments: 'Pending assessments', yes: 'Yes', no: 'No', extra: 'Other costs', garageIn: 'Garage included in the price', storageIn: 'Storage room included in the price', parkingSpaces: 'Parking spaces',
    documents: 'Documents', open: 'Open', deposit: 'Deposit', months: (n) => `${n} ${n === 1 ? 'month' : 'months'}`, was: 'Was',
    built: 'Built area', usable: 'Usable area', terrace: 'Terrace', plot: 'Plot', toilets: 'Toilets', floor: 'Floor', year: 'Year built', renovated: 'Renovated in', condition: 'Condition', furnished: 'Furnishing', orientation: 'Orientation', exterior: 'Exterior', kitchen: 'Fitted kitchen', accessible: 'Accessible',
    whoTitle: 'Presented by Ledens', who: 'Málaga-based proptech that spots good property investment opportunities and carries out renovations with fixed-price quotes and deadlines by contract.',
    trust: ['Fixed-price quote', 'Deadlines by contract', 'A single point of contact'],
    reformTitle: 'Thinking of renovating your home?', reformText: 'Tell us about your project and we will prepare a fixed-price quote.', reformCta: 'Get your renovation quote',
    legal: 'The information is indicative and has no contractual value.', previewBanner: 'Preview — this is how it will look on the website. It is not public.',
    visitInstructions: 'Viewing instructions',
  },
};

const has = (v) => v !== null && v !== undefined && v !== '';

/**
 * Ficha pública de un inmueble. Presentacional: la usan la web (con datos de
 * /api/inmuebles/catalogo/:slug) y la vista previa del panel (con datos de la ficha
 * guardada, `preview`: el formulario de visita no envía nada). Todos los datos son
 * opcionales: lo que no consta no se muestra, nunca se rellena.
 */
export default function PropertyView({ property: p, onOpenLead, preview = false }) {
  const t = useT(TXT);
  const { lang, fmtMoney, fmtNumber } = useI18n();
  const [barVisible, setBarVisible] = useState(true);

  useEffect(() => {
    const el = document.getElementById('visita');
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => setBarVisible(!e.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, [p.slug]);

  const money = (n) => fmtMoney(n, { maximumFractionDigits: 0 });
  const priceText = has(p.price) ? `${money(p.price)}${p.operation === 'rent' ? t.rent : ''}` : null;
  const scrollToVisit = () => document.getElementById('visita')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const loc = p.location || {};
  const title = pick(p.title, lang);
  const badge = STATUS_BADGE[lang][p.status] || (p.condition === 'recently_renovated' ? CONDITION[lang].recently_renovated : null);
  const paragraphs = p.description?.[lang]?.length ? p.description[lang] : p.description?.es || [];
  const mapQuery = [loc.street && `${loc.street}${loc.streetNumber ? ` ${loc.streetNumber}` : ''}`, loc.municipality, loc.province].filter(Boolean).join(', ');
  const mapUrl = mapQuery ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}` : null;
  const facts = [
    has(p.areaM2) && { icon: 'area', value: `${fmtNumber(p.areaM2)} m²`, label: t.area },
    has(p.bedrooms) && { icon: 'bed', value: p.bedrooms, label: t.beds },
    has(p.bathrooms) && { icon: 'bath', value: p.bathrooms, label: t.baths },
  ].filter(Boolean);
  const details = [
    [t.built, has(p.builtAreaM2) && `${fmtNumber(p.builtAreaM2)} m²`],
    [t.usable, has(p.usableAreaM2) && `${fmtNumber(p.usableAreaM2)} m²`],
    [t.terrace, has(p.terraceAreaM2) && `${fmtNumber(p.terraceAreaM2)} m²`],
    [t.plot, has(p.plotAreaM2) && `${fmtNumber(p.plotAreaM2)} m²`],
    [t.toilets, has(p.toilets) && p.toilets],
    [t.floor, has(p.floorLevel) && p.floorLevel],
    [t.year, has(p.yearBuilt) && p.yearBuilt],
    [t.renovated, has(p.yearRenovated) && p.yearRenovated],
    [t.condition, p.condition && CONDITION[lang][p.condition]],
    [t.furnished, p.furnished && FURNISHED[lang][p.furnished]],
    [t.orientation, p.orientation?.length ? p.orientation.join(', ') : null],
    [t.exterior, p.exterior === true ? t.yes : p.exterior === false ? t.no : null],
    [t.kitchen, p.equippedKitchen === true ? t.yes : p.equippedKitchen === false ? t.no : null],
    [t.accessible, p.accessible === true ? t.yes : p.accessible === false ? t.no : null],
    [t.deposit, has(p.depositMonths) && t.months(p.depositMonths)],
  ].filter(([, v]) => v !== false && v !== null && v !== undefined);
  const e = p.energy;
  const x = p.expenses;
  const expenseRows = x ? [
    [t.ibi, has(x.ibiAnnual) && money(x.ibiAnnual)],
    [t.community, has(x.communityFeeMonthly) && money(x.communityFeeMonthly)],
    [t.waste, has(x.wasteFeeAnnual) && money(x.wasteFeeAnnual)],
    [t.pendingAssessments, x.pendingAssessments === true ? `${t.yes}${has(x.pendingAssessmentsAmount) ? ` · ${money(x.pendingAssessmentsAmount)}` : ''}` : x.pendingAssessments === false ? t.no : null],
    [t.extra, has(x.additionalExpenses) && money(x.additionalExpenses)],
    [t.parkingSpaces, has(x.parkingSpaces) && x.parkingSpaces],
    [t.garageIn, x.garageIncludedInPrice === true ? t.yes : x.garageIncludedInPrice === false ? t.no : null],
    [t.storageIn, x.storageIncludedInPrice === true ? t.yes : x.storageIncludedInPrice === false ? t.no : null],
  ].filter(([, v]) => v !== false && v !== null && v !== undefined) : [];
  const docs = p.documents || [];
  const bookingOn = p.booking?.enabled !== false;

  return (
    <>
      <main className="inm-page">
        {preview && <div className="inm-preview-banner" role="note">{t.previewBanner}</div>}
        <nav className="inm-crumbs" aria-label="breadcrumb">
          {preview ? <span>{t.crumbHome}</span> : <Link to="/">{t.crumbHome}</Link>}<span>/</span>
          {preview ? <span>{t.crumbList}</span> : <Link to="/inmuebles">{t.crumbList}</Link>}<span>/</span>
          <span aria-current="page">{loc.municipality || title}</span>
        </nav>

        <div className="inm-layout">
          <div className="inm-main">
            <Gallery photos={p.photos || []} lang={lang} />

            <header className="inm-title">
              {badge && <span className="inm-badge"><Icon name="spark" size={16} /> {badge}</span>}
              <h1>{title}</h1>
              {loc.label && <p className="inm-place"><Icon name="pin" size={18} /> {loc.label}</p>}
            </header>

            {facts.length > 0 && (
              <ul className="inm-facts" aria-label={title}>
                {facts.map((f) => <li key={f.icon}><Icon name={f.icon} /><strong>{f.value}</strong><span>{f.label}</span></li>)}
              </ul>
            )}

            {paragraphs.length > 0 && (
              <section className="inm-section" aria-labelledby="about-t">
                <h2 id="about-t">{t.about}</h2>
                {paragraphs.map((para, i) => <p key={i}>{para}</p>)}
              </section>
            )}

            {details.length > 0 && (
              <section className="inm-section" aria-labelledby="det-t">
                <h2 id="det-t">{t.details}</h2>
                <dl className="inm-details">{details.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
              </section>
            )}

            {p.features?.length > 0 && (
              <section className="inm-section" aria-labelledby="eq-t">
                <h2 id="eq-t">{t.equipment}</h2>
                <ul className="inm-features">
                  {p.features.map((f) => (
                    <li key={f.key}><span className="inm-feature-icon"><Icon name={f.icon || 'check'} /></span>{pick(f.label, lang)}</li>
                  ))}
                </ul>
              </section>
            )}

            {e && (
              <section className="inm-section" aria-labelledby="en-t">
                <h2 id="en-t">{t.energy}</h2>
                {e.status === 'certificate' ? (
                  <dl className="inm-details">
                    {e.rating && <div><dt>{t.energyRating}</dt><dd><span className={`inm-energy r-${e.rating}`}>{e.rating}</span>{has(e.consumption) && ` ${fmtNumber(e.consumption)} kWh/m²·año`}</dd></div>}
                    {e.emissionsRating && <div><dt>{t.emissionsRating}</dt><dd><span className={`inm-energy r-${e.emissionsRating}`}>{e.emissionsRating}</span>{has(e.emissions) && ` ${fmtNumber(e.emissions)} kg CO₂/m²·año`}</dd></div>}
                    {e.expired && <div><dt /><dd>{t.expired}</dd></div>}
                  </dl>
                ) : <p>{e.status === 'exempt' ? (e.exemptReason || t.energyExempt) : t.energyInProcess}</p>}
              </section>
            )}

            {expenseRows.length > 0 && (
              <section className="inm-section" aria-labelledby="ex-t">
                <h2 id="ex-t">{t.expenses}</h2>
                <dl className="inm-details">{expenseRows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
                {pick(x.notes, lang) && <p>{pick(x.notes, lang)}</p>}
              </section>
            )}

            {docs.length > 0 && (
              <section className="inm-section" aria-labelledby="doc-t">
                <h2 id="doc-t">{t.documents}</h2>
                <ul className="inm-docs">
                  {docs.map((d) => (
                    <li key={d.id}>
                      <a href={d.url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={16} /> {pick(d.title, lang)}</a>
                      <small>{DOC_TYPE[lang][d.type] || ''}</small>
                      {pick(d.description, lang) && <p>{pick(d.description, lang)}</p>}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {loc.label && (
              <section className="inm-section" aria-labelledby="loc-t">
                <h2 id="loc-t">{t.location}</h2>
                <div className="inm-location">
                  <Icon name="pin" size={26} />
                  <div>
                    <strong>{loc.label}</strong>
                    {loc.precision !== 'full' && <p>{t.locationNote}</p>}
                    {mapUrl && <a href={mapUrl} target="_blank" rel="noopener noreferrer">{t.map} <Icon name="external" size={14} /></a>}
                  </div>
                </div>
              </section>
            )}
          </div>

          <aside className="inm-aside" aria-label={t.price}>
            <div className="inm-pricecard">
              {priceText && <><span className="inm-price-label">{t.price}</span>
                {has(p.previousPrice) && <s className="inm-price-was" aria-label={t.was}>{money(p.previousPrice)}</s>}
                <strong className="inm-price">{priceText}</strong></>}
              <button type="button" className="btn btn-lg btn-pink" onClick={scrollToVisit}>{bookingOn ? t.cta : t.ctaOff} <Icon name="calendar" size={18} /></button>
              {bookingOn && has(p.booking?.durationMinutes) && <small>{t.ctaSub(p.booking.durationMinutes)}</small>}
              {pick(p.booking?.instructions, lang) && <small title={t.visitInstructions}>{pick(p.booking.instructions, lang)}</small>}
            </div>
          </aside>
        </div>

        <VisitFlow property={p} preview={preview} />

        <section className="inm-who" aria-labelledby="who-t">
          <div>
            <h2 id="who-t">{t.whoTitle}</h2>
            <p>{t.who}</p>
            <ul>{t.trust.map((s) => <li key={s}><Icon name="check" size={16} /> {s}</li>)}</ul>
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

      {!preview && (
        <div className={`inm-sticky${barVisible ? '' : ' hidden'}`}>
          <div>{priceText && <><span>{t.price}</span><strong>{priceText}</strong></>}</div>
          <button type="button" className="btn btn-md btn-pink" onClick={scrollToVisit}>{bookingOn ? t.cta : t.ctaOff}</button>
        </div>
      )}
    </>
  );
}
