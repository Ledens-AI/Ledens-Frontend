import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { createInmueblesRouter } from '../src/routes/inmuebles.js';
import { InmueblesService } from '../src/marketing/service.js';
import { PropertiesService } from '../src/marketing/properties.js';
import { PropertyAssetsService, isAllowedLink } from '../src/marketing/assets.js';
import { createInmueblesStorage } from '../src/marketing/storage.js';
import { evaluate } from '../src/marketing/readiness.js';
import { normalizeField, slugify } from '../src/marketing/fields.js';
import { sniffImage } from '../src/marketing/images.js';

// Gestión de inmuebles desde el panel sobre PGlite (migraciones 060–065): migración del
// inmueble existente, permisos, persistencia, flujo de publicación, separación público /
// privado, subida y procesado de archivos, SEO dinámico y bloqueo de concurrencia.
const ORIGIN = 'https://panel.test';
const ENV = { CAL_BOOKING_URL: 'https://cal.com/ledens/visita', CAL_WEBHOOK_SECRET: 'whsec_x', PUBLIC_APP_URL: 'https://www.ledens.test' };
const admin = { id: '00000000-0000-4000-8000-000000000001', name: 'Admin Test', role: 'admin' };
const EXISTING = 'mijas-diamante-44';
let db, pool, server, base, tmp, store, shell;
let existing; // estado del inmueble existente antes de la 064
const q = async (sql, params) => (await db.query(sql, params)).rows;

const adminFetch = (method, p, body, { headers = {}, raw } = {}) => fetch(`${base}/api/inmuebles${p}`, {
  method,
  headers: { 'x-test-admin': '1', origin: ORIGIN, ...(raw ? { 'content-type': 'application/octet-stream' } : body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
});
const A = async (method, p, body, opts) => { const r = await adminFetch(method, p, body, opts); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const pub = async (p) => { const r = await fetch(`${base}/api/inmuebles${p}`); return { status: r.status, body: await r.json().catch(() => ({})), res: r }; };

const photo = (w, h, bg, { exif = true } = {}) => {
  let img = sharp({ create: { width: w, height: h, channels: 3, background: bg } }).jpeg();
  if (exif) img = img.withExif({ IFD0: { Copyright: 'FOTOGRAFO-SECRETO' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '36/1 30/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '4/1 38/1 0/1' } });
  return img.toBuffer();
};
async function pdf(extra = '') {
  const d = await PDFDocument.create(); d.addPage([200, 200]);
  const bytes = Buffer.from(await d.save());
  return extra ? Buffer.concat([bytes.subarray(0, bytes.length - 6), Buffer.from(`\n% ${extra}\n`), bytes.subarray(bytes.length - 6)]) : bytes;
}
const upload = (id, buf, name = 'foto.jpg', room) => A('POST', `/admin/propiedades/${id}/fotos`, undefined, { raw: buf, headers: { 'x-archivo-nombre': encodeURIComponent(name), ...(room ? { 'x-foto-habitacion': room } : {}) } });
const uploadDoc = (id, buf, meta, name = 'doc.pdf') => A('POST', `/admin/propiedades/${id}/documentos`, undefined, { raw: buf, headers: { 'x-documento': encodeURIComponent(JSON.stringify(meta)), 'x-archivo-nombre': encodeURIComponent(name) } });

async function newDraft(fields = {}) {
  const r = await A('POST', '/admin/propiedades', { fields });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
const save = (d, fields, extra = {}) => A('PATCH', `/admin/propiedades/${d.property.id}`, { version: d.property.version, fields, ...extra });

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    INSERT INTO users(id) VALUES ('${admin.id}');
    -- Como en producción (004_roles_and_audit.sql): target_id solo admite usuarios.
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, actor_id uuid REFERENCES users(id) ON DELETE SET NULL, actor_label text, action text,
      target_id uuid REFERENCES users(id) ON DELETE SET NULL, target_label text, detail text);
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.transaction_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key text NOT NULL UNIQUE, event_type text NOT NULL, status text NOT NULL,
      reason text, document_id uuid, payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz, lease_token uuid,
      lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), last_error text);`);
  const mig = (n) => fs.readFile(new URL(`../src/db/migrations/${n}`, import.meta.url), 'utf8');
  await db.exec(await mig('060_marketing_inmuebles.sql'));
  await db.exec(await mig('061_marketing_panel_interesados.sql'));
  await db.exec(await mig('062_marketing_verificacion_email.sql'));

  // Actividad real sobre el inmueble existente ANTES de la migración 064 (se inserta directamente:
  // el alta pública pasa ahora por la verificación del correo, que no es lo que se prueba aquí).
  const propId = (await q('SELECT id FROM marketing.properties WHERE slug = $1', [EXISTING]))[0].id;
  const contactId = (await q(`INSERT INTO marketing.contacts (full_name, email, phone, language) VALUES ('María García López', 'maria@example.com', '+34 600 111 222', 'es') RETURNING id`))[0].id;
  const inqId = (await q(`INSERT INTO marketing.property_inquiries (property_id, contact_id, status, access_token_hash, identity_verified_at) VALUES ($1, $2, 'pendiente_de_visita', 'hash-existing', now()) RETURNING id`, [propId, contactId]))[0].id;
  await db.query(`INSERT INTO marketing.buyer_qualifications (inquiry_id, purchase_mode, savings_range, mortgage_status, purchase_timeframe) VALUES ($1, 'hipoteca', '75k_100k', 'preaprobada', '1_3m')`, [inqId]);
  for (const [purpose, status] of [['property_alerts', 'granted'], ['renovation_marketing', 'not_granted']]) {
    await db.query(`INSERT INTO marketing.consents (contact_id, inquiry_id, purpose, status, text_version, language, source) VALUES ($1, $2, $3, $4, 'inmuebles-2026-12-18', 'es', 'inmueble:mijas-diamante-44')`, [contactId, inqId, purpose, status]);
  }
  const inq = (await q('SELECT id, contact_id, property_id FROM marketing.property_inquiries'))[0];
  await db.query(`INSERT INTO marketing.appointments (inquiry_id, contact_id, property_id, provider_booking_uid, starts_at, ends_at, status) VALUES ($1, $2, $3, 'bk-existing', '2027-01-20T17:00:00Z', '2027-01-20T17:30:00Z', 'confirmed')`, [inq.id, inq.contact_id, inq.property_id]);
  await db.query(`UPDATE marketing.properties SET booking_url = 'https://cal.com/ledens/visita-diamante-44' WHERE slug = $1`, [EXISTING]);
  existing = {
    prop: (await q('SELECT * FROM marketing.properties WHERE slug = $1', [EXISTING]))[0],
    counts: { inq: (await q('SELECT count(*)::int n FROM marketing.property_inquiries'))[0].n, consents: (await q('SELECT count(*)::int n FROM marketing.consents'))[0].n,
      appts: (await q('SELECT count(*)::int n FROM marketing.appointments'))[0].n, contacts: (await q('SELECT count(*)::int n FROM marketing.contacts'))[0].n },
  };
  await db.exec(await mig('064_marketing_gestion_inmuebles.sql'));
  await db.exec(await mig('065_marketing_ficha_contenido.sql'));
  await db.exec(await mig('067_marketing_tipo_interesado.sql'));
  await db.exec(await mig('068_marketing_atribucion.sql'));

  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'inmuebles-'));
  store = createInmueblesStorage({ INMUEBLES_DIR: tmp });
  shell = '<!doctype html><html><head><title>Ledens</title><meta name="description" content="base"></head><body><div id="root"></div></body></html>';
  const svc = new InmueblesService(pool, { env: ENV });
  const props = new PropertiesService(pool, { env: ENV });
  const assets = new PropertyAssetsService(pool, { storage: store, env: ENV });
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  const authenticate = (req, res, next) => {
    if (req.get('x-test-admin') !== '1') return res.status(req.get('x-test-role') ? 403 : 401).json({ error: 'no' });
    req.user = admin; next();
  };
  app.use('/api/inmuebles', createInmueblesRouter({ service: svc, properties: props, assets, authenticate, consultLimiter: (_q, _r, n) => n(), origin: ORIGIN, env: ENV, fetchShell: async () => shell }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await db?.close(); await fs.rm(tmp, { recursive: true, force: true }); });

// Lo único aleatorio de las respuestas públicas son los UUID (fotos y documentos) y las marcas de
// tiempo: por azar pueden contener «777», «999» o «29610». Se quitan enteros, y solo con su forma
// exacta, antes de buscar valores privados.
const withoutRandom = (text) => text
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '«uuid»')
  .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z\b/g, '«fecha»');

// ── Migración del inmueble existente ─────────────────────────────────────────
test('migration 064: the existing property keeps its id, slug, price, status, booking link and every contact, consent and visit', async () => {
  const now = (await q('SELECT * FROM marketing.properties WHERE slug = $1', [EXISTING]))[0];
  for (const col of ['id', 'slug', 'status', 'booking_url', 'created_at', 'title', 'locality']) assert.deepEqual(now[col], existing.prop[col], col);
  assert.equal(Number(now.price_eur), 365000);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.properties'))[0].n, 1, 'no se recrea el registro');
  assert.deepEqual({
    inq: (await q('SELECT count(*)::int n FROM marketing.property_inquiries'))[0].n, consents: (await q('SELECT count(*)::int n FROM marketing.consents'))[0].n,
    appts: (await q('SELECT count(*)::int n FROM marketing.appointments'))[0].n, contacts: (await q('SELECT count(*)::int n FROM marketing.contacts'))[0].n,
  }, existing.counts);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.appointments WHERE property_id = $1', [existing.prop.id]))[0].n, 1);
  // Lo que constaba se traslada; lo que no, queda sin completar.
  assert.equal(now.title_es, 'Vivienda recién reformada de 130 m² en Mijas');
  assert.match(now.description_en, /^Newly renovated 130 m²/);
  assert.equal(Number(now.declared_area_m2), 130);
  assert.equal(now.built_area_m2, null, 'los 130 m² no se atribuyen a construida');
  assert.equal(now.usable_area_m2, null, 'ni a útil');
  assert.equal(now.bedrooms, 3); assert.equal(now.bathrooms, 2);
  for (const col of ['property_type', 'energy_status', 'energy_rating', 'ibi_annual_eur', 'community_fee_monthly_eur', 'floor_level', 'year_built', 'latitude', 'contact_phone']) assert.equal(now[col], null, col);
  assert.equal(now.location_precision, 'street', 'se conserva el nivel de detalle que ya mostraba la web');
  assert.deepEqual((await q('SELECT feature_key FROM marketing.property_features WHERE property_id = $1 ORDER BY sort_order', [existing.prop.id])).map((r) => r.feature_key),
    ['elevator', 'garage', 'parking', 'storage', 'pool', 'air_conditioning', 'wardrobes']);
  assert.equal(now.reference, 'INM-0001');
  // Es idempotente: volver a aplicarla no pisa ediciones posteriores.
  await db.query(`UPDATE marketing.properties SET title_es = 'Editado a mano' WHERE slug = $1`, [EXISTING]);
  await db.exec(await fs.readFile(new URL('../src/db/migrations/064_marketing_gestion_inmuebles.sql', import.meta.url), 'utf8'));
  assert.equal((await q('SELECT title_es FROM marketing.properties WHERE slug = $1', [EXISTING]))[0].title_es, 'Editado a mano');
  await db.query(`UPDATE marketing.properties SET title_es = 'Vivienda recién reformada de 130 m² en Mijas' WHERE slug = $1`, [EXISTING]);
});

test('the existing property is served by the dynamic public API exactly as before, without private data', async () => {
  const list = await pub('/catalogo');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.propiedades.map((p) => p.slug), [EXISTING]);
  const r = await pub(`/catalogo/${EXISTING}`);
  const p = r.body.property;
  assert.equal(p.price, 365000); assert.equal(p.areaM2, 130); assert.equal(p.builtAreaM2, null); assert.equal(p.bedrooms, 3);
  assert.equal(p.location.label, 'Calle Diamante, Mijas (Málaga)');
  assert.equal(p.location.streetNumber, undefined, 'el número no es público en nivel «calle»');
  assert.deepEqual(p.description.es.length, 3);
  assert.equal(p.energy, null); assert.equal(p.expenses, null); assert.deepEqual(p.photos, []);
  assert.equal(p.seo.es.image, null);
  // La reserva sigue funcionando: estado y consulta por el slug de siempre.
  assert.equal((await pub(`/${EXISTING}/estado`)).body.bookingEnabled, true);
});

// ── Permisos y origen ────────────────────────────────────────────────────────
test('security: every admin endpoint refuses anonymous users, other roles and writes without our origin', async () => {
  const d = await newDraft({ titleEs: 'Para permisos' });
  const id = d.property.id;
  const endpoints = [
    ['GET', '/admin/propiedades'], ['POST', '/admin/propiedades'], ['GET', `/admin/propiedades/${id}`], ['PATCH', `/admin/propiedades/${id}`], ['DELETE', `/admin/propiedades/${id}`],
    ['POST', `/admin/propiedades/${id}/estado`], ['GET', `/admin/propiedades/${id}/vista-previa`], ['GET', `/admin/propiedades/${id}/privado`], ['PUT', `/admin/propiedades/${id}/privado`],
    ['POST', `/admin/propiedades/${id}/fotos`], ['PUT', `/admin/propiedades/${id}/fotos/orden`], ['POST', `/admin/propiedades/${id}/documentos`], ['POST', `/admin/propiedades/${id}/documentos/enlace`],
    ['GET', '/admin/caracteristicas'], ['POST', '/admin/caracteristicas'], ['GET', '/admin/visitas'], ['GET', '/admin/consultas'],
    ['GET', `/admin/fotos/${id}/full`], ['GET', `/admin/documentos/${id}/archivo`], ['DELETE', `/admin/fotos/${id}`], ['DELETE', `/admin/documentos/${id}`],
  ];
  for (const [method, p] of endpoints) {
    const anon = await fetch(`${base}/api/inmuebles${p}`, { method, headers: { origin: ORIGIN } });
    assert.equal(anon.status, 401, `${method} ${p} anónimo`);
    const jefe = await fetch(`${base}/api/inmuebles${p}`, { method, headers: { 'x-test-role': 'jefe', origin: ORIGIN } });
    assert.equal(jefe.status, 403, `${method} ${p} jefe`);
  }
  // Un administrador sin nuestro Origin (CSRF) no puede escribir; sí puede leer.
  const noOrigin = await fetch(`${base}/api/inmuebles/admin/propiedades`, { method: 'POST', headers: { 'x-test-admin': '1', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noOrigin.status, 403);
  const foreign = await fetch(`${base}/api/inmuebles/admin/propiedades/${id}`, { method: 'PATCH', headers: { 'x-test-admin': '1', origin: 'https://evil.test', 'content-type': 'application/json' }, body: JSON.stringify({ version: 1, fields: { titleEs: 'x' } }) });
  assert.equal(foreign.status, 403);
  assert.equal((await fetch(`${base}/api/inmuebles/admin/propiedades`, { headers: { 'x-test-admin': '1' } })).status, 200);
});

// ── Alta, edición y persistencia ─────────────────────────────────────────────
test('create: the municipality is appended to the slug only when the title does not already mention it', async () => {
  const a = await newDraft({ titleEs: 'Ático con vistas al mar en Marbella', municipality: 'Marbella' });
  assert.equal(a.property.slug, 'atico-con-vistas-al-mar-en-marbella');
  const b = await newDraft({ titleEs: 'Casa con jardín', municipality: 'Mijas' });
  assert.equal(b.property.slug, 'casa-con-jardin-mijas');
});

test('create → edit persists every section, reads unknown values as null and zero as zero', async () => {
  const d = await newDraft({ titleEs: 'Ático con vistas al mar', municipality: 'Marbella' });
  assert.equal(d.property.status, 'draft');
  assert.match(d.property.reference, /^INM-\d{4}$/);
  assert.equal(d.property.slug, 'atico-con-vistas-al-mar-marbella');
  assert.equal(d.property.internalTitle, 'Ático con vistas al mar');
  const r = await save(d, {
    operation: 'sale', propertyType: 'penthouse', price: '450000', previousPrice: 480000, titleEn: 'Penthouse with sea views', descriptionEs: 'Un ático luminoso con terraza y vistas al mar en Marbella.',
    country: 'es', region: 'Andalucía', province: 'Málaga', area: 'Nueva Andalucía', urbanization: 'Las Brisas', street: 'Calle Mar', streetNumber: '12', block: 'B', portal: '2', floor: '5', door: 'A', postalCode: '29660', latitude: 36.5, longitude: -4.9, locationPrecision: 'area',
    builtAreaM2: 140.5, usableAreaM2: 120, terraceAreaM2: 0, bedrooms: 3, bathrooms: 2, toilets: 0, floorLevel: 5, buildingFloors: 6, yearBuilt: 2005, yearRenovated: 2022, condition: 'excellent', orientation: ['S', 'SE'], exterior: true, furnished: 'partial', equippedKitchen: true, accessible: false,
    ibiAnnual: 0, communityFeeMonthly: 150, pendingAssessments: false, parkingSpaces: 2, garageIncludedInPrice: true, expensesPublic: true,
    energyStatus: 'certificate', energyRating: 'C', energyConsumption: 120.5, emissionsRating: 'D', emissionsKgCo2: 25, energyIssuedOn: '2025-03-01', energyExpiresOn: '2035-03-01', energyRegistryNumber: 'ABC-123',
    visitDurationMinutes: 45, visitScheduleEs: 'Lunes a viernes por la tarde', contactPhone: '+34 600 000 000', contactEmail: 'Ventas@Ledens.es', campaignId: 'marbella_atico',
  }, { featureKeys: ['elevator', 'sea_views', 'private_pool'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body.property;
  assert.equal(p.version, 2);
  assert.equal(p.price, 450000); assert.equal(p.country, 'ES'); assert.deepEqual(p.orientation, ['S', 'SE']);
  assert.equal(p.terraceAreaM2, 0, '0 es un dato confirmado'); assert.equal(p.ibiAnnual, 0); assert.equal(p.toilets, 0);
  assert.equal(p.wasteFeeAnnual, null, 'lo no facilitado sigue siendo desconocido'); assert.equal(p.latitude, 36.5);
  assert.equal(p.contactEmail, 'ventas@ledens.es');
  assert.deepEqual(p.featureKeys, ['elevator', 'sea_views', 'private_pool']);
  // Persistencia real: otra lectura devuelve lo mismo.
  const again = (await A('GET', `/admin/propiedades/${p.id}`)).body.property;
  assert.deepEqual(again, p);
  // Cada cambio se audita y no filtra valores.
  const log = await q(`SELECT action, detail FROM audit_log WHERE action = 'Inmueble modificado' ORDER BY id DESC LIMIT 1`);
  assert.match(log[0].detail, /Campos: .*price/);
  assert.doesNotMatch(log[0].detail, /450000|Calle Mar/);
});

test('server-side validation rejects bad values per field', async () => {
  const d = await newDraft();
  const bad = async (fields, field, code) => {
    const r = await save(d, fields);
    assert.equal(r.status, 400, JSON.stringify(fields));
    assert.equal(r.body.field, field); if (code) assert.equal(r.body.code, code);
  };
  await bad({ slug: 'Slug Con Espacios' }, 'slug', 'slug_invalid');
  await bad({ slug: 'catalogo' }, 'slug', 'slug_reserved');
  await bad({ price: -5 }, 'price');
  await bad({ price: 'mucho' }, 'price');
  await bad({ propertyType: 'castillo' }, 'propertyType');
  await bad({ bedrooms: 2.5 }, 'bedrooms');
  await bad({ energyRating: 'H' }, 'energyRating');
  await bad({ latitude: 95, longitude: 0 }, 'latitude');
  await bad({ latitude: 36 }, 'latitude', 'coordinates_incomplete');
  await bad({ energyIssuedOn: '2030-02-31' }, 'energyIssuedOn');
  await bad({ energyIssuedOn: '2025-05-01', energyExpiresOn: '2025-01-01' }, 'energyExpiresOn');
  await bad({ bookingUrl: 'http://cal.com/x' }, 'bookingUrl');
  await bad({ contactEmail: 'no-es-correo' }, 'contactEmail');
  await bad({ campaignId: 'Con Espacios' }, 'campaignId');
  await bad({ orientation: ['XX'] }, 'orientation');
  await bad({ yearBuilt: 2010, yearRenovated: 2000 }, 'yearRenovated');
  await bad({ titleEs: 'x'.repeat(201) }, 'titleEs');
  await bad({ inventado: 1 }, 'inventado');
  await bad({ ogMediaId: '00000000-0000-4000-8000-0000000000aa' }, 'ogMediaId');
  assert.equal((await A('PATCH', `/admin/propiedades/${d.property.id}`, { fields: { titleEs: 'sin versión' } })).status, 400);
  assert.throws(() => normalizeField('price', 1e12), { code: 'number_invalid' });
  assert.equal(slugify('  Ático — Nº 3 & más!  '), 'atico-n-3-mas');
});

test('concurrent edits: a stale version is refused with 409 and nothing is overwritten', async () => {
  const d = await newDraft({ titleEs: 'Concurrencia' });
  const first = await save(d, { descriptionEs: 'Primera edición de la descripción' });
  assert.equal(first.status, 200);
  const stale = await save(d, { descriptionEs: 'Edición con datos viejos' });
  assert.equal(stale.status, 409); assert.equal(stale.body.code, 'stale');
  assert.equal((await A('GET', `/admin/propiedades/${d.property.id}`)).body.property.descriptionEs, 'Primera edición de la descripción');
  const status = await A('POST', `/admin/propiedades/${d.property.id}/estado`, { to: 'archived', version: d.property.version });
  assert.equal(status.status, 409);
  // Dos referencias iguales no se permiten.
  const other = await newDraft();
  const dup = await save(other, { reference: first.body.property.reference });
  assert.equal(dup.status, 400); assert.equal(dup.body.code, 'reference_taken');
});

// ── Subida de fotografías ────────────────────────────────────────────────────
test('photos: real processing — WebP, thumbnail, EXIF/GPS removed, safe unique names, no bytes in PostgreSQL', async () => {
  const d = await newDraft({ titleEs: 'Fotos' });
  const id = d.property.id;
  const input = await photo(1600, 1200, '#336699');
  assert.ok((await sharp(input).metadata()).exif, 'la fuente lleva EXIF');
  assert.ok((await sharp(input).metadata()).exif.includes(Buffer.from('FOTOGRAFO-SECRETO')));
  const r = await upload(id, input, '../../etc/pasw d.JPG', 'kitchen');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.isCover, true, 'la primera fotografía es la portada');
  assert.equal(r.body.room, 'kitchen');
  assert.equal(r.body.filename, '.._.._etc_pasw d.JPG');
  const row = (await q('SELECT * FROM marketing.property_media WHERE id = $1', [r.body.id]))[0];
  assert.match(row.storage_key, new RegExp(`^${id}/${r.body.id}\\.webp$`));
  assert.equal(row.mime, 'image/webp');
  const full = await fs.readFile(path.join(tmp, 'publico', ...row.storage_key.split('/')));
  const thumb = await fs.readFile(path.join(tmp, 'publico', ...row.thumb_key.split('/')));
  const mf = await sharp(full).metadata(); const mt = await sharp(thumb).metadata();
  assert.equal(mf.format, 'webp'); assert.equal(mf.exif, undefined, 'sin EXIF'); assert.equal(mf.xmp, undefined); assert.equal(mf.iptc, undefined);
  assert.ok(!full.includes(Buffer.from('FOTOGRAFO-SECRETO')) && !full.includes('GPS'));
  assert.equal(mf.width, 1600); assert.equal(mt.width, 480); assert.equal(mt.format, 'webp');
  assert.ok(full.length < input.length * 2);
  // Una imagen enorme se reduce; una pequeña no se amplía.
  const big = await upload(id, await photo(5000, 3000, '#aa5533', { exif: false }), 'grande.jpg');
  assert.equal(big.status, 201); assert.equal(big.body.width, 2400); assert.equal(big.body.isCover, false);
  // Ninguna columna guarda imágenes en base64 ni bytes.
  const cols = (await q(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'marketing' AND table_name = 'property_media'`));
  assert.ok(!cols.some((c) => c.data_type === 'bytea'));
  assert.ok(await q('SELECT 1 FROM audit_log WHERE action = $1', ['Fotografía de inmueble añadida']));
});

test('photos: files that only look like images, wrong formats, oversize and duplicates are refused', async () => {
  const d = await newDraft({ titleEs: 'Rechazos' });
  const id = d.property.id;
  const cases = [
    ['texto renombrado a jpg', Buffer.from('esto no es una imagen, solo texto con extensión .jpg'), 415],
    ['SVG con script', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 415],
    ['GIF', Buffer.from('474946383961010001000000002c00000000010001000002024401003b', 'hex'), 415],
    ['HTML', Buffer.from('<html><body>hola</body></html>'), 415],
    ['PDF como foto', await pdf(), 415],
    ['JPEG truncado', (await photo(800, 600, '#445566')).subarray(0, 300), 415],
    ['vacío', Buffer.alloc(0), 400],
  ];
  for (const [name, buf, status] of cases) assert.equal((await upload(id, buf, 'x.jpg')).status, status, name);
  assert.equal((await upload(id, await photo(100, 80, '#112233'), 'mini.jpg')).status, 422, 'demasiado pequeña');
  assert.equal(sniffImage(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(8)])), 'heif');
  assert.equal((await upload(id, Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(32)]), 'iphone.heic')).status, 415);
  // Tamaño máximo configurable.
  const small = new PropertyAssetsService(pool, { storage: store, env: { INMUEBLES_MAX_PHOTO_MB: '0.01' } });
  const heavy = await photo(2000, 1500, '#778899');
  await assert.rejects(() => small.addPhoto(admin, id, heavy, {}), { status: 413 });
  const ok = await photo(900, 700, '#102030');
  assert.equal((await upload(id, ok, 'a.jpg')).status, 201);
  assert.equal((await upload(id, ok, 'b.jpg')).body.code, 'photo_duplicate');
  assert.equal((await upload(id, await photo(900, 700, '#102031'), 'c.jpg', 'inventada')).status, 400);
  const limited = new PropertyAssetsService(pool, { storage: store, env: { INMUEBLES_MAX_PHOTOS: '1' } });
  const extra = await photo(800, 600, '#555555');
  await assert.rejects(() => limited.addPhoto(admin, id, extra, {}), { code: 'photo_limit' });
  assert.equal((await upload('00000000-0000-4000-8000-0000000000bb', ok, 'z.jpg')).status, 404);
  const none = new PropertyAssetsService(pool, { storage: null, env: ENV });
  await assert.rejects(() => none.addPhoto(admin, id, ok, {}), { status: 503 });
});

test('photos: reorder, cover (the first one), metadata, delete and promotion, without touching the form version', async () => {
  const d = await newDraft({ titleEs: 'Orden' });
  const id = d.property.id;
  const ids = [];
  for (const c of ['#101010', '#202020', '#303030']) ids.push((await upload(id, await photo(800, 600, c, { exif: false }), `${c}.jpg`)).body.id);
  const ver = (await A('GET', `/admin/propiedades/${id}`)).body.property.version;
  assert.equal(ver, 1, 'subir fotografías no cambia la versión del formulario');
  const order = (await A('PUT', `/admin/propiedades/${id}/fotos/orden`, { ids: [ids[2], ids[0], ids[1]] })).body.order;
  assert.deepEqual(order, [ids[2], ids[0], ids[1]], 'la foto que queda la primera es la portada');
  let cur = (await A('GET', `/admin/propiedades/${id}`)).body.photos;
  assert.deepEqual(cur.map((p) => [p.id, p.isCover]), [[ids[2], true], [ids[0], false], [ids[1], false]], 'arrastrar otra foto al primer puesto cambia la portada (y solo hay una)');
  const back = (await A('PUT', `/admin/propiedades/${id}/fotos/orden`, { ids: [ids[0], ids[2], ids[1]] })).body.order;
  assert.deepEqual(back, [ids[0], ids[2], ids[1]]);
  cur = (await A('GET', `/admin/propiedades/${id}`)).body.photos;
  assert.deepEqual(cur.map((p) => p.isCover), [true, false, false], 'volver a poner la primera restablece la portada');
  const keep = (await A('PUT', `/admin/propiedades/${id}/fotos/orden`, { ids: [ids[0], ids[1], ids[2]] })).body.order;
  assert.deepEqual(keep, [ids[0], ids[1], ids[2]], 'reordenar el resto no toca la portada');
  assert.equal((await A('PUT', `/admin/propiedades/${id}/fotos/orden`, { ids: [ids[0], ids[0]] })).status, 400);
  assert.equal((await A('PUT', `/admin/propiedades/${id}/fotos/orden`, { ids: ['00000000-0000-4000-8000-0000000000cc'] })).status, 409);
  const cover = await A('POST', `/admin/fotos/${ids[1]}/portada`);
  assert.deepEqual(cover.body.order, [ids[1], ids[0], ids[2]]);
  const got = (await A('GET', `/admin/propiedades/${id}`)).body;
  assert.deepEqual(got.photos.map((p) => p.id), [ids[1], ids[0], ids[2]]);
  assert.equal(got.photos[0].isCover, true);
  assert.equal(got.photos.filter((p) => p.isCover).length, 1);
  const upd = await A('PATCH', `/admin/fotos/${ids[0]}`, { title: 'Salón', altEs: 'Salón luminoso', altEn: 'Bright living room', room: 'living_room' });
  assert.equal(upd.body.altEn, 'Bright living room');
  assert.equal((await A('PATCH', `/admin/fotos/${ids[0]}`, { room: 'sótano' })).status, 400);
  const row = (await q('SELECT storage_key, thumb_key FROM marketing.property_media WHERE id = $1', [ids[1]]))[0];
  assert.equal((await A('DELETE', `/admin/fotos/${ids[1]}`)).status, 200);
  await assert.rejects(() => fs.stat(path.join(tmp, 'publico', ...row.storage_key.split('/'))), { code: 'ENOENT' });
  const after = (await A('GET', `/admin/propiedades/${id}`)).body.photos;
  assert.equal(after.length, 2); assert.equal(after[0].isCover, true, 'otra fotografía pasa a ser la portada');
});

// ── Documentos ───────────────────────────────────────────────────────────────
test('documents: public/private separation, authorization on downloads and active PDFs refused', async () => {
  const d = await newDraft({ titleEs: 'Documentos' });
  const id = d.property.id;
  const planPublic = await uploadDoc(id, await pdf(), { type: 'floor_plan', title: 'Plano', visibility: 'public' }, 'plano.pdf');
  assert.equal(planPublic.status, 201, JSON.stringify(planPublic.body));
  const deed = await uploadDoc(id, await pdf(), { type: 'title_deed', title: 'Escritura', visibility: 'private' }, 'escritura.pdf');
  assert.equal(deed.status, 201);
  const pubRow = (await q('SELECT storage_key FROM marketing.property_documents WHERE id = $1', [planPublic.body.id]))[0];
  const privRow = (await q('SELECT storage_key FROM marketing.property_documents WHERE id = $1', [deed.body.id]))[0];
  await fs.stat(path.join(tmp, 'publico', ...pubRow.storage_key.split('/')));
  await fs.stat(path.join(tmp, 'privado', ...privRow.storage_key.split('/')));
  await assert.rejects(() => fs.stat(path.join(tmp, 'publico', ...privRow.storage_key.split('/'))), { code: 'ENOENT' });
  // Titularidad y reforma solo pueden ser privadas.
  assert.equal((await uploadDoc(id, await pdf(), { type: 'title_deed', title: 'X', visibility: 'public' })).body.code, 'visibility_private_only');
  assert.equal((await A('PATCH', `/admin/documentos/${deed.body.id}`, { visibility: 'public' })).body.code, 'visibility_private_only');
  // Por omisión un documento es privado.
  assert.equal((await uploadDoc(id, await pdf(), { type: 'quality_report', title: 'Calidades' })).body.visibility, 'private');
  // Mientras el inmueble es borrador ningún documento sale por la ruta pública.
  assert.equal((await fetch(`${base}/api/inmuebles/documentos/${planPublic.body.id}`)).status, 404);
  assert.equal((await fetch(`${base}/api/inmuebles/documentos/${deed.body.id}`)).status, 404);
  // El administrador sí los descarga, como adjunto, sin sniffing y sin caché compartida.
  const dl = await adminFetch('GET', `/admin/documentos/${deed.body.id}/archivo`);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /^attachment;/);
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  assert.match(dl.headers.get('cache-control'), /no-store/);
  assert.equal((await fetch(`${base}/api/inmuebles/admin/documentos/${deed.body.id}/archivo`)).status, 401);
  // PDF con acciones activas, PDF dañado, texto renombrado y vídeo subido como archivo.
  assert.equal((await uploadDoc(id, await pdf('/JavaScript (app.alert(1))'), { type: 'brochure', title: 'JS' })).body.code, 'pdf_active');
  assert.equal((await uploadDoc(id, Buffer.from('%PDF-1.4 roto'), { type: 'brochure', title: 'Roto' })).body.code, 'pdf_invalid');
  assert.equal((await uploadDoc(id, Buffer.from('hola'), { type: 'brochure', title: 'Txt' })).body.code, 'file_format');
  assert.equal((await uploadDoc(id, await pdf(), { type: 'video', title: 'V' })).body.code, 'type_link_only');
  assert.equal((await uploadDoc(id, await photo(800, 600, '#123456'), { type: 'energy_certificate', title: 'CEE' }, 'cee.jpg')).body.code, 'certificate_pdf');
  assert.equal((await uploadDoc(id, await pdf(), { type: 'brochure' })).body.code, 'title_required');
  // Un plano en imagen se re-codifica sin metadatos.
  const img = await uploadDoc(id, await photo(1200, 800, '#abcdef'), { type: 'floor_plan', title: 'Plano imagen', visibility: 'public' }, 'plano.jpg');
  assert.equal(img.body.mime, 'image/webp');
  const imgRow = (await q('SELECT storage_key FROM marketing.property_documents WHERE id = $1', [img.body.id]))[0];
  assert.equal((await sharp(await fs.readFile(path.join(tmp, 'publico', ...imgRow.storage_key.split('/')))).metadata()).exif, undefined);
});

test('documents: links only https on authorised hosts; reorder; visibility change moves the file between containers; delete removes it', async () => {
  const d = await newDraft({ titleEs: 'Enlaces' });
  const id = d.property.id;
  assert.ok(isAllowedLink('https://www.youtube.com/watch?v=abc', {}) && isAllowedLink('https://my.matterport.com/show/?m=x', {}) && isAllowedLink('https://vimeo.com/1', {}));
  for (const u of ['http://youtube.com/x', 'https://evil.test/youtube.com', 'https://youtube.com.evil.test/x', 'javascript:alert(1)', 'https://user:pass@youtube.com/x', 'ftp://youtube.com/x']) assert.equal(isAllowedLink(u, {}), false, u);
  assert.equal(isAllowedLink('https://tour.example.org/x', { INMUEBLES_LINK_HOSTS: 'example.org' }), true);
  const link = await A('POST', `/admin/propiedades/${id}/documentos/enlace`, { type: 'video', title: 'Vídeo', url: 'https://www.youtube.com/watch?v=abc123', visibility: 'public' });
  assert.equal(link.status, 201); assert.equal(link.body.external, true);
  assert.equal((await A('POST', `/admin/propiedades/${id}/documentos/enlace`, { type: 'video', title: 'Malo', url: 'https://evil.test/v' })).body.code, 'url_not_allowed');
  assert.equal((await A('POST', `/admin/propiedades/${id}/documentos/enlace`, { type: 'brochure', title: 'Folleto', url: 'https://youtube.com/x' })).body.code, 'type_file_only');
  const brochure = await uploadDoc(id, await pdf(), { type: 'brochure', title: 'Folleto', visibility: 'private' }, 'f.pdf');
  const key = (await q('SELECT storage_key FROM marketing.property_documents WHERE id = $1', [brochure.body.id]))[0].storage_key;
  await fs.stat(path.join(tmp, 'privado', ...key.split('/')));
  const moved = await A('PATCH', `/admin/documentos/${brochure.body.id}`, { visibility: 'public', title: 'Folleto comercial' });
  assert.equal(moved.body.visibility, 'public');
  await fs.stat(path.join(tmp, 'publico', ...key.split('/')));
  await assert.rejects(() => fs.stat(path.join(tmp, 'privado', ...key.split('/'))), { code: 'ENOENT' });
  const back = await A('PATCH', `/admin/documentos/${brochure.body.id}`, { visibility: 'private' });
  assert.equal(back.body.visibility, 'private');
  await fs.stat(path.join(tmp, 'privado', ...key.split('/')));
  const order = (await A('PUT', `/admin/propiedades/${id}/documentos/orden`, { ids: [brochure.body.id, link.body.id] })).body.order;
  assert.deepEqual(order, [brochure.body.id, link.body.id]);
  assert.equal((await A('DELETE', `/admin/documentos/${brochure.body.id}`)).status, 200);
  await assert.rejects(() => fs.stat(path.join(tmp, 'privado', ...key.split('/'))), { code: 'ENOENT' });
});

// ── Publicación ──────────────────────────────────────────────────────────────
test('publishing: requirements are enforced server-side, then the public page follows every edit with no deploy', async () => {
  const d = await newDraft({ titleEs: 'Piso en Mijas' });
  const id = d.property.id;
  assert.equal(d.readiness.canPublish, false);
  // Sin requisitos no se publica, y se dice cuáles faltan.
  const refused = await A('POST', `/admin/propiedades/${id}/estado`, { to: 'published', confirmPhotos: true });
  assert.equal(refused.status, 422); assert.equal(refused.body.code, 'not_ready');
  const keys = refused.body.missing.map((m) => m.key);
  for (const k of ['descriptionEs', 'propertyType', 'price', 'location', 'area', 'condition', 'photos', 'energy']) assert.ok(keys.includes(k), k);
  assert.equal((await pub('/catalogo/' + d.property.slug)).status, 404, 'un borrador no es público');

  let cur = (await save(d, {
    propertyType: 'flat', price: 300000, descriptionEs: 'Piso luminoso y reformado en el centro de Mijas, listo para entrar a vivir.', municipality: 'Mijas', province: 'Málaga',
    builtAreaM2: 95, bedrooms: 2, bathrooms: 1, condition: 'good', energyStatus: 'certificate', energyRating: 'D', energyConsumption: 150, emissionsRating: 'D', emissionsKgCo2: 30,
    energyIssuedOn: '2025-01-10', energyExpiresOn: '2035-01-10', energyRegistryNumber: 'REG-1',
  })).body;
  let miss = cur.readiness.missing.map((m) => m.key);
  assert.deepEqual(miss.sort(), ['energy', 'photos']);
  assert.match(cur.readiness.missing.find((m) => m.key === 'energy').hint, /PDF del certificado/);
  assert.ok(cur.readiness.percent > 40 && cur.readiness.percent < 100);

  await upload(id, await photo(1200, 900, '#445577'), 'sala.jpg', 'living_room');
  await uploadDoc(id, await pdf(), { type: 'energy_certificate', title: 'Certificado energético', visibility: 'private' }, 'cee.pdf');
  cur = (await A('GET', `/admin/propiedades/${id}`)).body;
  assert.equal(cur.readiness.canPublish, true);
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'published' })).body.code, 'photos_confirmation_required');
  const pubd = await A('POST', `/admin/propiedades/${id}/estado`, { to: 'published', confirmPhotos: true, version: cur.property.version });
  assert.equal(pubd.status, 200, JSON.stringify(pubd.body));
  assert.equal(pubd.body.property.status, 'published'); assert.ok(pubd.body.property.publishedAt);

  // La página pública ya la ve, sin ningún despliegue.
  let r = await pub(`/catalogo/${cur.property.slug}`);
  assert.equal(r.status, 200); assert.equal(r.body.property.price, 300000);
  assert.equal(r.body.property.photos.length, 1);
  assert.equal((await fetch(`${base}${r.body.property.photos[0].src}`)).status, 200, 'la foto pública se sirve');
  assert.equal((await fetch(`${base}${r.body.property.photos[0].thumb}`)).headers.get('content-type'), 'image/webp');
  assert.ok((await pub('/catalogo')).body.propiedades.some((p) => p.slug === cur.property.slug));

  // Cambiar el precio se ve de inmediato en la API y en el HTML con SEO.
  const v = (await A('GET', `/admin/propiedades/${id}`)).body.property.version;
  assert.equal((await A('PATCH', `/admin/propiedades/${id}`, { version: v, fields: { price: 289000, previousPrice: 300000 } })).status, 200);
  r = await pub(`/catalogo/${cur.property.slug}`);
  assert.equal(r.body.property.price, 289000); assert.equal(r.body.property.previousPrice, 300000);
  const html = await (await fetch(`${base}/api/inmuebles/seo/${cur.property.slug}`)).text();
  assert.match(html, /<title>[^<]*289\.000[^<]*<\/title>/);
  assert.match(html, /rel="canonical" href="https:\/\/www\.ledens\.test\/inmuebles\/piso-en-mijas"/);
  assert.match(html, /"price":289000/);
  assert.match(html, /og:image" content="https:\/\/www\.ledens\.test\/api\/inmuebles\/media\//);
  assert.match(html, /<div id="root">/, 'conserva la página base de la web');

  // Reservado y vendido siguen visibles; el estado se audita.
  for (const to of ['reserved', 'sold', 'published']) {
    const s = await A('POST', `/admin/propiedades/${id}/estado`, { to });
    assert.equal(s.status, 200, to); assert.equal(s.body.property.status, to);
  }
  const statusLog = await q(`SELECT detail FROM audit_log WHERE action = 'Estado de inmueble modificado'
    AND target_label LIKE (SELECT reference FROM marketing.properties WHERE id = $1) || ' · %' ORDER BY id`, [id]);
  assert.deepEqual(statusLog.map((x) => x.detail), ['draft → published', 'published → reserved', 'reserved → sold', 'sold → published']);

  // Despublicar: desaparece de la web pero conserva datos y archivos.
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'withdrawn' })).status, 200);
  assert.equal((await pub(`/catalogo/${cur.property.slug}`)).status, 404);
  assert.equal((await fetch(`${base}${r.body.property.photos[0].src}`)).status, 404, 'las fotos de un inmueble no publicado no se sirven');
  assert.ok(!(await pub('/catalogo')).body.propiedades.some((p) => p.slug === cur.property.slug));
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'sold' })).body.code, 'transition_invalid');
});

test('ficha content: highlights, nearby and the renovation showcase are optional, validated, and only public when provided', async () => {
  const d = await newDraft({ titleEs: 'Ático con contenido', municipality: 'Mijas' });
  const id = d.property.id; const slug = d.property.slug;
  await A('POST', `/admin/propiedades/${id}/estado`, { to: 'published', confirmPhotos: true }); // refused (not ready) — we only need the shape below
  // Un borrador no es público: se fuerza el estado en base de datos para probar la vista pública.
  await db.query(`UPDATE marketing.properties SET status = 'published', published_at = now() WHERE id = $1`, [id]);
  let r = (await pub(`/catalogo/${slug}`)).body.property;
  assert.deepEqual(r.highlights, { es: [], en: [] }, 'sin destacados no se inventa ninguno');
  assert.deepEqual(r.nearby, { es: [], en: [] });
  assert.equal(r.renovation, null, 'sin activar, no hay módulo de reforma');

  let cur = (await A('GET', `/admin/propiedades/${id}`)).body;
  const ok = await save(cur, {
    highlightsEs: 'Recién reformada\n\n  Piscina comunitaria  ', highlightsEn: 'Newly renovated\nCommunity pool',
    nearbyEs: 'Colegio | 8 min a pie\nPlaya', nearbyEn: 'School | 8 min walk\nBeach',
    renovationShowcase: true, renovationWorksEs: 'Cocina nueva\nBaños completos', renovationWorksEn: 'New kitchen\nFull bathrooms',
    renovationMaterialsEs: 'Porcelánico de gran formato',
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  r = (await pub(`/catalogo/${slug}`)).body.property;
  assert.deepEqual(r.highlights.es, ['Recién reformada', 'Piscina comunitaria']);
  assert.deepEqual(r.nearby.en, [{ label: 'School', distance: '8 min walk' }, { label: 'Beach', distance: null }]);
  assert.equal(r.renovation.by, 'ledens');
  assert.deepEqual(r.renovation.works.es, ['Cocina nueva', 'Baños completos']);
  assert.deepEqual(r.renovation.materials.en, ['Porcelánico de gran formato'], 'sin inglés se usa el español');
  assert.equal(r.renovation.before, null, 'antes/después solo con las dos fotografías');

  // Con fotos de antes y después, el comparador las recibe.
  await upload(id, await photo(1200, 900, '#775544'), 'antes.jpg', 'before_renovation');
  await upload(id, await photo(1200, 900, '#447755'), 'despues.jpg', 'after_renovation');
  r = (await pub(`/catalogo/${slug}`)).body.property;
  assert.ok(r.renovation.before.src && r.renovation.after.src);
  assert.notEqual(r.renovation.before.id, r.renovation.after.id);

  // Desactivarlo lo oculta aunque queden los textos; los límites se validan en el servidor.
  cur = (await A('GET', `/admin/propiedades/${id}`)).body;
  assert.equal((await save(cur, { renovationShowcase: false })).status, 200);
  assert.equal((await pub(`/catalogo/${slug}`)).body.property.renovation, null);
  cur = (await A('GET', `/admin/propiedades/${id}`)).body;
  const tooLong = await save(cur, { highlightsEs: 'x'.repeat(601) });
  assert.equal(tooLong.status, 400); assert.equal(tooLong.body.field ?? tooLong.body.errors?.[0]?.field, 'highlightsEs');
  // Ninguno de estos textos es información privada: el privado sigue fuera de la respuesta pública.
  assert.ok(!JSON.stringify((await pub(`/catalogo/${slug}`)).body).includes('owner'));
});

test('status machine: archived only restores to draft; drafts cannot jump to reserved or sold', async () => {
  const d = await newDraft({ titleEs: 'Estados' });
  const id = d.property.id;
  for (const to of ['reserved', 'sold', 'withdrawn']) assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to })).body.code, 'transition_invalid', to);
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'inventado' })).status, 400);
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'archived' })).status, 200);
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'published', confirmPhotos: true })).body.code, 'transition_invalid');
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'draft' })).status, 200);
  const active = (await A('GET', '/admin/propiedades')).body.propiedades;
  assert.ok(active.every((p) => p.status !== 'archived'));
  assert.ok((await A('GET', '/admin/propiedades?estado=all')).body.propiedades.length >= active.length);
  assert.equal((await A('GET', '/admin/propiedades?estado=raro')).status, 400);
});

test('legacy published property: stays published, keeps working, and is not forced through the new publishing rules', async () => {
  const cur = (await A('GET', `/admin/propiedades/${existing.prop.id}`)).body;
  assert.equal(cur.property.status, 'published');
  assert.equal(cur.readiness.canPublish, false, 'el indicador avisa de lo que falta');
  assert.ok(cur.readiness.missing.some((m) => m.key === 'propertyType') && cur.readiness.missing.some((m) => m.key === 'photos') && cur.readiness.missing.some((m) => m.key === 'energy'));
  // Se puede editar y reservar sin pasar por los requisitos de publicación.
  const r = await save(cur, { descriptionEn: cur.property.descriptionEn });
  assert.equal(r.status, 200);
  assert.equal((await A('POST', `/admin/propiedades/${existing.prop.id}/estado`, { to: 'reserved' })).status, 200);
  assert.equal((await A('POST', `/admin/propiedades/${existing.prop.id}/estado`, { to: 'published' })).status, 200);
  assert.equal(cur.counts.inquiries, 1); assert.equal(cur.counts.confirmedVisits, 1);
  const list = (await A('GET', '/admin/propiedades')).body.propiedades.find((p) => p.slug === EXISTING);
  assert.equal(list.inquiries, 1); assert.equal(list.confirmedVisits, 1); assert.equal(list.reference, 'INM-0001');
});

// ── Privacidad ───────────────────────────────────────────────────────────────
test('privacy: nothing private or exact reaches the public API, SEO or media, and private data is admin-only', async () => {
  const d = await newDraft({ titleEs: 'Villa privada' });
  const id = d.property.id;
  const SECRET = { owner: 'PROPIETARIO-SECRETO', phone: '+34 611 222 333', cadastral: 'CATASTRO-9999', notes: 'NOTA-INTERNA-XYZ', charges: 'HIPOTECA-BANCO-SECRETO' };
  let r = await A('PUT', `/admin/propiedades/${id}/privado`, { ownerName: SECRET.owner, ownerContact: SECRET.phone, cadastralRef: SECRET.cadastral, registryNumber: 'FINCA-77', knownCharges: SECRET.charges, mortgageInfo: SECRET.charges, internalNotes: SECRET.notes });
  assert.equal(r.status, 200);
  assert.equal((await A('GET', `/admin/propiedades/${id}/privado`)).body.ownerName, SECRET.owner);
  assert.equal((await A('PUT', `/admin/propiedades/${id}/privado`, { ownerName: 'x', inventado: 1 })).status, 400);
  const stale = await A('PUT', `/admin/propiedades/${id}/privado`, { ownerName: 'otro', updatedAt: '2020-01-01T00:00:00Z' });
  assert.equal(stale.status, 409);
  const audited = await q(`SELECT detail FROM audit_log WHERE action = 'Datos privados de inmueble modificados' ORDER BY id DESC LIMIT 1`);
  assert.ok(!JSON.stringify(audited).includes(SECRET.owner), 'la auditoría no guarda los valores');

  const d2 = (await save(d, {
    propertyType: 'villa', price: 800000, descriptionEs: 'Villa independiente con jardín y piscina, ideal para familias con niños.', municipality: 'Ojén', province: 'Málaga', area: 'Zona Alta', urbanization: 'Urb Secreta',
    street: 'Calle Privada', streetNumber: '777', block: 'BLOQUE-9', portal: 'PORTAL-8', floor: 'PLANTA-7', door: 'PUERTA-6', postalCode: '29610', latitude: 36.123456, longitude: -4.654321, locationPrecision: 'municipality',
    internalTitle: 'Villa en Calle Privada 777 (propietario Pérez)', builtAreaM2: 300, bedrooms: 4, bathrooms: 3, condition: 'excellent', energyStatus: 'in_process',
    contactPhone: '+34 600 123 456', bookingUrl: 'https://cal.com/ledens/URL-INTERNA-CAL', calEventId: 'EVENTO-123', ibiAnnual: 999, expensesPublic: false, visitInstructionsEs: 'Llamar antes de ir',
  }, { featureKeys: ['private_pool'] })).body;
  await upload(id, await photo(1000, 800, '#667788'), 'villa.jpg');
  const deed = await uploadDoc(id, await pdf(), { type: 'title_deed', title: 'ESCRITURA-SECRETA', visibility: 'private' });
  const plan = await uploadDoc(id, await pdf(), { type: 'floor_plan', title: 'Plano público', visibility: 'public' });
  const priv2 = await uploadDoc(id, await pdf(), { type: 'brochure', title: 'DOSSIER-PRIVADO', visibility: 'private' });
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'published', confirmPhotos: true })).status, 200);

  const slug = d2.property.slug;
  const detail = await pub(`/catalogo/${slug}`);
  const everything = withoutRandom(JSON.stringify([detail.body, (await pub('/catalogo')).body, await (await fetch(`${base}/api/inmuebles/seo/${slug}`)).text(), await (await fetch(`${base}/api/inmuebles/seo/${slug}?lang=en`)).text()]));
  for (const secret of [...Object.values(SECRET), 'FINCA-77', '777', 'BLOQUE-9', 'PORTAL-8', 'PLANTA-7', 'PUERTA-6', '29610', '36.123456', '-4.654321', 'Calle Privada', 'Urb Secreta', 'Zona Alta',
    'Villa en Calle Privada 777', 'URL-INTERNA-CAL', 'EVENTO-123', 'ESCRITURA-SECRETA', 'DOSSIER-PRIVADO', 'INM-', '999']) {
    assert.ok(!everything.includes(secret), `se filtró «${secret}»`);
  }
  assert.equal(detail.body.property.location.label, 'Ojén (Málaga)');
  assert.deepEqual(Object.keys(detail.body.property.location).sort(), ['country', 'municipality', 'precision', 'province', 'label', 'region'].sort());
  assert.deepEqual(detail.body.property.documents.map((x) => x.title.es), ['Plano público']);
  // Descarga: el documento público sí; el privado nunca por la ruta pública, ni conociendo su id.
  assert.equal((await fetch(`${base}/api/inmuebles/documentos/${plan.body.id}`)).status, 200);
  for (const doc of [deed, priv2]) assert.equal((await fetch(`${base}/api/inmuebles/documentos/${doc.body.id}`)).status, 404);
  assert.equal((await fetch(`${base}/api/inmuebles/admin/documentos/${deed.body.id}/archivo`)).status, 401);
  // Los gastos solo se publican si se decide y solo los importes facilitados.
  assert.equal(detail.body.property.expenses, null);

  // Niveles de precisión: cada uno publica solo lo suyo.
  const expectations = {
    area: { label: 'Urb Secreta, Zona Alta, Ojén (Málaga)', has: ['area', 'urbanization'], hasNot: ['street', 'streetNumber', 'postalCode', 'latitude'] },
    street: { label: 'Calle Privada, Ojén (Málaga)', has: ['street'], hasNot: ['streetNumber', 'postalCode', 'latitude', 'block'] },
    full: { label: 'Calle Privada 777, Ojén (Málaga)', has: ['street', 'streetNumber', 'postalCode', 'latitude', 'longitude', 'block', 'portal', 'floor', 'door'], hasNot: [] },
  };
  for (const [level, exp] of Object.entries(expectations)) {
    const cur = (await A('GET', `/admin/propiedades/${id}`)).body.property;
    assert.equal((await A('PATCH', `/admin/propiedades/${id}`, { version: cur.version, fields: { locationPrecision: level } })).status, 200);
    const loc = (await pub(`/catalogo/${slug}`)).body.property.location;
    assert.equal(loc.label, exp.label, level);
    for (const k of exp.has) assert.ok(loc[k] !== undefined && loc[k] !== null, `${level} debe incluir ${k}`);
    for (const k of exp.hasNot) assert.equal(loc[k], undefined, `${level} no debe incluir ${k}`);
  }
  // Gastos públicos: solo lo facilitado (IBI 999 sí; comunidad desconocida no aparece como 0).
  const cur = (await A('GET', `/admin/propiedades/${id}`)).body.property;
  await A('PATCH', `/admin/propiedades/${id}`, { version: cur.version, fields: { expensesPublic: true } });
  const ex = (await pub(`/catalogo/${slug}`)).body.property.expenses;
  assert.equal(ex.ibiAnnual, 999); assert.equal(ex.communityFeeMonthly, null); assert.equal(ex.wasteFeeAnnual, null);
});

// ── Reservas, slugs y catálogo ───────────────────────────────────────────────
test('booking: switching it off or leaving «published» stops offering visits; the Cal.com link is never exposed', async () => {
  const cur = (await A('GET', `/admin/propiedades/${existing.prop.id}`)).body;
  assert.equal((await pub(`/${EXISTING}/estado`)).body.bookingEnabled, true);
  assert.equal((await save(cur, { bookingEnabled: false })).status, 200);
  assert.equal((await pub(`/${EXISTING}/estado`)).body.bookingEnabled, false);
  assert.equal((await pub(`/catalogo/${EXISTING}`)).body.property.booking.enabled, false);
  const fresh = (await A('GET', `/admin/propiedades/${existing.prop.id}`)).body;
  assert.equal((await save(fresh, { bookingEnabled: true })).status, 200);
  assert.equal((await pub(`/${EXISTING}/estado`)).body.bookingEnabled, true);
  assert.ok(!JSON.stringify((await pub(`/catalogo/${EXISTING}`)).body).includes('cal.com'));
  // Si deja de estar publicado no admite consultas nuevas ni se ofrece agenda.
  await A('POST', `/admin/propiedades/${existing.prop.id}/estado`, { to: 'reserved' });
  const reserved = (await pub(`/${EXISTING}/estado`)).body;
  assert.equal(reserved.acceptsInquiries, false); assert.equal(reserved.bookingEnabled, false);
  await A('POST', `/admin/propiedades/${existing.prop.id}/estado`, { to: 'published' });
});

test('slug: unique, editable before publishing, and the old address redirects after publishing', async () => {
  const d = await newDraft({ titleEs: 'Casa de prueba', municipality: 'Coín', operation: 'sale', propertyType: 'townhouse' });
  const id = d.property.id;
  const other = await newDraft({ titleEs: 'Otra casa' });
  assert.equal((await save(d, { slug: other.property.slug })).body.code, 'slug_taken');
  assert.equal((await save(d, { slug: EXISTING })).body.code, 'slug_taken');
  let cur = (await save(d, { slug: 'casa-de-prueba-coin-1' })).body;
  assert.equal((await pub('/catalogo/casa-de-prueba-coin')).status, 404, 'cambiar el slug de un borrador no deja redirección');
  assert.equal((await q('SELECT count(*)::int n FROM marketing.property_slug_history WHERE property_id = $1', [id]))[0].n, 0);
  await save(cur.property.version ? { property: cur.property } : cur, { price: 200000, descriptionEs: 'Casa adosada en Coín con tres dormitorios y patio interior amplio.', province: 'Málaga', builtAreaM2: 120, bedrooms: 3, bathrooms: 2, condition: 'good', energyStatus: 'in_process' });
  await upload(id, await photo(900, 700, '#8899aa'), 'casa.jpg');
  assert.equal((await A('POST', `/admin/propiedades/${id}/estado`, { to: 'published', confirmPhotos: true })).status, 200);
  cur = (await A('GET', `/admin/propiedades/${id}`)).body;
  assert.equal((await save(cur, { slug: 'casa-adosada-coin' })).status, 200);
  const old = await pub('/catalogo/casa-de-prueba-coin-1');
  assert.equal(old.status, 200); assert.equal(old.body.redirectTo, 'casa-adosada-coin');
  assert.equal((await pub('/catalogo/casa-adosada-coin')).status, 200);
  const seo = await fetch(`${base}/api/inmuebles/seo/casa-de-prueba-coin-1`, { redirect: 'manual' });
  assert.equal(seo.status, 301); assert.equal(seo.headers.get('location'), 'https://www.ledens.test/inmuebles/casa-adosada-coin');
  assert.equal((await pub('/casa-de-prueba-coin-1/estado')).body.slug, 'casa-adosada-coin', 'el formulario sigue funcionando con la dirección anterior');
  // Otro inmueble no puede reutilizar una dirección anterior.
  const third = await newDraft({ titleEs: 'Tercera' });
  assert.equal((await save(third, { slug: 'casa-de-prueba-coin-1' })).body.code, 'slug_taken');
  // Volver al slug anterior elimina su redirección.
  cur = (await A('GET', `/admin/propiedades/${id}`)).body;
  await save(cur, { slug: 'casa-de-prueba-coin-1' });
  assert.equal((await pub('/catalogo/casa-de-prueba-coin-1')).body.property?.slug, 'casa-de-prueba-coin-1');
});

test('SEO page: head tags are escaped, redirects and 404 keep the app shell, custom values win over generated ones', async () => {
  const cur = (await A('GET', `/admin/propiedades/${existing.prop.id}`)).body;
  assert.equal((await save(cur, { seoTitleEs: 'Título <script>alert(1)</script> "raro"', seoDescriptionEs: '' })).status, 200);
  const html = await (await fetch(`${base}/api/inmuebles/seo/${EXISTING}`)).text();
  assert.match(html, /<title>Título &lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;raro&quot;<\/title>/);
  assert.ok(!html.includes('<script>alert(1)'));
  assert.match(html, /<script type="application\/ld\+json"[^>]*>\{"@context"/);
  assert.ok(!/<\/script><script/.test(html.replace(/<script type="application\/ld\+json"[\s\S]*?<\/script>/, '')));
  const en = await (await fetch(`${base}/api/inmuebles/seo/${EXISTING}?lang=en`)).text();
  assert.match(en, /Renovated 130 m² home/);
  const missing = await fetch(`${base}/api/inmuebles/seo/no-existe`);
  assert.equal(missing.status, 404); assert.match(await missing.text(), /<div id="root">/);
  // Reescritura de Static Web Apps: la ruta original llega en una cabecera.
  const viaHeader = await fetch(`${base}/api/inmuebles/seo`, { headers: { 'x-ms-original-url': `https://www.ledens.test/inmuebles/${EXISTING}` } });
  assert.equal(viaHeader.status, 200); assert.match(await viaHeader.text(), /rel="canonical"/);
  assert.equal((await fetch(`${base}/api/inmuebles/seo`, { headers: { 'x-ms-original-url': 'https://x/inmuebles/../admin' } })).status, 404);
  // Con el valor SEO vacío vuelve el recomendado, generado desde la ficha.
  const fresh = (await A('GET', `/admin/propiedades/${existing.prop.id}`)).body;
  assert.match(fresh.seoDefaults.es.title, /Ledens$/); assert.ok(fresh.seoDefaults.es.description.length <= 155);
  await save(fresh, { seoTitleEs: null });
});

test('feature catalog: new features are added from the panel and can be assigned without code changes', async () => {
  const before = (await A('GET', '/admin/caracteristicas')).body.caracteristicas;
  assert.ok(before.length >= 26 && before.some((f) => f.key === 'sea_views'));
  const created = await A('POST', '/admin/caracteristicas', { labelEs: 'Cargador de coche eléctrico', labelEn: 'EV charger' });
  assert.equal(created.status, 201); assert.equal(created.body.key, 'cargador_de_coche_electrico');
  assert.equal((await A('POST', '/admin/caracteristicas', { labelEs: 'Cargador de coche eléctrico', labelEn: 'EV charger' })).body.key, 'cargador_de_coche_electrico_2');
  assert.equal((await A('POST', '/admin/caracteristicas', { labelEs: '', labelEn: 'x' })).status, 400);
  const d = await newDraft({ titleEs: 'Con cargador' });
  const r = await save(d, {}, { featureKeys: ['cargador_de_coche_electrico', 'alarm'] });
  assert.deepEqual(r.body.property.featureKeys, ['cargador_de_coche_electrico', 'alarm']);
  assert.equal((await save(r.body, {}, { featureKeys: ['no_existe'] })).body.code, 'feature_unknown');
  assert.equal((await A('PATCH', '/admin/caracteristicas/alarm', { active: false })).body.active, false);
  const again = (await A('GET', `/admin/propiedades/${d.property.id}`)).body;
  assert.equal((await save(again, {}, { featureKeys: ['alarm', 'security', 'elevator'] })).body.code, undefined, 'conservar una desactivada y añadir activas es válido');
  assert.equal((await save((await A('GET', `/admin/propiedades/${d.property.id}`)).body, {}, { featureKeys: ['alarm', 'security', 'elevator', 'heating'] })).status, 200);
  await A('PATCH', '/admin/caracteristicas/heating', { active: false });
  assert.equal((await save((await A('GET', `/admin/propiedades/${d.property.id}`)).body, {}, { featureKeys: ['alarm', 'security', 'elevator', 'heating', 'terrace', 'balcony'] })).status, 200, 'heating ya estaba asignada');
  const e = (await A('GET', `/admin/propiedades/${d.property.id}`)).body;
  assert.equal((await save(e, {}, { featureKeys: ['heating', 'accessibility', 'alarm', 'security', 'elevator', 'terrace', 'balcony'] })).status, 200);
  assert.equal((await A('PATCH', '/admin/caracteristicas/inexistente')).status, 400);
});

// ── Borrado, visitas y límites ───────────────────────────────────────────────
test('deletion: only never-published drafts without activity can be deleted; everything else must be archived', async () => {
  const d = await newDraft({ titleEs: 'A borrar' });
  const up = await upload(d.property.id, await photo(800, 600, '#990011', { exif: false }), 'b.jpg');
  const key = (await q('SELECT storage_key FROM marketing.property_media WHERE id = $1', [up.body.id]))[0].storage_key;
  assert.equal((await A('DELETE', `/admin/propiedades/${d.property.id}`)).status, 200);
  await assert.rejects(() => fs.stat(path.join(tmp, 'publico', ...key.split('/'))), { code: 'ENOENT' });
  assert.equal((await A('GET', `/admin/propiedades/${d.property.id}`)).status, 404);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.property_media WHERE property_id = $1', [d.property.id]))[0].n, 0);
  const del = await A('DELETE', `/admin/propiedades/${existing.prop.id}`);
  assert.equal(del.status, 409); assert.equal(del.body.code, 'delete_forbidden');
  assert.equal((await q('SELECT count(*)::int n FROM marketing.property_inquiries'))[0].n >= 1, true);
  assert.equal((await A('GET', '/admin/propiedades/no-es-uuid')).status, 404);
});

test('the commercial panel (interesados, agenda) keeps working next to the property admin', async () => {
  // Las rutas de interesados y agenda son las del panel comercial; la gestión de fichas no las tapa.
  const leads = await A('GET', '/admin/consultas');
  assert.equal(leads.status, 200); assert.ok(leads.body.total >= 1 || (leads.body.items || leads.body.consultas || []).length >= 1);
  assert.equal((await A('GET', '/admin/visitas')).status, 200);
  assert.equal((await A('GET', '/admin/resumen')).status, 200);
});

test('readiness: unknown is not zero, energy rules by case, land needs no certificate', () => {
  const row = (o) => ({ status: 'draft', slug: 'x-y', operation: 'sale', ...o });
  const ctx = { photos: 1, features: 0, today: '2026-12-18', hasEnergyPdf: true };
  const keys = (r, c = ctx) => evaluate(r, c).missing.map((m) => m.key);
  assert.ok(keys(row({})).includes('price'));
  assert.ok(!keys(row({ property_type: 'land', price_eur: '1', title_es: 't', description_es: 'd'.repeat(40), municipality: 'a', province: 'b', plot_area_m2: '500', condition: 'good', energy_status: null })).includes('energy'));
  assert.ok(keys(row({ property_type: 'flat', energy_status: 'certificate', energy_rating: 'A', emissions_rating: 'A', energy_expires_on: '2020-01-01', energy_expires_on_text: '2020-01-01' })).includes('energy'), 'caducado');
  assert.ok(keys(row({ property_type: 'flat' }), { ...ctx, photos: 0 }).includes('photos'));
  assert.ok(keys(row({ operation: 'rent', property_type: 'flat' })).includes('depositMonths'));
  assert.ok(keys(row({ property_type: 'flat', bedrooms: 0, bathrooms: 1 })).every((k) => k !== 'rooms'), '0 habitaciones (estudio) es un dato válido');
  assert.ok(keys(row({ slug: 'borrador-0a1b2c3d' })).includes('slug'));
});
