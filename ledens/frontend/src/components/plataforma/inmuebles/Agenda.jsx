import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { BuyerBadge, ContactLinks } from './parts.jsx';
import Ficha from './Ficha.jsx';
import { CALL_OUTCOME_ACTIONS, apptKindInfo, callStateInfo, dayLabel, fmtTime, visitInfo } from './format.js';
import { num } from '../finanzas/format.js';
import { Badge, Empty, ErrorBox } from '../finanzas/ui.jsx';

const RANGES = [['hoy', 'Hoy'], ['manana', 'Mañana'], ['semana', 'Esta semana'], ['proximas', 'Próximas semanas'], ['todas', 'Todas'], ['sin_resultado', 'Llamadas sin resultado']];
const TYPES = [['', 'Todas las citas'], ['visita', 'Visitas presenciales'], ['llamada', 'Llamadas']];

/* Agenda: visitas presenciales y llamadas telefónicas vigentes que Cal.com ha comunicado (tabla marketing.appointments),
 * por día y en hora de Madrid. No reserva, no mueve ni cancela nada y no calcula huecos ni conflictos: eso es de Cal.com.
 * En las llamadas el equipo puede apuntar cómo fue (realizada / no atendida) y abrir la ficha para la nota. */
export default function Agenda({ toast, readOnly, inmueble = '' }) {
  const [range, setRange] = useState('semana'), [property, setProperty] = useState(inmueble), [type, setType] = useState('');
  const [data, setData] = useState(null), [options, setOptions] = useState({ properties: [] });
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  const [open, setOpen] = useState(null);
  const [busyId, setBusyId] = useState(''), [actionError, setActionError] = useState('');

  useEffect(() => { api.options().then(setOptions, () => {}); }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError('');
    api.visits({ rango: range, inmueble: property, tipo: type })
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } }, (e) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [range, property, type, reload]);

  const citas = data?.citas || [];
  const days = [];
  for (const c of citas) {
    const last = days[days.length - 1];
    if (last && last.day === c.day) last.items.push(c); else days.push({ day: c.day, items: [c] });
  }
  const counts = data?.contadores;
  const now = Date.now();
  const byType = data?.por_tipo;

  // Resultado de una llamada desde la propia agenda: solo cambia lo que apunta el equipo, nunca la reserva de Cal.com.
  const setOutcome = async (c, outcome, label) => {
    setBusyId(c.id); setActionError('');
    try {
      const r = await api.setAppointment(c.id, { outcome, updatedAt: c.updated_at });
      toast?.(r.changed ? `Llamada marcada como «${label.toLowerCase()}».` : 'Sin cambios que guardar.');
      setReload((n) => n + 1);
    } catch (e) {
      setActionError(e.message);
      if (e.status === 409) setReload((n) => n + 1);
    } finally { setBusyId(''); }
  };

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
          <div className="imb-tabs fin-segmented" role="group" aria-label="Tipo de cita">
            {TYPES.map(([id, label]) => (
              <button key={id || 'todas'} type="button" aria-pressed={type === id} className={type === id ? 'is-on' : ''} onClick={() => setType(id)}>
                {label}{byType ? ` (${num(id ? byType[id] : byType.visita + byType.llamada)})` : ''}
              </button>
            ))}
          </div>
          <label className="fin-field" style={{ flex: '0 1 260px' }}><span>Inmueble</span>
            <select value={property} onChange={(e) => setProperty(e.target.value)}><option value="">Todos</option>
              {options.properties.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}</select></label>
          <button type="button" className="fin-btn" onClick={() => setReload((n) => n + 1)} disabled={loading}><i className="ri-refresh-line"></i>Actualizar</button>
        </div>
        <p className="imb-footnote">Horas de Madrid. Las visitas y las llamadas se reservan, mueven y cancelan en Cal.com, que también gestiona la disponibilidad y los solapes; esta agenda solo las refleja. «Llamadas sin resultado» son las de los últimos 30 días que ya han pasado y nadie ha marcado como realizadas o no atendidas.</p>
        {actionError ? <div className="fin-error-inline" role="alert">{actionError}</div> : null}
      </div>

      {error ? <ErrorBox message={error} onRetry={() => setReload((n) => n + 1)} /> : null}
      {loading && !data ? <div className="fin-card fin-muted">Cargando la agenda…</div> : null}
      {data && !error && !days.length ? (
        <div className="fin-card"><Empty icon="ri-calendar-line" title="No hay citas en este periodo" text="Cuando alguien reserve una visita o una llamada en Cal.com aparecerá aquí." /></div>
      ) : null}

      <div className="imb-agenda" aria-busy={loading}>
        {days.map((d) => (
          <section key={d.day} className="imb-day">
            <h2>{dayLabel(d.day, data.hoy)}<span className="fin-muted" style={{ fontWeight: 400, fontSize: 13 }}>{d.day.split('-').reverse().join('/')} · {d.items.length} {d.items.length === 1 ? 'cita' : 'citas'}</span></h2>
            <ul className="imb-day-list">
              {d.items.map((c) => {
                const call = c.kind === 'phone_call';
                const k = apptKindInfo(c.kind);
                const v = call ? callStateInfo(c.call_state) : visitInfo(c.status);
                const past = new Date(c.ends_at || c.starts_at).getTime() < now;
                const started = new Date(c.starts_at).getTime() <= now;
                return (
                  <li key={c.id} className={'imb-visit' + (call ? ' is-call' : '') + (past && !(call && c.status === 'confirmed' && !c.outcome) ? ' is-past' : '') + (c.status === 'conflict' ? ' is-conflict' : '')} style={{ borderLeft: `4px solid ${k.band}` }}>
                    <span className="imb-time">{fmtTime(c.starts_at)}</span>
                    <div className="imb-visit-main">
                      <button type="button" className="imb-link" onClick={() => setOpen({ id: c.inquiry_id, focus: call ? 'llamadas' : 'visitas' })}>{c.full_name}</button>
                      <span className="imb-sub">{c.agency_name ? `${c.agency_name} · ` : ''}{c.property_title} · {c.phone}</span>
                      <span className="imb-visit-meta">
                        <Badge bg={k.bg} fg={k.fg} icon={k.icon}>{k.label}</Badge>
                        {call ? null : <BuyerBadge r={c} />}
                        <Badge bg={v.bg} fg={v.fg} icon={v.icon}>{v.label}</Badge>
                        {past && !c.outcome ? <span className="fin-muted" style={{ fontSize: 12 }}>Ya pasada</span> : null}
                      </span>
                      {call && c.call_reason ? <span className="imb-sub" style={{ whiteSpace: 'pre-wrap' }}>Motivo: «{c.call_reason}»</span> : null}
                      {call && c.internal_note ? <span className="imb-sub" style={{ whiteSpace: 'pre-wrap' }}><i className="ri-sticky-note-line"></i> {c.internal_note}</span> : null}
                      {call && !readOnly && c.status === 'confirmed' ? (
                        <span className="imb-call-actions" role="group" aria-label={`Resultado de la llamada con ${c.full_name}`}>
                          {CALL_OUTCOME_ACTIONS.filter(([id]) => id !== 'cancelled').map(([id, label, icon]) => (
                            <button key={id} type="button" className="fin-btn" aria-pressed={c.outcome === id} disabled={busyId === c.id || !started || c.outcome === id}
                              title={!started ? 'La llamada todavía no ha empezado' : undefined} onClick={() => setOutcome(c, id, label)}><i className={icon}></i>{label}</button>
                          ))}
                          <button type="button" className="fin-btn is-ghost" onClick={() => setOpen({ id: c.inquiry_id, focus: 'llamadas' })}><i className="ri-sticky-note-line"></i>Nota</button>
                        </span>
                      ) : null}
                    </div>
                    {call ? <ContactLinks phone={c.phone} variant="buttons" /> : <ContactLinks phone={c.phone} />}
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
