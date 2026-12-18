import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n, useT } from '../../i18n/I18nContext.jsx';
import { CONSENT_VERSION, consents as consentTexts } from '../../data/inmuebles.js';
import {
  MORTGAGE_STATUSES, PURCHASE_MODES, SAVINGS_RANGES, TIMEFRAMES, asksMortgage, asksSavings, buildPayload, emptyForm, validateForm,
} from '../../lib/inmuebleForm.js';
import { getAttribution } from '../../lib/attribution.js';
import Icon from './Icons.jsx';

const FLOW_KEY = 'ledens.inmueble.flow.v1'; // { slug, token }: el código de la consulta, sin datos personales
const POLL_MS = 5000;

const TXT = {
  es: {
    kicker: 'Concertar visita', title: 'Reserva tu visita en dos pasos',
    steps: ['Tus datos', 'Elige día y hora'],
    intro: 'Cuéntanos brevemente cómo piensas comprar para preparar mejor la visita. No pedimos documentación ni datos bancarios, y tus respuestas no descartan a nadie.',
    contact: 'Datos de contacto', fullName: 'Nombre y apellidos', email: 'Correo electrónico', phone: 'Teléfono (con prefijo si es extranjero)',
    mode: '¿Cómo piensas comprar?', modes: { contado: 'Compra al contado', hipoteca: 'Compra mediante financiación hipotecaria', condicionada_venta: 'Compra condicionada a la venta de otra vivienda', valorando: 'Todavía estoy valorando mis opciones' },
    savings: 'Ahorros disponibles para entrada y gastos', optional: '(opcional)', choose: 'Selecciona…',
    savingsOptions: { lt_50k: 'Menos de 50.000 €', '50k_75k': 'Entre 50.000 € y 75.000 €', '75k_100k': 'Entre 75.000 € y 100.000 €', '100k_150k': 'Entre 100.000 € y 150.000 €', gt_150k: 'Más de 150.000 €', prefiero_comentarlo: 'Prefiero comentarlo personalmente' },
    mortgage: '¿Cómo va tu financiación?', mortgages: { preaprobada: 'Hipoteca preaprobada o estudio favorable', solicitando: 'Actualmente solicitando financiación', sin_consultar: 'Todavía no he consultado con ninguna entidad bancaria' },
    timeframe: 'Plazo previsto de compra', timeframes: { lt_30d: 'Menos de 30 días', '1_3m': 'Entre 1 y 3 meses', '3_6m': 'Entre 3 y 6 meses', gt_6m: 'Más de 6 meses', explorando: 'Solo estoy explorando el mercado' },
    privacy: 'Privacidad',
    notice: (link) => <>Usaremos tus datos para atender tu consulta, conocer tu interés y gestionar la visita. Responsable: Sociedad Inversora Navarro Robinson S.L. (Ledens). Más información y tus derechos en la {link}.</>,
    privacyLink: 'Política de privacidad',
    optionalConsents: 'Comunicaciones comerciales (opcionales)',
    consentNote: 'Marcar estas casillas no es necesario para reservar la visita. Puedes retirar tu consentimiento cuando quieras.',
    submit: 'Continuar y elegir hora', submitting: 'Enviando…',
    errors: { required: 'Este dato es obligatorio', name: 'Indica tu nombre y apellidos', email: 'El correo electrónico no es válido', phone: 'El teléfono no es válido' },
    fix: 'Revisa los campos marcados.',
    previewOnly: 'Vista previa: el formulario no envía consultas desde aquí.',
    server: {
      rate_limited: 'Demasiados intentos. Espera unos minutos y vuelve a probar.', too_many_submissions: 'Has enviado el formulario varias veces seguidas. Inténtalo más tarde o escríbenos por WhatsApp.',
      property_unavailable: 'Este inmueble ya no admite nuevas consultas.', db_unavailable: 'El servicio no está disponible ahora mismo. Inténtalo en unos minutos o escríbenos por WhatsApp.',
      network: 'No hemos podido enviar tus datos. Comprueba tu conexión e inténtalo de nuevo, o escríbenos por WhatsApp.', internal: 'No hemos podido guardar tu solicitud. Inténtalo de nuevo o escríbenos por WhatsApp.',
    },
    bookingTitle: 'Elige día y hora', bookingIntro: 'Visitas de 30 minutos. Estos son los huecos realmente disponibles:',
    hours: 'Lunes a viernes, 17:00–19:00 · Sábados, 10:00–14:00 (hora de Madrid)',
    calTitle: 'Calendario de visitas', openCal: 'Abrir el calendario en una pestaña nueva', calHint: '¿No se ve el calendario? Ábrelo en otra pestaña; aquí se actualizará solo cuando reserves.',
    edit: 'Editar mis datos',
    receivedTitle: 'Hemos recibido tu solicitud', received: 'Todavía no podemos mostrarte el calendario de visitas. Te contactaremos lo antes posible para acordar el día y la hora.',
    confirmedTitle: 'Visita confirmada', confirmedAt: 'Te esperamos el', madrid: 'hora de Madrid',
    confirmedMail: 'Te hemos enviado la confirmación por correo, con la dirección exacta, y te recordaremos la visita 24 horas antes.',
    manage: 'Cambiar o cancelar la visita',
    notReservation: 'La visita no es una reserva del inmueble ni supone ningún compromiso contractual.',
    whatsapp: 'Escríbenos por WhatsApp',
  },
  en: {
    kicker: 'Book a viewing', title: 'Book your viewing in two steps',
    steps: ['Your details', 'Pick a day and time'],
    intro: 'Tell us briefly how you plan to buy so we can prepare the viewing. We do not ask for documents or bank details, and your answers do not rule anyone out.',
    contact: 'Contact details', fullName: 'Full name', email: 'Email', phone: 'Phone (with country code if abroad)',
    mode: 'How do you plan to buy?', modes: { contado: 'Cash purchase', hipoteca: 'Purchase with a mortgage', condicionada_venta: 'Purchase subject to selling another property', valorando: 'I am still weighing my options' },
    savings: 'Savings available for deposit and costs', optional: '(optional)', choose: 'Select…',
    savingsOptions: { lt_50k: 'Less than €50,000', '50k_75k': '€50,000 to €75,000', '75k_100k': '€75,000 to €100,000', '100k_150k': '€100,000 to €150,000', gt_150k: 'More than €150,000', prefiero_comentarlo: 'I prefer to discuss it in person' },
    mortgage: 'How is your financing going?', mortgages: { preaprobada: 'Mortgage pre-approved or favourable assessment', solicitando: 'Currently applying for financing', sin_consultar: 'I have not yet spoken to any bank' },
    timeframe: 'Expected purchase timeframe', timeframes: { lt_30d: 'Less than 30 days', '1_3m': '1 to 3 months', '3_6m': '3 to 6 months', gt_6m: 'More than 6 months', explorando: 'Just exploring the market' },
    privacy: 'Privacy',
    notice: (link) => <>We will use your details to handle your enquiry, understand your interest and arrange the viewing. Data controller: Sociedad Inversora Navarro Robinson S.L. (Ledens). More information and your rights in the {link}.</>,
    privacyLink: 'Privacy policy',
    optionalConsents: 'Marketing communications (optional)',
    consentNote: 'You do not need to tick these boxes to book a viewing. You can withdraw your consent at any time.',
    submit: 'Continue and choose a time', submitting: 'Sending…',
    errors: { required: 'This field is required', name: 'Please enter your first name and surname', email: 'The email address is not valid', phone: 'The phone number is not valid' },
    fix: 'Please check the highlighted fields.',
    previewOnly: 'Preview: the form does not send enquiries from here.',
    server: {
      rate_limited: 'Too many attempts. Please wait a few minutes and try again.', too_many_submissions: 'You have submitted the form several times in a row. Please try later or message us on WhatsApp.',
      property_unavailable: 'This property no longer accepts new enquiries.', db_unavailable: 'The service is not available right now. Please try again in a few minutes or message us on WhatsApp.',
      network: 'We could not send your details. Check your connection and try again, or message us on WhatsApp.', internal: 'We could not save your request. Please try again or message us on WhatsApp.',
    },
    bookingTitle: 'Pick a day and time', bookingIntro: 'Viewings last 30 minutes. These are the slots that are actually available:',
    hours: 'Monday to Friday, 5:00–7:00 pm · Saturdays, 10:00 am–2:00 pm (Madrid time)',
    calTitle: 'Viewing calendar', openCal: 'Open the calendar in a new tab', calHint: 'Calendar not showing? Open it in another tab; this page updates by itself once you book.',
    edit: 'Edit my details',
    receivedTitle: 'We have received your request', received: 'We cannot show the viewing calendar yet. We will contact you as soon as possible to agree a day and time.',
    confirmedTitle: 'Viewing confirmed', confirmedAt: 'We look forward to seeing you on', madrid: 'Madrid time',
    confirmedMail: 'We have emailed you the confirmation, with the exact address, and we will remind you 24 hours before.',
    manage: 'Change or cancel the viewing',
    notReservation: 'A viewing is not a reservation of the property and creates no contractual commitment.',
    whatsapp: 'Message us on WhatsApp',
  },
};

async function api(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* sin cuerpo */ }
  return { ok: res.ok, status: res.status, data };
}

const readFlow = () => { try { return JSON.parse(sessionStorage.getItem(FLOW_KEY)); } catch { return null; } };
const writeFlow = (v) => { try { v ? sessionStorage.setItem(FLOW_KEY, JSON.stringify(v)) : sessionStorage.removeItem(FLOW_KEY); } catch { /* sin almacenamiento */ } };

function Field({ id, label, error, children, hint }) {
  return (
    <div className={`inm-field${error ? ' has-error' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <small className="inm-hint">{hint}</small>}
      {error && <small id={`${id}-err`} className="inm-error" role="alert">{error}</small>}
    </div>
  );
}

function RadioGroup({ name, legend, options, labels, value, onChange, error }) {
  return (
    <fieldset className={`inm-choices${error ? ' has-error' : ''}`} aria-describedby={error ? `${name}-err` : undefined}>
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o} className={value === o ? 'on' : ''}>
          <input type="radio" name={name} value={o} checked={value === o} onChange={() => onChange(o)} />
          <span>{labels[o]}</span>
        </label>
      ))}
      {error && <small id={`${name}-err`} className="inm-error" role="alert">{error}</small>}
    </fieldset>
  );
}

export default function VisitFlow({ property, preview = false }) {
  const t = useT(TXT);
  const { lang, locale } = useI18n();
  const [step, setStep] = useState('form'); // form | booking | received | confirmed
  const [form, setForm] = useState(emptyForm);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  const [token, setToken] = useState(null);
  const [bookingUrl, setBookingUrl] = useState(null);
  const [appointment, setAppointment] = useState(null);
  const sectionRef = useRef(null);
  const clearError = (k) => setErrors((er) => (er[k] ? { ...er, [k]: undefined } : er));
  const set = (k) => (e) => { clearError(k); setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })); };

  const apply = useCallback((data) => {
    if (data.appointment) { setAppointment(data.appointment); setStep('confirmed'); }
    else if (data.booking?.url) { setBookingUrl(data.booking.url); setStep('booking'); }
    else setStep('received');
  }, []);

  // Recupera la consulta de esta pestaña (p. ej. tras recargar): solo guarda un código, ningún dato personal.
  useEffect(() => {
    const saved = readFlow();
    if (!saved || saved.slug !== property.slug || !saved.token) return;
    api('/api/inmuebles/consultas/estado', { token: saved.token }).then(({ ok, status, data }) => {
      if (ok) { setToken(saved.token); apply(data); }
      else if (status === 404) writeFlow(null);
    }).catch(() => {});
  }, [property.slug, apply]);

  // Mientras se elige hora, consulta si la visita ya consta (la reserva la confirma Cal.com por webhook).
  useEffect(() => {
    if (step !== 'booking' || !token) return undefined;
    let stop = false;
    const tick = async () => {
      if (document.hidden) return;
      try {
        const { ok, data } = await api('/api/inmuebles/consultas/estado', { token });
        if (!stop && ok && data.appointment) apply(data);
      } catch { /* se reintenta en el siguiente ciclo */ }
    };
    const id = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { stop = true; clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [step, token, apply]);

  useEffect(() => {
    if (step !== 'form') sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [step]);

  const onSubmit = async (e) => {
    e.preventDefault();
    setServerError('');
    if (preview) { setServerError(t.previewOnly); return; }
    const errs = validateForm(form);
    setErrors(errs);
    const first = Object.keys(errs)[0];
    if (first) {
      document.querySelector(`[name="${first}"]`)?.focus?.();
      return;
    }
    setBusy(true);
    try {
      const payload = buildPayload(form, { lang, consentVersion: CONSENT_VERSION, attribution: getAttribution() });
      const { ok, status, data } = await api(`/api/inmuebles/${property.slug}/consultas`, payload);
      if (!ok) {
        if (status === 400 && data?.field && data?.code) {
          setErrors({ [data.field]: data.code.startsWith('email') ? 'email' : data.code.startsWith('phone') ? 'phone' : data.code.startsWith('name') ? 'name' : 'required' });
          setServerError(t.fix);
        } else {
          setServerError(t.server[data?.code] || (status === 503 ? t.server.db_unavailable : t.server.internal));
        }
        return;
      }
      if (data.token) { setToken(data.token); writeFlow({ slug: property.slug, token: data.token }); }
      apply(data);
    } catch {
      setServerError(t.server.network);
    } finally {
      setBusy(false);
    }
  };

  const fmtWhen = (iso) => {
    const s = new Intl.DateTimeFormat(locale, { timeZone: 'Europe/Madrid', dateStyle: 'full', timeStyle: 'short' }).format(new Date(iso));
    return s.charAt(0).toUpperCase() + s.slice(1);
  };
  const privacyLink = <Link to="/privacidad" target="_blank" rel="noopener">{t.privacyLink}</Link>;
  const e = (k) => (errors[k] ? t.errors[errors[k]] || t.errors.required : null);
  const stepIndex = { form: 0, booking: 1, received: 1, confirmed: 1 }[step];

  return (
    <section id="visita" className="inm-visit" ref={sectionRef} aria-labelledby="visita-title">
      <div className="inm-visit-head">
        <span className="inm-kicker">{t.kicker}</span>
        <h2 id="visita-title">{step === 'confirmed' ? t.confirmedTitle : step === 'received' ? t.receivedTitle : t.title}</h2>
        {(step === 'form' || step === 'booking') && (
          <ol className="inm-steps" aria-label={t.title}>
            {t.steps.map((s, i) => (
              <li key={s} className={i === stepIndex ? 'on' : i < stepIndex ? 'done' : ''} aria-current={i === stepIndex ? 'step' : undefined}>
                <span>{i < stepIndex ? <Icon name="check" size={14} /> : i + 1}</span>{s}
              </li>
            ))}
          </ol>
        )}
      </div>

      {step === 'form' && (
        <form className="inm-form" onSubmit={onSubmit} noValidate>
          <p className="inm-intro">{t.intro}</p>
          {serverError && <div className="inm-alert" role="alert">{serverError}</div>}

          <fieldset className="inm-group">
            <legend>{t.contact}</legend>
            <Field id="f-fullName" label={t.fullName} error={e('fullName')}>
              <input id="f-fullName" name="fullName" autoComplete="name" value={form.fullName} onChange={set('fullName')} maxLength={120}
                aria-invalid={!!errors.fullName} aria-describedby={errors.fullName ? 'f-fullName-err' : undefined} />
            </Field>
            <Field id="f-email" label={t.email} error={e('email')}>
              <input id="f-email" name="email" type="email" inputMode="email" autoComplete="email" value={form.email} onChange={set('email')} maxLength={254}
                aria-invalid={!!errors.email} aria-describedby={errors.email ? 'f-email-err' : undefined} />
            </Field>
            <Field id="f-phone" label={t.phone} error={e('phone')}>
              <input id="f-phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} maxLength={40}
                aria-invalid={!!errors.phone} aria-describedby={errors.phone ? 'f-phone-err' : undefined} />
            </Field>
          </fieldset>

          <RadioGroup name="purchaseMode" legend={t.mode} options={PURCHASE_MODES} labels={t.modes} value={form.purchaseMode}
            onChange={(v) => { clearError('purchaseMode'); setForm((f) => ({ ...f, purchaseMode: v, ...(asksMortgage(v) ? {} : { mortgageStatus: '' }), ...(asksSavings(v) ? {} : { savingsRange: '' }) })); }} error={e('purchaseMode')} />

          {asksSavings(form.purchaseMode) && (
            <Field id="f-savings" label={<>{t.savings} <span className="inm-opt">{t.optional}</span></>}>
              <select id="f-savings" name="savingsRange" value={form.savingsRange} onChange={set('savingsRange')}>
                <option value="">{t.choose}</option>
                {SAVINGS_RANGES.map((o) => <option key={o} value={o}>{t.savingsOptions[o]}</option>)}
              </select>
            </Field>
          )}

          {asksMortgage(form.purchaseMode) && (
            <RadioGroup name="mortgageStatus" legend={t.mortgage} options={MORTGAGE_STATUSES} labels={t.mortgages} value={form.mortgageStatus}
              onChange={(v) => { clearError('mortgageStatus'); setForm((f) => ({ ...f, mortgageStatus: v })); }} error={e('mortgageStatus')} />
          )}

          <Field id="f-timeframe" label={t.timeframe} error={e('purchaseTimeframe')}>
            <select id="f-timeframe" name="purchaseTimeframe" value={form.purchaseTimeframe} onChange={set('purchaseTimeframe')}
              aria-invalid={!!errors.purchaseTimeframe} aria-describedby={errors.purchaseTimeframe ? 'f-timeframe-err' : undefined}>
              <option value="">{t.choose}</option>
              {TIMEFRAMES.map((o) => <option key={o} value={o}>{t.timeframes[o]}</option>)}
            </select>
          </Field>

          <div className="inm-legal">
            <p><Icon name="shield" size={16} /> {t.notice(privacyLink)}</p>
          </div>

          <fieldset className="inm-group inm-consents">
            <legend>{t.optionalConsents}</legend>
            <label className="inm-check">
              <input type="checkbox" name="propertyAlerts" checked={form.propertyAlerts} onChange={set('propertyAlerts')} />
              <span>{consentTexts[lang].propertyAlerts}</span>
            </label>
            <label className="inm-check">
              <input type="checkbox" name="renovationMarketing" checked={form.renovationMarketing} onChange={set('renovationMarketing')} />
              <span>{consentTexts[lang].renovationMarketing}</span>
            </label>
            <small className="inm-hint">{t.consentNote}</small>
          </fieldset>

          {/* Trampa para bots: una persona no ve ni rellena este campo. */}
          <div className="inm-trap" aria-hidden="true">
            <label>Website<input type="text" name="website" tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} /></label>
          </div>

          <button type="submit" className="btn btn-lg btn-pink inm-submit" disabled={busy}>
            {busy ? t.submitting : t.submit} {!busy && <Icon name="arrow" size={18} />}
          </button>
        </form>
      )}

      {step === 'booking' && bookingUrl && (
        <div className="inm-booking">
          <p className="inm-intro">{t.bookingIntro}</p>
          <p className="inm-hours"><Icon name="calendar" size={16} /> {t.hours}</p>
          {property.booking?.mode !== 'link' && (
            <iframe className="inm-cal" src={bookingUrl} title={t.calTitle} loading="lazy" referrerPolicy="strict-origin-when-cross-origin" />
          )}
          <p className="inm-hint">{t.calHint}</p>
          <div className="inm-actions">
            <a className="btn btn-md btn-blue" href={bookingUrl} target="_blank" rel="noopener noreferrer">{t.openCal} <Icon name="external" size={16} /></a>
            <button type="button" className="btn btn-md btn-outline" onClick={() => setStep('form')}>{t.edit}</button>
          </div>
          <p className="inm-fine">{t.notReservation}</p>
        </div>
      )}

      {step === 'received' && (
        <div className="inm-done">
          <p className="inm-intro">{t.received}</p>
          <a className="btn btn-md btn-blue" href="https://wa.me/34655638219" target="_blank" rel="noopener noreferrer"><i className="ri-whatsapp-fill" aria-hidden="true"></i> {t.whatsapp}</a>
          <p className="inm-fine">{t.notReservation}</p>
        </div>
      )}

      {step === 'confirmed' && appointment && (
        <div className="inm-done inm-confirmed" role="status">
          <span className="inm-ok"><Icon name="check" size={28} /></span>
          <p className="inm-when">{t.confirmedAt}<br /><strong>{fmtWhen(appointment.startsAt)}</strong><small>({t.madrid})</small></p>
          <p className="inm-intro">{t.confirmedMail}</p>
          <div className="inm-actions">
            {appointment.manageUrl && <a className="btn btn-md btn-outline" href={appointment.manageUrl} target="_blank" rel="noopener noreferrer">{t.manage} <Icon name="external" size={16} /></a>}
            <a className="btn btn-md btn-blue" href="https://wa.me/34655638219" target="_blank" rel="noopener noreferrer"><i className="ri-whatsapp-fill" aria-hidden="true"></i> {t.whatsapp}</a>
          </div>
          <p className="inm-fine">{t.notReservation}</p>
        </div>
      )}
    </section>
  );
}
