import React, { useId } from 'react';

// Controls of the property form. Each one shows its own validation message (`err`) under the
// field, so a server-side refusal points at the exact input.
export function Field({ label, hint, err, wide, children, id }) {
  return (
    <div className={'inma-field' + (wide ? ' is-wide' : '') + (err ? ' has-error' : '')}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && !err ? <small className="inma-hint">{hint}</small> : null}
      {err ? <small className="inma-err" id={`${id}-err`} role="alert">{err}</small> : null}
    </div>
  );
}

const common = (f, k, errors, id) => ({ id, name: k, 'aria-invalid': errors?.[k] ? true : undefined, 'aria-describedby': errors?.[k] ? `${id}-err` : undefined });

export function Text({ f, k, set, errors, label, hint, wide, multiline, rows = 4, max, ...rest }) {
  const id = `${useId()}-${k}`;
  const p = { ...common(f, k, errors, id), value: f[k] ?? '', onChange: (e) => set(k, e.target.value), maxLength: max, ...rest };
  return (
    <Field label={label} hint={hint} err={errors?.[k]} wide={wide || multiline} id={id}>
      {multiline ? <textarea rows={rows} {...p} /> : <input type="text" {...p} />}
      {max && multiline ? <small className="inma-count">{(f[k] || '').length}/{max}</small> : null}
    </Field>
  );
}

export function Num({ f, k, set, errors, label, hint, unit, step = 'any', min = 0, ...rest }) {
  const id = `${useId()}-${k}`;
  return (
    <Field label={label} hint={hint} err={errors?.[k]} id={id}>
      <span className="inma-unit">
        <input type="number" inputMode="decimal" step={step} min={min} {...common(f, k, errors, id)} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} {...rest} />
        {unit ? <em>{unit}</em> : null}
      </span>
    </Field>
  );
}

export function Pick({ f, k, set, errors, label, hint, options, empty = '—', wide }) {
  const id = `${useId()}-${k}`;
  return (
    <Field label={label} hint={hint} err={errors?.[k]} id={id} wide={wide}>
      <select {...common(f, k, errors, id)} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)}>
        {empty !== null ? <option value="">{empty}</option> : null}
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </Field>
  );
}

/** Sí / No / Sin indicar: «sin indicar» no equivale a «no». */
export function Tri({ f, k, set, errors, label, hint }) {
  const id = `${useId()}-${k}`;
  return (
    <Field label={label} hint={hint} err={errors?.[k]} id={id}>
      <select {...common(f, k, errors, id)} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)}>
        <option value="">Sin indicar</option><option value="yes">Sí</option><option value="no">No</option>
      </select>
    </Field>
  );
}

export function Check({ f, k, set, label, hint }) {
  const id = `${useId()}-${k}`;
  return (
    <div className="inma-field inma-check">
      <label htmlFor={id}><input id={id} type="checkbox" checked={!!f[k]} onChange={(e) => set(k, e.target.checked)} /> {label}</label>
      {hint ? <small className="inma-hint">{hint}</small> : null}
    </div>
  );
}

export function Section({ title, hint, children, actions }) {
  return (
    <section className="fin-card inma-section">
      <div className="fin-card-head"><div><h2>{title}</h2>{hint ? <p className="fin-muted inma-sub">{hint}</p> : null}</div>{actions}</div>
      {children}
    </section>
  );
}
export const Grid = ({ children }) => <div className="inma-grid">{children}</div>;

export const fmtEur = (n) => (n === null || n === undefined ? '—' : new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n));
export const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('es-ES', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' }) : '—');
export const fmtSize = (b) => (b == null ? '' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
export const pad = (s) => s;
