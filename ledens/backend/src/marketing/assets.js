import { randomUUID } from 'node:crypto';
import { audit } from '../db/audit.js';
import { ROOMS, PUBLIC_STATUSES, isUuid } from './fields.js';
import { HttpError, limitsFrom, notFound, targetOf, tx, uuidOr404 } from './common.js';
import { ImageError, processPhoto } from './images.js';
import { inspectDocument, safeFilename } from './files.js';
import { cleanText, ValidationError } from './validation.js';
import { cleanMultiline } from './fields.js';
import { documentItem, photoItem } from './properties.js';
import { readAll } from './storage.js';

// Fotografías y documentos de un inmueble. Los bytes van al almacenamiento de objetos
// (nunca a PostgreSQL, que solo guarda metadatos y claves). Las claves se construyen
// aquí con uuids: lo que el administrador escribe nunca forma parte de una ruta.

export const DOC_TYPES = ['floor_plan', 'video', 'virtual_tour', 'quality_report', 'brochure', 'energy_certificate', 'energy_label', 'other_public', 'title_deed', 'renovation', 'other_admin'];
/** Tipos que solo pueden ser privados (titularidad, reforma y documentos administrativos). */
export const PRIVATE_ONLY_TYPES = ['title_deed', 'renovation', 'other_admin'];
/** Tipos que son un enlace externo (no se admiten vídeos subidos). */
export const LINK_TYPES = ['video', 'virtual_tour'];
const DEFAULT_LINK_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'vimeo.com', 'matterport.com', 'kuula.co', 'roundme.com', 'ricoh360.com', '360cities.net'];

const bad = (field, code, message) => { throw new ValidationError(code, field, message); };

/** ¿El enlace es https y de un servidor autorizado (INMUEBLES_LINK_HOSTS lo sustituye)? */
export function isAllowedLink(url, env = process.env) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const hosts = (env.INMUEBLES_LINK_HOSTS ? env.INMUEBLES_LINK_HOSTS.split(',') : DEFAULT_LINK_HOSTS).map((h) => h.trim().toLowerCase()).filter(Boolean);
  const host = u.hostname.toLowerCase();
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

const txt = (field, v, max) => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') bad(field, 'text_invalid', 'Texto no válido');
  const s = cleanText(v, max + 1);
  if (s.length > max) bad(field, 'text_too_long', `Máximo ${max} caracteres`);
  return s || null;
};

export class PropertyAssetsService {
  constructor(pool, { storage = null, env = process.env } = {}) {
    this.pool = pool; this.storage = storage; this.env = env;
    this.limits = limitsFrom(env);
  }

  #need() { if (!this.storage) throw new HttpError(503, 'storage_unavailable', 'El almacenamiento de archivos aún no está configurado'); }

  async #property(db, id, { lock = false } = {}) {
    const row = (await db.query(`SELECT id, slug, reference, status FROM marketing.properties WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
    if (!row) throw notFound();
    return row;
  }
  async #touch(db, actor, id) { await db.query('UPDATE marketing.properties SET updated_at = now(), updated_by = $2 WHERE id = $1', [id, actor?.id || null]); }
  #wrap(e) { if (e instanceof ImageError) return new HttpError(e.status, e.code, e.message); return e; }

  // ── Fotografías ────────────────────────────────────────────────────────────
  async addPhoto(actor, propertyId, content, { filename, room } = {}) {
    propertyId = uuidOr404(propertyId);
    this.#need();
    const roomValue = room === undefined || room === null || room === '' ? 'other' : room;
    if (!ROOMS.includes(roomValue)) bad('room', 'room_invalid', 'Categoría de estancia no válida');
    await this.#property(this.pool, propertyId);
    if ((await this.pool.query('SELECT count(*)::int AS n FROM marketing.property_media WHERE property_id = $1', [propertyId])).rows[0].n >= this.limits.maxPhotos) {
      throw new HttpError(409, 'photo_limit', `Máximo ${this.limits.maxPhotos} fotografías por inmueble`);
    }
    let img;
    try { img = await processPhoto(content, { maxBytes: this.limits.photoBytes }); } catch (e) { throw this.#wrap(e); }
    if ((await this.pool.query('SELECT 1 FROM marketing.property_media WHERE property_id = $1 AND sha256 = $2', [propertyId, img.sha256])).rows.length) {
      throw new HttpError(409, 'photo_duplicate', 'Esta fotografía ya está subida a este inmueble');
    }
    const id = randomUUID();
    const key = `${propertyId}/${id}.webp`; const thumbKey = `${propertyId}/${id}.thumb.webp`;
    await this.storage.public.put(key, img.full.buffer, 'image/webp');
    try {
      await this.storage.public.put(thumbKey, img.thumb.buffer, 'image/webp');
      return await tx(this.pool, async (db) => {
        const prop = await this.#property(db, propertyId, { lock: true });
        const { rows: [s] } = await db.query('SELECT COALESCE(max(sort_order), -1) + 1 AS next, count(*)::int AS n, bool_or(is_cover) AS has_cover FROM marketing.property_media WHERE property_id = $1', [propertyId]);
        if (s.n >= this.limits.maxPhotos) throw new HttpError(409, 'photo_limit', `Máximo ${this.limits.maxPhotos} fotografías por inmueble`);
        const row = (await db.query(
          `INSERT INTO marketing.property_media (id, property_id, storage_key, thumb_key, original_filename, width, height, size_bytes, sha256, room, sort_order, is_cover, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
          [id, propertyId, key, thumbKey, safeFilename(filename), img.full.width, img.full.height, img.full.buffer.length, img.sha256, roomValue, s.next, !s.has_cover, actor?.id || null])).rows[0];
        await this.#touch(db, actor, propertyId);
        await audit({ actor, action: 'Fotografía de inmueble añadida', target: targetOf(prop), detail: `${row.id}${row.is_cover ? ' (portada)' : ''}` }, db);
        return photoItem(row);
      });
    } catch (e) {
      await this.storage.public.remove(key).catch(() => {});
      await this.storage.public.remove(thumbKey).catch(() => {});
      throw e;
    }
  }

  async #photo(db, id, { lock = false } = {}) {
    if (!isUuid(id)) throw notFound('Fotografía');
    const row = (await db.query(`SELECT * FROM marketing.property_media WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [String(id).toLowerCase()])).rows[0];
    if (!row) throw notFound('Fotografía');
    return row;
  }

  async updatePhoto(actor, id, body = {}) {
    const sets = []; const params = [];
    const set = (col, v) => { params.push(v); sets.push(`${col} = $${params.length}`); };
    if (body.title !== undefined) set('title', txt('title', body.title, 150));
    if (body.altEs !== undefined) set('alt_es', txt('altEs', body.altEs, 300));
    if (body.altEn !== undefined) set('alt_en', txt('altEn', body.altEn, 300));
    if (body.room !== undefined) { if (!ROOMS.includes(body.room)) bad('room', 'room_invalid', 'Categoría de estancia no válida'); set('room', body.room); }
    if (!sets.length) bad(null, 'body_invalid', 'Nada que cambiar');
    return tx(this.pool, async (db) => {
      const cur = await this.#photo(db, id, { lock: true });
      const prop = await this.#property(db, cur.property_id);
      params.push(cur.id);
      const row = (await db.query(`UPDATE marketing.property_media SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`, params)).rows[0];
      await this.#touch(db, actor, cur.property_id);
      await audit({ actor, action: 'Fotografía de inmueble modificada', target: targetOf(prop), detail: `${cur.id}: ${Object.keys(body).join(', ')}` }, db);
      return photoItem(row);
    });
  }

  /** Reordena. Las que no se mencionan (p. ej. subidas a la vez) se añaden al final. La portada es siempre la primera: la foto que queda en primer lugar pasa a ser la portada. */
  async reorderPhotos(actor, propertyId, ids) {
    propertyId = uuidOr404(propertyId);
    if (!Array.isArray(ids) || ids.length > 500 || ids.some((i) => !isUuid(i)) || new Set(ids).size !== ids.length) bad('ids', 'ids_invalid', 'Orden no válido');
    return tx(this.pool, async (db) => {
      const prop = await this.#property(db, propertyId, { lock: true });
      const cur = (await db.query('SELECT id, is_cover FROM marketing.property_media WHERE property_id = $1 ORDER BY sort_order, created_at, id', [propertyId])).rows;
      const have = new Set(cur.map((r) => r.id));
      const wanted = ids.map((i) => i.toLowerCase());
      if (wanted.some((i) => !have.has(i))) throw new HttpError(409, 'stale_order', 'Alguna fotografía ya no existe: recarga la lista');
      const order = [...wanted, ...cur.map((r) => r.id).filter((i) => !wanted.includes(i))];
      const cover = cur.find((r) => r.is_cover)?.id;
      if (order.length && order[0] !== cover) {
        // La primera fotografía es la portada: mover otra al primer puesto la convierte en portada (y la anterior deja de serlo).
        await db.query('UPDATE marketing.property_media SET is_cover = false, updated_at = now() WHERE property_id = $1 AND is_cover', [propertyId]);
        await db.query('UPDATE marketing.property_media SET is_cover = true, updated_at = now() WHERE id = $1', [order[0]]);
      }
      await db.query(
        'UPDATE marketing.property_media m SET sort_order = v.ord, updated_at = now() FROM unnest($2::uuid[], $3::int[]) AS v(id, ord) WHERE m.id = v.id AND m.property_id = $1',
        [propertyId, order, order.map((_x, i) => i)]);
      await this.#touch(db, actor, propertyId);
      await audit({ actor, action: 'Fotografías de inmueble reordenadas', target: targetOf(prop), detail: `${order.length} fotografías${order[0] !== cover ? ` · portada ${order[0]}` : ''}` }, db);
      return order;
    });
  }

  async setCover(actor, id) {
    return tx(this.pool, async (db) => {
      const cur = await this.#photo(db, id);
      const prop = await this.#property(db, cur.property_id, { lock: true });
      await db.query('UPDATE marketing.property_media SET is_cover = false WHERE property_id = $1 AND is_cover', [cur.property_id]);
      await db.query('UPDATE marketing.property_media SET is_cover = true, updated_at = now() WHERE id = $1', [cur.id]);
      const rest = (await db.query('SELECT id FROM marketing.property_media WHERE property_id = $1 AND id <> $2 ORDER BY sort_order, created_at, id', [cur.property_id, cur.id])).rows.map((r) => r.id);
      const order = [cur.id, ...rest];
      await db.query('UPDATE marketing.property_media m SET sort_order = v.ord FROM unnest($2::uuid[], $3::int[]) AS v(id, ord) WHERE m.id = v.id AND m.property_id = $1', [cur.property_id, order, order.map((_x, i) => i)]);
      await this.#touch(db, actor, cur.property_id);
      await audit({ actor, action: 'Portada de inmueble cambiada', target: targetOf(prop), detail: cur.id }, db);
      return order;
    });
  }

  async removePhoto(actor, id) {
    const gone = await tx(this.pool, async (db) => {
      const cur = await this.#photo(db, id);
      const prop = await this.#property(db, cur.property_id, { lock: true });
      await db.query('UPDATE marketing.properties SET og_media_id = NULL WHERE id = $1 AND og_media_id = $2', [cur.property_id, cur.id]);
      await db.query('DELETE FROM marketing.property_media WHERE id = $1', [cur.id]);
      if (cur.is_cover) {
        const next = (await db.query('SELECT id FROM marketing.property_media WHERE property_id = $1 ORDER BY sort_order, created_at, id LIMIT 1', [cur.property_id])).rows[0];
        if (next) await db.query('UPDATE marketing.property_media SET is_cover = true WHERE id = $1', [next.id]);
      }
      await this.#touch(db, actor, cur.property_id);
      await audit({ actor, action: 'Fotografía de inmueble eliminada', target: targetOf(prop), detail: cur.id }, db);
      return cur;
    });
    if (this.storage) {
      await this.storage.public.remove(gone.storage_key).catch(() => {});
      await this.storage.public.remove(gone.thumb_key).catch(() => {});
    }
    return { ok: true };
  }

  /** Un archivo de imagen. `publicOnly`: solo si el inmueble está publicado, reservado o vendido. */
  async openPhoto(id, variant, { publicOnly }) {
    if (!['full', 'thumb'].includes(variant)) throw notFound('Archivo');
    this.#need();
    if (!isUuid(id)) throw notFound('Archivo');
    const row = (await this.pool.query(
      `SELECT m.*, p.status FROM marketing.property_media m JOIN marketing.properties p ON p.id = m.property_id WHERE m.id = $1`, [String(id).toLowerCase()])).rows[0];
    if (!row || (publicOnly && !PUBLIC_STATUSES.includes(row.status))) throw notFound('Archivo');
    const f = await this.storage.public.get(variant === 'thumb' ? row.thumb_key : row.storage_key).catch((e) => { if (e?.code === 'ENOENT' || e?.statusCode === 404) throw notFound('Archivo'); throw e; });
    return { ...f, mime: 'image/webp', id: row.id };
  }

  // ── Documentos ─────────────────────────────────────────────────────────────
  #docMeta(m = {}, { partial = false } = {}) {
    const out = {};
    if (!partial || m.type !== undefined) {
      if (!DOC_TYPES.includes(m.type)) bad('type', 'type_invalid', 'Tipo de documento no válido');
      out.type = m.type;
    }
    if (!partial || m.title !== undefined) {
      const t = txt('title', m.title, 150);
      if (!t) bad('title', 'title_required', 'Indica un título');
      out.title = t;
    }
    if (m.titleEn !== undefined) out.titleEn = txt('titleEn', m.titleEn, 150);
    if (m.description !== undefined) out.description = typeof m.description === 'string' ? (cleanMultiline(m.description, 1001).slice(0, 1001) || null) : null;
    if (m.descriptionEn !== undefined) out.descriptionEn = typeof m.descriptionEn === 'string' ? (cleanMultiline(m.descriptionEn, 1001).slice(0, 1001) || null) : null;
    for (const k of ['description', 'descriptionEn']) if (out[k] && out[k].length > 1000) bad(k, 'text_too_long', 'Máximo 1000 caracteres');
    if (m.visibility !== undefined) {
      if (!['public', 'private'].includes(m.visibility)) bad('visibility', 'visibility_invalid', 'Visibilidad no válida');
      out.visibility = m.visibility;
    }
    return out;
  }

  async #docCount(db, propertyId) { return (await db.query('SELECT count(*)::int AS n FROM marketing.property_documents WHERE property_id = $1', [propertyId])).rows[0].n; }

  async addDocumentFile(actor, propertyId, content, meta = {}, filename) {
    propertyId = uuidOr404(propertyId);
    this.#need();
    const m = this.#docMeta({ visibility: 'private', ...meta });
    if (LINK_TYPES.includes(m.type)) bad('type', 'type_link_only', 'Los vídeos y visitas virtuales se añaden como enlace, no como archivo');
    if (PRIVATE_ONLY_TYPES.includes(m.type) && m.visibility !== 'private') bad('visibility', 'visibility_private_only', 'Este tipo de documento solo puede ser privado');
    await this.#property(this.pool, propertyId);
    if (await this.#docCount(this.pool, propertyId) >= this.limits.maxDocs) throw new HttpError(409, 'document_limit', `Máximo ${this.limits.maxDocs} documentos por inmueble`);
    let file;
    try { file = await inspectDocument(content, { maxBytes: this.limits.docBytes }); } catch (e) { throw this.#wrap(e); }
    if (m.type === 'energy_certificate' && file.mime !== 'application/pdf') bad('type', 'certificate_pdf', 'El certificado energético debe ser un PDF');
    const id = randomUUID();
    const key = `${propertyId}/${id}.${file.ext}`;
    const store = this.storage[m.visibility];
    await store.put(key, file.buffer, file.mime);
    try {
      return await tx(this.pool, async (db) => {
        const prop = await this.#property(db, propertyId, { lock: true });
        if (await this.#docCount(db, propertyId) >= this.limits.maxDocs) throw new HttpError(409, 'document_limit', `Máximo ${this.limits.maxDocs} documentos por inmueble`);
        const { rows: [{ next }] } = await db.query('SELECT COALESCE(max(sort_order), -1) + 1 AS next FROM marketing.property_documents WHERE property_id = $1', [propertyId]);
        const row = (await db.query(
          `INSERT INTO marketing.property_documents (id, property_id, doc_type, visibility, title, title_en, description, description_en, storage_key, original_filename, mime, size_bytes, sha256, sort_order, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
          [id, propertyId, m.type, m.visibility, m.title, m.titleEn ?? null, m.description ?? null, m.descriptionEn ?? null, key, safeFilename(filename), file.mime, file.buffer.length, file.sha256, next, actor?.id || null])).rows[0];
        await this.#touch(db, actor, propertyId);
        await audit({ actor, action: 'Documento de inmueble añadido', target: targetOf(prop), detail: `${m.type} · ${m.visibility}` }, db);
        return documentItem(row);
      });
    } catch (e) { await store.remove(key).catch(() => {}); throw e; }
  }

  async addDocumentLink(actor, propertyId, body = {}) {
    propertyId = uuidOr404(propertyId);
    const m = this.#docMeta({ visibility: 'public', ...body });
    if (!LINK_TYPES.includes(m.type)) bad('type', 'type_file_only', 'Solo los vídeos y las visitas virtuales se añaden como enlace');
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    if (!url || url.length > 500) bad('url', 'url_invalid', 'Introduce la dirección (URL https) del vídeo o la visita virtual');
    if (!isAllowedLink(url, this.env)) bad('url', 'url_not_allowed', 'Esa dirección no es https o no es de un servidor autorizado (YouTube, Vimeo, Matterport…)');
    return tx(this.pool, async (db) => {
      const prop = await this.#property(db, propertyId, { lock: true });
      if (await this.#docCount(db, propertyId) >= this.limits.maxDocs) throw new HttpError(409, 'document_limit', `Máximo ${this.limits.maxDocs} documentos por inmueble`);
      const { rows: [{ next }] } = await db.query('SELECT COALESCE(max(sort_order), -1) + 1 AS next FROM marketing.property_documents WHERE property_id = $1', [propertyId]);
      const row = (await db.query(
        `INSERT INTO marketing.property_documents (property_id, doc_type, visibility, title, title_en, description, description_en, external_url, sort_order, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [propertyId, m.type, m.visibility, m.title, m.titleEn ?? null, m.description ?? null, m.descriptionEn ?? null, new URL(url).toString(), next, actor?.id || null])).rows[0];
      await this.#touch(db, actor, propertyId);
      await audit({ actor, action: 'Documento de inmueble añadido', target: targetOf(prop), detail: `${m.type} · enlace` }, db);
      return documentItem(row);
    });
  }

  async #doc(db, id, { lock = false } = {}) {
    if (!isUuid(id)) throw notFound('Documento');
    const row = (await db.query(`SELECT * FROM marketing.property_documents WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [String(id).toLowerCase()])).rows[0];
    if (!row) throw notFound('Documento');
    return row;
  }

  async updateDocument(actor, id, body = {}) {
    const m = this.#docMeta(body, { partial: true });
    if ('type' in m) bad('type', 'type_immutable', 'El tipo no se puede cambiar: elimina el documento y añade otro');
    if (!Object.keys(m).length) bad(null, 'body_invalid', 'Nada que cambiar');
    let moved = null;
    const out = await tx(this.pool, async (db) => {
      const cur = await this.#doc(db, id, { lock: true });
      const prop = await this.#property(db, cur.property_id);
      const visibility = m.visibility ?? cur.visibility;
      if (PRIVATE_ONLY_TYPES.includes(cur.doc_type) && visibility !== 'private') bad('visibility', 'visibility_private_only', 'Este tipo de documento solo puede ser privado');
      // Cambiar la visibilidad cambia de contenedor: el archivo nunca queda en el contenedor equivocado.
      if (cur.storage_key && visibility !== cur.visibility) {
        this.#need();
        const data = await readAll(this.storage[cur.visibility], cur.storage_key);
        await this.storage[visibility].put(cur.storage_key, data, cur.mime);
        moved = { from: cur.visibility, key: cur.storage_key };
      }
      const sets = []; const params = [];
      const set = (col, v) => { params.push(v); sets.push(`${col} = $${params.length}`); };
      if (m.title !== undefined) set('title', m.title);
      if (m.titleEn !== undefined) set('title_en', m.titleEn);
      if (m.description !== undefined) set('description', m.description);
      if (m.descriptionEn !== undefined) set('description_en', m.descriptionEn);
      if (m.visibility !== undefined) set('visibility', visibility);
      params.push(cur.id);
      try {
        const row = (await db.query(`UPDATE marketing.property_documents SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`, params)).rows[0];
        await this.#touch(db, actor, cur.property_id);
        await audit({ actor, action: 'Documento de inmueble modificado', target: targetOf(prop), detail: `${cur.id}: ${Object.keys(body).join(', ')}${visibility !== cur.visibility ? ` (${cur.visibility} → ${visibility})` : ''}` }, db);
        return documentItem(row);
      } catch (e) {
        if (moved) await this.storage[visibility].remove(cur.storage_key).catch(() => {});
        moved = null;
        throw e;
      }
    });
    if (moved) await this.storage[moved.from].remove(moved.key).catch(() => {});
    return out;
  }

  async reorderDocuments(actor, propertyId, ids) {
    propertyId = uuidOr404(propertyId);
    if (!Array.isArray(ids) || ids.length > 200 || ids.some((i) => !isUuid(i)) || new Set(ids).size !== ids.length) bad('ids', 'ids_invalid', 'Orden no válido');
    return tx(this.pool, async (db) => {
      const prop = await this.#property(db, propertyId, { lock: true });
      const cur = (await db.query('SELECT id FROM marketing.property_documents WHERE property_id = $1 ORDER BY sort_order, created_at, id', [propertyId])).rows.map((r) => r.id);
      const wanted = ids.map((i) => i.toLowerCase());
      if (wanted.some((i) => !cur.includes(i))) throw new HttpError(409, 'stale_order', 'Algún documento ya no existe: recarga la lista');
      const order = [...wanted, ...cur.filter((i) => !wanted.includes(i))];
      await db.query('UPDATE marketing.property_documents d SET sort_order = v.ord FROM unnest($2::uuid[], $3::int[]) AS v(id, ord) WHERE d.id = v.id AND d.property_id = $1', [propertyId, order, order.map((_x, i) => i)]);
      await this.#touch(db, actor, propertyId);
      await audit({ actor, action: 'Documentos de inmueble reordenados', target: targetOf(prop), detail: `${order.length} documentos` }, db);
      return order;
    });
  }

  async removeDocument(actor, id) {
    const cur = await tx(this.pool, async (db) => {
      const d = await this.#doc(db, id, { lock: true });
      const prop = await this.#property(db, d.property_id);
      await db.query('DELETE FROM marketing.property_documents WHERE id = $1', [d.id]);
      await this.#touch(db, actor, d.property_id);
      await audit({ actor, action: 'Documento de inmueble eliminado', target: targetOf(prop), detail: `${d.doc_type} · ${d.visibility}` }, db);
      return d;
    });
    if (cur.storage_key && this.storage) await this.storage[cur.visibility].remove(cur.storage_key).catch(() => {});
    return { ok: true };
  }

  /**
   * Un archivo de documento. `publicOnly`: solo documentos públicos de inmuebles visibles.
   * Un documento privado NO sale por ninguna ruta pública, sea cual sea su id.
   */
  async openDocument(id, { publicOnly }) {
    this.#need();
    if (!isUuid(id)) throw notFound('Documento');
    const row = (await this.pool.query(
      `SELECT d.*, p.status FROM marketing.property_documents d JOIN marketing.properties p ON p.id = d.property_id WHERE d.id = $1`, [String(id).toLowerCase()])).rows[0];
    if (!row || !row.storage_key) throw notFound('Documento');
    if (publicOnly && (row.visibility !== 'public' || !PUBLIC_STATUSES.includes(row.status))) throw notFound('Documento');
    const f = await this.storage[row.visibility].get(row.storage_key).catch((e) => { if (e?.code === 'ENOENT' || e?.statusCode === 404) throw notFound('Documento'); throw e; });
    return { ...f, mime: row.mime, name: row.original_filename || `documento.${row.mime === 'application/pdf' ? 'pdf' : 'webp'}`, visibility: row.visibility };
  }
}
