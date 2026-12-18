import { randomBytes } from 'node:crypto';
import { audit } from '../db/audit.js';
import {
  FIELDS, FIELD_BY_KEY, PUBLIC_STATUSES, SELECT_PROPERTY, STATUSES, cleanMultiline, isUuid, normalizeField, readFields, slugify,
} from './fields.js';
import { ADMIN_URLS, HttpError, PUBLIC_URLS, notFound, siteUrlFrom, targetOf, tx, uuidOr404 } from './common.js';
import { ValidationError, cleanText } from './validation.js';
import { evaluate, isPlaceholderSlug } from './readiness.js';
import { defaultSeoText } from './seo.js';
import { publicDetail, publicSummary } from './publicView.js';
import { bookingBaseUrl } from './cal.js';

// Gestión de inmuebles desde el panel (solo administradores) y lectura pública de lo
// publicado. Todas las consultas van parametrizadas. Ningún dato personal ni privado se
// escribe en logs; los errores solo registran el código.
//
// Estados y transiciones (el estado nunca se cambia con el guardado normal):
//   borrador → publicado*, archivado        retirado → publicado*, borrador, archivado
//   publicado → reservado, vendido, retirado, archivado
//   reservado → publicado, vendido, retirado, archivado
//   vendido → publicado, reservado, archivado        archivado → borrador
//   (*) exige cumplir los requisitos de publicación (readiness.js)
export const TRANSITIONS = {
  draft: ['published', 'archived'],
  published: ['reserved', 'sold', 'withdrawn', 'archived'],
  reserved: ['published', 'sold', 'withdrawn', 'archived'],
  sold: ['published', 'reserved', 'archived'],
  withdrawn: ['published', 'draft', 'archived'],
  archived: ['draft'],
};
const NEEDS_READINESS_FROM = new Set(['draft', 'withdrawn']);
const bad = (field, code, message) => { throw new ValidationError(code, field, message); };

const isPlainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

export class PropertiesService {
  constructor(pool, { env = process.env, now = () => new Date() } = {}) {
    this.pool = pool; this.env = env; this.now = now;
    this.siteUrl = siteUrlFrom(env);
  }

  today() { return this.now().toISOString().slice(0, 10); }

  // ── Lecturas auxiliares ────────────────────────────────────────────────────
  async #row(db, id, { lock = false } = {}) {
    const row = (await db.query(`SELECT ${SELECT_PROPERTY} FROM marketing.properties p WHERE p.id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
    if (!row) throw notFound();
    return row;
  }

  async #assets(db, id) {
    const [photos, docs, feats] = await Promise.all([
      db.query('SELECT * FROM marketing.property_media WHERE property_id = $1 ORDER BY sort_order, created_at, id', [id]),
      db.query('SELECT * FROM marketing.property_documents WHERE property_id = $1 ORDER BY sort_order, created_at, id', [id]),
      db.query(`SELECT c.key, c.label_es, c.label_en, c.icon FROM marketing.property_features f JOIN marketing.feature_catalog c ON c.key = f.feature_key
                 WHERE f.property_id = $1 ORDER BY f.sort_order, c.sort_order, c.key`, [id]),
    ]);
    return { photos: photos.rows, documents: docs.rows, features: feats.rows };
  }

  #readiness(row, a) {
    return evaluate(row, {
      photos: a.photos.length, features: a.features.length, today: this.today(),
      hasEnergyPdf: a.documents.some((d) => d.doc_type === 'energy_certificate' && d.mime === 'application/pdf'),
      hasFloorPlan: a.documents.some((d) => d.doc_type === 'floor_plan'),
      bookingConfigured: !!bookingBaseUrl({ booking_url: null }, this.env),
    });
  }

  #previewDetail(row, a, urls) {
    return publicDetail(row, { features: a.features, photos: a.photos, documents: a.documents, mediaUrl: urls.media, docUrl: urls.doc, siteUrl: this.siteUrl, today: this.today() });
  }

  // ── Administración: listado ────────────────────────────────────────────────
  async list({ status = null, q = null } = {}) {
    if (status && status !== 'all' && status !== 'active' && !STATUSES.includes(status)) throw new HttpError(400, 'status_invalid', 'Estado no válido');
    const term = typeof q === 'string' && q.trim() ? `%${q.trim().replace(/[\\%_]/g, '\\$&').slice(0, 80)}%` : null;
    const { rows } = await this.pool.query(
      `SELECT p.id, p.slug, p.reference, p.status, p.title, p.title_es, p.title_en, p.price_eur, p.operation, p.property_type, p.municipality, p.province, p.area,
              p.built_area_m2, p.usable_area_m2, p.declared_area_m2, p.bedrooms, p.featured, p.version, p.published_at, p.updated_at,
              (SELECT m.id FROM marketing.property_media m WHERE m.property_id = p.id AND m.is_cover LIMIT 1) AS cover_id,
              (SELECT count(*)::int FROM marketing.property_media m WHERE m.property_id = p.id) AS photos,
              (SELECT count(*)::int FROM marketing.property_inquiries i WHERE i.property_id = p.id) AS inquiries,
              (SELECT count(*)::int FROM marketing.appointments a WHERE a.property_id = p.id AND a.status = 'confirmed') AS confirmed_visits
         FROM marketing.properties p
        WHERE ($1::text IS NULL OR $1 = 'all' OR ($1 = 'active' AND p.status <> 'archived') OR p.status = $1)
          AND ($2::text IS NULL OR p.reference ILIKE $2 ESCAPE '\\' OR p.slug ILIKE $2 ESCAPE '\\' OR p.title_es ILIKE $2 ESCAPE '\\' OR p.title_en ILIKE $2 ESCAPE '\\'
               OR p.title ILIKE $2 ESCAPE '\\' OR p.municipality ILIKE $2 ESCAPE '\\')
        ORDER BY (p.status = 'archived'), p.updated_at DESC, p.id`, [status || 'active', term]);
    return rows.map((r) => ({
      id: r.id, slug: r.slug, reference: r.reference, status: r.status, internalTitle: r.title, titleEs: r.title_es, titleEn: r.title_en,
      price: r.price_eur === null ? null : Number(r.price_eur), operation: r.operation, propertyType: r.property_type,
      municipality: r.municipality, province: r.province, area: r.area,
      areaM2: [r.built_area_m2, r.usable_area_m2, r.declared_area_m2].map((x) => (x === null ? null : Number(x))).find((x) => x !== null) ?? null,
      bedrooms: r.bedrooms, featured: r.featured, version: r.version, publishedAt: r.published_at, updatedAt: r.updated_at,
      coverThumbUrl: r.cover_id ? ADMIN_URLS.media(r.cover_id, 'thumb') : null, photos: r.photos, inquiries: r.inquiries, confirmedVisits: r.confirmed_visits,
      publicUrl: `/inmuebles/${r.slug}`,
    }));
  }

  // ── Administración: ficha completa ─────────────────────────────────────────
  async get(id) {
    id = uuidOr404(id);
    const row = await this.#row(this.pool, id);
    return this.#adminView(this.pool, row);
  }

  async #adminView(db, row) {
    const a = await this.#assets(db, row.id);
    const counts = (await db.query(
      `SELECT (SELECT count(*)::int FROM marketing.property_inquiries WHERE property_id = $1) AS inquiries,
              (SELECT count(*)::int FROM marketing.appointments WHERE property_id = $1 AND status = 'confirmed') AS confirmed_visits`, [row.id])).rows[0];
    const f = readFields(row);
    const detail = this.#previewDetail(row, a, ADMIN_URLS);
    return {
      property: {
        id: row.id, version: row.version, status: row.status, ...f,
        featureKeys: a.features.map((x) => x.key),
        createdAt: row.created_at, updatedAt: row.updated_at, publishedAt: row.published_at, statusChangedAt: row.status_changed_at,
        publicUrl: `/inmuebles/${row.slug}`,
      },
      photos: a.photos.map((m) => photoItem(m)),
      documents: a.documents.map((d) => documentItem(d)),
      readiness: this.#readiness(row, a),
      // Valores recomendados que se usan mientras el campo SEO esté vacío (según lo guardado).
      seoDefaults: { es: defaultSeoText(detail, 'es'), en: defaultSeoText(detail, 'en') },
      counts: { inquiries: counts.inquiries, confirmedVisits: counts.confirmed_visits },
      bookingFallback: !!bookingBaseUrl({ booking_url: null }, this.env),
    };
  }

  /** Ficha tal como la vería un visitante (con las URLs de archivos de administración). */
  async preview(id) {
    id = uuidOr404(id);
    const row = await this.#row(this.pool, id);
    const a = await this.#assets(this.pool, id);
    return { property: this.#previewDetail(row, a, ADMIN_URLS) };
  }

  // ── Alta y edición ─────────────────────────────────────────────────────────
  #normalize(fields) {
    if (!isPlainObject(fields)) bad(null, 'body_invalid', 'Solicitud no válida');
    const out = {};
    for (const [key, raw] of Object.entries(fields)) out[key] = normalizeField(key, raw);
    return out;
  }

  async #freeSlug(db, base, exceptId = null) {
    const taken = async (slug) => (await db.query(
      `SELECT 1 FROM marketing.properties WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2)
       UNION ALL SELECT 1 FROM marketing.property_slug_history WHERE slug = $1 AND ($2::uuid IS NULL OR property_id <> $2)`, [slug, exceptId])).rows.length > 0;
    let slug = base; let n = 1;
    while (await taken(slug)) { n += 1; slug = `${base.slice(0, 76)}-${n}`; if (n > 50) throw new HttpError(409, 'slug_taken', 'No se pudo generar un identificador libre'); }
    return slug;
  }

  async create(actor, { fields = {} } = {}) {
    const f = this.#normalize(fields);
    this.#crossCheck(f, {});
    return tx(this.pool, async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(727002)');
      const { rows: [{ next }] } = await db.query(`SELECT COALESCE(max(substring(reference from '^INM-([0-9]+)$')::int), 0) + 1 AS next FROM marketing.properties`);
      const reference = f.reference || `INM-${String(next).padStart(4, '0')}`;
      const titleSlug = slugify(f.titleEs || '');
      const muniSlug = slugify(f.municipality || '');
      // El municipio solo se añade si el título aún no lo menciona (evita «…-marbella-marbella»).
      const wanted = f.slug || slugify([f.titleEs, muniSlug && !(`-${titleSlug}-`).includes(`-${muniSlug}-`) ? f.municipality : ''].filter(Boolean).join(' ')) || `borrador-${randomBytes(4).toString('hex')}`;
      const slug = f.slug ? f.slug : await this.#freeSlug(db, wanted);
      if (f.slug && (await db.query('SELECT 1 FROM marketing.properties WHERE slug = $1 UNION ALL SELECT 1 FROM marketing.property_slug_history WHERE slug = $1', [slug])).rows.length) {
        bad('slug', 'slug_taken', 'Ese identificador ya está en uso');
      }
      const values = { ...f, reference, slug, internalTitle: f.internalTitle || f.titleEs || reference };
      const cols = []; const params = []; const marks = [];
      for (const [key, v] of Object.entries(values)) {
        if (v === undefined) continue;
        cols.push(FIELD_BY_KEY.get(key).col); params.push(v); marks.push(`$${params.length}`);
      }
      cols.push('status', 'created_by', 'updated_by', 'status_changed_at'); params.push('draft', actor?.id || null, actor?.id || null, this.now());
      marks.push(`$${params.length - 3}`, `$${params.length - 2}`, `$${params.length - 1}`, `$${params.length}`);
      let id;
      try {
        id = (await db.query(`INSERT INTO marketing.properties (${cols.join(', ')}) VALUES (${marks.join(', ')}) RETURNING id`, params)).rows[0].id;
      } catch (e) { throw mapUnique(e); }
      const row = await this.#row(db, id);
      await audit({ actor, action: 'Inmueble creado', target: targetOf(row), detail: `Borrador ${reference}` }, db);
      return this.#adminView(db, row);
    });
  }

  /** Reglas entre campos que ninguna validación individual puede ver. */
  #crossCheck(f, current) {
    const v = (k) => (f[k] !== undefined ? f[k] : current[k] ?? null);
    if ((v('latitude') === null) !== (v('longitude') === null)) bad('latitude', 'coordinates_incomplete', 'Indica latitud y longitud, o ninguna de las dos');
    if (v('energyIssuedOn') && v('energyExpiresOn') && v('energyExpiresOn') < v('energyIssuedOn')) bad('energyExpiresOn', 'energy_dates_invalid', 'La caducidad no puede ser anterior a la emisión');
    if (v('yearBuilt') !== null && v('yearRenovated') !== null && v('yearRenovated') < v('yearBuilt')) bad('yearRenovated', 'years_invalid', 'La reforma no puede ser anterior a la construcción');
    if (v('pendingAssessments') === false && v('pendingAssessmentsAmount') > 0) bad('pendingAssessmentsAmount', 'assessments_inconsistent', 'Si no hay derramas pendientes no puede haber una cuantía');
    if (v('usableAreaM2') !== null && v('builtAreaM2') !== null && v('usableAreaM2') > v('builtAreaM2') * 1.25) bad('usableAreaM2', 'area_inconsistent', 'La superficie útil supera con mucho la construida: revisa los valores');
  }

  async update(actor, id, body) {
    id = uuidOr404(id);
    if (!isPlainObject(body)) bad(null, 'body_invalid', 'Solicitud no válida');
    if (!Number.isInteger(body.version)) bad('version', 'version_required', 'Falta la versión del inmueble: recarga la página');
    const f = this.#normalize(body.fields ?? {});
    if (body.featureKeys !== undefined && (!Array.isArray(body.featureKeys) || body.featureKeys.some((k) => typeof k !== 'string') || body.featureKeys.length > 100)) bad('featureKeys', 'features_invalid', 'Características no válidas');
    return tx(this.pool, async (db) => {
      const row = await this.#row(db, id, { lock: true });
      if (row.version !== body.version) throw new HttpError(409, 'stale', 'Otra persona ha modificado este inmueble mientras lo editabas. Recarga para ver los cambios.');
      const current = readFields(row);
      this.#crossCheck(f, current);
      if (f.ogMediaId && !(await db.query('SELECT 1 FROM marketing.property_media WHERE id = $1 AND property_id = $2', [f.ogMediaId, id])).rows.length) bad('ogMediaId', 'media_invalid', 'La imagen de compartición debe ser una fotografía de este inmueble');

      const changed = Object.keys(f).filter((k) => !sameValue(f[k], current[k]));
      // El identificador de una ficha que ya estuvo publicada no se pierde: el anterior redirige al nuevo.
      let slugChange = null;
      if (changed.includes('slug')) {
        const clash = (await db.query(
          `SELECT 1 FROM marketing.properties WHERE slug = $1 AND id <> $2 UNION ALL SELECT 1 FROM marketing.property_slug_history WHERE slug = $1 AND property_id <> $2`, [f.slug, id])).rows.length;
        if (clash) bad('slug', 'slug_taken', 'Ese identificador ya está en uso por otro inmueble');
        slugChange = { from: row.slug, to: f.slug, keepRedirect: !!row.published_at };
      }
      let featureDiff = null;
      let keys = null;
      if (body.featureKeys !== undefined) {
        keys = [...new Set(body.featureKeys)];
        const known = (await db.query('SELECT key, active FROM marketing.feature_catalog WHERE key = ANY($1::text[])', [keys])).rows;
        if (known.length !== keys.length) bad('featureKeys', 'feature_unknown', 'Hay una característica que no existe en el catálogo');
        const had = (await db.query('SELECT feature_key FROM marketing.property_features WHERE property_id = $1', [id])).rows.map((r) => r.feature_key);
        const hadSet = new Set(had);
        // Una característica desactivada en el catálogo puede conservarse, pero no añadirse.
        const added = keys.filter((k) => !hadSet.has(k));
        if (known.some((c) => added.includes(c.key) && !c.active)) bad('featureKeys', 'feature_inactive', 'Una de las características está desactivada');
        const same = had.length === keys.length && had.every((k) => keys.includes(k));
        if (!same) featureDiff = { added, removed: had.filter((k) => !keys.includes(k)) };
      }
      if (!changed.length && !featureDiff) return this.#adminView(db, row);

      const sets = []; const params = [id];
      for (const k of changed) {
        params.push(f[k]);
        sets.push(`${FIELD_BY_KEY.get(k).col} = $${params.length}`);
      }
      // El nombre interno sigue al título comercial mientras sea el automático.
      if (changed.includes('titleEs') && !changed.includes('internalTitle') && [row.title_es, row.reference, row.slug, 'Borrador'].includes(row.title) && f.titleEs) {
        params.push(f.titleEs); sets.push(`title = $${params.length}`);
      }
      params.push(actor?.id || null, body.version);
      try {
        const upd = await db.query(
          `UPDATE marketing.properties SET ${sets.length ? `${sets.join(', ')}, ` : ''}version = version + 1, updated_at = now(), updated_by = $${params.length - 1}
            WHERE id = $1 AND version = $${params.length} RETURNING id`, params);
        if (!upd.rows.length) throw new HttpError(409, 'stale', 'Otra persona ha modificado este inmueble mientras lo editabas. Recarga para ver los cambios.');
      } catch (e) { throw mapUnique(e); }
      if (slugChange?.keepRedirect) {
        await db.query('INSERT INTO marketing.property_slug_history (slug, property_id) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING', [slugChange.from, id]);
      }
      if (slugChange) await db.query('DELETE FROM marketing.property_slug_history WHERE slug = $1 AND property_id = $2', [slugChange.to, id]);
      if (featureDiff) {
        await db.query('DELETE FROM marketing.property_features WHERE property_id = $1', [id]);
        for (let i = 0; i < keys.length; i += 1) {
          await db.query('INSERT INTO marketing.property_features (property_id, feature_key, sort_order) VALUES ($1, $2, $3)', [id, keys[i], i]);
        }
      }
      const fresh = await this.#row(db, id);
      // Solo nombres de campos y del identificador: nunca valores (pueden ser privados).
      const parts = [changed.length ? `Campos: ${changed.join(', ')}` : '', slugChange ? `Identificador: ${slugChange.from} → ${slugChange.to}` : '',
        featureDiff ? `Características: +${featureDiff.added.length} −${featureDiff.removed.length}` : ''].filter(Boolean);
      await audit({ actor, action: 'Inmueble modificado', target: targetOf(fresh), detail: parts.join(' · ').slice(0, 900) }, db);
      return this.#adminView(db, fresh);
    });
  }

  // ── Estado de publicación ──────────────────────────────────────────────────
  async setStatus(actor, id, { to, version, confirmPhotos } = {}) {
    id = uuidOr404(id);
    if (!STATUSES.includes(to)) throw new HttpError(400, 'status_invalid', 'Estado no válido');
    return tx(this.pool, async (db) => {
      const row = await this.#row(db, id, { lock: true });
      if (Number.isInteger(version) && row.version !== version) throw new HttpError(409, 'stale', 'Otra persona ha modificado este inmueble mientras lo editabas. Recarga para ver los cambios.');
      const from = row.status;
      if (from === to) return this.#adminView(db, row);
      if (!TRANSITIONS[from]?.includes(to)) throw new HttpError(409, 'transition_invalid', 'Ese cambio de estado no está permitido desde el estado actual');
      if (to === 'published' && NEEDS_READINESS_FROM.has(from)) {
        const a = await this.#assets(db, id);
        const r = this.#readiness(row, a);
        if (!r.canPublish) {
          const e = new HttpError(422, 'not_ready', `Faltan requisitos para publicar: ${r.missing.map((m) => m.label).join('; ')}`);
          e.missing = r.missing.map((m) => ({ key: m.key, label: m.label, hint: m.hint }));
          throw e;
        }
        if (confirmPhotos !== true) throw new HttpError(422, 'photos_confirmation_required', 'Confirma que las fotografías son reales del inmueble para publicarlo');
      }
      await db.query(
        `UPDATE marketing.properties SET status = $2, status_changed_at = now(), updated_at = now(), updated_by = $3, version = version + 1,
                published_at = CASE WHEN $2 = 'published' AND $4::boolean THEN now() ELSE published_at END
          WHERE id = $1`, [id, to, actor?.id || null, to === 'published' && (from === 'draft' || from === 'withdrawn' || !row.published_at)]);
      const fresh = await this.#row(db, id);
      await audit({ actor, action: 'Estado de inmueble modificado', target: targetOf(fresh), detail: `${from} → ${to}` }, db);
      const upcoming = (await db.query(`SELECT count(*)::int AS n FROM marketing.appointments WHERE property_id = $1 AND status = 'confirmed' AND starts_at > now()`, [id])).rows[0].n;
      return { ...(await this.#adminView(db, fresh)), upcomingVisits: upcoming };
    });
  }

  /** Solo un borrador que nunca se publicó y sin contactos ni visitas puede borrarse. */
  async remove(actor, id, storage) {
    id = uuidOr404(id);
    const keys = await tx(this.pool, async (db) => {
      const row = await this.#row(db, id, { lock: true });
      const inq = (await db.query('SELECT (SELECT count(*)::int FROM marketing.property_inquiries WHERE property_id = $1) + (SELECT count(*)::int FROM marketing.appointments WHERE property_id = $1) AS n', [id])).rows[0].n;
      if (row.status !== 'draft' || row.published_at || inq > 0) throw new HttpError(409, 'delete_forbidden', 'Solo se puede eliminar un borrador que nunca se publicó y sin interesados ni visitas. Archívalo en su lugar.');
      const media = (await db.query('SELECT storage_key, thumb_key FROM marketing.property_media WHERE property_id = $1', [id])).rows;
      const docs = (await db.query('SELECT storage_key, visibility FROM marketing.property_documents WHERE property_id = $1 AND storage_key IS NOT NULL', [id])).rows;
      await db.query('DELETE FROM marketing.properties WHERE id = $1', [id]);
      await audit({ actor, action: 'Inmueble eliminado', target: targetOf(row), detail: 'Borrador sin actividad comercial' }, db);
      return { media, docs };
    });
    if (storage) {
      for (const m of keys.media) { await storage.public.remove(m.storage_key).catch(() => {}); await storage.public.remove(m.thumb_key).catch(() => {}); }
      for (const d of keys.docs) await storage[d.visibility].remove(d.storage_key).catch(() => {});
    }
    return { ok: true };
  }

  // ── Información administrativa privada (sección G) ─────────────────────────
  async getPrivate(id) {
    id = uuidOr404(id);
    await this.#row(this.pool, id);
    const r = (await this.pool.query('SELECT * FROM marketing.property_private WHERE property_id = $1', [id])).rows[0];
    return privateItem(r);
  }

  async setPrivate(actor, id, body) {
    id = uuidOr404(id);
    if (!isPlainObject(body)) bad(null, 'body_invalid', 'Solicitud no válida');
    const SPEC = { ownerName: ['owner_name', 200], ownerContact: ['owner_contact', 500], cadastralRef: ['cadastral_ref', 40], registryNumber: ['registry_number', 60],
      knownCharges: ['known_charges', 4000], mortgageInfo: ['mortgage_info', 4000], internalNotes: ['internal_notes', 8000] };
    const values = {};
    for (const [k, v] of Object.entries(body)) {
      if (k === 'updatedAt') continue;
      if (!SPEC[k]) bad(k, 'field_unknown', 'Campo desconocido');
      if (v !== null && typeof v !== 'string') bad(k, 'text_invalid', 'Texto no válido');
      const clean = typeof v === 'string' ? (SPEC[k][1] > 500 ? cleanMultiline(v, SPEC[k][1] + 1) : cleanText(v, SPEC[k][1] + 1)) : '';
      if (clean.length > SPEC[k][1]) bad(k, 'text_too_long', `Máximo ${SPEC[k][1]} caracteres`);
      values[k] = clean || null;
    }
    return tx(this.pool, async (db) => {
      const row = await this.#row(db, id, { lock: true });
      const cur = (await db.query('SELECT updated_at FROM marketing.property_private WHERE property_id = $1', [id])).rows[0];
      if (body.updatedAt && cur && new Date(body.updatedAt).getTime() !== new Date(cur.updated_at).getTime()) {
        throw new HttpError(409, 'stale', 'Otra persona ha modificado estos datos. Recarga para ver los cambios.');
      }
      const keys = Object.keys(values);
      if (keys.length) {
        const cols = keys.map((k) => SPEC[k][0]);
        const params = [id, actor?.id || null, ...keys.map((k) => values[k])];
        await db.query(
          `INSERT INTO marketing.property_private (property_id, updated_by, ${cols.join(', ')}) VALUES ($1, $2, ${keys.map((_k, i) => `$${i + 3}`).join(', ')})
           ON CONFLICT (property_id) DO UPDATE SET updated_by = EXCLUDED.updated_by, updated_at = now(), ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`, params);
        await db.query('UPDATE marketing.properties SET updated_at = now(), updated_by = $2 WHERE id = $1', [id, actor?.id || null]);
        // Nunca se registran los valores: solo qué apartados se tocaron.
        await audit({ actor, action: 'Datos privados de inmueble modificados', target: targetOf(row), detail: `Campos: ${keys.join(', ')}` }, db);
      }
      return privateItem((await db.query('SELECT * FROM marketing.property_private WHERE property_id = $1', [id])).rows[0]);
    });
  }

  // ── Catálogo de características ────────────────────────────────────────────
  async listFeatures() {
    const { rows } = await this.pool.query(
      `SELECT c.*, (SELECT count(*)::int FROM marketing.property_features f WHERE f.feature_key = c.key) AS uses FROM marketing.feature_catalog c ORDER BY c.sort_order, c.key`);
    return rows.map(featureItem);
  }

  async createFeature(actor, { labelEs, labelEn, icon } = {}) {
    const es = cleanText(labelEs, 101); const en = cleanText(labelEn, 101);
    if (!es || es.length > 100) bad('labelEs', 'label_invalid', 'Indica el nombre en español (máx. 100)');
    if (!en || en.length > 100) bad('labelEn', 'label_invalid', 'Indica el nombre en inglés (máx. 100)');
    const base = slugify(es).replace(/-/g, '_').slice(0, 50) || 'caracteristica';
    return tx(this.pool, async (db) => {
      let key = base; let n = 1;
      while ((await db.query('SELECT 1 FROM marketing.feature_catalog WHERE key = $1', [key])).rows.length) { n += 1; key = `${base}_${n}`; }
      const { rows: [{ next }] } = await db.query('SELECT COALESCE(max(sort_order), 0) + 10 AS next FROM marketing.feature_catalog WHERE sort_order < 900');
      const row = (await db.query(
        `INSERT INTO marketing.feature_catalog (key, label_es, label_en, icon, sort_order) VALUES ($1, $2, $3, $4, $5) RETURNING *, 0 AS uses`,
        [key, es, en, typeof icon === 'string' && /^[a-z]{1,40}$/.test(icon) ? icon : null, next])).rows[0];
      await audit({ actor, action: 'Característica de inmuebles creada', target: { label: key }, detail: es }, db);
      return featureItem(row);
    });
  }

  async updateFeature(actor, key, body = {}) {
    if (typeof key !== 'string' || !/^[a-z0-9_]{1,60}$/.test(key)) throw notFound('Característica');
    const sets = []; const params = [key];
    if (body.labelEs !== undefined) { const s = cleanText(body.labelEs, 101); if (!s || s.length > 100) bad('labelEs', 'label_invalid', 'Nombre no válido'); params.push(s); sets.push(`label_es = $${params.length}`); }
    if (body.labelEn !== undefined) { const s = cleanText(body.labelEn, 101); if (!s || s.length > 100) bad('labelEn', 'label_invalid', 'Nombre no válido'); params.push(s); sets.push(`label_en = $${params.length}`); }
    if (body.active !== undefined) { if (typeof body.active !== 'boolean') bad('active', 'boolean_invalid', 'Valor no válido'); params.push(body.active); sets.push(`active = $${params.length}`); }
    if (body.sortOrder !== undefined) { if (!Number.isInteger(body.sortOrder) || body.sortOrder < 0 || body.sortOrder > 10000) bad('sortOrder', 'number_invalid', 'Orden no válido'); params.push(body.sortOrder); sets.push(`sort_order = $${params.length}`); }
    if (!sets.length) bad(null, 'body_invalid', 'Nada que cambiar');
    return tx(this.pool, async (db) => {
      const row = (await db.query(`UPDATE marketing.feature_catalog SET ${sets.join(', ')}, updated_at = now() WHERE key = $1 RETURNING *, (SELECT count(*)::int FROM marketing.property_features WHERE feature_key = $1) AS uses`, params)).rows[0];
      if (!row) throw notFound('Característica');
      await audit({ actor, action: 'Característica de inmuebles modificada', target: { label: key }, detail: Object.keys(body).join(', ') }, db);
      return featureItem(row);
    });
  }

  // ── Visitas (citas reflejadas desde Cal.com) ───────────────────────────────
  async visits({ slug = null, status = null, from = null, to = null } = {}) {
    if (status && !['confirmed', 'cancelled', 'rescheduled', 'conflict'].includes(status)) throw new HttpError(400, 'status_invalid', 'Estado no válido');
    const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const { rows } = await this.pool.query(
      `SELECT a.id, a.status, a.starts_at, a.ends_at, a.manage_url, a.inquiry_id, p.id AS property_id, p.slug, p.reference, p.title,
              c.full_name, c.email, c.phone, c.language, i.status AS inquiry_status
         FROM marketing.appointments a
         JOIN marketing.properties p ON p.id = a.property_id
         JOIN marketing.contacts c ON c.id = a.contact_id
         JOIN marketing.property_inquiries i ON i.id = a.inquiry_id
        WHERE ($1::text IS NULL OR p.slug = $1) AND ($2::text IS NULL OR a.status = $2)
          AND ($3::date IS NULL OR a.starts_at >= $3::date) AND ($4::date IS NULL OR a.starts_at < ($4::date + 1))
        ORDER BY a.starts_at DESC LIMIT 300`, [slug, status, day(from), day(to)]);
    return rows;
  }

  // ── Público ────────────────────────────────────────────────────────────────
  async publicList() {
    const { rows } = await this.pool.query(
      `SELECT ${SELECT_PROPERTY} FROM marketing.properties p WHERE p.status = ANY($1::text[]) AND p.status <> 'sold'
        ORDER BY p.featured DESC, p.published_at DESC NULLS LAST, p.created_at DESC LIMIT 200`, [PUBLIC_STATUSES]);
    if (!rows.length) return [];
    const covers = (await this.pool.query(
      `SELECT DISTINCT ON (property_id) * FROM marketing.property_media WHERE property_id = ANY($1::uuid[]) ORDER BY property_id, is_cover DESC, sort_order, created_at`, [rows.map((r) => r.id)])).rows;
    const byProp = new Map(covers.map((c) => [c.property_id, c]));
    return rows.map((r) => publicSummary(r, byProp.get(r.id) || null, { mediaUrl: PUBLIC_URLS.media }));
  }

  /** Ficha pública por slug; un slug anterior devuelve `{ redirectTo }`. null si no existe o no es visible. */
  async publicBySlug(slug) {
    let row = (await this.pool.query(`SELECT ${SELECT_PROPERTY} FROM marketing.properties p WHERE p.slug = $1`, [slug])).rows[0];
    if (!row) {
      const old = (await this.pool.query(
        `SELECT p.slug, p.status FROM marketing.property_slug_history h JOIN marketing.properties p ON p.id = h.property_id WHERE h.slug = $1`, [slug])).rows[0];
      if (old && PUBLIC_STATUSES.includes(old.status)) return { redirectTo: old.slug };
      return null;
    }
    if (!PUBLIC_STATUSES.includes(row.status)) return null;
    const a = await this.#assets(this.pool, row.id);
    return { property: this.#previewDetail(row, a, PUBLIC_URLS) };
  }
}

// ── Serialización de elementos ─────────────────────────────────────────────────
export function photoItem(m) {
  return {
    id: m.id, url: ADMIN_URLS.media(m.id, 'full'), thumbUrl: ADMIN_URLS.media(m.id, 'thumb'), width: m.width, height: m.height, sizeBytes: m.size_bytes,
    room: m.room, title: m.title, altEs: m.alt_es, altEn: m.alt_en, sortOrder: m.sort_order, isCover: m.is_cover, filename: m.original_filename, createdAt: m.created_at,
  };
}
export function documentItem(d) {
  return {
    id: d.id, type: d.doc_type, visibility: d.visibility, title: d.title, titleEn: d.title_en, description: d.description, descriptionEn: d.description_en,
    external: !!d.external_url, url: d.external_url || ADMIN_URLS.doc(d.id), filename: d.original_filename, mime: d.mime, sizeBytes: d.size_bytes, sortOrder: d.sort_order, createdAt: d.created_at,
  };
}
const privateItem = (r) => ({
  ownerName: r?.owner_name ?? null, ownerContact: r?.owner_contact ?? null, cadastralRef: r?.cadastral_ref ?? null, registryNumber: r?.registry_number ?? null,
  knownCharges: r?.known_charges ?? null, mortgageInfo: r?.mortgage_info ?? null, internalNotes: r?.internal_notes ?? null, updatedAt: r?.updated_at ?? null,
});
const featureItem = (r) => ({ key: r.key, labelEs: r.label_es, labelEn: r.label_en, icon: r.icon, sortOrder: r.sort_order, active: r.active, uses: r.uses ?? 0 });

const sameValue = (a, b) => (Array.isArray(a) || Array.isArray(b) ? JSON.stringify(a ?? []) === JSON.stringify(b ?? []) : (a ?? null) === (b ?? null));

function mapUnique(e) {
  if (e?.code === '23505') {
    const c = String(e.constraint || e.detail || e.message || '');
    if (/reference/i.test(c)) return new ValidationError('reference_taken', 'reference', 'Esa referencia interna ya existe');
    if (/slug/i.test(c)) return new ValidationError('slug_taken', 'slug', 'Ese identificador ya está en uso');
  }
  return e;
}
export { isPlaceholderSlug, isUuid };
