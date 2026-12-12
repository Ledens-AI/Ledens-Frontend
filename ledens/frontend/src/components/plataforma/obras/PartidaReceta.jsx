import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { Dialog } from '../finanzas/ui.jsx';
import { contentText, dimsText, eur4 } from './Materiales.jsx';

/* Recetas de las partidas (backend: presupuestos/recetas.js, migration 046):
 * the tools a partida requires (types of Ledens Tools) and the materials one
 * unit of it consumes. Shown in «Partidas» → Herramientas / Materiales; only
 * an admin edits them. Every change is saved at once and audited. Spanish only. */
const NUM = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 4 });
export const qty = (v) => (v === null || v === undefined || v === '' ? '—' : NUM.format(Number(v)));
const toInput = (v) => (v === null || v === undefined ? '' : String(Number(v)).replace('.', ','));
const UNITS = ['ud', 'm', 'm²', 'm³', 'kg', 'l', 'saco', 'caja', 'rollo', 'cartucho', 'bote'];
export const KINDS = {
  herramientas: { title: 'Herramientas', empty: 'Sin herramientas', edit: 'Editar herramientas' },
  materiales: { title: 'Materiales', empty: 'Sin materiales', edit: 'Editar materiales' },
};

// The name of a material of a receta as a link. Linked to the catálogo: opens its ficha in
// «Materiales». Not in the catálogo (free text): red, and opens the panel to link it / add its details.
export function MatLink({ m, onMaterial }) {
  if (m.generic) return <strong title={`Material genérico: se elige entre ${(m.opciones || []).map((o) => o.name).join(', ')}`}>{m.name}<span className="obr-chip obr-chip-generico">genérico</span></strong>;
  if (!onMaterial) return <strong>{m.name}</strong>;
  const linked = !!m.materialId;
  const go = (e) => { e.preventDefault(); e.stopPropagation(); onMaterial(m); };
  return linked
    ? <a href={`#material-${m.materialId}`} className="obr-matlink" title="Ver los detalles del material en Materiales" onClick={go}>{m.name}</a>
    : <button type="button" className="obr-matlink is-missing" title="No está en el catálogo de Materiales: haz clic para añadir sus detalles" onClick={go}><i className="ri-error-warning-line" aria-hidden="true"></i>{m.name}</button>;
}

// One cell of the table: what the partida's receta says, in short. With `onMaterial`, each
// material is a link (see MatLink).
export function RecetaResumen({ receta, kind, unit, onMaterial }) {
  const rows = receta?.[kind] || [];
  if (!rows.length) return <span className="fin-muted">{KINDS[kind].empty}</span>;
  if (kind === 'herramientas') {
    return <span className="obr-chips">{rows.map((h) => <span key={h.id} className="obr-chip" title={h.category}>{h.quantity > 1 ? `${h.name} ×${h.quantity}` : h.name}</span>)}</span>;
  }
  return (
    <>
      <ul className="obr-receta">{rows.map((m) => (
        <li key={m.id}><MatLink m={m} onMaterial={onMaterial} />{` · ${qty(m.quantity)} ${m.unit}${unit ? ` por ${unit}` : ''}${Number(m.wastePct) ? ` + ${qty(m.wastePct)} % merma` : ''}`}
          {m.coste?.net != null ? ` · ${eur4(m.coste.net)}${m.generic ? ' (el más alto)' : ''}` : ''}</li>
      ))}</ul>
      <CosteTotal coste={receta.coste} unit={unit} />
    </>
  );
}

// «≈ 23,40 € por m² en materiales»: the cost of the receta's materials per unit of the
// partida (admins only; net of VAT, from the last purchase of each linked material).
export function CosteTotal({ coste, unit }) {
  if (!coste) return null;
  if (!coste.conPrecio) return <p className="fin-muted fin-small">Sin coste: ningún material está enlazado con el catálogo con compras.</p>;
  const range = coste.min !== coste.max;
  return (
    <p className="obr-coste">
      <strong>{`≈ ${eur4(coste.net)}`}</strong>{` por ${unit || 'unidad'} en materiales, sin IVA`}
      {range ? <span className="fin-muted fin-small">{` (entre ${eur4(coste.min)} y ${eur4(coste.max)} según la compra más barata o más cara)`}</span> : null}
      {coste.sinPrecio ? <span className="fin-warn-inline">{` · faltan ${coste.sinPrecio} ${coste.sinPrecio === 1 ? 'material' : 'materiales'} sin precio`}</span> : null}
      {coste.ivaEstimado ? <span className="fin-muted fin-small"> · algún neto está calculado al 21 %</span> : null}
    </p>
  );
}

const FALTA = { sin_enlace: 'Sin enlace al catálogo', sin_compras: 'Sin compras', unidad: 'La unidad no coincide con la del material' };
function CosteCell({ coste }) {
  if (!coste) return null;
  if (coste.falta) return <span className="fin-muted fin-small" title={FALTA[coste.falta]}>{coste.falta === 'sin_enlace' ? '—' : 'sin precio'}</span>;
  return <span title={coste.generico ? `Precio genérico: el del modelo más caro (${eur4(coste.unitNet)} por unidad)` : `${eur4(coste.unitNet)} por unidad · entre ${eur4(coste.min)} y ${eur4(coste.max)}`}>{eur4(coste.net)}{coste.ivaEstimado ? ' *' : ''}</span>;
}

// What the catalogue says of a linked material, under its name.
function Vinculo({ m, row, onMaterial }) {
  if (row?.generic) return null; // its models are listed by Opciones
  if (!m) {
    return onMaterial && row ? <div className="fin-small"><button type="button" className="obr-matlink is-missing" title="No está en el catálogo de Materiales: haz clic para añadir sus detalles" onClick={() => onMaterial(row)}><i className="ri-error-warning-line" aria-hidden="true"></i>Sin enlace al catálogo · añadir detalles</button></div> : null;
  }
  const bits = [m.supplier.name, m.code, ...dimsText(m.dims), contentText(m)].filter(Boolean);
  return (
    <div className="fin-muted fin-small" title={m.originalName}>{`Catálogo · ${bits.join(' · ')}`}
      {onMaterial && row ? <> · <a href={`#material-${m.id}`} className="obr-matlink" onClick={(e) => { e.preventDefault(); onMaterial(row); }}>Ver en Materiales</a></> : null}</div>
  );
}

export function RecetaDialog({ partida, kind, readOnly, onClose, onChange, onMaterial }) {
  const code = partida.values.id_partida;
  const unit = partida.values.unit_source;
  const [receta, setReceta] = useState(partida.receta || { herramientas: [], materiales: [] });
  useEffect(() => { if (partida.receta) setReceta(partida.receta); }, [partida.receta]); // a row linked from the panel of a free-text material
  const [types, setTypes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (kind === 'herramientas' && !readOnly) api.herramientasTipos().then(setTypes, (e) => setError(e.message)); }, [kind, readOnly]);
  const run = async (fn) => {
    setBusy(true); setError('');
    try { const r = await fn(); setReceta(r); onChange?.(r); return true; } catch (e) { setError(e.message); return false; } finally { setBusy(false); }
  };
  const rows = receta[kind] || [];
  return (
    <Dialog wide title={`${KINDS[kind].title} · ${code} · ${partida.values.name || ''}`} onClose={busy ? undefined : onClose}
      actions={<button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cerrar</button>}>
      <p className="fin-muted fin-small">{kind === 'herramientas'
        ? 'Herramientas obligatorias para ejecutar esta partida (cantidad por cuadrilla). Al comenzar la obra se comparan con las que hay en ella y se pueden solicitar las que faltan.'
        : `Cantidad de cada material por 1 ${unit || 'unidad'} de la partida, más la merma. Al presupuestar se multiplica por la medición de cada línea. Un material enlazado con el catálogo (comprado en una factura) da el coste: precio de su última compra × cantidad × merma.`}</p>
      {error ? <span className="fin-error-inline">{error}</span> : null}
      {rows.length ? (
        <div className="fin-table-wrap"><table className="fin-table">
          <thead><tr>{kind === 'herramientas'
            ? <><th>Herramienta</th><th>Categoría</th><th className="fin-num">Cantidad</th><th>Observaciones</th></>
            : <><th>Material</th><th>Unidad</th><th className="fin-num">{`Por ${unit || 'unidad'}`}</th><th className="fin-num">Merma %</th>{receta.coste ? <th className="fin-num">{`Coste por ${unit || 'unidad'}`}</th> : null}<th>Observaciones</th></>}
            {readOnly ? null : <th><span className="fin-sr">Acciones</span></th>}</tr></thead>
          <tbody>{rows.map((r) => kind === 'herramientas'
            ? <ToolRow key={r.id} row={r} readOnly={readOnly} busy={busy} onSave={(b) => run(() => api.recetaUpdate(code, kind, r.id, b))} onRemove={() => run(() => api.recetaRemove(code, kind, r.id))} />
            : <MatRow key={r.id} row={r} unit={unit} onMaterial={onMaterial} readOnly={readOnly} busy={busy} showCost={!!receta.coste} onSave={(b) => run(() => api.recetaUpdate(code, kind, r.id, b))} onRemove={() => run(() => api.recetaRemove(code, kind, r.id))} />)}</tbody>
        </table></div>
      ) : <p className="fin-muted">{`${KINDS[kind].empty} todavía.`}</p>}
      {kind === 'materiales' ? <CosteTotal coste={receta.coste} unit={unit} /> : null}
      {readOnly ? null : kind === 'herramientas'
        ? <AddTool types={types} busy={busy} taken={rows.map((r) => r.toolTypeId)} onAdd={(b) => run(() => api.recetaAdd(code, kind, b))} />
        : <>
          <AddMat unit={unit} busy={busy} taken={rows.map((r) => r.materialId).filter(Boolean)} onAdd={(b) => run(() => api.recetaAdd(code, kind, b))} />
          <AddGenerico unit={unit} busy={busy} onAdd={(b) => run(() => api.recetaAdd(code, kind, { ...b, generico: true }))} />
        </>}
    </Dialog>
  );
}

function ToolRow({ row, readOnly, busy, onSave, onRemove }) {
  const [f, setF] = useState({ quantity: String(row.quantity), notes: row.notes || '' });
  useEffect(() => { setF({ quantity: String(row.quantity), notes: row.notes || '' }); }, [row.quantity, row.notes]);
  const dirty = f.quantity !== String(row.quantity) || f.notes !== (row.notes || '');
  return (
    <tr>
      <td><strong>{row.name}</strong>{row.origin === 'inicial' ? <span className="fin-muted fin-small"> · inicial</span> : null}</td>
      <td>{row.category}</td>
      <td className="fin-num">{readOnly ? row.quantity : <input className="obr-num-input" type="number" min="1" max="99" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} disabled={busy} aria-label="Cantidad" />}</td>
      <td>{readOnly ? row.notes || '—' : <input value={f.notes} maxLength={500} onChange={(e) => setF({ ...f, notes: e.target.value })} disabled={busy} aria-label="Observaciones" />}</td>
      {readOnly ? null : <td className="fin-nowrap">
        {dirty ? <button type="button" className="fin-btn is-primary" disabled={busy || !(Number(f.quantity) >= 1)} onClick={() => onSave({ quantity: f.quantity, notes: f.notes })}>Guardar</button> : null}
        <button type="button" className="fin-btn" disabled={busy} onClick={onRemove} title="Quitar de la partida"><i className="ri-delete-bin-line"></i>Quitar</button>
      </td>}
    </tr>
  );
}

function MatRow({ row, readOnly, busy, showCost, unit, onSave, onRemove, onMaterial }) {
  const init = () => ({ name: row.name, unit: row.unit, quantity: toInput(row.quantity), wastePct: toInput(row.wastePct), notes: row.notes || '' });
  const [f, setF] = useState(init);
  useEffect(() => { setF(init()); }, [row.name, row.unit, row.quantity, row.wastePct, row.notes]); // eslint-disable-line react-hooks/exhaustive-deps
  const i = init();
  const dirty = Object.keys(i).some((k) => f[k] !== i[k]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  if (readOnly) {
    return <tr><td><strong>{row.name}</strong><Vinculo m={row.material} row={row} onMaterial={onMaterial} />{row.generic ? <Opciones row={row} readOnly /> : null}</td><td>{row.unit}</td><td className="fin-num">{qty(row.quantity)}</td><td className="fin-num">{qty(row.wastePct)}</td>{showCost ? <td className="fin-num fin-nowrap"><CosteCell coste={row.coste} /></td> : null}<td>{row.notes || '—'}</td></tr>;
  }
  return (
    <tr>
      <td><input value={f.name} maxLength={160} onChange={set('name')} disabled={busy} aria-label="Material" />{row.origin === 'inicial' ? <span className="fin-muted fin-small"> inicial</span> : null}<Vinculo m={row.material} row={row} onMaterial={onMaterial} />{row.generic ? <Opciones row={row} busy={busy} onSave={onSave} /> : null}</td>
      <td><input className="obr-unit-input" list={row.material ? `receta-unidades-${row.id}` : 'receta-unidades'} value={f.unit} maxLength={20} onChange={set('unit')} disabled={busy} aria-label="Unidad" />
        {row.material ? <datalist id={`receta-unidades-${row.id}`}>{[row.material.content?.unit, row.material.purchaseUnit].filter(Boolean).map((u) => <option key={u} value={u} />)}</datalist> : null}</td>
      <td className="fin-num"><input className="obr-num-input" inputMode="decimal" value={f.quantity} onChange={set('quantity')} disabled={busy} aria-label="Cantidad por unidad" /></td>
      <td className="fin-num"><input className="obr-num-input" inputMode="decimal" value={f.wastePct} onChange={set('wastePct')} disabled={busy} aria-label="Merma %" /></td>
      {showCost ? <td className="fin-num fin-nowrap"><CosteCell coste={row.coste} /></td> : null}
      <td><input value={f.notes} maxLength={500} onChange={set('notes')} disabled={busy} aria-label="Observaciones" /></td>
      <td className="fin-nowrap">
        {dirty ? <button type="button" className="fin-btn is-primary" disabled={busy || !f.name.trim() || !f.unit.trim() || !f.quantity} onClick={() => onSave(f)}>Guardar</button> : null}
        {row.materialId && !row.generic ? <button type="button" className="fin-btn" disabled={busy} onClick={() => onSave({ materialId: null })} title="Deja el material como texto libre, sin precio"><i className="ri-link-unlink"></i>Desenlazar</button> : null}
        <button type="button" className="fin-btn" disabled={busy} onClick={onRemove} title="Quitar de la partida"><i className="ri-delete-bin-line"></i>Quitar</button>
      </td>
    </tr>
  );
}

function AddTool({ types, busy, taken, onAdd }) {
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [category, setCategory] = useState('');
  const match = types?.types.find((t) => t.name.toLowerCase() === name.trim().toLowerCase());
  const isNew = !!name.trim() && !match;
  const add = async () => {
    const ok = await onAdd(match ? { toolTypeId: match.id, quantity } : { name: name.trim(), category: category || undefined, quantity });
    if (ok) { setName(''); setQuantity('1'); setCategory(''); }
  };
  return (
    <div className="fin-card obr-receta-add">
      <h3 className="obr-h3">Añadir herramienta</h3>
      <div className="obr-grid">
        <label className="fin-field obr-span2"><span>Herramienta</span>
          <input list="receta-herramientas" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Escribe o elige del inventario" disabled={busy} />
          <datalist id="receta-herramientas">{(types?.types || []).filter((t) => !taken.includes(t.id)).map((t) => <option key={t.id} value={t.name}>{t.category}</option>)}</datalist></label>
        <label className="fin-field"><span>Cantidad</span><input type="number" min="1" max="99" value={quantity} onChange={(e) => setQuantity(e.target.value)} disabled={busy} /></label>
        {isNew ? <label className="fin-field"><span>Categoría (nueva herramienta)</span>
          <input list="receta-categorias" value={category} maxLength={80} onChange={(e) => setCategory(e.target.value)} placeholder="General" disabled={busy} />
          <datalist id="receta-categorias">{(types?.categories || []).map((c) => <option key={c} value={c} />)}</datalist></label> : null}
      </div>
      {isNew ? <p className="fin-muted fin-small">No está en el inventario de Herramientas: se crea allí como tipo nuevo, sin unidades.</p> : null}
      {match && taken.includes(match.id) ? <p className="fin-error-inline">Ya está en esta partida.</p> : null}
      <button type="button" className="fin-btn is-primary" disabled={busy || !name.trim() || !(Number(quantity) >= 1) || (match && taken.includes(match.id))} onClick={add}><i className="ri-add-line"></i>Añadir</button>
    </div>
  );
}

function AddMat({ unit, busy, taken, onAdd }) {
  const empty = { name: '', unit: '', quantity: '', wastePct: '0', notes: '' };
  const [f, setF] = useState(empty);
  const [picked, setPicked] = useState(null); // material of the catálogo
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [searchError, setSearchError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  // Search the catálogo as you type, without one request per key.
  useEffect(() => {
    if (picked || q.trim().length < 2) { setFound(null); return undefined; }
    let live = true;
    const t = setTimeout(() => api.materialesBuscar(q.trim()).then((r) => { if (live) { setFound(r.materiales); setSearchError(''); } }, (e) => live && setSearchError(e.message)), 300);
    return () => { live = false; clearTimeout(t); };
  }, [q, picked]);
  const pick = (m) => { setPicked(m); setF({ ...empty, unit: m.content?.unit || m.purchaseUnit }); setFound(null); setQ(''); };
  const units = picked ? [picked.content?.unit, picked.purchaseUnit].filter(Boolean) : [];
  const add = async () => {
    const ok = await onAdd(picked ? { materialId: picked.id, unit: f.unit, quantity: f.quantity, wastePct: f.wastePct, notes: f.notes } : f);
    if (ok) { setF(empty); setPicked(null); }
  };
  const precioUnidad = picked?.price?.lastNet != null && f.unit
    ? (f.unit === picked.content?.unit ? Number(picked.price.lastNet) / Number(picked.content.qty) : f.unit === picked.purchaseUnit ? Number(picked.price.lastNet) : null) : null;
  return (
    <div className="fin-card obr-receta-add">
      <h3 className="obr-h3">Añadir material</h3>
      {picked ? (
        <div className="obr-picked">
          <strong>{picked.name}</strong>
          <div className="fin-muted fin-small">{[picked.supplier.name, picked.code, ...dimsText(picked.dims), contentText(picked)].filter(Boolean).join(' · ')}</div>
          {picked.price?.lastNet != null ? <div className="fin-small">{`Última compra: ${eur4(picked.price.lastNet)} por ${picked.purchaseUnit}`}{precioUnidad != null && f.unit ? ` · ${eur4(precioUnidad)} por ${f.unit}` : ''}</div> : picked.price ? <div className="fin-small fin-muted">Sin compras con precio</div> : null}
          <button type="button" className="fin-btn" disabled={busy} onClick={() => { setPicked(null); setF(empty); }}><i className="ri-close-line"></i>Elegir otro</button>
        </div>
      ) : (
        <label className="fin-field"><span>Buscar en el catálogo (código del proveedor, nombre…)</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="p. ej. azulejo 31x60, cemento cola, 12345678" disabled={busy} /></label>
      )}
      {!picked && searchError ? <span className="fin-error-inline">{searchError}</span> : null}
      {!picked && found ? (found.length ? (
        <ul className="obr-catalogo">{found.map((m) => (
          <li key={m.id}><button type="button" onClick={() => pick(m)} disabled={busy}>
            <strong>{m.name}</strong>
            <span className="fin-muted fin-small">{[m.supplier.name, m.code, ...dimsText(m.dims), contentText(m)].filter(Boolean).join(' · ')}{m.price?.lastNet != null ? ` · ${eur4(m.price.lastNet)} / ${m.purchaseUnit}` : ''}</span>
            {taken?.includes(m.id) ? <span className="fin-muted fin-small"> · ya está en esta partida</span> : null}
          </button></li>
        ))}</ul>
      ) : <p className="fin-muted fin-small">Ningún material del catálogo coincide. Puedes escribirlo abajo como texto libre (sin precio).</p>) : null}
      <div className="obr-grid">
        {picked ? null : <label className="fin-field obr-span2"><span>O un material sin enlace (texto libre, sin precio)</span><input value={f.name} maxLength={160} onChange={set('name')} placeholder="p. ej. Pintura plástica" disabled={busy} /></label>}
        <label className="fin-field"><span>{picked ? `Unidad (${units.join(' o ')})` : 'Unidad del material'}</span>
          <input list="receta-unidades" value={f.unit} maxLength={20} onChange={set('unit')} placeholder="l, kg, ud…" disabled={busy} /></label>
        <label className="fin-field"><span>{`Cantidad por ${unit || 'unidad'} de partida`}</span><input inputMode="decimal" value={f.quantity} onChange={set('quantity')} placeholder="0,25" disabled={busy} /></label>
        <label className="fin-field"><span>Merma %</span><input inputMode="decimal" value={f.wastePct} onChange={set('wastePct')} disabled={busy} /></label>
        <label className="fin-field"><span>Observaciones</span><input value={f.notes} maxLength={500} onChange={set('notes')} disabled={busy} /></label>
      </div>
      <datalist id="receta-unidades">{(picked ? units : UNITS).map((u) => <option key={u} value={u} />)}</datalist>
      <button type="button" className="fin-btn is-primary" disabled={busy || (!picked && !f.name.trim()) || !f.unit.trim() || !f.quantity.trim() || (picked && taken?.includes(picked.id))} onClick={add}><i className="ri-add-line"></i>Añadir</button>
    </div>
  );
}

// The models of a generic material: the materials of the catálogo the team chooses between when
// the partida goes into a presupuesto (the door of a mueble alto: Menorca, Toledo, Sevilla).
// Until one is chosen the receta counts the dearest one: «precio genérico» (admins see prices).
function Opciones({ row, readOnly, busy, onSave }) {
  const opts = row.opciones || [];
  const top = row.coste?.opcionMasCara;
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  useEffect(() => {
    if (!adding || q.trim().length < 2) { setFound(null); return undefined; }
    let live = true;
    const t = setTimeout(() => api.materialesBuscar(q.trim()).then((r) => live && setFound(r.materiales), () => live && setFound([])), 300);
    return () => { live = false; clearTimeout(t); };
  }, [q, adding]);
  const ids = opts.map((o) => o.id);
  return (
    <div className="obr-opciones">
      <span className="fin-muted fin-small">{opts.length ? 'Se elige entre:' : 'Sin modelos activos en el catálogo'}</span>
      <ul>{opts.map((o) => (
        <li key={o.id}>
          <span>{o.name}</span>
          <span className="fin-muted fin-small">{[o.supplier.name, o.code].filter(Boolean).join(' · ')}</span>
          {o.coste && !o.coste.falta ? <span className={'fin-small' + (o.id === top ? ' obr-top' : ' fin-muted')}>{`${eur4(o.coste.net)}${o.id === top ? ' · precio genérico' : ''}`}</span> : o.coste ? <span className="fin-muted fin-small">sin precio</span> : null}
          {readOnly ? null : <button type="button" className="fin-btn is-ghost is-small" disabled={busy} title="Quitar este modelo" aria-label={`Quitar ${o.name}`} onClick={() => onSave({ opciones: ids.filter((x) => x !== o.id) })}><i className="ri-close-line"></i></button>}
        </li>
      ))}</ul>
      {readOnly ? null : adding ? (
        <div>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar el modelo en el catálogo…" disabled={busy} aria-label="Buscar modelo" />
          {found ? (found.length ? (
            <ul className="obr-catalogo">{found.map((m) => {
              const ok = [m.content?.unit, m.purchaseUnit].some((u) => u && u.toLowerCase() === String(row.unit).toLowerCase());
              return (
                <li key={m.id}><button type="button" disabled={busy || !ok || ids.includes(m.id)} onClick={async () => { await onSave({ opciones: [...ids, m.id] }); setAdding(false); setQ(''); }}>
                  <strong>{m.name}</strong>
                  <span className="fin-muted fin-small">{[m.supplier.name, m.code, m.price?.lastNet != null ? `${eur4(m.price.lastNet)} / ${m.purchaseUnit}` : null].filter(Boolean).join(' · ')}{ids.includes(m.id) ? ' · ya está' : !ok ? ` · no se mide en ${row.unit}` : ''}</span>
                </button></li>
              );
            })}</ul>
          ) : <p className="fin-muted fin-small">Ningún material del catálogo coincide.</p>) : null}
          <button type="button" className="fin-btn is-small" onClick={() => { setAdding(false); setQ(''); }}>Cancelar</button>
        </div>
      ) : <button type="button" className="fin-btn is-small" disabled={busy} onClick={() => setAdding(true)}><i className="ri-add-line"></i>Añadir modelo</button>}
    </div>
  );
}

// «Añadir material genérico»: a receta row whose model is chosen per presupuesto line.
function AddGenerico({ unit, busy, onAdd }) {
  const empty = { name: '', unit: 'ud', quantity: '1', wastePct: '0', notes: '' };
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(empty);
  const [picked, setPicked] = useState([]); // materials of the catálogo
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  useEffect(() => {
    if (!open || q.trim().length < 2) { setFound(null); return undefined; }
    let live = true;
    const t = setTimeout(() => api.materialesBuscar(q.trim()).then((r) => live && setFound(r.materiales), () => live && setFound([])), 300);
    return () => { live = false; clearTimeout(t); };
  }, [q, open]);
  const fits = (m) => [m.content?.unit, m.purchaseUnit].some((u) => u && u.toLowerCase() === f.unit.trim().toLowerCase());
  const top = picked.reduce((a, m) => (m.price?.lastNet != null && (a == null || Number(m.price.lastNet) > Number(a.price.lastNet)) ? m : a), null);
  const add = async () => {
    const ok = await onAdd({ ...f, opciones: picked.map((m) => m.id) });
    if (ok) { setF(empty); setPicked([]); setQ(''); setOpen(false); }
  };
  if (!open) return <div className="obr-receta-add"><button type="button" className="fin-btn" disabled={busy} onClick={() => setOpen(true)}><i className="ri-stack-line"></i>Añadir material genérico…</button></div>;
  return (
    <div className="fin-card obr-receta-add">
      <h3 className="obr-h3">Añadir material genérico</h3>
      <p className="fin-muted fin-small">Para lo que se elige al presupuestar (la puerta y el tirador de un mueble: Menorca, Toledo o Sevilla). Elige los modelos posibles: mientras no se elija uno, la receta cuenta el más caro como precio genérico; al elegirlo en el presupuesto, el real.</p>
      <div className="obr-grid">
        <label className="fin-field obr-span2"><span>Material</span><input value={f.name} maxLength={160} onChange={set('name')} placeholder="p. ej. Puerta de mueble" disabled={busy} /></label>
        <label className="fin-field"><span>Unidad</span><input list="receta-unidades" value={f.unit} maxLength={20} onChange={set('unit')} disabled={busy} /></label>
        <label className="fin-field"><span>{`Cantidad por ${unit || 'unidad'} de partida`}</span><input inputMode="decimal" value={f.quantity} onChange={set('quantity')} disabled={busy} /></label>
        <label className="fin-field"><span>Merma %</span><input inputMode="decimal" value={f.wastePct} onChange={set('wastePct')} disabled={busy} /></label>
        <label className="fin-field"><span>Observaciones</span><input value={f.notes} maxLength={500} onChange={set('notes')} disabled={busy} /></label>
      </div>
      <h4 className="obr-h3">{`Modelos (${picked.length})`}</h4>
      {picked.length ? <ul className="obr-opciones-lista">{picked.map((m) => (
        <li key={m.id}><span>{m.name}</span>
          <span className="fin-muted fin-small">{[m.supplier.name, m.code].filter(Boolean).join(' · ')}</span>
          <span className={'fin-small' + (m === top ? ' obr-top' : ' fin-muted')}>{m.price?.lastNet != null ? `${eur4(m.price.lastNet)} / ${m.purchaseUnit}${m === top ? ' · precio genérico' : ''}` : 'sin precio'}</span>
          <button type="button" className="fin-btn is-ghost is-small" aria-label={`Quitar ${m.name}`} onClick={() => setPicked(picked.filter((x) => x.id !== m.id))}><i className="ri-close-line"></i></button></li>
      ))}</ul> : <p className="fin-muted fin-small">Busca y añade al menos dos modelos.</p>}
      <label className="fin-field"><span>Buscar en el catálogo (código del proveedor, nombre…)</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="p. ej. puerta Menorca" disabled={busy} /></label>
      {found ? (found.length ? (
        <ul className="obr-catalogo">{found.map((m) => (
          <li key={m.id}><button type="button" disabled={busy || picked.some((x) => x.id === m.id) || !fits(m)} onClick={() => setPicked([...picked, m])}>
            <strong>{m.name}</strong>
            <span className="fin-muted fin-small">{[m.supplier.name, m.code, ...dimsText(m.dims), m.price?.lastNet != null ? `${eur4(m.price.lastNet)} / ${m.purchaseUnit}` : null].filter(Boolean).join(' · ')}{picked.some((x) => x.id === m.id) ? ' · ya añadido' : !fits(m) ? ` · no se mide en ${f.unit}` : ''}</span>
          </button></li>
        ))}</ul>
      ) : <p className="fin-muted fin-small">Ningún material del catálogo coincide.</p>) : null}
      <div className="obr-actions">
        <button type="button" className="fin-btn" disabled={busy} onClick={() => { setOpen(false); setF(empty); setPicked([]); setQ(''); }}>Cancelar</button>
        <button type="button" className="fin-btn is-primary" disabled={busy || !f.name.trim() || !f.unit.trim() || !f.quantity.trim() || picked.length < 2} onClick={add}><i className="ri-add-line"></i>Añadir material genérico</button>
      </div>
    </div>
  );
}
