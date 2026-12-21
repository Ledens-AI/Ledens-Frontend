import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { BuyerBadge, ContactLinks, OriginCell, StatusBadge } from './parts.jsx';
import EstadoDialog from './EstadoDialog.jsx';
import Ficha from './Ficha.jsx';
import {
  BUYER_TYPE, CALL_FILTERS, EMPTY_FILTERS, MODE, MORTGAGE, SAVINGS, STATUS, STATUS_IDS, TIMEFRAME, activeFilters, fmtDate, fmtDateTime, fmtTime, mortgageInfo, savingsLabel,
  callStateInfo, sourceLabel, statusInfo, telUrl, timeframeLabel,
} from './format.js';
import { num } from '../finanzas/format.js';
import { Badge, Empty, ErrorBox, Kpi, Pager } from '../finanzas/ui.jsx';

const PAGE_SIZE = 25;
// Ordenaciones que ofrece el servidor (captación, próxima visita, estado) y su sentido natural al pulsar.
const SORTS = [
  ['captacion:desc', 'Captación (más reciente)'], ['captacion:asc', 'Captación (más antigua)'],
  ['visita:asc', 'Próxima visita (más cercana)'], ['visita:desc', 'Próxima visita (más lejana)'],
  ['llamada:asc', 'Próxima llamada (más cercana)'], ['llamada:desc', 'Próxima llamada (más lejana)'],
  ['estado:asc', 'Estado (nuevos primero)'], ['estado:desc', 'Estado (cerrados primero)'],
];
const FIRST_DIR = { captacion: 'desc', visita: 'asc', llamada: 'asc', estado: 'asc' };

function SortHead({ col, label, sort, onSort }) {
  const on = sort.orden === col;
  return (
    <th aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={'fin-sort imb-sortbtn' + (on ? ' is-on' : '')} onClick={() => onSort(col)}>
        {label}<i className={on ? (sort.dir === 'asc' ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line') : 'ri-expand-up-down-line'} aria-hidden="true"></i>
      </button>
    </th>
  );
}

function Visit({ at }) {
  if (!at) return <span className="fin-muted">—</span>;
  return <span className="fin-nowrap">{fmtDate(at)}<span className="imb-sub">{fmtTime(at)} h</span></span>;
}

/* Interesados: indicadores, filtros, tabla y ficha. Todo (filtros, búsqueda, orden, paginación,
 * indicadores) lo calcula el servidor sobre TODOS los registros: nada se suma en el navegador a
 * partir de una página. Los datos personales solo viven en memoria mientras la pantalla está
 * abierta: no se guardan en localStorage ni en la URL. */
export default function Interesados({ toast, readOnly, inmueble = '' }) {
  const [filters, setFilters] = useState({ ...EMPTY_FILTERS, inmueble });
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState({ orden: 'captacion', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null), [summary, setSummary] = useState(null);
  const [options, setOptions] = useState({ properties: [], sources: [] });
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  const [open, setOpen] = useState(null);     // { id, focus }
  const [quick, setQuick] = useState(null);   // fila cuyo estado se cambia
  const [showFilters, setShowFilters] = useState(() => (typeof window === 'undefined' || !window.matchMedia ? true : window.matchMedia('(min-width: 901px)').matches));

  // La búsqueda espera a que se deje de escribir; el resto de filtros se aplican al momento.
  useEffect(() => { const t = setTimeout(() => { setFilters((f) => (f.q === search.trim() ? f : { ...f, q: search.trim() })); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  const key = JSON.stringify(filters);

  useEffect(() => { api.options().then(setOptions, () => {}); }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError('');
    api.list({ ...filters, ...sort, pagina: page, tam: PAGE_SIZE })
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } }, (e) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [key, sort, page, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let cancelled = false;
    api.summary(filters).then((d) => { if (!cancelled) setSummary(d); }, () => { if (!cancelled) setSummary(null); });
    return () => { cancelled = true; };
  }, [key, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const setFilter = (k) => (e) => { const v = e.target.value; setFilters((f) => ({ ...f, [k]: v })); setPage(1); };
  const nFilters = activeFilters(filters);
  const anyFilter = nFilters > 0 || filters.q !== '';
  const clear = () => { setFilters(EMPTY_FILTERS); setSearch(''); setPage(1); };
  const onSort = (col) => { setSort((s) => (s.orden === col ? { orden: col, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { orden: col, dir: FIRST_DIR[col] })); setPage(1); };
  const pickStatus = (id) => { setFilters((f) => ({ ...f, estado: f.estado === id ? '' : id })); setPage(1); };
  const pickNew = () => { setFilters((f) => (f.desde && f.desde === summary?.new_since ? { ...f, desde: '' } : { ...f, desde: summary?.new_since || '' })); setPage(1); };
  const refresh = () => setReload((n) => n + 1);

  const quickDone = (res, msg) => { if (msg) { setQuick(null); toast?.(msg); } refresh(); };
  const s = summary;
  const rows = data?.consultas || [];

  return (
    <div className="fin-stack">
      <div className="fin-kpis imb-kpis">
        <Kpi label="Total de interesados" icon="ri-group-line" value={s ? num(s.contacts) : '…'}
          hint={s ? `${num(s.inquiries)} ${s.inquiries === 1 ? 'consulta' : 'consultas'} a inmuebles · contactos únicos` : undefined}
          active={!filters.estado && !filters.desde} onClick={() => { setFilters((f) => ({ ...f, estado: '', desde: '' })); setPage(1); }} />
        <Kpi label="Nuevos" icon="ri-user-add-line" value={s ? num(s.new_last_7_days) : '…'} hint="Captados en los últimos 7 días"
          active={!!s && filters.desde === s.new_since} onClick={pickNew} />
        <Kpi label="Visitas pendientes" icon="ri-time-line" value={s ? num(s.visits_pending) : '…'} hint="Aún sin reserva en Cal.com"
          tone={s?.visits_pending ? 'warn' : undefined} active={filters.estado === 'pendiente_de_visita'} onClick={() => pickStatus('pendiente_de_visita')} />
        <Kpi label="Visitas confirmadas" icon="ri-calendar-check-line" value={s ? num(s.visits_confirmed) : '…'} hint="Estado «visita confirmada»"
          active={filters.estado === 'visita_confirmada'} onClick={() => pickStatus('visita_confirmada')} />
        <Kpi label="Visitas realizadas" icon="ri-home-smile-line" value={s ? num(s.visits_done) : '…'}
          active={filters.estado === 'visita_realizada'} onClick={() => pickStatus('visita_realizada')} />
        <Kpi label="Ofertas recibidas" icon="ri-hand-coin-line" value={s ? num(s.offers) : '…'}
          tone={s?.offers ? 'good' : undefined} active={filters.estado === 'oferta_recibida'} onClick={() => pickStatus('oferta_recibida')} />
      </div>
      {anyFilter ? <p className="fin-muted" style={{ margin: '-8px 0 0', fontSize: 13 }}>Los indicadores y la tabla respetan los filtros y la búsqueda activos.</p> : null}

      <div className="fin-card">
        <div className="imb-searchrow">
          <label className="fin-field"><span>Buscar por nombre, inmobiliaria, teléfono o correo</span>
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Ej. García, 600 111 222 o maria@…" maxLength={100} autoComplete="off" /></label>
          <label className="fin-field" style={{ flex: '0 1 250px' }}><span>Ordenar por</span>
            <select value={`${sort.orden}:${sort.dir}`} onChange={(e) => { const [orden, dir] = e.target.value.split(':'); setSort({ orden, dir }); setPage(1); }}>
              {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <button type="button" className="fin-btn imb-filters-toggle" aria-expanded={showFilters} onClick={() => setShowFilters((x) => !x)}>
            <i className="ri-filter-3-line"></i>Filtros{nFilters ? ` (${nFilters})` : ''}</button>
          {anyFilter ? <button type="button" className="fin-btn is-ghost" onClick={clear}><i className="ri-close-line"></i>Limpiar filtros</button> : null}
        </div>
        <div className="imb-filter-grid" data-open={showFilters} style={{ marginTop: 14 }}>
          <label className="fin-field"><span>Inmueble</span>
            <select value={filters.inmueble} onChange={setFilter('inmueble')}><option value="">Todos</option>
              {options.properties.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}</select></label>
          <label className="fin-field"><span>Estado comercial</span>
            <select value={filters.estado} onChange={setFilter('estado')}><option value="">Todos</option>
              {STATUS_IDS.map((id) => <option key={id} value={id}>{STATUS[id].label}</option>)}</select></label>
          <label className="fin-field"><span>Tipo de interesado</span>
            <select value={filters.tipo} onChange={setFilter('tipo')}><option value="">Todos</option>
              {Object.entries(BUYER_TYPE).map(([id, b]) => <option key={id} value={id}>{b.label}</option>)}</select></label>
          <label className="fin-field"><span>Modalidad de compra</span>
            <select value={filters.modalidad} onChange={setFilter('modalidad')}><option value="">Todas</option>
              {Object.entries(MODE).map(([id, m]) => <option key={id} value={id}>{m.label}</option>)}</select></label>
          <label className="fin-field"><span>Ahorros disponibles</span>
            <select value={filters.ahorros} onChange={setFilter('ahorros')}><option value="">Todos</option>
              {Object.entries(SAVINGS).map(([id, l]) => <option key={id} value={id}>{l[1]}</option>)}<option value="sin_indicar">Sin indicar</option></select></label>
          <label className="fin-field"><span>Financiación hipotecaria</span>
            <select value={filters.hipoteca} onChange={setFilter('hipoteca')}><option value="">Todas</option>
              {Object.entries(MORTGAGE).map(([id, m]) => <option key={id} value={id}>{m.label}</option>)}<option value="no_aplica">No aplica</option></select></label>
          <label className="fin-field"><span>Plazo previsto de compra</span>
            <select value={filters.plazo} onChange={setFilter('plazo')}><option value="">Todos</option>
              {Object.entries(TIMEFRAME).map(([id, l]) => <option key={id} value={id}>{l[1]}</option>)}</select></label>
          <label className="fin-field"><span>Origen del contacto</span>
            <select value={filters.origen} onChange={setFilter('origen')}><option value="">Todos</option>
              {options.sources.map((o) => <option key={o} value={o}>{sourceLabel(o)}</option>)}</select></label>
          <label className="fin-field"><span>Visitas programadas</span>
            <select value={filters.visitas} onChange={setFilter('visitas')}><option value="">Todas</option><option value="con">Con visita próxima confirmada</option><option value="sin">Sin visita próxima</option></select></label>
          <label className="fin-field"><span>Llamada telefónica</span>
            <select value={filters.llamada} onChange={setFilter('llamada')}><option value="">Todas</option>
              {CALL_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="fin-field"><span>Captado desde</span><input type="date" value={filters.desde} max={filters.hasta || undefined} onChange={setFilter('desde')} /></label>
          <label className="fin-field"><span>Captado hasta</span><input type="date" value={filters.hasta} min={filters.desde || undefined} onChange={setFilter('hasta')} /></label>
        </div>
        <p className="fin-muted" style={{ margin: '12px 0 0', fontSize: 12 }}>El estado de verificación del correo se ve en la ficha de cada interesado; todavía no se puede filtrar por él.</p>
      </div>

      <div className="fin-card is-flush">
        {error ? <ErrorBox message={error} onRetry={refresh} /> : null}
        {!error && !data ? <div className="fin-loading">Cargando interesados…</div> : null}
        {!error && data && data.total === 0 ? (
          anyFilter
            ? <Empty icon="ri-search-line" title="Ningún interesado coincide" text="Prueba con otros filtros o con otra búsqueda."><button type="button" className="fin-btn" onClick={clear}>Limpiar filtros</button></Empty>
            : <Empty icon="ri-user-search-line" title="Todavía no hay interesados" text="Aparecerán aquí cuando alguien rellene el formulario de un inmueble." />
        ) : null}
        {!error && data && data.total > 0 ? (
          <div aria-busy={loading}>
            <div className="fin-table-wrap imb-table-wrap"><table className="fin-table">
              <caption className="fin-sr">Interesados en inmuebles</caption>
              <thead><tr>
                <th>Nombre y apellidos</th><th>Inmueble</th><th>Teléfono</th><th>Correo electrónico</th><th>Origen</th><th>Tipo / modalidad</th><th>Ahorros</th>
                <th>Hipoteca</th><th>Plazo</th>
                <SortHead col="estado" label="Estado comercial" sort={sort} onSort={onSort} />
                <SortHead col="visita" label="Próxima visita" sort={sort} onSort={onSort} />
                <SortHead col="llamada" label="Llamada" sort={sort} onSort={onSort} />
                <SortHead col="captacion" label="Captación" sort={sort} onSort={onSort} />
                <th><span className="fin-sr">Acciones</span></th>
              </tr></thead>
              <tbody>{rows.map((r) => {
                const mort = mortgageInfo(r.mortgage_status);
                return (
                  <tr key={r.id} className="imb-row" onClick={() => setOpen({ id: r.id })}>
                    <td><button type="button" className="imb-link" onClick={(e) => { e.stopPropagation(); setOpen({ id: r.id }); }}>{r.full_name}</button>{r.agency_name ? <span className="imb-sub"><i className="ri-building-2-line"></i> {r.agency_name}</span> : null}{r.language === 'en' ? <span className="imb-sub">Prefiere inglés</span> : null}</td>
                    <td className="fin-ellipsis" title={r.property_title}>{r.property_title}</td>
                    <td className="fin-nowrap"><a href={telUrl(r.phone) || undefined} onClick={(e) => e.stopPropagation()} style={{ color: 'inherit', textDecoration: 'none' }}>{r.phone}</a></td>
                    <td className="fin-ellipsis" title={r.email}>{r.email}</td>
                    <td className="fin-nowrap"><OriginCell r={r} /></td>
                    <td><BuyerBadge r={r} /></td>
                    <td className="fin-nowrap">{savingsLabel(r.savings_range) || <span className="fin-muted">—</span>}</td>
                    <td>{mort ? <Badge bg={mort.bg} fg={mort.fg}>{mort.label}</Badge> : <span className="fin-muted">—</span>}</td>
                    <td className="fin-nowrap">{timeframeLabel(r.purchase_timeframe) || '—'}</td>
                    <td><StatusBadge id={r.status} /></td>
                    <td><Visit at={r.next_visit_at} /></td>
                    <td><CallCell r={r} /></td>
                    <td className="fin-nowrap">{fmtDate(r.captured_at)}<span className="imb-sub">{fmtTime(r.captured_at)} h</span></td>
                    <td><RowActions r={r} readOnly={readOnly} onStatus={() => setQuick(r)} onOpen={(focus) => setOpen({ id: r.id, focus })} /></td>
                  </tr>
                );
              })}</tbody>
            </table></div>

            <div className="imb-cards" role="list">{rows.map((r) => {
              const mort = mortgageInfo(r.mortgage_status);
              return (
                <div key={r.id} className="imb-card" role="listitem">
                  <div className="imb-card-head">
                    <div><button type="button" className="imb-link" onClick={() => setOpen({ id: r.id })}>{r.full_name}</button><span className="imb-sub">{r.agency_name ? `${r.agency_name} · ` : ''}{r.property_title}</span></div>
                    <StatusBadge id={r.status} />
                  </div>
                  <div className="imb-card-meta"><BuyerBadge r={r} />{mort ? <Badge bg={mort.bg} fg={mort.fg}>{mort.label}</Badge> : null}</div>
                  <dl className="imb-card-dl">
                    <dt>Teléfono</dt><dd>{r.phone}</dd>
                    <dt>Correo</dt><dd>{r.email}</dd>
                    <dt>Origen</dt><dd><OriginCell r={r} /></dd>
                    <dt>Ahorros</dt><dd>{savingsLabel(r.savings_range, true) || '—'}</dd>
                    <dt>Plazo</dt><dd>{timeframeLabel(r.purchase_timeframe, true) || '—'}</dd>
                    <dt>Próxima visita</dt><dd>{r.next_visit_at ? fmtDateTime(r.next_visit_at) : '—'}</dd>
                    <dt>Llamada</dt><dd><CallCell r={r} /></dd>
                    <dt>Captación</dt><dd>{fmtDateTime(r.captured_at)}</dd>
                  </dl>
                  <div className="imb-card-actions">
                    <ContactLinks phone={r.phone} email={r.email} variant="buttons" />
                    <button type="button" className="fin-btn" onClick={() => setOpen({ id: r.id })}><i className="ri-user-search-line"></i>Ficha</button>
                    {!readOnly ? <button type="button" className="fin-btn" onClick={() => setQuick(r)}><i className="ri-flag-line"></i>Estado</button> : null}
                    <button type="button" className="fin-btn" onClick={() => setOpen({ id: r.id, focus: 'visitas' })}><i className="ri-calendar-event-line"></i>Visitas</button>
                  </div>
                </div>
              );
            })}</div>
            <Pager page={data.pagina} pageSize={data.tam} total={data.total} onPage={setPage} extra={nFilters || filters.q ? 'con los filtros aplicados' : undefined} />
          </div>
        ) : null}
      </div>

      {quick ? <EstadoDialog row={quick} onClose={() => setQuick(null)} onDone={quickDone} /> : null}
      {open ? <Ficha id={open.id} focus={open.focus} readOnly={readOnly} toast={toast} onClose={() => setOpen(null)} onChanged={refresh} /> : null}
    </div>
  );
}

/** Llamada del interesado: su estado (Pendiente, Confirmada, Realizada…) y, si hay una próxima, cuándo. */
function CallCell({ r }) {
  if (!r.call_state) return <span className="fin-muted">—</span>;
  const s = callStateInfo(r.call_state);
  return (
    <>
      <Badge bg={s.bg} fg={s.fg} icon={s.icon}>{s.label}</Badge>
      {r.next_call_at ? <span className="imb-sub">{fmtDateTime(r.next_call_at)}</span> : null}
    </>
  );
}

function RowActions({ r, readOnly, onStatus, onOpen }) {
  const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
  return (
    <span className="imb-actions">
      <ContactLinks phone={r.phone} email={r.email} />
      {!readOnly ? <button type="button" className="fin-iconbtn" title="Cambiar estado comercial" aria-label={`Cambiar el estado comercial de ${r.full_name} (ahora ${statusInfo(r.status).label})`} onClick={stop(onStatus)}><i className="ri-flag-line"></i></button> : null}
      <button type="button" className={'fin-iconbtn' + (r.has_note ? ' imb-note-dot' : '')} title={r.has_note ? 'Ver o editar las notas internas (hay una)' : 'Añadir notas internas'} aria-label={`Notas internas de ${r.full_name}`} onClick={stop(() => onOpen('notas'))}><i className="ri-sticky-note-line"></i></button>
      <button type="button" className="fin-iconbtn" title="Consultar visitas" aria-label={`Visitas de ${r.full_name}`} onClick={stop(() => onOpen('visitas'))}><i className="ri-calendar-event-line"></i></button>
    </span>
  );
}
