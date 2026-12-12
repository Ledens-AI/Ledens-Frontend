import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { Dialog } from '../finanzas/ui.jsx';
import { contentText, dimsText, eur4 } from './Materiales.jsx';

/* Panel de un material de la receta de una partida que NO está en el catálogo de Materiales
 * (texto libre, sin precio; en rojo en la lista). Permite añadir sus detalles — nombre,
 * unidad, cantidad, merma, observaciones — y enlazarlo con un material del catálogo
 * (lo comprado en las facturas) para que tenga precio. Admin only; with «Ver como» it only
 * shows. The catálogo is fed by the invoices, so a product Ledens has not bought does not
 * appear in it yet. Spanish only. */
const toInput = (v) => (v === null || v === undefined ? '' : String(Number(v)).replace('.', ','));
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

export default function MaterialEnlace({ code, row, unit, readOnly, onClose, onSaved }) {
  const init = { name: row.name, unit: row.unit, quantity: toInput(row.quantity), wastePct: toInput(row.wastePct), notes: row.notes || '' };
  const [f, setF] = useState(init);
  const [picked, setPicked] = useState(null);
  const [q, setQ] = useState(row.name || '');
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const dirty = Object.keys(init).some((k) => f[k] !== init[k]);
  useEffect(() => {
    if (picked || readOnly || q.trim().length < 2) { setFound(null); return undefined; }
    let live = true;
    const t = setTimeout(() => api.materialesBuscar(q.trim()).then((r) => { if (live) { setFound(r.materiales); setError(''); } }, (e) => live && setError(e.message)), 300);
    return () => { live = false; clearTimeout(t); };
  }, [q, picked, readOnly]);
  const unitsOf = (m) => [m.content?.unit, m.purchaseUnit].filter(Boolean);
  const pick = (m) => {
    const u = unitsOf(m).find((x) => same(x, f.unit));
    setPicked(m); setFound(null);
    setF((x) => ({ ...x, unit: u || '' }));
  };
  const unpick = () => { setPicked(null); setF((x) => ({ ...x, unit: row.unit })); };
  const save = async () => {
    setBusy(true); setError('');
    const body = {};
    for (const k of Object.keys(init)) if (f[k] !== init[k]) body[k] = f[k];
    if (picked) { body.materialId = picked.id; body.unit = f.unit; body.quantity = f.quantity; }
    try { const r = await api.recetaUpdate(code, 'materiales', row.id, body); onSaved(r, !!picked); } catch (e) { setError(e.message); setBusy(false); }
  };
  const units = picked ? unitsOf(picked) : [];
  const unitChanged = picked && !units.some((x) => same(x, row.unit));
  return (
    <Dialog wide title={`Material sin enlace · ${row.name}`} onClose={busy ? undefined : onClose}
      actions={<>
        <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cerrar</button>
        {readOnly ? null : <button type="button" className="fin-btn is-primary" onClick={save}
          disabled={busy || (!picked && !dirty) || !f.name.trim() || !f.unit.trim() || !f.quantity.trim()}><i className={picked ? 'ri-links-line' : 'ri-save-line'}></i>{busy ? 'Guardando…' : picked ? 'Enlazar con este material' : 'Guardar detalles'}</button>}
      </>}>
      <p className="obr-alert-red"><i className="ri-error-warning-line" aria-hidden="true"></i>{' Este material no está en el catálogo de Materiales: es un texto libre de la receta y no tiene precio, así que no cuenta en el coste de materiales. '}
        {readOnly ? '' : 'Añade sus detalles o enlázalo con un material del catálogo (lo comprado en las facturas).'}</p>
      {error ? <span className="fin-error-inline">{error}</span> : null}
      <div className="obr-grid">
        <label className="fin-field obr-span2"><span>Material</span><input value={f.name} maxLength={160} onChange={set('name')} disabled={busy || readOnly} /></label>
        <label className="fin-field"><span>{picked ? `Unidad (${units.join(' o ')})` : 'Unidad'}</span>
          {picked
            ? <select value={f.unit} onChange={set('unit')} disabled={busy}><option value="">Elige la unidad…</option>{units.map((u) => <option key={u} value={u}>{u}</option>)}</select>
            : <input list="enlace-unidades" value={f.unit} maxLength={20} onChange={set('unit')} disabled={busy || readOnly} />}</label>
        <label className="fin-field"><span>{`Cantidad por ${unit || 'unidad'} de partida`}</span><input inputMode="decimal" value={f.quantity} onChange={set('quantity')} disabled={busy || readOnly} /></label>
        <label className="fin-field"><span>Merma %</span><input inputMode="decimal" value={f.wastePct} onChange={set('wastePct')} disabled={busy || readOnly} /></label>
        <label className="fin-field obr-span2"><span>Observaciones</span><input value={f.notes} maxLength={500} onChange={set('notes')} disabled={busy || readOnly} /></label>
      </div>
      <datalist id="enlace-unidades">{['ud', 'm', 'm²', 'm³', 'kg', 'l', 'saco', 'caja', 'rollo', 'cartucho', 'bote'].map((u) => <option key={u} value={u} />)}</datalist>
      {unitChanged ? <p className="fin-warn-inline">{`La receta lo medía en «${row.unit}» y el catálogo lo tiene en ${units.join(' o ')}: elige la unidad y revisa la cantidad.`}</p> : null}
      {readOnly ? null : (
        <div className="obr-receta-add">
          <h3 className="obr-h3">Enlazar con el catálogo</h3>
          {picked ? (
            <div className="obr-picked">
              <strong>{picked.name}</strong>
              <div className="fin-muted fin-small">{[picked.supplier.name, picked.code, ...dimsText(picked.dims), contentText(picked)].filter(Boolean).join(' · ')}</div>
              {picked.price?.lastNet != null ? <div className="fin-small">{`Última compra: ${eur4(picked.price.lastNet)} por ${picked.purchaseUnit}`}</div> : null}
              <button type="button" className="fin-btn" disabled={busy} onClick={unpick}><i className="ri-close-line"></i>Elegir otro</button>
            </div>
          ) : (
            <>
              <label className="fin-field"><span>Buscar en el catálogo (código del proveedor, nombre…)</span>
                <input type="search" value={q} onChange={(e) => setQ(e.target.value)} disabled={busy} /></label>
              {found ? (found.length ? (
                <ul className="obr-catalogo">{found.map((m) => (
                  <li key={m.id}><button type="button" onClick={() => pick(m)} disabled={busy}>
                    <strong>{m.name}</strong>
                    <span className="fin-muted fin-small">{[m.supplier.name, m.code, ...dimsText(m.dims), contentText(m)].filter(Boolean).join(' · ')}{m.price?.lastNet != null ? ` · ${eur4(m.price.lastNet)} / ${m.purchaseUnit}` : ''}</span>
                  </button></li>
                ))}</ul>
              ) : <p className="fin-muted fin-small">Ningún material del catálogo coincide. El catálogo solo se alimenta de las facturas segregadas: cuando se compre y clasifique como material, aparecerá en Materiales y podrás enlazarlo. Mientras tanto puedes guardar aquí sus detalles.</p>) : null}
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
