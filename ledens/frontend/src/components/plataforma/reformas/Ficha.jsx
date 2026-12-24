import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { BUDGET, INTAKE, LANGUAGE, PRESUPUESTO_STATE, PROPERTY, STATUS, followDate, originInfo, statusInfo } from './format.js';
import { Qualification, Status } from './parts.jsx';
import { ContactLinks } from '../inmuebles/parts.jsx';
import { fmtDateTime, sourceLabel } from '../inmuebles/format.js';
import { ErrorBox } from '../finanzas/ui.jsx';

const NOTE_MAX = 2000;
const LEAVE = 'Hay cambios sin guardar. ¿Salir sin guardarlos?';

const eventText = (e) => {
  switch (e.kind) {
    case 'created': return e.to_value === 'historico' ? 'Solicitud recibida (importada del histórico)' : 'Solicitud recibida';
    case 'status': return `Estado: ${statusInfo(e.from_value).label} → ${statusInfo(e.to_value).label}`;
    case 'owner': return e.to_value ? `Responsable: ${e.to_value}` : 'Sin responsable';
    case 'follow_up': return e.to_value ? `Próximo seguimiento: ${followDate(e.to_value)}` : 'Seguimiento sin fecha';
    case 'presupuesto': return e.to_value ? `Presupuesto vinculado: ${e.to_value}` : `Presupuesto desvinculado${e.from_value ? `: ${e.from_value}` : ''}`;
    default: return 'Nota interna';
  }
};

/* Ficha de una solicitud (cajón lateral). Lo que envió la persona es de solo lectura; se cambian estado,
 * responsable, seguimiento, presupuesto vinculado y se añaden notas. */
export default function Ficha({ id, owners, toast, onOpen, onClose, onChanged, onOpenPresupuestos }) {
  const [rec, setRec] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState(''), [ownerId, setOwnerId] = useState(''), [followUp, setFollowUp] = useState(''), [note, setNote] = useState('');
  const [saving, setSaving] = useState(false), [formError, setFormError] = useState('');
  const [search, setSearch] = useState(''), [found, setFound] = useState(null);
  const shell = useRef(null);

  const load = useCallback((keepDraft = false) => api.detail(id).then((d) => {
    setRec(d); setError('');
    if (!keepDraft) { setStatus(d.status); setOwnerId(d.owner_id || ''); setFollowUp(d.next_follow_up || ''); }
  }, (e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  const dirty = !!rec && (status !== rec.status || ownerId !== (rec.owner_id || '') || followUp !== (rec.next_follow_up || '') || note.trim() !== '');
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const leave = useCallback((then) => {
    if (dirtyRef.current && !window.confirm(LEAVE)) return;
    dirtyRef.current = false; // ya confirmado: la guarda de la plataforma no vuelve a preguntar
    then();
  }, []);
  // La plataforma pregunta antes de navegar desde el menú (go()), y el navegador antes de cerrar la pestaña.
  useEffect(() => {
    window.__ledensLeaveGuard = () => dirtyRef.current && !window.confirm(LEAVE);
    const before = (e) => { if (dirtyRef.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', before);
    return () => { window.removeEventListener('beforeunload', before); delete window.__ledensLeaveGuard; };
  }, []);
  const close = useCallback(() => leave(onClose), [leave, onClose]);
  useEffect(() => {
    const prev = document.activeElement;
    shell.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [close]);

  const send = async (body, { keepDraft, message }) => {
    setSaving(true); setFormError('');
    try {
      await api.update(rec.id, { updatedAt: rec.updated_at, ...body });
      if (!keepDraft) setNote('');
      await load(keepDraft);
      onChanged?.();
      toast?.(message);
      return true;
    } catch (e) {
      setFormError(e.message);
      if (e.status === 409) await load(keepDraft);
      return false;
    } finally { setSaving(false); }
  };
  const save = () => {
    const body = {};
    if (status !== rec.status) body.status = status;
    if (ownerId !== (rec.owner_id || '')) body.ownerId = ownerId || null;
    if (followUp !== (rec.next_follow_up || '')) body.nextFollowUp = followUp || null;
    if (note.trim()) body.note = note;
    send(body, { keepDraft: false, message: 'Cambios guardados.' });
  };
  const searchQuotes = async (e) => {
    e.preventDefault(); setFormError('');
    try { setFound((await api.presupuestos(search.trim())).presupuestos); } catch (x) { setFormError(x.message); }
  };
  const link = async (presupuestoId) => {
    if (await send({ presupuestoId }, { keepDraft: true, message: presupuestoId ? 'Presupuesto vinculado.' : 'Presupuesto desvinculado.' })) { setFound(null); setSearch(''); }
  };

  const data = (label, value) => <><dt>{label}</dt><dd>{value || <span className="fin-muted">—</span>}</dd></>;

  return (
    <div className="fin-overlay is-drawer" onMouseDown={(e) => e.target === e.currentTarget && !saving && close()}>
      <aside ref={shell} tabIndex={-1} className="fin-drawer imb-drawer" role="dialog" aria-modal="true" aria-label="Ficha de la solicitud">
        <div className="fin-drawer-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong style={{ fontSize: 17 }}>{rec ? rec.full_name : 'Ficha de la solicitud'}</strong>
            {rec ? <span className="imb-sub">{[rec.municipality, fmtDateTime(rec.captured_at)].filter(Boolean).join(' · ')}</span> : null}
          </div>
          {rec ? <Status id={rec.status} /> : null}
          <button type="button" className="fin-iconbtn" aria-label="Cerrar la ficha" onClick={close}><i className="ri-close-line"></i></button>
        </div>
        <div className="fin-drawer-body">
          {error ? <ErrorBox message={error} onRetry={() => load()} /> : null}
          {!rec && !error ? <div className="fin-loading">Cargando la ficha…</div> : null}
          {rec ? (
            <>
              <div className="imb-head-actions"><ContactLinks phone={rec.phone} email={rec.email} variant="buttons" /></div>

              <section className="imb-section">
                <h3><i className="ri-flag-line"></i>Gestión comercial</h3>
                <p style={{ margin: '0 0 10px' }}><Qualification id={rec.qualification} /></p>
                <div className="imb-filter-grid" data-open="true">
                  <label className="fin-field"><span>Estado</span>
                    <select value={status} onChange={(e) => setStatus(e.target.value)}>{Object.entries(STATUS).map(([v, x]) => <option key={v} value={v}>{x.label}</option>)}</select></label>
                  <label className="fin-field"><span>Responsable comercial</span>
                    <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}><option value="">Sin asignar</option>
                      {rec.owner_id && !owners.some((o) => o.id === rec.owner_id) ? <option value={rec.owner_id}>{rec.owner_name}</option> : null}
                      {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
                  <label className="fin-field"><span>Próximo seguimiento</span><input type="date" value={followUp} onChange={(e) => setFollowUp(e.target.value)} /></label>
                </div>
                <label className="fin-field" style={{ marginTop: 12 }}><span>Añadir nota interna</span>
                  <textarea rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} /></label>
                {formError ? <p role="alert" style={{ color: '#A23B3B' }}>{formError}</p> : null}
                <div className="imb-head-actions" style={{ marginTop: 10 }}>
                  <button type="button" className="fin-btn is-primary" disabled={!dirty || saving} onClick={save}>{saving ? 'Guardando…' : 'Guardar'}</button>
                </div>
              </section>

              <section className="imb-section">
                <h3><i className="ri-home-gear-line"></i>Proyecto</h3>
                <dl className="imb-card-dl">
                  {data('Teléfono', rec.phone)}
                  {data('Correo', rec.email)}
                  {data('Tipo de inmueble', PROPERTY[rec.property_type])}
                  {data('Municipio', rec.municipality)}
                  {data('Superficie', rec.area_m2 ? `${rec.area_m2} m²` : null)}
                  {data('Presupuesto orientativo', BUDGET[rec.budget_band])}
                  {data('Inicio previsto', rec.start_date ? followDate(rec.start_date) : null)}
                  {data('Idioma', LANGUAGE[rec.language])}
                  {data('Entrada', INTAKE[rec.intake])}
                </dl>
                <p style={{ whiteSpace: 'pre-wrap' }}>{rec.message || <span className="fin-muted">Sin descripción.</span>}</p>
              </section>

              <section className="imb-section">
                <h3><i className="ri-megaphone-line"></i>Atribución</h3>
                <dl className="imb-card-dl">
                  {data('Canal', originInfo(rec.origin_kind).label)}
                  {data('Fuente', rec.origin_source ? sourceLabel(rec.origin_source) : null)}
                  {data('utm_source', rec.utm_source)}
                  {data('utm_medium', rec.utm_medium)}
                  {data('utm_campaign', rec.utm_campaign)}
                  {data('utm_content', rec.utm_content)}
                  {data('utm_term', rec.utm_term)}
                  {data('Página de entrada', rec.entry_url)}
                  {data('Referrer', rec.referrer)}
                  {data('Captado', fmtDateTime(rec.captured_at))}
                </dl>
              </section>

              <section className="imb-section">
                <h3><i className="ri-file-list-3-line"></i>Presupuesto u obra</h3>
                {rec.presupuesto_id ? (
                  <>
                    <p style={{ margin: '0 0 8px' }}>{rec.presupuesto
                      ? <><strong>{rec.presupuesto.ref}</strong> · {rec.presupuesto.title} · {rec.presupuesto.client_name} · {PRESUPUESTO_STATE[rec.presupuesto.state] || 'Sin versiones'}</>
                      : 'El presupuesto vinculado ya no existe.'}</p>
                    <div className="imb-head-actions">
                      <button type="button" className="fin-btn" onClick={() => leave(onOpenPresupuestos)}>Ir a Presupuestos y obras</button>
                      <button type="button" className="fin-btn is-ghost" disabled={saving} onClick={() => link(null)}>Desvincular</button>
                    </div>
                  </>
                ) : (
                  <>
                    <form onSubmit={searchQuotes} className="imb-searchrow">
                      <label className="fin-field"><span>Buscar por referencia, título o cliente</span><input type="search" value={search} maxLength={100} onChange={(e) => setSearch(e.target.value)} /></label>
                      <button type="submit" className="fin-btn">Buscar</button>
                    </form>
                    {found && !found.length ? <p className="fin-muted">No hay presupuestos libres que coincidan.</p> : null}
                    {found?.length ? (
                      <ul className="imb-timeline" style={{ marginTop: 10 }}>{found.map((p) => (
                        <li key={p.id}>
                          <span><strong>{p.ref}</strong> · {p.title} · {p.client_name}</span>
                          <span><button type="button" className="fin-btn" disabled={saving} onClick={() => link(p.id)}>Vincular</button></span>
                        </li>
                      ))}</ul>
                    ) : null}
                  </>
                )}
              </section>

              {rec.related.length ? (
                <section className="imb-section">
                  <h3><i className="ri-file-copy-line"></i>Otras solicitudes con el mismo teléfono o correo</h3>
                  <ul className="imb-timeline">{rec.related.map((r) => (
                    <li key={r.id}>
                      <span className="imb-when">{fmtDateTime(r.captured_at)} · {statusInfo(r.status).label}</span>
                      <span><button type="button" className="imb-link" onClick={() => leave(() => onOpen(r.id))}>{r.full_name}</button></span>
                    </li>
                  ))}</ul>
                </section>
              ) : null}

              <section className="imb-section">
                <h3><i className="ri-history-line"></i>Histórico</h3>
                <ul className="imb-timeline">{rec.events.map((e) => (
                  <li key={e.id}>
                    <span className="imb-when">{fmtDateTime(e.created_at)}{e.actor_label ? ` · ${e.actor_label}` : ''}</span>
                    <span>{eventText(e)}</span>
                    {e.note ? <span style={{ whiteSpace: 'pre-wrap' }}>{e.note}</span> : null}
                  </li>
                ))}</ul>
              </section>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
