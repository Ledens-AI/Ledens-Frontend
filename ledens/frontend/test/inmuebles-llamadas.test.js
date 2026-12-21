import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CALL_REASON_MAX, buildCallPayload, emptyCallForm, inmuebleDestino, isInternationalPhone, oauthHref, parseVisitRedirect, redirectAction, validateCallForm, visitPath,
} from '../src/lib/inmuebleForm.js';
import { APPT_KIND, CALL_FILTERS, CALL_OUTCOME_ACTIONS, CALL_STATE, FILTER_KEYS, apptKindInfo, callStateInfo } from '../src/components/plataforma/inmuebles/format.js';
import { TXT as FICHA } from '../src/components/inmuebles/ficha/texts.js';

const read = (p) => fs.readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const TOKEN = 'A'.repeat(43);

test('the chosen action (visit or call) travels in the fragment of the return route, never personal data', () => {
  assert.equal(visitPath('mijas-diamante-44'), '/inmuebles/mijas-diamante-44#visita');
  assert.equal(visitPath('mijas-diamante-44', null, 'llamada'), '/inmuebles/mijas-diamante-44#llamada');
  assert.equal(visitPath('mijas-diamante-44', TOKEN, 'llamada'), `/inmuebles/mijas-diamante-44?atr=${TOKEN}#llamada`);
  assert.equal(visitPath('x', null, 'cualquier-cosa'), '/inmuebles/x#visita', 'an unknown action falls back to the visit');
  assert.equal(redirectAction('/inmuebles/a-b#llamada'), 'llamada');
  assert.equal(redirectAction('/inmuebles/a-b#visita'), 'visita');
  assert.equal(redirectAction('/inmuebles/a-b'), 'visita');
  assert.equal(redirectAction('/plataforma'), null);
  assert.equal(redirectAction('https://evil.example/inmuebles/a-b#llamada'), null);
});

test('parseVisitRedirect keeps its shape for the visit and accepts the call route', () => {
  assert.deepEqual(parseVisitRedirect(`/inmuebles/a-b?atr=${TOKEN}#visita`), { slug: 'a-b', token: TOKEN });
  assert.deepEqual(parseVisitRedirect(`/inmuebles/a-b?atr=${TOKEN}#llamada`), { slug: 'a-b', token: TOKEN });
  assert.equal(parseVisitRedirect('/inmuebles/a-b#otra'), null);
});

test('OAuth: the destination carries the slug, the action and the attribution identifier, never a URL', () => {
  assert.equal(inmuebleDestino('/inmuebles/a-b#visita'), 'inmueble.a-b');
  assert.equal(inmuebleDestino('/inmuebles/a-b#llamada'), 'inmueble.a-b.llamada');
  assert.equal(oauthHref('google', '/inmuebles/a-b#llamada'), '/api/auth/google?destino=inmueble.a-b.llamada');
  assert.equal(oauthHref('microsoft', `/inmuebles/a-b?atr=${TOKEN}#llamada`), `/api/auth/microsoft?destino=inmueble.a-b.llamada&atr=${TOKEN}`);
  assert.equal(oauthHref('google', '/inmuebles/a-b#visita'), '/api/auth/google?destino=inmueble.a-b');
  assert.equal(oauthHref('google', '/plataforma'), '/api/auth/google');
});

test('international phone: the prefix is mandatory', () => {
  for (const ok of ['+34 611 222 333', '+34611222333', '0034 611 222 333', '+44 7700 900123', '+1 (415) 555-0100']) assert.equal(isInternationalPhone(ok), true, ok);
  for (const bad of ['611 222 333', '611222333', '+34', '+34 12', '+34 611 abc', '', '   ', '0034 0611', '+1234567890123456']) assert.equal(isInternationalPhone(bad), false, bad);
});

test('call form: name, phone with prefix and language; the reason is optional and bounded', () => {
  const form = { ...emptyCallForm({ name: 'María García', email: 'maria@example.com' }, 'es'), phone: '+34 611 222 333' };
  assert.equal(form.fullName, 'María García');
  assert.deepEqual(validateCallForm(form), {});
  assert.equal(validateCallForm({ ...form, phone: '' }).phone, 'required');
  assert.equal(validateCallForm({ ...form, phone: '611 222 333' }).phone, 'prefix', 'a national number asks for the prefix');
  assert.equal(validateCallForm({ ...form, phone: '+34 abc' }).phone, 'phone');
  assert.equal(validateCallForm({ ...form, fullName: 'María' }).fullName, 'name');
  assert.equal(validateCallForm({ ...form, fullName: '' }).fullName, 'required');
  assert.equal(validateCallForm({ ...form, reason: 'x'.repeat(CALL_REASON_MAX) }).reason, undefined);
  assert.equal(validateCallForm({ ...form, reason: 'x'.repeat(CALL_REASON_MAX + 1) }).reason, 'reason');
  assert.equal(validateCallForm({ ...form, preferredLanguage: 'fr' }).preferredLanguage, 'required');
});

test('the call form starts with the language of the page and with every commercial consent unchecked', () => {
  assert.equal(emptyCallForm(null, 'en').preferredLanguage, 'en');
  assert.equal(emptyCallForm(null, 'es').preferredLanguage, 'es');
  assert.equal(emptyCallForm(null, 'de').preferredLanguage, 'es');
  const f = emptyCallForm(null);
  assert.equal(f.propertyAlerts, false);
  assert.equal(f.renovationMarketing, false);
});

test('the call request carries no economic data and no email (the account email is the server\'s)', () => {
  const f = { ...emptyCallForm({ name: 'María García' }, 'es'), phone: ' +34 611 222 333 ', reason: ' Quiero preguntar por la comunidad ', savingsRange: 'gt_150k', purchaseMode: 'contado', email: 'otro@example.com' };
  const p = buildCallPayload(f, { consentVersion: 'v1', attribution: { utm_source: 'fotocasa' }, attributionToken: TOKEN });
  assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(p))).sort(), ['attribution', 'attributionToken', 'consentVersion', 'consents', 'fullName', 'phone', 'preferredLanguage', 'reason'].sort());
  assert.equal(p.phone, '+34 611 222 333');
  assert.equal(p.reason, 'Quiero preguntar por la comunidad');
  assert.deepEqual(p.consents, { propertyAlerts: false, renovationMarketing: false });
  assert.equal(p.email, undefined);
  assert.equal(JSON.stringify(p).includes('gt_150k'), false);
  assert.equal(buildCallPayload({ ...f, reason: '  ' }, { consentVersion: 'v1' }).reason, undefined);
  assert.deepEqual(buildCallPayload({ ...f, propertyAlerts: true }, { consentVersion: 'v1' }).consents, { propertyAlerts: true, renovationMarketing: false });
});

test('the flow shows two clearly different actions and keeps the visit as the primary one', () => {
  assert.equal(FICHA.es.book, 'Concertar visita');
  assert.equal(FICHA.es.callBook, 'Reservar llamada telefónica');
  assert.equal(FICHA.en.book, 'Book a viewing');
  assert.equal(FICHA.en.callBook, 'Book a phone call');
  assert.equal(FICHA.es.callFree(15), 'Llamada de 15 minutos, gratuita y sin compromiso.');
  assert.match(FICHA.en.callFree(15), /15-minute call, free and with no obligation/);
  for (const k of ['callBook', 'callShort', 'callTitle', 'callFree', 'callNoReserve']) assert.ok(FICHA.es[k] && FICHA.en[k], `${k} in both languages`);
  const parts = read('components/inmuebles/ficha/FichaParts.jsx');
  assert.match(parts, /btn btn-accent btn-block" onClick=\{onBook\}/, 'the visit stays the primary (accent) button');
  assert.match(parts, /btn btn-outline btn-block fch-call-btn" onClick=\{onCall\}/, 'the call is the secondary (outline) button');
  assert.match(parts, /\{onCall && \(/, 'no call option without configuration');
});

test('the property view offers the call only when the API says it is enabled, and keeps both hashes', () => {
  const view = read('components/inmuebles/PropertyView.jsx');
  assert.match(view, /p\.call\?\.enabled === true/);
  assert.match(view, /#llamada/);
  assert.match(view, /#visita/);
  assert.match(view, /onCall=\{callOn \? openCall : null\}/);
  const flow = read('components/inmuebles/VisitFlow.jsx');
  for (const lang of ['es', 'en']) assert.match(flow, new RegExp(`  ${lang}: \\{[\\s\\S]*?\\n    call: \\{`), `${lang} call texts`);
  assert.match(flow, /\/api\/inmuebles\/\$\{property\.slug\}\/llamadas/);
});

test('the call form of the buyer never asks for economic or qualification data', () => {
  const flow = read('components/inmuebles/VisitFlow.jsx');
  const start = flow.indexOf("step === 'form' && isCall");
  const end = flow.indexOf("step === 'form' && !isCall");
  assert.ok(start > 0 && end > start);
  const callForm = flow.slice(start, end);
  for (const forbidden of ['purchaseMode', 'savingsRange', 'mortgageStatus', 'purchaseTimeframe', 'buyerType', 'agencyName']) assert.equal(callForm.includes(forbidden), false, forbidden);
  assert.match(callForm, /name="phone"/);
  assert.match(callForm, /name="reason"/);
  assert.match(callForm, /type="checkbox" name="propertyAlerts" checked=\{form\.propertyAlerts\}/);
});

test('admin: call states, kinds and filters', () => {
  for (const s of ['pendiente', 'confirmada', 'realizada', 'no_atendida', 'cancelada']) assert.ok(CALL_STATE[s], s);
  assert.equal(callStateInfo('realizada').label, 'Realizada');
  assert.equal(callStateInfo('no_atendida').label, 'No atendida');
  assert.equal(callStateInfo('algo-nuevo').label, 'algo-nuevo', 'an unknown state is shown as is');
  assert.notEqual(APPT_KIND.phone_call.icon, APPT_KIND.property_viewing.icon);
  assert.notEqual(APPT_KIND.phone_call.band, APPT_KIND.property_viewing.band);
  assert.equal(apptKindInfo('phone_call').short, 'Llamada');
  assert.equal(apptKindInfo('property_viewing').short, 'Visita');
  assert.deepEqual(CALL_OUTCOME_ACTIONS.map(([id]) => id), ['done', 'no_answer', 'cancelled']);
  assert.ok(FILTER_KEYS.includes('llamada'));
  assert.deepEqual(CALL_FILTERS.map(([v]) => v), ['con', 'sin', 'pendiente', 'proxima', 'realizada', 'no_atendida']);
});

test('admin: property form has the independent call settings', () => {
  const schema = read('components/plataforma/inmuebles/schema.js');
  for (const k of ['callEnabled', 'callBookingUrl', 'callEventId', 'callDurationMinutes']) assert.ok(schema.includes(`'${k}'`), k);
  const sec = read('components/plataforma/inmuebles/Secciones.jsx');
  assert.match(sec, /k="callEnabled"/);
  assert.match(sec, /k="callEventId"/);
  assert.match(sec, /k="bookingEnabled"/, 'visits keep their own switch');
});
