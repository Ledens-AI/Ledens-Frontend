import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { eur, fecha, num } from './format.js';
import { Dialog } from './ui.jsx';

/* «Devolver a pendiente de clasificación» (admins): a movement classified as Pago
 * de materiales (or Reembolso de proveedor) goes back to «Pendiente de
 * clasificación» in Concepto de movimientos, to be classified again. The dialog
 * first shows what will happen (GET …/devolver-pendiente), then asks for the
 * reason; it is done with the movement's classification (clase 'pendiente'). */
export default function DevolverPendiente({ movementId, onClose, onDone }) {
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.returnToPendingPlan(movementId).then((d) => { if (!cancelled) setPlan(d); }, (e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [movementId]);

  const save = async () => {
    setSaving(true); setError('');
    try { onDone(await api.classifyMovement(movementId, { clase: 'pendiente', version: plan.version, reason: reason.trim() })); }
    catch (e) { setError(e.message); setSaving(false); }
  };

  const m = plan?.movimiento;
  const effects = plan?.posible ? [
    plan.provisional ? `Se deshace el pago de materiales provisional${plan.quitanObra ? ' y la obra que tenía' : ''}: queda en su historial y se recupera si vuelves a clasificarlo como pago de materiales.` : null,
    plan.reembolso ? `Se deshace el reembolso de proveedor${plan.quitanObra ? ' y la obra que tenía' : ''}: queda en su historial y se recupera si vuelves a clasificarlo como reembolso de proveedor.` : null,
    plan.desclasificar ? `${plan.desclasificar === 1 ? 'Su registro vuelve' : `Sus ${num(plan.desclasificar)} registros vuelven`} a «sin clasificar»${m?.documentos ? ` (${m.documentos})` : ''} y ${plan.desclasificar === 1 ? 'sale' : 'salen'} de Materiales${plan.conservanObra ? `; ${plan.conservanObra === 1 ? 'el que ya tiene obra la conserva' : `los ${num(plan.conservanObra)} que ya tienen obra la conservan`}` : ''}.` : null,
    plan.otrosMovimientos ? `Su factura también está conciliada con ${plan.otrosMovimientos === 1 ? 'otro movimiento, que también quedará' : `${num(plan.otrosMovimientos)} movimientos más, que también quedarán`} pendiente de clasificación.` : null,
    'Aparecerá en «Concepto de movimientos» como «Pendiente de clasificación» para clasificarlo de nuevo.',
  ].filter(Boolean) : [];

  return (
    <Dialog title="Devolver a pendiente de clasificación" onClose={() => !saving && onClose()}
      actions={plan?.posible ? <>
        <button type="button" className="fin-btn is-ghost" disabled={saving} onClick={onClose}>Cancelar</button>
        <button type="button" className="fin-btn is-primary" disabled={saving || reason.trim().length < 5} onClick={save}>{saving ? 'Guardando…' : 'Devolver a pendiente'}</button>
      </> : <button type="button" className="fin-btn is-primary" onClick={onClose}>Cerrar</button>}>
      {!plan && !error ? <div className="fin-loading">Cargando el movimiento…</div> : null}
      {m ? <p><strong>{m.concepto || m.referencia || 'Movimiento'}</strong> · {m.tercero || '—'} · {eur(m.importe)} · {fecha(m.fecha)}{m.tipo === 'efectivo' ? ' · Efectivo' : ''}</p> : null}
      {plan && !plan.posible ? <div className="fin-warn"><i className="ri-alert-line"></i><span>{plan.motivo}</span></div> : null}
      {plan?.posible ? (
        <>
          <p className="fin-muted fin-small">Ahora está clasificado como {m.clase === 'reembolso_proveedor' ? 'reembolso de proveedor' : 'pago de materiales'}.</p>
          <ul className="fin-effects">{effects.map((t) => <li key={t}>{t}</li>)}</ul>
          <label className="fin-field"><span>Motivo (obligatorio, mínimo 5 caracteres; queda en la auditoría)</span>
            <textarea rows={2} autoFocus maxLength={500} value={reason} disabled={saving} onChange={(e) => setReason(e.target.value)} placeholder="Ej. es el pago de una nómina, no de materiales" /></label>
        </>
      ) : null}
      {error ? <p className="fin-error-inline" role="alert">{error}</p> : null}
    </Dialog>
  );
}
