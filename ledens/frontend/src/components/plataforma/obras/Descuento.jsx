import React, { useState } from 'react';
import { parseDecimal, withDiscount, sumLines, storedFigures, countedLines } from './api.js';
import { Dialog } from '../finanzas/ui.jsx';
import { useObrasI18n } from './i18n.js';

/* Descuento sobre el total de un presupuesto (backend: setDiscount and
 * parseDiscount in presupuestos/service.js): a percentage of the sum of the
 * lines that count, or a fixed amount without VAT. Setting it is a team action
 * (Spanish); the totals it leaves are also what the client reads (ES / EN). */

export const DISCOUNT_TYPES = { porcentaje: 'Porcentaje (%)', importe: 'Importe fijo (€ sin IVA)' };

// The form's state from a discount of the API ({ type, value, concept }) and back.
export const formOf = (d) => (d?.type ? { type: d.type, value: String(Number(d.value)).replace('.', ','), concept: d.concept || '' } : { type: '', value: '', concept: '' });
export function discountFromForm(f) {
  if (!f.type) return { discount: null };
  const value = parseDecimal(f.value, 2);
  if (!value || Number(value) === 0) return { error: f.type === 'porcentaje' ? 'Indica el porcentaje de descuento' : 'Indica el importe del descuento' };
  if (f.type === 'porcentaje' && Number(value) >= 100) return { error: 'El porcentaje de descuento debe ser menor que 100' };
  return { discount: { type: f.type, value, concept: f.concept.trim() || undefined } };
}
// For the preview: the form as a discount, or none while it is not valid yet.
const previewOf = (f) => discountFromForm(f).discount || null;

// Team: type, value and an optional concept the client reads («Descuento comercial»).
export function DiscountFields({ form, onChange, disabled }) {
  const set = (patch) => onChange({ ...form, ...patch });
  const invalid = form.type && form.value && !discountFromForm(form).discount;
  return (
    <div className="obr-discount-fields">
      <label className="fin-field"><span>Descuento</span>
        <select value={form.type} disabled={disabled} onChange={(e) => set({ type: e.target.value })}>
          <option value="">Sin descuento</option>
          {Object.entries(DISCOUNT_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </label>
      {form.type ? (<>
        <label className="fin-field"><span>{form.type === 'porcentaje' ? 'Porcentaje' : 'Importe (sin IVA)'}</span>
          <span className="obr-discount-value">
            <input className={'fin-w-num' + (invalid ? ' is-invalid' : '')} inputMode="decimal" value={form.value} disabled={disabled} autoFocus
              aria-label={form.type === 'porcentaje' ? 'Porcentaje de descuento' : 'Importe del descuento sin IVA'} onChange={(e) => set({ value: e.target.value })} />
            {form.type === 'porcentaje' ? '%' : '€'}
          </span>
        </label>
        <label className="fin-field fin-grow"><span>Concepto (opcional, lo ve el cliente)</span>
          <input value={form.concept} maxLength={200} disabled={disabled} placeholder="Descuento comercial" onChange={(e) => set({ concept: e.target.value })} />
        </label>
      </>) : null}
    </div>
  );
}

// Suma de partidas, descuento, base imponible, IVA and total of a version.
// Either `figures` the server gave (storedFigures) or, to simulate a change,
// `gross` — the exact sum of the lines that count (sumLines) — with `discount`
// as the API gives it.
export function TotalsRows({ gross, figures, discount, vatRate }) {
  const { t, eur, pct, tr } = useObrasI18n();
  const f = figures || withDiscount(gross, discount, vatRate);
  return (
    <div className="obr-totals">
      {discount ? (<>
        <span>{t.subtotal}</span><strong>{eur(f.subtotal)}</strong>
        <span>{`${tr(discount, 'concept') || t.discount}${discount.type === 'porcentaje' ? ` (${pct(Number(discount.value))})` : ''}`}</span>
        <strong className="obr-discount-amount">{`−${eur(f.discount)}`}</strong>
      </>) : null}
      <span>{t.base}</span><strong>{eur(f.base)}</strong>
      <span>{t.vat(String(vatRate || 0))}</span><strong>{eur(f.vat)}</strong>
      <span>{t.total}</span><strong>{eur(f.total)}</strong>
    </div>
  );
}

// From the presupuesto's page, on its latest version (team; once approved,
// admins). What happens depends on where the presupuesto is, as removeLine.
export function DiscountDialog({ version, busy, error, onClose, onConfirm }) {
  const [form, setForm] = useState(() => formOf(version.discount));
  const [reason, setReason] = useState('');
  const [localError, setLocalError] = useState('');
  const approved = version.status === 'approved', draft = version.status === 'draft';
  const next = previewOf(form);
  const gross = sumLines(countedLines(version));
  const same = JSON.stringify(formOf(next)) === JSON.stringify(formOf(version.discount));
  const ok = !same && (!form.type || !!next) && (!approved || reason.trim().length >= 5);
  const confirm = () => {
    const r = discountFromForm(form);
    if (r.error) return setLocalError(r.error);
    setLocalError('');
    onConfirm({ versionId: version.id, discount: r.discount, reason: reason.trim() || undefined });
  };
  return (
    <Dialog title={version.discount ? 'Cambiar el descuento' : 'Aplicar un descuento'} onClose={onClose} actions={<>
      <button type="button" className="fin-btn" onClick={onClose}>Cancelar</button>
      <button type="button" className="fin-btn is-primary" disabled={busy || !ok} onClick={confirm}><i className="ri-discount-percent-line"></i>{busy ? 'Guardando…' : form.type ? 'Aplicar descuento' : 'Quitar descuento'}</button></>}>
      <p>{draft ? 'Se guarda en el borrador. El cliente lo verá cuando se lo envíes.'
        : approved ? 'El presupuesto está aprobado: el total de la obra cambia al momento. El cliente verá el descuento en su presupuesto y se le avisa en la conversación (sin el motivo).'
        : `El cliente tiene la versión ${version.number}. Se prepara la versión ${version.number + 1} con este descuento como borrador; el cliente la verá cuando se la envíes.`}</p>
      <p className="fin-muted fin-small">Se descuenta de la suma de las partidas que cuentan (y de las opciones que elija el cliente al aprobar); el IVA se calcula después del descuento.</p>
      <DiscountFields form={form} onChange={setForm} disabled={busy} />
      <div className="obr-discount-preview">
        <div><h3>Ahora</h3><TotalsRows figures={storedFigures(version)} discount={version.discount} vatRate={version.vatRate} /></div>
        <div><h3>Con el cambio</h3><TotalsRows gross={gross} discount={next} vatRate={version.vatRate} /></div>
      </div>
      {approved ? (
        <label className="fin-field"><span>Motivo (obligatorio, solo lo ve el equipo)</span>
          <textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: acordado con el cliente por el retraso en la entrega" /></label>
      ) : null}
      {localError || error ? <span className="fin-error-inline" role="alert">{localError || error}</span> : null}
    </Dialog>
  );
}
