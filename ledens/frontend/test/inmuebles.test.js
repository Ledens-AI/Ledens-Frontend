import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CONSENT_VERSION, consents } from '../src/data/inmuebles.js';
import { accountName, asksMortgage, asksSavings, buildPayload, emptyForm, isAgency, inmuebleDestino, oauthHref, visitPath, isCodeComplete, maskEmail, normalizeCode, secondsLeft, validateForm, verifyErrorAction } from '../src/lib/inmuebleForm.js';
import { parseAttribution } from '../src/lib/attribution.js';
import { buildListingSeo, renderPageHtml } from '../src/lib/seoMeta.js';
import { CONDITION, DOC_TYPE, TYPE, pick } from '../src/components/inmuebles/labels.js';

const valid = () => ({
  ...emptyForm(), fullName: 'María García López', email: 'maria@example.com', phone: '+34 600 111 222',
  purchaseMode: 'hipoteca', mortgageStatus: 'preaprobada', purchaseTimeframe: '1_3m',
});

test('both languages have both consent texts, with the exact wording', () => {
  for (const lang of ['es', 'en']) assert.ok(consents[lang].propertyAlerts && consents[lang].renovationMarketing);
  assert.equal(consents.es.propertyAlerts, 'Deseo recibir información sobre futuros inmuebles y oportunidades inmobiliarias de Ledens.');
  assert.equal(consents.es.renovationMarketing, 'Deseo recibir información comercial sobre servicios, novedades y promociones de reformas de Ledens.');
});

test('properties are no longer hard-coded in the bundle: the public pages read them from the API', () => {
  const data = fs.readFileSync(new URL('../src/data/inmuebles.js', import.meta.url), 'utf8');
  assert.ok(!/PROPERTIES|findProperty|mijas-diamante/.test(data));
  for (const f of ['InmueblePage', 'InmueblesPage']) {
    const src = fs.readFileSync(new URL(`../src/components/inmuebles/${f}.jsx`, import.meta.url), 'utf8');
    assert.ok(!/data\/inmuebles/.test(src), f);
    assert.match(src, /inmueblesApi/);
  }
  const api = fs.readFileSync(new URL('../src/lib/inmueblesApi.js', import.meta.url), 'utf8');
  assert.match(api, /\/api\/inmuebles\/catalogo/);
});

test('labels cover every code the API can return, in both languages', () => {
  const back = fs.readFileSync(new URL('../../backend/src/marketing/fields.js', import.meta.url), 'utf8');
  const list = (name) => [...back.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`))[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  for (const lang of ['es', 'en']) {
    for (const k of list('PROPERTY_TYPES')) assert.ok(TYPE[lang][k], `${lang} type ${k}`);
    for (const k of list('CONDITIONS')) assert.ok(CONDITION[lang][k], `${lang} condition ${k}`);
  }
  assert.equal(pick({ es: 'Hola', en: '' }, 'en'), 'Hola');
  assert.equal(pick(null, 'es'), '');
  assert.ok(DOC_TYPE.es.floor_plan && DOC_TYPE.en.floor_plan);
});

test('the consent text version matches the one the backend accepts', () => {
  const backend = fs.readFileSync(new URL('../../backend/src/marketing/validation.js', import.meta.url), 'utf8');
  const accepted = backend.match(/CONSENT_VERSIONS = \[([^\]]*)\]/)[1];
  assert.ok(accepted.includes(`'${CONSENT_VERSION}'`), `backend does not list ${CONSENT_VERSION}`);
});

test('form: required fields, name/email/phone shapes', () => {
  assert.deepEqual(validateForm(valid()), {});
  assert.equal(validateForm({ ...valid(), fullName: 'Madonna' }).fullName, 'name');
  assert.equal(validateForm({ ...valid(), fullName: '' }).fullName, 'required');
  assert.equal(validateForm({ ...valid(), email: 'x@y' }).email, undefined); // el correo es el de la cuenta, no un campo
  assert.equal(validateForm({ ...valid(), phone: '12345' }).phone, 'phone');
  assert.equal(validateForm({ ...valid(), phone: '0044 7700 900123' }).phone, undefined);
  assert.equal(validateForm({ ...valid(), purchaseTimeframe: '' }).purchaseTimeframe, 'required');
  assert.equal(validateForm({ ...valid(), purchaseMode: '' }).purchaseMode, 'required');
});

test('form: savings and mortgage questions only when they apply; savings optional', () => {
  assert.equal(asksSavings('contado'), false);
  assert.equal(asksSavings('hipoteca'), true);
  assert.equal(asksSavings('condicionada_venta'), true);
  assert.equal(asksMortgage('hipoteca'), true);
  assert.equal(asksMortgage('valorando'), false);
  // Con hipoteca, el estado de la financiación es obligatorio; los ahorros no.
  assert.equal(validateForm({ ...valid(), mortgageStatus: '' }).mortgageStatus, 'required');
  assert.equal(validateForm({ ...valid(), savingsRange: '' }).savingsRange, undefined);
  // Sin hipoteca no se exige ni se envía.
  const cash = { ...valid(), purchaseMode: 'contado', mortgageStatus: 'preaprobada', savingsRange: '75k_100k' };
  assert.deepEqual(validateForm(cash), {});
  const payload = buildPayload(cash, { lang: 'es', consentVersion: CONSENT_VERSION });
  assert.equal(payload.mortgageStatus, undefined);
  assert.equal(payload.savingsRange, undefined);
});

test('form: a particular is the default; an agency gives its name and an optional message instead of the purchase answers', () => {
  assert.equal(emptyForm().buyerType, 'particular');
  assert.equal(isAgency(emptyForm()), false);
  assert.equal(validateForm({ ...valid(), buyerType: '' }).buyerType, 'required');
  // Particular: la precualificación sigue siendo obligatoria y no envía nada de la inmobiliaria.
  assert.equal(validateForm({ ...valid(), purchaseMode: '' }).purchaseMode, 'required');
  const part = buildPayload({ ...valid(), agencyName: 'Costa Casas', agencyMessage: 'hola' }, { lang: 'es', consentVersion: CONSENT_VERSION });
  assert.deepEqual([part.buyerType, part.agencyName, part.agencyMessage], ['particular', undefined, undefined]);
  // Inmobiliaria: el nombre es obligatorio y no se piden modalidad, ahorros, hipoteca ni plazo.
  const ag = { ...valid(), buyerType: 'inmobiliaria', agencyName: '', purchaseMode: '', purchaseTimeframe: '' };
  assert.deepEqual(validateForm(ag), { agencyName: 'required' });
  assert.equal(validateForm({ ...ag, agencyName: 'X' }).agencyName, 'agency');
  assert.equal(validateForm({ ...ag, agencyName: 'Costa Casas', agencyMessage: 'a'.repeat(1001) }).agencyMessage, 'message');
  assert.deepEqual(validateForm({ ...ag, agencyName: 'Costa Casas', agencyMessage: 'a'.repeat(1000) }), {});
  // El nombre de contacto y el teléfono siguen exigiéndose.
  assert.equal(validateForm({ ...ag, agencyName: 'Costa Casas', phone: '' }).phone, 'required');
  const p = buildPayload({ ...ag, agencyName: '  Costa   Casas ', agencyMessage: '  Tenemos un comprador  ', savingsRange: 'gt_150k', mortgageStatus: 'preaprobada', purchaseMode: 'hipoteca', purchaseTimeframe: '1_3m' },
    { lang: 'es', consentVersion: CONSENT_VERSION });
  assert.deepEqual([p.buyerType, p.agencyName, p.agencyMessage], ['inmobiliaria', 'Costa Casas', 'Tenemos un comprador']);
  assert.deepEqual([p.purchaseMode, p.savingsRange, p.mortgageStatus, p.purchaseTimeframe], [undefined, undefined, undefined, undefined]);
  assert.equal(buildPayload({ ...ag, agencyName: 'Costa Casas', agencyMessage: '   ' }, { lang: 'es', consentVersion: CONSENT_VERSION }).agencyMessage, undefined);
});

test('form: consent boxes start unticked and are never required', () => {
  const f = emptyForm();
  assert.equal(f.propertyAlerts, false);
  assert.equal(f.renovationMarketing, false);
  assert.deepEqual(validateForm(valid()), {}); // sin marcar ninguna casilla sigue siendo válido
  const p = buildPayload({ ...valid(), propertyAlerts: true }, { lang: 'en', consentVersion: CONSENT_VERSION });
  assert.deepEqual(p.consents, { propertyAlerts: true, renovationMarketing: false });
  assert.equal(p.consentVersion, CONSENT_VERSION);
  assert.equal(p.lang, 'en');
});

test('email verification: masked destination, six-digit code input, countdown and error actions', () => {
  assert.equal(maskEmail('maria@gmail.com'), 'm•••@gmail.com');
  assert.equal(maskEmail('  Ana.Gil@ledens.es '), 'A•••@ledens.es');
  assert.equal(maskEmail('sin-arroba'), '');
  assert.ok(!maskEmail('maria@gmail.com').includes('aria'));
  assert.equal(normalizeCode('123 456'), '123456');
  assert.equal(normalizeCode('12-34-56-78'), '123456');
  assert.equal(normalizeCode('abc12'), '12');
  assert.equal(isCodeComplete('123456'), true);
  assert.equal(isCodeComplete('12345'), false);
  assert.equal(isCodeComplete('12345a'), false);
  assert.equal(secondsLeft(10_000, 4_500), 6);
  assert.equal(secondsLeft(10_000, 20_000), 0);
  assert.equal(verifyErrorAction('code_invalid'), 'retry');
  assert.equal(verifyErrorAction('code_expired'), 'resend');
  assert.equal(verifyErrorAction('too_many_attempts'), 'resend');
  assert.equal(verifyErrorAction('verification_expired'), 'restart');
  assert.equal(verifyErrorAction('desconocido'), 'retry');
});

test('attribution: UTM + entry path + referrer, nothing else from the query', () => {
  const a = parseAttribution({
    href: 'https://app.test/inmuebles/mijas-diamante-44?utm_source=idealista&utm_medium=portal&utm_campaign=mijas_diamante_44&utm_content=foto1&email=a@b.com&gclid=xyz',
    referrer: 'https://www.idealista.com/inmueble/123/?q=1#x', ownOrigin: 'https://app.test', now: new Date('2026-12-18T10:00:00Z'),
  });
  assert.deepEqual(a, {
    utm_source: 'idealista', utm_medium: 'portal', utm_campaign: 'mijas_diamante_44', utm_content: 'foto1',
    entryUrl: '/inmuebles/mijas-diamante-44?utm_source=idealista&utm_medium=portal&utm_campaign=mijas_diamante_44&utm_content=foto1',
    referrer: 'https://www.idealista.com/inmueble/123/', capturedAt: '2026-12-18T10:00:00.000Z',
  });
  // Visita directa, o desde la propia web: sin referrer.
  assert.equal(parseAttribution({ href: 'https://app.test/inmuebles/x', referrer: '', ownOrigin: 'https://app.test' }).referrer, undefined);
  assert.equal(parseAttribution({ href: 'https://app.test/', referrer: 'https://app.test/auth', ownOrigin: 'https://app.test' }).referrer, undefined);
  assert.equal(parseAttribution({ href: 'no es una url' }), null);
});

test('SEO: the listing is static; per-property metadata comes from the backend and is rendered escaped', () => {
  const l = buildListingSeo('es', 'https://ledens.test');
  assert.equal(l.canonical, 'https://ledens.test/inmuebles');
  assert.equal(buildListingSeo('en').canonical.endsWith('/inmuebles'), true);
  const seo = { title: 'A "B" & <c>', description: '</script><script>alert(1)</script>', canonical: 'https://ledens.test/inmuebles/x', locale: 'es_ES', localeAlt: 'en_GB', image: null, jsonLd: { '@context': 'https://schema.org', name: '</script>' } };
  const html = renderPageHtml('<html><head><title>x</title><meta name="description" content="y" /></head><body></body></html>', seo);
  assert.ok(!html.includes('</script><script>alert'));
  assert.ok(html.includes('A &quot;B&quot; &amp; &lt;c&gt;'));
  assert.equal((html.match(/name="description"/g) || []).length, 1);
  assert.ok(!/og:image/.test(html), 'sin fotografía real no hay og:image');
  assert.match(html, /<link rel="canonical" href="https:\/\/ledens\.test\/inmuebles\/x" \/>/);
  assert.match(renderPageHtml('<head></head>', { ...seo, image: 'https://ledens.test/api/inmuebles/media/1/full' }), /og:image/);
});

test('account gate: the form starts from the account name, the email is never sent, and OAuth returns to the visit', () => {
  assert.equal(accountName({ name: 'Ana Belén Ortega', email: 'ana@example.com' }), 'Ana Belén Ortega');
  assert.equal(accountName({ name: 'ana@example.com', email: 'ana@example.com' }), ''); // cuentas sin nombre guardan el correo como nombre
  assert.equal(accountName(null), '');
  assert.equal(emptyForm({ name: 'Ana Belén Ortega', email: 'a@b.es' }).fullName, 'Ana Belén Ortega');
  assert.equal('email' in emptyForm(), false);
  assert.equal('email' in buildPayload(valid(), { lang: 'es', consentVersion: CONSENT_VERSION }), false);
  assert.equal(visitPath('mijas-diamante-44'), '/inmuebles/mijas-diamante-44#visita');
  assert.equal(inmuebleDestino('/inmuebles/mijas-diamante-44#visita'), 'inmueble.mijas-diamante-44');
  assert.equal(oauthHref('google', '/inmuebles/mijas-diamante-44#visita'), '/api/auth/google?destino=inmueble.mijas-diamante-44');
  assert.equal(oauthHref('microsoft', '/plataforma'), '/api/auth/microsoft');
  assert.equal(inmuebleDestino('/inmuebles/../x'), null);
  assert.equal(inmuebleDestino('//evil.com/inmuebles/a'), null);
});
