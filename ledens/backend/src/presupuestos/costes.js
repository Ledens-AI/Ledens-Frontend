import { audit } from '../db/audit.js';
import { PresupuestoError } from './service.js';
import { PartidasService } from './partidas.js';
import { GanttService } from './gantt.js';
import { RecetasService } from './recetas.js';

// Estimación de precio de una partida (migration 056). Por 1 unidad de la partida:
//   materiales   = coste de la receta enlazada al catálogo de Materiales (recetas.js);
//   herramientas = Σ cantidad × tarifa diaria del tipo × días de trabajo por unidad,
//                  con la tarifa fijada a mano o amortizada: coste medio de sus
//                  herramientas del inventario ÷ días de vida útil (ajuste);
//   mano de obra = cuadrilla base × coste de mercado por hora × horas de la jornada
//                  × días de trabajo por unidad;
//   días de trabajo por unidad = 1 ÷ rendimiento diario de la cuadrilla (o horas por
//                  unidad ÷ horas de la jornada, si el rendimiento se mide en horas);
//   precio = coste ÷ (1 − margen): el margen es la parte del precio que es beneficio.
// Si la partida no incluye materiales, el precio los deja fuera. Solo administradores.
// Lo que falta (rendimiento, precio de un material…) se dice, nunca se inventa.
const fail = (status, message) => { throw new PresupuestoError(status, message); };
const CODE = /^PA-\d+$/;
const VAT = 1.21;
const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const num = (v) => { if (v == null || v === '') return null; const n = Number(String(v).trim().replace(/\s/g, '').replace(/,/g, '.')); return Number.isFinite(n) ? n : null; };
const decimal = (v, field, { min = 0, max = 1e9, maxExclusive = false } = {}) => {
  const s = String(v ?? '').trim().replace(/\s/g, '');
  const n = Number(/,/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s);
  if (s === '' || !Number.isFinite(n) || n < min || n > max || (maxExclusive && n >= max)) fail(400, `${field}: número no válido`);
  return n;
};

// «1 OFICIAL + 1 PEÓN», «2 peones», «oficial y ayudante»… → { oficial, peon, supuesto }.
// Encargado cuenta como oficial; ayudante y auxiliar, como peón. Sin lectura posible:
// un oficial y un peón, marcado como supuesto.
export function parseCuadrilla(text) {
  const out = { oficial: 0, peon: 0 };
  const re = /(\d+(?:[.,]\d+)?)?\s*(oficial(?:es)?|encargad[oa]s?|pe[oó]n(?:es)?|ayudantes?|auxiliar(?:es)?)/gi;
  const s = String(text || '');
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const n = m[1] ? Number(m[1].replace(',', '.')) : 1;
    out[/^(oficial|encargad)/i.test(m[2]) ? 'oficial' : 'peon'] += n;
  }
  return out.oficial + out.peon > 0 ? { ...out, supuesto: false } : { oficial: 1, peon: 1, supuesto: true };
}

// El cálculo, sin base de datos. `rendimiento` { value, perHour } (null: no consta);
// `materiales` { net, conPrecio, sinPrecio, total }; `herramientas` [{ name, quantity, rate (€/día) | null, basis }].
export function calcular({ ajustes, rendimiento, horas, cuadrilla, materiales, herramientas, incluyeMateriales, marginPct }) {
  const h = horas > 0 ? horas : Number(ajustes.horas_jornada);
  const avisos = [];
  const margin = marginPct != null ? Number(marginPct) : Number(ajustes.margen_pct);
  const dias = rendimiento?.value > 0 ? (rendimiento.perHour ? rendimiento.value / h : 1 / rendimiento.value) : null;
  if (dias == null) avisos.push('La partida no tiene rendimiento: no se puede calcular la mano de obra ni el uso de herramientas.');

  const mat = incluyeMateriales ? materiales : { net: 0, conPrecio: 0, sinPrecio: 0, total: 0 };
  if (incluyeMateriales && !materiales.total) avisos.push('La receta no tiene materiales: el coste de materiales es 0.');
  else if (incluyeMateriales && materiales.sinPrecio) avisos.push(`${materiales.sinPrecio} material(es) de la receta no tienen precio en el catálogo: el coste de materiales es incompleto.`);
  if (!incluyeMateriales) avisos.push('La partida no incluye materiales: el precio los deja fuera.');

  const diaOficial = Number(ajustes.oficial_hora) * h;
  const diaPeon = Number(ajustes.peon_hora) * h;
  const jornalCuadrilla = cuadrilla.oficial * diaOficial + cuadrilla.peon * diaPeon;
  const manoObra = dias == null ? null : round(dias * jornalCuadrilla);
  if (cuadrilla.supuesto) avisos.push('No consta la cuadrilla base: se supone un oficial y un peón.');

  let herr = 0; let herrSinTarifa = 0;
  const filas = herramientas.map((t) => {
    if (t.rate == null) { herrSinTarifa += 1; return { ...t, cost: null }; }
    const cost = dias == null ? null : round(t.quantity * t.rate * dias);
    herr += cost || 0;
    return { ...t, cost };
  });
  if (herrSinTarifa) avisos.push(`${herrSinTarifa} herramienta(s) sin coste en el inventario ni tarifa fijada: no suman.`);
  const herramientasCoste = dias == null ? null : round(herr);

  const coste = round((mat.net || 0) + (herramientasCoste || 0) + (manoObra || 0));
  const precio = manoObra == null ? null : round(coste / (1 - margin / 100), 2);
  return {
    dias: dias == null ? null : round(dias, 6), horasJornada: h, cuadrilla, jornalCuadrilla: round(jornalCuadrilla, 2),
    materiales: { net: round(mat.net || 0), conPrecio: mat.conPrecio, sinPrecio: mat.sinPrecio, total: mat.total, incluidos: !!incluyeMateriales },
    herramientas: { net: herramientasCoste, filas, sinTarifa: herrSinTarifa },
    manoObra: { net: manoObra, oficial: cuadrilla.oficial, peon: cuadrilla.peon, diaOficial: round(diaOficial, 2), diaPeon: round(diaPeon, 2) },
    coste, margenPct: margin, beneficio: precio == null ? null : round(precio - coste, 2),
    precio, precioConIva: precio == null ? null : round(precio * VAT, 2), completa: precio != null && !avisos.some((a) => /sin precio|incompleto|sin coste/.test(a)), avisos,
  };
}

export class CostesService {
  constructor(pool, user) { this.pool = pool; this.user = user; }
  admin() { if (this.user?.role !== 'admin') fail(403, 'Solo un administrador gestiona los costes de las partidas'); }
  actor() { return { id: this.user.id, name: this.user.name || this.user.email }; }

  async ajustes(db = this.pool) { return (await db.query('SELECT * FROM costes_ajustes WHERE id')).rows[0]; }
  ajustesOut(r) {
    return { oficialHora: String(Number(r.oficial_hora)), peonHora: String(Number(r.peon_hora)), horasJornada: String(Number(r.horas_jornada)),
      margenPct: String(Number(r.margen_pct)), vidaUtilDias: r.vida_util_dias, manoObraNota: r.mano_obra_nota, updatedAt: r.updated_at };
  }

  async getAjustes() {
    this.admin();
    return { ajustes: this.ajustesOut(await this.ajustes()), herramientas: await this.tarifas() };
  }

  async updateAjustes(body = {}) {
    this.admin();
    const cur = await this.ajustes();
    const next = {
      oficial_hora: 'oficialHora' in body ? decimal(body.oficialHora, 'Oficial (€/h)', { max: 500 }) : Number(cur.oficial_hora),
      peon_hora: 'peonHora' in body ? decimal(body.peonHora, 'Peón (€/h)', { max: 500 }) : Number(cur.peon_hora),
      horas_jornada: 'horasJornada' in body ? decimal(body.horasJornada, 'Horas por jornada', { min: 0.5, max: 24 }) : Number(cur.horas_jornada),
      margen_pct: 'margenPct' in body ? decimal(body.margenPct, 'Margen', { max: 100, maxExclusive: true }) : Number(cur.margen_pct),
      vida_util_dias: 'vidaUtilDias' in body ? Math.round(decimal(body.vidaUtilDias, 'Vida útil (días)', { min: 1, max: 100000 })) : cur.vida_util_dias,
      mano_obra_nota: 'manoObraNota' in body ? (String(body.manoObraNota || '').trim().slice(0, 1000) || null) : cur.mano_obra_nota,
    };
    const labels = { oficial_hora: 'Oficial €/h', peon_hora: 'Peón €/h', horas_jornada: 'Horas por jornada', margen_pct: 'Margen %', vida_util_dias: 'Vida útil (días)', mano_obra_nota: 'Nota' };
    const detail = Object.keys(next).filter((k) => String(cur[k] ?? '') !== String(next[k] ?? '') && (k === 'mano_obra_nota' || Number(cur[k]) !== Number(next[k])))
      .map((k) => (k === 'mano_obra_nota' ? 'Nota de mano de obra cambiada' : `${labels[k]}: ${Number(cur[k])} → ${next[k]}`));
    if (!detail.length) return this.getAjustes();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`UPDATE costes_ajustes SET oficial_hora=$1, peon_hora=$2, horas_jornada=$3, margen_pct=$4, vida_util_dias=$5, mano_obra_nota=$6, updated_by=$7, updated_at=now() WHERE id`,
        [next.oficial_hora, next.peon_hora, next.horas_jornada, next.margen_pct, next.vida_util_dias, next.mano_obra_nota, this.user.id]);
      await audit({ actor: this.actor(), action: 'Ajustes de costes modificados', target: { id: null, label: 'Costes de partidas' }, detail: detail.join(' · ').slice(0, 4000) }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    return this.getAjustes();
  }

  // Tipos de herramienta con su tarifa diaria: la fijada a mano o la amortizada del inventario.
  async tarifas(db = this.pool, ajustes = null) {
    const a = ajustes || await this.ajustes(db);
    const rows = (await db.query(`SELECT t.id, t.name, t.category, h.daily_cost manual,
        (SELECT avg(x.cost) FROM inventory.assets x WHERE x.type_id=t.id AND x.cost IS NOT NULL AND x.retired_at IS NULL AND x.ownership='propia') avg_cost,
        (SELECT count(*)::int FROM inventory.assets x WHERE x.type_id=t.id AND x.cost IS NOT NULL AND x.retired_at IS NULL AND x.ownership='propia') n
      FROM inventory.tool_types t LEFT JOIN herramienta_tarifas h ON h.tool_type_id=t.id
      WHERE t.active AND t.tracking<>'consumible' ORDER BY t.category, t.name`)).rows;
    return rows.map((r) => {
      const amort = r.avg_cost == null ? null : round(Number(r.avg_cost) / a.vida_util_dias, 4);
      return { id: r.id, name: r.name, category: r.category, manual: r.manual == null ? null : String(Number(r.manual)), avgCost: r.avg_cost == null ? null : round(Number(r.avg_cost), 2),
        assets: r.n, amortizada: amort, rate: r.manual != null ? Number(r.manual) : amort, basis: r.manual != null ? 'manual' : amort != null ? 'inventario' : null };
    });
  }

  async setTarifa(typeId, body = {}) {
    this.admin();
    const t = (await this.pool.query('SELECT id, name FROM inventory.tool_types WHERE id=$1', [typeId]).catch(() => ({ rows: [] }))).rows[0];
    if (!t) fail(404, 'Tipo de herramienta no encontrado');
    const clear = body.dailyCost == null || String(body.dailyCost).trim() === '';
    const value = clear ? null : decimal(body.dailyCost, 'Tarifa diaria', { max: 100000 });
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (clear) await c.query('DELETE FROM herramienta_tarifas WHERE tool_type_id=$1', [t.id]);
      else await c.query(`INSERT INTO herramienta_tarifas (tool_type_id, daily_cost, updated_by) VALUES ($1,$2,$3)
                          ON CONFLICT (tool_type_id) DO UPDATE SET daily_cost=EXCLUDED.daily_cost, updated_by=EXCLUDED.updated_by, updated_at=now()`, [t.id, value, this.user.id]);
      await audit({ actor: this.actor(), action: 'Tarifa de herramienta modificada', target: { id: null, label: t.name }, detail: `${t.name} · ${clear ? 'tarifa manual quitada (se amortiza del inventario)' : `${value} €/día`}` }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    return this.getAjustes();
  }

  async workItem(code, db = this.pool) {
    if (!CODE.test(code || '')) fail(404, 'Partida no encontrada');
    const r = (await db.query('SELECT id, to_jsonb(w) j FROM ledens.work_items w WHERE id_partida=$1 ORDER BY id LIMIT 1', [code])).rows[0];
    if (!r) fail(404, 'Partida no encontrada');
    return { id: r.id, j: r.j };
  }

  async estimar(code) {
    this.admin();
    const { id, j } = await this.workItem(code);
    const ajustes = await this.ajustes();
    const receta = (await new RecetasService(this.pool, this.user).forCodes([code])).get(code);
    const gantt = new GanttService(this.pool, this.user);
    const { col, map } = await gantt.rendimientos(this.pool, [code]);
    const rendimiento = map.has(code) ? { value: map.get(code), perHour: !!col?.perHour, column: col?.name } : null;
    const tarifas = new Map((await this.tarifas(this.pool, ajustes)).map((t) => [t.id, t]));
    const toolRows = (await this.pool.query('SELECT h.tool_type_id, h.quantity, t.name FROM partida_herramientas h JOIN inventory.tool_types t ON t.id=h.tool_type_id WHERE h.base_code=$1 ORDER BY h.position, t.name', [code])).rows;
    const own = (await this.pool.query('SELECT margin_pct FROM partida_costes WHERE base_code=$1', [code])).rows[0];
    const incluye = String(j.incluye_materiales ?? 'SI').toUpperCase() !== 'NO';
    const est = calcular({
      ajustes, rendimiento, horas: num(j.horasjornada), cuadrilla: parseCuadrilla(j.cuadrillabase),
      materiales: { net: receta.coste?.net || 0, conPrecio: receta.coste?.conPrecio || 0, sinPrecio: receta.coste?.sinPrecio || 0, total: receta.materiales.length },
      herramientas: toolRows.map((t) => { const r = tarifas.get(t.tool_type_id); return { name: t.name, quantity: t.quantity, rate: r?.rate ?? null, basis: r?.basis ?? null }; }),
      incluyeMateriales: incluye, marginPct: own?.margin_pct ?? null,
    });
    // A generic material (migration 058) counts at its dearest model until a presupuesto picks one.
    const genericos = receta.materiales.filter((m) => m.generic).length;
    if (genericos && incluye) est.avisos.push(`${genericos} ${genericos === 1 ? 'material genérico cuenta' : 'materiales genéricos cuentan'} con el precio de su modelo más caro: el coste real depende del modelo que se elija en cada presupuesto.`);
    const cur = { ex: num(j.sale_price_excluding_vat), inc: num(j.sale_price_including_vat) };
    const actual = cur.ex ?? (cur.inc == null ? null : round(cur.inc / VAT, 2));
    return {
      partidaId: id, code, unit: j.unit_source || null, estimacion: est,
      margenPropio: own?.margin_pct == null ? null : String(Number(own.margin_pct)), margenGeneral: String(Number(ajustes.margen_pct)),
      rendimiento: rendimiento && { value: rendimiento.value, perHour: rendimiento.perHour, unit: j.unidadrendimiento || null },
      actual: { sinIva: actual, conIva: cur.inc ?? (cur.ex == null ? null : round(cur.ex * VAT, 2)), raw: j.sale_price_excluding_vat ?? '' },
      diferencia: est.precio != null && actual != null ? { eur: round(est.precio - actual, 2), pct: actual > 0 ? round(((est.precio - actual) / actual) * 100, 1) : null } : null,
    };
  }

  async setMargen(code, body = {}) {
    this.admin();
    await this.workItem(code);
    const clear = body.margenPct == null || String(body.margenPct).trim() === '';
    const value = clear ? null : decimal(body.margenPct, 'Margen', { max: 100, maxExclusive: true });
    const prev = (await this.pool.query('SELECT margin_pct FROM partida_costes WHERE base_code=$1', [code])).rows[0]?.margin_pct;
    if ((prev == null ? null : Number(prev)) === value) return this.estimar(code);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (clear) await c.query('DELETE FROM partida_costes WHERE base_code=$1', [code]);
      else await c.query(`INSERT INTO partida_costes (base_code, margin_pct, updated_by) VALUES ($1,$2,$3)
                          ON CONFLICT (base_code) DO UPDATE SET margin_pct=EXCLUDED.margin_pct, updated_by=EXCLUDED.updated_by, updated_at=now()`, [code, value, this.user.id]);
      await audit({ actor: this.actor(), action: 'Margen de partida modificado', target: { id: null, label: code }, detail: `${code} · margen ${prev == null ? 'general' : `${Number(prev)} %`} → ${value == null ? 'general' : `${value} %`}` }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    return this.estimar(code);
  }

  // Guarda como precio de venta (sin IVA) el estimado o el que el administrador corrija;
  // el precio con IVA se recalcula al 21 %. `actual` es el precio que la pantalla vio.
  async aplicar(code, body = {}) {
    this.admin();
    const e = await this.estimar(code);
    const price = body.precio == null || body.precio === '' ? e.estimacion.precio : decimal(body.precio, 'Precio', { min: 0.01, max: 1e7 });
    if (price == null) fail(409, 'No se puede estimar el precio: falta el rendimiento de la partida. Indica un precio a mano.');
    const { j } = await this.workItem(code);
    const to = String(round(price, 2));
    const out = await new PartidasService(this.pool, this.user).update(e.partidaId, { changes: { sale_price_excluding_vat: { from: j.sale_price_excluding_vat ?? '', to } } });
    return { ...out, estimacion: await this.estimar(code) };
  }
}
