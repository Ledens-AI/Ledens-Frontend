import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { Dialog, ErrorBox } from '../finanzas/ui.jsx';
import { eur4 } from './Materiales.jsx';

/* «Costes y márgenes» (Partidas, administradores; backend: presupuestos/costes.js): lo que
 * usa la estimación de precio de todas las partidas — coste de mercado por hora de oficial
 * y peón, horas de la jornada, margen general, vida útil de las herramientas y su tarifa
 * diaria (amortizada del inventario o fijada a mano). Cada cambio queda en Auditoría. */
const toInput = (v) => (v == null || v === '' ? '' : String(v).replace('.', ','));

export default function CostesAjustes({ onClose, toast }) {
  const [data, setData] = useState(null);
  const [f, setF] = useState(null);
  const [tar, setTar] = useState({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const apply = (d) => {
    setData(d);
    const a = d.ajustes;
    setF({ oficialHora: toInput(a.oficialHora), peonHora: toInput(a.peonHora), horasJornada: toInput(a.horasJornada), margenPct: toInput(a.margenPct), vidaUtilDias: toInput(a.vidaUtilDias), manoObraNota: a.manoObraNota || '' });
    setTar(Object.fromEntries(d.herramientas.map((t) => [t.id, toInput(t.manual)])));
  };
  const load = () => api.costesAjustes().then((d) => { apply(d); setError(''); }, (e) => setError(e.message));
  useEffect(() => { load(); }, []);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const dirty = data && f && Object.keys(f).some((k) => f[k] !== (k === 'manoObraNota' ? data.ajustes[k] || '' : toInput(data.ajustes[k])));
  const save = async () => {
    setBusy('ajustes'); setError('');
    try { apply(await api.costesGuardar(f)); toast?.('Costes y márgenes guardados'); } catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  const saveTarifa = async (t) => {
    setBusy(t.id); setError('');
    try { apply(await api.costesTarifa(t.id, { dailyCost: tar[t.id] })); toast?.(`Tarifa de ${t.name} guardada`); } catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  const field = (k, label, suffix, hint) => (
    <label className="fin-field"><span>{label}</span>
      <span className="obr-est-inline"><input type="text" inputMode="decimal" value={f[k]} onChange={set(k)} disabled={!!busy} /><span>{suffix}</span></span>
      {hint ? <small className="fin-muted">{hint}</small> : null}</label>
  );

  return (
    <Dialog wide title="Costes y márgenes" onClose={busy ? undefined : onClose}
      actions={<>
        <button type="button" className="fin-btn" onClick={onClose} disabled={!!busy}>Cerrar</button>
        <button type="button" className="fin-btn is-primary" onClick={save} disabled={!!busy || !dirty}>{busy === 'ajustes' ? 'Guardando…' : 'Guardar ajustes'}</button>
      </>}>
      <p className="fin-muted fin-small">Con estos valores se estima el precio por unidad de cada partida: materiales del catálogo + uso de herramientas + mano de obra, más el margen de beneficio sobre el precio de venta.</p>
      {error ? <ErrorBox message={error} onRetry={data ? undefined : load} /> : null}
      {!data && !error ? <div className="fin-loading fin-muted">Cargando…</div> : null}
      {f ? <>
        <div className="obr-grid">
          {field('oficialHora', 'Oficial · coste de mercado', '€/hora', 'Sin IVA, todo incluido.')}
          {field('peonHora', 'Peón · coste de mercado', '€/hora')}
          {field('horasJornada', 'Horas de una jornada', 'h', 'Si la partida no indica las suyas.')}
          {field('margenPct', 'Margen de beneficio general', '%', 'Parte del precio que es beneficio. Cada partida puede tener el suyo.')}
          {field('vidaUtilDias', 'Vida útil de una herramienta', 'días de uso', 'Su coste medio en el inventario se reparte entre estos días.')}
        </div>
        <label className="fin-field"><span>Nota sobre el coste de mano de obra</span>
          <textarea rows={3} maxLength={1000} value={f.manoObraNota} onChange={set('manoObraNota')} disabled={!!busy} /></label>
        <h3 className="fin-small fin-muted" style={{ margin: '12px 0 4px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Tarifa diaria de las herramientas</h3>
        <p className="fin-muted fin-small">Por defecto se amortiza el coste medio de las herramientas propias del inventario. Escribe una tarifa para fijarla a mano (por ejemplo, una máquina alquilada) o vacíala para volver a la amortización.</p>
        <div className="fin-table-wrap"><table className="fin-table">
          <thead><tr><th>Herramienta</th><th>Categoría</th><th className="fin-num">Coste medio</th><th className="fin-num">Amortizada</th><th>Tarifa fijada (€/día)</th><th><span className="fin-sr">Acciones</span></th></tr></thead>
          <tbody>{data.herramientas.map((t) => (
            <tr key={t.id}>
              <td><strong>{t.name}</strong></td><td>{t.category}</td>
              <td className="fin-num fin-nowrap">{t.avgCost == null ? <span className="fin-muted" title="Ninguna herramienta propia con coste en el inventario">—</span> : `${eur4(t.avgCost)} (${t.assets})`}</td>
              <td className="fin-num fin-nowrap">{t.amortizada == null ? '—' : `${eur4(t.amortizada)}/día`}</td>
              <td><input className="obr-num-input" type="text" inputMode="decimal" value={tar[t.id] ?? ''} placeholder="auto" onChange={(e) => setTar((x) => ({ ...x, [t.id]: e.target.value }))} disabled={!!busy} /></td>
              <td><button type="button" className="fin-btn" onClick={() => saveTarifa(t)} disabled={!!busy || (tar[t.id] ?? '') === toInput(t.manual)}>{busy === t.id ? '…' : 'Guardar'}</button></td>
            </tr>
          ))}</tbody>
        </table></div>
      </> : null}
    </Dialog>
  );
}
