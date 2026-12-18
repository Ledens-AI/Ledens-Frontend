import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { Field, fmtDateTime } from './ui.jsx';
import { Badge, Empty, ErrorBox } from '../finanzas/ui.jsx';

const STATUS = { confirmed: ['Confirmada', '#DCF1E6', '#1F7A4D'], cancelled: ['Cancelada', '#F7E3E3', '#9B2C2C'], rescheduled: ['Reprogramada', '#FFF1D6', '#7A4E0E'], conflict: ['Conflicto', '#F7E3E3', '#9B2C2C'] };

/** Visitas: reservas de Cal.com reflejadas por el webhook (la agenda sigue siendo la de Cal.com). */
export default function Visitas({ slug: initialSlug }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [slug, setSlug] = useState(initialSlug || '');
  const [estado, setEstado] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [props, setProps] = useState([]);
  const load = useCallback(() => api.visits({ inmueble: slug, estado, desde, hasta }).then((r) => { setRows(r.visitas); setError(''); }, (e) => setError(e.message)), [slug, estado, desde, hasta]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.list({ estado: 'all' }).then((r) => setProps(r.propiedades), () => {}); }, []);
  const now = Date.now();
  return (
    <div className="fin">
      <header className="fin-page-head"><h1>Visitas</h1><p>Visitas reservadas por los interesados a través de Cal.com. Para reprogramar o cancelar, usa el enlace de gestión de cada visita.</p></header>
      <div className="fin-card is-flush">
        <div className="fin-card-head fin-pad"><div className="fin-filters">
          <Field label="Inmueble" id="vl-p"><select id="vl-p" value={slug} onChange={(e) => setSlug(e.target.value)}><option value="">Todos</option>{props.map((p) => <option key={p.id} value={p.slug}>{p.titleEs || p.internalTitle || p.reference}</option>)}</select></Field>
          <Field label="Estado" id="vl-e"><select id="vl-e" value={estado} onChange={(e) => setEstado(e.target.value)}><option value="">Todos</option>{Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Desde" id="vl-d"><input id="vl-d" type="date" value={desde} onChange={(e) => setDesde(e.target.value)} /></Field>
          <Field label="Hasta" id="vl-h"><input id="vl-h" type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} /></Field>
        </div></div>
        {error && !rows ? <ErrorBox message={error} onRetry={load} /> : !rows ? <p className="fin-muted inma-pad" role="status">Cargando…</p>
          : rows.length === 0 ? <Empty icon="ri-calendar-check-line" title="Sin visitas" text="Las visitas reservadas desde la web aparecerán aquí." />
          : (
            <div className="fin-table-wrap"><table className="fin-table">
              <thead><tr><th>Fecha y hora (Madrid)</th><th>Inmueble</th><th>Persona</th><th>Estado</th><th><span className="fin-sr">Gestionar</span></th></tr></thead>
              <tbody>
                {rows.map((v) => {
                  const s = STATUS[v.status] || [v.status, '#EDEDEA', '#3A3A38'];
                  const past = new Date(v.starts_at).getTime() < now;
                  return (
                    <tr key={v.id} className={past && v.status === 'confirmed' ? 'is-inactive' : ''}>
                      <td className="fin-nowrap"><strong>{fmtDateTime(v.starts_at)}</strong>{past && v.status === 'confirmed' ? <div className="fin-muted">Ya realizada o pasada</div> : null}</td>
                      <td>{v.reference || v.slug}<div className="fin-muted">{v.slug}</div></td>
                      <td>{v.full_name}<div className="fin-muted">{v.email} · {v.phone}</div></td>
                      <td><Badge bg={s[1]} fg={s[2]}>{s[0]}</Badge></td>
                      <td>{v.manage_url ? <a className="fin-btn is-small" href={v.manage_url} target="_blank" rel="noopener noreferrer">Gestionar en Cal.com <i className="ri-external-link-line" aria-hidden="true"></i></a> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          )}
      </div>
    </div>
  );
}
