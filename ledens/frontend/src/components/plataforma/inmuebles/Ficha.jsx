import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { BuyerBadge, ContactLinks, ModeBadge, OriginBadge, StatusBadge } from './parts.jsx';
import {
  CONSENT_PURPOSE, EVENT_SOURCE, LANGUAGE, STATUS_IDS, WITHDRAWAL_VIAS, consentInfo, consentSource, fmtDateTime, mortgageInfo, savingsLabel,
  ORIGIN_KIND, originLabel, sourceLabel, statusInfo, timeframeLabel, visitInfo,
} from './format.js';
import Llamadas from './Llamadas.jsx';
import { Badge, Dialog, ErrorBox } from '../finanzas/ui.jsx';

const NOTE_MAX = 2000;
const Dash = () => <span className="fin-muted">—</span>;

/* Ficha de un interesado (cajón lateral). Lo único que se puede cambiar aquí es el estado
 * comercial, la nota interna y —solo si el interesado lo pidió— registrar la retirada de un
 * consentimiento. Todo lo demás (contacto, precualificación, visitas, atribución,
 * consentimientos) es de solo lectura: viene del formulario o de Cal.com.
 * Nunca se muestra ni el código de acceso de la consulta ni el enlace de gestión de la reserva
 * (cualquiera que lo tenga puede cancelar o cambiar la visita sin iniciar sesión). */
export default function Ficha({ id, focus, readOnly, toast, onClose, onChanged }) {
  const [rec, setRec] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false), [saved, setSaved] = useState(false), [formError, setFormError] = useState('');
  const [withdraw, setWithdraw] = useState(null); // { purpose, via, saving, error }
  const [origin, setOrigin] = useState(null); // { kind, source, medium, campaign, content, term, reason, saving, error } | { revert: true, reason, ... }
  const shell = useRef(null);
  const noteRef = useRef(null);

  // `keepDraft`: refresca los datos (p. ej. consentimientos) sin pisar lo que el administrador
  // está escribiendo en el estado o la nota y aún no ha guardado.
  const load = useCallback((keepDraft = false) => api.detail(id).then((d) => {
    setRec(d); if (!keepDraft) { setStatus(d.status); setNote(d.internal_note || ''); } setError('');
    return d;
  }, (e) => { setError(e.message); return null; }), [id]);
  useEffect(() => { setRec(null); setSaved(false); setFormError(''); load(); }, [load]);

  // «Notas» y «Visitas» de la tabla abren la ficha ya situada en su apartado.
  useEffect(() => {
    if (!rec || !focus) return;
    document.getElementById(`imb-sec-${focus}`)?.scrollIntoView({ block: 'start' });
    if (focus === 'notas') noteRef.current?.focus({ preventScroll: true });
  }, [rec?.id, focus]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = !!rec && (status !== rec.status || note !== (rec.internal_note || ''));
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const close = useCallback(() => {
    if (dirtyRef.current && !window.confirm('Hay cambios sin guardar. ¿Cerrar la ficha sin guardarlos?')) return;
    onClose();
  }, [onClose]);
  useEffect(() => {
    const prev = document.activeElement;
    shell.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.fin-dialog')) close(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [close]);

  const save = async () => {
    const body = { updatedAt: rec.updated_at };
    if (status !== rec.status) body.status = status;
    if (note !== (rec.internal_note || '')) body.note = note;
    setSaving(true); setFormError(''); setSaved(false);
    try {
      const r = await api.update(rec.id, body);
      await load();
      setSaved(true);
      onChanged?.();
      toast?.(r.changed ? 'Cambios guardados.' : 'Sin cambios que guardar.');
    } catch (e) {
      setFormError(e.message);
      if (e.status === 409) { await load(); onChanged?.(); }
    } finally { setSaving(false); }
  };

  const doWithdraw = async () => {
    setWithdraw((w) => ({ ...w, saving: true, error: '' }));
    try {
      await api.withdraw(rec.id, withdraw.purpose, withdraw.via);
      await load(true);
      onChanged?.();
      setWithdraw(null);
      toast?.('Retirada del consentimiento registrada.');
    } catch (e) { setWithdraw((w) => ({ ...w, saving: false, error: e.message })); }
  };

  const openOrigin = () => {
    const o = rec.origin;
    setOrigin({ kind: o.kind === 'unknown' || o.kind === 'direct' ? 'campaign' : o.kind, source: o.source || '', medium: o.medium || '', campaign: o.campaign || '', content: o.content || '', term: o.term || '', reason: '', saving: false, error: '' });
  };
  const doOrigin = async () => {
    const o = origin;
    const reason = o.reason.trim();
    if (reason.length < 5) { setOrigin((x) => ({ ...x, error: 'Indica el motivo del cambio (al menos 5 caracteres).' })); return; }
    const value = o.revert ? null : (o.kind === 'direct' || o.kind === 'unknown') ? { kind: o.kind }
      : { kind: o.kind, source: o.source, medium: o.medium, campaign: o.campaign, content: o.content, term: o.term };
    setOrigin((x) => ({ ...x, saving: true, error: '' }));
    try {
      const r = await api.setOrigin(rec.id, value, reason);
      await load(true);
      onChanged?.();
      setOrigin(null);
      toast?.(r.changed ? (o.revert ? 'Vuelve el origen capturado automáticamente.' : 'Origen asignado.') : 'Sin cambios que guardar.');
    } catch (e) { setOrigin((x) => ({ ...x, saving: false, error: e.message })); }
  };
  const setO = (k) => (e) => setOrigin((x) => ({ ...x, [k]: e.target.value, error: '' }));

  const q = rec?.qualifications?.[0];
  const mort = q ? mortgageInfo(q.mortgage_status) : null;
  const agency = q?.buyer_type === 'inmobiliaria';
  const history = rec && rec.qualifications.length > 1 ? (
    <>
      <h3 style={{ marginTop: 14 }}>Histórico de precualificaciones ({rec.qualifications.length})</h3>
      <ul className="imb-timeline">{rec.qualifications.map((x, i) => (
        <li key={x.id}>
          <span className="imb-when">{fmtDateTime(x.created_at)}{i === 0 ? ' · vigente' : ''}</span>
          <span>{x.buyer_type === 'inmobiliaria' ? <><BuyerBadge r={x} /> {x.agency_name}</> : <ModeBadge id={x.purchase_mode} />} {savingsLabel(x.savings_range, true) ? `· ahorros: ${savingsLabel(x.savings_range)} ` : ''}{x.mortgage_status ? `· ${mortgageInfo(x.mortgage_status).label} ` : ''}{x.buyer_type === 'inmobiliaria' ? '' : `· plazo: ${timeframeLabel(x.purchase_timeframe)}`}</span>
        </li>
      ))}</ul>
    </>
  ) : null;
  const hasConfirmedVisit = !!rec?.next_visit;

  return (
    <div className="fin-overlay is-drawer" onMouseDown={(e) => e.target === e.currentTarget && !saving && close()}>
      <aside ref={shell} tabIndex={-1} className="fin-drawer imb-drawer" role="dialog" aria-modal="true" aria-label="Ficha del interesado">
        <div className="fin-drawer-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong style={{ fontSize: 17 }}>{rec ? rec.contact.full_name : 'Ficha del interesado'}</strong>
            {rec ? <span className="imb-sub">{agency ? `${q.agency_name} · ` : ''}{rec.property.title}</span> : null}
          </div>
          {rec ? <StatusBadge id={rec.status} /> : null}
          <button type="button" className="fin-iconbtn" aria-label="Cerrar la ficha" onClick={close}><i className="ri-close-line"></i></button>
        </div>
        <div className="fin-drawer-body">
          {error ? <ErrorBox message={error} onRetry={() => load()} /> : null}
          {!rec && !error ? <div className="fin-loading">Cargando la ficha…</div> : null}
          {rec ? (
            <>
              <div className="imb-head-actions"><ContactLinks phone={rec.contact.phone} email={rec.contact.email} variant="buttons" /></div>

              <section className="imb-section">
                <h3><i className="ri-user-3-line"></i>{agency ? 'Persona de contacto' : 'Datos personales'}</h3>
                <dl className="fin-dl">
                  <dt>Tipo de interesado</dt><dd><BuyerBadge r={q} /></dd>
                  {agency ? <><dt>Inmobiliaria</dt><dd><strong>{q.agency_name}</strong></dd></> : null}
                  <dt>{agency ? 'Persona de contacto' : 'Nombre y apellidos'}</dt><dd>{rec.contact.full_name}</dd>
                  <dt>Teléfono</dt><dd>{rec.contact.phone}</dd>
                  <dt>Correo electrónico</dt><dd>{rec.contact.email}</dd>
                  <dt>Idioma preferido</dt><dd>{LANGUAGE[rec.contact.language] || rec.contact.language}</dd>
                  <dt>Verificación del correo</dt><dd>{rec.identity_verified_at
                    ? <>Verificado con código <span className="fin-muted">({fmtDateTime(rec.identity_verified_at)}, hora de Madrid)</span></>
                    : <span className="fin-muted">No verificado: consulta anterior a la verificación del correo.</span>}</dd>
                  <dt>Cuenta en Ledens</dt><dd>{rec.contact.has_account ? 'Vinculada a una cuenta registrada' : <span className="fin-muted">Sin cuenta vinculada (consulta anterior a la cuenta obligatoria, o cuenta eliminada).</span>}</dd>
                  <dt>Fecha de captación</dt><dd>{fmtDateTime(rec.captured_at)} <span className="fin-muted">(hora de Madrid)</span></dd>
                </dl>
              </section>

              {agency ? (
                <section className="fin-section imb-section">
                  <h3><i className="ri-building-2-line"></i>Lo que la inmobiliaria quiere contarnos</h3>
                  {q.agency_message
                    ? <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{q.agency_message}</p>
                    : <p className="fin-muted">No ha dejado ningún mensaje: lo contará en la cita.</p>}
                  <p className="fin-muted" style={{ fontSize: 12, margin: '8px 0 0' }}>Texto escrito por la propia inmobiliaria. Las inmobiliarias no responden la parte económica de compra.</p>
                  {history}
                </section>
              ) : null}

              {!agency ? (
              <section className="fin-section imb-section">
                <h3><i className="ri-wallet-3-line"></i>Información económica declarada</h3>
                <p className="imb-notice"><i className="ri-information-line"></i><span>Datos <strong>declarados por el propio interesado</strong> en el formulario. No son una acreditación bancaria de solvencia, no se han verificado y nunca se usan para descartar a nadie automáticamente.</span></p>
                {q ? (
                  <dl className="fin-dl">
                    <dt>Modalidad de compra</dt><dd><ModeBadge id={q.purchase_mode} /></dd>
                    <dt>Ahorros disponibles</dt><dd>{savingsLabel(q.savings_range, true) || <span className="fin-muted">{q.purchase_mode === 'contado' ? 'No aplica (compra al contado)' : 'No indicados'}</span>}</dd>
                    <dt>Estado de la financiación</dt><dd>{mort ? <><Badge bg={mort.bg} fg={mort.fg}>{mort.label}</Badge> <span className="fin-muted">{mort.long}</span></> : <span className="fin-muted">No aplica</span>}</dd>
                    <dt>Plazo previsto de compra</dt><dd>{timeframeLabel(q.purchase_timeframe, true)}</dd>
                    <dt>Última precualificación</dt><dd>{fmtDateTime(q.created_at)}</dd>
                  </dl>
                ) : <p className="fin-muted">Sin precualificación registrada.</p>}
                {history}
              </section>
              ) : null}

              <section className="fin-section imb-section" id="imb-sec-notas">
                <h3><i className="ri-briefcase-line"></i>Información comercial</h3>
                <dl className="fin-dl">
                  <dt>Inmueble de interés</dt><dd>{rec.property.title}</dd>
                  <dt>Última actualización</dt><dd>{fmtDateTime(rec.updated_at)}</dd>
                </dl>
                <div className="fin-form">
                  <label className="fin-field"><span>Estado comercial</span>
                    <select value={status} disabled={readOnly || saving} onChange={(e) => { setStatus(e.target.value); setSaved(false); setFormError(''); }}>
                      {STATUS_IDS.map((sid) => <option key={sid} value={sid}>{statusInfo(sid).label}</option>)}</select></label>
                  {status === 'visita_confirmada' && !hasConfirmedVisit
                    ? <p className="fin-warn"><i className="ri-error-warning-line"></i><span>No hay ninguna visita confirmada en Cal.com para esta persona. La etiqueta no crea la reserva.</span></p> : null}
                  <label className="fin-field"><span>Notas internas (solo las ve el equipo)</span>
                    <textarea ref={noteRef} rows={4} maxLength={NOTE_MAX} value={note} disabled={readOnly || saving} placeholder="Añade aquí lo que quieras recordar de esta persona"
                      onChange={(e) => { setNote(e.target.value); setSaved(false); setFormError(''); }} /></label>
                  <div className="imb-savebar">
                    <button type="button" className="fin-btn is-primary" disabled={readOnly || !dirty || saving} onClick={save}>{saving ? 'Guardando…' : 'Guardar cambios'}</button>
                    {dirty && !saving ? <button type="button" className="fin-btn is-ghost" onClick={() => { setStatus(rec.status); setNote(rec.internal_note || ''); setFormError(''); }}>Descartar</button> : null}
                    {saved && !dirty ? <span className="imb-saved" role="status"><i className="ri-check-line"></i>Guardado</span> : null}
                    <span className="imb-counter">{note.length}/{NOTE_MAX}</span>
                  </div>
                  {formError ? <div className="fin-error-inline" role="alert">{formError}</div> : null}
                  <p className="imb-notice"><i className="ri-information-line"></i><span>Cambiar el estado no crea, cancela ni confirma visitas: son una etiqueta de seguimiento. Cal.com sigue gestionando las reservas y puede actualizar el estado por sí solo.</span></p>
                </div>
                <h3 style={{ marginTop: 14 }}>Histórico de cambios de estado</h3>
                {rec.status_events.length ? (
                  <ul className="imb-timeline">{rec.status_events.map((e) => (
                    <li key={e.id}>
                      <span className="imb-when">{fmtDateTime(e.created_at)} · {EVENT_SOURCE[e.source] || e.source}{e.actor_label ? ` · ${e.actor_label}` : ''}</span>
                      {e.kind === 'note' ? <span>Se editó la nota interna</span>
                        : <span>{e.from_status ? <><StatusBadge id={e.from_status} /> <i className="ri-arrow-right-line" aria-label="pasa a"></i> </> : 'Alta como '}<StatusBadge id={e.to_status} /></span>}
                    </li>
                  ))}</ul>
                ) : <p className="fin-muted">Sin cambios registrados.</p>}
              </section>

              <Llamadas rec={rec} readOnly={readOnly} toast={toast} reload={load} onChanged={onChanged} />

              <section className="fin-section imb-section" id="imb-sec-visitas">
                <h3><i className="ri-calendar-event-line"></i>Visitas presenciales</h3>
                <dl className="fin-dl">
                  <dt>Próxima visita</dt>
                  <dd>{rec.next_visit ? <><strong>{fmtDateTime(rec.next_visit.starts_at)}</strong> <Badge bg={visitInfo('confirmed').bg} fg={visitInfo('confirmed').fg} icon={visitInfo('confirmed').icon}>Reserva confirmada</Badge></> : <span className="fin-muted">Ninguna visita futura confirmada</span>}</dd>
                </dl>
                {rec.appointments.some((a) => a.kind !== 'phone_call') ? (
                  <ul className="imb-timeline">{rec.appointments.filter((a) => a.kind !== 'phone_call').map((a) => { const v = visitInfo(a.status); return (
                    <li key={a.id}>
                      <span className="imb-when">Registrada el {fmtDateTime(a.created_at)}{a.updated_at && a.updated_at !== a.created_at ? ` · última novedad ${fmtDateTime(a.updated_at)}` : ''}</span>
                      <span><strong>{fmtDateTime(a.starts_at)}</strong> <Badge bg={v.bg} fg={v.fg} icon={v.icon}>{v.label}</Badge></span>
                    </li>); })}</ul>
                ) : <p className="fin-muted">Todavía no ha reservado ninguna visita.</p>}
                <p className="imb-notice" style={{ marginTop: 12 }}><i className="ri-information-line"></i><span>Las reservas se crean, cambian y cancelan en Cal.com y aquí solo se reflejan. Por seguridad no se muestra el enlace de gestión de la reserva: con él cualquiera podría cancelarla.</span></p>
              </section>

              <section className="fin-section imb-section" id="imb-sec-origen">
                <h3><i className="ri-megaphone-line"></i>Origen y atribución de marketing</h3>
                <dl className="fin-dl">
                  <dt>Origen</dt>
                  <dd><strong>{originLabel(rec.origin)}</strong> <OriginBadge kind={rec.origin.kind} />{rec.origin.manual ? <> <Badge bg="#FBF1DE" fg="#7A4E0E" icon="ri-edit-2-line">Asignado a mano</Badge></> : null}</dd>
                  <dt>Medio</dt><dd>{rec.origin.medium || <Dash />}</dd>
                  <dt>Campaña</dt><dd>{rec.origin.campaign || <Dash />}</dd>
                  <dt>Contenido</dt><dd>{rec.origin.content || <Dash />}</dd>
                  <dt>Término</dt><dd>{rec.origin.term || <Dash />}</dd>
                  <dt>Fecha de captación</dt><dd>{fmtDateTime(rec.attribution.captured_at)}</dd>
                </dl>
                {!readOnly ? (
                  <div className="imb-savebar">
                    <button type="button" className="fin-btn" onClick={openOrigin}><i className="ri-edit-2-line"></i>Asignar origen a mano</button>
                    {rec.origin.manual ? <button type="button" className="fin-btn is-ghost" onClick={() => setOrigin({ revert: true, reason: '', saving: false, error: '' })}>Volver al origen automático</button> : null}
                  </div>
                ) : null}

                <h3 style={{ marginTop: 14 }}>Capturado automáticamente</h3>
                <p className="imb-notice"><i className="ri-information-line"></i><span>Lo que el comprador traía al llegar. La primera atribución válida se conserva: iniciar sesión o volver más tarde no la sustituye, y asignar un origen a mano no la modifica.</span></p>
                <dl className="fin-dl">
                  <dt>Tipo</dt><dd><OriginBadge kind={rec.attribution.kind} /></dd>
                  <dt>Fuente</dt><dd>{rec.attribution.source ? sourceLabel(String(rec.attribution.source).toLowerCase()) : <Dash />}</dd>
                  <dt>Medio</dt><dd>{rec.attribution.medium || <Dash />}</dd>
                  <dt>Campaña</dt><dd>{rec.attribution.campaign || <Dash />}</dd>
                  <dt>Contenido</dt><dd>{rec.attribution.content || <Dash />}</dd>
                  <dt>Término</dt><dd>{rec.attribution.term || <Dash />}</dd>
                  <dt>URL de entrada</dt><dd>{rec.attribution.entry_url || <Dash />}</dd>
                  <dt>Página de origen</dt><dd>{rec.attribution.referrer || <Dash />}</dd>
                </dl>

                <h3 style={{ marginTop: 14 }}>Histórico de cambios de origen</h3>
                {rec.origin_changes?.length ? (
                  <ul className="imb-timeline">{rec.origin_changes.map((c) => (
                    <li key={c.id}>
                      <span className="imb-when">{fmtDateTime(c.created_at)}{c.actor_label ? ` · ${c.actor_label}` : ''}</span>
                      <span>{originLabel(c.previous)} <i className="ri-arrow-right-line" aria-label="pasa a"></i> {c.next ? originLabel(c.next) : 'automático'}</span>
                      <span className="fin-muted">Motivo: {c.reason}</span>
                    </li>
                  ))}</ul>
                ) : <p className="fin-muted">Nunca se ha cambiado a mano.</p>}
              </section>

              <section className="fin-section imb-section">
                <h3><i className="ri-shield-check-line"></i>Consentimientos comerciales</h3>
                <p className="imb-notice"><i className="ri-information-line"></i><span>Son opcionales, independientes y no condicionan la visita. Desde aquí solo se puede <strong>registrar una retirada</strong> que el interesado ha pedido: nunca se concede un consentimiento en su nombre.</span></p>
                {Object.keys(CONSENT_PURPOSE).map((purpose) => {
                  const cur = rec.consents.current[purpose];
                  const c = cur ? consentInfo(cur.status) : null;
                  const history = rec.consents.history.filter((h) => h.purpose === purpose);
                  return (
                    <div key={purpose} className="imb-consent">
                      <div className="imb-consent-head">
                        <span>{CONSENT_PURPOSE[purpose]}</span>
                        {c ? <Badge bg={c.bg} fg={c.fg} icon={c.icon}>{c.label}</Badge> : <Badge bg="#EDEDEA" fg="#3A3A38">Sin registro</Badge>}
                      </div>
                      {cur ? (
                        <dl className="fin-dl" style={{ margin: 0 }}>
                          <dt>Fecha y hora</dt><dd>{fmtDateTime(cur.recorded_at)}</dd>
                          <dt>Versión del texto</dt><dd>{cur.text_version}</dd>
                          <dt>Origen</dt><dd>{consentSource(cur.source)}</dd>
                        </dl>
                      ) : null}
                      {history.length > 1 ? (
                        <details className="imb-details"><summary>Ver historial ({history.length})</summary>
                          <ul>{history.map((h) => <li key={h.id}>{consentInfo(h.status).label} · {fmtDateTime(h.recorded_at)} · texto {h.text_version}</li>)}</ul></details>
                      ) : null}
                      {cur?.status === 'granted' && !readOnly ? (
                        <div><button type="button" className="fin-btn" onClick={() => setWithdraw({ purpose, via: 'email', saving: false, error: '' })}><i className="ri-forbid-line"></i>Registrar retirada</button></div>
                      ) : null}
                    </div>
                  );
                })}
              </section>
            </>
          ) : null}
        </div>
      </aside>

      {origin ? (
        <Dialog title={origin.revert ? 'Volver al origen automático' : 'Asignar el origen a mano'} onClose={origin.saving ? undefined : () => setOrigin(null)}
          actions={<>
            <button type="button" className="fin-btn" onClick={() => setOrigin(null)} disabled={origin.saving}>Cancelar</button>
            <button type="button" className="fin-btn is-primary" onClick={doOrigin} disabled={origin.saving}>{origin.saving ? 'Guardando…' : 'Guardar'}</button>
          </>}>
          {origin.revert ? (
            <p>Se descarta el origen asignado a mano y vuelve a mostrarse el que se capturó automáticamente. El cambio queda en el histórico.</p>
          ) : (
            <>
              <p>Corrige el origen de esta consulta. <strong>Lo capturado automáticamente no se borra</strong>: se conserva y el cambio queda en el histórico con quién lo hizo y por qué.</p>
              <label className="fin-field"><span>Tipo de origen</span>
                <select value={origin.kind} onChange={setO('kind')} autoFocus>
                  {Object.entries(ORIGIN_KIND).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
              {origin.kind === 'campaign' || origin.kind === 'referral' ? (
                <div className="fin-form">
                  <label className="fin-field"><span>{origin.kind === 'referral' ? 'Web de procedencia (p. ej. idealista.com)' : 'Fuente (utm_source, p. ej. fotocasa)'}</span>
                    <input type="text" maxLength={100} value={origin.source} onChange={setO('source')} /></label>
                  {origin.kind === 'campaign' ? ['medium', 'campaign', 'content', 'term'].map((k) => (
                    <label key={k} className="fin-field"><span>{{ medium: 'Medio (utm_medium)', campaign: 'Campaña (utm_campaign)', content: 'Contenido (utm_content)', term: 'Término (utm_term)' }[k]} · opcional</span>
                      <input type="text" maxLength={100} value={origin[k]} onChange={setO(k)} /></label>
                  )) : null}
                </div>
              ) : null}
            </>
          )}
          <label className="fin-field"><span>Motivo del cambio (obligatorio)</span>
            <input type="text" maxLength={300} value={origin.reason} onChange={setO('reason')} placeholder="Por ejemplo: el comprador confirmó por teléfono que llegó desde Habitaclia" /></label>
          {origin.error ? <div className="fin-error-inline" role="alert">{origin.error}</div> : null}
        </Dialog>
      ) : null}

      {withdraw ? (
        <Dialog title="Registrar retirada de consentimiento" onClose={withdraw.saving ? undefined : () => setWithdraw(null)}
          actions={<>
            <button type="button" className="fin-btn" onClick={() => setWithdraw(null)} disabled={withdraw.saving}>Cancelar</button>
            <button type="button" className="fin-btn is-danger" onClick={doWithdraw} disabled={withdraw.saving}>{withdraw.saving ? 'Registrando…' : 'Registrar retirada'}</button>
          </>}>
          <p><strong>{CONSENT_PURPOSE[withdraw.purpose]}</strong></p>
          <p>Registra que <strong>el interesado ha pedido</strong> retirar este consentimiento. Se añade una línea nueva con la fecha, queda la versión del texto que aceptó y se anota en la auditoría. No se puede deshacer desde aquí.</p>
          <label className="fin-field"><span>¿Por qué medio lo pidió?</span>
            <select value={withdraw.via} onChange={(e) => setWithdraw((w) => ({ ...w, via: e.target.value }))} autoFocus>
              {WITHDRAWAL_VIAS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          {withdraw.error ? <div className="fin-error-inline" role="alert">{withdraw.error}</div> : null}
        </Dialog>
      ) : null}
    </div>
  );
}
