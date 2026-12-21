import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n, useT } from '../../i18n/I18nContext.jsx';
import Icon from './Icons.jsx';
import FichaGallery from './ficha/FichaGallery.jsx';
import VisitDialog from './ficha/VisitDialog.jsx';
import { Costs, EnergyCertificate, FeatureItem, KeyFacts, MediaTabs, PriceCard, PropertyFooter, PropertyHeader, RenoCta, RenovationShowcase, StickyBar } from './ficha/FichaParts.jsx';
import { TXT } from './ficha/texts.js';
import { CONDITION, FURNISHED, STATUS_BADGE, pick } from './labels.js';
import '../../styles/ficha.css';

const has = (v) => v !== null && v !== undefined && v !== '';
const NBSP = '\u00a0';

/**
 * Ficha pública de un inmueble (diseño «Ledens · Ficha de inmueble»). Presentacional: la usan la web
 * (datos de /api/inmuebles/catalogo/:slug) y la vista previa del panel (datos de la ficha guardada,
 * `preview`: el flujo de visita no envía nada y no hay cabecera ni pie del sitio).
 *
 * Cada módulo decide por sí mismo si se muestra: un dato no publicado no ocupa espacio y nunca se
 * sustituye por «0», «—» ni texto de relleno. Los contenidos llegan ya localizados ({ es, en }).
 */
export default function PropertyView({ property: p, onOpenLead, preview = false }) {
  const t = useT(TXT);
  const { lang, fmtMoney, fmtNumber } = useI18n();
  // Acción abierta en el diálogo: null | 'visit' (visita presencial, #visita) | 'call' (llamada, #llamada).
  const callOn = p.call?.enabled === true;
  const [flow, setFlow] = useState(() => {
    if (preview || typeof window === 'undefined') return null;
    if (window.location.hash === '#visita') return 'visit';
    return window.location.hash === '#llamada' && p.call?.enabled === true ? 'call' : null;
  });
  const money = (n) => fmtMoney(n, { maximumFractionDigits: 0 });
  const rent = p.operation === 'rent';
  const loc = p.location || {};
  const title = pick(p.title, lang);
  const bookingOn = p.booking?.enabled !== false;
  const priceText = has(p.price) ? `${money(p.price)}${rent ? t.rent : ''}` : null;
  const perM2 = !rent && has(p.price) && has(p.areaM2) && p.areaM2 > 0 ? Math.round(p.price / p.areaM2) : null;
  const openVisit = useCallback(() => setFlow('visit'), []);
  const openCall = useCallback(() => setFlow('call'), []);
  const closeVisit = useCallback(() => { setFlow(null); if (['#visita', '#llamada'].includes(window.location.hash)) window.history.replaceState(null, '', window.location.pathname + window.location.search); }, []);

  const reno = p.renovation || null;
  // Las fotos de antes/después se enseñan en el comparador, no repetidas en la galería.
  const photos = useMemo(() => {
    const all = p.photos || [];
    return reno?.before && reno?.after ? all.filter((x) => x.id !== reno.before.id && x.id !== reno.after.id) : all;
  }, [p.photos, reno]);

  const badge = STATUS_BADGE[lang][p.status] || (p.condition === 'recently_renovated' ? CONDITION[lang].recently_renovated : null);
  const paragraphs = p.description?.[lang]?.length ? p.description[lang] : p.description?.es || [];
  const highlights = p.highlights?.[lang]?.length ? p.highlights[lang] : p.highlights?.es || [];
  const nearbyList = p.nearby?.[lang]?.length ? p.nearby[lang] : p.nearby?.es || [];

  const facts = [
    has(p.areaM2) && { icon: 'area', label: t.area, value: <>{fmtNumber(p.areaM2)}{NBSP}m²</> },
    has(p.bedrooms) && { icon: 'bed', label: t.beds, value: p.bedrooms },
    has(p.bathrooms) && { icon: 'bath', label: t.baths, value: p.bathrooms },
    p.condition && { icon: 'spark', label: t.state, value: CONDITION[lang][p.condition] },
  ].filter(Boolean);

  const m2 = (v) => <>{fmtNumber(v)}{NBSP}m²</>;
  const yn = (v) => (v === true ? t.yes : v === false ? t.no : null);
  const details = [
    [t.built, has(p.builtAreaM2) && m2(p.builtAreaM2)], [t.usable, has(p.usableAreaM2) && m2(p.usableAreaM2)],
    [t.terrace, has(p.terraceAreaM2) && m2(p.terraceAreaM2)], [t.plot, has(p.plotAreaM2) && m2(p.plotAreaM2)],
    [t.toilets, has(p.toilets) && p.toilets], [t.floor, has(p.floorLevel) && p.floorLevel],
    [t.year, has(p.yearBuilt) && p.yearBuilt], [t.renovated, has(p.yearRenovated) && p.yearRenovated],
    [t.furnished, p.furnished && FURNISHED[lang][p.furnished]], [t.orientation, p.orientation?.length ? p.orientation.join(', ') : null],
    [t.exterior, yn(p.exterior)], [t.kitchen, yn(p.equippedKitchen)], [t.accessible, yn(p.accessible)],
    [t.deposit, has(p.depositMonths) && t.months(p.depositMonths)],
  ].filter(([, v]) => v !== false && v !== null && v !== undefined);

  const x = p.expenses;
  const expenseRows = x ? [
    [t.ibi, has(x.ibiAnnual) && money(x.ibiAnnual)], [t.community, has(x.communityFeeMonthly) && money(x.communityFeeMonthly)], [t.waste, has(x.wasteFeeAnnual) && money(x.wasteFeeAnnual)],
    [t.pendingAssessments, x.pendingAssessments === true ? `${t.yes}${has(x.pendingAssessmentsAmount) ? ` · ${money(x.pendingAssessmentsAmount)}` : ''}` : x.pendingAssessments === false ? t.no : null],
    [t.extra, has(x.additionalExpenses) && money(x.additionalExpenses)], [t.parkingSpaces, has(x.parkingSpaces) && x.parkingSpaces],
    [t.garageIn, yn(x.garageIncludedInPrice)], [t.storageIn, yn(x.storageIncludedInPrice)],
  ].filter(([, v]) => v !== false && v !== null && v !== undefined) : [];
  const costNote = x ? pick(x.notes, lang) : '';

  const docs = p.documents || [];
  const mediaDocs = docs.filter((d) => ['floor_plan', 'video', 'virtual_tour', 'quality_report', 'brochure', 'renovation', 'other_public'].includes(d.type));
  const certDoc = docs.find((d) => d.type === 'energy_certificate' || d.type === 'energy_label') || null;
  const e = p.energy;

  const mapQuery = [loc.street && `${loc.street}${loc.streetNumber ? ` ${loc.streetNumber}` : ''}`, loc.municipality, loc.province].filter(Boolean).join(', ');
  const mapUrl = mapQuery ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}` : null;

  const hasFeatures = p.features?.length > 0 || details.length > 0;
  const showCosts = expenseRows.length > 0 || !!costNote;
  const hasLocation = !!loc.label || nearbyList.length > 0;
  // Solo las secciones con contenido publicado entran en la navegación.
  const sections = [
    (paragraphs.length > 0 || highlights.length > 0) && { id: 'descripcion', label: t.nav.description },
    hasFeatures && { id: 'caracteristicas', label: t.nav.features },
    showCosts && { id: 'economica', label: t.nav.costs },
    mediaDocs.length > 0 && { id: 'medios', label: t.nav.media },
    e && { id: 'certificado', label: t.nav.energy },
    hasLocation && { id: 'ubicacion', label: t.nav.location },
    reno && { id: 'reforma', label: t.nav.renovation },
  ].filter(Boolean);

  // Con el diálogo abierto no hay barra inferior.
  useEffect(() => { if (flow && !preview) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${flow === 'call' ? 'llamada' : 'visita'}`); }, [flow, preview]);
  const bookLabel = bookingOn ? t.book : t.bookOff;
  const thumb = photos[0]?.thumb || photos[0]?.src || null;

  return (
    <div className="fch" lang={lang}>
      {preview ? <div className="fch-preview" role="note">{t.previewBanner}</div>
        : <PropertyHeader nav={sections} onBook={openVisit} bookLabel={bookLabel} />}

      <div className="fch-wrap fch-main">
        <div className="fch-intro">
          <div>
            {badge && <span className="chip chip-teal fch-badge"><Icon name="spark" size={16} /> {badge}</span>}
            {loc.label && <div className="eyebrow">{loc.label}</div>}
            <h1 className="t-h1">{title}</h1>
          </div>
          <KeyFacts items={facts} />
          <FichaGallery photos={photos} lang={lang} title={title} />
        </div>

        <aside className="fch-panel-col" aria-label={t.price}>
          <PriceCard p={p} onBook={openVisit} bookingOn={bookingOn} onCall={callOn ? openCall : null} money={money} perM2={perM2} />
        </aside>

        <div className="fch-body">
          {(paragraphs.length > 0 || highlights.length > 0) && (
            <section id="descripcion" className="fch-sec" aria-labelledby="desc-t" data-component="PropertyDescription">
              <div className="eyebrow">{t.descEyebrow}</div>
              <h2 className="t-sec" id="desc-t">{t.descTitle}</h2>
              {paragraphs.map((para, i) => <p key={i} className={i === 0 ? 'lead' : 'sec-p'}>{para}</p>)}
              {highlights.length > 0 && <ul className="fch-hl">{highlights.map((h) => <li key={h}><Icon name="check" />{h}</li>)}</ul>}
            </section>
          )}

          {hasFeatures && (
            <section id="caracteristicas" className="fch-sec" aria-labelledby="feat-t" data-component="PropertyFeatures">
              <div className="eyebrow">{t.featEyebrow}</div>
              <h2 className="t-sec" id="feat-t">{t.featTitle}</h2>
              {details.length > 0 && <><h3 className="grp-t">{t.detailsTitle}</h3><ul className="fch-feat">{details.map(([k, v]) => <FeatureItem key={k} icon="check" label={k} value={v} />)}</ul></>}
              {p.features?.length > 0 && <><h3 className="grp-t">{t.equipmentTitle}</h3><ul className="fch-feat">{p.features.map((f) => <FeatureItem key={f.key} icon={f.icon} label={pick(f.label, lang)} />)}</ul></>}
            </section>
          )}

          {showCosts && (
            <section id="economica" className="fch-sec" aria-labelledby="cost-t" data-component="PropertyCosts">
              <div className="eyebrow">{t.costEyebrow}</div>
              <h2 className="t-sec" id="cost-t">{t.costTitle}</h2>
              <Costs rows={expenseRows} price={p.price} perM2={perM2} money={money} rent={rent} />
              {costNote && <p className="sec-p">{costNote}</p>}
            </section>
          )}

          {mediaDocs.length > 0 && (
            <section id="medios" className="fch-sec" aria-labelledby="med-t" data-component="PropertyFloorPlans">
              <div className="eyebrow">{t.mediaEyebrow}</div>
              <h2 className="t-sec" id="med-t">{t.mediaTitle}</h2>
              <MediaTabs docs={mediaDocs} lang={lang} />
            </section>
          )}

          {e && (
            <section id="certificado" className="fch-sec" aria-labelledby="en-t" data-component="PropertyEnergyCertificate">
              <div className="eyebrow">{t.enEyebrow}</div>
              <h2 className="t-sec" id="en-t">{t.enTitle}</h2>
              <EnergyCertificate e={e} certDoc={certDoc} lang={lang} fmtNumber={fmtNumber} />
            </section>
          )}

          {hasLocation && (
            <section id="ubicacion" className="fch-sec" aria-labelledby="loc-t" data-component="PropertyLocation">
              <div className="eyebrow">{t.locEyebrow}</div>
              <h2 className="t-sec" id="loc-t">{t.locTitle}</h2>
              {loc.label && (
                <div className="fch-loc">
                  <Icon name="pin" size={26} />
                  <div>
                    <strong>{loc.label}</strong>
                    {loc.precision !== 'full' && <p>{t.locNote}</p>}
                    {mapUrl && <a href={mapUrl} target="_blank" rel="noopener noreferrer">{t.map} <Icon name="external" size={14} /></a>}
                  </div>
                </div>
              )}
              {nearbyList.length > 0 && (
                <>
                  <h3 className="grp-t">{t.nearby}</h3>
                  <ul className="fch-feat near">{nearbyList.map((n) => <FeatureItem key={n.label} icon="pin" label={n.label} value={n.distance || undefined} />)}</ul>
                </>
              )}
            </section>
          )}
        </div>
      </div>

      {reno ? <RenovationShowcase r={reno} lang={lang} onLead={onOpenLead} />
        : <div className="fch-reno-slim"><div className="fch-wrap"><RenoCta onLead={onOpenLead} /></div></div>}

      <p className="fch-disclaimer fch-wrap">{t.legal}</p>
      {!preview && <PropertyFooter contact={p.contact} onLead={onOpenLead} />}
      {!preview && <StickyBar priceText={priceText} label={bookLabel} onBook={openVisit} onCall={callOn ? openCall : null} hidden={!!flow} />}
      <VisitDialog mode={flow} onSwitch={(m) => setFlow(m)} onClose={closeVisit} property={p} preview={preview} priceText={priceText} thumb={thumb} />
    </div>
  );
}
