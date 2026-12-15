import { audit } from '../db/audit.js';
import { PresupuestoError, isUuid } from '../presupuestos/service.js';
import { EMISOR } from './emisor.js';
import { nifProblem, normalizeNif } from './nif.js';
import { facturaPdf } from './pdf.js';

// Facturas a clientes from a project's page in «Presupuestos y obras»
// (migration 049). Admins only: an invoice is a legal document with a
// correlative number, never changed or deleted once issued.
//
// The client's CIF/NIF is the project's own, from Gestión financiera →
// Proyectos (ledens.project_customer_tax_ids, migration 050), and nothing else:
// the dialog shows it read-only and, when the project has none (or a wrong
// one), sends the admin to the project's form to enter it; issue() refuses an
// invoice without it, whatever the request carries.
//
// The other client data (name, address, phone, email) comes, field by field,
// from the first source that has it: what the last invoice of the project used
// (proyecto_facturacion), the client's record in the accounting
// (ledens.customers, optional columns), an issued invoice already in the
// accounting for this project (ledens.documents tipo 'Cobrar'), the project
// itself and the client user of its obras. Whatever is missing, the admin fills
// in before issuing; it is kept for the next invoice.
//
// Numbers: the register of invoices issued here (facturas, «Facturas emitidas»
// in Gestión financiera) decides them, one series per year. The next one is one
// more than the LAST invoice created with a date in the same year, like
// 4T2026-349 → 4T2026-350 (the quarter follows the date); the first one of a
// year starts again at 1 (1T2027-1), or after the accounting's own sales
// invoices of that year when it has some (the highest n of the year). A typed
// number must be unique and the year's series continues from it. A number
// already used, here or by a sales invoice of the accounting (ledens.documents
// not Pagar), is skipped.
const fail = (status, message) => { throw new PresupuestoError(status, message); };
const cents = (v) => Math.round(Number(v || 0) * 100);
const money = (c) => (Math.round(c) / 100).toFixed(2);
const NUMBER_FORM = /^[1-4]T\d{4}-(\d+)$/i;
const MAX_TOTAL = 10_000_000_00;

const FIELDS = {
  nombre: { label: 'el nombre del cliente', max: 200, required: true },
  nif: { label: 'el CIF/NIF', max: 20, required: true },
  direccion: { label: 'la dirección del cliente', max: 300, required: true },
  telefono: { label: 'el teléfono', max: 40 },
  email: { label: 'el email', max: 200 },
};
// Optional columns of ledens.customers that may hold each field (the accounting
// import decides which exist; read through to_jsonb).
const CUSTOMER_COLUMNS = {
  nif: ['nif', 'cif', 'nif_cif', 'cif_nif', 'tax_id', 'vat_number', 'dni', 'documento'],
  direccion: ['billing_address', 'direccion_fiscal', 'direccion', 'address', 'domicilio'],
  telefono: ['telefono', 'phone', 'movil', 'mobile'],
  email: ['email', 'correo'],
};

const clean = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v == null ? '' : String(v).trim());

function text(v, field, { max, required } = {}) {
  if (v !== undefined && v !== null && typeof v !== 'string') fail(400, `Indica ${field}`);
  const t = clean(v);
  if (required && !t) fail(400, `Indica ${field}`);
  if (t.length > max) fail(400, `Revisa ${field}: máximo ${max} caracteres`);
  return t || null;
}
function amount(v, field, { max }) {
  const t = String(v ?? '').trim().replace(/\s|€/g, '');
  const norm = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  if (!/^\d+(\.\d{1,2})?$/.test(norm)) fail(400, `${field} no válido`);
  const c = cents(norm);
  if (c <= 0) fail(400, `${field}: tiene que ser mayor que cero`);
  if (c > max) fail(400, `${field} demasiado alto`);
  return c;
}

// The number after `numero`, dated in `quarter`/`year`: «4T2026-349» → «1T2027-350»
// in January; any other form keeps its text and adds one to its last digits,
// zeros included («FAC-0099» → «FAC-0100»); without digits, the series starts.
export function nextAfter(numero, quarter, year) {
  const s = String(numero ?? '').trim();
  const bump = (d) => String(BigInt(d) + 1n).padStart(d.length, '0');
  const m = s.match(NUMBER_FORM);
  if (m) return `${quarter}T${year}-${bump(m[1])}`;
  const t = s.match(/^(.*?)(\d+)$/);
  return t ? `${t[1]}${bump(t[2])}` : `${quarter}T${year}-1`;
}

// Content-Disposition of a downloaded invoice PDF.
export const attachment = (filename) => `attachment; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`;

export class FacturasService {
  constructor(pool, user, { now = () => new Date() } = {}) { this.pool = pool; this.user = user; this.now = now; }

  access() { if (this.user.role !== 'admin') fail(403, 'Solo un administrador emite facturas'); }
  actor() { return { id: this.user.id, name: this.user.name || this.user.email }; }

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

  // Today in Madrid, YYYY-MM-DD: the invoice date.
  today() {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(this.now()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  }

  async exists(db, ...tables) {
    const r = (await db.query('SELECT bool_and(to_regclass(t) IS NOT NULL) ok FROM unnest($1::text[]) t', [tables])).rows[0];
    return !!r?.ok;
  }

  async project(db, projectId) {
    if (!isUuid(projectId)) fail(404, 'Proyecto no encontrado');
    const p = (await db.query(`
      SELECT p.id, p.project_id code, p.name, p.address, to_jsonb(p)->>'municipio' municipio, to_jsonb(p)->>'provincia' provincia,
             to_jsonb(p)->>'customer_name_source' customer_name, to_jsonb(c) customer, t.tax_id cif
        FROM ledens.projects p LEFT JOIN ledens.customers c ON c.id::text=to_jsonb(p)->>'customer_id'
        LEFT JOIN ledens.project_customer_tax_ids t ON t.project_id=p.id
       WHERE p.id=$1`, [projectId])).rows[0];
    if (!p) fail(404, 'Proyecto no encontrado');
    return p;
  }

  // The last invoice created in the register (whatever its number), or null.
  // The last invoice created with a date in `year` (the base of that year's series), or null.
  async last(db = this.pool, year) {
    return (await db.query(`SELECT id, numero, fecha::text fecha, project_code, project_name, created_at FROM facturas
      WHERE extract(year FROM fecha) = $1 ORDER BY created_at DESC, numero DESC LIMIT 1`, [Number(year)])).rows[0] || null;
  }

  // The number the next invoice dated `fecha` takes: one more than the last one
  // created that year (see the head of this file), skipping any already used.
  async nextNumber(db, fecha) {
    const year = fecha.slice(0, 4), quarter = Math.floor((Number(fecha.slice(5, 7)) - 1) / 3) + 1;
    const last = await this.last(db, year);
    let numero;
    if (last) numero = nextAfter(last.numero, quarter, year);
    else {
      // First invoice of the year: 1, or after the accounting's sales invoices of the year.
      let max = 0;
      if (await this.exists(db, 'ledens.documents')) {
        const re = `^[1-4]T${year}-([0-9]{1,9})$`;
        max = Number((await db.query(`SELECT coalesce(max(substring(n from $1)::bigint), 0) m FROM (SELECT upper(btrim(numerodocumento)) n FROM ledens.documents
          WHERE tipo IS DISTINCT FROM 'Pagar') x WHERE n ~ $1`, [re])).rows[0].m);
      }
      numero = `${quarter}T${year}-${max + 1}`;
    }
    // Every number already used, read once: however many follow in a row, the
    // first free one is found (each step gives a new number, so it ends).
    const used = await this.usedNumbers(db);
    for (let i = 0; i <= used.size && used.has(numero.toUpperCase()); i++) numero = nextAfter(numero, quarter, year);
    return numero;
  }

  // The numbers no new invoice may take: ours and the accounting's own sales invoices.
  async usedNumbers(db) {
    const sources = ['SELECT upper(btrim(numero)) n FROM facturas'];
    if (await this.exists(db, 'ledens.documents')) sources.push("SELECT upper(btrim(numerodocumento)) FROM ledens.documents WHERE tipo IS DISTINCT FROM 'Pagar' AND numerodocumento IS NOT NULL");
    return new Set((await db.query(sources.join(' UNION '))).rows.map((r) => r.n));
  }

  async taken(db, numero) {
    const n = numero.toUpperCase();
    if ((await db.query('SELECT 1 FROM facturas WHERE upper(btrim(numero))=$1', [n])).rows.length) return true;
    if (!(await this.exists(db, 'ledens.documents'))) return false;
    // Supplier invoices (Pagar) have the supplier's own numbering.
    return (await db.query("SELECT 1 FROM ledens.documents WHERE upper(btrim(numerodocumento))=$1 AND tipo IS DISTINCT FROM 'Pagar' LIMIT 1", [n])).rows.length > 0;
  }

  // An invoice of this project already in the accounting with the client's
  // CIF/NIF (sales invoices made before Ledens issued them).
  async accountingInvoice(projectId) {
    if (!(await this.exists(this.pool, 'ledens.documents', 'ledens.financial_records', 'ledens.project_financial_allocations'))) return null;
    try {
      return (await this.pool.query(`
        SELECT d.numerodocumento numero, d.tercero, btrim(d.niftercero) nif
          FROM ledens.project_financial_allocations pa JOIN ledens.financial_records f ON f.id=pa.record_id
          JOIN ledens.documents d ON d.id=f.document_id
         WHERE pa.project_id=$1 AND d.tipo='Cobrar' AND nullif(btrim(d.niftercero),'') IS NOT NULL
         ORDER BY d.document_on DESC NULLS LAST, d.id LIMIT 1`, [projectId])).rows[0] || null;
    } catch {
      return null; // an accounting schema without these columns: nothing to suggest
    }
  }

  // The client of the obras of this project in the platform, when there is one.
  async clientUser(projectId) {
    const rows = (await this.pool.query(`SELECT DISTINCT u.id, u.name, u.email FROM presupuestos p JOIN users u ON u.id=p.client_id
      WHERE p.project_id=$1 AND p.parent_id IS NULL`, [projectId])).rows;
    return rows.length === 1 ? rows[0] : null;
  }

  // The VAT rate of the project's approved presupuestos when they all share it, else 21 %.
  async vatRate(projectId) {
    const rates = (await this.pool.query(`SELECT DISTINCT v.vat_rate::text r FROM presupuestos p LEFT JOIN presupuestos par ON par.id=p.parent_id
      JOIN presupuesto_versiones v ON v.presupuesto_id=p.id AND v.status='approved' WHERE coalesce(par.project_id, p.project_id)=$1`, [projectId])).rows;
    return rates.length === 1 ? String(Number(rates[0].r)) : '21';
  }

  // Where the obra is: the project's address (with its municipio), else that of
  // its approved obra.
  async workAddress(p) {
    const addr = clean(p.address), town = clean(p.municipio);
    if (addr) return town && !addr.toLowerCase().includes(town.toLowerCase()) ? `${addr}, ${town}` : addr;
    const obra = (await this.pool.query(`SELECT p.address FROM presupuestos p WHERE p.project_id=$1 AND p.parent_id IS NULL AND nullif(btrim(p.address),'') IS NOT NULL
      ORDER BY p.start_date DESC NULLS LAST, p.created_at DESC LIMIT 1`, [p.id])).rows[0];
    return clean(obra?.address) || (town || null);
  }

  async invoices(projectId, db = this.pool) {
    return (await db.query(`SELECT id, numero, fecha::text fecha, concepto, cliente_nombre, base::text base, iva_pct::text iva_pct, iva::text iva, total::text total,
      porcentaje::text porcentaje, created_at FROM facturas WHERE project_id=$1 ORDER BY fecha DESC, created_at DESC`, [projectId])).rows
      .map((f) => ({ id: f.id, numero: f.numero, fecha: f.fecha, concepto: f.concepto, cliente: f.cliente_nombre, base: f.base,
        ivaPct: String(Number(f.iva_pct)), iva: f.iva, total: f.total, porcentaje: f.porcentaje === null ? null : String(Number(f.porcentaje)), createdAt: f.created_at }));
  }

  // What the «Generar factura» dialog starts from.
  async prepare(projectId) {
    this.access();
    const p = await this.project(this.pool, projectId);
    const [saved, doc, user, ivaPct, work, facturas] = await Promise.all([
      this.pool.query('SELECT nombre, nif, direccion, telefono, email FROM proyecto_facturacion WHERE project_id=$1', [p.id]).then((r) => r.rows[0] || null),
      this.accountingInvoice(p.id), this.clientUser(p.id), this.vatRate(p.id), this.workAddress(p), this.invoices(p.id),
    ]);
    const customer = p.customer || {};
    const fromCustomer = (field) => CUSTOMER_COLUMNS[field].map((k) => clean(customer[k])).find(Boolean) || null;
    const candidates = {
      nombre: [[saved?.nombre, 'guardado'], [customer.display_name, 'proyecto'], [p.customer_name, 'proyecto'], [doc?.tercero, 'contabilidad'], [user?.name, 'plataforma']],
      nif: [[p.cif, 'cifProyecto']],
      direccion: [[saved?.direccion, 'guardado'], [fromCustomer('direccion'), 'ficha'], [work, 'obra']],
      telefono: [[saved?.telefono, 'guardado'], [fromCustomer('telefono'), 'ficha']],
      email: [[saved?.email, 'guardado'], [fromCustomer('email'), 'ficha'], [user?.email, 'plataforma']],
    };
    const ORIGIN = {
      cifProyecto: 'CIF del cliente del proyecto (Gestión financiera → Proyectos)',
      guardado: 'Usado en la última factura de este proyecto',
      proyecto: 'Cliente del proyecto',
      ficha: 'Ficha del cliente en la contabilidad',
      contabilidad: doc?.numero ? `Factura ${doc.numero} de la contabilidad` : 'Una factura de la contabilidad',
      obra: 'Dirección de la obra: compruébala',
      plataforma: 'Cliente de la obra en la plataforma',
    };
    const cliente = {}, origen = {};
    for (const [field, list] of Object.entries(candidates)) {
      const hit = list.find(([v]) => clean(v));
      cliente[field] = hit ? clean(hit[0]) : '';
      if (hit) origen[field] = ORIGIN[hit[1]];
    }
    const faltan = Object.keys(FIELDS).filter((f) => FIELDS[f].required && !cliente[f]);
    // A CIF/NIF that is there but would be refused also has to be entered again (in the project).
    const cifProblema = cliente.nif ? nifProblem(cliente.nif) : null;
    if (cifProblema && !faltan.includes('nif')) faltan.push('nif');
    // Without one, what other sources say, only as a hint for the project's form.
    const sugerido = cliente.nif && !cifProblema ? null
      : [[saved?.nif, 'guardado'], [fromCustomer('nif'), 'ficha'], [doc?.nif, 'contabilidad']]
        .map(([v, o]) => [normalizeNif(v), o]).find(([v]) => v && v !== normalizeNif(cliente.nif) && !nifProblem(v));
    const fecha = this.today();
    return {
      project: { id: p.id, code: p.code, name: p.name },
      cliente, origen, faltan,
      // The project's CIF/NIF: entered only in Proyectos (null problema = fine).
      cif: { falta: !cliente.nif, problema: cifProblema, sugerido: sugerido ? { nif: sugerido[0], origen: ORIGIN[sugerido[1]] } : null },
      fecha, numero: await this.nextNumber(this.pool, fecha), anio: fecha.slice(0, 4), ultima: await this.lastSummary(), ivaPct,
      concepto: work ? `Reforma en ${work}` : `Reforma: ${clean(p.name) || 'obra'}`,
      emisor: EMISOR,
      facturas,
      facturado: money(facturas.reduce((a, f) => a + cents(f.total), 0)),
    };
  }

  // Issues the invoice: amounts from the total with VAT (base = total / (1 + IVA)),
  // the client's data kept for the next one, audited. Returns the invoice.
  async issue(projectId, body = {}) {
    this.access();
    const c = body.cliente || {};
    const cliente = {};
    // The CIF/NIF is the project's (below), never the one in the request.
    for (const [f, rule] of Object.entries(FIELDS)) if (f !== 'nif') cliente[f] = text(c[f], rule.label, rule);
    if (cliente.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cliente.email)) fail(400, 'El email del cliente no es válido');
    const concepto = text(body.concepto, 'el concepto', { max: 500, required: true });
    const total = amount(body.total, 'Importe', { max: MAX_TOTAL });
    const rate = String(body.ivaPct ?? '').trim().replace(',', '.');
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(rate)) fail(400, 'IVA no válido');
    const base = Math.round(total / (1 + Number(rate) / 100)), iva = total - base;
    if (base <= 0) fail(400, 'Importe demasiado bajo');
    let porcentaje = null;
    if (body.porcentaje !== undefined && body.porcentaje !== null && body.porcentaje !== '') {
      porcentaje = Number(body.porcentaje);
      if (!Number.isFinite(porcentaje) || porcentaje <= 0 || porcentaje > 100) fail(400, 'Porcentaje no válido');
    }
    const typed = text(body.numero, 'el número de factura', { max: 30 });
    if (typed && !/^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/.test(typed)) fail(400, 'El número de factura solo puede tener letras, números, espacios y . _ / -');

    const id = await this.tx(async (db) => {
      const p = await this.project(db, projectId);
      if (!p.cif) fail(400, 'Falta el CIF del cliente: añádelo en el proyecto (Gestión financiera → Proyectos) antes de facturar');
      const nifError = nifProblem(p.cif);
      if (nifError) fail(400, `El CIF del cliente del proyecto no es válido (${nifError}): corrígelo en Gestión financiera → Proyectos`);
      cliente.nif = normalizeNif(p.cif);
      // One invoice at a time: two never take the same number.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7))', ['facturas-numero']);
      const fecha = this.today();
      const numero = typed || await this.nextNumber(db, fecha);
      if (await this.taken(db, numero)) fail(409, `Ya existe una factura con el número ${numero}`);
      // created_at is the moment of issuing, taken under the lock (not now(), the
      // start of the transaction): the register's «last created» is always the last
      // one numbered, even when two admins issue at once.
      const row = (await db.query(`INSERT INTO facturas (numero, fecha, project_id, project_code, project_name, emisor, cliente_nombre, cliente_nif, cliente_direccion,
          cliente_telefono, cliente_email, concepto, base, iva_pct, iva, total, porcentaje, created_by, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,clock_timestamp()) RETURNING id`,
      [numero, fecha, p.id, p.code, p.name, JSON.stringify(EMISOR), cliente.nombre, cliente.nif, cliente.direccion, cliente.telefono, cliente.email,
        concepto, money(base), rate, money(iva), money(total), porcentaje, this.user.id || null])).rows[0];
      await db.query(`INSERT INTO proyecto_facturacion (project_id, nombre, nif, direccion, telefono, email, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (project_id) DO UPDATE SET nombre=EXCLUDED.nombre, nif=EXCLUDED.nif, direccion=EXCLUDED.direccion, telefono=EXCLUDED.telefono,
          email=EXCLUDED.email, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [p.id, cliente.nombre, cliente.nif, cliente.direccion, cliente.telefono, cliente.email, this.user.id || null]);
      await audit({ actor: this.actor(), action: 'Factura emitida', target: { label: `Factura ${numero}` },
        detail: `${numero} · ${[p.code, p.name].filter(Boolean).join(' · ')} · ${cliente.nombre} (${cliente.nif}) · ${money(total)} € con IVA (${Number(rate)} %)` }, db);
      return row.id;
    });
    return (await this.invoices(projectId)).find((f) => f.id === id);
  }

  // The last invoice created this year (the one the next number follows), as the
  // dialog and the register show it; null on the first invoice of the year.
  async lastSummary() {
    const l = await this.last(this.pool, this.today().slice(0, 4));
    return l ? { numero: l.numero, fecha: l.fecha, proyecto: [l.project_code, l.project_name].filter(Boolean).join(' · ') || null } : null;
  }

  // «Facturas emitidas» (Gestión financiera): the register of every invoice
  // issued here, one row each, the last created first, with what the filtered
  // ones add up to, the last one created and the number the next one will take.
  async register({ q = '', proyecto = '', from = '', to = '', page = 1, pageSize = 25 } = {}) {
    this.access();
    const size = Math.min(100, Math.max(1, Number(pageSize) || 25)), p = Math.max(1, Math.min(4000, Number(page) || 1));
    const params = ['%' + String(q).slice(0, 100) + '%'];
    const where = ["concat_ws(' ', f.numero, f.cliente_nombre, f.cliente_nif, f.concepto, f.project_code, f.project_name) ILIKE $1"];
    if (proyecto) {
      if (!isUuid(proyecto)) fail(400, 'Proyecto no válido');
      params.push(proyecto);
      where.push(`f.project_id=$${params.length}`);
    }
    for (const [v, op] of [[from, '>='], [to, '<=']]) {
      if (!v) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v))) fail(400, 'Fecha no válida');
      params.push(v);
      where.push(`f.fecha ${op} $${params.length}::date`);
    }
    const w = where.join(' AND ');
    const [rows, sum, siguiente, ultima] = await Promise.all([
      this.pool.query(`SELECT f.id, f.numero, f.fecha::text fecha, f.project_id, f.project_code, f.project_name, f.cliente_nombre, f.cliente_nif, f.concepto,
          f.base::text base, f.iva_pct::text iva_pct, f.iva::text iva, f.total::text total, f.porcentaje::text porcentaje, f.created_at,
          coalesce(u.name, u.email) creada_por
        FROM facturas f LEFT JOIN users u ON u.id=f.created_by WHERE ${w}
        ORDER BY f.created_at DESC, f.numero DESC LIMIT ${size} OFFSET ${(p - 1) * size}`, params).then((r) => r.rows),
      this.pool.query(`SELECT count(*)::int n, coalesce(sum(f.base),0)::text base, coalesce(sum(f.iva),0)::text iva, coalesce(sum(f.total),0)::text total
        FROM facturas f WHERE ${w}`, params).then((r) => r.rows[0]),
      this.nextNumber(this.pool, this.today()),
      this.lastSummary(),
    ]);
    return {
      rows: rows.map((f) => ({ id: f.id, numero: f.numero, fecha: f.fecha, cliente: f.cliente_nombre, nif: f.cliente_nif, concepto: f.concepto,
        proyecto: { id: f.project_id, code: f.project_code, name: f.project_name }, base: f.base, ivaPct: String(Number(f.iva_pct)), iva: f.iva, total: f.total,
        porcentaje: f.porcentaje === null ? null : String(Number(f.porcentaje)), creadaPor: f.creada_por, createdAt: f.created_at })),
      total: sum.n, page: p, pageSize: size,
      resumen: { facturas: sum.n, base: sum.base, iva: sum.iva, total: sum.total },
      siguiente, ultima, anio: this.today().slice(0, 4),
    };
  }

  // The PDF of one invoice: of the project given, or (register) any.
  async pdf(projectId, facturaId) {
    this.access();
    if ((projectId !== null && !isUuid(projectId)) || !isUuid(facturaId)) fail(404, 'Factura no encontrada');
    const f = (await this.pool.query('SELECT *, fecha::text fecha FROM facturas WHERE id=$1 AND ($2::uuid IS NULL OR project_id=$2)', [facturaId, projectId])).rows[0];
    if (!f) fail(404, 'Factura no encontrada');
    const plain = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '');
    return { filename: `Factura_${plain(f.numero)}_${plain(f.cliente_nombre)}.pdf`, bytes: await facturaPdf(f) };
  }
}
