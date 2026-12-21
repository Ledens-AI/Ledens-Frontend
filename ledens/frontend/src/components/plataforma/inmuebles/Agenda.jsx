import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { BuyerBadge, ContactLinks } from './parts.jsx';
import Ficha from './Ficha.jsx';
import { dayLabel, fmtTime, visitInfo } from './format.js';
import { num } from '../finanzas/format.js';
import { Badge, Empty, ErrorBox } from '../finanzas/ui.jsx';

const RANGES = [['hoy', 'Hoy'], ['manana', 'Mañana'], ['semana', 'Esta semana'], ['proximas', 'Próximas semanas'], ['todas', 'Todas']];

/* Agenda de visitas: las citas vigentes que Cal.com ha comunicado (tabla marketing.appointments), por día
 * y en hora de Madrid. No reserva, no mueve ni cancela nada: eso se hace en Cal.com. */
export default function Agenda({ toast, readOnly, inmueble = '' }) {
  const [range, setRange] = useState('semana'), [property, setProperty] = useState(inmueble);
  const [data, setData] = useState(null), [options, setOptions] = useState({ properties: [] });
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  const [open, setOpen] = useState(null);

  useEffect(() => { api.options().then(setOptions, () => {}); }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError('');
    api.visits({ rango: range, inmueble: property })
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } }, (e) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [range, property, reload]);

  const citas = data?.citas || [];
  const days = [];
  for (const c of citas) {
    const last = days[days.length - 1];
    if (last && last.day === c.day) last.items.push(c); else days.push({ day: c.day, items: [c] });
  }
  const counts = data?.contadores;
  const now = Date.now();

  return (
    <div className="fin-stack">
      <div className="fin-card">
        <div className="imb-searchrow">
          <div className="imb-tabs fin-segmented" role="group" aria-label="Periodo de la agenda">
            {RANGES.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={range === id} className={range === id ? 'is-on' : ''} onClick={() => setRange(id)}>
                {label}{counts && id !== 'todas' ? ` (${num(counts[id])})` : ''}
              </button>
            ))}
          </div>
          <label className="fin-field" style={{ flex: '0 1 260px' }}><span>Inmueble</span>
            <select value={property} onChange={(e) => setProperty(e.target.value)}><option value="">Todos</option>
              {options.properties.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}</select></label>
          <button type="button" className="fin-btn" onClick={() => setReload((n) => n + 1)} disabled={loading}><i className="ri-refresh-line"></i>Actualizar</button>
        </div>
        <p className="imb-footnote">Horas de Madrid. Las visitas se reservan, mueven y cancelan en Cal.com; esta agenda solo las refleja.</p>
      </div>

      {error ? <ErrorBox message={error} onRetry={() => setReload((n) => n + 1)} /> : null}
      {loading && !data ? <div className="fin-card fin-muted">Cargando la agenda…</div> : null}
      {data && !error && !days.length ? (
        <div className="fin-card"><Empty icon="ri-calendar-line" title="No hay visitas en este periodo" text="Cuando alguien reserve una visita en Cal.com aparecerá aquí." /></div>
      ) : null}

      <div className="imb-agenda" aria-busy={loading}>
        {days.map((d) => (
          <section key={d.day} className="imb-day">
            <h2>{dayLabel(d.day, data.hoy)}<span className="fin-muted" style={{ fontWeight: 400, fontSize: 13 }}>{d.day.split('-').reverse().join('/')} · {d.items.length} {d.items.length === 1 ? 'visita' : 'visitas'}</span></h2>
            <ul className="imb-day-list">
              {d.items.map((c) => {
                const v = visitInfo(c.status);
                const past = new Date(c.ends_at || c.starts_at).getTime() < now;
                return (
                  <li key={c.id} className={'imb-visit' + (past ? ' is-past' : '') + (c.status === 'conflict' ? ' is-conflict' : '')}>
                    <span className="imb-time">{fmtTime(c.starts_at)}</span>
                    <div className="imb-visit-main">
                      <button type="button" className="imb-link" onClick={() => setOpen({ id: c.inquiry_id })}>{c.full_name}</button>
                      <span className="imb-sub">{c.agency_name ? `${c.agency_name} · ` : ''}{c.property_title} · {c.phone}</span>
                      <span className="imb-visit-meta"><BuyerBadge r={c} /><Badge bg={v.bg} fg={v.fg} icon={v.icon}>{v.label}</Badge>{past ? <span className="fin-muted" style={{ fontSize: 12 }}>Ya pasada</span> : null}</span>
                    </div>
                    <ContactLinks phone={c.phone} />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      {open ? <Ficha id={open.id} readOnly={readOnly} toast={toast} onClose={() => setOpen(null)} onChanged={() => setReload((n) => n + 1)} /> : null}
    </div>
  );
}
