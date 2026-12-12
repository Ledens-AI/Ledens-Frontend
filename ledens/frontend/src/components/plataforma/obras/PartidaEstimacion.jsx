import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { eur } from '../finanzas/format.js';
import { eur4 } from './Materiales.jsx';

/* «Estimación de precio» de la ficha de una partida (backend: presupuestos/costes.js).
 * Por 1 unidad de la partida: materiales (receta enlazada al catálogo de Materiales) +
 * herramientas (amortización del inventario) + mano de obra (cuadrilla base × coste de
 * mercado ÷ rendimiento) = coste; el margen es sobre el precio de venta
 * (precio = coste ÷ (1 − margen)). «Aplicar» guarda el precio en la base — el estimado o
 * el que el administrador corrija — y queda en Auditoría. Solo administradores. Spanish only. */
const pct = (v) => `${String(Number(v)).replace('.', ',')} %`;
const toInput = (v) => (v == null || v === '' ? '' : String(Number(v)).replace('.', ','));

function Row({ label, hint, value, strong, muted }) {
  return (
    <div className={'obr-est-row' + (strong ? ' is-strong' : '') + (muted ? ' is-muted' : '')}>
      <span>{label}{hint ? <small>{hint}</small> : null}</span>
      <b>{value == null ? <span className="fin-muted" title="Falta algún dato">sin calcular</span> : eur(value)}</b>
    </div>
  );
}

export default function PartidaEstimacion({ code, unit, readOnly, onApplied, toast }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [hidden, setHidden] = useState(false);
  const [margen, setMargen] = useState('');
  const [precio, setPrecio] = useState('');
  const [busy, setBusy] = useState('');

  const show = (x) => { setD(x); setMargen(toInput(x.margenPropio)); setPrecio(toInput(x.estimacion.precio)); setError(''); };
  useEffect(() => {
    let live = true;
    setD(null); setError(''); setHidden(false);
    api.estimacion(code).then((x) => live && show(x), (e) => { if (!live) return; if (e.status === 403) setHidden(true); else setError(e.message); });
    return () => { live = false; };
  }, [code]);
  if (hidden) return null;

  const run = (key, fn, done) => async () => {
    setBusy(key); setError('');
    try { done(await fn()); } catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  const saveMargin = run('margen', () => api.estimacionMargen(code, { margenPct: margen }), (x) => { show(x); toast?.('Margen guardado'); });
  const apply = run('aplicar', () => api.estimacionAplicar(code, { precio }), (r) => {
    show(r.estimacion); onApplied?.(r.partida);
    toast?.(r.changed ? `Precio de ${code} actualizado` : 'Sin cambios: ese ya era el precio');
  });

  const e = d?.estimacion;
  const u = unit ? ` por ${unit}` : '';
  const diff = d?.diferencia;
  const marginDirty = d && margen.trim() !== toInput(d.margenPropio);
  const priceDirty = d && e && toInput(e.precio) !== precio.trim();
  const same = d && d.actual.sinIva != null && e?.precio != null && Math.abs(d.actual.sinIva - Number(String(precio).replace(',', '.'))) < 0.005;

  return (
    <section className="fin-section obr-est">
      <h3 className="obr-ficha-h">Estimación de precio{unit ? <span className="obr-ficha-n">{`por ${unit}`}</span> : null}</h3>
      {error ? <span className="fin-error-inline">{error}</span> : null}
      {!d && !error ? <span className="fin-muted fin-small">Calculando…</span> : null}
      {e ? <>
        <div className="obr-est-table">
          <Row label="Materiales" hint={e.materiales.incluidos ? (e.materiales.total ? `${e.materiales.conPrecio} de ${e.materiales.total} con precio en el catálogo` : 'sin receta de materiales') : 'la partida no los incluye'} value={e.materiales.net} />
          <Row label="Herramientas" hint={e.herramientas.filas.length ? `${e.herramientas.filas.length} · amortización` : 'sin herramientas'} value={e.herramientas.net} />
          <Row label="Mano de obra" hint={`${e.manoObra.oficial ? `${e.manoObra.oficial} oficial` : ''}${e.manoObra.oficial && e.manoObra.peon ? ' + ' : ''}${e.manoObra.peon ? `${e.manoObra.peon} peón` : ''}${e.dias != null ? ` · ${String(Number(e.dias.toFixed(3))).replace('.', ',')} jornadas${u}` : ''}`} value={e.manoObra.net} />
          <Row label="Coste total" value={e.manoObra.net == null ? null : e.coste} strong />
          <Row label={`Margen de beneficio ${pct(e.margenPct)}`} hint="sobre el precio de venta" value={e.beneficio} />
          <Row label={`Precio estimado${u}`} hint={e.precioConIva != null ? `${eur(e.precioConIva)} con IVA (21 %)` : 'sin IVA'} value={e.precio} strong />
        </div>
        {e.avisos.length ? <ul className="obr-est-avisos">{e.avisos.map((a) => <li key={a}>{a}</li>)}</ul> : null}
        <p className="obr-est-actual">
          Precio actual: <b>{d.actual.sinIva == null ? '—' : eur(d.actual.sinIva)}</b> sin IVA{d.actual.conIva != null ? ` · ${eur(d.actual.conIva)} con IVA` : ''}
          {diff ? <span className={'obr-est-diff' + (diff.eur < 0 ? ' is-down' : ' is-up')}>{` · estimado ${diff.eur >= 0 ? '+' : '−'}${eur(Math.abs(diff.eur))}${diff.pct != null ? ` (${diff.pct >= 0 ? '+' : '−'}${String(Math.abs(diff.pct)).replace('.', ',')} %)` : ''}`}</span> : null}
        </p>
        <details className="obr-est-detail">
          <summary>Cómo se calcula</summary>
          <ul>
            <li>{`Mano de obra: ${e.manoObra.oficial} oficial × ${eur(e.manoObra.diaOficial)}/jornada + ${e.manoObra.peon} peón × ${eur(e.manoObra.diaPeon)}/jornada (${String(e.horasJornada).replace('.', ',')} h) = ${eur(e.jornalCuadrilla)} por jornada de cuadrilla${d.rendimiento ? `, con un rendimiento de ${String(d.rendimiento.value).replace('.', ',')} ${d.rendimiento.perHour ? 'h por unidad' : `${d.unit || 'unidades'} por jornada`}` : ''}.`}</li>
            {e.herramientas.filas.map((t) => <li key={t.name}>{t.rate == null ? `${t.name} ×${t.quantity}: sin coste en el inventario ni tarifa fijada.` : `${t.name} ×${t.quantity}: ${eur4(t.rate)}/día (${t.basis === 'manual' ? 'tarifa fijada a mano' : 'coste medio del inventario ÷ vida útil'})${t.cost != null ? ` → ${eur4(t.cost)}${u}` : ''}.`}</li>)}
            <li>{`Precio = coste ÷ (1 − ${pct(e.margenPct)}): el ${pct(e.margenPct)} del precio es beneficio.`}</li>
          </ul>
        </details>
        {readOnly ? null : <div className="obr-est-form">
          <label className="fin-field"><span>{`Margen de esta partida (general ${pct(d.margenGeneral)})`}</span>
            <span className="obr-est-inline">
              <input type="text" inputMode="decimal" value={margen} placeholder={String(d.margenGeneral).replace('.', ',')} onChange={(x) => setMargen(x.target.value)} disabled={!!busy} />
              <span>%</span>
              <button type="button" className="fin-btn" onClick={saveMargin} disabled={!!busy || !marginDirty}>{busy === 'margen' ? 'Guardando…' : 'Guardar margen'}</button>
            </span></label>
          <label className="fin-field"><span>{`Precio de venta sin IVA${u}`}</span>
            <span className="obr-est-inline">
              <input type="text" inputMode="decimal" value={precio} onChange={(x) => setPrecio(x.target.value)} disabled={!!busy} />
              <span>€</span>
              <button type="button" className="fin-btn is-primary" onClick={apply} disabled={!!busy || !precio.trim() || same}>{busy === 'aplicar' ? 'Aplicando…' : 'Aplicar como precio'}</button>
            </span>
            <small className="fin-muted">{priceDirty ? 'Has corregido el precio estimado: se aplicará el que escribas.' : 'Puedes corregirlo antes de aplicarlo. El precio con IVA se recalcula al 21 %.'}</small></label>
        </div>}
      </> : null}
    </section>
  );
}
