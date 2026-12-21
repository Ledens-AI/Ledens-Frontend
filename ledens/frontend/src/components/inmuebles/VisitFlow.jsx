import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { useI18n, useT } from '../../i18n/I18nContext.jsx';
import { CONSENT_VERSION, consents as consentTexts } from '../../data/inmuebles.js';
import {
  CALL_REASON_MAX, BUYER_TYPES, MORTGAGE_STATUSES, PURCHASE_MODES, SAVINGS_RANGES, TIMEFRAMES, accountName, asksMortgage, asksSavings, buildCallPayload, buildPayload, emptyCallForm, emptyForm, isAgency, isCodeComplete, maskEmail, normalizeCode, oauthHref, secondsLeft, validateCallForm, validateForm, verifyErrorAction, visitPath,
} from '../../lib/inmuebleForm.js';
import { ensureFlow, forgetFlow, getAttribution, getFlowToken } from '../../lib/attribution.js';
import Icon from './Icons.jsx';

// Pedir visita exige una cuenta: la consulta se recupera con la sesión (`mi-consulta`), sin guardar nada en el navegador.
// Solo se borra el rastro de la versión anterior, que guardaba un código de acceso en sessionStorage.
const OLD_FLOW_KEY = 'ledens.inmueble.flow.v1';
// El identificador de la verificación pendiente vive solo en memoria: recargar la página la descarta.
const POLL_MS = 5000;

const TXT = {
  es: {
    kicker: 'Concertar visita', title: 'Reserva tu visita',
    steps: ['Tu cuenta', 'Tus datos', 'Verifica tu correo', 'Elige fecha y hora'],
    gateTitle: 'Para pedir una visita necesitas una cuenta',
    gateIntro: 'Puedes ver toda la información del inmueble sin registrarte. Solo si quieres visitarlo te pedimos una cuenta: así sabemos quién reserva y podemos retomar tu solicitud desde cualquier dispositivo.',
    gateWith: 'Continúa con', gateOr: 'o con tu correo y contraseña', gateCreate: 'Crear cuenta', gateLogin: 'Ya tengo cuenta',
    gateNote: 'Después de entrar te pediremos unos datos para preparar la visita.', checking: 'Comprobando tu sesión…',
    account: 'Cuenta', accountHint: 'Usaremos el correo de tu cuenta para la visita.',
    intro: 'Cuéntanos brevemente cómo piensas comprar para preparar mejor la visita. No pedimos documentación ni datos bancarios, y tus respuestas no descartan a nadie.',
    contact: 'Datos de contacto', fullName: 'Nombre y apellidos', phone: 'Teléfono (con prefijo si es extranjero)',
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
    submit: 'Continuar', submitting: 'Enviando…',
    verifyTitle: 'Verifica tu correo', verifyIntro: (mail) => <>Te hemos enviado un código de 6 cifras a <strong>{mail}</strong>, el correo de tu cuenta. Escríbelo aquí para continuar. Tus datos solo se guardan cuando lo verificas.</>,
    verifyLate: 'El correo puede tardar unos minutos en llegar. Mira también en la carpeta de spam o correo no deseado.',
    codeLabel: 'Código de verificación', codeHint: (m) => `Es válido durante ${m} minutos.`, verifyBtn: 'Verificar y continuar', verifying: 'Verificando…',
    resend: 'Enviar un código nuevo', resendIn: (n) => `Podrás pedir otro código en ${n} s`, resending: 'Enviando…', resent: 'Te hemos enviado un código nuevo. Solo vale el más reciente.',
    fixEmail: 'Corregir mis datos', verifyNote: 'Verificar el correo no supone aceptar comunicaciones comerciales.',
    buyerType: '¿Quién consulta?', buyerTypes: { particular: 'Soy un particular', inmobiliaria: 'Soy una inmobiliaria' },
    agencyName: 'Nombre de la inmobiliaria', agencyMessage: '¿Qué quieres contarnos?', agencyMessageHint: 'Por ejemplo, si tienes un comprador interesado o una propuesta de colaboración. Lo veremos antes de la cita.',
    errors: { required: 'Este dato es obligatorio', name: 'Indica tu nombre y apellidos', phone: 'El teléfono no es válido', agency: 'Indica el nombre de la inmobiliaria', message: 'El mensaje es demasiado largo (máximo 1.000 caracteres)' },
    fix: 'Revisa los campos marcados.',
    previewOnly: 'Vista previa: el formulario no envía consultas desde aquí.',
    server: {
      login_required: 'Tu sesión ha caducado. Inicia sesión de nuevo para pedir la visita.',
      rate_limited: 'Demasiados intentos. Espera unos minutos y vuelve a probar.', too_many_submissions: 'Has enviado el formulario varias veces seguidas. Inténtalo más tarde o escríbenos por WhatsApp.',
      property_unavailable: 'Este inmueble ya no admite nuevas consultas.', db_unavailable: 'El servicio no está disponible ahora mismo. Inténtalo en unos minutos o escríbenos por WhatsApp.',
      verification_unavailable: 'No podemos enviar el código de verificación ahora mismo. Inténtalo en unos minutos o escríbenos por WhatsApp.',
      too_many_codes: 'Has pedido demasiados códigos para este correo. Espera unos 15 minutos y vuelve a empezar.',
      verification_expired: 'La verificación ha caducado o ya se ha usado. Vuelve a empezar para recibir un código nuevo.',
      code_expired: 'El código ha caducado. Pide uno nuevo.', too_many_attempts: 'Demasiados intentos con este código. Pide uno nuevo.',
      code_not_sent: 'Todavía no te hemos enviado el código; puede tardar unos minutos. Espera un poco y vuelve a intentarlo.',
      resend_too_soon: 'Espera unos segundos antes de pedir otro código.',
      code_invalid: (left) => (left > 0 ? `El código no es correcto. Te quedan ${left} ${left === 1 ? 'intento' : 'intentos'}.` : 'El código no es correcto.'),
      network: 'No hemos podido enviar tus datos. Comprueba tu conexión e inténtalo de nuevo, o escríbenos por WhatsApp.', internal: 'No hemos podido guardar tu solicitud. Inténtalo de nuevo o escríbenos por WhatsApp.',
    },
    bookingTitle: 'Elige fecha y hora', bookingIntro: 'Correo verificado. Visitas de 30 minutos. Estos son los huecos realmente disponibles:',
    hours: 'Lunes a viernes, 17:00–19:00 · Sábados, 10:00–14:00 (hora de Madrid)',
    calTitle: 'Calendario de visitas', openCal: 'Abrir el calendario en una pestaña nueva', calHint: '¿No se ve el calendario? Ábrelo en otra pestaña; aquí se actualizará solo cuando reserves.',
    edit: 'Editar mis datos',
    receivedTitle: 'Hemos recibido tu solicitud', received: 'Todavía no podemos mostrarte el calendario de visitas. Te contactaremos lo antes posible para acordar el día y la hora.',
    confirmedTitle: 'Visita confirmada', confirmedAt: 'Te esperamos el', madrid: 'hora de Madrid',
    confirmedMail: 'Te hemos enviado la confirmación por correo, con la dirección exacta, y te recordaremos la visita 24 horas antes.',
    manage: 'Cambiar o cancelar la visita',
    notReservation: 'La visita no es una reserva del inmueble ni supone ningún compromiso contractual.',
    whatsapp: 'Escríbenos por WhatsApp',
    // Textos que cambian cuando quien consulta es una inmobiliaria: lo que se agenda es una cita, no una visita.
    agency: {
      kicker: 'Concertar cita', title: 'Reserva tu cita',
      intro: 'Déjanos los datos de la inmobiliaria y de la persona de contacto, y cuéntanos brevemente qué quieres plantearnos. Después podrás elegir el día y la hora de la cita. No pedimos documentación ni datos bancarios.',
      fullName: 'Persona de contacto (nombre y apellidos)', phone: 'Teléfono de contacto (con prefijo si es extranjero)', contact: 'Inmobiliaria y persona de contacto',
      accountHint: 'Usaremos el correo de tu cuenta para la cita.',
      bookingIntro: 'Correo verificado. Citas de 30 minutos. Estos son los huecos realmente disponibles:', calTitle: 'Calendario de citas',
      receivedTitle: 'Hemos recibido tu solicitud', received: 'Todavía no podemos mostrarte el calendario de citas. Te contactaremos lo antes posible para acordar el día y la hora.',
      confirmedTitle: 'Cita confirmada', confirmedMail: 'Te hemos enviado la confirmación por correo y te recordaremos la cita 24 horas antes.',
      manage: 'Cambiar o cancelar la cita', notReservation: 'La cita no supone ningún compromiso contractual.',
    },
    // Llamada telefónica con la persona propietaria: sin precualificación, sin datos económicos y sin horarios fijos
    // (los huecos los gestiona Cal.com). Estos textos sustituyen a los de la visita.
    call: {
      kicker: 'Reservar llamada', title: 'Reserva tu llamada',
      gateTitle: 'Para reservar una llamada necesitas una cuenta',
      gateIntro: 'Puedes ver toda la información del inmueble sin registrarte. Solo si quieres hablar con la persona propietaria te pedimos una cuenta: así sabemos quién reserva y podemos retomar tu solicitud desde cualquier dispositivo.',
      gateNote: 'Después de entrar te pediremos unos datos para preparar la llamada.',
      accountHint: 'Usaremos el correo de tu cuenta para la llamada.',
      intro: 'Llamada gratuita de 15 minutos, sin compromiso, para resolver tus dudas sobre el inmueble. No te pedimos datos económicos ni documentación.',
      contact: 'Datos de contacto', fullName: 'Nombre y apellidos', phone: 'Teléfono (con prefijo internacional)', phoneHint: 'Por ejemplo, +34 600 000 000. Te llamaremos a este número.',
      language: 'Idioma de la llamada', languages: { es: 'Español', en: 'Inglés' },
      reason: 'Motivo de la llamada', reasonHint: 'Opcional: si quieres, cuéntanos qué te gustaría preguntar. No incluyas datos bancarios ni sensibles.',
      notice: (link) => <>Usaremos tus datos para atender tu consulta y gestionar la llamada. Responsable: Sociedad Inversora Navarro Robinson S.L. (Ledens). La agenda de llamadas la gestiona Cal.com como proveedor de reservas. Más información y tus derechos en la {link}.</>,
      consentNote: 'Marcar estas casillas no es necesario para reservar la llamada. Puedes retirar tu consentimiento cuando quieras.',
      errors: { prefix: 'Incluye el prefijo internacional, por ejemplo +34', phone: 'El teléfono no es válido (con prefijo, por ejemplo +34 600 000 000)', reason: 'El motivo es demasiado largo (máximo 500 caracteres)' },
      server: { call_unavailable: 'Ahora mismo no se pueden reservar llamadas para este inmueble. Puedes pedir una visita o escribirnos por WhatsApp.' },
      bookingTitle: 'Elige fecha y hora', bookingIntro: 'Correo verificado. Llamadas de 15 minutos. Estos son los huecos realmente disponibles:', hours: null,
      calTitle: 'Calendario de llamadas',
      receivedTitle: 'Hemos recibido tu solicitud', received: 'Todavía no podemos mostrarte el calendario de llamadas. Te contactaremos lo antes posible para acordar el día y la hora.',
      confirmedTitle: 'Llamada confirmada', confirmedAt: 'Te llamaremos el', confirmedMail: 'Te hemos enviado la confirmación por correo y te recordaremos la llamada antes de que empiece. Mantén tu teléfono a mano.',
      manage: 'Cambiar o cancelar la llamada', notReservation: 'La llamada es gratuita y no supone ningún compromiso ni reserva del inmueble.',
      switchHint: '¿Prefieres ver el inmueble en persona? También puedes concertar una visita.', switchVisit: 'Concertar visita presencial',
    },
  },
  en: {
    kicker: 'Book a viewing', title: 'Book your viewing',
    steps: ['Your account', 'Your details', 'Verify your email', 'Pick a date and time'],
    gateTitle: 'You need an account to request a viewing',
    gateIntro: 'You can see all the information about the property without signing up. We only ask for an account if you want to visit it: that way we know who is booking and you can pick up your request from any device.',
    gateWith: 'Continue with', gateOr: 'or with your email and password', gateCreate: 'Create an account', gateLogin: 'I already have an account',
    gateNote: 'Once you are in, we will ask for a few details to prepare the viewing.', checking: 'Checking your session…',
    account: 'Account', accountHint: 'We will use your account email for the viewing.',
    intro: 'Tell us briefly how you plan to buy so we can prepare the viewing. We do not ask for documents or bank details, and your answers do not rule anyone out.',
    contact: 'Contact details', fullName: 'Full name', phone: 'Phone (with country code if abroad)',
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
    submit: 'Continue', submitting: 'Sending…',
    verifyTitle: 'Verify your email', verifyIntro: (mail) => <>We have sent a 6-digit code to <strong>{mail}</strong>, your account email. Enter it here to continue. Your details are only saved once you verify it.</>,
    verifyLate: 'The email can take a few minutes to arrive. Please also check your spam or junk folder.',
    codeLabel: 'Verification code', codeHint: (m) => `It is valid for ${m} minutes.`, verifyBtn: 'Verify and continue', verifying: 'Verifying…',
    resend: 'Send a new code', resendIn: (n) => `You can ask for another code in ${n} s`, resending: 'Sending…', resent: 'We have sent you a new code. Only the latest one works.',
    fixEmail: 'Correct my details', verifyNote: 'Verifying your email does not mean accepting marketing communications.',
    buyerType: 'Who is enquiring?', buyerTypes: { particular: 'I am a private individual', inmobiliaria: 'I am a real estate agency' },
    agencyName: 'Agency name', agencyMessage: 'What would you like to tell us?', agencyMessageHint: 'For example, if you have an interested buyer or a collaboration proposal. We will read it before the meeting.',
    errors: { required: 'This field is required', name: 'Please enter your first name and surname', phone: 'The phone number is not valid', agency: 'Please enter the agency name', message: 'The message is too long (1,000 characters maximum)' },
    fix: 'Please check the highlighted fields.',
    previewOnly: 'Preview: the form does not send enquiries from here.',
    server: {
      login_required: 'Your session has expired. Please sign in again to request the viewing.',
      rate_limited: 'Too many attempts. Please wait a few minutes and try again.', too_many_submissions: 'You have submitted the form several times in a row. Please try later or message us on WhatsApp.',
      property_unavailable: 'This property no longer accepts new enquiries.', db_unavailable: 'The service is not available right now. Please try again in a few minutes or message us on WhatsApp.',
      verification_unavailable: 'We cannot send the verification code right now. Please try again in a few minutes or message us on WhatsApp.',
      too_many_codes: 'You have asked for too many codes for this email. Please wait about 15 minutes and start again.',
      verification_expired: 'The verification has expired or was already used. Start again to get a new code.',
      code_expired: 'The code has expired. Please ask for a new one.', too_many_attempts: 'Too many attempts with this code. Please ask for a new one.',
      code_not_sent: 'We have not sent the code yet; it can take a few minutes. Wait a little and try again.',
      resend_too_soon: 'Please wait a few seconds before asking for another code.',
      code_invalid: (left) => (left > 0 ? `The code is not correct. You have ${left} ${left === 1 ? 'attempt' : 'attempts'} left.` : 'The code is not correct.'),
      network: 'We could not send your details. Check your connection and try again, or message us on WhatsApp.', internal: 'We could not save your request. Please try again or message us on WhatsApp.',
    },
    bookingTitle: 'Pick a date and time', bookingIntro: 'Email verified. Viewings last 30 minutes. These are the slots that are actually available:',
    hours: 'Monday to Friday, 5:00–7:00 pm · Saturdays, 10:00 am–2:00 pm (Madrid time)',
    calTitle: 'Viewing calendar', openCal: 'Open the calendar in a new tab', calHint: 'Calendar not showing? Open it in another tab; this page updates by itself once you book.',
    edit: 'Edit my details',
    receivedTitle: 'We have received your request', received: 'We cannot show the viewing calendar yet. We will contact you as soon as possible to agree a day and time.',
    confirmedTitle: 'Viewing confirmed', confirmedAt: 'We look forward to seeing you on', madrid: 'Madrid time',
    confirmedMail: 'We have emailed you the confirmation, with the exact address, and we will remind you 24 hours before.',
    manage: 'Change or cancel the viewing',
    notReservation: 'A viewing is not a reservation of the property and creates no contractual commitment.',
    whatsapp: 'Message us on WhatsApp',
    agency: {
      kicker: 'Book a meeting', title: 'Book your meeting',
      intro: 'Leave us the agency and contact person details and tell us briefly what you would like to discuss. Then you can pick the day and time of the meeting. We do not ask for documents or bank details.',
      fullName: 'Contact person (full name)', phone: 'Contact phone (with country code if abroad)', contact: 'Agency and contact person',
      accountHint: 'We will use your account email for the meeting.',
      bookingIntro: 'Email verified. Meetings last 30 minutes. These are the slots that are actually available:', calTitle: 'Meeting calendar',
      receivedTitle: 'We have received your request', received: 'We cannot show the meeting calendar yet. We will contact you as soon as possible to agree a day and time.',
      confirmedTitle: 'Meeting confirmed', confirmedMail: 'We have emailed you the confirmation and we will remind you 24 hours before.',
      manage: 'Change or cancel the meeting', notReservation: 'A meeting creates no contractual commitment.',
    },
    call: {
      kicker: 'Book a phone call', title: 'Book your call',
      gateTitle: 'You need an account to book a call',
      gateIntro: 'You can see all the information about the property without signing up. We only ask for an account if you want to speak with the owner: that way we know who is booking and you can pick up your request from any device.',
      gateNote: 'Once you are in, we will ask for a few details to prepare the call.',
      accountHint: 'We will use your account email for the call.',
      intro: 'A free 15-minute call, with no commitment, to answer your questions about the property. We do not ask for financial details or documents.',
      contact: 'Contact details', fullName: 'Full name', phone: 'Phone (with international code)', phoneHint: 'For example, +44 7700 900000. We will call this number.',
      language: 'Call language', languages: { es: 'Spanish', en: 'English' },
      reason: 'Reason for the call', reasonHint: 'Optional: tell us what you would like to ask. Please do not include bank or sensitive details.',
      notice: (link) => <>We will use your details to handle your enquiry and arrange the call. Data controller: Sociedad Inversora Navarro Robinson S.L. (Ledens). Call scheduling is handled by Cal.com as our booking provider. More information and your rights in the {link}.</>,
      consentNote: 'You do not need to tick these boxes to book the call. You can withdraw your consent at any time.',
      errors: { prefix: 'Include the international code, for example +34', phone: 'The phone number is not valid (with country code, for example +34 600 000 000)', reason: 'The reason is too long (500 characters maximum)' },
      server: { call_unavailable: 'Calls cannot be booked for this property right now. You can request a viewing or message us on WhatsApp.' },
      bookingTitle: 'Pick a date and time', bookingIntro: 'Email verified. Calls last 15 minutes. These are the slots that are actually available:', hours: null,
      calTitle: 'Call calendar',
      receivedTitle: 'We have received your request', received: 'We cannot show the call calendar yet. We will contact you as soon as possible to agree a day and time.',
      confirmedTitle: 'Call confirmed', confirmedAt: 'We will call you on', confirmedMail: 'We have emailed you the confirmation and we will remind you before the call starts. Please keep your phone at hand.',
      manage: 'Change or cancel the call', notReservation: 'The call is free and creates no commitment or reservation of the property.',
      switchHint: 'Would you rather see the property in person? You can also book a viewing.', switchVisit: 'Book a viewing',
    },
  },
};

async function api(path, body) {
  const res = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* sin cuerpo */ }
  return { ok: res.ok, status: res.status, data };
}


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

// Los textos de la llamada sustituyen a los de la visita; los errores y mensajes del servidor se suman, no se reemplazan.
const forCall = (base) => ({ ...base, ...base.call, errors: { ...base.errors, ...base.call.errors }, server: { ...base.server, ...base.call.server } });

/**
 * `mode`: 'visit' (visita presencial, con precualificación) o 'call' (llamada telefónica de 15 min, sin datos económicos).
 * `onSwitch('visit')` deja al comprador pasar de la llamada a la visita sin salir de la ficha.
 */
export default function VisitFlow({ property, preview = false, mode = 'visit', onSwitch }) {
  const isCall = mode === 'call';
  const action = isCall ? 'llamada' : 'visita';
  const base = useT(TXT);
  const { lang, locale } = useI18n();
  const { user, loading: authLoading, refresh } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState('form'); // form | verify | booking | received | confirmed (sin cuenta: se muestra la puerta)
  const [form, setForm] = useState(() => (isCall ? emptyCallForm(user, lang) : emptyForm(user)));
  const t = isCall ? forCall(base) : isAgency(form) ? { ...base, ...base.agency } : base; // una inmobiliaria agenda una cita, no una visita
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  const [resumed, setResumed] = useState(false); // ya se ha consultado «mi consulta» con esta sesión
  const [bookingUrl, setBookingUrl] = useState(null);
  const [appointment, setAppointment] = useState(null);
  const [leaving, setLeaving] = useState(false); // dejando la ficha hacia el registro / inicio de sesión
  const [verification, setVerification] = useState(null); // { id, email }: la solicitud pendiente, solo en memoria
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState(null); // { message, action }
  const [info, setInfo] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendAt, setResendAt] = useState(0); // marca de tiempo (ms) desde la que se puede pedir otro código
  const [now, setNow] = useState(() => Date.now());
  const sectionRef = useRef(null);
  const codeRef = useRef(null);
  const clearError = (k) => setErrors((er) => (er[k] ? { ...er, [k]: undefined } : er));
  const set = (k) => (e) => { clearError(k); setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })); };

  const apply = useCallback((data) => {
    const appt = isCall ? data.callAppointment : data.appointment;
    const url = isCall ? data.call?.url : data.booking?.url;
    if (appt) { setAppointment(appt); setStep('confirmed'); }
    else if (url) { setBookingUrl(url); setStep('booking'); }
    else setStep('received');
  }, [isCall]);

  // Antes de salir hacia Google/Microsoft, el registro o el inicio de sesión, la atribución (campaña, procedencia) se deja
  // unas horas en el servidor con un identificador opaco: la salida a otro sitio y la vuelta no deben perderla. Si no hay
  // nada que conservar o el servidor tarda más de unos segundos, la persona sigue igual (con el enlace de siempre).
  const startAccount = (target) => async (ev) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return; // abrir en otra pestaña: el enlace tal cual
    ev.preventDefault();
    if (leaving) return;
    setLeaving(true);
    const path = visitPath(property.slug, await ensureFlow(property.slug), action);
    setLeaving(false); // también si se vuelve atrás desde el proveedor (la página puede restaurarse tal cual)
    if (target === 'google' || target === 'microsoft') window.location.assign(oauthHref(target, path));
    else navigate(`/${target}?redirect=${encodeURIComponent(path)}`);
  };

  // Con sesión, la consulta se recupera del servidor (no hay nada guardado en el navegador): si ya existe,
  // se retoma donde estaba y el formulario parte de los datos de contacto ya dados.
  useEffect(() => {
    try { sessionStorage.removeItem(OLD_FLOW_KEY); } catch { /* sin almacenamiento */ }
  }, []);

  const userId = user?.id;
  useEffect(() => {
    setResumed(false);
    if (!userId) return undefined;
    let stop = false;
    api(`/api/inmuebles/${property.slug}/mi-consulta`).then(({ ok, status, data }) => {
      if (stop) return;
      if (status === 401) { refresh(); return; }
      if (ok && data?.exists) {
        setForm((f) => ({ ...f, fullName: data.contact?.fullName || f.fullName, phone: data.contact?.phone || f.phone,
          ...(isCall ? {} : { buyerType: BUYER_TYPES.includes(data.buyerType) ? data.buyerType : f.buyerType, agencyName: data.agencyName || f.agencyName }) }));
        // Solo se retoma lo que se pidió en ESTA acción: una llamada ya pedida no salta a la visita (ni al revés).
        if (isCall ? data.callRequested : data.visitRequested) apply(data);
      }
    }).catch(() => {}).finally(() => { if (!stop) setResumed(true); });
    return () => { stop = true; };
  }, [userId, property.slug, apply, refresh, isCall]);

  // El nombre de la cuenta rellena el formulario si la persona aún no ha escrito nada.
  useEffect(() => {
    const n = accountName(user);
    if (n) setForm((f) => (f.fullName ? f : { ...f, fullName: n }));
  }, [user]);

  // Volver de Google/Microsoft o del registro lleva a #visita / #llamada: se muestra la sección.
  useEffect(() => {
    if (!authLoading && window.location.hash === `#${action}`) sectionRef.current?.scrollIntoView({ block: 'start' });
  }, [authLoading, userId, action]);

  // Mientras se elige hora, consulta si la visita ya consta (la reserva la confirma Cal.com por webhook).
  useEffect(() => {
    if (step !== 'booking' || !userId) return undefined;
    let stop = false;
    const tick = async () => {
      if (document.hidden) return;
      try {
        const { ok, data } = await api(`/api/inmuebles/${property.slug}/mi-consulta`);
        if (!stop && ok && (isCall ? data?.callAppointment : data?.appointment)) apply(data);
      } catch { /* se reintenta en el siguiente ciclo */ }
    };
    const id = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { stop = true; clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [step, userId, property.slug, apply, isCall]);

  // Cuenta atrás para poder pedir otro código.
  useEffect(() => {
    if (step !== 'verify' || resendAt <= Date.now()) return undefined;
    setNow(Date.now());
    const id = setInterval(() => { const n = Date.now(); setNow(n); if (n >= resendAt) clearInterval(id); }, 500);
    return () => clearInterval(id);
  }, [step, resendAt]);

  useEffect(() => {
    if (step === 'verify') codeRef.current?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    if (step !== 'form') sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [step]);

  const onSubmit = async (e) => {
    e.preventDefault();
    setServerError('');
    if (preview) { setServerError(t.previewOnly); return; }
    const errs = isCall ? validateCallForm(form) : validateForm(form);
    setErrors(errs);
    const first = Object.keys(errs)[0];
    if (first) {
      document.querySelector(`[name="${first}"]`)?.focus?.();
      return;
    }
    setBusy(true);
    try {
      const ctx = { lang, consentVersion: CONSENT_VERSION, attribution: getAttribution(property.slug), attributionToken: getFlowToken(property.slug) };
      const { ok, status, data } = isCall
        ? await api(`/api/inmuebles/${property.slug}/llamadas`, buildCallPayload(form, ctx))
        : await api(`/api/inmuebles/${property.slug}/consultas`, buildPayload(form, ctx));
      if (!ok) {
        if (status === 401) { setServerError(t.server.login_required); refresh(); return; }
        if (status === 400 && data?.field && data?.code) {
          setErrors({ [data.field]: data.code.startsWith('email') ? 'email' : data.code.startsWith('phone_prefix') ? 'prefix' : data.code.startsWith('phone') ? 'phone' : data.code.startsWith('name') ? 'name'
            : data.code.startsWith('reason') ? 'reason'
            : data.code === 'agency_name_invalid' ? 'agency' : data.code === 'agency_message_invalid' ? 'message' : 'required' });
          setServerError(t.fix);
        } else {
          setServerError(t.server[data?.code] || (status === 503 ? t.server.db_unavailable : t.server.internal));
        }
        return;
      }
      // Cuenta con el correo ya comprobado (Google/Microsoft o una verificación anterior): la consulta queda guardada.
      if (status === 201 && !data?.verificationId) { forgetFlow(property.slug); apply(data); return; }
      if (!data?.verificationId) { setServerError(t.server.internal); return; }
      // Todavía no hay acceso a nada: el servidor solo ha enviado un código al correo de la cuenta.
      setVerification({ id: data.verificationId, email: user.email });
      setCode(''); setCodeError(null); setInfo('');
      setResendAt(Date.now() + (data.resendAfterSeconds || 60) * 1000);
      setStep('verify');
    } catch {
      setServerError(t.server.network);
    } finally {
      setBusy(false);
    }
  };

  const failMessage = (data, status) => {
    const c = data?.code;
    if (c === 'code_invalid') return t.server.code_invalid(data.attemptsLeft);
    return t.server[c] || (status === 503 ? t.server.db_unavailable : t.server.internal);
  };

  const startOver = () => { setVerification(null); setCode(''); setCodeError(null); setInfo(''); setStep('form'); };

  const onVerify = async (ev) => {
    ev.preventDefault();
    if (verifying || !verification || !isCodeComplete(code)) return;
    setVerifying(true); setCodeError(null); setInfo('');
    try {
      const { ok, status, data } = await api('/api/inmuebles/consultas/verificar-email', { verificationId: verification.id, code });
      if (!ok) {
        const c = data?.code || (status === 401 ? 'login_required' : status === 429 ? 'rate_limited' : 'internal');
        setCodeError({ message: failMessage({ ...data, code: c }, status), action: verifyErrorAction(c) });
        if (c === 'code_invalid') { setCode(''); codeRef.current?.focus(); }
        return;
      }
      setVerification(null); setCode('');
      forgetFlow(property.slug);
      apply(data);
    } catch {
      setCodeError({ message: t.server.network, action: 'retry' });
    } finally {
      setVerifying(false);
    }
  };

  const onResend = async () => {
    if (resending || !verification || secondsLeft(resendAt, now) > 0) return;
    setResending(true); setCodeError(null); setInfo('');
    try {
      const { ok, status, data } = await api('/api/inmuebles/consultas/reenviar-codigo', { verificationId: verification.id });
      if (ok) {
        setResendAt(Date.now() + (data.resendAfterSeconds || 60) * 1000); setNow(Date.now());
        setCode(''); setInfo(t.resent); codeRef.current?.focus();
      } else {
        const c = data?.code || (status === 429 ? 'rate_limited' : 'internal');
        if (c === 'resend_too_soon' && data?.retryAfterSeconds) setResendAt(Date.now() + data.retryAfterSeconds * 1000);
        setCodeError({ message: failMessage({ ...data, code: c }, status), action: verifyErrorAction(c) });
      }
    } catch {
      setCodeError({ message: t.server.network, action: 'retry' });
    } finally {
      setResending(false);
    }
  };

  const fmtWhen = (iso) => {
    const s = new Intl.DateTimeFormat(locale, { timeZone: 'Europe/Madrid', dateStyle: 'full', timeStyle: 'short' }).format(new Date(iso));
    return s.charAt(0).toUpperCase() + s.slice(1);
  };
  const privacyLink = <Link to="/privacidad" target="_blank" rel="noopener">{t.privacyLink}</Link>;
  const e = (k) => (errors[k] ? t.errors[errors[k]] || t.errors.required : null);
  const stepIndex = !user ? 0 : { form: 1, verify: 2, booking: 3, received: 3, confirmed: 3 }[step];
  const wait = secondsLeft(resendAt, now);

  return (
    <section id={action} className={`inm-visit${isCall ? ' inm-call' : ''}`} ref={sectionRef} aria-labelledby={`${action}-title`}>
      <div className="inm-visit-head">
        <span className="inm-kicker">{t.kicker}</span>
        <h2 id={`${action}-title`}>{!user ? t.title : step === 'confirmed' ? t.confirmedTitle : step === 'received' ? t.receivedTitle : step === 'verify' ? t.verifyTitle : t.title}</h2>
        {(!user || step === 'form' || step === 'verify' || step === 'booking') && (
          <ol className="inm-steps" aria-label={t.title}>
            {t.steps.map((s, i) => (
              <li key={s} className={i === stepIndex ? 'on' : i < stepIndex ? 'done' : ''} aria-current={i === stepIndex ? 'step' : undefined}>
                <span>{i < stepIndex ? <Icon name="check" size={14} /> : i + 1}</span>{s}
              </li>
            ))}
          </ol>
        )}
      </div>

      {authLoading && <p className="inm-intro" role="status">{t.checking}</p>}

      {!authLoading && !user && (
        <div className="inm-form inm-gate">
          <h3>{t.gateTitle}</h3>
          <p className="inm-intro">{t.gateIntro}</p>
          <div className="inm-actions">
            <span className="inm-hint">{t.gateWith}</span>
            <a className="btn btn-md btn-outline" href={oauthHref('google', visitPath(property.slug, undefined, action))} onClick={startAccount('google')} aria-disabled={leaving || undefined}>Google</a>
            <a className="btn btn-md btn-outline" href={oauthHref('microsoft', visitPath(property.slug, undefined, action))} onClick={startAccount('microsoft')} aria-disabled={leaving || undefined}>Microsoft</a>
          </div>
          <p className="inm-hint">{t.gateOr}</p>
          <div className="inm-actions">
            <Link className="btn btn-md btn-blue" to={`/registro?redirect=${encodeURIComponent(visitPath(property.slug, undefined, action))}`} onClick={startAccount('registro')} aria-disabled={leaving || undefined}>{t.gateCreate}</Link>
            <Link className="btn btn-md btn-outline" to={`/auth?redirect=${encodeURIComponent(visitPath(property.slug, undefined, action))}`} onClick={startAccount('auth')} aria-disabled={leaving || undefined}>{t.gateLogin}</Link>
          </div>
          <p className="inm-fine">{t.gateNote}</p>
        </div>
      )}

      {user && !resumed && !authLoading && step === 'form' && <p className="inm-intro" role="status">{t.checking}</p>}

      {user && resumed && step === 'form' && isCall && (
        <form className="inm-form" onSubmit={onSubmit} noValidate>
          <p className="inm-intro">{t.intro}</p>
          {serverError && <div className="inm-alert" role="alert">{serverError}</div>}

          <fieldset className="inm-group">
            <legend>{t.contact}</legend>
            <Field id="f-fullName" label={t.fullName} error={e('fullName')}>
              <input id="f-fullName" name="fullName" type="text" autoComplete="name" value={form.fullName} onChange={set('fullName')} maxLength={120}
                aria-invalid={!!errors.fullName} aria-describedby={errors.fullName ? 'f-fullName-err' : undefined} />
            </Field>
            <Field id="f-account" label={t.account} hint={t.accountHint}>
              <input id="f-account" name="account" type="email" value={user?.email || ''} readOnly autoComplete="email" />
            </Field>
            <Field id="f-phone" label={t.phone} error={e('phone')} hint={t.phoneHint}>
              <input id="f-phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+34 600 000 000" value={form.phone} onChange={set('phone')} maxLength={40}
                aria-invalid={!!errors.phone} aria-describedby={errors.phone ? 'f-phone-err' : undefined} required />
            </Field>
            <Field id="f-language" label={t.language}>
              <select id="f-language" name="preferredLanguage" value={form.preferredLanguage} onChange={set('preferredLanguage')}>
                {['es', 'en'].map((l) => <option key={l} value={l}>{t.languages[l]}</option>)}
              </select>
            </Field>
            <Field id="f-reason" label={<>{t.reason} <span className="inm-opt">{t.optional}</span></>} error={e('reason')} hint={t.reasonHint}>
              <textarea id="f-reason" name="reason" rows={3} maxLength={CALL_REASON_MAX} value={form.reason} onChange={set('reason')}
                aria-invalid={!!errors.reason} aria-describedby={errors.reason ? 'f-reason-err' : undefined} />
            </Field>
          </fieldset>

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

          <div className="inm-trap" aria-hidden="true">
            <label>Website<input type="text" name="website" tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} /></label>
          </div>

          <button type="submit" className="btn btn-lg btn-pink inm-submit" disabled={busy}>
            {busy ? t.submitting : t.submit} {!busy && <Icon name="arrow" size={18} />}
          </button>
        </form>
      )}

      {user && resumed && step === 'form' && !isCall && (
        <form className="inm-form" onSubmit={onSubmit} noValidate>
          <RadioGroup name="buyerType" legend={base.buyerType} options={BUYER_TYPES} labels={base.buyerTypes} value={form.buyerType}
            onChange={(v) => { clearError('buyerType'); setForm((f) => ({ ...f, buyerType: v })); }} error={e('buyerType')} />

          <p className="inm-intro">{t.intro}</p>
          {serverError && <div className="inm-alert" role="alert">{serverError}</div>}

          <fieldset className="inm-group">
            <legend>{t.contact}</legend>
            {isAgency(form) && (
              <Field id="f-agencyName" label={t.agencyName} error={e('agencyName')}>
                <input id="f-agencyName" name="agencyName" type="text" autoComplete="organization" value={form.agencyName} onChange={set('agencyName')} maxLength={120}
                  aria-invalid={!!errors.agencyName} aria-describedby={errors.agencyName ? 'f-agencyName-err' : undefined} />
              </Field>
            )}
            <Field id="f-fullName" label={t.fullName} error={e('fullName')}>
              <input id="f-fullName" name="fullName" type="text" autoComplete="name" value={form.fullName} onChange={set('fullName')} maxLength={120}
                aria-invalid={!!errors.fullName} aria-describedby={errors.fullName ? 'f-fullName-err' : undefined} />
            </Field>
            <Field id="f-account" label={t.account} hint={t.accountHint}>
              <input id="f-account" name="account" type="email" value={user?.email || ''} readOnly autoComplete="email" />
            </Field>
            <Field id="f-phone" label={t.phone} error={e('phone')}>
              <input id="f-phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} maxLength={40}
                aria-invalid={!!errors.phone} aria-describedby={errors.phone ? 'f-phone-err' : undefined} />
            </Field>
          </fieldset>

          {isAgency(form) && (
            <Field id="f-agencyMessage" label={<>{t.agencyMessage} <span className="inm-opt">{t.optional}</span></>} error={e('agencyMessage')} hint={t.agencyMessageHint}>
              <textarea id="f-agencyMessage" name="agencyMessage" rows={4} maxLength={1000} value={form.agencyMessage} onChange={set('agencyMessage')}
                aria-invalid={!!errors.agencyMessage} aria-describedby={errors.agencyMessage ? 'f-agencyMessage-err' : undefined} />
            </Field>
          )}

          {!isAgency(form) && (<>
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
          </>)}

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

      {user && step === 'verify' && verification && (
        <form className="inm-form inm-verify" onSubmit={onVerify} noValidate>
          <p className="inm-intro" id="otp-intro">{t.verifyIntro(maskEmail(verification.email))}</p>
          <p className="inm-hint">{t.verifyLate}</p>
          {codeError && <div className="inm-alert" role="alert">{codeError.message}</div>}
          {info && !codeError && <div className="inm-info" role="status">{info}</div>}

          <div className={`inm-field${codeError?.action === 'retry' ? ' has-error' : ''}`}>
            <label htmlFor="f-code">{t.codeLabel}</label>
            <input id="f-code" name="code" ref={codeRef} className="inm-otp" type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="one-time-code"
              maxLength={14} value={code} onChange={(ev) => { setCodeError(null); setCode(normalizeCode(ev.target.value)); }}
              aria-describedby="otp-intro f-code-hint" aria-invalid={codeError?.action === 'retry' ? true : undefined}
              autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="······" disabled={verifying} />
            <small id="f-code-hint" className="inm-hint">{t.codeHint(10)}</small>
          </div>

          <button type="submit" className="btn btn-lg btn-pink inm-submit" disabled={verifying || !isCodeComplete(code) || codeError?.action === 'restart'}>
            {verifying ? t.verifying : t.verifyBtn} {!verifying && <Icon name="arrow" size={18} />}
          </button>

          <div className="inm-actions inm-verify-actions">
            <button type="button" className="btn btn-md btn-outline" onClick={onResend} disabled={resending || wait > 0 || codeError?.action === 'restart'} aria-live="polite">
              {resending ? t.resending : wait > 0 ? t.resendIn(wait) : t.resend}
            </button>
            <button type="button" className="btn btn-md btn-outline" onClick={startOver}>{t.fixEmail}</button>
          </div>
          <p className="inm-fine">{t.verifyNote}</p>
        </form>
      )}

      {step === 'booking' && bookingUrl && (
        <div className="inm-booking">
          <p className="inm-intro">{t.bookingIntro}</p>
          {t.hours && <p className="inm-hours"><Icon name="calendar" size={16} /> {t.hours}</p>}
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
          {isCall && onSwitch && (
            <div className="inm-switch">
              <p className="inm-hint">{t.switchHint}</p>
              <button type="button" className="btn btn-md btn-outline" onClick={() => onSwitch('visit')}>{t.switchVisit}</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
