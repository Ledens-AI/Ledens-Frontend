import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { Field, fmtDateTime } from './ui.jsx';
import { Badge, Dialog, Empty, ErrorBox } from '../finanzas/ui.jsx';

export const LEAD_STATUS = {
  nuevo_interesado: ['Nuevo interesado', '#E4E8F7', '#3E4D85'], pendiente_de_visita: ['Pendiente de visita', '#FFF1D6', '#7A4E0E'], visita_confirmada: ['Visita confirmada', '#DCF1E6', '#1F7A4D'],
  visita_realizada: ['Visita realizada', '#DCF1E6', '#1F7A4D'], oferta_recibida: ['Oferta recibida', '#F3E4F7', '#7A2E8A'], no_interesado: ['No interesado', '#EDEDEA', '#6B6B68'], operacion_cerrada: ['Operación cerrada', '#E4E8F7', '#3E4D85'],
};
const MODE = { contado: 'Al contado', hipoteca: 'Con hipoteca', condicionada_venta: 'Tras vender otro inmueble', valorando: 'Valorando opciones' };
const SAVINGS = { lt_50k: '< 50.000 €', '50k_75k': '50.000–75.000 €', '75k_100k': '75.000–100.000 €', '100k_150k': '100.000–150.000 €', gt_150k: '> 150.000 €', prefiero_comentarlo: 'Prefiere comentarlo' };
const MORTGAGE = { preaprobada: 'Preaprobada', solicitando: 'Solicitando', sin_consultar: 'Sin consultar' };
const TIME = { lt_30d: '< 30 días', '1_3m': '1–3 meses', '3_6m': '3–6 meses', gt_6m: '> 6 meses', explorando: 'Explorando' };

/** Interesados: consultas con su precualificación, consentimientos, origen y estado comercial (datos personales y económicos: solo administradores). */
export default function Interesados({ slug: initialSlug, toast, readOnly }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [slug, setSlug] = useState(initialSlug || '');
  const [estado, setEstado] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [props, setProps] = useState([]);
  const load = useCallback(() => api.leads({ inmueble: slug, estado }).then((r) => { setRows(r.consultas); setError(''); }, (e) => setError(e.message)), [slug, estado]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.list({ estado: 'all' }).then((r) => setProps(r.propiedades), () => {}); }, []);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (rows || []).filter((r) => !t || [r.full_name, r.email, r.phone].some((x) => String(x || '').toLowerCase().includes(t)));
  }, [rows, q]);

  const setStatus = async (r, status, note) => {
    try { await api.setLeadStatus(r.id, status, note); toast?.('Estado actualizado'); setOpen(null); load(); } catch (e) { toast?.(e.message); }
  };
  return (
    <div className="fin">
      <header className="fin-page-head"><h1>Interesados</h1><p>Personas que han pedido información o una visita. Contiene datos personales y económicos: úsalos solo para gestionar la operación.</p></header>
      <div className="fin-card is-flush">
        <div className="fin-card-head fin-pad"><div className="fin-filters">
          <Field label="Inmueble" id="il-p"><select id="il-p" value={slug} onChange={(e) => setSlug(e.target.value)}><option value="">Todos</option>{props.map((p) => <option key={p.id} value={p.slug}>{p.titleEs || p.internalTitle || p.reference}</option>)}</select></Field>
          <Field label="Estado" id="il-e"><select id="il-e" value={estado} onChange={(e) => setEstado(e.target.value)}><option value="">Todos</option>{Object.entries(LEAD_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Buscar" id="il-q"><input id="il-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nombre, correo o teléfono" /></Field>
        </div></div>
        {error && !rows ? <ErrorBox message={error} onRetry={load} /> : !rows ? <p className="fin-muted inma-pad" role="status">Cargando…</p>
          : shown.length === 0 ? <Empty icon="ri-user-heart-line" title="Sin interesados" text="Cuando alguien pida información desde la web aparecerá aquí." />
          : (
            <div className="fin-table-wrap"><table className="fin-table">
              <thead><tr><th>Persona</th><th>Inmueble</th><th>Compra</th><th>Plazo</th><th>Visita</th><th>Origen</th><th>Estado</th><th>Recibida</th></tr></thead>
              <tbody>
                {shown.map((r) => {
                  const s = LEAD_STATUS[r.status] || [r.status, '#EDEDEA', '#3A3A38'];
                  return (
                    <tr key={r.id}>
                      <td><button type="button" className="fin-link" onClick={() => setOpen(r)}>{r.full_name}</button><div className="fin-muted">{r.email}</div><div className="fin-muted">{r.phone}</div></td>
                      <td>{r.slug}</td>
                      <td>{MODE[r.purchase_mode] || '—'}</td><td>{TIME[r.purchase_timeframe] || '—'}</td>
                      <td>{r.visit_starts_at ? fmtDateTime(r.visit_starts_at) : <span className="fin-muted">Sin visita</span>}</td>
                      <td>{r.utm_source ? `${r.utm_source}${r.utm_medium ? ` / ${r.utm_medium}` : ''}` : r.referrer ? 'Referido' : 'Directo'}{r.utm_campaign ? <div className="fin-muted">{r.utm_campaign}</div> : null}</td>
                      <td><Badge bg={s[1]} fg={s[2]}>{s[0]}</Badge></td>
                      <td className="fin-nowrap">{fmtDateTime(r.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          )}
      </div>
      {open && <Detalle r={open} readOnly={readOnly} onClose={() => setOpen(null)} onSave={setStatus} />}
    </div>
  );
}

function Detalle({ r, onClose, onSave, readOnly }) {
  const [status, setStatus] = useState(r.status);
  const [note, setNote] = useState(r.internal_note || '');
  const consent = (k) => (r.consents?.[k] === 'granted' ? 'Sí' : r.consents?.[k] ? 'No' : '—');
  return (
    <Dialog title={r.full_name} onClose={onClose} wide
      actions={<><button type="button" className="fin-btn" onClick={onClose}>Cerrar</button>{!readOnly && <button type="button" className="fin-btn is-primary" onClick={() => onSave(r, status, note)}>Guardar</button>}</>}>
      <dl className="inma-summary">
        <div><dt>Correo</dt><dd><a href={`mailto:${r.email}`}>{r.email}</a></dd></div>
        <div><dt>Teléfono</dt><dd><a href={`tel:${r.phone}`}>{r.phone}</a></dd></div>
        <div><dt>Idioma</dt><dd>{r.language === 'en' ? 'Inglés' : 'Español'}</dd></div>
        <div><dt>Forma de compra</dt><dd>{MODE[r.purchase_mode] || '—'}</dd></div>
        <div><dt>Ahorros</dt><dd>{SAVINGS[r.savings_range] || '—'}</dd></div>
        <div><dt>Financiación</dt><dd>{MORTGAGE[r.mortgage_status] || '—'}</dd></div>
        <div><dt>Plazo</dt><dd>{TIME[r.purchase_timeframe] || '—'}</dd></div>
        <div><dt>Avisos de inmuebles (consentimiento)</dt><dd>{consent('property_alerts')}</dd></div>
        <div><dt>Comunicaciones de reformas (consentimiento)</dt><dd>{consent('renovation_marketing')}</dd></div>
        <div><dt>Origen</dt><dd>{[r.utm_source, r.utm_medium, r.utm_campaign, r.utm_content].filter(Boolean).join(' / ') || r.referrer || 'Directo'}</dd></div>
      </dl>
      <div className="inma-grid">
        <Field label="Estado comercial" id="ld-s"><select id="ld-s" value={status} onChange={(e) => setStatus(e.target.value)} disabled={readOnly}>{Object.entries(LEAD_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Nota interna" id="ld-n" wide><textarea id="ld-n" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} disabled={readOnly} /></Field>
      </div>
    </Dialog>
  );
}
