// Importa DATA_DIR/leads.jsonl a marketing.reform_leads: los leads históricos y los que se guardaron ahí de
// respaldo porque la base de datos fallaba. Idempotente (marketing.reform_lead_imports) y sin tocar el
// archivo. No copia la IP ni el agente de usuario de las líneas antiguas. No registra datos personales.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BUDGETS, LeadError, PROPERTY_TYPES, originOf, parseLead } from './lead.js';
import { insertLead, withTransaction } from './store.js';

export const leadsFile = (env = process.env) => path.join(env.DATA_DIR || '/data', 'leads.jsonl');

/** Una línea del archivo (histórica o de respaldo) → { key, lead, attribution, intake }, o null si no vale. */
export function parseLine(line, now = new Date()) {
  let raw;
  try { raw = JSON.parse(line); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const received = new Date(raw.receivedAt);
  const fallback = raw.intake === 'respaldo';
  // Los campos opcionales antiguos que no pasen la validación actual se descartan; el lead no se pierde.
  const body = {
    name: typeof raw.fullName === 'string' ? raw.fullName : raw.name,
    phone: raw.phone,
    email: typeof raw.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.email.trim()) && raw.email.length <= 200 ? raw.email : null,
    message: typeof raw.message === 'string' ? raw.message.slice(0, 2000) : null,
    propertyType: PROPERTY_TYPES.includes(raw.propertyType) ? raw.propertyType : null,
    municipality: typeof raw.municipality === 'string' ? raw.municipality.slice(0, 80) : null,
    area: Number(raw.areaM2) >= 1 && Number(raw.areaM2) <= 10000 ? Number(raw.areaM2) : null,
    budget: typeof raw.budget === 'string' && Object.hasOwn(BUDGETS, raw.budget) ? raw.budget : null,
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(raw.startDate) && !Number.isNaN(Date.parse(raw.startDate)) && new Date(raw.startDate).toISOString().startsWith(raw.startDate) ? raw.startDate : null,
    lang: raw.lang,
    submissionId: raw.submissionId,
  };
  let lead;
  try { lead = parseLead(body); } catch (e) {
    if (e instanceof LeadError) return null;
    throw e;
  }
  // La atribución de una línea de respaldo ya se saneó al recibirla; las históricas no tienen (desconocido).
  const a = fallback && raw.attribution && typeof raw.attribution === 'object' ? raw.attribution : {};
  const attribution = { ...a, ...originOf(a), captured_at: Number.isNaN(received.getTime()) ? now : received };
  return {
    key: createHash('sha256').update(line).digest('hex'),
    lead, attribution, intake: fallback ? 'respaldo' : 'historico',
  };
}

/** Devuelve el recuento; con `dryRun` no escribe nada. */
export async function importLeads(pool, { file = leadsFile(), now = new Date(), dryRun = false } = {}) {
  const out = { lineas: 0, importadas: 0, duplicadas: 0, ya_importadas: 0, no_validas: 0 };
  let text;
  try { text = await fs.readFile(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return out;
    throw e;
  }
  const done = new Set((await pool.query('SELECT import_key FROM marketing.reform_lead_imports')).rows.map((r) => r.import_key));
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    out.lineas += 1;
    const parsed = parseLine(line, now);
    if (!parsed) { out.no_validas += 1; continue; }
    if (done.has(parsed.key)) { out.ya_importadas += 1; continue; }
    if (dryRun) { out.importadas += 1; done.add(parsed.key); continue; }
    await withTransaction(pool, async (db) => {
      const claimed = (await db.query(
        'INSERT INTO marketing.reform_lead_imports (import_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING import_key', [parsed.key])).rows.length;
      if (!claimed) { out.ya_importadas += 1; return; }
      // Los históricos no avisan (serían decenas de correos antiguos); los de respaldo sí: nadie los vio.
      const r = await insertLead(db, parsed.lead, parsed.attribution, { now, intake: parsed.intake, alert: parsed.intake === 'respaldo' });
      await db.query('UPDATE marketing.reform_lead_imports SET lead_id = $2 WHERE import_key = $1', [parsed.key, r.id]);
      out[r.duplicate ? 'duplicadas' : 'importadas'] += 1;
    });
    done.add(parsed.key);
  }
  return out;
}

/**
 * Importa al arrancar y después cada 10 minutos. No depende de que las migraciones de este arranque hayan
 * ido bien: mientras la base de datos no responda cada pasada falla y se registra, y la siguiente reintenta.
 */
export function startLeadImports(pool, { everyMs = 10 * 60_000, ...options } = {}) {
  const run = () => importLeads(pool, options)
    .then((r) => { if (r.importadas || r.duplicadas) console.log(`[reformas] ${r.importadas} leads importados · ${r.duplicadas} duplicados · ${r.no_validas} líneas no válidas`); })
    .catch((e) => console.error('[reformas] importación fallida:', e.code || e.name || 'error'));
  run();
  return setInterval(run, everyMs).unref();
}
