import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { Dialog } from '../finanzas/ui.jsx';
import { contentText, dimsText, eur4 } from './Materiales.jsx';

/* «Crear con el agente» (Partidas, admins; backend: presupuestos/partidaAgente.js, migration 055).
 * The admin describes a job; the agent researches in the background (materials of the catálogo de
 * Materiales, tools of Ledens Tools, the market price in Málaga) and leaves a DRAFT of the whole
 * partida with its receta. Nothing reaches the base until the admin reviews it here — every field
 * is editable — and presses «Crear partida». Before researching, the agent checks whether the base
 * already has an equal or similar partida: if so it stops (fase «similares») and the admin chooses
 * between using one of them or creating a new one anyway. Spanish only. */
const VAT = 1.21;
const NUM = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });
const toNum = (v) => { const s = String(v ?? '').trim().replace(/\s/g, ''); if (!s) return null; const n = Number(/,/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s); return Number.isFinite(n) ? n : null; };
const toInput = (v) => (v === null || v === undefined ? '' : String(v).replace('.', ','));
const POLL_MS = 3000;
const CONF = { alta: 'Alta', media: 'Media', baja: 'Baja' };
const PARECIDO = { igual: ['Igual', 'is-igual'], muy_parecida: ['Muy parecida', 'is-muy'], parecida: ['Parecida', ''] };

// The draft as editable text fields.
function toForm(d) {
  return {
    name: d.name || '', definition: d.definition || '', unit: d.unit || '', categoryCode: d.categoryCode || '', newCategoryName: d.newCategoryName || '',
    subcategoria: d.subcategoria || '', palabrasClave: d.palabrasClave || '', incluyeMateriales: d.incluyeMateriales || 'SI',
    price: toInput(d.priceInclVat),
    rend: d.rendimiento ? { cantidad: toInput(d.rendimiento.cantidad), oficiales: String(d.rendimiento.oficiales), peones: String(d.rendimiento.peones), horasJornada: toInput(d.rendimiento.horasJornada), confianza: d.rendimiento.confianza, fuente: d.rendimiento.fuente || '' }
      : { cantidad: '', oficiales: '1', peones: '1', horasJornada: '8', confianza: 'baja', fuente: '' },
    materiales: d.materiales.map((m) => ({ ...m, quantity: toInput(m.quantity), wastePct: toInput(m.wastePct), k0: Number(m.quantity) * (1 + Number(m.wastePct) / 100) })),
    herramientas: d.herramientas.map((h) => ({ ...h, quantity: String(h.quantity) })),
  };
}

export default function AgentePartida({ categories, units, onClose, onCreated, onUseExisting, initialTexto = '', initialUnidad = '', comprobada = false }) {
  const [texto, setTexto] = useState(initialTexto);
  const [unidad, setUnidad] = useState(initialUnidad);
  const [fase, setFase] = useState('form'); // form · trabajando · similares · revision
  const [similares, setSimilares] = useState([]);
  const [id, setId] = useState(null);
  const [pasos, setPasos] = useState([]);
  const [draft, setDraft] = useState(null);
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const failures = useRef(0);
  const since = useRef(Date.now());
  const [secs, setSecs] = useState(0); // time the agent has been working, shown so a long run does not look stuck

  useEffect(() => {
    if (fase !== 'trabajando') return undefined;
    since.current = Date.now(); setSecs(0);
    const t = setInterval(() => setSecs(Math.round((Date.now() - since.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, [fase]);

  // While it works, ask for the draft every few seconds.
  useEffect(() => {
    if (fase !== 'trabajando' || !id) return undefined;
    let live = true;
    const tick = async () => {
      try {
        const r = await api.partidaAgenteGet(id);
        if (!live) return;
        failures.current = 0;
        setPasos(r.pasos || []);
        if (r.estado === 'similares') { setSimilares(r.similares || []); setFase('similares'); }
        else if (r.estado === 'lista') { setDraft(r.borrador); setF(toForm(r.borrador)); setFase('revision'); }
        else if (r.estado === 'error') { setError(r.error || 'El agente no ha podido terminar.'); setFase('form'); }
      } catch (e) {
        if (!live) return;
        if (e.status === 404 || e.status === 403 || ++failures.current >= 5) { setError(e.message); setFase('form'); }
      }
    };
    const t = setInterval(tick, POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [fase, id]);

  const start = async () => {
    setBusy(true); setError('');
    try {
      const r = await api.partidaAgente({ texto: texto.trim(), unidad: unidad.trim() || undefined, comprobada: comprobada || undefined });
      failures.current = 0; setId(r.id); setPasos([]); setFase('trabajando');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  // The admin's answer to «ya existen partidas parecidas».
  const usar = async (code) => {
    setBusy(true); setError('');
    try { await api.partidaAgenteDecidir(id, { accion: 'existente', code }); onUseExisting?.(code, similares.find((x) => x.code === code)); } catch (e) { setError(e.message); setBusy(false); }
  };
  const nueva = async () => {
    setBusy(true); setError('');
    try { await api.partidaAgenteDecidir(id, { accion: 'nueva' }); setPasos([]); setFase('trabajando'); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const setRend = (k) => (e) => setF((x) => ({ ...x, rend: { ...x.rend, [k]: e.target.value } }));
  const setRow = (list, i, k) => (e) => setF((x) => ({ ...x, [list]: x[list].map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r)) }));
  const dropRow = (list, i) => () => setF((x) => ({ ...x, [list]: x[list].filter((_, j) => j !== i) }));

  // Cost of the receta per unit of the partida, as edited (the server priced the original quantities).
  const coste = useMemo(() => {
    if (!f) return null;
    let net = 0; let min = 0; let max = 0; let sin = 0;
    for (const m of f.materiales) {
      const q = toNum(m.quantity); const w = toNum(m.wastePct) ?? 0;
      if (m.coste?.falta || !(q > 0) || !m.k0) { sin += 1; continue; }
      const r = (q * (1 + w / 100)) / m.k0;
      net += m.coste.net * r; min += m.coste.min * r; max += m.coste.max * r;
    }
    return { net, min, max, sin };
  }, [f]);

  const price = f ? toNum(f.price) : null;
  const sinIva = price == null ? null : price / VAT;

  const crear = async () => {
    setBusy(true); setError('');
    const rend = toNum(f.rend.cantidad) > 0 ? { cantidad: f.rend.cantidad, oficiales: f.rend.oficiales, peones: f.rend.peones, horasJornada: f.rend.horasJornada, confianza: f.rend.confianza, fuente: f.rend.fuente } : null;
    try {
      const r = await api.partidaAgenteCrear(id, {
        name: f.name, definition: f.definition, unit: f.unit, categoryCode: f.categoryCode || null, newCategoryName: f.categoryCode ? null : f.newCategoryName || null,
        subcategoria: f.subcategoria || null, palabrasClave: f.palabrasClave || null, incluyeMateriales: f.incluyeMateriales, priceInclVat: f.price === '' ? null : f.price,
        rendimiento: rend, precio: { resumen: draft.precio.resumen, minimo: draft.precio.minimo, maximo: draft.precio.maximo, fuentes: draft.precio.fuentes },
        materiales: f.materiales.map((m) => ({ materialId: m.materialId, unit: m.unit, quantity: m.quantity, wastePct: m.wastePct, notes: m.notes })),
        herramientas: f.herramientas.map((h) => ({ toolTypeId: h.toolTypeId, name: h.name, category: h.category, quantity: h.quantity, notes: h.notes })),
      });
      onCreated(r, { name: f.name, unit: f.unit, definition: f.definition, priceIncl: toNum(f.price) });
    } catch (e) { setError(e.message); setBusy(false); }
  };

  if (fase === 'form') {
    return (
      <Dialog wide title="Crear partida con el agente" onClose={busy ? undefined : onClose}
        actions={<>
          <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="button" className="fin-btn is-primary" onClick={start} disabled={busy || texto.trim().length < 5}><i className="ri-magic-line"></i>{busy ? 'Empezando…' : 'Investigar y proponer partida'}</button>
        </>}>
        <p className="fin-muted fin-small">Describe el trabajo con el detalle que tengas (qué se hace, dónde, con qué material o acabado). Primero comprobará si la base ya tiene una partida igual o parecida (y te dejará elegir entre usarla o crear una nueva). Después buscará los materiales en el catálogo de Materiales, elegirá las herramientas del inventario, investigará un precio competitivo en el mercado de Málaga y te dejará la partida completa para revisar. No se guarda nada hasta que pulses «Crear partida».</p>
        {error ? <span className="fin-error-inline">{error}</span> : null}
        <div className="obr-grid">
          <label className="fin-field obr-span2"><span>Trabajo que quieres convertir en partida</span>
            <textarea rows={5} maxLength={4000} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="p. ej. Alicatado de paredes de baño con azulejo porcelánico 60×30, con adhesivo cementoso C2 y rejuntado, incluyendo cortes y remates." autoFocus /></label>
          <label className="fin-field"><span>Unidad (opcional)</span>
            <input list="agente-unidades" maxLength={20} value={unidad} onChange={(e) => setUnidad(e.target.value)} placeholder="m², ml, ud…" />
            <datalist id="agente-unidades">{units.map((u) => <option key={u} value={u} />)}</datalist></label>
        </div>
      </Dialog>
    );
  }

  if (fase === 'trabajando') {
    return (
      <Dialog title="El agente está trabajando" onClose={onClose} actions={<button type="button" className="fin-btn" onClick={onClose}>Cerrar</button>}>
        <p className="fin-muted fin-small">Puede tardar varios minutos: comprueba si la partida ya existe, busca en el catálogo y consulta precios de mercado en Málaga (la búsqueda web no deja pasos intermedios). Si el servidor se actualiza mientras trabaja, te avisará en un par de minutos y podrás volver a empezar. Si cierras esta ventana, el trabajo se pierde.</p>
        <ul className="obr-agente-steps" aria-live="polite">
          {pasos.map((p, i) => <li key={i}><i className={p.tipo === 'web' ? 'ri-search-eye-line' : p.tipo === 'final' ? 'ri-edit-2-line' : 'ri-database-2-line'}></i>{p.texto}</li>)}
          <li className="is-current"><span className="obr-agente-spin" aria-hidden="true"></span>{`${pasos.length ? 'Trabajando…' : 'Empezando…'} ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</li>
        </ul>
      </Dialog>
    );
  }

  if (fase === 'similares') {
    return (
      <Dialog wide title="Ya existen partidas parecidas" onClose={busy ? undefined : onClose}
        actions={<>
          <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="button" className="fin-btn is-primary" onClick={nueva} disabled={busy}><i className="ri-magic-line"></i>{busy ? 'Un momento…' : 'Crear una nueva de todas formas'}</button>
        </>}>
        <p className="fin-muted fin-small">Antes de investigar, el agente ha comprobado la base de partidas y ha encontrado {similares.length === 1 ? 'esta partida' : 'estas partidas'} que cubren un trabajo parecido al que pides. Si te sirve alguna, úsala y no se crea nada. Si ninguna encaja, el agente investiga y prepara una nueva que se distinga de ellas.</p>
        {error ? <span className="fin-error-inline">{error}</span> : null}
        <ul className="obr-similares">
          {similares.map((x) => {
            const [label, cls] = PARECIDO[x.parecido] || PARECIDO.parecida;
            return (
              <li key={x.code} className="obr-similar">
                <div className="obr-similar-head">
                  <strong>{x.code}</strong>
                  <span className={`obr-chip ${cls}`}>{label}</span>
                  {x.active ? null : <span className="obr-chip is-missing" title="Está inactiva en la base: no se puede presupuestar hasta activarla">inactiva</span>}
                  {x.mismaUnidad === false ? <span className="obr-chip is-missing" title="La unidad no es la que has indicado">otra unidad</span> : null}
                </div>
                <p className="obr-similar-name">{x.name}</p>
                <p className="fin-muted fin-small">{[x.categoryName, x.unit ? `por ${x.unit}` : null, x.priceIncl != null ? `${NUM.format(x.priceIncl)} € IVA incl.` : 'sin precio'].filter(Boolean).join(' · ')}</p>
                {x.motivo ? <p className="fin-small">{x.motivo}</p> : null}
                {x.definition ? <details className="obr-agente-razon"><summary>Descripción</summary><p className="fin-small">{x.definition}</p></details> : null}
                <button type="button" className="fin-btn" onClick={() => usar(x.code)} disabled={busy}><i className="ri-check-line"></i>{`Usar ${x.code}`}</button>
              </li>
            );
          })}
        </ul>
      </Dialog>
    );
  }

  const faltaCategoria = !f.categoryCode && !f.newCategoryName.trim();
  const valid = f.name.trim() && f.unit.trim() && !faltaCategoria && (f.price === '' || toNum(f.price) >= 0) && f.materiales.every((m) => toNum(m.quantity) > 0) && f.herramientas.every((h) => toNum(h.quantity) >= 1);
  const p = draft.precio;
  return (
    <Dialog wide title="Revisa la partida propuesta" onClose={busy ? undefined : onClose}
      actions={<>
        <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Descartar</button>
        <button type="button" className="fin-btn is-primary" onClick={crear} disabled={busy || !valid}><i className="ri-add-line"></i>{busy ? 'Creando…' : 'Crear partida'}</button>
      </>}>
      <p className="fin-muted fin-small">Esto es una propuesta del agente: corrige lo que haga falta. Al crearla se añade a la base con el siguiente código PA-### y su receta; el rendimiento y el precio quedan «pendientes de validación».</p>
      {error ? <span className="fin-error-inline">{error}</span> : null}
      {draft.advertencias.length ? <ul className="obr-agente-avisos">{draft.advertencias.map((a, i) => <li key={i}><i className="ri-error-warning-line"></i>{a}</li>)}</ul> : null}

      <div className="obr-grid">
        <label className="fin-field obr-span2"><span>Nombre de la partida</span><input maxLength={300} value={f.name} onChange={set('name')} disabled={busy} /></label>
        <label className="fin-field obr-span2"><span>Descripción</span><textarea rows={4} maxLength={4000} value={f.definition} onChange={set('definition')} disabled={busy} /></label>
        <label className="fin-field"><span>Unidad</span>
          <input list="agente-unidades" maxLength={20} value={f.unit} onChange={set('unit')} disabled={busy} />
          <datalist id="agente-unidades">{units.map((u) => <option key={u} value={u} />)}</datalist></label>
        <label className="fin-field"><span>Categoría</span>
          <select value={f.categoryCode || (f.newCategoryName ? '__nueva' : '')} onChange={(e) => (e.target.value === '__nueva' ? setF((x) => ({ ...x, categoryCode: '', newCategoryName: x.newCategoryName || 'Nueva categoría' })) : setF((x) => ({ ...x, categoryCode: e.target.value, newCategoryName: '' })))} disabled={busy}>
            {f.categoryCode || f.newCategoryName ? null : <option value="">Elige una categoría…</option>}
            {categories.map((c) => <option key={c.code} value={c.code}>{`${c.code} · ${c.name}`}</option>)}
            <option value="__nueva">Crear una categoría nueva…</option>
          </select></label>
        {!f.categoryCode && f.newCategoryName ? <label className="fin-field"><span>Nombre de la categoría nueva</span><input maxLength={200} value={f.newCategoryName} onChange={set('newCategoryName')} disabled={busy} /></label> : null}
        <label className="fin-field"><span>Subcategoría</span><input maxLength={200} value={f.subcategoria} onChange={set('subcategoria')} disabled={busy} /></label>
        <label className="fin-field obr-span2"><span>Palabras clave</span><input maxLength={1000} value={f.palabrasClave} onChange={set('palabrasClave')} disabled={busy} /></label>
      </div>

      <h3 className="obr-h3">Precio</h3>
      <div className="obr-grid">
        <label className="fin-field"><span>Precio de venta (IVA incl.)</span><input inputMode="decimal" value={f.price} onChange={set('price')} disabled={busy} />
          <span className="fin-muted fin-small">{sinIva == null ? 'Sin precio: la partida se crea inactiva.' : `${NUM.format(sinIva)} € sin IVA por ${f.unit || 'unidad'}`}</span></label>
        <label className="fin-field"><span>El precio incluye materiales</span>
          <select value={f.incluyeMateriales} onChange={set('incluyeMateriales')} disabled={busy}><option value="SI">Sí</option><option value="NO">No</option></select></label>
      </div>
      <div className="obr-agente-mercado">
        {p.minimo != null && p.maximo != null ? <p className="fin-small"><strong>Mercado en Málaga:</strong>{` entre ${NUM.format(p.minimo)} y ${NUM.format(p.maximo)} € sin IVA por ${f.unit || 'unidad'}.`}</p> : null}
        {p.resumen ? <p className="fin-small">{p.resumen}</p> : null}
        {p.fuentes.length ? <ul className="obr-agente-fuentes">{p.fuentes.map((s, i) => (
          <li key={i}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.titulo}</a>{s.importe != null ? ` · ${NUM.format(s.importe)} €` : ''}{s.nota ? ` · ${s.nota}` : ''}
            {s.verificada ? null : <span className="obr-chip is-missing" title="Esta página no aparece entre los resultados de la búsqueda de esta investigación">sin comprobar</span>}</li>
        ))}</ul> : <p className="fin-warn-inline">Sin fuentes de la web que respalden el precio.</p>}
        {coste && f.materiales.length ? <p className="obr-coste">
          <strong>{`Materiales del catálogo ≈ ${eur4(coste.net)}`}</strong>{` por ${f.unit || 'unidad'}, sin IVA`}
          {sinIva != null && coste.net > 0 ? <span className={sinIva < coste.net ? 'fin-error-inline' : 'fin-muted fin-small'}>{sinIva < coste.net ? ' · el precio no cubre los materiales' : ` · quedan ${eur4(sinIva - coste.net)} para mano de obra, medios y margen`}</span> : null}
          {coste.sin ? <span className="fin-warn-inline">{` · ${coste.sin} sin precio`}</span> : null}</p> : null}
      </div>

      <h3 className="obr-h3">Rendimiento (estimación sin validar)</h3>
      <div className="obr-grid">
        <label className="fin-field"><span>{`${f.unit || 'Unidades'} por cuadrilla y jornada`}</span><input inputMode="decimal" value={f.rend.cantidad} onChange={setRend('cantidad')} disabled={busy} /></label>
        <label className="fin-field"><span>Oficiales</span><input type="number" min="0" max="20" value={f.rend.oficiales} onChange={setRend('oficiales')} disabled={busy} /></label>
        <label className="fin-field"><span>Peones</span><input type="number" min="0" max="20" value={f.rend.peones} onChange={setRend('peones')} disabled={busy} /></label>
        <label className="fin-field"><span>Horas de la jornada</span><input inputMode="decimal" value={f.rend.horasJornada} onChange={setRend('horasJornada')} disabled={busy} /></label>
        <label className="fin-field"><span>Confianza</span>
          <select value={f.rend.confianza} onChange={setRend('confianza')} disabled={busy}>{Object.entries(CONF).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="fin-field obr-span2"><span>Origen de la estimación</span><input maxLength={300} value={f.rend.fuente} onChange={setRend('fuente')} disabled={busy} /></label>
      </div>

      <h3 className="obr-h3">Materiales por 1 {f.unit || 'unidad'} (del catálogo de Materiales)</h3>
      {f.materiales.length ? (
        <div className="fin-table-wrap"><table className="fin-table">
          <thead><tr><th>Material</th><th>Unidad</th><th className="fin-num">Cantidad</th><th className="fin-num">Merma %</th><th className="fin-num">Coste</th><th><span className="fin-sr">Quitar</span></th></tr></thead>
          <tbody>{f.materiales.map((m, i) => {
            const q = toNum(m.quantity); const w = toNum(m.wastePct) ?? 0;
            const c = !m.coste?.falta && q > 0 && m.k0 ? m.coste.net * ((q * (1 + w / 100)) / m.k0) : null;
            return (
              <tr key={m.materialId}>
                <td><strong>{m.material.name}</strong><div className="fin-muted fin-small">{[m.material.supplier.name, m.material.code, ...dimsText(m.material.dims), contentText(m.material)].filter(Boolean).join(' · ')}</div></td>
                <td className="fin-nowrap">{m.unit}</td>
                <td className="fin-num"><input className="obr-num-input" inputMode="decimal" value={m.quantity} onChange={setRow('materiales', i, 'quantity')} disabled={busy} aria-label="Cantidad por unidad de partida" /></td>
                <td className="fin-num"><input className="obr-num-input" inputMode="decimal" value={m.wastePct} onChange={setRow('materiales', i, 'wastePct')} disabled={busy} aria-label="Merma %" /></td>
                <td className="fin-num fin-nowrap">{c == null ? <span className="fin-muted fin-small">sin precio</span> : eur4(c)}</td>
                <td><button type="button" className="fin-btn" onClick={dropRow('materiales', i)} disabled={busy} title="Quitar de la receta"><i className="ri-delete-bin-line"></i></button></td>
              </tr>
            );
          })}</tbody>
        </table></div>
      ) : <p className="fin-muted">El agente no ha encontrado materiales registrados para esta partida; podrás añadirlos después desde «Materiales».</p>}
      {draft.materialesFaltantes.length ? <p className="fin-small"><strong>No están en el catálogo:</strong>{` ${draft.materialesFaltantes.join(', ')}. Se necesitan, pero no se han añadido a la receta porque Ledens aún no los ha comprado.`}</p> : null}

      <h3 className="obr-h3">Herramientas (por cuadrilla)</h3>
      {f.herramientas.length ? (
        <div className="fin-table-wrap"><table className="fin-table">
          <thead><tr><th>Herramienta</th><th>Categoría</th><th className="fin-num">Cantidad</th><th><span className="fin-sr">Quitar</span></th></tr></thead>
          <tbody>{f.herramientas.map((h, i) => (
            <tr key={`${h.toolTypeId || h.name}-${i}`}>
              <td><strong>{h.name}</strong>{h.nueva ? <span className="obr-chip is-missing" title="No está en el inventario: se creará como tipo nuevo en Ledens Tools, sin unidades">nueva en el inventario</span> : null}</td>
              <td>{h.category}</td>
              <td className="fin-num"><input className="obr-num-input" type="number" min="1" max="99" value={h.quantity} onChange={setRow('herramientas', i, 'quantity')} disabled={busy} aria-label="Cantidad" /></td>
              <td><button type="button" className="fin-btn" onClick={dropRow('herramientas', i)} disabled={busy} title="Quitar de la partida"><i className="ri-delete-bin-line"></i></button></td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="fin-muted">Sin herramientas.</p>}

      {draft.razonamiento ? <details className="obr-agente-razon"><summary>Cómo ha llegado a esta propuesta</summary><p className="fin-small">{draft.razonamiento}</p></details> : null}
    </Dialog>
  );
}
