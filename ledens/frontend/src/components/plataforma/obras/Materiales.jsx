import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Badge, Dialog, Empty, ErrorBox, Pager } from '../finanzas/ui.jsx';

/* Catálogo de materiales (backend: presupuestos/materiales.js, migration 054).
 * Every product bought and segregated from an invoice, one per supplier code
 * (the SKU of Obramat, the reference of Leroy Merlin…), with its description,
 * measures, what one unit holds and each purchase's price. The recetas of the
 * partidas (Partidas → Materiales) are linked to these materials and their price
 * gives the cost of materials per unit of partida. Prices and purchases are for
 * admins only; the rest of the team sees what the material is. Spanish only. */
const EUR = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 4 });
const NUM = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 4 });
export const eur4 = (v) => (v === null || v === undefined || v === '' ? '—' : EUR.format(Number(v)));
export const n4 = (v) => (v === null || v === undefined || v === '' ? '—' : NUM.format(Number(v)));
const DATE = new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' });
const day = (v) => (v ? DATE.format(new Date(v)) : '—');

// «31 × 60 cm», «Ø32 mm», «esp. 10 mm»: the measures read from the description.
export function dimsText(d = {}) {
  const out = [];
  if (d.medidas_mm?.length) {
    const mm = d.medidas_mm;
    const cm = mm.every((v) => v >= 10 && v % 1 === 0 && v % 10 === 0);
    out.push(`${mm.map((v) => n4(cm ? v / 10 : v)).join(' × ')} ${cm ? 'cm' : 'mm'}${d.unidad_inferida ? ' (unidad supuesta)' : ''}`);
  }
  if (d.diametro_mm) out.push(`Ø${n4(d.diametro_mm)} mm`);
  if (d.espesor_mm) out.push(`esp. ${n4(d.espesor_mm)} mm`);
  return out;
}
export const contentText = (m) => (m.content ? `${n4(m.content.qty)} ${m.content.unit} por ${m.purchaseUnit}` : null);

export default function Materiales({ toast, readOnly }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [proveedor, setProveedor] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState(null);
  const [reload, setReload] = useState(0);
  const [syncing, setSyncing] = useState(false);
  useEffect(() => { const t = setTimeout(() => { setQuery(q.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    api.materiales({ q: query, proveedor, pagina: page }).then((d) => { if (n === seq.current) { setData(d); setError(''); } }, (e) => n === seq.current && setError(e.message));
  }, [query, proveedor, page]);
  useEffect(() => { load(); }, [load, reload]);
  const prices = !!data?.precios;
  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api.materialesSincronizar();
      toast?.(r.omitido ? 'Todavía no hay contabilidad con facturas' : r.nuevas || r.retiradas ? `${r.nuevas} líneas nuevas · ${r.retiradas} compras retiradas` : 'El catálogo ya estaba al día');
      setReload((n) => n + 1);
    } catch (e) { toast?.(e.message); } finally { setSyncing(false); }
  };
  const rowOpen = (m) => ({
    tabIndex: 0, 'aria-label': `Abrir ${m.name}`, onClick: () => setOpenId(m.id),
    onKeyDown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); setOpenId(m.id); } },
  });

  return (
    <div className="fin obr">
      <div className="fin-page-head">
        <h1>Materiales</h1>
        <p>Los productos que hemos comprado y segregado de las facturas, uno por código de proveedor (el de Obramat, el de Leroy Merlin…), con su descripción, medidas y precio de cada compra. Las recetas de las partidas (Partidas → Materiales) se enlazan con estos materiales para calcular el coste de materiales por m², ml o unidad. Solo entran las líneas clasificadas como materiales.</p>
      </div>
      <div className="fin-card fin-filters">
        <label className="fin-field fin-grow"><span>Buscar</span><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Código, nombre o proveedor" /></label>
        <label className="fin-field"><span>Proveedor</span>
          <select value={proveedor} onChange={(e) => { setProveedor(e.target.value); setPage(1); }}>
            <option value="">Todos</option>
            {(data?.proveedores || []).map((p) => <option key={p.key} value={p.key}>{`${p.name} (${p.n})`}</option>)}
          </select></label>
        <button className="fin-btn" type="button" onClick={() => setReload((n) => n + 1)}>Actualizar</button>
        {readOnly || !prices ? null : <button className="fin-btn" type="button" onClick={sync} disabled={syncing} title="Lee otra vez las facturas segregadas">{syncing ? 'Sincronizando…' : 'Sincronizar con las facturas'}</button>}
      </div>
      {openId ? <MaterialDialog id={openId} readOnly={readOnly} onClose={() => setOpenId(null)} onSaved={() => { setReload((n) => n + 1); toast?.('Material guardado'); }} /> : null}
      <div className="fin-card is-flush">
        {error ? <ErrorBox message={error} onRetry={load} /> : null}
        {!error && !data ? <div className="fin-loading fin-muted">Cargando…</div> : null}
        {data && !data.materiales.length ? <Empty icon="ri-shopping-basket-2-line" title="Ningún material" text={query || proveedor ? 'Prueba con otros filtros.' : 'Aparecerán cuando haya facturas segregadas clasificadas como materiales.'} /> : null}
        {data && data.materiales.length ? <>
          <div className="fin-table-wrap"><table className="fin-table is-clickable">
            <thead><tr><th>Proveedor</th><th>Código</th><th>Material</th><th>Contenido</th><th className="fin-num">Compras</th>
              {prices ? <><th className="fin-num">Último precio</th><th className="fin-num">Media</th><th>Última compra</th></> : null}</tr></thead>
            <tbody>{data.materiales.map((m) => (
              <tr key={m.id} {...rowOpen(m)}>
                <td className="fin-ellipsis">{m.supplier.name}</td>
                <td className="fin-nowrap"><strong>{m.code || '—'}</strong></td>
                <td className="is-wide">{m.name}{m.active ? null : <> <Badge bg="#EDEDEA" fg="#3A3A38">Inactivo</Badge></>}
                  {dimsText(m.dims).length ? <div className="fin-muted fin-small">{dimsText(m.dims).join(' · ')}</div> : null}</td>
                <td className="fin-nowrap">{contentText(m) || <span className="fin-muted">{`1 ${m.purchaseUnit}`}</span>}</td>
                <td className="fin-num">{m.purchases}</td>
                {prices ? <>
                  <td className="fin-num fin-nowrap">{m.price?.lastNet ? <>{eur4(m.price.lastNet)}{m.price.ivaEstimado ? <span className="fin-muted" title="Solo se conocía el importe con IVA: el neto es un cálculo al 21 %"> *</span> : null}<div className="fin-muted fin-small">{`por ${m.purchaseUnit}`}</div></> : '—'}</td>
                  <td className="fin-num fin-nowrap">{eur4(m.price?.avgNet)}</td>
                  <td className="fin-nowrap">{day(m.lastPurchaseOn)}</td>
                </> : null}
              </tr>
            ))}</tbody>
          </table></div>
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </> : null}
      </div>
      {prices ? <p className="fin-muted fin-small">Precios sin IVA por unidad de compra. Un asterisco indica que la factura solo traía el importe con IVA y el neto se ha calculado al 21 %.</p> : null}
    </div>
  );
}

function MaterialDialog({ id, readOnly, onClose, onSaved }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState(null);
  const fromMaterial = (m) => ({ displayName: m.name === m.originalName ? '' : m.name, purchaseUnit: m.purchaseUnit, contentQty: m.content ? String(Number(m.content.qty)).replace('.', ',') : '', contentUnit: m.content?.unit || '', notes: m.notes || '', active: m.active });
  useEffect(() => { api.material(id).then((r) => { setD(r); setF(fromMaterial(r.material)); }, (e) => setError(e.message)); }, [id]);
  const m = d?.material;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const dirty = m && f && Object.entries(fromMaterial(m)).some(([k, v]) => f[k] !== v);
  const save = async () => {
    setBusy(true); setError('');
    const i = fromMaterial(m);
    const body = {};
    if (f.displayName !== i.displayName) body.displayName = f.displayName.trim() || null;
    if (f.purchaseUnit !== i.purchaseUnit) body.purchaseUnit = f.purchaseUnit;
    if (f.contentQty !== i.contentQty || f.contentUnit !== i.contentUnit) { body.contentQty = f.contentQty.trim() || null; body.contentUnit = f.contentUnit.trim() || null; }
    if (f.notes !== i.notes) body.notes = f.notes.trim() || null;
    if (f.active !== i.active) body.active = f.active;
    try { const r = await api.materialGuardar(id, body); setD(r); setF(fromMaterial(r.material)); onSaved(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const canEdit = !readOnly && !!d?.compras;
  return (
    <Dialog wide title={m ? `${m.code || 'Sin código'} · ${m.name}` : 'Material'} onClose={busy ? undefined : onClose}
      actions={<>
        <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cerrar</button>
        {canEdit ? <button type="button" className="fin-btn is-primary" onClick={save} disabled={busy || !dirty}><i className="ri-save-line"></i>{busy ? 'Guardando…' : 'Guardar'}</button> : null}
      </>}>
      {error ? <span className="fin-error-inline">{error}</span> : null}
      {!m && !error ? <div className="fin-loading fin-muted">Cargando…</div> : null}
      {m ? <>
        <p className="fin-muted fin-small">{`${m.supplier.name}${m.supplier.taxId ? ` · ${m.supplier.taxId}` : ''}`}</p>
        <p><strong>Descripción en la factura:</strong> {m.originalName}</p>
        {dimsText(m.dims).length ? <p><strong>Medidas:</strong> {dimsText(m.dims).join(' · ')} <span className="fin-muted fin-small">(leídas de la descripción)</span></p> : null}
        {m.price ? <div className="fin-table-wrap"><table className="fin-table"><thead><tr><th className="fin-num">Última compra</th><th className="fin-num">Media</th><th className="fin-num">Mínimo</th><th className="fin-num">Máximo</th><th className="fin-num">Compras</th><th className="fin-num">Cantidad total</th></tr></thead>
          <tbody><tr><td className="fin-num">{eur4(m.price.lastNet)}</td><td className="fin-num">{eur4(m.price.avgNet)}</td><td className="fin-num">{eur4(m.price.minNet)}</td><td className="fin-num">{eur4(m.price.maxNet)}</td><td className="fin-num">{m.purchases}</td><td className="fin-num">{n4(m.totalQty)}</td></tr></tbody></table>
          <p className="fin-muted fin-small">{`Precio neto (sin IVA) por ${m.purchaseUnit}.${m.content ? ` Por ${m.content.unit}: ${eur4(Number(m.price.lastNet) / Number(m.content.qty))}.` : ''}`}</p></div> : null}
        {f ? <div className="obr-grid" style={{ marginTop: 12 }}>
          <label className="fin-field obr-span2"><span>Nombre (opcional, sustituye a la descripción)</span><input value={f.displayName} maxLength={200} onChange={set('displayName')} disabled={!canEdit || busy} placeholder={m.originalName} /></label>
          <label className="fin-field"><span>Unidad de compra</span><input value={f.purchaseUnit} maxLength={20} onChange={set('purchaseUnit')} disabled={!canEdit || busy} placeholder="ud, caja, saco…" /></label>
          <label className="fin-field"><span>Lo que trae cada unidad</span><input inputMode="decimal" value={f.contentQty} onChange={set('contentQty')} disabled={!canEdit || busy} placeholder="1,44" /></label>
          <label className="fin-field"><span>Unidad de ese contenido</span><input value={f.contentUnit} maxLength={20} onChange={set('contentUnit')} disabled={!canEdit || busy} placeholder="m², kg, l, ud, m" /></label>
          <label className="fin-field obr-span2"><span>Observaciones</span><input value={f.notes} maxLength={500} onChange={set('notes')} disabled={!canEdit || busy} /></label>
          <label className="fin-field"><span>Activo</span><input type="checkbox" checked={f.active} onChange={set('active')} disabled={!canEdit || busy} /></label>
        </div> : null}
        {canEdit ? <p className="fin-muted fin-small">El contenido se lee de la descripción y puede fallar: corrígelo aquí y no se vuelve a cambiar. La receta de una partida pide este material en la unidad de compra o en la de su contenido (p. ej. m² de una caja de 1,44 m²).</p> : null}
        {d.usos?.length ? <>
          <h3 className="obr-h3">{`Recetas que lo usan (${d.usos.length})`}</h3>
          <ul className="obr-receta">{d.usos.map((u) => <li key={u.code}><strong>{u.code}</strong>{` ${u.name || ''} · ${n4(u.quantity)} ${u.unit} por unidad${Number(u.wastePct) ? ` + ${n4(u.wastePct)} % merma` : ''}`}</li>)}</ul>
        </> : null}
        {d.compras ? <>
          <h3 className="obr-h3">{`Compras (${d.compras.length})`}</h3>
          <div className="fin-table-wrap"><table className="fin-table">
            <thead><tr><th>Fecha</th><th>Factura</th><th className="fin-num">Cantidad</th><th className="fin-num">Importe neto</th><th className="fin-num">Precio unitario</th><th>Descripción</th></tr></thead>
            <tbody>{d.compras.map((c) => (
              <tr key={c.id}>
                <td className="fin-nowrap">{day(c.date)}</td><td className="fin-nowrap">{c.documentNumber || '—'}</td>
                <td className="fin-num">{n4(c.quantity)}</td><td className="fin-num">{c.net ? eur4(c.net) : '—'}</td>
                <td className="fin-num fin-nowrap">{eur4(c.unitNet)}{c.ivaEstimado ? <span className="fin-muted" title="Neto calculado al 21 %"> *</span> : null}</td>
                <td className="fin-ellipsis is-wide" title={c.description}>{c.description}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </> : null}
      </> : null}
    </Dialog>
  );
}
