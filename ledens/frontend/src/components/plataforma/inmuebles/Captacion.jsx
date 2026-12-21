import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { BUYER_TYPE, MODE, TIMEFRAME, originKindInfo, pct, sourceLabel } from './format.js';
import { num } from '../finanzas/format.js';
import { ErrorBox, Kpi } from '../finanzas/ui.jsx';

function Bars({ rows, second }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <ul className="imb-bars">
      {rows.map((r) => (
        <li key={r.label}>
          <span>{r.label}</span>
          <span className={'imb-bars-track' + (second ? ' is-second' : '')} aria-hidden="true"><span style={{ width: `${(r.n / max) * 100}%` }}></span></span>
          <span className="imb-bars-val">{num(r.n)}{r.extra ? <span className="imb-sub" style={{ display: 'inline', marginLeft: 6 }}>{r.extra}</span> : null}</span>
        </li>
      ))}
    </ul>
  );
}

/* Captación: de dónde llegan los interesados y qué piden. Sin tasas de conversión (no hay un número
 * fiable de visitantes). Cada gráfico dice si cuenta contactos únicos o consultas. */
export default function Captacion() {
  const [f, setF] = useState({ inmueble: '', desde: '', hasta: '' });
  const [data, setData] = useState(null), [options, setOptions] = useState({ properties: [] });
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);

  useEffect(() => { api.options().then(setOptions, () => {}); }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError('');
    api.stats(f).then((d) => { if (!cancelled) { setData(d); setLoading(false); } }, (e) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [f, reload]);

  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const sc = data?.scope;
  const sources = (data?.by_source || []).map((s) => ({ label: sourceLabel(s.source), n: s.contacts, extra: s.inquiries !== s.contacts ? `${num(s.inquiries)} consultas` : '' }));
  const visits = (data?.by_source || []).filter((s) => s.confirmed_visits > 0).map((s) => ({ label: sourceLabel(s.source), n: s.confirmed_visits }));
  const types = (data?.buyer_types || []).map((m) => ({ label: BUYER_TYPE[m.value]?.label || m.value, n: m.contacts, extra: m.inquiries !== m.contacts ? `${num(m.inquiries)} consultas` : '' }));
  const kinds = (data?.by_kind || []).map((k) => ({ label: originKindInfo(k.kind).label, n: k.contacts, extra: k.inquiries !== k.contacts ? `${num(k.inquiries)} consultas` : '' }));
  const campaigns = (data?.by_campaign || []).map((c) => ({
    label: [sourceLabel(c.source), c.medium !== '—' ? c.medium : null, c.campaign !== '—' ? c.campaign : null].filter(Boolean).join(' · '),
    n: c.contacts, extra: c.inquiries !== c.contacts ? `${num(c.inquiries)} consultas` : '',
  }));
  const modes = (data?.purchase_modes || []).map((m) => ({ label: MODE[m.value]?.label || m.value, n: m.contacts, extra: m.inquiries !== m.contacts ? `${num(m.inquiries)} consultas` : '' }));
  const times = (data?.timeframes || []).map((m) => ({ label: TIMEFRAME[m.value]?.[1] || m.value, n: m.contacts, extra: m.inquiries !== m.contacts ? `${num(m.inquiries)} consultas` : '' }));
  const hasAny = !!sc && sc.inquiries > 0;
  // Llamadas: embudo operativo de la base de datos propia. No se mezcla con las visitas presenciales ni se envía a analítica de terceros.
  const calls = data?.calls;
  const callSources = (calls?.by_source || []).map((s) => ({ label: sourceLabel(s.source), n: s.with_request, extra: `${num(s.confirmed)} confirmadas · ${num(s.converted)} → visita${s.pct !== null && s.pct !== undefined ? ` (${pct(s.pct)})` : ''}` }));

  return (
    <div className="fin-stack">
      <div className="fin-card">
        <div className="imb-filter-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
          <label className="fin-field"><span>Inmueble</span>
            <select value={f.inmueble} onChange={set('inmueble')}><option value="">Todos</option>
              {options.properties.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}</select></label>
          <label className="fin-field"><span>Captados desde</span><input type="date" value={f.desde} onChange={set('desde')} /></label>
          <label className="fin-field"><span>Captados hasta</span><input type="date" value={f.hasta} onChange={set('hasta')} /></label>
          <button type="button" className="fin-btn is-ghost" disabled={!f.inmueble && !f.desde && !f.hasta} onClick={() => setF({ inmueble: '', desde: '', hasta: '' })}><i className="ri-close-line"></i>Limpiar filtros</button>
        </div>
      </div>

      {error ? <ErrorBox message={error} onRetry={() => setReload((n) => n + 1)} /> : null}
      {loading && !data ? <div className="fin-card fin-muted">Calculando…</div> : null}

      {data && !error ? (
        <>
          <div className="fin-kpis">
            <Kpi label="Contactos únicos" icon="ri-group-line" value={num(sc.contacts)} hint="Cada persona cuenta una vez" />
            <Kpi label="Consultas a inmuebles" icon="ri-home-4-line" value={num(sc.inquiries)} hint="Una persona puede consultar varios" />
            <Kpi label="Aceptan avisos de inmuebles" icon="ri-notification-3-line" value={pct(data.consents.property_alerts.pct)} hint={`${num(data.consents.property_alerts.granted)} de ${num(sc.contacts)} contactos`} />
            <Kpi label="Aceptan marketing de reformas" icon="ri-tools-line" value={pct(data.consents.renovation_marketing.pct)} hint={`${num(data.consents.renovation_marketing.granted)} de ${num(sc.contacts)} contactos`} />
          </div>
          {calls ? (
            <>
              <h3 className="imb-h3" style={{ margin: '4px 0 0' }}>Llamadas telefónicas</h3>
              <div className="fin-kpis">
                <Kpi label="Llamadas solicitadas" icon="ri-phone-line" value={num(calls.requests)} hint={`${num(calls.with_request)} interesados`} />
                <Kpi label="Llamadas confirmadas" icon="ri-calendar-check-line" value={num(calls.confirmed)} hint="Interesados con una reserva en Cal.com" />
                <Kpi label="Llamadas realizadas" icon="ri-check-double-line" value={num(calls.done)} hint="Resultado apuntado por el equipo" />
                <Kpi label="No atendidas" icon="ri-phone-fill" value={num(calls.no_answer)} hint="Resultado apuntado por el equipo" />
                <Kpi label="Visitas presenciales confirmadas" icon="ri-home-smile-line" value={num(calls.viewings_confirmed)} hint="Aparte de las llamadas" />
                <Kpi label="De llamada a visita" icon="ri-route-line" value={pct(calls.call_to_visit.pct)} hint={`${num(calls.call_to_visit.converted)} de ${num(calls.call_to_visit.calls)} con llamada confirmada reservaron visita`} />
              </div>
              <div className="fin-card"><h3 className="imb-h3">Llamadas por plataforma de origen</h3>
                {callSources.length ? <Bars rows={callSources} /> : <p className="fin-muted">Todavía no hay llamadas solicitadas.</p>}
                <p className="imb-footnote">Interesados que pidieron una llamada, por origen efectivo; al lado, cuántos tienen una llamada confirmada y cuántos de ellos reservaron después una visita presencial. Es un recuento operativo de la base de datos de Ledens: no se envía a ninguna herramienta de analítica.</p></div>
            </>
          ) : null}
          {!hasAny ? <div className="fin-card fin-muted">No hay interesados con estos filtros.</div> : (
            <div className="plat-cols" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16, alignItems: 'start' }}>
              <div className="fin-card"><h3 className="imb-h3">Interesados por origen del tráfico</h3>
                <Bars rows={sources} /><p className="imb-footnote">Contactos únicos por origen efectivo: la fuente (utm_source), la web que lo refirió, «Directo» (entró sin campaña ni referencia) o «Desconocido» (no se pudo capturar el origen). Lo asignado a mano sustituye a lo capturado.</p></div>
              <div className="fin-card"><h3 className="imb-h3">Tipo de tráfico</h3>
                <Bars rows={kinds} second /><p className="imb-footnote">Campaña (enlace con utm), referido (llega desde otra web), directo y desconocido son cosas distintas: «desconocido» es atribución que falta, no tráfico directo.</p></div>
              <div className="fin-card"><h3 className="imb-h3">Campañas</h3>
                {campaigns.length ? <Bars rows={campaigns} /> : <p className="fin-muted">Todavía no hay interesados que vengan de una campaña.</p>}
                <p className="imb-footnote">Fuente · medio · campaña (utm), contactos únicos.</p></div>
              <div className="fin-card"><h3 className="imb-h3">Visitas confirmadas por origen</h3>
                {visits.length ? <Bars rows={visits} second /> : <p className="fin-muted">Todavía no hay visitas confirmadas.</p>}
                <p className="imb-footnote">Consultas con una visita confirmada en Cal.com.</p></div>
              <div className="fin-card"><h3 className="imb-h3">Particulares e inmobiliarias</h3>
                <Bars rows={types} /><p className="imb-footnote">Contactos únicos; las consultas, si difieren, se indican al lado.</p></div>
              <div className="fin-card"><h3 className="imb-h3">Modalidad de compra</h3>
                <Bars rows={modes} /><p className="imb-footnote">Contactos únicos; las consultas, si difieren, se indican al lado. Solo cuentan los particulares que han precualificado; las inmobiliarias no responden esta parte.</p></div>
              <div className="fin-card"><h3 className="imb-h3">Plazo de compra</h3>
                <Bars rows={times} second /><p className="imb-footnote">Contactos únicos; datos declarados por el interesado.</p></div>
            </div>
          )}
          <p className="imb-footnote">No se muestran tasas de conversión sobre visitantes: aún no hay un recuento fiable de ellos (la única proporción, de llamada a visita, es sobre interesados con llamada confirmada). Los porcentajes de consentimiento se calculan sobre contactos únicos.</p>
        </>
      ) : null}
    </div>
  );
}
