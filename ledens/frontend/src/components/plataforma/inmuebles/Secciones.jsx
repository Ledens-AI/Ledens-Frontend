import React, { useCallback, useEffect, useState } from 'react';
import { api } from './apiPropiedades.js';
import { OPTIONS } from './schema.js';
import { Check, Field, Grid, Num, Pick, Section, Text, Tri } from './ui.jsx';
import { Badge, Dialog, ErrorBox } from '../finanzas/ui.jsx';

export const slugify = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' y ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

const dec = (n) => (n === null || n === undefined ? '' : String(n));

/** A. Información general */
export function General({ f, set, errors, p, readOnly }) {
  const published = !!p.publishedAt;
  return (
    <>
      <Section title="Información general">
        <Grid>
          <Text f={f} k="reference" set={set} errors={errors} label="Referencia interna" hint="Solo para el equipo. Nunca se publica." />
          <Text f={f} k="internalTitle" set={set} errors={errors} label="Nombre interno" hint="Para avisos al equipo. Puede incluir la dirección exacta; nunca es público." max={200} wide />
          <Text f={f} k="titleEs" set={set} errors={errors} label="Título comercial (ES)" max={200} wide />
          <Text f={f} k="titleEn" set={set} errors={errors} label="Título comercial (EN)" max={200} wide />
          <Pick f={f} k="operation" set={set} errors={errors} label="Operación" options={OPTIONS.operation} empty={null} />
          <Pick f={f} k="propertyType" set={set} errors={errors} label="Tipo de inmueble" options={OPTIONS.propertyType} empty="Sin indicar" />
          <Num f={f} k="price" set={set} errors={errors} label={f.operation === 'rent' ? 'Precio mensual' : 'Precio de venta'} unit="€" />
          <Num f={f} k="previousPrice" set={set} errors={errors} label="Precio anterior" unit="€" hint="Solo se muestra tachado si es superior al actual." />
          {f.operation === 'rent' && <Num f={f} k="depositMonths" set={set} errors={errors} label="Fianza" unit="meses" step="1" />}
          <div className="inma-field is-wide">
            <label htmlFor="inma-slug">Dirección web (slug)</label>
            <div className="inma-slugrow">
              <span className="inma-slugpre">/inmuebles/</span>
              <input id="inma-slug" value={f.slug} onChange={(e) => set('slug', e.target.value)} aria-invalid={errors?.slug ? true : undefined} aria-describedby={errors?.slug ? 'inma-slug-err' : undefined} />
              <button type="button" className="fin-btn is-small" disabled={readOnly} onClick={() => set('slug', slugify(f.titleEs || f.internalTitle))}><i className="ri-magic-line" aria-hidden="true"></i> Generar</button>
            </div>
            {errors?.slug ? <small className="inma-err" id="inma-slug-err" role="alert">{errors.slug}</small>
              : <small className="inma-hint">{published ? 'La ficha ya se publicó: si cambias la dirección, la anterior seguirá funcionando y redirigirá a la nueva.' : 'Minúsculas, números y guiones. Debe ser único y definitivo antes de publicar.'}</small>}
          </div>
          <Text f={f} k="descriptionEs" set={set} errors={errors} label="Descripción comercial (ES)" multiline rows={7} max={8000} hint="Una línea en blanco separa los párrafos." />
          <Text f={f} k="descriptionEn" set={set} errors={errors} label="Descripción comercial (EN)" multiline rows={7} max={8000} />
          <Check f={f} k="featured" set={set} label="Destacado" hint="Aparece primero en el listado público." />
        </Grid>
      </Section>
      <Section title="Destacados de la ficha" hint="Frases breves bajo la descripción (hasta 6). Solo se muestra lo que escribas; sin destacados, el bloque no aparece.">
        <Grid>
          <Text f={f} k="highlightsEs" set={set} errors={errors} label="Destacados (ES)" multiline rows={4} max={600} hint="Uno por línea. Ej.: Recién reformada." />
          <Text f={f} k="highlightsEn" set={set} errors={errors} label="Destacados (EN)" multiline rows={4} max={600} hint="One per line. Si lo dejas vacío se usa el español." />
        </Grid>
      </Section>
    </>
  );
}

/** B. Ubicación */
export function Ubicacion({ f, set, errors }) {
  const lvl = ['municipality', 'area', 'street', 'full'].indexOf(f.locationPrecision);
  return (
    <>
      <Section title="Ubicación" hint="La dirección completa es privada por defecto: la web solo muestra lo que permite el nivel de detalle elegido.">
        <Grid>
          <Text f={f} k="country" set={set} errors={errors} label="País (código)" max={2} hint="ES, PT…" />
          <Text f={f} k="region" set={set} errors={errors} label="Comunidad / región" />
          <Text f={f} k="province" set={set} errors={errors} label="Provincia" />
          <Text f={f} k="municipality" set={set} errors={errors} label="Municipio" />
          <Text f={f} k="area" set={set} errors={errors} label="Zona o barrio" />
          <Text f={f} k="urbanization" set={set} errors={errors} label="Urbanización" />
          <Text f={f} k="street" set={set} errors={errors} label="Calle" />
          <Text f={f} k="streetNumber" set={set} errors={errors} label="Número" />
          <Text f={f} k="block" set={set} errors={errors} label="Bloque" />
          <Text f={f} k="portal" set={set} errors={errors} label="Portal" />
          <Text f={f} k="floor" set={set} errors={errors} label="Planta" />
          <Text f={f} k="door" set={set} errors={errors} label="Puerta" />
          <Text f={f} k="postalCode" set={set} errors={errors} label="Código postal" />
          <Num f={f} k="latitude" set={set} errors={errors} label="Latitud" min={-90} />
          <Num f={f} k="longitude" set={set} errors={errors} label="Longitud" min={-180} />
        </Grid>
      </Section>
      <Section title="Entorno cercano" hint="Colegios, comercios, transporte… (hasta 8). Un lugar por línea con el formato «Lugar | distancia». Solo se publica lo que escribas.">
        <Grid>
          <Text f={f} k="nearbyEs" set={set} errors={errors} label="Entorno (ES)" multiline rows={5} max={900} hint="Ej.: Colegio público | 8 min a pie" />
          <Text f={f} k="nearbyEn" set={set} errors={errors} label="Entorno (EN)" multiline rows={5} max={900} hint="Ex.: Primary school | 8 min walk" />
        </Grid>
      </Section>
      <Section title="Qué se muestra en la web">
        <Grid>
          <Pick f={f} k="locationPrecision" set={set} errors={errors} label="Nivel de detalle público" options={OPTIONS.locationPrecision} empty={null} wide />
        </Grid>
        <ul className="inma-levels" aria-label="Datos visibles en la web">
          <li className="is-on">Provincia y municipio</li>
          <li className={lvl >= 1 ? 'is-on' : ''}>Zona y urbanización</li>
          <li className={lvl >= 2 ? 'is-on' : ''}>Calle (sin número)</li>
          <li className={lvl >= 3 ? 'is-on' : ''}>Número, portal, planta, puerta, código postal y coordenadas</li>
        </ul>
        <p className="fin-muted inma-sub">Lo que no está en verde no sale de este panel: ni en la web, ni en los datos para buscadores, ni en las vistas previas al compartir.</p>
      </Section>
    </>
  );
}

/** C. Características */
export function Caracteristicas({ f, set, errors }) {
  const toggleOri = (o) => set('orientation', f.orientation.includes(o) ? f.orientation.filter((x) => x !== o) : [...f.orientation, o]);
  return (
    <>
      <Section title="Superficies" hint="Deja en blanco lo que no conste: vacío significa «sin indicar», no cero.">
        <Grid>
          <Num f={f} k="builtAreaM2" set={set} errors={errors} label="Superficie construida" unit="m²" />
          <Num f={f} k="usableAreaM2" set={set} errors={errors} label="Superficie útil" unit="m²" />
          <Num f={f} k="declaredAreaM2" set={set} errors={errors} label="Superficie declarada" unit="m²" hint="Úsala cuando no se sepa si es construida o útil." />
          <Num f={f} k="terraceAreaM2" set={set} errors={errors} label="Terraza" unit="m²" />
          <Num f={f} k="plotAreaM2" set={set} errors={errors} label="Parcela" unit="m²" />
        </Grid>
      </Section>
      <Section title="Distribución y estado">
        <Grid>
          <Num f={f} k="bedrooms" set={set} errors={errors} label="Habitaciones" step="1" hint="0 es un dato válido (estudio)." />
          <Num f={f} k="bathrooms" set={set} errors={errors} label="Baños" step="1" />
          <Num f={f} k="toilets" set={set} errors={errors} label="Aseos" step="1" />
          <Num f={f} k="floorLevel" set={set} errors={errors} label="Planta" step="1" min={-5} />
          <Num f={f} k="buildingFloors" set={set} errors={errors} label="Plantas del edificio" step="1" min={1} />
          <Num f={f} k="yearBuilt" set={set} errors={errors} label="Año de construcción" step="1" min={1000} />
          <Num f={f} k="yearRenovated" set={set} errors={errors} label="Año de reforma" step="1" min={1000} />
          <Pick f={f} k="condition" set={set} errors={errors} label="Estado de conservación" options={OPTIONS.condition} empty="Sin indicar" />
          <Pick f={f} k="furnished" set={set} errors={errors} label="Mobiliario" options={OPTIONS.furnished} empty="Sin indicar" />
          <Tri f={f} k="exterior" set={set} errors={errors} label="Exterior" />
          <Tri f={f} k="equippedKitchen" set={set} errors={errors} label="Cocina equipada" />
          <Tri f={f} k="accessible" set={set} errors={errors} label="Accesible" />
          <div className="inma-field is-wide">
            <span className="inma-label" id="inma-ori">Orientación</span>
            <div className="inma-chips" role="group" aria-labelledby="inma-ori">
              {OPTIONS.orientation.map((o) => (
                <button key={o} type="button" className={'inma-chip' + (f.orientation.includes(o) ? ' is-on' : '')} aria-pressed={f.orientation.includes(o)} onClick={() => toggleOri(o)}>{o}</button>
              ))}
            </div>
            {errors?.orientation ? <small className="inma-err" role="alert">{errors.orientation}</small> : null}
          </div>
        </Grid>
      </Section>
    </>
  );
}

/** D. Equipamiento: catálogo ampliable sin tocar código. */
export function Equipamiento({ keys, setKeys, readOnly, toast }) {
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState('');
  const [dlg, setDlg] = useState(null);
  const load = useCallback(() => api.features().then((r) => { setCatalog(r.caracteristicas); setError(''); }, (e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const toggle = (k) => setKeys(keys.includes(k) ? keys.filter((x) => x !== k) : [...keys, k]);
  const save = async () => {
    try {
      const r = await api.createFeature({ labelEs: dlg.es, labelEn: dlg.en });
      await load();
      setKeys([...keys, r.key]);
      setDlg(null); toast?.('Característica añadida al catálogo');
    } catch (e) { setDlg({ ...dlg, err: e.message }); }
  };
  if (error && !catalog) return <ErrorBox message={error} onRetry={load} />;
  const visible = (catalog || []).filter((c) => c.active || keys.includes(c.key));
  return (
    <Section title="Equipamiento y características" hint="Marca solo lo que el inmueble tiene. El catálogo se amplía desde aquí, sin cambiar código."
      actions={<button type="button" className="fin-btn" disabled={readOnly} onClick={() => setDlg({ es: '', en: '' })}><i className="ri-add-line" aria-hidden="true"></i> Nueva característica</button>}>
      {!catalog ? <p className="fin-muted">Cargando catálogo…</p> : (
        <ul className="inma-features">
          {visible.map((c) => (
            <li key={c.key}>
              <label><input type="checkbox" checked={keys.includes(c.key)} onChange={() => toggle(c.key)} /> {c.labelEs} <span className="fin-muted">/ {c.labelEn}</span></label>
              {!c.active ? <Badge bg="#F2F2EF" fg="#6B6B68">Retirada del catálogo</Badge> : null}
            </li>
          ))}
        </ul>
      )}
      {dlg && (
        <Dialog title="Nueva característica" onClose={() => setDlg(null)}
          actions={<><button type="button" className="fin-btn" onClick={() => setDlg(null)}>Cancelar</button><button type="button" className="fin-btn is-primary" disabled={!dlg.es.trim() || !dlg.en.trim()} onClick={save}>Añadir</button></>}>
          <div className="inma-grid">
            <Field label="Nombre en español" id="nf-es"><input id="nf-es" value={dlg.es} maxLength={80} onChange={(e) => setDlg({ ...dlg, es: e.target.value, err: '' })} autoFocus /></Field>
            <Field label="Nombre en inglés" id="nf-en"><input id="nf-en" value={dlg.en} maxLength={80} onChange={(e) => setDlg({ ...dlg, en: e.target.value, err: '' })} /></Field>
          </div>
          {dlg.err ? <small className="inma-err" role="alert">{dlg.err}</small> : null}
        </Dialog>
      )}
    </Section>
  );
}

/** E. Gastos */
export function Gastos({ f, set, errors }) {
  return (
    <>
      <Section title="Gastos y condiciones económicas" hint="Solo se publican los importes que indiques y solo si activas «Publicar gastos». Vacío = no facilitado; 0 = confirmado a cero.">
        <Grid>
          <Num f={f} k="ibiAnnual" set={set} errors={errors} label="IBI anual" unit="€" />
          <Num f={f} k="communityFeeMonthly" set={set} errors={errors} label="Comunidad mensual" unit="€" />
          <Num f={f} k="wasteFeeAnnual" set={set} errors={errors} label="Tasa de basuras anual" unit="€" />
          <Tri f={f} k="pendingAssessments" set={set} errors={errors} label="Derramas pendientes" />
          {f.pendingAssessments !== 'no' && <Num f={f} k="pendingAssessmentsAmount" set={set} errors={errors} label="Importe de derramas" unit="€" />}
          <Num f={f} k="additionalExpenses" set={set} errors={errors} label="Otros gastos" unit="€" />
          <Num f={f} k="parkingSpaces" set={set} errors={errors} label="Plazas de aparcamiento" step="1" />
          <Tri f={f} k="garageIncludedInPrice" set={set} errors={errors} label="Garaje incluido en el precio" />
          <Tri f={f} k="storageIncludedInPrice" set={set} errors={errors} label="Trastero incluido en el precio" />
          <Text f={f} k="economicNotesEs" set={set} errors={errors} label="Notas económicas (ES)" multiline rows={3} max={2000} />
          <Text f={f} k="economicNotesEn" set={set} errors={errors} label="Notas económicas (EN)" multiline rows={3} max={2000} />
          <Check f={f} k="expensesPublic" set={set} label="Publicar gastos en la web" hint="Solo se muestran los importes indicados." />
        </Grid>
      </Section>
      <MonthlySummary f={f} />
    </>
  );
}

function MonthlySummary({ f }) {
  const n = (k) => (f[k] === '' || f[k] === undefined ? null : Number(String(f[k]).replace(',', '.')));
  const parts = [['IBI', n('ibiAnnual') === null ? null : n('ibiAnnual') / 12], ['Comunidad', n('communityFeeMonthly')], ['Basuras', n('wasteFeeAnnual') === null ? null : n('wasteFeeAnnual') / 12]];
  const known = parts.filter(([, v]) => v !== null && !Number.isNaN(v));
  const monthly = known.reduce((s, [, v]) => s + v, 0);
  const eur = (v) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(v);
  return (
    <Section title="Resumen de gastos recurrentes" hint="Cálculo informativo con los importes indicados; no se publica.">
      {known.length === 0 ? <p className="fin-muted">Aún no has indicado ningún gasto recurrente.</p> : (
        <dl className="inma-summary">
          {known.map(([k, v]) => <div key={k}><dt>{k} (mensual)</dt><dd>{eur(v)}</dd></div>)}
          <div className="is-total"><dt>Total mensual</dt><dd>{eur(monthly)}</dd></div>
          <div className="is-total"><dt>Total anual</dt><dd>{eur(monthly * 12)}</dd></div>
        </dl>
      )}
      {known.length < parts.length ? <p className="fin-muted inma-sub">Falta por indicar: {parts.filter(([, v]) => v === null).map(([k]) => k).join(', ')}. El total solo suma lo facilitado.</p> : null}
    </Section>
  );
}

/** F. Certificado energético */
export function Energia({ f, set, errors, documents }) {
  const cert = documents.find((d) => d.type === 'energy_certificate');
  const label = documents.find((d) => d.type === 'energy_label');
  return (
    <Section title="Certificado energético" hint="No se inventa ninguna calificación: sin certificado, indica si está en trámite o exento. Sube el PDF en «Documentos».">
      <Grid>
        <Pick f={f} k="energyStatus" set={set} errors={errors} label="Situación" options={OPTIONS.energyStatus} empty="Sin indicar" />
        {f.energyStatus === 'exempt' && <Text f={f} k="energyExemptReason" set={set} errors={errors} label="Motivo de la exención" wide />}
        {f.energyStatus === 'certificate' && (
          <>
            <Pick f={f} k="energyRating" set={set} errors={errors} label="Calificación de consumo" options={OPTIONS.rating} />
            <Num f={f} k="energyConsumption" set={set} errors={errors} label="Consumo" unit="kWh/m²·año" />
            <Pick f={f} k="emissionsRating" set={set} errors={errors} label="Calificación de emisiones" options={OPTIONS.rating} />
            <Num f={f} k="emissionsKgCo2" set={set} errors={errors} label="Emisiones" unit="kg CO₂/m²·año" />
            <Text f={f} k="energyIssuedOn" set={set} errors={errors} label="Fecha de emisión" type="date" />
            <Text f={f} k="energyExpiresOn" set={set} errors={errors} label="Fecha de caducidad" type="date" />
            <Text f={f} k="energyRegistryNumber" set={set} errors={errors} label="Número de registro" />
          </>
        )}
      </Grid>
      {f.energyStatus === 'certificate' && (
        <p className="inma-sub">
          PDF del certificado: {cert ? <Badge bg="#DCF1E6" fg="#1F7A4D" icon="ri-check-line">Subido</Badge> : <Badge bg="#FFF1D6" fg="#7A4E0E" icon="ri-alert-line">Falta (pestaña Documentos)</Badge>}
          {' · '}Etiqueta energética (imagen, opcional): {label ? <Badge bg="#DCF1E6" fg="#1F7A4D" icon="ri-check-line">Subida</Badge> : <span className="fin-muted">sin subir</span>}
        </p>
      )}
    </Section>
  );
}

/** G. Información privada (nunca sale de este panel) */
const PRIVATE_KEYS = ['ownerName', 'ownerContact', 'cadastralRef', 'registryNumber', 'knownCharges', 'mortgageInfo', 'internalNotes'];
/** ¿Hay texto privado sin guardar? `priv` = { data, draft } (estado que guarda el Editor). */
export const privateDirty = (priv) => !!priv?.draft && PRIVATE_KEYS.some((k) => (priv.draft[k] || '') !== (priv.data[k] || ''));

// Campo en el ámbito del módulo: si se definiera dentro de Privado, cada pulsación crearía un tipo
// de componente nuevo, se remontaría el <input> y perdería el foco.
function PrivField({ k, label, multi, value, onChange, readOnly }) {
  return (
    <Field label={label} id={`pv-${k}`} wide={multi}>
      {multi ? <textarea id={`pv-${k}`} rows={4} value={value || ''} onChange={onChange} maxLength={4000} disabled={readOnly} /> : <input id={`pv-${k}`} value={value || ''} onChange={onChange} maxLength={200} disabled={readOnly} />}
    </Field>
  );
}

/**
 * El borrador vive en el Editor (`priv`/`setPriv`), no aquí: al cambiar de pestaña esta sección se
 * desmonta y el texto escrito no puede perderse; además el Editor lo cuenta como cambio sin guardar.
 */
export function Privado({ pid, priv, setPriv, toast, readOnly }) {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const loaded = !!priv;
  const load = useCallback(() => api.getPrivate(pid).then((r) => { setPriv({ data: r, draft: r }); setError(''); }, (e) => setError(e.message)), [pid, setPriv]);
  useEffect(() => { if (!loaded) load(); }, [loaded, load]);
  if (error && !priv) return <ErrorBox message={error} onRetry={load} />;
  if (!priv) return <p className="fin-muted">Cargando…</p>;
  const { data, draft } = priv;
  const dirty = privateDirty(priv);
  const set = (k) => (e) => { const v = e.target.value; setPriv((cur) => (cur ? { ...cur, draft: { ...cur.draft, [k]: v } } : cur)); };
  const save = async () => {
    setSaving(true);
    try {
      const body = Object.fromEntries(PRIVATE_KEYS.map((k) => [k, draft[k] || null]));
      const r = await api.setPrivate(pid, { ...body, updatedAt: data.updatedAt });
      setPriv({ data: r, draft: r }); setError(''); toast?.('Información privada guardada');
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  };
  const F = (k, label, multi) => <PrivField key={k} k={k} label={label} multi={multi} value={draft[k]} onChange={set(k)} readOnly={readOnly} />;
  return (
    <Section title="Información privada" hint="Visible solo para administradores. Nunca aparece en la web, en la API pública, en los metadatos ni en las vistas previas."
      actions={<button type="button" className="fin-btn is-primary" disabled={!dirty || saving || readOnly} onClick={save}>{saving ? 'Guardando…' : 'Guardar información privada'}</button>}>
      <div className="inma-private-banner"><i className="ri-lock-2-line" aria-hidden="true"></i> Se guarda aparte del resto de la ficha y no depende del botón «Guardar» general.</div>
      <Grid>
        {F('ownerName', 'Propietario')}{F('ownerContact', 'Contacto del propietario')}
        {F('cadastralRef', 'Referencia catastral')}{F('registryNumber', 'Registro de la propiedad (finca)')}
        {F('knownCharges', 'Cargas conocidas', true)}{F('mortgageInfo', 'Hipoteca u otras garantías', true)}
        {F('internalNotes', 'Notas internas', true)}
      </Grid>
      {dirty ? <small className="fin-muted">Hay cambios sin guardar en la información privada.</small> : null}
      {error ? <small className="inma-err" role="alert">{error}</small> : null}
    </Section>
  );
}

/** Reservas de visita (Cal.com): solo configuración; la agenda sigue en Cal.com. */
export function Reservas({ f, set, errors, p, bookingFallback }) {
  return (
    <Section title="Reservas de visita" hint="Las visitas las gestiona Cal.com: aquí solo se configura cómo se ofrecen en esta ficha. La integración y el webhook no se tocan.">
      <Grid>
        <Check f={f} k="bookingEnabled" set={set} label="Permitir reservar visitas online" hint="Si lo desactivas, la web sigue recogiendo consultas pero no ofrece agenda." />
        <Pick f={f} k="bookingMode" set={set} errors={errors} label="Cómo se muestra" options={OPTIONS.bookingMode} empty={null} />
        <Text f={f} k="bookingUrl" set={set} errors={errors} label="Enlace de reserva de Cal.com" wide placeholder="https://cal.com/…" hint={bookingFallback ? 'Si lo dejas vacío se usa el enlace general configurado en el servidor.' : 'Debe empezar por https://. Es una URL de reserva pública, no una clave.'} />
        <Text f={f} k="calEventId" set={set} errors={errors} label="Identificador del evento de Cal.com" hint="Opcional." />
        <Num f={f} k="visitDurationMinutes" set={set} errors={errors} label="Duración de la visita" unit="min" step="1" min={5} />
        <Text f={f} k="visitScheduleEs" set={set} errors={errors} label="Horario orientativo (ES)" wide />
        <Text f={f} k="visitScheduleEn" set={set} errors={errors} label="Horario orientativo (EN)" wide />
        <Text f={f} k="visitInstructionsEs" set={set} errors={errors} label="Instrucciones para la visita (ES)" multiline rows={3} max={1000} />
        <Text f={f} k="visitInstructionsEn" set={set} errors={errors} label="Instrucciones para la visita (EN)" multiline rows={3} max={1000} />
        <Text f={f} k="contactPhone" set={set} errors={errors} label="Teléfono comercial" />
        <Text f={f} k="contactEmail" set={set} errors={errors} label="Correo comercial" type="email" />
      </Grid>
      {p.status !== 'published' && f.bookingEnabled ? <p className="fin-muted inma-sub">Las reservas solo se ofrecen mientras la ficha está <strong>publicada</strong>.</p> : null}
      <h3 className="imb-h3 inma-sub">Llamada telefónica con la persona propietaria</h3>
      <p className="fin-muted inma-sub">Independiente de las visitas: tiene su propio evento de Cal.com (tipo «llamada telefónica», confirmación automática) y su propia disponibilidad. Los horarios se gestionan en Cal.com, no aquí. Sin configuración de llamada, la ficha no ofrece esa opción.</p>
      <Grid>
        <Check f={f} k="callEnabled" set={set} label="Permitir reservar llamadas" hint="Necesita el enlace y el identificador del evento de llamada. La ficha ofrece la llamada como acción secundaria." />
        <Text f={f} k="callBookingUrl" set={set} errors={errors} label="Enlace de reserva de la llamada (Cal.com)" wide placeholder="https://cal.com/…" hint="Debe empezar por https://. Es una URL de reserva pública, no una clave. Un enlace público no se puede bloquear: las reservas directas sin pasar por Ledens se envían a revisión." />
        <Text f={f} k="callEventId" set={set} errors={errors} label="Identificador del evento de llamada (Cal.com)" inputMode="numeric" hint="Solo cifras. Se compara con el evento de cada reserva: una reserva de otro evento no se asocia a este inmueble." />
        <Num f={f} k="callDurationMinutes" set={set} errors={errors} label="Duración orientativa de la llamada" unit="min" step="1" min={5} hint="Solo informativa para quien reserva; la duración real la fija el evento de Cal.com." />
      </Grid>
      {p.status !== 'published' && f.callEnabled ? <p className="fin-muted inma-sub">Las llamadas solo se ofrecen mientras la ficha está <strong>publicada</strong>, y con la integración de Cal.com configurada en el servidor.</p> : null}
    </Section>
  );
}

/** Reforma: módulo opcional de la ficha. El antes/después sale de las fotografías de esas estancias. */
export function Reforma({ f, set, errors, photos = [] }) {
  const before = photos.some((x) => x.room === 'before_renovation');
  const after = photos.some((x) => x.room === 'after_renovation');
  return (
    <Section title="Reforma realizada por Ledens" hint="Muestra en la ficha el antes/después, los trabajos y los materiales. Actívalo solo si la reforma la ha realizado Ledens: si no, el módulo permanece oculto.">
      <Grid>
        <Check f={f} k="renovationShowcase" set={set} label="Mostrar el módulo de reforma en la web" hint="Se publica únicamente lo que completes aquí y las fotografías de antes y después." />
        <Text f={f} k="renovationWorksEs" set={set} errors={errors} label="Trabajos realizados (ES)" multiline rows={5} max={1200} hint="Uno por línea (hasta 8)." />
        <Text f={f} k="renovationWorksEn" set={set} errors={errors} label="Trabajos realizados (EN)" multiline rows={5} max={1200} />
        <Text f={f} k="renovationMaterialsEs" set={set} errors={errors} label="Materiales (ES)" multiline rows={4} max={900} hint="Uno por línea (hasta 8)." />
        <Text f={f} k="renovationMaterialsEn" set={set} errors={errors} label="Materiales (EN)" multiline rows={4} max={900} />
      </Grid>
      <p className={'inma-sub ' + (before && after ? 'fin-ok' : 'fin-muted')}>
        <i className={before && after ? 'ri-check-line' : 'ri-information-line'} aria-hidden="true"></i>{' '}
        {before && after ? 'El comparador antes/después se mostrará con las fotografías de las estancias «Antes de la reforma» y «Después de la reforma».'
          : 'Para el comparador antes/después, sube en «Fotografías» una imagen de la estancia «Antes de la reforma» y otra de «Después de la reforma».'}
      </p>
    </Section>
  );
}
