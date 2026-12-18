import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CONSENT_VERSION, PROPERTIES, consents, featureLabels, findProperty } from '../src/data/inmuebles.js';
import { accountName, asksMortgage, asksSavings, buildPayload, emptyForm, inmuebleDestino, oauthHref, visitPath, isCodeComplete, maskEmail, normalizeCode, secondsLeft, validateForm, verifyErrorAction } from '../src/lib/inmuebleForm.js';
import { parseAttribution } from '../src/lib/attribution.js';
import { buildListingSeo, buildPropertySeo, renderPageHtml } from '../src/lib/seoMeta.js';

const valid = () => ({
  ...emptyForm(), fullName: 'María García López', email: 'maria@example.com', phone: '+34 600 111 222',
  purchaseMode: 'hipoteca', mortgageStatus: 'preaprobada', purchaseTimeframe: '1_3m',
});

test('property data is exactly what Ledens provided (nothing invented)', () => {
  const p = findProperty('mijas-diamante-44');
  assert.equal(p.price, 365000);
  assert.equal(p.areaM2, 130);
  assert.equal(p.bedrooms, 3);
  assert.equal(p.bathrooms, 2);
  assert.deepEqual(p.features, ['elevator', 'garage', 'parking', 'storage', 'pool', 'ac', 'wardrobes']);
  assert.equal(findProperty('otro'), null);
  // Sin fotografías reales no hay imágenes de relleno.
  assert.deepEqual(p.photos, []);
  // La página no enseña el número de la calle ni ningún dato del propietario ni del piso.
  const texts = JSON.stringify([p.address, p.text]);
  assert.ok(!/\b44\b/.test(texts));
  assert.ok(!/propietari|owner|puerta|piso\s+\d|apartment\s+\d/i.test(texts));
});

test('both languages have every feature and both consent texts', () => {
  for (const lang of ['es', 'en']) {
    for (const f of PROPERTIES[0].features) assert.ok(featureLabels[lang][f], `${lang}:${f}`);
    assert.ok(consents[lang].propertyAlerts && consents[lang].renovationMarketing);
    assert.equal(PROPERTIES[0].text[lang].description.length, 3);
  }
  assert.equal(consents.es.propertyAlerts, 'Deseo recibir información sobre futuros inmuebles y oportunidades inmobiliarias de Ledens.');
  assert.equal(consents.es.renovationMarketing, 'Deseo recibir información comercial sobre servicios, novedades y promociones de reformas de Ledens.');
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

test('SEO: title, description, canonical, Open Graph and structured data; no og:image without a real photo', () => {
  const p = findProperty('mijas-diamante-44');
  const seo = buildPropertySeo(p, 'es', 'https://ledens.test');
  assert.equal(seo.canonical, 'https://ledens.test/inmuebles/mijas-diamante-44');
  assert.ok(seo.title.length <= 75 && seo.description.length <= 160);
  assert.equal(seo.image, null);
  assert.equal(seo.jsonLd.offers.price, 365000);
  assert.equal(seo.jsonLd.offers.priceCurrency, 'EUR');
  assert.equal(seo.jsonLd.about.numberOfBedrooms, 3);
  assert.equal(seo.jsonLd.image, undefined);
  const html = renderPageHtml('<html><head><title>x</title><meta name="description" content="y" /></head><body></body></html>', seo);
  assert.match(html, /<title>Vivienda reformada de 130 m² y 3 hab\. en Mijas · 365\.000 € \| Ledens<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/ledens\.test\/inmuebles\/mijas-diamante-44" \/>/);
  assert.match(html, /property="og:title"/);
  assert.match(html, /<script type="application\/ld\+json"[^>]*>\{"@context":"https:\/\/schema\.org","@type":"RealEstateListing"/);
  assert.ok(!/og:image/.test(html));
  assert.equal((html.match(/name="description"/g) || []).length, 1);
  // Con una fotografía real, sí.
  const withPhoto = buildPropertySeo({ ...p, photos: [{ src: '/inmuebles/mijas-diamante-44/1.jpg', width: 1600, height: 1200 }] }, 'en', 'https://ledens.test');
  assert.equal(withPhoto.image, 'https://ledens.test/inmuebles/mijas-diamante-44/1.jpg');
  assert.match(renderPageHtml('<head></head>', withPhoto), /og:image/);
  assert.equal(buildListingSeo('en').canonical.endsWith('/inmuebles'), true);
});

test('SEO: values are escaped (attributes and JSON-LD cannot break out)', () => {
  const p = { ...findProperty('mijas-diamante-44') };
  p.text = { ...p.text, es: { ...p.text.es, seoTitle: 'A "B" & <c>', seoDescription: '</script><script>alert(1)</script>' } };
  const html = renderPageHtml('<head><title>x</title></head>', buildPropertySeo(p, 'es', 'https://ledens.test'));
  assert.ok(!html.includes('</script><script>alert'));
  assert.ok(html.includes('A &quot;B&quot; &amp; &lt;c&gt;'));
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
