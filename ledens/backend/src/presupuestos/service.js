import { audit } from '../db/audit.js';
import { createInBase } from './propuestas.js';
import { unitKey } from './catalog.js';

// Presupuestos para clientes y seguimiento de obra (migration 020). One
// service per request, built with the effective user (after «Ver como»).
// Who may do what is decided here, never by the frontend:
//  - admin: everything;
//  - jefe: only presupuestos assigned to them (jefe_id) — edit and send versions,
//    create ampliaciones, set dates and declare production;
//  - client: only their own presupuestos, never drafts — approve, ask for
//    changes, reject and comment on the version he was sent.
// Amounts: prices net of VAT, one VAT rate per version. A line counts when it
// is confirmada/condicionada, or a decision/opcion the client selected.
export class PresupuestoError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new PresupuestoError(status, message); };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
export const KINDS = ['confirmada', 'condicionada', 'decision', 'opcion'];
// A line removed from an approved presupuesto (removed_at, migration 048) never counts, not even as optional.
const COUNTED = "(l.removed_at IS NULL AND (l.kind IN ('confirmada','condicionada') OR l.selected))";
const OPTIONAL = "(l.removed_at IS NULL AND NOT (l.kind IN ('confirmada','condicionada') OR l.selected))";
// Line amounts are summed unrounded and only totals are rounded, so net prices
// converted from VAT-inclusive ones add back up to the original total.
const LINE = 'l.quantity*l.unit_price';
const LAST_EXECUTED = '(SELECT pr.executed FROM presupuesto_produccion pr WHERE pr.partida_id=l.id ORDER BY pr.id DESC LIMIT 1)';

// Money in (unrounded) cents; rounded to whole cents only when shown as "1234.56".
const cents = (v) => Number(v || 0) * 100;
const money = (c) => (Math.round(c) / 100).toFixed(2);
// VAT on the unrounded base: a VAT-inclusive spreadsheet total comes back exactly.
const vatOf = (baseCents, rate) => Math.round(baseCents * Number(rate) / 100);
const pct = (part, whole) => (whole > 0 ? Math.round(part / whole * 1000) / 10 : 0);
// "1234.5" → "1.234,50 €", for texts the client reads in the conversation.
const eurText = (v) => `${Number(v).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' })} €`;

// Descuento sobre el total de una versión (migration 053): a percentage of its
// base or a fixed amount without VAT, taken from the sum of the lines that
// count (unrounded cents) and never more than it. VAT goes on what is left.
export const DISCOUNT_TYPES = ['porcentaje', 'importe'];
export function discountCents(baseCents, type, value) {
  const b = Math.max(0, Number(baseCents) || 0);
  if (!DISCOUNT_TYPES.includes(type) || !(Number(value) > 0)) return 0;
  return Math.min(b, type === 'porcentaje' ? b * Number(value) / 100 : Math.round(Number(value) * 100));
}
const discountLabel = (d) => (d?.type ? `${d.type === 'porcentaje' ? `${String(Number(d.value)).replace('.', ',')} %` : eurText(d.value)}${d.concept ? ` (${d.concept})` : ''}` : 'sin descuento');

// The optional / pending-decision lines chosen on approval.
const selection = (selected = []) => {
  if (!Array.isArray(selected) || selected.length > 1000 || !selected.every(isUuid)) fail(400, 'Selección de partidas no válida');
  return selected;
};
const text = (v, field, { max, required } = {}) => {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
    if (required) fail(400, `Falta ${field}`);
    return null;
  }
  if (typeof v !== 'string') fail(400, `${field} no válido`);
  const t = v.trim();
  if (t.length > max) fail(400, `${field}: máximo ${max} caracteres`);
  return t;
};
const decimal = (v, field, decimals, { allowZero } = {}) => {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  if (!new RegExp(`^\\d{1,11}(\\.\\d{1,${decimals}})?$`).test(s)) fail(400, `${field} no válido`);
  if (!allowZero && Number(s) === 0) fail(400, `${field} debe ser mayor que cero`);
  return s;
};
const date = (v, field) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z'))) fail(400, `${field} no válida`);
  return v;
};

// Chapters and lines as sent by the editor: validated whole, before any write.
export function parseContent(body) {
  const vatRate = body.vatRate === undefined ? '21' : decimal(body.vatRate, 'Tipo de IVA', 2, { allowZero: true });
  if (Number(vatRate) >= 100) fail(400, 'Tipo de IVA no válido');
  const notes = text(body.notes, 'Condiciones y exclusiones', { max: 5000 });
  const chapters = body.chapters ?? [];
  if (!Array.isArray(chapters) || chapters.length > 50) fail(400, 'Capítulos no válidos (máximo 50)');
  let lines = 0;
  const parsed = chapters.map((c, ci) => {
    const name = text(c?.name, `Nombre del capítulo ${ci + 1}`, { max: 200, required: true });
    if (!Array.isArray(c.items) || c.items.length > 200) fail(400, `Partidas del capítulo «${name}» no válidas`);
    lines += c.items.length;
    return {
      name,
      items: c.items.map((i, ii) => {
        const where = `partida ${ci + 1}.${ii + 1}`;
        const kind = i?.kind ?? 'confirmada';
        if (!KINDS.includes(kind)) fail(400, `Tipo de la ${where} no válido`);
        return {
          code: text(i.code, `Código de la ${where}`, { max: 40 }),
          name: text(i.name, `Nombre de la ${where}`, { max: 300, required: true }),
          description: text(i.description, `Descripción de la ${where}`, { max: 4000 }),
          unit: text(i.unit, `Unidad de la ${where}`, { max: 20, required: true }),
          quantity: decimal(i.quantity, `Cantidad de la ${where}`, 3),
          unitPrice: decimal(i.unitPrice, `Precio de la ${where}`, 6, { allowZero: true }),
          kind,
          // A line of the agent still waiting for the person to choose its partida is never saved.
          ...(i.pendingChoice ? fail(400, `Elige la partida de la ${where}: una de la base o crea una nueva`) : {}),
          baseCode: text(i.baseCode, `Partida de la base de la ${where}`, { max: 40 }),
          materialChoices: parseChoices(i.materialChoices),
          annotations: parseAnnotations(i.annotations, where),
          proposal: parseProposal(i.proposal, where),
        };
      }),
    };
  });
  if (lines > 1000) fail(400, 'Demasiadas partidas (máximo 1000)');
  const discount = parseDiscount(body.discount);
  // A fixed amount is checked against the lines that count until the client chooses options.
  if (discount?.type === 'importe') {
    const base = parsed.reduce((a, c) => a + c.items.reduce((b, i) => b + (['confirmada', 'condicionada'].includes(i.kind) ? cents(i.quantity) * Number(i.unitPrice) : 0), 0), 0);
    checkDiscountAmount(discount, base);
  }
  return { vatRate, notes, discount, chapters: parsed, sourceFile: text(body.sourceFile, 'Archivo de origen', { max: 200 }) };
}

// { <partida_materiales.id>: <materiales.id> } of a line (migration 057); anything else is dropped.
// Whether each choice is one of the material's options is checked when it is used.
export function parseChoices(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v).slice(0, 30)) if (isUuid(k) && isUuid(x)) out[k] = x;
  return out;
}

// { type: 'porcentaje' | 'importe', value, concept? } or null (no discount).
export function parseDiscount(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'object' || Array.isArray(v)) fail(400, 'Descuento no válido');
  if (v.type === undefined || v.type === null || v.type === '') return null;
  if (!DISCOUNT_TYPES.includes(v.type)) fail(400, 'Tipo de descuento no válido: porcentaje o importe');
  const value = decimal(v.value, v.type === 'porcentaje' ? 'Porcentaje de descuento' : 'Importe del descuento', 2);
  if (v.type === 'porcentaje' && Number(value) >= 100) fail(400, 'El porcentaje de descuento debe ser menor que 100');
  return { type: v.type, value, concept: text(v.concept, 'Concepto del descuento', { max: 200 }) };
}
function checkDiscountAmount(discount, baseCents) {
  if (discount?.type === 'importe' && Math.round(Number(discount.value) * 100) > Math.round(baseCents)) {
    fail(400, `El descuento (${eurText(discount.value)}) supera la base imponible del presupuesto (${eurText(Math.round(baseCents) / 100)})`);
  }
}

// Notes about how a line relates to the base de partidas (catalog.js), team only.
export const ANNOTATION_TYPES = ['precio', 'codigo', 'traduccion', 'nueva', 'base', 'nota'];
function parseAnnotations(v, where) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > 20) fail(400, `Anotaciones de la ${where} no válidas`);
  return v.map((a) => {
    if (!a || !ANNOTATION_TYPES.includes(a.type)) fail(400, `Anotación de la ${where} no válida`);
    return { type: a.type, text: text(a.text, `Anotación de la ${where}`, { max: 1000, required: true }) };
  });
}
// A proposed new partida for the base, when no partida covers the line.
function parseProposal(v, where) {
  if (v == null) return null;
  if (typeof v !== 'object') fail(400, `Partida propuesta de la ${where} no válida`);
  return {
    name: text(v.name, `Nombre de la partida propuesta (${where})`, { max: 300, required: true }),
    definition: text(v.definition, `Definición de la partida propuesta (${where})`, { max: 4000 }),
    unit: text(v.unit, `Unidad de la partida propuesta (${where})`, { max: 20, required: true }),
    priceInclVat: v.priceInclVat == null || v.priceInclVat === '' ? null : decimal(String(v.priceInclVat), `Precio de la partida propuesta (${where})`, 6, { allowZero: true }),
    categoryCode: text(v.categoryCode, 'Categoría', { max: 20 }),
    categoryName: text(v.categoryName, 'Categoría', { max: 200 }),
    nearestCode: text(v.nearestCode, 'Partida más próxima', { max: 40 }),
    reason: text(v.reason, 'Motivo', { max: 1000 }),
  };
}

// A project of Gestión financiera is open unless its status (ledens.project_statuses,
// owned by the accounting import) says it is finished: closed, finished, cancelled,
// archived, lost… A project with no status counts as open.
const CLOSED_STATUS = /cerrad|finaliz|terminad|acabad|complet|cancel|anulad|archiv|perdid|rechaz|descart|entregad|closed|finish|done|lost/i;
export function projectIsOpen(code, name) {
  return !CLOSED_STATUS.test(`${code || ''} ${name || ''}`);
}

export class PresupuestosService {
  constructor(pool, user) { this.pool = pool; this.user = user; }

  async tx(fn) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  get isClient() { return this.user.role === 'client'; }
  isTeam(p) { return this.user.role === 'admin' || (this.user.role === 'jefe' && p.jefe_id === this.user.id); }
  actor() { return { id: this.user.id, name: this.user.name || this.user.email }; }

  // Row-level visibility, as SQL on presupuestos alias p. $1 is always the user id.
  visibleSql() {
    if (this.user.role === 'admin') return '($1::uuid IS NOT NULL)';
    if (this.user.role === 'jefe') return 'p.jefe_id=$1';
    // The titular client, or one invited to the obra (obra_clientes, migration 023: they see it, only the titular decides).
    // A password registration that claimed a pending client row sees nothing until the email is proven (migration 024).
    if (this.user.role === 'client') return "(p.client_id=$1 OR EXISTS (SELECT 1 FROM obra_clientes oc WHERE oc.presupuesto_id=coalesce(p.parent_id, p.id) AND oc.user_id=$1)) AND EXISTS (SELECT 1 FROM presupuesto_versiones x WHERE x.presupuesto_id=p.id AND x.status<>'draft') AND NOT EXISTS (SELECT 1 FROM users me WHERE me.id=$1 AND me.access_held AND NOT me.email_verified)";
    return 'false';
  }
  versionFilter() { return this.isClient ? "AND v.status<>'draft'" : ''; }

  async load(db, id, { lock } = {}) {
    if (!isUuid(id)) fail(404, 'Presupuesto no encontrado');
    const p = (await db.query(`SELECT p.* FROM presupuestos p WHERE p.id=$2 AND ${this.visibleSql()}${lock ? ' FOR UPDATE' : ''}`, [this.user.id, id])).rows[0];
    if (!p) fail(404, 'Presupuesto no encontrado');
    return p;
  }
  async latest(db, id, { sentOnly } = {}) {
    return (await db.query(`SELECT * FROM presupuesto_versiones v WHERE v.presupuesto_id=$1 ${sentOnly ? "AND v.status<>'draft'" : ''} ORDER BY number DESC LIMIT 1`, [id])).rows[0] || null;
  }

  // Phase as the list shows it: borrador (team only), pendiente, cambios,
  // rechazado, aprobado, en_curso (approved obra with a start date).
  phase(p, status) {
    if (status === 'approved') return !p.parent_id && p.start_date ? 'en_curso' : 'aprobado';
    return { draft: 'borrador', sent: 'pendiente', changes_requested: 'cambios', rejected: 'rechazado' }[status] || status;
  }

  // A version's figures. `subtotal` is the sum of the lines that count; `base`
  // (base imponible) is what is left after the discount, and VAT goes on it.
  // `d` is the version row (discount_type, discount_value, discount_concept).
  totals(base, optional, rate, d = {}) {
    const gross = cents(base);
    const b = gross - discountCents(gross, d.discount_type, d.discount_value), iva = vatOf(b, rate);
    return {
      subtotal: money(gross), discount: this.discountOf(d, Math.round(gross) - Math.round(b)),
      base: money(b), vat: money(iva), total: money(Math.round(b) + iva), optionalBase: money(cents(optional)), vatRate: String(Number(rate)),
    };
  }
  // The discount as the screens show it; `amount` in euros without VAT.
  discountOf(d, amountCents) {
    if (!d?.discount_type) return null;
    return { type: d.discount_type, value: String(Number(d.discount_value)), concept: d.discount_concept || null, amount: money(amountCents) };
  }

  async list() {
    const rows = (await this.pool.query(`
      WITH vis AS (SELECT p.* FROM presupuestos p WHERE ${this.visibleSql()}),
      cur AS (SELECT DISTINCT ON (v.presupuesto_id) v.* FROM presupuesto_versiones v JOIN vis ON vis.id=v.presupuesto_id
              WHERE true ${this.versionFilter()} ORDER BY v.presupuesto_id, v.number DESC)
      SELECT vis.id, vis.ref, vis.title, vis.address, vis.parent_id, par.ref parent_ref, par.title parent_title,
             vis.start_date::text, vis.end_date::text, vis.client_id, c.name client_name, c.email client_email,
             vis.jefe_id, j.name jefe_name, coalesce(par.project_id, vis.project_id) project_id, cur.id version_id, cur.number version_number, cur.status, cur.vat_rate,
             cur.discount_type, cur.discount_value::text discount_value, cur.discount_concept, cur.sent_at, cur.decided_at, cur.created_at version_created_at, t.base, t.optional
        FROM vis JOIN cur ON cur.presupuesto_id=vis.id
        JOIN users c ON c.id=vis.client_id LEFT JOIN users j ON j.id=vis.jefe_id
        LEFT JOIN presupuestos par ON par.id=vis.parent_id
        LEFT JOIN LATERAL (SELECT sum(${LINE}) FILTER (WHERE ${COUNTED}) base,
                                  sum(${LINE}) FILTER (WHERE ${OPTIONAL}) optional
                             FROM presupuesto_partidas l WHERE l.version_id=cur.id) t ON true
       ORDER BY coalesce(cur.sent_at, cur.created_at) DESC, vis.ref DESC`, [this.user.id])).rows;
    const obras = await this.obraTotals(rows.filter((r) => !r.parent_id && r.status === 'approved').map((r) => r.id));
    // The project (Gestión financiera) is internal: the team sees it, a client never does.
    const projects = this.isClient ? new Map() : await this.projectsById(rows.map((r) => r.project_id));
    return rows.map((r) => ({
      id: r.id, ref: r.ref, title: r.title, address: r.address,
      parent: r.parent_id ? { id: r.parent_id, ref: r.parent_ref, title: r.parent_title } : null,
      client: { id: r.client_id, name: r.client_name || r.client_email },
      jefe: r.jefe_id ? { id: r.jefe_id, name: r.jefe_name } : null,
      version: { id: r.version_id, number: r.version_number, status: r.status, sentAt: r.sent_at, decidedAt: r.decided_at },
      phase: this.phase(r, r.status), startDate: r.start_date, endDate: r.end_date,
      ...this.totals(r.base, r.optional, r.vat_rate, r),
      obra: obras.get(r.id) || null,
      ...(this.isClient ? {} : { project: projects.get(r.project_id) || null }),
      // A client invited to the obra (obra_clientes) sees it; only the titular decides.
      decides: !this.isClient || r.client_id === this.user.id,
    }));
  }

  // «Analizar existentes» for an ampliación read from a PDF: each line of the
  // draft against what the obra already has approved (root + approved
  // ampliaciones, the lines that count). Same partida = same code or same base
  // partida (PA-###) or the same name, always with the same unit. A line is
  // «existente» when the approved quantity still unclaimed covers it,
  // «exceso» when it asks for more (only the difference is new) and «nueva»
  // when nothing matches. Saves nothing; the team decides in the editor.
  async compareWithObra(id, body = {}) {
    const p = await this.load(this.pool, id);
    if (!this.isTeam(p)) fail(403, 'Solo el equipo de la obra compara presupuestos');
    if (p.parent_id) fail(400, 'Se compara con la obra principal');
    const approved = await this.obraLines([p.id]);
    if (!approved.length) fail(409, 'La obra todavía no tiene partidas aprobadas');
    const chapters = Array.isArray(body.chapters) ? body.chapters : [];
    if (chapters.length > 50 || chapters.reduce((a, c) => a + (Array.isArray(c?.items) ? c.items.length : 0), 0) > 1000) fail(400, 'Demasiadas partidas');
    const nameKey = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9ñ]+/g, ' ').trim();
    const codeKey = (s) => String(s || '').trim().toUpperCase();
    const num = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
    const pool = approved.map((l) => ({ l, left: Number(l.quantity), unit: unitKey(l.unit), code: codeKey(l.code), base: codeKey(l.base_code), name: nameKey(l.name) }));
    const out = [];
    const summary = { nuevas: 0, existentes: 0, excesos: 0 };
    chapters.forEach((c, ci) => (Array.isArray(c?.items) ? c.items : []).forEach((it, ii) => {
      const unit = unitKey(it?.unit), code = codeKey(it?.code), base = codeKey(it?.baseCode || it?.likely), name = nameKey(it?.name), qty = num(it?.quantity);
      const same = (a) => a.unit === unit && ((code && a.code === code) || (base && (a.base === base || a.code === base)) || (name && a.name === name));
      const cands = pool.filter(same);
      if (!cands.length) { summary.nuevas++; out.push({ chapter: ci, item: ii, status: 'nueva' }); return; }
      const have = cands.reduce((a, x) => a + x.left, 0);
      let need = qty;
      for (const x of cands) { const take = Math.min(x.left, need); x.left -= take; need -= take; }
      const price = cands[0].l.unit_price;
      const priceDiffers = it?.unitPrice != null && it.unitPrice !== '' && Math.abs(num(it.unitPrice) - Number(price)) > 0.005;
      const matched = [...new Map(cands.map((x) => [x.l.presupuesto_id + x.l.id, { ref: x.l.ref, code: x.l.code, name: x.l.name, quantity: x.l.quantity, unitPrice: x.l.unit_price }])).values()];
      const extra = Math.round((qty - have) * 1000) / 1000;
      if (extra > 0) { summary.excesos++; out.push({ chapter: ci, item: ii, status: 'exceso', approvedQuantity: String(Math.round(have * 1000) / 1000), extraQuantity: String(extra), approvedUnitPrice: price, priceDiffers, matched }); }
      else { summary.existentes++; out.push({ chapter: ci, item: ii, status: 'existente', approvedQuantity: String(Math.round(have * 1000) / 1000), approvedUnitPrice: price, priceDiffers, matched }); }
    }));
    return { obra: { id: p.id, ref: p.ref, title: p.title }, items: out, summary };
  }

  // Approved lines of an obra (root + approved ampliaciones) with production.
  async obraLines(ids, db = this.pool) {
    if (!ids.length) return [];
    return (await db.query(`
      SELECT coalesce(p.parent_id,p.id) obra_id, p.id presupuesto_id, p.ref, p.title, p.parent_id, v.id version_id, v.vat_rate,
             v.discount_type, v.discount_value::text discount_value, v.discount_concept,
             ch.id capitulo_id, ch.position chapter_position, ch.name chapter_name,
             l.id, l.position, l.code, l.base_code, l.name, l.description, l.unit, l.quantity::text, l.unit_price::text, l.kind, l.selected, l.material_choices,
             ${LINE} amount, coalesce(${LAST_EXECUTED},0)::text executed,
             (SELECT jsonb_build_object('at',pr.declared_at,'by',u.name,'note',pr.note) FROM presupuesto_produccion pr
                LEFT JOIN users u ON u.id=pr.declared_by WHERE pr.partida_id=l.id ORDER BY pr.id DESC LIMIT 1) last
        FROM presupuestos p
        JOIN presupuesto_versiones v ON v.presupuesto_id=p.id AND v.status='approved'
        JOIN presupuesto_partidas l ON l.version_id=v.id AND ${COUNTED}
        JOIN presupuesto_capitulos ch ON ch.id=l.capitulo_id
       WHERE coalesce(p.parent_id,p.id)=ANY($1::uuid[])
       ORDER BY obra_id, p.parent_id NULLS FIRST, v.decided_at, ch.position, l.position`, [ids])).rows;
  }

  // Executed amount caps each line at its budgeted quantity (% de ejecución);
  // consumed does not (% de presupuesto consumido): the difference is the excess.
  lineFigures(l) {
    const price = Number(l.unit_price), qty = Number(l.quantity), ex = Number(l.executed);
    return { amount: cents(l.amount), executedAmount: Math.min(ex, qty) * price * 100, consumed: ex * price * 100 };
  }

  // Each approved version of the obras of `lines` (root + ampliaciones): the
  // sum of its lines (gross), its discount, its base after it and the factor
  // that turns a line's amounts into discounted ones. Lines and chapters keep
  // their own prices; the obra's base, executed and consumed amounts are
  // discounted, so a discount never changes a percentage of one version.
  versionFigures(lines) {
    const out = new Map();
    for (const l of lines) {
      const v = out.get(l.version_id) || { obraId: l.obra_id, presupuesto: { id: l.presupuesto_id, ref: l.ref, title: l.title, ampliacion: !!l.parent_id }, rate: l.vat_rate, row: l, gross: 0 };
      v.gross += cents(l.amount);
      out.set(l.version_id, v);
    }
    for (const v of out.values()) {
      v.base = v.gross - discountCents(v.gross, v.row.discount_type, v.row.discount_value);
      v.factor = v.gross > 0 ? v.base / v.gross : 1;
      v.discount = this.discountOf(v.row, Math.round(v.gross) - Math.round(v.base));
    }
    return out;
  }

  async obraTotals(ids) {
    const lines = await this.obraLines(ids);
    const versions = this.versionFigures(lines);
    const out = new Map();
    for (const l of lines) {
      const o = out.get(l.obra_id) || { base: 0, executed: 0, consumed: 0 };
      const f = this.lineFigures(l), k = versions.get(l.version_id).factor;
      o.executed += f.executedAmount * k; o.consumed += f.consumed * k;
      out.set(l.obra_id, o);
    }
    for (const v of versions.values()) out.get(v.obraId).base += v.base;
    for (const [id, o] of out) out.set(id, { base: money(o.base), executedAmount: money(o.executed), consumed: money(o.consumed), executionPct: pct(o.executed, o.base), consumedPct: pct(o.consumed, o.base) });
    return out;
  }

  async get(id, { versionId } = {}) {
    const p = await this.load(this.pool, id);
    const team = this.isTeam(p);
    const versions = (await this.pool.query(`
      SELECT v.id, v.number, v.status, v.vat_rate, v.notes, v.sent_at, v.decided_at, v.created_at,
             v.discount_type, v.discount_value::text discount_value, v.discount_concept, s.name sent_by, d.name decided_by,
             (SELECT sum(${LINE}) FILTER (WHERE ${COUNTED}) FROM presupuesto_partidas l WHERE l.version_id=v.id) base,
             (SELECT sum(${LINE}) FILTER (WHERE ${OPTIONAL}) FROM presupuesto_partidas l WHERE l.version_id=v.id) optional
        FROM presupuesto_versiones v LEFT JOIN users s ON s.id=v.sent_by LEFT JOIN users d ON d.id=v.decided_by
       WHERE v.presupuesto_id=$1 ${this.versionFilter()} ORDER BY v.number DESC`, [p.id])).rows;
    const shown = versionId ? versions.find((v) => v.id === versionId) : versions[0];
    if (!shown) fail(404, 'Versión no encontrada');
    const lines = (await this.pool.query(`
      SELECT ch.id capitulo_id, ch.position chapter_position, ch.name chapter_name, l.id, l.position, l.code, l.name, l.description,
             l.unit, l.quantity::text, l.unit_price::text, l.kind, l.selected, ${LINE} amount, ${COUNTED} counted, l.base_code, l.annotations, l.material_choices,
             l.removed_at, l.removed_reason, (SELECT u.name FROM users u WHERE u.id=l.removed_by) removed_by,
             (SELECT to_jsonb(x) FROM (SELECT pp.id, pp.status, pp.name, pp.definition, pp.unit, pp.price_incl_vat::text "priceInclVat", pp.category_code "categoryCode",
                     pp.category_name "categoryName", pp.nearest_code "nearestCode", pp.reason, pp.created_code "createdCode"
                FROM partida_propuestas pp WHERE pp.partida_id=l.id ORDER BY pp.created_at DESC LIMIT 1) x) proposal
        FROM presupuesto_capitulos ch LEFT JOIN presupuesto_partidas l ON l.capitulo_id=ch.id
       WHERE ch.version_id=$1 ORDER BY ch.position, l.position`, [shown.id])).rows;
    const chapters = [];
    for (const l of lines) {
      let c = chapters[chapters.length - 1];
      if (!c || c.id !== l.capitulo_id) chapters.push(c = { id: l.capitulo_id, name: l.chapter_name, base: 0, items: [] });
      if (!l.id) continue;
      if (l.counted) c.base += cents(l.amount);
      c.items.push({ id: l.id, code: l.code, name: l.name, description: l.description, unit: l.unit, quantity: l.quantity, unitPrice: l.unit_price, kind: l.kind, selected: l.selected, counted: l.counted, amount: money(cents(l.amount)),
        // Removed from the approved presupuesto: shown struck through; why and by whom only to the team.
        removed: l.removed_at ? { at: l.removed_at, ...(team ? { by: l.removed_by, reason: l.removed_reason } : {}) } : null,
        // How the line relates to the base de partidas: internal, team only.
        ...(team ? { baseCode: l.base_code, annotations: l.annotations || [], materialChoices: l.material_choices || {}, proposal: l.proposal && l.proposal.status === 'pending' ? l.proposal : null } : {}) });
    }
    chapters.forEach((c) => { c.base = money(c.base); });
    const comments = (await this.pool.query(`
      SELECT k.id, k.kind, k.body, k.created_at, k.version_id, v.number version_number, u.name author, u.role author_role
        FROM presupuesto_comentarios k LEFT JOIN users u ON u.id=k.author_id LEFT JOIN presupuesto_versiones v ON v.id=k.version_id
       WHERE k.presupuesto_id=$1 ORDER BY k.id`, [p.id])).rows;
    const people = (await this.pool.query('SELECT id, name, email FROM users WHERE id=ANY($1::uuid[])', [[p.client_id, p.jefe_id].filter(Boolean)])).rows;
    const person = (pid) => { const u = people.find((x) => x.id === pid); return u ? { id: u.id, name: u.name || u.email } : null; };
    const parent = p.parent_id ? (await this.pool.query('SELECT id, ref, title FROM presupuestos WHERE id=$1', [p.parent_id])).rows[0] : null;
    const latestAll = versions[0];
    const latestSent = versions.find((v) => v.status !== 'draft');
    const isOwner = this.isClient && p.client_id === this.user.id;
    const approved = versions.some((v) => v.status === 'approved');
    const ampliaciones = p.parent_id ? [] : (await this.list()).filter((r) => r.parent?.id === p.id);
    const obra = !p.parent_id && approved ? await this.obra(p) : null;
    // A client (principal or read-only) also sees what has been paid for the obra.
    if (obra && this.isClient) obra.cobrado = await this.clientCollected(p);
    const projectId = !team ? null : p.parent_id ? (await this.pool.query('SELECT project_id FROM presupuestos WHERE id=$1', [p.parent_id])).rows[0]?.project_id : p.project_id;
    const project = projectId ? (await this.projectsById([projectId])).get(projectId) : null;
    return {
      id: p.id, ref: p.ref, title: p.title, address: p.address, parent, client: person(p.client_id), jefe: person(p.jefe_id),
      startDate: p.start_date ? toDate(p.start_date) : null, endDate: p.end_date ? toDate(p.end_date) : null,
      phase: this.phase(p, (team ? latestAll : latestSent)?.status),
      versions: versions.map((v) => ({ id: v.id, number: v.number, status: v.status, sentAt: v.sent_at, sentBy: v.sent_by, decidedAt: v.decided_at, decidedBy: v.decided_by, ...this.totals(v.base, v.optional, v.vat_rate, v) })),
      version: { id: shown.id, number: shown.number, status: shown.status, notes: shown.notes, sentAt: shown.sent_at, decidedAt: shown.decided_at, ...this.totals(shown.base, shown.optional, shown.vat_rate, shown), chapters },
      comments: comments.map((k) => ({ id: Number(k.id), kind: k.kind, body: k.body, at: k.created_at, versionNumber: k.version_number, author: k.author, team: k.author_role !== 'client' })),
      ampliaciones, obra, ...(team ? { project } : {}),
      can: {
        edit: team && !!latestAll && ['draft', 'sent', 'changes_requested'].includes(latestAll.status),
        send: team && latestAll?.status === 'draft',
        decide: isOwner && latestSent?.status === 'sent' && shown.id === latestSent.id,
        // An admin records an approval given outside the platform, on the latest version.
        approveOnBehalf: this.user.role === 'admin' && !!latestAll && ['draft', 'sent', 'changes_requested'].includes(latestAll.status) && shown.id === latestAll.id,
        comment: team || isOwner,
        schedule: team && !p.parent_id && approved,
        declare: team && !p.parent_id && approved && !!p.start_date,
        ampliar: team && !p.parent_id && approved,
        assignJefe: this.user.role === 'admin' && !p.parent_id,
        rename: team,
        // The team downloads the presupuesto as a PDF in Ledens' format to send the client (forPdf).
        pdf: team,
        // Remove a line of the version on screen when it is the latest one (removeLine).
        removeLine: team && !!latestAll && shown.id === latestAll.id && ['draft', 'sent', 'changes_requested', 'approved'].includes(shown.status),
        // Discount on the latest version (setDiscount): the team while it is being
        // negotiated; once approved, only an admin.
        discount: !!latestAll && shown.id === latestAll.id
          && (['draft', 'sent', 'changes_requested'].includes(latestAll.status) ? team : latestAll.status === 'approved' && this.user.role === 'admin'),
        // The project lives on the obra; an ampliación follows it.
        linkProject: team && !p.parent_id,
        // Clients are invited to the obra (root presupuesto): /api/invitaciones.
        invite: team && !p.parent_id,
        // An obra created on its own becomes an ampliación of another obra of the client.
        joinObra: team && !p.parent_id,
      },
    };
  }

  // What the team's PDF of a presupuesto is printed from (presupuestoPdf.js): the
  // version as `get` answers it, only for the team of that presupuesto — the PDF is
  // what the team sends the client, never a download of the client's own.
  async forPdf(id, { versionId } = {}) {
    const p = await this.load(this.pool, id);
    if (!this.isTeam(p)) fail(403, 'Solo el equipo de la obra descarga el PDF del presupuesto');
    return this.get(id, { versionId });
  }

  // The obra (root presupuesto + approved ampliaciones). Chapters and lines at
  // their prices; the obra's figures after each version's discount (`subtotal`
  // before it, `discounts` per presupuesto that has one).
  async obra(p) {
    const lines = await this.obraLines([p.id]);
    const versions = this.versionFigures(lines);
    const groups = [];
    const tot = { subtotal: 0, base: 0, vat: 0, executed: 0, consumed: 0 };
    for (const l of lines) {
      let g = groups[groups.length - 1];
      if (!g || g.id !== l.capitulo_id) groups.push(g = { id: l.capitulo_id, name: l.chapter_name, presupuesto: { id: l.presupuesto_id, ref: l.ref, title: l.title, ampliacion: !!l.parent_id }, base: 0, executed: 0, consumed: 0, items: [] });
      const f = this.lineFigures(l), k = versions.get(l.version_id).factor;
      g.base += f.amount; g.executed += f.executedAmount; g.consumed += f.consumed;
      tot.executed += f.executedAmount * k; tot.consumed += f.consumed * k;
      g.items.push({ id: l.id, code: l.code, name: l.name, description: l.description, unit: l.unit, quantity: l.quantity, unitPrice: l.unit_price, kind: l.kind,
        amount: money(f.amount), executed: l.executed, executedAmount: money(f.executedAmount), consumed: money(f.consumed),
        executionPct: pct(Math.min(Number(l.executed), Number(l.quantity)), Number(l.quantity)), excess: Number(l.executed) > Number(l.quantity),
        lastDeclared: l.last ? { at: l.last.at, by: l.last.by, note: l.last.note } : null });
    }
    for (const v of versions.values()) { tot.subtotal += v.gross; tot.base += v.base; tot.vat += vatOf(v.base, v.rate); }
    const discounts = [...versions.values()].filter((v) => v.discount).map((v) => ({ presupuesto: v.presupuesto, ...v.discount }));
    return {
      startDate: p.start_date ? toDate(p.start_date) : null, endDate: p.end_date ? toDate(p.end_date) : null,
      subtotal: money(tot.subtotal),
      discount: discounts.length ? money(Math.round(tot.subtotal) - Math.round(tot.base)) : null, discounts,
      base: money(tot.base), vat: money(tot.vat), total: money(Math.round(tot.base) + tot.vat),
      executedAmount: money(tot.executed), consumed: money(tot.consumed),
      executionPct: pct(tot.executed, tot.base), consumedPct: pct(tot.consumed, tot.base),
      chapters: groups.map((g) => ({ ...g, base: money(g.base), executedAmount: money(g.executed), consumed: money(g.consumed), executionPct: pct(g.executed, g.base), consumedPct: pct(g.consumed, g.base), executed: undefined })),
    };
  }

  // «Cobrado» for the client of an obra: the same figure as the project page
  // (FinanzasService.projectCollections: money really received), read on the
  // team's side because a client never reaches Gestión financiera. Only when
  // that figure is this obra's alone: no presupuesto of another client and no
  // other approved obra in the project. null otherwise, or when the
  // accounting tables are not there. Pendiente de cobro, costes and resultado
  // stay on the team's project page.
  async clientCollected(p) {
    if (!p.project_id) return null;
    const { shared } = (await this.pool.query(`SELECT EXISTS (SELECT 1 FROM presupuestos x WHERE x.project_id=$1 AND x.parent_id IS NULL AND x.id<>$2
        AND (x.client_id<>$3 OR EXISTS (SELECT 1 FROM presupuesto_versiones v WHERE v.presupuesto_id=x.id AND v.status='approved'))) shared`,
    [p.project_id, p.id, p.client_id])).rows[0];
    if (shared) return null;
    try {
      const { FinanzasService } = await import('../finanzas/service.js');
      return (await new FinanzasService(this.pool, { role: 'admin', id: null, name: 'Área de cliente' }).projectCollections(p.project_id)).cobrado;
    } catch (e) {
      if (e?.code !== '42P01' && e?.status !== 404) console.warn('[presupuestos] cobrado de la obra no disponible:', e?.message);
      return null;
    }
  }

  // New-budget form: clients to send to and jefes to assign. A jefe creates
  // budgets for themselves, so they only get the clients.
  async options() {
    if (!['admin', 'jefe'].includes(this.user.role)) fail(403, 'Solo el equipo puede crear presupuestos');
    const rows = (await this.pool.query("SELECT id, name, email, role, registered_at IS NOT NULL registered FROM users WHERE role IN ('client','jefe','admin') ORDER BY coalesce(name,email)")).rows;
    const pick = (role) => rows.filter((u) => u.role === role).map((u) => ({ id: u.id, name: u.name || u.email, email: u.email, registered: u.registered }));
    // Obras a new presupuesto can join (as one more budget of the obra, approved
    // separately): approved main presupuestos the user runs (an admin: all).
    const obras = (await this.pool.query(`
      SELECT p.id, p.ref, p.title, p.address, p.client_id, p.project_id FROM presupuestos p
       WHERE p.parent_id IS NULL AND (${this.user.role === 'admin' ? 'true' : 'p.jefe_id=$1'})
         AND EXISTS (SELECT 1 FROM presupuesto_versiones v WHERE v.presupuesto_id=p.id AND v.status='approved')
       ORDER BY p.created_at DESC`, this.user.role === 'admin' ? [] : [this.user.id])).rows
      .map((p) => ({ id: p.id, ref: p.ref, title: p.title, address: p.address, clientId: p.client_id, projectId: p.project_id }));
    // An admin may also be the person in charge of an obra.
    if (this.user.role === 'jefe') return { clients: pick('client'), jefes: [{ id: this.user.id, name: this.user.name || this.user.email, email: this.user.email }], obras };
    return { clients: pick('client'), jefes: [...pick('jefe'), ...pick('admin')], obras };
  }

  // A draft saved again replaces its pending proposals with the ones it now carries;
  // a line no partida covers gets a new partida of the base at once (propose).
  async writeContent(db, versionId, content) {
    const d = content.discount;
    await db.query('UPDATE presupuesto_versiones SET vat_rate=$2, notes=$3, discount_type=$4, discount_value=$5, discount_concept=$6 WHERE id=$1',
      [versionId, content.vatRate, content.notes, d?.type || null, d?.value || null, d?.concept || null]);
    await db.query("DELETE FROM partida_propuestas WHERE status='pending' AND partida_id IN (SELECT id FROM presupuesto_partidas WHERE version_id=$1)", [versionId]);
    await db.query('DELETE FROM presupuesto_capitulos WHERE version_id=$1', [versionId]);
    const p = (await db.query('SELECT p.id, p.ref, p.title FROM presupuesto_versiones v JOIN presupuestos p ON p.id=v.presupuesto_id WHERE v.id=$1', [versionId])).rows[0];
    for (const [ci, c] of content.chapters.entries()) {
      const chId = (await db.query('INSERT INTO presupuesto_capitulos (version_id, position, name) VALUES ($1,$2,$3) RETURNING id', [versionId, ci + 1, c.name])).rows[0].id;
      for (const [ii, i] of c.items.entries()) {
        const line = (await db.query(`INSERT INTO presupuesto_partidas (version_id, capitulo_id, position, code, name, description, unit, quantity, unit_price, kind, base_code, annotations, material_choices)
                        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [versionId, chId, ii + 1, i.code, i.name, i.description, i.unit, i.quantity, i.unitPrice, i.kind, i.baseCode || null, JSON.stringify(i.annotations || []), JSON.stringify(i.materialChoices || {})])).rows[0];
        if (i.proposal && !i.baseCode) await this.propose(db, line.id, p, i.proposal, content.sourceFile);
      }
    }
  }

  async propose(db, partidaId, p, x, sourceFile) {
    const file = sourceFile ? `«${sourceFile}»` : 'un presupuesto en PDF';
    const origin = `Partida creada el ${new Date().toISOString().slice(0, 10)} a partir de ${file} para la obra ${p.ref} «${p.title}». Partida más próxima descartada: ${x.nearestCode || 'ninguna'}.`;
    const priceSource = x.priceInclVat == null ? null : `Precio de venta del presupuesto ${p.ref} (${file}) presentado al cliente`;
    const row = (await db.query(`INSERT INTO partida_propuestas (partida_id, presupuesto_id, category_code, category_name, name, definition, unit, price_incl_vat, price_source, nearest_code, reason, origin, created_by)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [partidaId, p.id, x.categoryCode, x.categoryName, x.name, x.definition, x.unit, x.priceInclVat, priceSource, x.nearestCode, x.reason, origin, this.user.id || null])).rows[0];
    // A partida the base does not have is created right away (with the next PA-###) and the line points to it.
    await createInBase(db, { ...row, ref: p.ref }, {}, this.user, { auto: true });
  }

  async create(body = {}) {
    const content = parseContent(body);
    const title = text(body.title, 'el título', { max: 200, required: true });
    const address = text(body.address, 'Dirección', { max: 300 });
    const id = await this.tx(async (db) => {
      let clientId, jefeId;
      if (body.parentId) {
        // Ampliación: same client and jefe as the approved obra it extends.
        const parent = await this.load(db, body.parentId, { lock: true });
        if (!this.isTeam(parent)) fail(403, 'No tienes permiso para ampliar esta obra');
        if (parent.parent_id) fail(400, 'Una ampliación se añade a la obra principal');
        if (!(await db.query("SELECT 1 FROM presupuesto_versiones WHERE presupuesto_id=$1 AND status='approved'", [parent.id])).rows.length) fail(409, 'Solo se amplía un presupuesto aprobado');
        clientId = parent.client_id; jefeId = parent.jefe_id;
      } else {
        // An admin creates for any jefe; a jefe creates the budgets they will run.
        if (!['admin', 'jefe'].includes(this.user.role)) fail(403, 'Solo el equipo puede crear presupuestos');
        if (!isUuid(body.clientId)) fail(400, 'Selecciona el cliente');
        const c = (await db.query('SELECT role FROM users WHERE id=$1', [body.clientId])).rows[0];
        if (c?.role !== 'client') fail(400, 'El destinatario debe ser un usuario cliente');
        clientId = body.clientId;
        if (this.user.role === 'jefe') jefeId = this.user.id;
        else if (body.jefeId) {
          if (!isUuid(body.jefeId)) fail(400, 'Jefe de obra no válido');
          const j = (await db.query('SELECT role FROM users WHERE id=$1', [body.jefeId])).rows[0];
          if (j?.role !== 'jefe' && j?.role !== 'admin') fail(400, 'El responsable debe ser un jefe de obra o un administrador');
          jefeId = body.jefeId;
        }
      }
      if (body.parentId && body.projectId) fail(400, 'Una ampliación va en el proyecto de su obra');
      const projectId = body.projectId ? (await this.checkProject(db, body.projectId)).id : null;
      const p = (await db.query(`INSERT INTO presupuestos (title, address, client_id, jefe_id, parent_id, created_by, project_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [title, address, clientId, jefeId || null, body.parentId || null, this.user.id, projectId])).rows[0];
      const v = (await db.query('INSERT INTO presupuesto_versiones (presupuesto_id, number, created_by) VALUES ($1,1,$2) RETURNING id', [p.id, this.user.id])).rows[0];
      await this.writeContent(db, v.id, content);
      return p.id;
    });
    return this.get(id);
  }

  // Saves the draft. While the client has a version in hand (sent or with
  // changes requested) the draft is a new version; approved/rejected are final.
  async saveDraft(id, body = {}) {
    const content = parseContent(body);
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (!this.isTeam(p)) fail(403, 'No tienes permiso para editar este presupuesto');
      const last = await this.latest(db, p.id);
      if (!['draft', 'sent', 'changes_requested'].includes(last.status)) fail(409, 'Este presupuesto ya está cerrado: aprobado o rechazado');
      if (body.version !== undefined && body.version !== last.number) fail(409, 'El presupuesto ha cambiado mientras lo editabas. Recárgalo.');
      const title = text(body.title, 'el título', { max: 200 });
      const address = body.address === undefined ? p.address : text(body.address, 'Dirección', { max: 300 });
      await db.query('UPDATE presupuestos SET title=coalesce($2,title), address=$3, updated_at=now() WHERE id=$1', [p.id, title, address]);
      const versionId = last.status === 'draft' ? last.id
        : (await db.query('INSERT INTO presupuesto_versiones (presupuesto_id, number, created_by) VALUES ($1,$2,$3) RETURNING id', [p.id, last.number + 1, this.user.id])).rows[0].id;
      await this.writeContent(db, versionId, content);
    });
    return this.get(id);
  }

  // Removes a line of the latest version, from the presupuesto's page (team):
  //  - draft: the line is deleted;
  //  - sent / changes_requested: the client has that version in hand, so a new
  //    draft version without the line is prepared (as the editor does); the
  //    team sends it and the client approves it again;
  //  - approved (obra en curso): the line stays, marked removed (who, when,
  //    why), and stops counting in totals, progress, Gantt and materials; the
  //    client is told in the conversation. A reason is required.
  // Audited «Partida eliminada del presupuesto».
  async removeLine(id, partidaId, body = {}) {
    if (!isUuid(partidaId)) fail(404, 'Partida no encontrada');
    const reason = text(body.reason, 'el motivo', { max: 1000 });
    let mode;
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (!this.isTeam(p)) fail(403, 'No tienes permiso para cambiar este presupuesto');
      const l = (await db.query(`SELECT l.*, v.status, v.number, ch.name chapter_name FROM presupuesto_partidas l JOIN presupuesto_versiones v ON v.id=l.version_id
                                   JOIN presupuesto_capitulos ch ON ch.id=l.capitulo_id WHERE l.id=$1 AND v.presupuesto_id=$2`, [partidaId, p.id])).rows[0];
      if (!l) fail(404, 'Partida no encontrada');
      const last = await this.latest(db, p.id);
      if (l.version_id !== last.id) fail(409, 'La partida es de una versión anterior: elimínala de la última versión del presupuesto');
      if (l.removed_at) fail(409, 'Esta partida ya está eliminada');
      const label = `«${l.name}»${l.code ? ` (${l.code})` : ''}`;
      if (l.status === 'draft') {
        await db.query('DELETE FROM presupuesto_partidas WHERE id=$1', [l.id]);
        mode = 'borrada';
      } else if (['sent', 'changes_requested'].includes(l.status)) {
        if (!reason) fail(400, 'Indica el motivo: el cliente ya tiene esta versión');
        await this.nextVersion(db, last, { without: l.id });
        mode = 'nueva_version';
      } else if (l.status === 'approved') {
        if (!reason || reason.length < 5) fail(400, 'Explica por qué se elimina la partida (al menos 5 caracteres)');
        await db.query('UPDATE presupuesto_partidas SET removed_at=now(), removed_by=$2, removed_reason=$3 WHERE id=$1', [l.id, this.user.id, reason]);
        await db.query('INSERT INTO presupuesto_comentarios (presupuesto_id, version_id, author_id, kind, body) VALUES ($1,$2,$3,$4,$5)',
          [p.id, last.id, this.user.id, 'comentario', `Se ha retirado del presupuesto la partida ${label}; deja de contar en el total de la obra.`]);
        mode = 'retirada';
      } else fail(409, 'Este presupuesto está cerrado: no se pueden eliminar partidas');
      const executed = (await db.query('SELECT executed::text FROM presupuesto_produccion WHERE partida_id=$1 ORDER BY id DESC LIMIT 1', [l.id])).rows[0]?.executed;
      await audit({ actor: this.actor(), action: 'Partida eliminada del presupuesto', target: { id: p.client_id, label: p.ref },
        detail: `${p.ref} v${l.number} · ${label} · ${l.chapter_name} · ${l.quantity} ${l.unit} × ${l.unit_price} €${executed && Number(executed) > 0 ? ` · tenía avance declarado (${executed} ${l.unit})` : ''}`
          + `${mode === 'nueva_version' ? ` · preparada la versión ${l.number + 1} sin ella` : ''}${reason ? ` · ${reason}` : ''}` }, db);
    });
    return { ...(await this.get(id)), removal: mode };
  }

  // A new draft version made from `last` (sent or with changes requested: the
  // client keeps it in hand until the new one is sent): same VAT, notes,
  // discount, chapters and lines, except the line `without`; `discount`
  // (null = none) replaces the copied one when given.
  async nextVersion(db, last, { without = null, discount } = {}) {
    const v = (await db.query(`INSERT INTO presupuesto_versiones (presupuesto_id, number, created_by, vat_rate, notes, discount_type, discount_value, discount_concept)
      SELECT presupuesto_id, number + 1, $2, vat_rate, notes, discount_type, discount_value, discount_concept FROM presupuesto_versiones WHERE id=$1 RETURNING id`,
    [last.id, this.user.id])).rows[0];
    if (discount !== undefined) {
      await db.query('UPDATE presupuesto_versiones SET discount_type=$2, discount_value=$3, discount_concept=$4 WHERE id=$1', [v.id, discount?.type || null, discount?.value || null, discount?.concept || null]);
    }
    const chs = (await db.query('SELECT id, position, name FROM presupuesto_capitulos WHERE version_id=$1 ORDER BY position', [last.id])).rows;
    for (const ch of chs) {
      const nc = (await db.query('INSERT INTO presupuesto_capitulos (version_id, position, name) VALUES ($1,$2,$3) RETURNING id', [v.id, ch.position, ch.name])).rows[0];
      await db.query(`INSERT INTO presupuesto_partidas (version_id, capitulo_id, position, code, name, description, unit, quantity, unit_price, kind, base_code, annotations, material_choices)
                      SELECT $2, $3, position, code, name, description, unit, quantity, unit_price, kind, base_code, annotations, material_choices
                        FROM presupuesto_partidas WHERE capitulo_id=$1 AND ($4::uuid IS NULL OR id<>$4) AND removed_at IS NULL ORDER BY position`, [ch.id, v.id, nc.id, without]);
    }
    return v.id;
  }

  // «Descuento» from the presupuesto's page, on its latest version
  // ({ discount: { type: 'porcentaje' | 'importe', value, concept? } | null }):
  //  - draft: changed in place;
  //  - sent / changes_requested: the client has that version in hand, so a new
  //    draft version with the discount is prepared (as the editor does); the
  //    team sends it and the client approves it again;
  //  - approved (obra en curso): only an admin, with a reason (team only); the
  //    obra's total changes at once and the client is told in the conversation.
  // A fixed amount cannot exceed the base. Audited «Descuento del presupuesto».
  async setDiscount(id, body = {}) {
    const discount = parseDiscount(body.discount);
    const reason = text(body.reason, 'el motivo', { max: 1000 });
    let mode = 'sin_cambios';
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (!this.isTeam(p)) fail(403, 'No tienes permiso para cambiar este presupuesto');
      const last = await this.latest(db, p.id);
      if (!last) fail(400, 'Este presupuesto no tiene ninguna versión');
      if (body.versionId && body.versionId !== last.id) fail(409, 'Hay una versión más reciente de este presupuesto. Recárgalo.');
      if (!['draft', 'sent', 'changes_requested', 'approved'].includes(last.status)) fail(409, 'Este presupuesto está rechazado: no se puede cambiar su descuento');
      if (last.status === 'approved' && this.user.role !== 'admin') fail(403, 'Solo un administrador cambia el descuento de un presupuesto aprobado');
      const prev = last.discount_type ? { type: last.discount_type, value: String(Number(last.discount_value)), concept: last.discount_concept } : null;
      const key = (d) => (d ? `${d.type}|${Number(d.value)}|${d.concept || ''}` : '');
      if (key(prev) === key(discount)) return;
      if (last.status === 'approved' && (!reason || reason.length < 5)) fail(400, 'Explica por qué cambia el descuento (al menos 5 caracteres)');
      const { base, optional } = (await db.query(`SELECT sum(${LINE}) FILTER (WHERE ${COUNTED}) base, sum(${LINE}) FILTER (WHERE ${OPTIONAL}) optional
                                                    FROM presupuesto_partidas l WHERE l.version_id=$1`, [last.id])).rows[0];
      checkDiscountAmount(discount, cents(base));
      const row = (d) => ({ discount_type: d?.type, discount_value: d?.value, discount_concept: d?.concept });
      const before = this.totals(base, optional, last.vat_rate, row(prev)), after = this.totals(base, optional, last.vat_rate, row(discount));
      if (last.status === 'draft' || last.status === 'approved') {
        await db.query('UPDATE presupuesto_versiones SET discount_type=$2, discount_value=$3, discount_concept=$4 WHERE id=$1',
          [last.id, discount?.type || null, discount?.value || null, discount?.concept || null]);
        mode = last.status === 'draft' ? 'borrador' : 'aprobado';
      } else {
        await this.nextVersion(db, last, { discount });
        mode = 'nueva_version';
      }
      if (mode === 'aprobado') {
        const what = discount ? `Se ha aplicado al presupuesto un descuento de ${discountLabel(discount)}` : `Se ha quitado el descuento del presupuesto (${discountLabel(prev)})`;
        await db.query('INSERT INTO presupuesto_comentarios (presupuesto_id, version_id, author_id, kind, body) VALUES ($1,$2,$3,$4,$5)',
          [p.id, last.id, this.user.id, 'comentario', `${what}. El total con IVA pasa de ${eurText(before.total)} a ${eurText(after.total)}.`]);
      }
      await audit({ actor: this.actor(), action: 'Descuento del presupuesto', target: { id: p.client_id, label: p.ref },
        detail: `${p.ref} v${last.number} · ${discountLabel(prev)} → ${discountLabel(discount)} · total con IVA ${before.total} → ${after.total} €`
          + `${mode === 'nueva_version' ? ` · preparada la versión ${last.number + 1} con el cambio` : ''}${reason ? ` · ${reason}` : ''}` }, db);
    });
    return { ...(await this.get(id)), discountChange: mode };
  }

  async send(id) {
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (!this.isTeam(p)) fail(403, 'No tienes permiso para enviar este presupuesto');
      const last = await this.latest(db, p.id);
      if (last.status !== 'draft') fail(409, 'No hay ningún borrador por enviar');
      const n = (await db.query('SELECT count(*)::int n FROM presupuesto_partidas WHERE version_id=$1', [last.id])).rows[0].n;
      if (!n) fail(400, 'Añade al menos una partida antes de enviarlo');
      await db.query("UPDATE presupuesto_versiones SET status='superseded' WHERE presupuesto_id=$1 AND status IN ('sent','changes_requested')", [p.id]);
      await db.query("UPDATE presupuesto_versiones SET status='sent', sent_at=now(), sent_by=$2 WHERE id=$1", [last.id, this.user.id]);
      await audit({ actor: this.actor(), action: 'Presupuesto enviado', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} v${last.number} · ${p.title}` }, db);
    });
    return this.get(id);
  }

  // Client decisions act on the version they were shown, which must still be the
  // one awaiting their answer.
  async decision(db, id, versionId) {
    const p = await this.load(db, id, { lock: true });
    if (!this.isClient || p.client_id !== this.user.id) fail(403, 'Solo el cliente puede decidir sobre su presupuesto');
    const v = await this.latest(db, p.id, { sentOnly: true });
    if (!v || v.id !== versionId) fail(409, 'Hay una versión más reciente de este presupuesto. Recárgalo.');
    if (v.status !== 'sent') fail(409, 'Este presupuesto ya no espera tu decisión');
    return { p, v };
  }

  async approve(id, body = {}) {
    const selected = selection(body.selected);
    await this.tx(async (db) => {
      const { p, v } = await this.decision(db, id, body.versionId);
      await this.markApproved(db, p, v, selected);
      await audit({ actor: this.actor(), action: 'Presupuesto aprobado', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} v${v.number}${selected.length ? ` · ${selected.length} partidas opcionales elegidas` : ''}` }, db);
    });
    return this.get(id);
  }

  // The chosen optional lines, the version approved, leftover drafts dropped.
  async markApproved(db, p, v, selected) {
    if (selected.length) {
      const ok = (await db.query("SELECT count(*)::int n FROM presupuesto_partidas WHERE version_id=$1 AND kind IN ('decision','opcion') AND id=ANY($2::uuid[])", [v.id, selected])).rows[0].n;
      if (ok !== new Set(selected).size) fail(400, 'Solo puedes elegir partidas opcionales o pendientes de decisión de este presupuesto');
      await db.query('UPDATE presupuesto_partidas SET selected=true WHERE version_id=$1 AND id=ANY($2::uuid[])', [v.id, selected]);
    }
    await db.query("UPDATE presupuesto_versiones SET status='approved', decided_at=now(), decided_by=$2 WHERE id=$1", [v.id, this.user.id]);
    await db.query("DELETE FROM presupuesto_versiones WHERE presupuesto_id=$1 AND status='draft' AND id<>$2", [p.id, v.id]);
  }

  // An admin records an approval the client gave outside the platform (in
  // person, by phone or email). The latest version is approved — sent first if
  // it is still a draft — with decided_by = the admin, a mandatory reason shown
  // to the client in the conversation, and its own audit entry.
  async approveOnBehalf(id, body = {}) {
    if (this.user.role !== 'admin') fail(403, 'Solo un administrador puede aprobar en nombre del cliente');
    const selected = selection(body.selected);
    const reason = text(body.reason, 'el motivo (cómo aprobó el cliente)', { max: 1000, required: true });
    if (reason.length < 5) fail(400, 'Explica cómo aprobó el cliente (al menos 5 caracteres)');
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      const v = await this.latest(db, p.id);
      if (!v) fail(400, 'Este presupuesto no tiene ninguna versión');
      if (body.versionId && body.versionId !== v.id) fail(409, 'Hay una versión más reciente de este presupuesto. Recárgalo.');
      if (!['draft', 'sent', 'changes_requested'].includes(v.status)) fail(409, 'Este presupuesto ya está aprobado o rechazado');
      if (v.status === 'draft') {
        if (!(await db.query('SELECT 1 FROM presupuesto_partidas WHERE version_id=$1 LIMIT 1', [v.id])).rows.length) fail(400, 'Añade al menos una partida antes de aprobarlo');
        await db.query("UPDATE presupuesto_versiones SET status='superseded' WHERE presupuesto_id=$1 AND status IN ('sent','changes_requested')", [p.id]);
        await db.query("UPDATE presupuesto_versiones SET sent_at=now(), sent_by=$2 WHERE id=$1", [v.id, this.user.id]);
      }
      await this.markApproved(db, p, v, selected);
      const client = (await db.query('SELECT name, email FROM users WHERE id=$1', [p.client_id])).rows[0];
      await db.query('INSERT INTO presupuesto_comentarios (presupuesto_id, version_id, author_id, body) VALUES ($1,$2,$3,$4)',
        [p.id, v.id, this.user.id, `Aprobado en nombre de ${client?.name || client?.email || 'el cliente'}: ${reason}`]);
      await audit({ actor: this.actor(), action: 'Presupuesto aprobado en nombre del cliente', target: { id: p.client_id, label: p.ref },
        detail: `${p.ref} v${v.number} · ${reason}${selected.length ? ` · ${selected.length} partidas opcionales elegidas` : ''}` }, db);
    });
    return this.get(id);
  }

  async requestChanges(id, body = {}) {
    const comment = text(body.body, 'el comentario', { max: 4000, required: true });
    await this.tx(async (db) => {
      const { p, v } = await this.decision(db, id, body.versionId);
      await db.query("UPDATE presupuesto_versiones SET status='changes_requested', decided_at=now(), decided_by=$2 WHERE id=$1", [v.id, this.user.id]);
      await db.query("INSERT INTO presupuesto_comentarios (presupuesto_id, version_id, author_id, kind, body) VALUES ($1,$2,$3,'cambios',$4)", [p.id, v.id, this.user.id, comment]);
      await audit({ actor: this.actor(), action: 'Cambios solicitados en presupuesto', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} v${v.number}` }, db);
    });
    return this.get(id);
  }

  async reject(id, body = {}) {
    const comment = text(body.body, 'el motivo', { max: 4000 });
    await this.tx(async (db) => {
      const { p, v } = await this.decision(db, id, body.versionId);
      await db.query("UPDATE presupuesto_versiones SET status='rejected', decided_at=now(), decided_by=$2 WHERE id=$1", [v.id, this.user.id]);
      await db.query("DELETE FROM presupuesto_versiones WHERE presupuesto_id=$1 AND status='draft'", [p.id]);
      if (comment) await db.query("INSERT INTO presupuesto_comentarios (presupuesto_id, version_id, author_id, kind, body) VALUES ($1,$2,$3,'rechazo',$4)", [p.id, v.id, this.user.id, comment]);
      await audit({ actor: this.actor(), action: 'Presupuesto rechazado', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} v${v.number}` }, db);
    });
    return this.get(id);
  }

  async comment(id, body = {}) {
    const comment = text(body.body, 'el comentario', { max: 4000, required: true });
    await this.tx(async (db) => {
      const p = await this.load(db, id);
      if (!this.isTeam(p) && !(this.isClient && p.client_id === this.user.id)) fail(403, 'No puedes comentar este presupuesto');
      const v = await this.latest(db, p.id, { sentOnly: this.isClient });
      await db.query('INSERT INTO presupuesto_comentarios (presupuesto_id, version_id, author_id, body) VALUES ($1,$2,$3,$4)', [p.id, v?.id || null, this.user.id, comment]);
    });
    return this.get(id);
  }

  // Admins change who is in charge of an obra; its ampliaciones follow.
  async assignJefe(id, body = {}) {
    if (this.user.role !== 'admin') fail(403, 'Solo un administrador asigna el jefe de obra');
    if (body.jefeId !== null && !isUuid(body.jefeId)) fail(400, 'Jefe de obra no válido');
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (p.parent_id) fail(400, 'El jefe se asigna en la obra principal');
      const j = body.jefeId ? (await db.query('SELECT id, name, email, role FROM users WHERE id=$1', [body.jefeId])).rows[0] : null;
      if (body.jefeId && j?.role !== 'jefe' && j?.role !== 'admin') fail(400, 'El responsable debe ser un jefe de obra o un administrador');
      if ((p.jefe_id || null) === (j?.id || null)) return;
      await db.query('UPDATE presupuestos SET jefe_id=$2, updated_at=now() WHERE id=$1 OR parent_id=$1', [p.id, j?.id || null]);
      await audit({ actor: this.actor(), action: 'Jefe de obra asignado', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} · ${j ? j.name || j.email : 'sin asignar'}` }, db);
    });
    return this.get(id);
  }

  // Turns an obra (root presupuesto) created on its own into an ampliación of
  // another obra of the same client, so one obra gathers every presupuesto of
  // the work: its ampliaciones, photos and documents, invited clients, open
  // invitations and links to share it move with it; the target keeps its own
  // jefe and dates (taking this one's when it has none) and its project
  // (taking this one's when it has none). Nothing else changes: versions, approvals, lines and their
  // production stay as they are, and approved lines now add to the target.
  async joinObra(id, body = {}) {
    if (!isUuid(body.obraId)) fail(400, 'Selecciona la obra a la que se une');
    if (body.obraId === id) fail(400, 'Elige otra obra');
    await this.tx(async (db) => {
      // Both rows locked, always in the same order, so two joins never deadlock.
      const [a, b] = [id, body.obraId].sort();
      const locked = new Map();
      for (const x of [a, b]) locked.set(x, await this.load(db, x, { lock: true }));
      const p = locked.get(id), target = locked.get(body.obraId);
      if (!this.isTeam(p) || !this.isTeam(target)) fail(403, 'No tienes permiso para unir estas obras');
      if (p.parent_id) fail(400, 'Este presupuesto ya es una ampliación de otra obra');
      if (target.parent_id) fail(400, 'Una ampliación se une a la obra principal');
      if (p.client_id !== target.client_id) fail(400, 'Las dos obras deben ser del mismo cliente');
      if (p.project_id && target.project_id && p.project_id !== target.project_id) fail(400, 'Las dos obras están en proyectos distintos: vincúlalas antes al mismo proyecto');
      if (!(await db.query("SELECT 1 FROM presupuesto_versiones WHERE presupuesto_id=$1 AND status='approved'", [target.id])).rows.length) fail(409, 'Solo se une a una obra con presupuesto aprobado');

      // Dates go as a pair: the target's when it has a start date, else this obra's.
      const dates = target.start_date ? target : p;
      const day = (d) => (d ? toDate(d) : null);
      await db.query('UPDATE presupuestos SET project_id=$2, start_date=$3, end_date=$4, updated_at=now() WHERE id=$1',
        [target.id, target.project_id || p.project_id || null, day(dates.start_date), day(dates.end_date)]);
      // This obra and its own ampliaciones hang from the target from now on, with its jefe.
      await db.query('UPDATE presupuestos SET parent_id=$2, jefe_id=$3, updated_at=now() WHERE parent_id=$1', [p.id, target.id, target.jefe_id]);
      await db.query('UPDATE presupuestos SET parent_id=$2, jefe_id=$3, project_id=NULL, start_date=NULL, end_date=NULL, updated_at=now() WHERE id=$1', [p.id, target.id, target.jefe_id]);
      // What hangs from the obra (root presupuesto) moves to the target.
      await db.query('UPDATE obra_archivos SET presupuesto_id=$2 WHERE presupuesto_id=$1', [p.id, target.id]);
      await db.query(`INSERT INTO obra_clientes (presupuesto_id, user_id, invitacion_id, enlace_id, added_by, created_at)
                      SELECT $2, user_id, invitacion_id, enlace_id, added_by, created_at FROM obra_clientes WHERE presupuesto_id=$1
                      ON CONFLICT (presupuesto_id, user_id) DO NOTHING`, [p.id, target.id]);
      await db.query('DELETE FROM obra_clientes WHERE presupuesto_id=$1', [p.id]);
      // Links to share it (migration 051) now give access to the target.
      await db.query('UPDATE obra_enlaces SET presupuesto_id=$2 WHERE presupuesto_id=$1', [p.id, target.id]);
      // Open invitations move unless the person already has one open on the target (then it ends here).
      const OPEN = 'accepted_at IS NULL AND revoked_at IS NULL';
      await db.query(`UPDATE invitaciones i SET presupuesto_id=$2 WHERE i.presupuesto_id=$1
                         AND NOT (i.${OPEN} AND EXISTS (SELECT 1 FROM invitaciones t WHERE t.presupuesto_id=$2 AND t.user_id=i.user_id AND t.${OPEN}))`, [p.id, target.id]);
      await db.query(`UPDATE invitaciones SET revoked_at=now(), revoked_by=$2, token_hash=NULL WHERE presupuesto_id=$1 AND ${OPEN}`, [p.id, this.user.id || null]);
      await audit({ actor: this.actor(), action: 'Obra unida a otra obra', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} «${p.title}» → ampliación de ${target.ref} «${target.title}»` }, db);
    });
    return this.get(id);
  }

  // Projects of Gestión financiera (ledens.projects, owned by the accounting
  // import: only read here). Optional columns through to_jsonb, as finanzas does.
  async projectsById(ids, db = this.pool) {
    const list = [...new Set(ids.filter(Boolean))];
    const out = new Map();
    if (!list.length) return out;
    const rows = (await db.query(`
      SELECT p.id, p.project_id code, p.name, p.address, to_jsonb(p)->>'municipio' municipio,
             coalesce(c.display_name, to_jsonb(p)->>'customer_name_source') cliente,
             to_jsonb(p)->>'start_date' start_date, to_jsonb(p)->>'end_date' end_date,
             (SELECT s.name FROM ledens.project_statuses s WHERE s.id::text=to_jsonb(p)->>'status_id') status
        FROM ledens.projects p LEFT JOIN ledens.customers c ON c.id::text=to_jsonb(p)->>'customer_id'
       WHERE p.id=ANY($1::uuid[])`, [list])).rows;
    for (const r of rows) out.set(r.id, { id: r.id, code: r.code, name: r.name, address: r.address, municipio: r.municipio, cliente: r.cliente, startDate: r.start_date, endDate: r.end_date, status: r.status });
    // A link to a project the accounting import no longer has stays visible as such.
    for (const id of list) if (!out.has(id)) out.set(id, { id, code: null, name: 'Proyecto no encontrado', missing: true });
    return out;
  }

  // Every project of Gestión financiera the team member may see, each one with
  // its own page in «Presupuestos y obras» even before it has a presupuesto: an
  // admin, all; a jefe, those finance_project_permissions gives them and those
  // of the obras assigned to them. Newest code first.
  async projectsList() {
    if (!['admin', 'jefe'].includes(this.user.role)) fail(403, 'Solo el equipo ve los proyectos');
    const rows = (await this.pool.query(`
      SELECT p.id, p.project_id code, p.name, p.address, to_jsonb(p)->>'municipio' municipio,
             coalesce(c.display_name, to_jsonb(p)->>'customer_name_source') cliente,
             to_jsonb(p)->>'start_date' start_date, to_jsonb(p)->>'end_date' end_date,
             (SELECT s.name FROM ledens.project_statuses s WHERE s.id::text=to_jsonb(p)->>'status_id') status,
             (SELECT s.code FROM ledens.project_statuses s WHERE s.id::text=to_jsonb(p)->>'status_id') status_code
        FROM ledens.projects p LEFT JOIN ledens.customers c ON c.id::text=to_jsonb(p)->>'customer_id'
       WHERE $1 OR EXISTS (SELECT 1 FROM ledens.finance_project_permissions fp WHERE fp.user_id=$2 AND fp.project_id=p.id)
          OR EXISTS (SELECT 1 FROM presupuestos x WHERE x.project_id=p.id AND x.jefe_id=$2)
       ORDER BY p.project_id DESC NULLS LAST, p.name, p.id LIMIT 1000`, [this.user.role === 'admin', this.user.id])).rows;
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, address: r.address, municipio: r.municipio, cliente: r.cliente, startDate: r.start_date, endDate: r.end_date, status: r.status, statusCode: r.status_code, open: projectIsOpen(r.status_code, r.status) }));
  }

  // A project the user may link a presupuesto to: an admin, any; a jefe, those
  // Gestión financiera lets them see (finance_project_permissions).
  async checkProject(db, projectId) {
    if (!isUuid(projectId)) fail(400, 'Proyecto no válido');
    const r = (await db.query(`SELECT p.id, p.project_id code, p.name FROM ledens.projects p WHERE p.id=$1
      AND ($2 OR EXISTS (SELECT 1 FROM ledens.finance_project_permissions fp WHERE fp.user_id=$3 AND fp.project_id=p.id))`,
    [projectId, this.user.role === 'admin', this.user.id])).rows[0];
    if (!r) fail(404, 'Proyecto no encontrado');
    return r;
  }

  // Links the obra (root presupuesto, with its ampliaciones) to a project, or
  // unlinks it (projectId null). The assigned jefe or an admin; audited.
  async setProject(id, body = {}) {
    if (body.projectId !== null && body.projectId !== undefined && !isUuid(body.projectId)) fail(400, 'Proyecto no válido');
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (!this.isTeam(p)) fail(403, 'No tienes permiso para cambiar el proyecto');
      if (p.parent_id) fail(400, 'Una ampliación va en el proyecto de su obra: cámbialo en la obra principal');
      const next = body.projectId ? await this.checkProject(db, body.projectId) : null;
      if ((next?.id || null) === (p.project_id || null)) return;
      const prev = p.project_id ? (await this.projectsById([p.project_id], db)).get(p.project_id) : null;
      await db.query('UPDATE presupuestos SET project_id=$2, updated_at=now() WHERE id=$1', [p.id, next?.id || null]);
      const label = (x) => (x ? [x.code, x.name].filter(Boolean).join(' · ') : 'sin proyecto');
      await audit({ actor: this.actor(), action: 'Presupuesto vinculado a proyecto', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} · ${label(prev)} → ${label(next)}` }, db);
    });
    return this.get(id);
  }

  // One project as «Presupuestos y obras» shows it: its data, the presupuestos
  // linked to it (obras and their ampliaciones) the user may see, and the
  // figures that add up from them. The finance side (ingresos, costes) comes
  // from /api/finanzas, which applies its own permissions.
  async projectView(projectId) {
    if (!['admin', 'jefe'].includes(this.user.role)) fail(403, 'Solo el equipo ve los proyectos');
    if (!isUuid(projectId)) fail(404, 'Proyecto no encontrado');
    const project = (await this.projectsById([projectId])).get(projectId);
    const rows = (await this.list()).filter((r) => r.project?.id === projectId);
    let allowed = this.user.role === 'admin' || rows.length > 0;
    if (!allowed && !project.missing) allowed = (await this.pool.query('SELECT 1 FROM ledens.finance_project_permissions WHERE user_id=$1 AND project_id=$2', [this.user.id, projectId])).rows.length > 0;
    if (project.missing || !allowed) fail(404, 'Proyecto no encontrado');
    const sum = (rs, k) => money(rs.reduce((a, r) => a + cents(r[k]), 0));
    const of = (...phases) => rows.filter((r) => phases.includes(r.phase));
    const approved = of('aprobado', 'en_curso'), open = of('pendiente', 'cambios');
    const obras = rows.filter((r) => !r.parent && r.obra);
    const ob = { base: 0, executed: 0, consumed: 0 };
    for (const r of obras) { ob.base += cents(r.obra.base); ob.executed += cents(r.obra.executedAmount); ob.consumed += cents(r.obra.consumed); }
    return {
      project,
      presupuestos: rows,
      kpis: {
        obras: rows.filter((r) => !r.parent).length,
        presupuestos: rows.length,
        aprobado: { n: approved.length, base: sum(approved, 'base'), total: sum(approved, 'total') },
        enNegociacion: { n: open.length, base: sum(open, 'base'), total: sum(open, 'total') },
        borradores: of('borrador').length,
        rechazados: of('rechazado').length,
        ejecucion: { base: money(ob.base), executedAmount: money(ob.executed), consumed: money(ob.consumed), executionPct: pct(ob.executed, ob.base), consumedPct: pct(ob.consumed, ob.base) },
      },
    };
  }

  // The obra's name, at any stage (also once approved, when the draft editor is
  // closed): the assigned jefe or an admin. Only the title; recorded in audit.
  async rename(id, body = {}) {
    const title = text(body.title, 'el nombre de la obra', { max: 200, required: true });
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (!this.isTeam(p)) fail(403, 'No tienes permiso para cambiar el nombre de esta obra');
      if (p.title === title) return;
      await db.query('UPDATE presupuestos SET title=$2, updated_at=now() WHERE id=$1', [p.id, title]);
      await audit({ actor: this.actor(), action: 'Nombre de obra', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} · «${p.title}» → «${title}»` }, db);
    });
    return this.get(id);
  }

  async schedule(id, body = {}) {
    const start = date(body.startDate, 'Fecha de inicio'), end = date(body.endDate, 'Fecha de fin prevista');
    if (!start) fail(400, 'Indica la fecha de inicio');
    if (end && end < start) fail(400, 'La fecha de fin no puede ser anterior al inicio');
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (!this.isTeam(p)) fail(403, 'No tienes permiso para planificar esta obra');
      if (p.parent_id) fail(400, 'Las fechas se fijan en la obra principal');
      if (!(await db.query("SELECT 1 FROM presupuesto_versiones WHERE presupuesto_id=$1 AND status='approved'", [p.id])).rows.length) fail(409, 'El presupuesto aún no está aprobado');
      await db.query('UPDATE presupuestos SET start_date=$2, end_date=$3, updated_at=now() WHERE id=$1', [p.id, start, end]);
      await audit({ actor: this.actor(), action: 'Fechas de obra', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} · inicio ${start}${end ? ` · fin prevista ${end}` : ''}` }, db);
    });
    return this.get(id);
  }

  // Production: executed quantity per approved line of the obra (root and
  // approved ampliaciones). Only changed lines are recorded.
  async declare(id, body = {}) {
    const items = body.items;
    if (!Array.isArray(items) || !items.length || items.length > 1000) fail(400, 'Indica la producción de al menos una partida');
    const parsed = items.map((i, n) => {
      if (!isUuid(i?.partidaId)) fail(400, `Partida ${n + 1} no válida`);
      return { partidaId: i.partidaId, executed: decimal(i.executed, 'Cantidad ejecutada', 4, { allowZero: true }), note: text(i.note, 'Nota', { max: 1000 }) };
    });
    await this.tx(async (db) => {
      const p = await this.load(db, id, { lock: true });
      if (!this.isTeam(p)) fail(403, 'Solo el jefe de esta obra declara su producción');
      if (p.parent_id) fail(400, 'La producción se declara en la obra principal');
      if (!p.start_date) fail(409, 'La obra aún no tiene fecha de inicio');
      const lines = new Map((await this.obraLines([p.id], db)).map((l) => [l.id, l]));
      let changed = 0;
      for (const i of parsed) {
        const l = lines.get(i.partidaId);
        if (!l) fail(400, 'Esa partida no pertenece a lo aprobado en esta obra');
        if (Number(i.executed) > Number(l.quantity) * 10) fail(400, `«${l.name}»: la cantidad ejecutada es más de diez veces la presupuestada`);
        if (Number(i.executed) === Number(l.executed) && !i.note) continue;
        await db.query('INSERT INTO presupuesto_produccion (partida_id, executed, note, declared_by) VALUES ($1,$2,$3,$4)', [i.partidaId, i.executed, i.note, this.user.id]);
        changed++;
      }
      if (changed) await audit({ actor: this.actor(), action: 'Producción declarada', target: { id: p.client_id, label: p.ref }, detail: `${p.ref} · ${changed} partida${changed === 1 ? '' : 's'}` }, db);
    });
    return this.get(id);
  }
}

// pg returns DATE columns as local-midnight Date objects; format without UTC shift.
function toDate(d) {
  if (typeof d === 'string') return d.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
