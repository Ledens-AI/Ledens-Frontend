import { audit } from '../db/audit.js';
import { PresupuestoError, isUuid } from './service.js';
import { canonUnit, parseProducto, purchaseUnit } from './materialesParse.js';

// Catálogo de materiales (migration 054). Cada producto comprado y segregado de
// una factura —línea de ledens.invoice_lines clasificada como materiales— es un
// material, único por (proveedor, código del proveedor): el SKU de Obramat, la
// referencia de Leroy Merlin… Sin código, por el texto de su descripción. Guarda
// la descripción, las medidas y el contenido que se leen de ella, y cada compra
// con su precio unitario sin IVA. Las recetas de las partidas (recetas.js) se
// enlazan a un material y su precio da el coste de materiales por unidad de
// partida. Los precios y las compras los ve solo un administrador; el resto del
// equipo ve el material (qué es) sin lo que cuesta.
const fail = (status, message) => { throw new PresupuestoError(status, message); };
const PAGE = 50;
const VAT = 1.21;
const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const str = (v) => (v == null ? null : String(Number(v)));
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const FOLD = (e) => `translate(lower(${e}),'áàäâãéèëêíìïîóòöôõúùüûñç','aaaaaeeeeiiiiooooouuuunc')`;

// Qué líneas de factura son material del catálogo: la línea de una factura de
// compra (Pagar) cuyo registro financiero es un material válido. Se excluyen el
// resumen «pendiente de desglose» (línea 10000), los depósitos y servicios de
// Obramat, el anticipo (código 99999991) y las devoluciones (cantidad ≤ 0).
const LINES_FROM = `ledens.invoice_lines il JOIN ledens.financial_records f ON f.invoice_line_id=il.id JOIN ledens.documents d ON d.id=il.document_id`;
const VALID = `f.source_valid AND f.status<>'excluded' AND f.category='materials' AND d.tipo='Pagar' AND il.line_number<10000
  AND (il.quantity IS NULL OR il.quantity>0) AND coalesce(il.evidence->>'kind','')<>'document_review_envelope'
  AND coalesce(il.evidence->>'line_kind','product')='product' AND coalesce(il.evidence->>'product_code','')<>'99999991'`;

export const supplierKey = (taxId, name) => {
  let nif = String(taxId || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (nif.length > 9 && nif.startsWith('ES')) nif = nif.slice(2);
  if (nif.length >= 5) return nif;
  const n = norm(name);
  return n ? `nombre:${n}` : 'desconocido';
};

// El código del producto tal como lo imprime el proveedor (sin espacios sobrantes).
const cleanCode = (c) => { const s = String(c ?? '').replace(/\s+/g, ' ').trim(); return s && s.length <= 100 ? s : null; };

// Obramat y Leroy Merlin imprimen a veces su referencia al final de la descripción
// («SACO RAFIA 25KG 10983882») y otras veces en la columna de código: sin código en
// la línea, el número de 7 a 10 cifras que cierra el texto es el código, para que
// el mismo producto no sea dos materiales.
export const codigoEnTexto = (description) => {
  const m = /(?:^|[\s\-–:#])(\d{7,10})\s*$/.exec(String(description || '').trim());
  return m ? m[1] : null;
};

// ── Precio ──────────────────────────────────────────────────────────────────
// El precio de un material es por unidad de compra. Una receta puede pedirlo en
// esa unidad (0,3 sacos) o en lo que trae (1,05 m² de una caja de 1,44 m²): en el
// segundo caso el precio es el de la unidad de compra ÷ lo que trae.
export function precioPorUnidad(m, unit) {
  if (m?.last_net == null) return { falta: 'sin_compras' };
  const u = canonUnit(unit);
  let div = null; let basis = null;
  if (u && m.content_qty != null && canonUnit(m.content_unit) === u) { div = Number(m.content_qty); basis = 'contenido'; }
  else if (u && canonUnit(m.purchase_unit) === u) { div = 1; basis = 'compra'; }
  if (!div) return { falta: 'unidad' };
  const p = (v) => (v == null ? null : Number(v) / div);
  return { basis, net: p(m.last_net), min: p(m.min_net), max: p(m.max_net), ivaEstimado: !!m.last_iva_estimado };
}

// Coste de una fila de receta por unidad de partida: cantidad × (1 + merma) × precio.
export function costeFila(m, quantity, wastePct, unit) {
  const p = precioPorUnidad(m, unit);
  if (p.falta) return { falta: p.falta };
  const k = Number(quantity) * (1 + Number(wastePct || 0) / 100);
  return { net: round(k * p.net), min: round(k * p.min), max: round(k * p.max), unitNet: round(p.net), basis: p.basis, ivaEstimado: p.ivaEstimado };
}

// Suma del coste de las filas con precio; `sinPrecio` cuenta las que no lo tienen.
export function resumenCoste(rows) {
  let net = 0; let min = 0; let max = 0; let conPrecio = 0; let ivaEstimado = false;
  for (const r of rows) {
    const c = r.coste;
    if (!c || c.falta) continue;
    net += c.net; min += c.min; max += c.max; conPrecio += 1; ivaEstimado ||= c.ivaEstimado;
  }
  return { net: round(net, 2), min: round(min, 2), max: round(max, 2), conPrecio, sinPrecio: rows.length - conPrecio, ivaEstimado };
}

// ── Salida ──────────────────────────────────────────────────────────────────
// Un material como lo ve la pantalla. `prices`: solo administradores.
export function materialOut(r, { prices = false } = {}) {
  const out = {
    id: r.id,
    supplier: { key: r.supplier_key, name: r.supplier_name, taxId: r.supplier_tax_id },
    code: r.supplier_code,
    name: r.display_name || r.name,
    originalName: r.name,
    purchaseUnit: r.purchase_unit,
    content: r.content_qty == null ? null : { qty: str(r.content_qty), unit: r.content_unit },
    dims: r.dims || {},
    manual: r.manual || [],
    notes: r.notes,
    active: r.active,
    purchases: r.purchases,
    totalQty: str(r.total_qty),
    firstPurchaseOn: r.first_purchase_on,
    lastPurchaseOn: r.last_purchase_on,
  };
  if (prices) out.price = { lastNet: str(r.last_net), lastGross: str(r.last_gross), avgNet: str(r.avg_net), minNet: str(r.min_net), maxNet: str(r.max_net), ivaEstimado: !!r.last_iva_estimado };
  return out;
}

const compraOut = (r) => ({
  id: r.id, documentId: r.document_id, documentNumber: r.document_number, date: r.document_on, line: r.line_number, description: r.description, code: r.product_code,
  quantity: str(r.quantity), unit: r.unit, net: str(r.net_amount), vat: str(r.vat_amount), gross: str(r.gross_amount),
  unitNet: str(r.unit_net), unitGross: str(r.unit_gross), ivaEstimado: r.iva_estimado, evidence: r.evidence || {},
});

const STATS_SQL = `UPDATE materiales m SET purchases=s.n, total_qty=s.q, first_purchase_on=s.first_on, last_purchase_on=s.last_on,
    last_net=s.last_net, last_gross=s.last_gross, last_iva_estimado=coalesce(s.last_iva,false), avg_net=s.avg_net, min_net=s.min_net, max_net=s.max_net, updated_at=now()
  FROM (SELECT m2.id, count(c.id)::int n, coalesce(sum(c.quantity),0) q, min(c.document_on) first_on, max(c.document_on) last_on,
      (array_agg(c.unit_net ORDER BY c.document_on DESC NULLS LAST, c.created_at DESC) FILTER (WHERE c.unit_net IS NOT NULL))[1] last_net,
      (array_agg(c.unit_gross ORDER BY c.document_on DESC NULLS LAST, c.created_at DESC) FILTER (WHERE c.unit_gross IS NOT NULL))[1] last_gross,
      (array_agg(c.iva_estimado ORDER BY c.document_on DESC NULLS LAST, c.created_at DESC) FILTER (WHERE c.unit_net IS NOT NULL))[1] last_iva,
      sum(c.unit_net*c.quantity) FILTER (WHERE c.unit_net IS NOT NULL AND c.quantity>0) / nullif(sum(c.quantity) FILTER (WHERE c.unit_net IS NOT NULL AND c.quantity>0),0) avg_net,
      min(c.unit_net) min_net, max(c.unit_net) max_net
    FROM materiales m2 LEFT JOIN material_compras c ON c.material_id=m2.id WHERE m2.id=ANY($1::uuid[]) GROUP BY m2.id) s
  WHERE m.id=s.id`;

// Une los materiales que son el mismo producto: uno sin código cuya descripción
// termina en el código de otro (o en uno que aún no tiene material) pasa a ser ese
// material. Compras y recetas se llevan al material con código; si una partida ya
// tenía enlazado ambos, queda solo el del código. Idempotente.
export async function unirDuplicados(c) {
  const sin = (await c.query("SELECT id, supplier_key, name FROM materiales WHERE supplier_code IS NULL ORDER BY created_at, id")).rows;
  const touched = new Set(); let unidos = 0;
  for (const m of sin) {
    const code = codigoEnTexto(m.name);
    if (!code) continue;
    const target = (await c.query('SELECT id FROM materiales WHERE supplier_key=$1 AND identity=$2', [m.supplier_key, `codigo:${code}`])).rows[0];
    if (!target) {
      await c.query("UPDATE materiales SET supplier_code=$2, identity=$3, updated_at=now() WHERE id=$1", [m.id, code, `codigo:${code}`]);
      await c.query('UPDATE material_compras SET product_code=coalesce(product_code,$2) WHERE material_id=$1', [m.id, code]);
      touched.add(m.id);
      continue;
    }
    await c.query('UPDATE material_compras SET material_id=$2, product_code=coalesce(product_code,$3) WHERE material_id=$1', [m.id, target.id, code]);
    await c.query(`UPDATE partida_materiales SET material_id=$2 WHERE material_id=$1
      AND NOT EXISTS (SELECT 1 FROM partida_materiales p2 WHERE p2.base_code=partida_materiales.base_code AND p2.material_id=$2)`, [m.id, target.id]);
    // Lo corregido a mano en el material sin código no se pierde si el otro no lo tenía corregido.
    await c.query(`UPDATE materiales t SET
        purchase_unit = CASE WHEN 'purchase_unit' = ANY(o.manual) AND NOT ('purchase_unit' = ANY(t.manual)) THEN o.purchase_unit ELSE t.purchase_unit END,
        content_qty = CASE WHEN 'content' = ANY(o.manual) AND NOT ('content' = ANY(t.manual)) THEN o.content_qty ELSE t.content_qty END,
        content_unit = CASE WHEN 'content' = ANY(o.manual) AND NOT ('content' = ANY(t.manual)) THEN o.content_unit ELSE t.content_unit END,
        manual = (SELECT coalesce(array_agg(DISTINCT x), '{}'::text[]) FROM unnest(coalesce(t.manual,'{}'::text[]) || coalesce(o.manual,'{}'::text[])) x),
        display_name = coalesce(t.display_name, o.display_name), notes = coalesce(t.notes, o.notes), active = t.active OR o.active, updated_at = now()
      FROM materiales o WHERE t.id=$2 AND o.id=$1`, [m.id, target.id]);
    await c.query('DELETE FROM materiales WHERE id=$1', [m.id]);
    touched.add(target.id); touched.delete(m.id); unidos += 1;
  }
  return { unidos, touched };
}

// Lleva al catálogo las líneas de factura nuevas y retira las compras cuya línea
// ya no es un material válido (excluida, reclasificada…). Idempotente; el catálogo
// solo crece desde las facturas: nunca toca ledens.*.
export async function syncMateriales(pool) {
  const have = (await pool.query("SELECT to_regclass('ledens.invoice_lines') il, to_regclass('ledens.financial_records') fr, to_regclass('ledens.documents') d")).rows[0];
  if (!have.il || !have.fr || !have.d) return { omitido: true, nuevas: 0, retiradas: 0, materiales: 0 };
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT pg_advisory_xact_lock(hashtext('materiales-sync'))");
    const touched = new Set();
    const unidos = await unirDuplicados(c);
    for (const id of unidos.touched) touched.add(id);
    const rows = (await c.query(`SELECT il.id invoice_line_id, il.document_id, il.line_number, il.description, il.quantity::float8 quantity, il.evidence,
        abs(coalesce(il.net_amount, f.net_amount))::float8 net, abs(coalesce(il.vat_amount, f.vat_amount))::float8 vat, abs(coalesce(f.gross_amount, il.gross_amount))::float8 gross,
        d.numerodocumento, d.document_on, d.tercero, d.niftercero
      FROM ${LINES_FROM} WHERE ${VALID} AND NOT EXISTS (SELECT 1 FROM material_compras mc WHERE mc.invoice_line_id=il.id)
      ORDER BY d.document_on NULLS FIRST, d.id, il.line_number`)).rows;
    for (const r of rows) {
      const description = String(r.description || '').replace(/\s+/g, ' ').trim();
      const ev = r.evidence || {};
      const code = cleanCode(ev.product_code) || codigoEnTexto(description);
      if (!code && !description) continue;
      const key = supplierKey(r.niftercero, r.tercero);
      const identity = code ? `codigo:${code}` : `texto:${norm(description)}`;
      const { dims, content } = parseProducto(description);
      const unit = purchaseUnit(ev.unit);
      const mat = (await c.query(`INSERT INTO materiales (supplier_key, supplier_name, supplier_tax_id, supplier_code, identity, name, purchase_unit, content_qty, content_unit, dims)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (supplier_key, identity) DO UPDATE SET
          supplier_name = excluded.supplier_name, name = excluded.name, updated_at = now(),
          purchase_unit = CASE WHEN 'purchase_unit' = ANY(materiales.manual) THEN materiales.purchase_unit ELSE excluded.purchase_unit END,
          content_qty = CASE WHEN 'content' = ANY(materiales.manual) OR excluded.content_qty IS NULL THEN materiales.content_qty ELSE excluded.content_qty END,
          content_unit = CASE WHEN 'content' = ANY(materiales.manual) OR excluded.content_unit IS NULL THEN materiales.content_unit ELSE excluded.content_unit END,
          dims = CASE WHEN 'dims' = ANY(materiales.manual) OR excluded.dims = '{}'::jsonb THEN materiales.dims ELSE excluded.dims END
        RETURNING id`, [key, String(r.tercero || '').trim() || 'Proveedor sin nombre', String(r.niftercero || '').trim() || null, code, identity, (description || code).slice(0, 1000), unit,
        content?.qty ?? null, content?.unit ?? null, JSON.stringify(dims)])).rows[0];
      touched.add(mat.id);
      const qty = r.quantity != null && r.quantity > 0 ? r.quantity : null;
      const netKnown = r.net != null && r.net > 0;
      const unitNet = qty ? (netKnown ? r.net / qty : r.gross ? r.gross / VAT / qty : null) : null;
      const unitGross = qty && r.gross ? r.gross / qty : null;
      await c.query(`INSERT INTO material_compras (material_id, invoice_line_id, document_id, document_number, document_on, line_number, description, product_code, quantity, unit,
          net_amount, vat_amount, gross_amount, unit_net, unit_gross, iva_estimado, evidence)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (invoice_line_id) DO NOTHING`,
      [mat.id, r.invoice_line_id, r.document_id, r.numerodocumento, r.document_on, r.line_number, description, code, qty, ev.unit || null,
        netKnown ? round(r.net) : null, r.vat != null ? round(r.vat) : null, r.gross != null ? round(r.gross) : null,
        unitNet == null ? null : round(unitNet), unitGross == null ? null : round(unitGross), unitNet != null && !netKnown, JSON.stringify(ev)]);
    }
    const gone = (await c.query(`DELETE FROM material_compras mc WHERE NOT EXISTS (SELECT 1 FROM ${LINES_FROM} WHERE ${VALID} AND il.id=mc.invoice_line_id) RETURNING mc.material_id`)).rows;
    for (const g of gone) touched.add(g.material_id);
    if (touched.size) await c.query(STATS_SQL, [[...touched]]);
    await c.query('COMMIT');
    return { nuevas: rows.length, retiradas: gone.length, unidos: unidos.unidos, materiales: touched.size };
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

// La pantalla pide el catálogo a menudo; se pone al día como mucho cada 5 minutos.
const STALE_MS = 5 * 60 * 1000;
let lastSync = 0;
let syncing = null;
export function resetSyncCache() { lastSync = 0; syncing = null; }
async function freshen(pool, force = false) {
  if (!force && Date.now() - lastSync < STALE_MS) return null;
  if (!syncing) syncing = syncMateriales(pool).then((r) => { lastSync = Date.now(); return r; }).finally(() => { syncing = null; });
  return syncing;
}

export class MaterialesService {
  constructor(pool, user) { this.pool = pool; this.user = user; }

  admin() { if (this.user?.role !== 'admin') fail(403, 'Solo un administrador modifica el catálogo de materiales'); }
  team() { if (!['admin', 'jefe'].includes(this.user?.role)) fail(403, 'Solo el equipo ve el catálogo de materiales'); }
  get prices() { return this.user?.role === 'admin'; }
  actor() { return { id: this.user.id, name: this.user.name || this.user.email }; }

  // Se pone al día desde las facturas; un fallo no impide ver lo ya guardado.
  async refresh(force = false) {
    try { return await freshen(this.pool, force); } catch (e) { console.error('[materiales] sincronización fallida', e); return null; }
  }

  async sincronizar() {
    this.admin();
    const r = await freshen(this.pool, true) || { nuevas: 0, retiradas: 0, materiales: 0 };
    if (r.nuevas || r.retiradas || r.unidos) {
      await audit({ actor: this.actor(), action: 'Catálogo de materiales sincronizado', target: { id: null, label: 'Materiales' }, detail: `${r.nuevas} líneas nuevas · ${r.retiradas} compras retiradas · ${r.unidos || 0} duplicados unidos · ${r.materiales} materiales afectados` });
    }
    return r;
  }

  where({ q, proveedor, activos }) {
    const w = []; const p = [];
    if (q && String(q).trim()) {
      const terms = norm(q).split(' ').filter(Boolean).slice(0, 6);
      for (const t of terms) { p.push(`%${t.replace(/[%_\\]/g, '\\$&')}%`); w.push(`${FOLD("concat_ws(' ',m.name,m.display_name,m.supplier_code,m.supplier_name)")} LIKE $${p.length}`); }
    }
    if (proveedor) { p.push(String(proveedor)); w.push(`m.supplier_key=$${p.length}`); }
    if (activos) w.push('m.active');
    return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', params: p };
  }

  async list({ q, proveedor, pagina } = {}) {
    this.team();
    await this.refresh();
    const page = Math.max(1, parseInt(pagina, 10) || 1);
    const { sql, params } = this.where({ q, proveedor });
    const total = (await this.pool.query(`SELECT count(*)::int n FROM materiales m ${sql}`, params)).rows[0].n;
    const rows = (await this.pool.query(`SELECT m.* FROM materiales m ${sql} ORDER BY m.purchases DESC, m.last_purchase_on DESC NULLS LAST, lower(coalesce(m.display_name,m.name)) LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, params)).rows;
    const proveedores = (await this.pool.query('SELECT supplier_key key, max(supplier_name) name, count(*)::int n FROM materiales GROUP BY supplier_key ORDER BY count(*) DESC, 2 LIMIT 100')).rows;
    return { materiales: rows.map((r) => materialOut(r, { prices: this.prices })), total, page, pageSize: PAGE, proveedores, precios: this.prices };
  }

  // Búsqueda corta para elegir un material al hacer una receta.
  async buscar({ q } = {}) {
    this.team();
    await this.refresh();
    const { sql, params } = this.where({ q, activos: true });
    const rows = (await this.pool.query(`SELECT m.* FROM materiales m ${sql} ORDER BY m.purchases DESC, lower(coalesce(m.display_name,m.name)) LIMIT 20`, params)).rows;
    return { materiales: rows.map((r) => materialOut(r, { prices: this.prices })) };
  }

  async load(db, id) {
    if (!isUuid(id)) fail(404, 'Material no encontrado');
    const r = (await db.query('SELECT * FROM materiales WHERE id=$1', [id])).rows[0];
    if (!r) fail(404, 'Material no encontrado');
    return r;
  }

  async get(id) {
    this.team();
    const m = await this.load(this.pool, id);
    const usos = (await this.pool.query(`SELECT pm.base_code code, pm.quantity::text quantity, pm.unit, pm.waste_pct::text waste, (SELECT w.name FROM ledens.work_items w WHERE w.id_partida=pm.base_code ORDER BY w.id LIMIT 1) name
      FROM partida_materiales pm WHERE pm.material_id=$1 ORDER BY pm.base_code`, [id]).catch(() => ({ rows: [] }))).rows;
    const out = { material: materialOut(m, { prices: this.prices }), usos: usos.map((u) => ({ code: u.code, name: u.name, quantity: u.quantity, unit: u.unit, wastePct: u.waste })) };
    if (this.prices) out.compras = (await this.pool.query('SELECT * FROM material_compras WHERE material_id=$1 ORDER BY document_on DESC NULLS LAST, created_at DESC LIMIT 200', [id])).rows.map(compraOut);
    return out;
  }

  // Corrige a mano lo que la lectura de la descripción no acierta. Lo corregido
  // queda en `manual` y la sincronización no lo vuelve a tocar.
  async update(id, body = {}) {
    this.admin();
    const has = (k) => body[k] !== undefined;
    const text = (v, field, max) => { if (v == null || String(v).trim() === '') return null; const s = String(v).trim(); if (s.length > max) fail(400, `${field}: máximo ${max} caracteres`); return s; };
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const cur = (await c.query('SELECT * FROM materiales WHERE id=$1 FOR UPDATE', [isUuid(id) ? id : null])).rows[0];
      if (!cur) fail(404, 'Material no encontrado');
      const manual = new Set(cur.manual || []);
      const next = { display_name: cur.display_name, notes: cur.notes, active: cur.active, purchase_unit: cur.purchase_unit, content_qty: cur.content_qty, content_unit: cur.content_unit };
      const changes = [];
      if (has('displayName')) { next.display_name = text(body.displayName, 'Nombre', 200); changes.push('nombre'); }
      if (has('notes')) { next.notes = text(body.notes, 'Observaciones', 500); changes.push('observaciones'); }
      if (has('active')) { if (typeof body.active !== 'boolean') fail(400, 'Activo no válido'); next.active = body.active; changes.push(body.active ? 'activado' : 'desactivado'); }
      if (has('purchaseUnit')) {
        const u = text(body.purchaseUnit, 'Unidad de compra', 20);
        if (!u) fail(400, 'Falta la unidad de compra');
        next.purchase_unit = u; manual.add('purchase_unit'); changes.push(`unidad de compra ${u}`);
      }
      if (has('contentQty') || has('contentUnit')) {
        const qRaw = has('contentQty') ? body.contentQty : cur.content_qty;
        const uRaw = has('contentUnit') ? body.contentUnit : cur.content_unit;
        if ((qRaw == null || qRaw === '') && (uRaw == null || uRaw === '')) { next.content_qty = null; next.content_unit = null; changes.push('sin contenido'); }
        else {
          const s = String(qRaw ?? '').trim().replace(/\s/g, '');
          const n = Number(/,/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s);
          const u = text(uRaw, 'Unidad del contenido', 20);
          if (!Number.isFinite(n) || n <= 0 || n > 1e8 || !u) fail(400, 'El contenido necesita una cantidad mayor que 0 y su unidad');
          next.content_qty = n; next.content_unit = u; changes.push(`contenido ${n} ${u}`);
        }
        manual.add('content');
      }
      if (!changes.length) fail(400, 'No hay cambios');
      await c.query(`UPDATE materiales SET display_name=$2, notes=$3, active=$4, purchase_unit=$5, content_qty=$6, content_unit=$7, manual=$8, updated_at=now() WHERE id=$1`,
        [id, next.display_name, next.notes, next.active, next.purchase_unit, next.content_qty, next.content_unit, [...manual]]);
      await audit({ actor: this.actor(), action: 'Material del catálogo modificado', target: { id: null, label: cur.supplier_code || cur.name.slice(0, 80) },
        detail: `${cur.supplier_name} · ${cur.supplier_code || 'sin código'} · ${cur.name.slice(0, 120)} · ${changes.join(', ')}` }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    return this.get(id);
  }
}
