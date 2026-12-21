import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './apiPropiedades.js';
import { ACTION, KEYS, STATUS, TRANSITIONS, diff, toForm } from './schema.js';
import { Caracteristicas, Energia, Equipamiento, Gastos, General, Privado, Reforma, Reservas, Ubicacion, privateDirty } from './Secciones.jsx';
import Fotos from './Fotos.jsx';
import Documentos from './Documentos.jsx';
import Seo from './Seo.jsx';
import Preview from './Preview.jsx';
import Estado from './Estado.jsx';
import { fmtDateTime } from './ui.jsx';
import { Badge, ErrorBox } from '../finanzas/ui.jsx';

export const TABS = [
  ['general', 'General', 'ri-file-text-line'], ['ubicacion', 'Ubicación', 'ri-map-pin-line'], ['caracteristicas', 'Características', 'ri-ruler-line'],
  ['equipamiento', 'Equipamiento', 'ri-list-check-2'], ['reforma', 'Reforma', 'ri-hammer-line'], ['gastos', 'Gastos', 'ri-money-euro-circle-line'], ['energia', 'Energía', 'ri-leaf-line'],
  ['fotos', 'Fotografías', 'ri-image-line'], ['documentos', 'Documentos', 'ri-attachment-2'], ['reservas', 'Reservas', 'ri-calendar-check-line'],
  ['seo', 'SEO y enlaces', 'ri-megaphone-line'], ['privado', 'Privado', 'ri-lock-2-line'],
];
// Dónde vive cada campo: para llevar a la pestaña con el error y para el «Falta…» del indicador.
const TAB_OF_FIELD = {};
const put = (tab, keys) => keys.forEach((k) => { TAB_OF_FIELD[k] = tab; });
put('general', ['reference', 'internalTitle', 'slug', 'titleEs', 'titleEn', 'operation', 'propertyType', 'price', 'previousPrice', 'descriptionEs', 'descriptionEn', 'featured', 'depositMonths', 'highlightsEs', 'highlightsEn']);
put('reforma', ['renovationShowcase', 'renovationWorksEs', 'renovationWorksEn', 'renovationMaterialsEs', 'renovationMaterialsEn']);
put('ubicacion', ['country', 'region', 'province', 'municipality', 'area', 'urbanization', 'street', 'streetNumber', 'block', 'portal', 'floor', 'door', 'postalCode', 'latitude', 'longitude', 'locationPrecision', 'nearbyEs', 'nearbyEn']);
put('caracteristicas', ['builtAreaM2', 'usableAreaM2', 'declaredAreaM2', 'terraceAreaM2', 'plotAreaM2', 'bedrooms', 'bathrooms', 'toilets', 'floorLevel', 'buildingFloors', 'yearBuilt', 'yearRenovated', 'condition', 'orientation', 'exterior', 'furnished', 'equippedKitchen', 'accessible']);
put('equipamiento', ['featureKeys']);
put('gastos', ['ibiAnnual', 'communityFeeMonthly', 'wasteFeeAnnual', 'pendingAssessments', 'pendingAssessmentsAmount', 'additionalExpenses', 'garageIncludedInPrice', 'storageIncludedInPrice', 'parkingSpaces', 'economicNotesEs', 'economicNotesEn', 'expensesPublic']);
put('energia', ['energyStatus', 'energyExemptReason', 'energyRating', 'energyConsumption', 'emissionsRating', 'emissionsKgCo2', 'energyIssuedOn', 'energyExpiresOn', 'energyRegistryNumber']);
put('reservas', ['bookingUrl', 'calEventId', 'bookingEnabled', 'bookingMode', 'visitDurationMinutes', 'visitScheduleEs', 'visitScheduleEn', 'visitInstructionsEs', 'visitInstructionsEn', 'contactPhone', 'contactEmail', 'callEnabled', 'callBookingUrl', 'callEventId', 'callDurationMinutes']);
put('seo', ['seoTitleEs', 'seoTitleEn', 'seoDescriptionEs', 'seoDescriptionEn', 'ogMediaId', 'campaignId']);
const SECTION_TAB = { general: 'general', location: 'ubicacion', features: 'caracteristicas', amenities: 'equipamiento', photos: 'fotos', energy: 'energia', documents: 'documentos', expenses: 'gastos', booking: 'reservas' };

const sameKeys = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

/**
 * Ficha de un inmueble: formulario por pestañas con guardado explícito (borrador local hasta
 * pulsar «Guardar»), aviso de cambios sin guardar, errores bajo cada campo y bloqueo por
 * versión (otra persona editando a la vez → 409, nada se pisa). Las fotografías y los
 * documentos se guardan solos al subirlos y no recargan el formulario.
 */
export default function Editor({ id, onBack, onDirty, toast, readOnly, initialPreview }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [f, setF] = useState(null);
  const [featureKeys, setFeatureKeys] = useState([]);
  const [errors, setErrors] = useState({});
  const [tab, setTab] = useState('general');
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(!!initialPreview);
  const [status, setStatus] = useState(null);
  const [saved, setSaved] = useState(null);
  const [priv, setPriv] = useState(null); // borrador de «Privado»: vive aquí para sobrevivir al cambio de pestaña
  const base = useRef(null);       // valores del último guardado (para saber qué cambió)
  const version = useRef(null);    // versión sobre la que se editó
  const baseKeys = useRef([]);

  const load = useCallback(async () => {
    try {
      const r = await api.get(id);
      setData(r); base.current = toForm(r.property); version.current = r.property.version;
      baseKeys.current = r.property.featureKeys; setF(toForm(r.property)); setFeatureKeys(r.property.featureKeys); setError('');
    } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // Fotografías y documentos cambian solos: se actualizan sin tocar lo que se está escribiendo.
  const refreshAssets = useCallback(async () => {
    try { const r = await api.get(id); setData((d) => ({ ...d, photos: r.photos, documents: r.documents, readiness: r.readiness, counts: r.counts, seoDefaults: r.seoDefaults })); }
    catch (e) { toast?.(e.message); }
  }, [id, toast]);

  const changes = useMemo(() => (f ? diff(base.current, f) : {}), [f]);
  const featuresChanged = !sameKeys([...featureKeys].sort(), [...baseKeys.current].sort());
  const dirty = !!f && (Object.keys(changes).length > 0 || featuresChanged);
  const anyDirty = dirty || privateDirty(priv); // el texto privado se guarda aparte, pero también cuenta al salir
  useEffect(() => { onDirty?.(anyDirty); return () => onDirty?.(false); }, [anyDirty, onDirty]);

  const set = useCallback((k, v) => { setF((cur) => ({ ...cur, [k]: v })); setErrors((er) => (er[k] ? { ...er, [k]: undefined } : er)); }, []);

  const save = async () => {
    setSaving(true); setErrors({});
    try {
      const r = await api.update(id, version.current, changes, featuresChanged ? featureKeys : undefined);
      // Conserva lo escrito en pestañas que no tocó este guardado: el servidor devuelve la ficha completa.
      setData(r); base.current = toForm(r.property); version.current = r.property.version; baseKeys.current = r.property.featureKeys;
      setF(toForm(r.property)); setFeatureKeys(r.property.featureKeys); setSaved(new Date());
      toast?.('Cambios guardados');
      return true;
    } catch (e) {
      const field = e.data?.field;
      if (field) { setErrors({ [field]: e.message }); if (TAB_OF_FIELD[field]) setTab(TAB_OF_FIELD[field]); }
      toast?.(e.status === 409 ? e.message : field ? 'Revisa el campo marcado' : e.message);
      if (!field) setErrors({ _general: e.message });
      return false;
    } finally { setSaving(false); }
  };

  if (error && !data) return <div className="fin"><button type="button" className="fin-btn" onClick={onBack}><i className="ri-arrow-left-line" aria-hidden="true"></i> Volver</button><ErrorBox message={error} onRetry={load} /></div>;
  if (!data || !f) return <p className="fin-muted" role="status">Cargando inmueble…</p>;

  const p = data.property;
  const st = STATUS[p.status];
  const errTabs = new Set(Object.keys(errors).map((k) => TAB_OF_FIELD[k]).filter(Boolean));
  const siteOrigin = window.location.origin;
  const publicUrl = `${siteOrigin}/inmuebles/${p.slug}`;
  const goStatus = async (to) => {
    if (dirty) { toast?.('Guarda o descarta los cambios antes de cambiar el estado'); return; }
    setStatus(to);
  };
  const copyLink = async () => { try { await navigator.clipboard.writeText(publicUrl); toast?.('Enlace público copiado'); } catch { window.prompt('Enlace público:', publicUrl); } };
  const discard = () => { if (window.confirm('¿Descartar los cambios sin guardar?')) { setF(toForm(p)); setFeatureKeys(p.featureKeys); setErrors({}); } };
  const missingBy = (t) => data.readiness.items.filter((i) => !i.done && SECTION_TAB[i.section] === t).length;
  const shown = TABS.filter(([k]) => k !== 'privado' || true);

  return (
    <div className="fin inma-editor">
      <div className="inma-topbar">
        <button type="button" className="fin-btn is-ghost" onClick={onBack}><i className="ri-arrow-left-line" aria-hidden="true"></i> Inmuebles</button>
        <div className="inma-titlebox">
          <h1>{f.titleEs || f.internalTitle || 'Inmueble sin título'}</h1>
          <p className="fin-muted"><Badge bg={st.bg} fg={st.fg} icon={st.icon}>{st.label}</Badge> <span>{p.reference || 'Sin referencia'}</span> · <span>v{p.version}</span> · <span>Modificado {fmtDateTime(p.updatedAt)}</span></p>
        </div>
        <div className="inma-topactions">
          <button type="button" className="fin-btn" onClick={() => setPreview(true)}><i className="ri-eye-line" aria-hidden="true"></i> Vista previa</button>
          {['published', 'reserved', 'sold'].includes(p.status) && <a className="fin-btn" href={`/inmuebles/${p.slug}`} target="_blank" rel="noopener noreferrer"><i className="ri-external-link-line" aria-hidden="true"></i> Ver en la web</a>}
          <button type="button" className="fin-btn" onClick={copyLink}><i className="ri-link" aria-hidden="true"></i> Copiar enlace</button>
        </div>
      </div>

      <div className="inma-statusbar" role="group" aria-label="Estado de publicación">
        <span className="fin-muted">Estado:</span>
        {(TRANSITIONS[p.status] || []).map((to) => (
          <button key={to} type="button" className={'fin-btn is-small' + (ACTION[to].primary ? ' is-primary' : '')} disabled={readOnly} onClick={() => goStatus(to)}><i className={ACTION[to].icon} aria-hidden="true"></i> {ACTION[to].label}</button>
        ))}
        {data.counts && <span className="fin-muted inma-counts">{data.counts.inquiries} interesados · {data.counts.confirmedVisits} visitas confirmadas</span>}
      </div>

      <div className="inma-layout">
        <div className="inma-main">
          <div className="inma-tabs" role="tablist" aria-label="Secciones de la ficha">
            {shown.map(([k, l, ic]) => {
              const n = missingBy(k);
              return (
                <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls="inma-panel" className={(tab === k ? 'is-on ' : '') + (errTabs.has(k) ? 'has-error' : '')} onClick={() => setTab(k)}>
                  <i className={ic} aria-hidden="true"></i> {l}{errTabs.has(k) ? <b className="inma-dot is-bad" title="Hay errores">!</b> : n > 0 ? <b className="inma-dot" title={`${n} pendiente${n === 1 ? '' : 's'} para publicar`}>{n}</b> : null}
                </button>
              );
            })}
          </div>
          <div id="inma-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="inma-panel">
            {errors._general ? <ErrorBox message={errors._general} /> : null}
            {tab === 'general' && <General f={f} set={set} errors={errors} p={p} readOnly={readOnly} />}
            {tab === 'ubicacion' && <Ubicacion f={f} set={set} errors={errors} />}
            {tab === 'caracteristicas' && <Caracteristicas f={f} set={set} errors={errors} />}
            {tab === 'equipamiento' && <Equipamiento keys={featureKeys} setKeys={setFeatureKeys} readOnly={readOnly} toast={toast} />}
            {tab === 'reforma' && <Reforma f={f} set={set} errors={errors} photos={data.photos} />}
            {tab === 'gastos' && <Gastos f={f} set={set} errors={errors} />}
            {tab === 'energia' && <Energia f={f} set={set} errors={errors} documents={data.documents} />}
            {tab === 'fotos' && <Fotos pid={id} photos={data.photos} onChange={refreshAssets} toast={toast} readOnly={readOnly} />}
            {tab === 'documentos' && <Documentos pid={id} documents={data.documents} onChange={refreshAssets} toast={toast} readOnly={readOnly} />}
            {tab === 'reservas' && <Reservas f={f} set={set} errors={errors} p={p} bookingFallback={data.bookingFallback} />}
            {tab === 'seo' && <Seo f={f} set={set} errors={errors} p={p} photos={data.photos} seoDefaults={data.seoDefaults} dirty={dirty} siteOrigin={siteOrigin} />}
            {tab === 'privado' && <Privado pid={id} priv={priv} setPriv={setPriv} toast={toast} readOnly={readOnly} />}
          </div>
        </div>

        <aside className="inma-side" aria-label="Estado de la ficha">
          <div className="fin-card">
            <h2>Ficha completa al {data.readiness.percent}%</h2>
            <div className="inma-meter" role="progressbar" aria-valuenow={data.readiness.percent} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${data.readiness.percent}%` }} /></div>
            {data.readiness.missing.length > 0 ? (
              <>
                <h3>Falta para publicar</h3>
                <ul className="inma-missing">
                  {data.readiness.missing.map((m) => <li key={m.key}><button type="button" className="fin-link" onClick={() => setTab(SECTION_TAB[m.section] || 'general')}>{m.label}</button>{m.hint ? <small>{m.hint}</small> : null}</li>)}
                </ul>
              </>
            ) : <p className="fin-ok"><i className="ri-check-double-line" aria-hidden="true"></i> Lista para publicar</p>}
            {data.readiness.recommended.length > 0 && (
              <>
                <h3>Recomendado</h3>
                <ul className="inma-missing is-soft">{data.readiness.recommended.map((m) => <li key={m.key}><button type="button" className="fin-link" onClick={() => setTab(SECTION_TAB[m.section] || 'general')}>{m.label}</button></li>)}</ul>
              </>
            )}
            {dirty ? <small className="fin-muted">El indicador se calcula con lo último guardado.</small> : null}
          </div>
        </aside>
      </div>

      {!readOnly && (
        <div className={'inma-savebar' + (dirty ? ' is-dirty' : '')} role="region" aria-label="Guardar">
          <span aria-live="polite">{dirty ? <><i className="ri-edit-circle-line" aria-hidden="true"></i> Hay cambios sin guardar</> : saved ? <><i className="ri-check-line" aria-hidden="true"></i> Guardado a las {saved.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}</> : 'Sin cambios'}</span>
          <button type="button" className="fin-btn" disabled={!dirty || saving} onClick={discard}>Descartar</button>
          <button type="button" className="fin-btn is-primary" disabled={!dirty || saving} onClick={save}>{saving ? 'Guardando…' : 'Guardar cambios'}</button>
        </div>
      )}

      {preview && <Preview pid={id} dirty={dirty} onClose={() => setPreview(false)} />}
      {status && <Estado id={id} title={f.titleEs || f.internalTitle || p.reference || 'Inmueble'} from={p.status} to={status} version={version.current} toast={toast} onClose={() => setStatus(null)}
        onDone={(r) => { setStatus(null); setData(r); base.current = toForm(r.property); version.current = r.property.version; setF(toForm(r.property)); }} />}
    </div>
  );
}
