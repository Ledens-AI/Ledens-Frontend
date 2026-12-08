import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, financeErrorText } from './api.js';
import { eur, num, fecha, TIPO, ESTADO, SEGREGAR_BADGE, segregarInfo } from './format.js';
import ProjectPicker from './ProjectPicker.jsx';
import RecordDrawer from './RecordDrawer.jsx';
import { Kpi, Badge, Dialog, Empty, ErrorBox, Pager } from './ui.jsx';
import SegregarConceptos from './SegregarConceptos.jsx';
import DevolverPendiente from './DevolverPendiente.jsx';
import PagosTrabajadoresChart from './PagosTrabajadoresChart.jsx';
import PeriodoTrabajo, { periodText, suggestedPeriod } from './PeriodoTrabajo.jsx';

const key = (r) => r.type + ':' + r.id;
const EMPTY_FILTERS = { q: '', tipo: '', estado: '', proyecto: null, desde: '', hasta: '', min: '', max: '', trabajador: null, rol: '', segregar: '' };
const PERIODOS = [['semana', 'Semana'], ['mes', 'Mes'], ['anio', 'Año']];

/* One screen for "Materiales pendiente de asignación" (mode="pendientes": only
 * what the Materiales tab lists, without a project or still to be segregated —
 * never worker payments or client receipts) and for each table's own screen
 * (mode = material | trabajador | cliente, every record of that table).
 * Filtering, sorting and paging all happen on the server. */
export default function RecordsView({ mode, summary, initialProject, onChanged, toast }) {
  const pending = mode === 'pendientes';
  const showQuantity = ['pendientes','material','concepto'].includes(mode);
  // «Pagos a trabajadores»: new payments are prepared and saved in «Pendiente
  // de trabajador»; here only their project (inline, or the selection; changing
  // it asks for the reason, audited) and the periodo trabajado (the week, month
  // or year each payment is for) change.
  const workers = mode === 'trabajador';
  // «Devolver a pendientes» (Materiales): a material assigned to the wrong obra
  // loses its project and is listed again in «Materiales pendiente de asignación».
  const canReturn = mode === 'material';
  // A material «pendiente de segregar» (a payment whose invoice is not processed
  // yet, or an invoice without the detail of its products) is listed in
  // Pendientes even with a project, but cannot get one until it is segregated:
  // then its concepts are assigned. One assigned earlier can only lose it.
  const showSegregar = pending || mode === 'material';
  const [filters, setFilters] = useState({ ...EMPTY_FILTERS, proyecto: initialProject || null });
  const [draftQ, setDraftQ] = useState('');
  const [sort, setSort] = useState({ by: 'fecha', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(() => new Map());
  const [busy, setBusy] = useState({});
  const [open, setOpen] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [reload, setReload] = useState(0);
  // Projects chosen in the table but not saved yet: key → { row, project, saving, error }.
  const [staged, setStaged] = useState(() => new Map());
  // «Pagos a trabajadores» chart: grouping and bar layout, and its data.
  const [periodo, setPeriodo] = useState('semana');
  const [layout, setLayout] = useState('apiladas');
  const [chart, setChart] = useState(null);
  const [chartError, setChartError] = useState('');

  useEffect(() => { setFilters({ ...EMPTY_FILTERS, proyecto: initialProject || null }); setDraftQ(''); setPage(1); setSelected(new Map()); setStaged(new Map()); }, [mode, initialProject]);
  useEffect(() => { const t = setTimeout(() => { setFilters((f) => (f.q === draftQ ? f : { ...f, q: draftQ })); setPage(1); }, 300); return () => clearTimeout(t); }, [draftQ]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.records({
      pendientes: pending ? 1 : undefined, tipo: pending ? 'material' : mode, estado: filters.estado,
      proyecto: filters.proyecto?.id, q: filters.q, desde: filters.desde, hasta: filters.hasta,
      min: filters.min, max: filters.max, trabajador: filters.trabajador ?? undefined, rol: filters.rol, orden: sort.by, dir: sort.dir, pagina: page, tam: 25,
      segregar: showSegregar ? filters.segregar : undefined,
    }).then(
      (d) => { if (!cancelled) { setData(d); setError(''); setLoading(false); } },
      (e) => { if (!cancelled) { setError(e.message); setLoading(false); } },
    );
    return () => { cancelled = true; };
  }, [mode, pending, showSegregar, filters, sort, page, reload]);

  useEffect(() => {
    if (!workers) return undefined;
    let cancelled = false;
    api.workerSeries({
      estado: filters.estado, proyecto: filters.proyecto?.id, q: filters.q, desde: filters.desde, hasta: filters.hasta,
      min: filters.min, max: filters.max, trabajador: filters.trabajador ?? undefined, rol: filters.rol, periodo,
    }).then(
      (d) => { if (!cancelled) { setChart(d); setChartError(''); } },
      (e) => { if (!cancelled) setChartError(e.message); },
    );
    return () => { cancelled = true; };
  }, [workers, filters, periodo, reload]);
  const roles = [...new Set((chart?.trabajadores || []).flatMap((t) => t.roles || []))].sort((a, b) => a.localeCompare(b, 'es'));

  const refresh = useCallback(() => { setReload((n) => n + 1); onChanged?.(); }, [onChanged]);
  const setF = (patch) => { setFilters((f) => ({ ...f, ...patch })); setPage(1); };
  const replaceRow = (rec) => setData((d) => d && ({ ...d, rows: d.rows.map((r) => (key(r) === key(rec) ? { ...r, ...rec } : r)) }));
  // In Pendientes a record that now has its project leaves the list (it is
  // still in its own table); elsewhere the row just shows its new state.
  const removed = useRef(false);
  const settle = (rec) => {
    if (pending && rec.estado === 'asignado') {
      removed.current = true;
      setData((d) => d && ({ ...d, total: Math.max(0, d.total - 1), rows: d.rows.filter((r) => key(r) !== key(rec)) }));
      setSelected((s) => { if (!s.has(key(rec))) return s; const n = new Map(s); n.delete(key(rec)); return n; });
    } else replaceRow({ ...rec, suggestion: undefined });
    // «Pagos a trabajadores» filtered by project: the table and the chart are
    // fetched again, so a payment moved to another project leaves both.
    if (workers && filters.proyecto) setReload((n) => n + 1);
  };
  // If saving emptied the page, show what moves up (or the previous page).
  // Only after local removals, so an empty server page never loops.
  useEffect(() => {
    if (!removed.current || !data || data.rows.length) return;
    removed.current = false;
    if (data.total > 0) { if (page > Math.ceil(data.total / data.pageSize)) setPage((p) => Math.max(1, p - 1)); else setReload((n) => n + 1); }
  }, [data, page]);

  // Choosing a project for a record without one only stages it; «Guardar»
  // writes it and, in Pendientes, takes it off the list. Changing a project
  // that is already set still asks for the reason first (assign below).
  const stage = (row, project) => setStaged((m) => new Map(m).set(key(row), { row, project }));
  const unstage = (keys) => setStaged((m) => { const n = new Map(m); keys.forEach((k) => n.delete(k)); return n; });
  const patchStaged = (keys, patch) => setStaged((m) => { const n = new Map(m); keys.forEach((k) => n.has(k) && n.set(k, { ...n.get(k), ...patch })); return n; });
  const saveStaged = async (keys) => {
    const items = keys.map((k) => staged.get(k)).filter((x) => x && !x.saving);
    if (!items.length) return;
    patchStaged(items.map((x) => key(x.row)), { saving: true, error: '' });
    let ok = 0, bulkOk = false;
    if (items.length === 1) {
      const { row, project } = items[0];
      try {
        const { record } = await api.assign(row.type, row.id, { projectId: project.id, version: row.version, expectedProjectId: null });
        unstage([key(row)]); settle(record); ok = 1;
      } catch (e) {
        // Only a version clash is fixed by saving again; any other refusal
        // (document without concepts, amount already covered…) says why
        // instead of asking to save again.
        patchStaged([key(row)], { saving: false, error: e.message });
        if (e.status === 409) setReload((n) => n + 1);
      }
    } else {
      // One bulk request per chosen project; the server answers per record.
      const byProject = new Map();
      for (const it of items) byProject.set(it.project.id, [...(byProject.get(it.project.id) || []), it]);
      for (const [projectId, group] of byProject) {
        try {
          const res = await api.bulk({ action: 'assign', projectId, items: group.map(({ row }) => ({ type: row.type, id: row.id, version: row.version })) });
          for (const x of res.results) {
            const k = x.type + ':' + x.id, it = group.find((g) => key(g.row) === k);
            if (x.ok) { unstage([k]); settle({ ...it.row, project_id: projectId, project_label: it.project.label, estado: 'asignado' }); ok++; bulkOk = true; }
            else patchStaged([k], { saving: false, error: financeErrorText(x.error) });
          }
        } catch (e) {
          patchStaged(group.map(({ row }) => key(row)), { saving: false, error: e.message });
        }
      }
      // The bulk answer has no records, so a row that stays on screen still
      // holds its pre-save version: fetch the page again (Pendientes already
      // dropped the saved rows).
      if (bulkOk && !pending) setReload((n) => n + 1);
    }
    if (ok) { onChanged?.(); toast(ok === 1 && items.length === 1 ? `Guardado: asignado a ${items[0].project.label}.` : `Guardadas ${ok} de ${items.length} asignaciones.`); }
    else if (items.length > 1) toast('No se ha guardado ninguna asignación. Revisa los avisos en cada fila.');
  };
  const stagedList = [...staged.values()];
  // Whenever the page is fetched again (e.g. after a 409), staged choices take
  // the record's current snapshot so «Guardar» sends its current version; a
  // record that meanwhile got a project is no longer staged.
  useEffect(() => {
    if (!data) return;
    setStaged((m) => {
      if (!m.size) return m;
      let changed = false;
      const n = new Map(m);
      for (const r of data.rows) {
        const st = n.get(key(r));
        if (!st || st.saving || st.row === r) continue;
        changed = true;
        if (r.project_id || r.parts > 0) n.delete(key(r));
        else n.set(key(r), { ...st, row: r });
      }
      return changed ? n : m;
    });
  }, [data]);

  // Inline assignment. Changing an existing project asks for a reason first.
  const assign = async (row, project, reason) => {
    if ((row.project_id || row.parts > 0) && reason === undefined) {
      setDialog({ kind: 'reason', row, project, reason: '' });
      return;
    }
    setBusy((b) => ({ ...b, [key(row)]: true }));
    try {
      const { record } = await api.assign(row.type, row.id, { projectId: project.id, version:row.version,expectedProjectId: row.project_id || null, reason });
      settle(record);
      toast(`Asignado a ${project.label}.`);
      onChanged?.();
    } catch (e) {
      toast(e.message);
      if (e.status === 409) setReload((n) => n + 1);
    } finally {
      setBusy((b) => { const n = { ...b }; delete n[key(row)]; return n; });
    }
  };

  const rows = data?.rows || [];
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(key(r)));
  const toggleAll = () => setSelected((s) => { const n = new Map(s); rows.forEach((r) => (allOnPage ? n.delete(key(r)) : n.set(key(r), r))); return n; });
  const toggle = (r) => setSelected((s) => { const n = new Map(s); n.has(key(r)) ? n.delete(key(r)) : n.set(key(r), r); return n; });
  const sel = [...selected.values()];
  // Only what is segregated can be assigned: the rest of the selection is left out.
  const assignable = sel.filter((r) => !r.pendiente_segregar);
  const notSegregated = sel.length - assignable.length;
  const withProject = assignable.filter((r) => r.project_id || r.parts > 0).length;
  const returnable = sel.filter((r) => r.project_id || r.parts > 0).length;

  const runBulk = async (body, list = sel) => {
    setDialog((d) => ({ ...d, saving: true, error: '' }));
    try {
      const res = await api.bulk({ ...body, items: list.map((r) => ({ type: r.type, id: r.id,version:r.version })) });
      const byKey = new Map(list.map((r) => [key(r), r]));
      setDialog({ kind: 'result', res, rows: res.results.map((x) => ({ ...x, row: byKey.get(x.type + ':' + x.id) })) });
      setSelected(new Map(res.results.filter((x) => !x.ok).map((x) => [x.type + ':' + x.id, byKey.get(x.type + ':' + x.id)])));
      refresh();
    } catch (e) {
      setDialog((d) => ({ ...d, saving: false, error: e.message }));
    }
  };

  // «Devolver a pendientes»: one row or the selected rows that have a project.
  // The reason is required (audited). Each row is sent with the version now on
  // screen, so after a 409 (the page is fetched again) pressing again works.
  const hasProject = (r) => Boolean(r.project_id || r.parts > 0);
  const openReturn = (list) => setDialog({ kind: 'unassign', rows: list.filter(hasProject), reason: '', saving: false, error: '' });
  const current = (r) => rows.find((x) => key(x) === key(r)) || r;
  const saveReturn = async () => {
    const d = dialog, reason = d.reason.trim();
    if (d.rows.length > 1) { await runBulk({ action: 'unassign', reason }, d.rows.map(current)); return; }
    const row = current(d.rows[0]);
    setDialog({ ...d, saving: true, error: '' });
    try {
      const { record } = await api.assign(row.type, row.id, { projectId: null, version: row.version, expectedProjectId: row.project_id || null, reason });
      unstage([key(row)]); replaceRow({ ...record, suggestion: undefined });
      setSelected((s) => { if (!s.has(key(row))) return s; const n = new Map(s); n.delete(key(row)); return n; });
      setDialog(null);
      onChanged?.();
      toast('Devuelto a «Materiales pendiente de asignación».');
    } catch (e) {
      setDialog({ ...d, saving: false, error: e.message });
      if (e.status === 409) setReload((n) => n + 1);
    }
  };

  // Periodo trabajado (Pagos a trabajadores): one row or the selection.
  const openPeriod = (all) => {
    // Only payments to workers have one (a reclassified invoice concept listed here has not).
    const list = all.filter((r) => r.type === 'trabajador');
    if (!list.length) { toast('Ninguno de los seleccionados es un pago a trabajador.'); return; }
    const first = list.find((r) => r.periodo_trabajo);
    const same = first && list.every((r) => r.periodo_trabajo === first.periodo_trabajo && r.periodo_inicio === first.periodo_inicio);
    setDialog({ kind: 'periodo', rows: list, value: same ? { period: first.periodo_trabajo, startsOn: first.periodo_inicio } : suggestedPeriod(list[0]?.fecha), saving: false, error: '' });
  };
  const savePeriod = async (value) => {
    const d = dialog;
    setDialog({ ...d, saving: true, error: '' });
    try {
      const res = await api.setWorkPeriods({ ids: d.rows.map((r) => r.id), period: value?.period ?? null, startsOn: value?.startsOn ?? null });
      const byId = new Map(res.results.map((x) => [x.id, x]));
      setData((x) => x && ({ ...x, rows: x.rows.map((r) => (r.type === 'trabajador' && byId.has(r.id) ? { ...r, periodo_trabajo: byId.get(r.id).periodo_trabajo, periodo_inicio: byId.get(r.id).periodo_inicio } : r)) }));
      setDialog(null);
      if (d.rows.length > 1) setSelected(new Map());
      // The chart groups by the periodo trabajado: fetch it again.
      setReload((n) => n + 1);
      toast(res.updated ? (res.updated === 1 ? 'Periodo trabajado guardado.' : `Periodo trabajado guardado en ${res.updated} pagos.`) : 'Sin cambios: ya tenía ese periodo.');
    } catch (e) {
      setDialog({ ...d, saving: false, error: e.message });
    }
  };

  const th = (label, by, cls) => (
    <th className={cls} aria-sort={sort.by === by ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      {by ? (
        <button type="button" className="fin-sort" onClick={() => { setSort((s) => ({ by, dir: s.by === by && s.dir === 'desc' ? 'asc' : 'desc' })); setPage(1); }}>
          {label}<i className={sort.by === by ? (sort.dir === 'asc' ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line') : 'ri-expand-up-down-line'} aria-hidden="true"></i>
        </button>
      ) : label}
    </th>
  );

  const hasFilters = filters.q || filters.tipo || filters.estado || filters.proyecto || filters.desde || filters.hasta || filters.min || filters.max || filters.trabajador || filters.rol || filters.segregar;
  const terceroLabel = TIPO[pending ? 'material' : mode].tercero;

  return (
    <div className="fin-stack">
      {pending ? (
        <div className="fin-kpis">
          <Kpi label="Materiales pendientes" value={summary?.materiales ? num(summary.materiales.pendientes) : '…'} icon="ri-inbox-line"
            hint={summary?.materiales?.asignables !== undefined ? `${num(summary.materiales.asignables)} ${summary.materiales.asignables === 1 ? 'listo' : 'listos'} para asignar` : undefined} />
          <Kpi label="Pendientes de segregar" value={summary?.materiales?.segregar !== undefined ? num(summary.materiales.segregar) : '…'} icon="ri-scissors-cut-line"
            tone={summary?.materiales?.segregar ? 'warn' : undefined} active={filters.segregar === 'si'}
            hint={summary?.materiales?.importe_segregar !== undefined ? `${eur(summary.materiales.importe_segregar)} · no se asignan hasta segregar su factura` : undefined}
            onClick={() => setF({ segregar: filters.segregar === 'si' ? '' : 'si' })} />
          <Kpi label="Importe pendiente de asignar" value={summary?.materiales ? eur(summary.materiales.importe_pendiente) : '…'} icon="ri-money-euro-circle-line" hint="Suma en valor absoluto de los materiales sin proyecto" />
        </div>
      ) : null}

      <div className="fin-card fin-filters">
        <label className="fin-field fin-grow">
          <span>Buscar</span>
          <input type="search" value={draftQ} onChange={(e) => setDraftQ(e.target.value)} placeholder="Proveedor, trabajador, cliente, concepto o nº de factura" />
        </label>
        {pending ? null : (
          <>
            <label className="fin-field">
              <span>Estado</span>
              <select value={filters.estado} onChange={(e) => setF({ estado: e.target.value })}>
                <option value="">Todos</option>
                {Object.entries(ESTADO).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}
              </select>
            </label>
            <div className="fin-field fin-w-picker">
              <span>Proyecto</span>
              <ProjectPicker value={filters.proyecto} onChange={(p) => setF({ proyecto: p })} placeholder="Todos los proyectos" label="Filtrar por proyecto" />
            </div>
          </>
        )}
        {showSegregar ? (
          <label className="fin-field">
            <span>Segregación</span>
            <select value={filters.segregar} onChange={(e) => setF({ segregar: e.target.value })}>
              <option value="">Todos</option>
              <option value="si">Pendientes de segregar</option>
              <option value="no">Segregados</option>
            </select>
          </label>
        ) : null}
        {workers ? (
          <>
            <label className="fin-field">
              <span>Trabajador</span>
              <select value={filters.trabajador || ''} onChange={(e) => setF({ trabajador: e.target.value || null })}>
                <option value="">Todos</option>
                {(chart?.trabajadores || []).filter((t) => t.nombre).map((t) => <option key={t.nombre} value={t.nombre}>{t.nombre}</option>)}
              </select>
            </label>
            <label className="fin-field">
              <span>Rol</span>
              <select value={filters.rol} onChange={(e) => setF({ rol: e.target.value })}>
                <option value="">Todos</option>
                {roles.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <label className="fin-field">
              <span>Agrupar por</span>
              <select value={periodo} onChange={(e) => setPeriodo(e.target.value)}>
                {PERIODOS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </>
        ) : null}
        <label className="fin-field"><span>Desde</span><input type="date" value={filters.desde} onChange={(e) => setF({ desde: e.target.value })} /></label>
        <label className="fin-field"><span>Hasta</span><input type="date" value={filters.hasta} onChange={(e) => setF({ hasta: e.target.value })} /></label>
        <label className="fin-field fin-w-num"><span>Importe mín.</span><input type="number" step="0.01" inputMode="decimal" value={filters.min} onChange={(e) => setF({ min: e.target.value })} /></label>
        <label className="fin-field fin-w-num"><span>Importe máx.</span><input type="number" step="0.01" inputMode="decimal" value={filters.max} onChange={(e) => setF({ max: e.target.value })} /></label>
        {hasFilters ? <button type="button" className="fin-btn is-ghost fin-self-end" onClick={() => { setDraftQ(''); setF({ ...EMPTY_FILTERS }); }}>Limpiar filtros</button> : null}
      </div>

      {workers ? (
        <div className="fin-card">
          <div className="fin-card-head">
            <h2>{`Pagado a cada trabajador por ${PERIODOS.find((x) => x[0] === periodo)[1].toLowerCase()}`}</h2>
            <div className="fin-segmented" role="group" aria-label="Tipo de barras">
              {[['apiladas', 'Apiladas'], ['agrupadas', 'Agrupadas']].map(([v, l]) => (
                <button key={v} type="button" className={layout === v ? 'is-on' : ''} aria-pressed={layout === v} onClick={() => setLayout(v)}>{l}</button>
              ))}
            </div>
          </div>
          {chartError ? <ErrorBox message={chartError} onRetry={() => setReload((n) => n + 1)} /> : null}
          {!chart && !chartError ? <div className="fin-loading">Calculando…</div> : null}
          {chart && !chartError ? <PagosTrabajadoresChart data={chart} layout={layout} /> : null}
        </div>
      ) : null}

      {stagedList.length ? (
        <div className="fin-bulkbar is-staged" role="region" aria-label="Asignaciones sin guardar">
          <strong>{stagedList.length === 1 ? '1 asignación sin guardar' : `${stagedList.length} asignaciones sin guardar`}</strong>
          <span className="fin-grow"></span>
          <button type="button" className="fin-btn is-primary" disabled={stagedList.some((x) => x.saving)} onClick={() => saveStaged([...staged.keys()])}>
            <i className="ri-save-3-line"></i>{stagedList.length === 1 ? 'Guardar' : `Guardar todas (${stagedList.length})`}
          </button>
          <button type="button" className="fin-btn is-ghost" disabled={stagedList.some((x) => x.saving)} onClick={() => setStaged(new Map())}>Descartar</button>
        </div>
      ) : null}

      {workers && sel.length ? (
        <div className="fin-bulkbar" role="region" aria-label="Acciones sobre la selección">
          <strong>{sel.length} {sel.length === 1 ? 'pago seleccionado' : 'pagos seleccionados'}</strong>
          <span className="fin-muted">{eur(sel.reduce((a, r) => a + Number(r.importe), 0))}</span>
          <span className="fin-grow"></span>
          <button type="button" className="fin-btn is-primary" onClick={() => setDialog({ kind: 'bulk-assign', project: null, reason: '' })}>
            <i className="ri-folder-transfer-line"></i>{withProject ? 'Cambiar proyecto' : 'Asignar proyecto'}
          </button>
          <button type="button" className="fin-btn" onClick={() => openPeriod(sel)}><i className="ri-calendar-line"></i>Periodo trabajado</button>
          <button type="button" className="fin-btn is-ghost" onClick={() => setSelected(new Map())}>Quitar selección</button>
        </div>
      ) : null}

      {!workers && sel.length ? (
        <div className="fin-bulkbar" role="region" aria-label="Acciones sobre la selección">
          <strong>{sel.length} {sel.length === 1 ? 'registro seleccionado' : 'registros seleccionados'}</strong>
          <span className="fin-muted">{eur(sel.reduce((a, r) => a + Number(r.importe), 0))}</span>
          <span className="fin-grow"></span>
          <button type="button" className="fin-btn is-primary" disabled={!assignable.length}
            title={!assignable.length ? 'Pendientes de segregar: se asignan sus conceptos cuando su factura esté procesada' : undefined}
            onClick={() => setDialog({ kind: 'bulk-assign', project: null, reason: '' })}>
            <i className="ri-folder-transfer-line"></i>{withProject ? 'Cambiar proyecto' : 'Asignar proyecto'}{notSegregated && assignable.length ? ` (${assignable.length})` : ''}
          </button>
          {canReturn && returnable ? (
            <button type="button" className="fin-btn" onClick={() => openReturn(sel)}><i className="ri-arrow-go-back-line"></i>Devolver a pendientes{returnable < sel.length ? ` (${returnable})` : ''}</button>
          ) : null}
          <button type="button" className="fin-btn" onClick={() => setDialog({ kind: 'bulk-review', note: '' })}><i className="ri-flag-line"></i>Marcar para revisión</button>
          <button type="button" className="fin-btn is-ghost" onClick={() => setSelected(new Map())}>Quitar selección</button>
        </div>
      ) : null}

      <div className="fin-card is-flush">
        {error ? <ErrorBox message={error} onRetry={() => setReload((n) => n + 1)} /> : null}
        {!error ? (
          <div className="fin-table-wrap" aria-busy={loading}>
            <table className="fin-table">
              <thead>
                <tr>
                  <th className="fin-col-check"><input type="checkbox" aria-label="Seleccionar todos los de esta página" checked={allOnPage} onChange={toggleAll} /></th>
                  {th(workers ? 'Fecha de pago' : 'Fecha', 'fecha')}
                  {workers ? <th>Periodo trabajado</th> : null}
                  <th>Nº de documento / línea</th>
                  {th(terceroLabel, 'tercero')}
                  {workers ? <th>Rol</th> : null}
                  {th('Concepto', 'concepto')}
                  {showQuantity ? <th className="fin-num">Cantidad</th> : null}
                  {th('Importe', 'importe', 'fin-num')}
                  <th className="fin-col-project">Proyecto</th>
                  {th('Estado', 'estado')}
                  {workers ? null : <th><span className="fin-sr">Acciones</span></th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const k = key(r);
                  const split = r.parts > 0;
                  const st = staged.get(k);
                  return (
                    <tr key={k} className={(selected.has(k) ? 'is-selected' : '') + (st ? ' is-staged' : '')}>
                      <td className="fin-col-check"><input type="checkbox" aria-label="Seleccionar registro" checked={selected.has(k)} onChange={() => toggle(r)} /></td>
                      <td className="fin-nowrap">{fecha(r.fecha)}</td>
                      {workers ? (
                        <td className="fin-nowrap">
                          <span className="fin-periodo-cell">
                            {r.periodo_trabajo ? periodText(r.periodo_trabajo, r.periodo_inicio) : <span className="fin-muted">{r.type === 'trabajador' ? 'Sin indicar' : '—'}</span>}
                            {r.type === 'trabajador' ? <button type="button" className="fin-iconbtn" aria-label="Cambiar periodo trabajado" title="Cambiar periodo trabajado" onClick={() => openPeriod([r])}><i className="ri-pencil-line"></i></button> : null}
                          </span>
                        </td>
                      ) : null}
                      <td className="fin-nowrap">{r.numerodocumento || (r.document_id ? 'Sin número' : <span className="fin-muted">Sin documento</span>)}{r.line_number&&r.line_number<10000?<div className="fin-muted">Línea {r.line_number}{r.product_code?' · Ref. '+r.product_code:''}</div>:null}</td>
                      <td className="fin-ellipsis" title={r.tercero || ''}>{r.tercero || <span className="fin-muted">—</span>}</td>
                      {workers ? <td className="fin-nowrap">{r.rol || <span className="fin-muted">—</span>}</td> : null}
                      <td className="fin-ellipsis is-wide" title={r.concepto || ''}>{r.concepto || <span className="fin-muted">—</span>}</td>
                      {showQuantity ? <td className="fin-num fin-nowrap">{r.quantity != null ? `${num(r.quantity)} ${r.unidad || ''}` : '—'}</td> : null}
                      <td className="fin-num fin-nowrap"><strong>{eur(r.importe)}</strong></td>
                      <td className="fin-col-project">
                        {r.pendiente_segregar ? (
                          <div className="fin-segregar-cell">
                            {split ? <button type="button" className="fin-link" onClick={() => setOpen(r)}>{`Distribuido en ${r.parts} proyectos`}</button>
                              : r.project_id ? <span className="fin-strong">{r.project_label}</span> : null}
                            <span className="fin-segregar-note" title={segregarInfo(r).texto}><i className="ri-lock-line" aria-hidden="true"></i>{segregarInfo(r).corto}</span>
                          </div>
                        ) : split ? (
                          <button type="button" className="fin-link" onClick={() => setOpen(r)}>{`Distribuido en ${r.parts} proyectos`}</button>
                        ) : (
                          <ProjectPicker compact value={st ? st.project : r.project_id ? { id: r.project_id, label: r.project_label } : null}
                            placeholder="Asignar proyecto…" disabled={!!busy[k] || st?.saving}
                            onChange={(p) => (r.project_id ? p.id !== r.project_id && assign(r, p) : stage(r, p))} />
                        )}
                        {st ? (
                          <div className="fin-stage-actions">
                            <button type="button" className="fin-btn is-primary is-small" disabled={st.saving} onClick={() => saveStaged([k])}>
                              <i className="ri-check-line"></i>{st.saving ? 'Guardando…' : 'Guardar'}
                            </button>
                            <button type="button" className="fin-btn is-ghost is-small" disabled={st.saving} onClick={() => unstage([k])}>Descartar</button>
                          </div>
                        ) : null}
                        {st?.error ? <div className="fin-error-inline fin-small">{st.error}</div> : null}
                        {r.suggestion && !r.pendiente_segregar && !r.project_id && !split && !st ? (
                          <button type="button" className="fin-suggest" disabled={!!busy[k]} onClick={() => stage(r, { id: r.suggestion.projectId, label: r.suggestion.label })}
                            title={`Sugerencia (no confirmada): ${r.suggestion.reason}`}>
                            <i className="ri-lightbulb-line"></i>Sugerido: {r.suggestion.label}
                          </button>
                        ) : null}
                      </td>
                      <td>{busy[k] ? <span className="fin-muted">Guardando…</span> : st ? <Badge bg="#FBF1DE" fg="#7A4E0E">Sin guardar</Badge>
                        : r.pendiente_segregar ? <span title={segregarInfo(r).texto}><Badge {...SEGREGAR_BADGE}>{SEGREGAR_BADGE.label}</Badge></span>
                        : <Badge {...ESTADO[r.estado]}>{ESTADO[r.estado].label}</Badge>}</td>
                      {workers ? null : <td className="fin-nowrap">
                        {r.segregable || r.provisional ? <button type="button" className="fin-btn is-ghost is-small" title="Segregar en las líneas de la factura" onClick={() => setDialog({ kind: 'segregar', row: r })}><i className="ri-scissors-cut-line"></i>Segregar</button> : null}
                        {r.devolver_movimiento ? <button type="button" className="fin-iconbtn" aria-label="Devolver su movimiento a Pendiente de clasificación" title="Devolver su movimiento a «Pendiente de clasificación» (Concepto de movimientos)" disabled={!!busy[k] || st?.saving} onClick={() => setDialog({ kind: 'clasificar', movementId: r.devolver_movimiento })}><i className="ri-question-line"></i></button> : null}
                        {(canReturn || (pending && r.pendiente_segregar)) && hasProject(r) ? <button type="button" className="fin-iconbtn" aria-label="Devolver a Materiales pendiente de asignación" title="Devolver a Materiales pendiente de asignación" disabled={!!busy[k] || st?.saving} onClick={() => openReturn([r])}><i className="ri-arrow-go-back-line"></i></button> : null}
                        <button type="button" className="fin-iconbtn" aria-label="Ver detalle y editar" title="Ver detalle y editar" onClick={() => setOpen(r)}><i className="ri-side-bar-line"></i></button></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!loading && !rows.length ? (
              pending && !hasFilters
                ? <Empty icon="ri-checkbox-circle-line" title="No hay registros pendientes" text="Todos los materiales están segregados y tienen proyecto." />
                : <Empty icon="ri-search-line" title="Ningún registro coincide" text="Prueba con otros filtros." />
            ) : null}
            {loading && !rows.length ? <div className="fin-loading">Cargando registros…</div> : null}
          </div>
        ) : null}
        {data && data.total > 0 ? <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} extra={`Importe filtrado: ${eur(data.totalImporte)}`} /> : null}
      </div>

      {open ? (
        <RecordDrawer type={open.type} id={open.id} onClose={() => setOpen(null)} toast={toast}
          onSaved={(rec) => { unstage([key(rec)]); replaceRow(rec); onChanged?.(); }} />
      ) : null}

      {dialog?.kind === 'reason' ? (
        <Dialog title="Cambiar el proyecto" onClose={() => setDialog(null)}
          actions={<>
            <button type="button" className="fin-btn is-ghost" onClick={() => setDialog(null)}>Cancelar</button>
            <button type="button" className="fin-btn is-primary" disabled={!dialog.reason.trim()}
              onClick={() => { const d = dialog; setDialog(null); assign(d.row, d.project, d.reason.trim()); }}>Cambiar proyecto</button>
          </>}>
          <p>{dialog.row.parts > 0 ? `Este registro está distribuido en ${dialog.row.parts} proyectos.` : <>Este registro está asignado a <strong>{dialog.row.project_label}</strong>.</>}{' '}
            Pasará a <strong>{dialog.project.label}</strong>.</p>
          <label className="fin-field"><span>Motivo del cambio (queda en la auditoría)</span>
            <textarea rows={3} autoFocus value={dialog.reason} maxLength={500} onChange={(e) => setDialog({ ...dialog, reason: e.target.value })} /></label>
        </Dialog>
      ) : null}

      {dialog?.kind === 'bulk-assign' ? (
        <Dialog title={withProject ? 'Cambiar proyecto' : 'Asignar proyecto'} onClose={() => !dialog.saving && setDialog(null)}
          actions={<>
            <button type="button" className="fin-btn is-ghost" disabled={dialog.saving} onClick={() => setDialog(null)}>Cancelar</button>
            <button type="button" className="fin-btn is-primary" disabled={dialog.saving || !dialog.project || (withProject > 0 && !dialog.reason.trim())}
              onClick={() => runBulk({ action: 'assign', projectId: dialog.project.id, reason: dialog.reason.trim() || undefined }, assignable)}>
              {dialog.saving ? 'Guardando…' : `Asignar ${assignable.length} ${assignable.length === 1 ? 'registro' : 'registros'}`}
            </button>
          </>}>
          <p>Se asignarán <strong>{assignable.length} {assignable.length === 1 ? 'registro' : 'registros'}</strong> ({eur(assignable.reduce((a, r) => a + Number(r.importe), 0))}) al proyecto que elijas.</p>
          {notSegregated ? (
            <div className="fin-warn"><i className="ri-scissors-cut-line"></i>{notSegregated === 1 ? '1 seleccionado está pendiente de segregar y no se asignará' : `${notSegregated} seleccionados están pendientes de segregar y no se asignarán`}: primero hay que procesar su factura; después se asigna cada concepto.</div>
          ) : null}
          <div className="fin-field"><span>Proyecto</span>
            <ProjectPicker autoFocus value={dialog.project} onChange={(p) => setDialog({ ...dialog, project: p })} /></div>
          {withProject ? (
            <>
              <div className="fin-warn"><i className="ri-alert-line"></i>{withProject === 1 ? '1 registro ya tiene' : `${withProject} registros ya tienen`} proyecto asignado o una distribución: se sustituirá.</div>
              <label className="fin-field"><span>Motivo del cambio (obligatorio)</span>
                <textarea rows={2} maxLength={500} value={dialog.reason} onChange={(e) => setDialog({ ...dialog, reason: e.target.value })} /></label>
            </>
          ) : null}
          {dialog.error ? <div className="fin-error-inline">{dialog.error}</div> : null}
        </Dialog>
      ) : null}

      {dialog?.kind === 'unassign' ? (
        <Dialog title="Devolver a pendientes de asignación" onClose={() => !dialog.saving && setDialog(null)}
          actions={<>
            <button type="button" className="fin-btn is-ghost" disabled={dialog.saving} onClick={() => setDialog(null)}>Cancelar</button>
            <button type="button" className="fin-btn is-primary" disabled={dialog.saving || dialog.reason.trim().length < 5} onClick={saveReturn}>
              {dialog.saving ? 'Guardando…' : dialog.rows.length === 1 ? 'Devolver a pendientes' : `Devolver ${dialog.rows.length} materiales`}
            </button>
          </>}>
          {dialog.rows.length === 1 ? (
            <p>{dialog.rows[0].parts > 0 ? `Este material está distribuido en ${dialog.rows[0].parts} proyectos.` : <>Este material está asignado a <strong>{dialog.rows[0].project_label}</strong>.</>}{' '}
              Se quedará sin proyecto ({eur(dialog.rows[0].importe)}) y volverá a <strong>Materiales pendiente de asignación</strong>, donde podrás elegir la obra correcta.</p>
          ) : (
            <p>Los <strong>{dialog.rows.length} materiales</strong> seleccionados que tienen proyecto ({eur(dialog.rows.reduce((a, r) => a + Number(r.importe), 0))}) se quedarán sin proyecto y volverán a <strong>Materiales pendiente de asignación</strong>.</p>
          )}
          <label className="fin-field"><span>Motivo (obligatorio, mínimo 5 caracteres; queda en la auditoría)</span>
            <textarea rows={3} autoFocus maxLength={500} value={dialog.reason} disabled={dialog.saving} onChange={(e) => setDialog({ ...dialog, reason: e.target.value })} /></label>
          {dialog.error ? <div className="fin-error-inline">{dialog.error}</div> : null}
        </Dialog>
      ) : null}

      {dialog?.kind === 'bulk-review' ? (
        <Dialog title="Marcar para revisión" onClose={() => !dialog.saving && setDialog(null)}
          actions={<>
            <button type="button" className="fin-btn is-ghost" disabled={dialog.saving} onClick={() => setDialog(null)}>Cancelar</button>
            <button type="button" className="fin-btn is-primary" disabled={dialog.saving} onClick={() => runBulk({ action: 'review', note: dialog.note.trim() || undefined })}>
              {dialog.saving ? 'Guardando…' : `Marcar ${sel.length}`}
            </button>
          </>}>
          <p>Los {sel.length} registros quedarán en estado <strong>Revisión</strong> hasta que alguien les asigne proyecto.</p>
          <label className="fin-field"><span>Nota para quien lo revise (opcional)</span>
            <textarea rows={2} maxLength={500} value={dialog.note} onChange={(e) => setDialog({ ...dialog, note: e.target.value })} /></label>
          {dialog.error ? <div className="fin-error-inline">{dialog.error}</div> : null}
        </Dialog>
      ) : null}

      {dialog?.kind === 'periodo' ? (
        <Dialog title="Periodo trabajado" onClose={() => !dialog.saving && setDialog(null)}
          actions={<>
            <button type="button" className="fin-btn is-ghost" disabled={dialog.saving} onClick={() => setDialog(null)}>Cancelar</button>
            {dialog.rows.some((r) => r.periodo_trabajo) ? <button type="button" className="fin-btn" disabled={dialog.saving} onClick={() => savePeriod(null)}>Quitar periodo</button> : null}
            <button type="button" className="fin-btn is-primary" disabled={dialog.saving || !dialog.value} onClick={() => savePeriod(dialog.value)}>
              {dialog.saving ? 'Guardando…' : dialog.rows.length === 1 ? 'Guardar' : `Guardar en ${dialog.rows.length} pagos`}
            </button>
          </>}>
          {dialog.rows.length === 1
            ? <p>Pago de <strong>{eur(dialog.rows[0].importe)}</strong> a <strong>{dialog.rows[0].tercero || 'sin trabajador'}</strong>, registrado el {fecha(dialog.rows[0].fecha)}.</p>
            : <p>Se aplicará a <strong>{dialog.rows.length} pagos</strong> ({eur(dialog.rows.reduce((a, r) => a + Number(r.importe), 0))}).</p>}
          <div className="fin-field"><span>¿Qué semana, mes o año se paga?</span>
            <PeriodoTrabajo value={dialog.value} refDate={dialog.rows[0]?.fecha} disabled={dialog.saving} onChange={(v) => setDialog({ ...dialog, value: v })} /></div>
          <p className="fin-muted fin-small">La gráfica cuenta el pago en este periodo en lugar de en la fecha de pago. La fecha de pago no cambia.</p>
          {dialog.error ? <div className="fin-error-inline">{dialog.error}</div> : null}
        </Dialog>
      ) : null}

      {dialog?.kind === 'clasificar' ? (
        <DevolverPendiente movementId={dialog.movementId} onClose={() => setDialog(null)}
          onDone={(res) => { setDialog(null); refresh(); toast(`Movimiento devuelto a «Pendiente de clasificación» en Concepto de movimientos${res.otros ? ` (y ${res.otros === 1 ? 'otro movimiento de la misma factura' : `${res.otros} movimientos más de la misma factura`})` : ''}.`); }} />
      ) : null}

      {dialog?.kind === 'segregar' ? (
        <SegregarConceptos row={dialog.row} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />
      ) : null}

      {dialog?.kind === 'result' ? (
        <Dialog title="Resultado de la operación" onClose={() => setDialog(null)}
          actions={<button type="button" className="fin-btn is-primary" onClick={() => setDialog(null)}>Entendido</button>}>
          <p><strong>{dialog.res.ok}</strong> {dialog.res.ok === 1 ? 'registro actualizado' : 'registros actualizados'}
            {dialog.res.failed ? <>, <strong className="fin-danger">{dialog.res.failed} sin cambios</strong>. Los que fallaron siguen seleccionados.</> : '.'}</p>
          <ul className="fin-result-list">
            {dialog.rows.map((x) => (
              <li key={x.type + x.id} className={x.ok ? 'is-ok' : 'is-fail'}>
                <i className={x.ok ? 'ri-checkbox-circle-fill' : 'ri-close-circle-fill'}></i>
                <span>{x.row ? `${TIPO[x.row.type].label} · ${fecha(x.row.fecha)} · ${x.row.tercero || '—'} · ${eur(x.row.importe)}` : x.id}</span>
                <span className="fin-muted">{x.ok ? (x.changed ? 'Actualizado' : 'Ya estaba así') : x.error}</span>
              </li>
            ))}
          </ul>
        </Dialog>
      ) : null}
    </div>
  );
}
