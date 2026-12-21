import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUS_IDS, MODE, SAVINGS, MORTGAGE, TIMEFRAME, WITHDRAWAL_VIAS, CONSENT_PURPOSE, statusInfo, savingsLabel, timeframeLabel,
  fmtDate, fmtTime, fmtDateTime, madridDay, dayLabel, dialNumber, telUrl, mailtoUrl, whatsappUrl, activeFilters, EMPTY_FILTERS, pct,
  consentSource, sourceLabel, originLabel,
} from '../src/components/plataforma/inmuebles/format.js';
import {
  PURCHASE_MODES, SAVINGS_RANGES, MORTGAGE_STATUSES, TIMEFRAMES, INQUIRY_STATUSES, CONSENT_PURPOSES, WITHDRAWAL_VIAS as BACK_VIAS,
} from '../../backend/src/marketing/validation.js';

// Panel «Inmuebles → Interesados» (plataforma/inmuebles/format.js): `npm test` in ledens/frontend.

test('every id the backend accepts has a label here, in the same order (backend validation is the source of truth)', () => {
  assert.deepEqual(STATUS_IDS, INQUIRY_STATUSES);
  assert.deepEqual(Object.keys(MODE), PURCHASE_MODES);
  assert.deepEqual(Object.keys(SAVINGS), SAVINGS_RANGES);
  assert.deepEqual(Object.keys(MORTGAGE), MORTGAGE_STATUSES);
  assert.deepEqual(Object.keys(TIMEFRAME), TIMEFRAMES);
  assert.deepEqual(Object.keys(CONSENT_PURPOSE), CONSENT_PURPOSES);
  assert.deepEqual(WITHDRAWAL_VIAS.map(([k]) => k), BACK_VIAS);
});

test('an id this panel does not know is shown as is, not hidden', () => {
  assert.equal(statusInfo('algo_nuevo').label, 'algo_nuevo');
  assert.equal(savingsLabel('otro'), 'otro');
  assert.equal(savingsLabel(null), null);
  assert.equal(timeframeLabel('1_3m'), '1–3 meses');
  assert.equal(timeframeLabel('1_3m', true), 'Entre 1 y 3 meses');
});

test('dates are always Madrid time, wherever the browser is', () => {
  // 2026-12-18 23:30Z = 19 Dec 00:30 in Madrid (CET, UTC+1)
  assert.equal(madridDay('2026-12-18T23:30:00Z'), '2026-12-19');
  assert.equal(fmtTime('2026-12-18T23:30:00Z'), '00:30');
  // summer time: 2026-07-01 10:00Z = 12:00 CEST
  assert.equal(fmtTime('2026-07-01T10:00:00Z'), '12:00');
  assert.match(fmtDate('2026-12-18T10:00:00Z'), /18 dic 2026/);
  assert.match(fmtDateTime('2026-12-18T10:00:00Z'), /11:00$/);
  assert.equal(fmtDate('no es una fecha'), '—');
  assert.equal(madridDay(null), null);
  assert.equal(fmtDate(null), '—');
  assert.equal(fmtDateTime(undefined), '—');
});

test('day labels: Hoy, Mañana, then the weekday and date', () => {
  assert.equal(dayLabel('2026-12-18', '2026-12-18'), 'Hoy');
  assert.equal(dayLabel('2026-12-19', '2026-12-18'), 'Mañana');
  assert.equal(dayLabel('2026-12-31', '2026-12-30'), 'Mañana');
  assert.match(dayLabel('2026-12-21', '2026-12-18'), /^Lunes, 21 de diciembre/);
});

test('contact links: tel, mailto and WhatsApp (no preset text, Spanish numbers get +34)', () => {
  assert.equal(dialNumber(' +34 600 111 222 '), '+34600111222');
  assert.equal(telUrl('600 11 12 22'), 'tel:600111222');
  assert.equal(telUrl(''), null);
  assert.equal(whatsappUrl('600 111 222'), 'https://wa.me/34600111222');
  assert.equal(whatsappUrl('+44 7700 900123'), 'https://wa.me/447700900123');
  assert.equal(whatsappUrl('12'), null);
  assert.equal(whatsappUrl(null), null);
  assert.ok(!whatsappUrl('600111222').includes('?'), 'no text is preloaded');
  assert.equal(mailtoUrl('ana@example.com'), 'mailto:ana@example.com');
  assert.equal(mailtoUrl('no-es-un-correo'), null);
  assert.equal(mailtoUrl('a b@c.d'), null);
});

test('active filter count ignores the search and empty values', () => {
  assert.equal(activeFilters(EMPTY_FILTERS), 0);
  assert.equal(activeFilters({ ...EMPTY_FILTERS, q: 'ana', estado: 'visita_confirmada', origen: 'meta' }), 2);
});

test('small formatters', () => {
  assert.equal(pct(12.5), '12,5 %');
  assert.equal(pct(null), '—');
  assert.equal(sourceLabel('(directo)'), 'Directo');
  assert.equal(sourceLabel('(desconocido)'), 'Desconocido');
  assert.equal(sourceLabel('(sin fuente)'), 'Campaña sin fuente');
  assert.equal(sourceLabel('referido:idealista.com'), 'Referido · idealista.com');
  assert.equal(sourceLabel('fotocasa'), 'Fotocasa');
  assert.equal(sourceLabel('pisos_com'), 'Pisos.com');
  assert.equal(sourceLabel('mi_portal'), 'mi_portal');
  assert.equal(originLabel({ kind: 'campaign', source: 'Habitaclia' }), 'Habitaclia');
  assert.equal(originLabel({ kind: 'referral', source: 'idealista.com' }), 'Referido · idealista.com');
  assert.equal(originLabel({ kind: 'unknown' }), 'Desconocido');
  assert.match(consentSource('admin:retirada:telefono'), /Retirada registrada por el equipo \(pedida por teléfono\)/);
  assert.match(consentSource('inmueble:mijas-diamante-44 · v1'), /Formulario del inmueble mijas-diamante-44/);
});
