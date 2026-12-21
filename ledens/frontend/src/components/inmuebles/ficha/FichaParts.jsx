import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n, useT } from '../../../i18n/I18nContext.jsx';
import Icon from '../Icons.jsx';
import { DOC_TYPE, pick } from '../labels.js';
import { TXT } from './texts.js';

const has = (v) => v !== null && v !== undefined && v !== '';

/** LanguageSelector: ES / EN, cambia al instante sin recargar ni perder el formulario. */
export function LanguageSelector() {
  const { lang, setLang } = useI18n();
  const t = useT(TXT);
  return (
    <div className="fch-lang" role="group" aria-label={t.lang}>
      {['es', 'en'].map((l) => <button key={l} type="button" aria-pressed={lang === l} lang={l} onClick={() => setLang(l)}>{l.toUpperCase()}</button>)}
    </div>
  );
}

/** PropertyHeader: marca, anclas solo de lo publicado, selector de idioma y CTA. */
export function PropertyHeader({ nav, onBook, bookLabel }) {
  const t = useT(TXT);
  const [menu, setMenu] = useState(false);
  const id = useId();
  useEffect(() => {
    if (!menu) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setMenu(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu]);
  return (
    <header className="fch-hd">
      <div className="fch-wrap fch-hd-in">
        <Link to="/" className="fch-logo" aria-label="Ledens">Ledens</Link>
        <nav className="fch-nav" aria-label={t.menu}>{nav.map((n) => <a key={n.id} href={`#${n.id}`}>{n.label}</a>)}</nav>
        <div className="fch-hd-r">
          <LanguageSelector />
          <button type="button" className="btn btn-primary fch-hd-cta" onClick={onBook}>{bookLabel}</button>
          {nav.length > 0 && <button type="button" className="iconbtn fch-menu" aria-expanded={menu} aria-controls={id} aria-label={menu ? t.closeMenu : t.menu} onClick={() => setMenu((m) => !m)}><Icon name={menu ? 'close' : 'menu'} /></button>}
        </div>
      </div>
      {menu && (
        <nav id={id} className="fch-mnav" aria-label={t.menu}>
          {nav.map((n) => <a key={n.id} href={`#${n.id}`} onClick={() => setMenu(false)}>{n.label}</a>)}
        </nav>
      )}
    </header>
  );
}

/** PropertyKeyFacts: solo los datos publicados, valor y etiqueta asociados (dl). */
export function KeyFacts({ items }) {
  if (!items.length) return null;
  return (
    <dl className="fch-facts">
      {items.map((f) => (
        <div key={f.label}><Icon name={f.icon} /><span><dt>{f.label}</dt><dd>{f.value}</dd></span></div>
      ))}
    </dl>
  );
}

/** PropertyPriceCard: precio, precio/m² calculado (no se almacena), CTA único y avisos. */
export function PriceCard({ p, onBook, bookingOn, onCall, money, perM2 }) {
  const t = useT(TXT);
  const { lang } = useI18n();
  const rent = p.operation === 'rent';
  return (
    <div className="fch-panel" data-component="PropertyPriceCard">
      {has(p.price) && (
        <>
          <div className="lbl">{t.price}</div>
          <div className="fch-price num">{money(p.price)}{rent ? <small>{t.rent}</small> : null}</div>
          {perM2 && <div className="fch-perm2"><b className="num">{money(perM2)}</b> {t.perM2}</div>}
          {has(p.previousPrice) && <div className="fch-prev">{t.was}: <s className="num">{money(p.previousPrice)}</s></div>}
        </>
      )}
      <button type="button" className="btn btn-accent btn-block" onClick={onBook}>{bookingOn ? t.book : t.bookOff}<Icon name="calendar" size={20} /></button>
      {bookingOn && <div className="fch-pn"><Icon name="info" size={18} /><span>{has(p.booking?.durationMinutes) ? t.visitMinutes(p.booking.durationMinutes) : t.visitFree}</span></div>}
      {bookingOn && pick(p.booking?.schedule, lang) && <div className="fch-pn"><Icon name="calendar" size={18} /><span>{pick(p.booking.schedule, lang)}</span></div>}
      <div className="fch-pn"><Icon name="shield" size={18} /><span>{t.noReserve}</span></div>
      {onCall && (
        <div className="fch-call" data-component="PropertyCallCard">
          <button type="button" className="btn btn-outline btn-block fch-call-btn" onClick={onCall}>{t.callBook}<Icon name="phone" size={20} /></button>
          <div className="fch-pn"><Icon name="info" size={18} /><span>{t.callFree(has(p.call?.durationMinutes) ? p.call.durationMinutes : 15)}</span></div>
        </div>
      )}
    </div>
  );
}

/** Fila etiqueta/valor de «Características». */
export function FeatureItem({ icon, label, value, wide }) {
  return (
    <li className={`fi${wide ? ' wide' : ''}`}>
      <span className="ico"><Icon name={icon || 'check'} size={20} /></span>
      <span>{value !== undefined ? <small>{label}</small> : null}<b>{value !== undefined ? value : label}</b></span>
    </li>
  );
}

/** PropertyCosts: filas etiqueta/valor; el valor no se parte. */
export function Costs({ rows, price, perM2, money, rent }) {
  const t = useT(TXT);
  return (
    <div className="fch-cost">
      {has(price) && <div className="cost-row big"><span>{t.price}</span><b className="num">{money(price)}{rent ? t.rent : ''}</b></div>}
      {perM2 && <div className="cost-row"><span>{t.price} {t.perM2}</span><b className="num">{money(perM2)}</b></div>}
      {rows.map(([k, v]) => <div key={k} className="cost-row"><span>{k}</span><b className="num">{v}</b></div>)}
    </div>
  );
}

/** PropertyFloorPlans: pestañas solo con lo que existe (planos, vídeo, visita 360°, calidades, más). */
export function MediaTabs({ docs, lang }) {
  const t = useT(TXT);
  const id = useId();
  const groups = [
    ['plans', t.tabPlans, docs.filter((d) => d.type === 'floor_plan'), 'sliders'],
    ['video', t.tabVideo, docs.filter((d) => d.type === 'video'), 'play'],
    ['tour', t.tabTour, docs.filter((d) => d.type === 'virtual_tour'), 'tour'],
    ['memo', t.tabMemo, docs.filter((d) => d.type === 'quality_report'), 'doc'],
    ['more', t.tabMore, docs.filter((d) => ['brochure', 'renovation', 'other_public'].includes(d.type)), 'photo'],
  ].filter(([, , list]) => list.length);
  const [sel, setSel] = useState(groups[0]?.[0]);
  if (!groups.length) return null;
  const cur = groups.find(([k]) => k === sel) || groups[0];
  const onKey = (e) => {
    const i = groups.findIndex(([k]) => k === cur[0]);
    const nx = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : null;
    if (nx === null) return;
    e.preventDefault();
    const g = groups[(nx + groups.length) % groups.length]; setSel(g[0]);
    document.getElementById(`${id}-${g[0]}`)?.focus();
  };
  const isImg = (d) => /^image\//.test(d.mime || '');
  const act = { video: t.watch, tour: t.tourStart };
  return (
    <>
      {groups.length > 1 && (
        <div className="tabs" role="tablist" aria-label={t.mediaTitle} onKeyDown={onKey}>
          {groups.map(([k, label, , icon]) => (
            <button key={k} type="button" role="tab" id={`${id}-${k}`} aria-selected={cur[0] === k} aria-controls={`${id}-panel`} tabIndex={cur[0] === k ? 0 : -1} className="tab" onClick={() => setSel(k)}><Icon name={icon} size={18} /> {label}</button>
          ))}
        </div>
      )}
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={groups.length > 1 ? `${id}-${cur[0]}` : undefined} className="fch-mediapanel">
        {cur[2].map((d) => (
          isImg(d) && cur[0] === 'plans' ? (
            <a key={d.id} className="media" href={d.url} target="_blank" rel="noopener noreferrer" aria-label={`${t.expand}: ${pick(d.title, lang)}`}>
              <img src={d.url} alt={pick(d.title, lang)} loading="lazy" />
              <span className="btn btn-light"><Icon name="area" size={18} /> {t.expand}</span>
            </a>
          ) : (
            <div key={d.id} className="dl-card">
              <span className="dlg-icon"><Icon name={cur[3]} size={26} /></span>
              <div className="grow"><b>{pick(d.title, lang)}</b><span className="muted">{DOC_TYPE[lang]?.[d.type] || ''}{d.mime === 'application/pdf' ? ' · PDF' : ''}</span>{pick(d.description, lang) && <p className="muted">{pick(d.description, lang)}</p>}</div>
              <a className="btn btn-primary" href={d.url} target="_blank" rel="noopener noreferrer">{act[cur[0]] || (d.external ? t.open : t.download)}<Icon name={d.external ? 'external' : 'download'} size={18} /></a>
            </div>
          )
        ))}
      </div>
    </>
  );
}

const SCALE = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
function EnergyScale({ title, rating, value, unit, here }) {
  return (
    <div className="en-box">
      <h3>{title}</h3>
      <ul aria-label={title}>
        {SCALE.map((l) => (
          <li key={l} className={`en-bar e-${l.toLowerCase()}${l === 'G' ? ' g' : ''}${l === rating ? ' is-cur' : ''}`} aria-current={l === rating ? 'true' : undefined}>
            <span>{l}</span>{l === rating && <em>{here}</em>}
          </li>
        ))}
      </ul>
      {(rating || has(value)) && <p className="en-val num">{rating && <b>{rating}</b>}{has(value) ? ` · ${value} ${unit}` : ''}</p>}
    </div>
  );
}

/** PropertyEnergyCertificate: dos escalas A–G (con letra además del color) y el PDF si es público. */
export function EnergyCertificate({ e, certDoc, lang, fmtNumber }) {
  const t = useT(TXT);
  if (e.status !== 'certificate') return <p className="sec-p">{e.status === 'exempt' ? (e.exemptReason || t.enExempt) : t.enInProcess}</p>;
  return (
    <>
      <div className="en">
        <EnergyScale title={t.enConsumption} rating={e.rating} value={has(e.consumption) ? fmtNumber(e.consumption) : null} unit="kWh/m²·año" here={t.enHere} />
        <EnergyScale title={t.enEmissions} rating={e.emissionsRating} value={has(e.emissions) ? fmtNumber(e.emissions) : null} unit="kg CO₂/m²·año" here={t.enHere} />
      </div>
      <div className="en-foot">
        {e.expired && <span className="chip"><Icon name="info" size={16} /> {t.expired}</span>}
        {certDoc && <a className="btn btn-outline" href={certDoc.url} target="_blank" rel="noopener noreferrer"><Icon name="doc" size={18} /> {t.certLink}</a>}
      </div>
    </>
  );
}

/** PropertyRenovationShowcase: comparador antes/después (input range), trabajos, materiales y «hecho por Ledens». */
export function RenovationShowcase({ r, lang, onLead }) {
  const t = useT(TXT);
  const [pos, setPos] = useState(50);
  const id = useId();
  const works = r.works?.[lang]?.length ? r.works[lang] : r.works?.es || [];
  const materials = r.materials?.[lang]?.length ? r.materials[lang] : r.materials?.es || [];
  return (
    <section id="reforma" className="fch-reno" aria-labelledby={`${id}-t`} data-component="PropertyRenovationShowcase">
      <div className="fch-wrap">
        <div className="eyebrow">{t.renoEyebrow}</div>
        <h2 className="t-sec" id={`${id}-t`}>{t.renoTitle}</h2>
        <div className="reno-g">
          {r.before && r.after ? (
            <div className="cmp" style={{ '--pos': `${pos}%` }}>
              <div className="layer"><img src={r.after.src} alt={pick(r.after.alt, lang) || t.after} /></div>
              <div className="layer" style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}><img src={r.before.src} alt={pick(r.before.alt, lang) || t.before} /></div>
              <span className="tag l">{t.before}</span><span className="tag r">{t.after}</span>
              <span className="div" style={{ left: `${pos}%` }} aria-hidden="true" /><span className="knob" style={{ left: `${pos}%` }} aria-hidden="true"><Icon name="sliders" size={20} /></span>
              <input type="range" min="0" max="100" step="1" value={pos} onChange={(e) => setPos(Number(e.target.value))} aria-label={t.slider} aria-valuetext={`${t.before} ${pos}% / ${t.after} ${100 - pos}%`} />
            </div>
          ) : null}
          <div className="reno-side" style={r.before && r.after ? undefined : { gridColumn: '1 / -1', maxWidth: 720 }}>
            {works.length > 0 && <><h3 className="t-h3">{t.worksTitle}</h3><ul className="reno-list">{works.map((w) => <li key={w}><Icon name="check" size={18} />{w}</li>)}</ul></>}
            {materials.length > 0 && <><h3 className="t-h3" style={{ marginTop: 24 }}>{t.materialsTitle}</h3><ul className="reno-list">{materials.map((w) => <li key={w}><Icon name="check" size={18} />{w}</li>)}</ul></>}
            <div className="reno-by"><span className="mk">Ledens</span><span className="fine">{t.renoBy}</span></div>
          </div>
        </div>
        <RenoCta onLead={onLead} />
      </div>
    </section>
  );
}

/** Franja de CTA secundaria de reformas: no compite con la visita. */
export function RenoCta({ onLead }) {
  const t = useT(TXT);
  return (
    <div className="reno-cta">
      <p>{t.renoCta}</p>
      <button type="button" className="btn btn-outline btn-lg" onClick={onLead}>{t.renoBtn}</button>
    </div>
  );
}

/** PropertyStickyCTA: barra inferior móvil (≤ 600/900 px), oculta con el flujo abierto. */
export function StickyBar({ priceText, label, onBook, onCall, hidden }) {
  const t = useT(TXT);
  if (hidden) return null;
  return (
    <div className="fch-bar" data-component="PropertyStickyCTA">
      <div className="bp">{priceText && <><small>{t.price}</small><b className="num">{priceText}</b></>}</div>
      <div className="acts">
        <button type="button" className="btn btn-accent" onClick={onBook}>{label}</button>
        {onCall && <button type="button" className="btn btn-outline fch-bar-call" onClick={onCall} aria-label={t.callBook}><Icon name="phone" size={20} /><span>{t.callShort}</span></button>}
      </div>
    </div>
  );
}

/** LedensPropertyFooter: marca, enlaces legales, contacto, reformas, idioma y titular. */
export function PropertyFooter({ contact, onLead }) {
  const t = useT(TXT);
  return (
    <footer className="fch-ft">
      <div className="fch-wrap">
        <div className="fch-ft-in">
          <div>
            <span className="fch-logo">Ledens</span>
            <div className="claim">{t.ftTag.map((w, i) => <React.Fragment key={w}>{i > 0 && <s aria-hidden="true" />}<span>{w}</span></React.Fragment>)}</div>
          </div>
          <div>
            <h4>{t.ftInfo}</h4>
            <ul>
              <li><Link to="/terminos">{t.ftLegal}</Link></li>
              <li><Link to="/privacidad">{t.ftPriv}</Link></li>
              <li><Link to="/cookies">{t.ftCookies}</Link></li>
            </ul>
          </div>
          <div>
            <h4>{t.ftContact}</h4>
            <ul>
              {contact?.email && <li><a href={`mailto:${contact.email}`}>{contact.email}</a></li>}
              {contact?.phone && <li><a href={`tel:${contact.phone.replace(/[^+\d]/g, '')}`}>{contact.phone}</a></li>}
              <li><button type="button" className="fch-linkbtn" onClick={onLead}>{t.ftReformas}</button></li>
            </ul>
            <LanguageSelector />
          </div>
        </div>
        <div className="legal"><span>{t.ftCompany}</span><span>© {new Date().getFullYear()} Ledens</span></div>
      </div>
    </footer>
  );
}
