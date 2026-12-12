import React, { useEffect, useRef } from 'react';
import { eur, num, fecha } from '../finanzas/format.js';
import { Badge } from '../finanzas/ui.jsx';
import { RecetaResumen } from './PartidaReceta.jsx';
import PartidaEstimacion from './PartidaEstimacion.jsx';

/* Ficha de una partida (Partidas → clic en una fila): panel que se despliega a
 * la derecha con todos los datos de la partida de un vistazo — resumen y
 * precios, descripción, rendimiento y demás valores de la base, herramientas y
 * materiales de su receta. Solo lee lo que la lista ya trae (columnas
 * reales de ledens.work_items + receta); «Editar» abre el diálogo de edición.
 * Spanish only. */
const isPrice = (k) => /price|precio/.test(k);
const yes = (v) => String(v).toUpperCase() === 'SI' || v === 'true';
const empty = (v) => v == null || String(v).trim() === '';

// A value as the ficha shows it (prices in euros, yes/no as a badge, dates without timezone shifts).
function Valor({ col, value, categoryName }) {
  if (empty(value)) return <span className="fin-muted">—</span>;
  if (col.kind === 'category') return <>{categoryName || value}</>;
  if (col.kind === 'yesno' || col.kind === 'boolean') {
    const ok = yes(value);
    return <Badge bg={ok ? '#E6F4EA' : '#EDEDEA'} fg={ok ? '#1E7B34' : '#3A3A38'}>{ok ? 'Sí' : 'No'}</Badge>;
  }
  if (col.kind === 'number') return <>{isPrice(col.key) ? eur(value) : num(value)}</>;
  if (col.kind === 'date') return <>{fecha(value)}</>;
  return <>{value}</>;
}

export default function PartidaFicha({ partida, data, readOnly, onClose, onEdit, onStep, position, onApplied, toast, onMaterial }) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement;
    const onKey = (e) => { if (e.key === 'Escape') closeRef.current?.(); };
    document.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, []);
  // Moving to another partida starts the panel at the top again.
  useEffect(() => { ref.current?.querySelector('.fin-drawer-body')?.scrollTo?.(0, 0); }, [partida.id]);

  const cols = data.columns;
  const v = partida.values;
  const get = (k) => cols.find((c) => c.key === k);
  const category = data.categories.find((c) => c.code === partida.categoryCode);
  const categoryName = category ? `${category.code} · ${category.name}` : v.categoria || '';
  const activa = get('activa') ? v.activa : null;

  // Shown in the header block, the rest goes in the lists below.
  const TOP = new Set(['id_partida', 'name', 'categoria', 'definicion_partida', 'unit_source', 'sale_price_including_vat', 'sale_price_excluding_vat', 'activa', 'subcategoria']);
  const rest = cols.filter((c) => !TOP.has(c.key));
  const short = rest.filter((c) => !c.long && c.kind !== 'other');
  const long = rest.filter((c) => c.long && !empty(v[c.key]));
  const withValue = short.filter((c) => !empty(v[c.key]));
  const blank = short.length - withValue.length;
  const main = withValue.filter((c) => c.main);
  const more = withValue.filter((c) => !c.main);
  const noPrice = (k) => !get(k) || empty(v[k]);
  const unit = v.unit_source;
  const nTools = partida.receta?.herramientas?.length || 0;
  const nMats = partida.receta?.materiales?.length || 0;

  const dl = (list) => (
    <dl className="fin-dl">{list.map((c) => (
      <React.Fragment key={c.key}><dt>{c.label}</dt><dd><Valor col={c} value={v[c.key]} categoryName={categoryName} /></dd></React.Fragment>
    ))}</dl>
  );

  return (
    <div className="fin-overlay is-drawer obr-ficha-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside ref={ref} tabIndex={-1} className="fin-drawer obr-ficha" role="dialog" aria-modal="true" aria-label={`Ficha de la partida ${v.id_partida || v.name || ''}`}>
        <div className="fin-drawer-head">
          <strong className="obr-ficha-code">{v.id_partida || 'Partida'}</strong>
          {activa != null && activa !== '' ? <Badge bg={yes(activa) ? '#E6F4EA' : '#EDEDEA'} fg={yes(activa) ? '#1E7B34' : '#3A3A38'}>{yes(activa) ? 'Activa' : 'Inactiva'}</Badge> : null}
          <span className="fin-grow"></span>
          {position ? <span className="fin-muted fin-small obr-ficha-pos">{position.index} de {position.total}</span> : null}
          <button type="button" className="fin-iconbtn" aria-label="Partida anterior" title="Partida anterior" onClick={() => onStep(-1)} disabled={!position || position.index <= 1}><i className="ri-arrow-up-s-line"></i></button>
          <button type="button" className="fin-iconbtn" aria-label="Partida siguiente" title="Partida siguiente" onClick={() => onStep(1)} disabled={!position || position.index >= position.total}><i className="ri-arrow-down-s-line"></i></button>
          <button type="button" className="fin-iconbtn" aria-label="Cerrar" onClick={onClose}><i className="ri-close-line"></i></button>
        </div>
        <div className="fin-drawer-body">
          <header>
            <h2 className="obr-ficha-name">{v.name || 'Sin nombre'}</h2>
            {categoryName ? <span className="obr-chip">{categoryName}</span> : null}
            {!empty(v.subcategoria) ? <span className="obr-chip">{v.subcategoria}</span> : null}
          </header>

          <div className="obr-ficha-figures">
            <div><span>Unidad</span><strong>{empty(unit) ? '—' : unit}</strong></div>
            <div><span>Precio sin IVA</span><strong>{noPrice('sale_price_excluding_vat') ? '—' : eur(v.sale_price_excluding_vat)}</strong></div>
            <div><span>Precio con IVA</span><strong>{noPrice('sale_price_including_vat') ? '—' : eur(v.sale_price_including_vat)}</strong></div>
          </div>

          {!empty(v.definicion_partida) ? <section className="fin-section">
            <h3 className="obr-ficha-h">Descripción</h3>
            <p className="obr-ficha-text">{v.definicion_partida}</p>
          </section> : null}

          {main.length ? <section className="fin-section">
            <h3 className="obr-ficha-h">Datos principales</h3>
            {dl(main)}
          </section> : null}

          <section className="fin-section">
            <h3 className="obr-ficha-h">Herramientas{nTools ? <span className="obr-ficha-n">{nTools}</span> : null}</h3>
            {partida.receta
              ? <RecetaResumen receta={partida.receta} kind="herramientas" unit={unit} />
              : <span className="fin-muted fin-small">Sin código PA-###: no admite receta.</span>}
          </section>

          <section className="fin-section">
            <h3 className="obr-ficha-h">Materiales{nMats ? <span className="obr-ficha-n">{nMats}</span> : null}</h3>
            {partida.receta
              ? <RecetaResumen receta={partida.receta} kind="materiales" unit={unit} onMaterial={onMaterial} />
              : <span className="fin-muted fin-small">Sin código PA-###: no admite receta.</span>}
          </section>

          {v.id_partida ? <PartidaEstimacion code={v.id_partida} unit={unit} readOnly={readOnly} onApplied={onApplied} toast={toast} /> : null}

          {long.map((c) => <section key={c.key} className="fin-section">
            <h3 className="obr-ficha-h">{c.label}</h3>
            <p className="obr-ficha-text">{v[c.key]}</p>
          </section>)}

          {more.length || blank ? <section className="fin-section">
            <h3 className="obr-ficha-h">Más datos de la partida</h3>
            {more.length ? dl(more) : null}
            {blank ? <p className="fin-muted fin-small">{blank === 1 ? '1 campo más sin valor.' : `${blank} campos más sin valor.`}</p> : null}
          </section> : null}
        </div>
        <div className="obr-ficha-foot">
          <button type="button" className="fin-btn" onClick={onClose}>Cerrar</button>
          <button type="button" className="fin-btn is-primary" onClick={() => onEdit(partida)}><i className={readOnly ? 'ri-eye-line' : 'ri-edit-line'}></i>{readOnly ? 'Ver todos los campos' : 'Editar partida'}</button>
        </div>
      </aside>
    </div>
  );
}
