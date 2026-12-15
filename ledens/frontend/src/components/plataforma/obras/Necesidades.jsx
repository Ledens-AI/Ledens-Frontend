import React, { useState } from 'react';
import { api } from './api.js';
import { ErrorBox } from '../finanzas/ui.jsx';
import { qty } from './PartidaReceta.jsx';
import { eur4 } from './Materiales.jsx';

/* «Materiales y herramientas necesarios» of a presupuesto (team only, Spanish):
 * each counted line × the receta of its partida of the base (backend:
 * presupuestos/recetas.js → necesidades). Loaded when opened. Lines without a
 * partida, without receta or in another unit are listed so nothing is guessed. */
export default function Necesidades({ id, versionId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = () => api.necesidades(id, { version: versionId }).then((d) => { setData(d); setError(''); }, (e) => setError(e.message));
  return (
    <details className="fin-card obr-necesidades" onToggle={(e) => { if (e.currentTarget.open && !data) load(); }}>
      <summary><i className="ri-tools-line"></i> Materiales y herramientas necesarios</summary>
      {error ? <ErrorBox message={error} onRetry={load} /> : null}
      {!error && !data ? <div className="fin-loading fin-muted">Calculando…</div> : null}
      {data ? <NecesidadesBody data={data} onChanged={load} /> : null}
    </details>
  );
}

// «Materiales por elegir»: the generic materials of the partidas of the counted lines (a door
// that can be Menorca, Toledo or Sevilla). The team chooses the model of each one, when it knows;
// it changes neither the price of the line nor what the client sees. Admins see the price of each model.
function Elegibles({ data, onChanged }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const choose = async (e, value) => {
    setBusy(`${e.lineId}|${e.rowId}`); setError('');
    try { await api.elegirMaterial(e.presupuestoId, e.lineId, { elecciones: { [e.rowId]: value || null } }); await onChanged?.(); } catch (x) { setError(x.message); } finally { setBusy(''); }
  };
  return (
    <div className="obr-elegibles">
      <h3 className="obr-h3">{`Materiales por elegir (${data.porElegir} de ${data.elegibles.length} sin elegir)`}</h3>
      <p className="fin-muted fin-small">Estas partidas llevan un material genérico. Mientras no elijas el modelo se cuenta como el genérico (el más caro de los posibles); al elegirlo, se cuenta el elegido. El precio de la línea no cambia.</p>
      {error ? <span className="fin-error-inline">{error}</span> : null}
      <div className="fin-table-wrap"><table className="fin-table">
        <thead><tr><th>Partida</th><th>Material</th><th>Modelo</th></tr></thead>
        <tbody>{data.elegibles.map((e) => (
          <tr key={`${e.lineId}|${e.rowId}`} className={e.elegido ? undefined : 'obr-por-elegir'}>
            <td>{e.linea}<div className="fin-muted fin-small">{e.code}</div></td>
            <td>{e.name}</td>
            <td><select value={e.elegido || ''} disabled={busy === `${e.lineId}|${e.rowId}`} aria-label={`Modelo de ${e.name} en ${e.linea}`} onChange={(ev) => choose(e, ev.target.value)}>
              <option value="">Sin elegir (genérico)</option>
              {e.opciones.map((o) => <option key={o.id} value={o.id}>{`${o.name}${o.coste != null ? ` · ${eur4(o.coste)}` : ''}`}</option>)}
            </select></td>
          </tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

export function NecesidadesBody({ data, tools = true, onChanged }) {
  return (
    <>
      {data.elegibles?.length && onChanged ? <Elegibles data={data} onChanged={onChanged} /> : null}
      <p className="fin-muted fin-small">{`Calculado con la receta de cada partida (Operaciones → Partidas → Herramientas / Materiales) y la medición de ${data.lineas} ${data.lineas === 1 ? 'línea' : 'líneas'}${data.opcionalesExcluidas ? `; ${data.opcionalesExcluidas} opcionales o pendientes de decisión sin elegir no se cuentan` : ''}.`}</p>
      <div className="obr-necesidades-cols">
        <div>
          <h3 className="obr-h3">{`Materiales (${data.materiales.length})`}</h3>
          {data.materiales.length ? (
            <div className="fin-table-wrap"><table className="fin-table">
              <thead><tr><th>Material</th><th className="fin-num">Cantidad</th><th>Unidad</th></tr></thead>
              <tbody>{data.materiales.map((m) => (
                <tr key={`${m.name}|${m.unit}`} title={m.partidas.map((p) => `${p.code} · ${p.name}: ${qty(p.quantity)} ${m.unit}`).join('\n')}>
                  <td>{m.name}{m.porElegir ? <span className="obr-chip is-missing" title="Aún no se ha elegido el modelo: cuenta como el genérico">por elegir</span> : null}<div className="fin-muted fin-small">{[...new Set(m.partidas.map((p) => p.code))].join(', ')}</div></td>
                  <td className="fin-num fin-nowrap">{qty(m.quantity)}</td><td>{m.unit}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <p className="fin-muted">Ninguna partida tiene materiales.</p>}
        </div>
        {tools ? (
          <div>
            <h3 className="obr-h3">{`Herramientas (${data.herramientas.length})`}</h3>
            {data.herramientas.length ? (
              <div className="fin-table-wrap"><table className="fin-table">
                <thead><tr><th>Herramienta</th><th>Categoría</th><th className="fin-num">Cantidad</th></tr></thead>
                <tbody>{data.herramientas.map((h) => (
                  <tr key={h.toolTypeId}><td>{h.name}<div className="fin-muted fin-small">{h.partidas.join(', ')}</div></td><td>{h.category}</td><td className="fin-num">{h.quantity}</td></tr>
                ))}</tbody>
              </table></div>
            ) : <p className="fin-muted">Ninguna partida tiene herramientas.</p>}
          </div>
        ) : null}
      </div>
      {data.sinReceta.length ? (
        <p className="fin-warn"><i className="ri-information-line"></i><span>{`No se cuentan ${data.sinReceta.length} ${data.sinReceta.length === 1 ? 'línea' : 'líneas'}: `}
          {data.sinReceta.map((s) => `${s.code ? `${s.code} ` : ''}«${s.name}» (${s.reason.toLowerCase()})`).join('; ')}</span></p>
      ) : null}
    </>
  );
}
