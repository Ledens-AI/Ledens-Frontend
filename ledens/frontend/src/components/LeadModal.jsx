import React, { useState } from 'react';
import { useI18n, useT } from '../i18n/I18nContext.jsx';
import { getLandingAttribution } from '../lib/attribution.js';

// Los `value` son los que entiende el backend (routes/contact.js).
const TXT = {
  es: {
    title: 'Solicitar valoración de mi proyecto',
    intro: 'Cuéntanos cómo es tu vivienda y qué quieres reformar.',
    success: '¡Gracias! Hemos recibido tu solicitud.',
    close: 'Cerrar', name: 'Nombre', phone: 'Teléfono', email: 'Email (opcional)',
    propertyType: 'Tipo de inmueble', municipality: 'Municipio', area: 'Superficie aproximada (m²)',
    budget: 'Presupuesto orientativo', startDate: 'Fecha prevista de inicio (opcional)',
    choose: 'Selecciona…', municipalityPh: 'Málaga, Marbella…',
    types: { piso: 'Piso', chalet: 'Chalet', unifamiliar: 'Vivienda unifamiliar', otro: 'Otro' },
    budgets: {
      menos_10k: 'Menos de 10.000 €', '10k_20k': '10.000 – 20.000 €', '20k_35k': '20.000 – 35.000 €',
      '35k_50k': '35.000 – 50.000 €', mas_50k: 'Más de 50.000 €', no_se: 'Aún no lo sé',
    },
    message: 'Cuéntanos tu reforma (opcional)', placeholder: 'Qué estancias quieres reformar y qué te gustaría cambiar.',
    cancel: 'Cancelar', send: 'Enviar', sending: 'Enviando…',
    error: 'No se pudo enviar el mensaje',
  },
  en: {
    title: 'Request an assessment of my project',
    intro: 'Tell us about your home and what you would like to renovate.',
    success: 'Thank you! We’ve received your request.',
    close: 'Close', name: 'Name', phone: 'Phone', email: 'Email (optional)',
    propertyType: 'Property type', municipality: 'Town', area: 'Approximate size (m²)',
    budget: 'Indicative budget', startDate: 'Expected start date (optional)',
    choose: 'Select…', municipalityPh: 'Málaga, Marbella…',
    types: { piso: 'Apartment', chalet: 'Villa', unifamiliar: 'Family house', otro: 'Other' },
    budgets: {
      menos_10k: 'Under €10,000', '10k_20k': '€10,000 – 20,000', '20k_35k': '€20,000 – 35,000',
      '35k_50k': '€35,000 – 50,000', mas_50k: 'Over €50,000', no_se: 'I don’t know yet',
    },
    message: 'Tell us about your renovation (optional)', placeholder: 'Which rooms you want to renovate and what you would like to change.',
    cancel: 'Cancel', send: 'Send', sending: 'Sending…',
    error: 'The message could not be sent. Please try again or call us.',
  },
};

const EMPTY = { name: '', phone: '', email: '', propertyType: '', municipality: '', area: '', budget: '', startDate: '', message: '' };

export default function LeadModal({ onClose }) {
  const t = useT(TXT);
  const [form, setForm] = useState(EMPTY);
  const [status, setStatus] = useState('idle'); // idle | sending | success | error
  const { lang } = useI18n();
  // El mismo identificador en cada reintento de este formulario: el servidor no duplica la solicitud.
  const [submissionId] = useState(() => window.crypto?.randomUUID?.());
  const [website, setWebsite] = useState(''); // honeypot: una persona no lo ve ni lo rellena

  const onChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const onSubmit = async (e) => {
    e.preventDefault();
    setStatus('sending');
    try {
      const res = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, lang, submissionId, website, attribution: getLandingAttribution() || undefined }),
      });
      if (!res.ok) throw new Error('contact failed');
      setStatus('success');
    } catch {
      // The backend's own error text is in Spanish, so show ours in the
      // visitor's language instead.
      setStatus('error');
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{t.title}</h3>
        <p>{t.intro}</p>
        {status === 'success' ? (
          <>
            <div className="modal-success">{t.success}</div>
            <div className="modal-actions">
              <button className="btn btn-md btn-blue" onClick={onClose}>{t.close}</button>
            </div>
          </>
        ) : (
          <form onSubmit={onSubmit}>
            {status === 'error' && <div className="modal-error">{t.error}</div>}
            <input type="text" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true"
              style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, opacity: 0 }} />
            <label htmlFor="lm-name">{t.name}</label>
            <input id="lm-name" name="name" required value={form.name} onChange={onChange} />
            <label htmlFor="lm-phone">{t.phone}</label>
            <input id="lm-phone" name="phone" type="tel" required value={form.phone} onChange={onChange} />
            <label htmlFor="lm-email">{t.email}</label>
            <input id="lm-email" name="email" type="email" value={form.email} onChange={onChange} />
            <label htmlFor="lm-type">{t.propertyType}</label>
            <select id="lm-type" name="propertyType" required value={form.propertyType} onChange={onChange}>
              <option value="" disabled>{t.choose}</option>
              {Object.entries(t.types).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            <label htmlFor="lm-town">{t.municipality}</label>
            <input id="lm-town" name="municipality" required maxLength={80} placeholder={t.municipalityPh} value={form.municipality} onChange={onChange} />
            <label htmlFor="lm-area">{t.area}</label>
            <input id="lm-area" name="area" type="number" inputMode="numeric" min="1" max="10000" step="1" required value={form.area} onChange={onChange} />
            <label htmlFor="lm-budget">{t.budget}</label>
            <select id="lm-budget" name="budget" required value={form.budget} onChange={onChange}>
              <option value="" disabled>{t.choose}</option>
              {/* Object.keys pondría primero las claves numéricas; estas no lo son. */}
              {Object.entries(t.budgets).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            <label htmlFor="lm-start">{t.startDate}</label>
            <input id="lm-start" name="startDate" type="date" min={new Date().toLocaleDateString('en-CA')} value={form.startDate} onChange={onChange} />
            <label htmlFor="lm-msg">{t.message}</label>
            <textarea id="lm-msg" name="message" value={form.message} onChange={onChange} placeholder={t.placeholder} />
            <div className="modal-actions">
              <button type="button" className="btn btn-md btn-outline" onClick={onClose}>{t.cancel}</button>
              <button type="submit" className="btn btn-md btn-pink" disabled={status === 'sending'}>
                {status === 'sending' ? t.sending : t.send}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
