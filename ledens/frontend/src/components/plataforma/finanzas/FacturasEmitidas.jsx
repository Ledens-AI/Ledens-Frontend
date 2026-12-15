import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { eur, fecha, num } from './format.js';
import { Empty, ErrorBox, Kpi, Pager } from './ui.jsx';
import ProjectPicker from './ProjectPicker.jsx';

const pct = (v) => `${String(v).replace('.', ',')} %`;

/* Facturas emitidas (admins): the register of the invoices issued from Ledens
 * («Generar factura» on a project's page), like «Movimientos conciliados»: one
 * row per invoice, the last created first, with what the filtered ones add up
 * to. It also shows the last invoice of the year and the number the next one
 * takes (one more than that one; each year starts again at 1; backend
 * src/facturas/service.js). Each PDF can be
 * downloaded again; an issued invoice is never changed. */
export default function FacturasEmitidas({ toast }) {
  const [q, setQ] = useState(''), [query, setQuery] = useState('');
  const [proyecto, setProyecto] = useState(null), [desde, setDesde] = useState(''), [hasta, setHasta] = useState('');
  const [page, setPage] = useState(1), [data, setData] = useState(null), [error, setError] = useState(''), [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(null);
  useEffect(() => { const t = setTimeout(() => { setQuery(q); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    let cancelled = false; setData(null); setError('');
    api.invoices({ q: query, proyecto: proyecto?.id, desde, hasta, pagina: page, tam: 25 })
      .then((d) => { if (!cancelled) setData(d); }, (e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [query, proyecto, desde, hasta, page, reload]);
  const filter = (setter) => (e) => { setter(e.target.value); setPage(1); };
  const download = (f) => {
    setBusy(f.id);
    api.invoicePdf(f.id).catch((e) => toast?.(e.message)).finally(() => setBusy(null));
  };
  const r = data?.resumen;
  const filtered = Boolean(query || proyecto || desde || hasta);
  return (
    <div className="fin-stack">
      <div className="fin-kpis">
        <Kpi label={filtered ? 'Facturas (filtradas)' : 'Facturas emitidas'} value={r ? num(r.facturas) : '…'} icon="ri-bill-line" />
        <Kpi label="Base imponible" value={r ? eur(r.base) : '…'} icon="ri-file-list-3-line" />
        <Kpi label="IVA" value={r ? eur(r.iva) : '…'} icon="ri-percent-line" />
        <Kpi label="Total facturado" value={r ? eur(r.total) : '…'} icon="ri-money-euro-circle-line" hint="Con IVA" />
      </div>
      {data ? (
        <div className="fin-card fin-fact-next">
          <i className="ri-hashtag" aria-hidden="true"></i>
          <div>
            <span>{'Siguiente factura: '}<strong>{data.siguiente}</strong></span>
            <span className="fin-muted">{data.ultima
              ? `La última de ${data.anio} es la ${data.ultima.numero} del ${fecha(data.ultima.fecha)}${data.ultima.proyecto ? ` (${data.ultima.proyecto})` : ''}: la siguiente toma su número más uno. Cada año la numeración empieza de nuevo en 1.`
              : `Aún no hay ninguna factura de ${data.anio}: cada año la numeración empieza de nuevo en 1 (o sigue a las facturas de cobro de ese año que ya tenga la contabilidad). Puedes escribir otro número al generarla y la serie del año seguirá desde él.`}</span>
          </div>
        </div>
      ) : null}
      <div className="fin-card fin-filters">
        <label className="fin-field fin-grow"><span>Buscar</span><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nº de factura, cliente, CIF, concepto o proyecto" /></label>
        <div className="fin-field fin-fact-projfield"><span>Proyecto</span>
          <div className="fin-fact-project">
            <ProjectPicker value={proyecto} onChange={(p) => { setProyecto(p); setPage(1); }} placeholder="Todos" compact label="Proyecto" />
            {proyecto ? <button type="button" className="fin-btn is-ghost is-small" onClick={() => { setProyecto(null); setPage(1); }} aria-label="Quitar el proyecto"><i className="ri-close-line"></i></button> : null}
          </div>
        </div>
        <label className="fin-field"><span>Desde</span><input type="date" value={desde} onChange={filter(setDesde)} /></label>
        <label className="fin-field"><span>Hasta</span><input type="date" value={hasta} onChange={filter(setHasta)} /></label>
        <button className="fin-btn" type="button" onClick={() => setReload((n) => n + 1)}>Actualizar</button>
      </div>
      <div className="fin-card is-flush">
        {error ? <ErrorBox message={error} onRetry={() => setReload((n) => n + 1)} /> : null}
        {!error && !data ? <div className="fin-loading">Cargando…</div> : null}
        {data && !data.rows.length ? (
          <Empty icon="ri-bill-line" title={filtered ? 'Ninguna factura con estos filtros' : 'Aún no hay facturas emitidas'}
            text={filtered ? 'Prueba con otra búsqueda, proyecto o fechas.' : 'Se generan desde la página de cada proyecto en «Presupuestos y obras», con «Generar factura».'} />
        ) : null}
        {data && data.rows.length ? <>
          <div className="fin-table-wrap"><table className="fin-table fin-fact-table">
            <thead><tr><th>Nº y fecha</th><th>Cliente</th><th>Proyecto</th><th>Concepto</th><th className="fin-num">Importe</th><th><span className="fin-sr">PDF</span></th></tr></thead>
            <tbody>{data.rows.map((f) => {
              const project = [f.proyecto.code, f.proyecto.name].filter(Boolean).join(' · ');
              return (
                <tr key={f.id}>
                  <td className="fin-nowrap"><strong>{f.numero}</strong><div className="fin-muted fin-small">{fecha(f.fecha)}</div></td>
                  <td className="fin-ellipsis" title={`${f.cliente} · ${f.nif}`}>{f.cliente}<div className="fin-muted fin-small">{f.nif}</div></td>
                  <td className="fin-ellipsis" title={project}>{f.proyecto.code || '—'}{f.proyecto.name ? <div className="fin-muted fin-small fin-ellipsis">{f.proyecto.name}</div> : null}</td>
                  <td className="fin-ellipsis" title={f.concepto}>{f.concepto}{f.porcentaje ? <div className="fin-muted fin-small">{`${pct(f.porcentaje)} del pendiente de cobro`}</div> : null}</td>
                  <td className="fin-num fin-nowrap" title={`Base ${eur(f.base)} · IVA (${pct(f.ivaPct)}) ${eur(f.iva)} · Total ${eur(f.total)}`}>
                    <strong>{eur(f.total)}</strong><div className="fin-muted fin-small">{`${eur(f.base)} + IVA ${pct(f.ivaPct)}`}</div></td>
                  <td><button type="button" className="fin-btn is-small" disabled={busy === f.id} onClick={() => download(f)}><i className="ri-download-2-line"></i>PDF</button></td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
        </> : null}
      </div>
    </div>
  );
}
