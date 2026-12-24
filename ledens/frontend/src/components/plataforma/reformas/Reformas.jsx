import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import Ficha from './Ficha.jsx';
import { Qualification, Status } from './parts.jsx';
import { BUDGET, EMPTY_FILTERS, ORIGIN, PROPERTY, QUALIFICATION, STATUS, followDate, originInfo } from './format.js';
import { ContactLinks } from '../inmuebles/parts.jsx';
import { fmtDate, fmtTime, pct, sourceLabel, telUrl } from '../inmuebles/format.js';
import { num } from '../finanzas/format.js';
import { Empty, ErrorBox, Kpi, Pager } from '../finanzas/ui.jsx';
import '../../../styles/finanzas.css';
import '../../../styles/inmueblesAdmin.css';

/* Captación de reformas en /plataforma (lazy; solo administradores): indicadores, filtros, listado y ficha
 * de las solicitudes del formulario «valoración de mi proyecto». Todo lo calcula el servidor. Los datos
 * personales solo viven en memoria: ni localStorage ni la URL. */
const PAGE_SIZE = 25;
const SORTS = [['prioridad', 'Prioridad (rango objetivo primero)'], ['captacion', 'Captación (más reciente)'], ['seguimiento', 'Próximo seguimiento'], ['estado', 'Estado comercial']];

const Origin = ({ r }) => (
  <>
    {originInfo(r.origin_kind).label}
    {r.origin_source ? <span className="imb-sub">{sourceLabel(r.origin_source)}{r.utm_campaign ? ` · ${r.utm_campaign}` : ''}</span> : null}
  </>
);
const FollowUp = ({ r }) => (r.next_follow_up
  ? <span className="fin-nowrap" style={r.follow_up_overdue ? { color: '#A23B3B', fontWeight: 700 } : undefined}>{followDate(r.next_follow_up)}{r.follow_up_overdue ? <span className="imb-sub">vencido</span> : null}</span>
  : <span className="fin-muted">—</span>);

function Breakdown({ title, rows, label }) {
  return (
    <div className="fin-card is-flush">
      <div className="fin-card-head" style={{ padding: '14px 16px 0' }}><h2>{title}</h2></div>
      {rows.length === 0 ? <p className="fin-muted" style={{ padding: '0 16px 16px' }}>Sin datos en este periodo.</p> : (
        <div className="fin-table-wrap"><table className="fin-table">
          <thead><tr><th>{title}</th><th>Leads</th><th>En rango</th><th>Obras</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}><td>{label(r)}</td><td>{num(r.leads)}</td><td>{num(r.in_range)}</td><td>{num(r.won)}</td></tr>)}</tbody>
        </table></div>
      )}
    </div>
  );
}

export default function Reformas({ viewAs, toast, leadId, onLeadOpened, onOpenPresupuestos }) {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [search, setSearch] = useState('');
  const [orden, setOrden] = useState('prioridad');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null), [summary, setSummary] = useState(null);
  const [options, setOptions] = useState({ municipalities: [], sources: [], owners: [] });
  const [error, setError] = useState(''), [summaryError, setSummaryError] = useState(''), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  const [open, setOpen] = useState(leadId || null);
  const [health, setHealth] = useState(null);
  const [showFilters, setShowFilters] = useState(() => (typeof window === 'undefined' || !window.matchMedia ? true : window.matchMedia('(min-width: 901px)').matches));
  useEffect(() => { if (leadId) onLeadOpened?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const t = setTimeout(() => { setFilters((f) => (f.q === search.trim() ? f : { ...f, q: search.trim() })); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  const key = JSON.stringify(filters);

  useEffect(() => { if (!viewAs) api.options().then(setOptions, () => {}); }, [viewAs, reload]);
  useEffect(() => { if (!viewAs) api.status().then(setHealth, () => setHealth(null)); }, [viewAs, reload]);
  useEffect(() => {
    if (viewAs) return undefined;
    let cancelled = false;
    setLoading(true); setError('');
    api.list({ ...filters, orden, pagina: page, tam: PAGE_SIZE })
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } }, (e) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [viewAs, key, orden, page, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (viewAs) return undefined;
    let cancelled = false;
    setSummaryError('');
    api.summary(filters).then((d) => { if (!cancelled) setSummary(d); }, (e) => { if (!cancelled) { setSummary(null); setSummaryError(e.message); } });
    return () => { cancelled = true; };
  }, [viewAs, key, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const head = (
    <div className="fin-page-head">
      <h1>Captación de reformas</h1>
      <p>Solicitudes de valoración recibidas desde la web: cualificación, origen, estado comercial y seguimiento.</p>
    </div>
  );
  if (viewAs) {
    return (
      <div className="fin-stack">{head}
        <div className="fin-card imb-notice"><i className="ri-eye-line"></i><span>Estás en «Ver como»: los datos de los leads solo se muestran con tu propia sesión de administrador.</span></div>
      </div>
    );
  }

  const setFilter = (k) => (e) => { const v = e.target.value; setFilters((f) => ({ ...f, [k]: v })); setPage(1); };
  const nFilters = Object.entries(filters).filter(([k, v]) => k !== 'q' && v).length;
  const anyFilter = nFilters > 0 || filters.q !== '';
  const clear = () => { setFilters(EMPTY_FILTERS); setSearch(''); setPage(1); };
  const toggle = (k, v) => () => { setFilters((f) => ({ ...f, [k]: f[k] === v ? '' : v })); setPage(1); };
  const refresh = () => setReload((n) => n + 1);
  const s = summary;
  const rows = data?.leads || [];
  const problems = health ? [
    health.avisosAtascados ? `${num(health.avisosAtascados)} sin entregar desde hace más de una hora` : null,
    health.leadsSinAviso ? `${num(health.leadsSinAviso)} solicitudes todavía sin aviso encolado` : null,
    health.respaldoSinImportar ? `${num(health.respaldoSinImportar)} solicitudes de respaldo sin importar` : null,
  ].filter(Boolean) : [];
  const n = (v) => (s ? num(v) : '…');
  const select = (k, label, entries, all = 'Todos') => (
    <label className="fin-field"><span>{label}</span>
      <select value={filters[k]} onChange={setFilter(k)}><option value="">{all}</option>{entries.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
  );

  return (
    <div className="fin-stack">
      {head}
      {problems.length ? (
        <div className="fin-card imb-notice" role="status"><i className="ri-alarm-warning-line"></i><span>Hay incidencias con los avisos: {problems.join(' · ')}. Revisa los registros del backend.</span></div>
      ) : null}
      {summaryError ? <ErrorBox message={summaryError} onRetry={refresh} /> : null}
      <div className="fin-kpis imb-kpis">
        <Kpi label="Leads recibidos" icon="ri-inbox-line" value={n(s?.leads)} />
        <Kpi label="En rango objetivo" icon="ri-star-line" value={n(s?.in_range)} hint="Presupuesto de 20.000 a 50.000 €" active={filters.cualificacion === 'en_rango'} onClick={toggle('cualificacion', 'en_rango')} />
        <Kpi label="Visitas programadas" icon="ri-calendar-check-line" value={n(s?.visits)} hint="Han llegado a esa fase" />
        <Kpi label="Presupuestos enviados" icon="ri-file-list-3-line" value={n(s?.quotes)} hint="Han llegado a esa fase" />
        <Kpi label="Obras ganadas" icon="ri-trophy-line" value={n(s?.won)} tone={s?.won ? 'good' : undefined} active={filters.estado === 'ganado'} onClick={toggle('estado', 'ganado')} />
        <Kpi label="Conversión a obra" icon="ri-percent-line" value={s ? pct(s.conversion_pct) : '…'} hint="Ganadas / leads no descartados" />
        <Kpi label="Seguimientos vencidos" icon="ri-alarm-warning-line" value={n(s?.overdue)} tone={s?.overdue ? 'warn' : undefined} active={filters.seguimiento === 'vencido'} onClick={toggle('seguimiento', 'vencido')} />
      </div>
      <p className="fin-muted" style={{ margin: '-8px 0 0', fontSize: 13 }}>Los indicadores respetan los filtros y la búsqueda; las fechas son las de captación del lead.</p>

      <div className="fin-card">
        <div className="imb-searchrow">
          <label className="fin-field"><span>Buscar por nombre, teléfono o correo</span>
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Ej. García, 600 111 222 o maria@…" maxLength={100} autoComplete="off" /></label>
          <label className="fin-field" style={{ flex: '0 1 280px' }}><span>Ordenar por</span>
            <select value={orden} onChange={(e) => { setOrden(e.target.value); setPage(1); }}>{SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <button type="button" className="fin-btn imb-filters-toggle" aria-expanded={showFilters} onClick={() => setShowFilters((x) => !x)}>
            <i className="ri-filter-3-line"></i>Filtros{nFilters ? ` (${nFilters})` : ''}</button>
          {anyFilter ? <button type="button" className="fin-btn is-ghost" onClick={clear}><i className="ri-close-line"></i>Limpiar filtros</button> : null}
        </div>
        <div className="imb-filter-grid" data-open={showFilters} style={{ marginTop: 14 }}>
          {select('estado', 'Estado comercial', [['abiertos', 'Abiertos'], ...Object.entries(STATUS).map(([v, x]) => [v, x.label])])}
          {select('municipio', 'Municipio', options.municipalities.map((m) => [m, m]))}
          {select('presupuesto', 'Presupuesto', [...Object.entries(BUDGET), ['sin_indicar', 'Sin indicar']])}
          {select('cualificacion', 'Cualificación', Object.entries(QUALIFICATION).map(([v, x]) => [v, x.label]), 'Todas')}
          {select('origen', 'Canal', Object.entries(ORIGIN).map(([v, x]) => [v, x.label]))}
          {select('fuente', 'Fuente', options.sources.map((x) => [x, sourceLabel(x)]), 'Todas')}
          {select('responsable', 'Responsable', [['sin', 'Sin asignar'], ...options.owners.map((o) => [o.id, o.name])])}
          {select('seguimiento', 'Seguimiento', [['vencido', 'Vencido'], ['hoy', 'Hoy'], ['proximos', 'Próximos'], ['sin', 'Sin fecha']])}
          <label className="fin-field"><span>Captado desde</span><input type="date" value={filters.desde} max={filters.hasta || undefined} onChange={setFilter('desde')} /></label>
          <label className="fin-field"><span>Captado hasta</span><input type="date" value={filters.hasta} min={filters.desde || undefined} onChange={setFilter('hasta')} /></label>
        </div>
      </div>

      <div className="fin-card is-flush">
        {error ? <ErrorBox message={error} onRetry={refresh} /> : null}
        {!error && !data ? <div className="fin-loading">Cargando solicitudes…</div> : null}
        {!error && data && data.total === 0 ? (
          anyFilter
            ? <Empty icon="ri-search-line" title="Ninguna solicitud coincide" text="Prueba con otros filtros o con otra búsqueda."><button type="button" className="fin-btn" onClick={clear}>Limpiar filtros</button></Empty>
            : <Empty icon="ri-inbox-line" title="Todavía no hay solicitudes" text="Aparecerán aquí cuando alguien envíe el formulario de valoración de la web." />
        ) : null}
        {!error && data && data.total > 0 ? (
          <div aria-busy={loading}>
            <div className="fin-table-wrap imb-table-wrap"><table className="fin-table">
              <caption className="fin-sr">Solicitudes de reforma</caption>
              <thead><tr><th>Nombre</th><th>Teléfono</th><th>Municipio</th><th>Presupuesto</th><th>Cualificación</th><th>Canal</th><th>Estado</th><th>Responsable</th><th>Seguimiento</th><th>Captación</th><th><span className="fin-sr">Contactar</span></th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.id} className="imb-row" onClick={() => setOpen(r.id)}>
                  <td><button type="button" className="imb-link" onClick={(e) => { e.stopPropagation(); setOpen(r.id); }}>{r.full_name}</button>{r.email ? <span className="imb-sub">{r.email}</span> : null}</td>
                  <td className="fin-nowrap"><a href={telUrl(r.phone) || undefined} onClick={(e) => e.stopPropagation()} style={{ color: 'inherit', textDecoration: 'none' }}>{r.phone}</a></td>
                  <td>{r.municipality || '—'}{r.property_type ? <span className="imb-sub">{PROPERTY[r.property_type]}</span> : null}</td>
                  <td className="fin-nowrap">{BUDGET[r.budget_band] || '—'}</td>
                  <td><Qualification id={r.qualification} /></td>
                  <td><Origin r={r} /></td>
                  <td><Status id={r.status} /></td>
                  <td>{r.owner_name || <span className="fin-muted">Sin asignar</span>}</td>
                  <td><FollowUp r={r} /></td>
                  <td className="fin-nowrap">{fmtDate(r.captured_at)}<span className="imb-sub">{fmtTime(r.captured_at)} h</span></td>
                  <td><ContactLinks phone={r.phone} email={r.email} /></td>
                </tr>
              ))}</tbody>
            </table></div>
            <div className="imb-cards" role="list">{rows.map((r) => (
              <div key={r.id} className="imb-card" role="listitem">
                <div className="imb-card-head">
                  <div><button type="button" className="imb-link" onClick={() => setOpen(r.id)}>{r.full_name}</button><span className="imb-sub">{[r.municipality, BUDGET[r.budget_band]].filter(Boolean).join(' · ')}</span></div>
                  <Status id={r.status} />
                </div>
                <div className="imb-card-meta"><Qualification id={r.qualification} /></div>
                <dl className="imb-card-dl">
                  <dt>Teléfono</dt><dd>{r.phone}</dd>
                  <dt>Canal</dt><dd><Origin r={r} /></dd>
                  <dt>Responsable</dt><dd>{r.owner_name || 'Sin asignar'}</dd>
                  <dt>Seguimiento</dt><dd><FollowUp r={r} /></dd>
                  <dt>Captación</dt><dd>{fmtDate(r.captured_at)}</dd>
                </dl>
                <div className="imb-card-actions">
                  <ContactLinks phone={r.phone} email={r.email} variant="buttons" />
                  <button type="button" className="fin-btn" onClick={() => setOpen(r.id)}><i className="ri-user-search-line"></i>Ficha</button>
                </div>
              </div>
            ))}</div>
            <Pager page={data.pagina} pageSize={data.tam} total={data.total} onPage={setPage} extra={anyFilter ? 'con los filtros aplicados' : undefined} />
          </div>
        ) : null}
      </div>

      {s ? (
        <div className="plat-cols" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 16, alignItems: 'start' }}>
          <Breakdown title="Canal" rows={s.by_channel} label={(r) => <>{originInfo(r.kind).label}{r.source ? <span className="imb-sub">{sourceLabel(r.source)}</span> : null}</>} />
          <Breakdown title="Municipio" rows={s.by_municipality} label={(r) => r.municipality || 'Sin indicar'} />
        </div>
      ) : null}

      {open ? <Ficha key={open} id={open} owners={options.owners} toast={toast} onOpen={setOpen} onClose={() => setOpen(null)} onChanged={refresh} onOpenPresupuestos={onOpenPresupuestos} /> : null}
    </div>
  );
}
