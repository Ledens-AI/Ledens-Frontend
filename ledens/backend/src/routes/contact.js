// POST /api/contact — formulario público de valoración de reformas (sin cuenta). Guarda en PostgreSQL
// (marketing.reform_leads) y encola el aviso interno. Si la base de datos no está o falla, el lead se
// escribe en DATA_DIR/leads.jsonl y se importa después (marketing/reformas/importar.js): el formulario
// nunca pierde una solicitud por la base de datos. Ver ledens/backend/REFORMAS.md.
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getPool, isDbConfigured } from '../db/pool.js';
import { ownHostsFrom } from '../marketing/common.js';
import { LeadError, parseAttribution, parseLead } from '../marketing/reformas/lead.js';
import { insertLead, withTransaction } from '../marketing/reformas/store.js';
import { leadsFile } from '../marketing/reformas/importar.js';

// Cada solicitud guardada envía un correo al equipo: 5 cada 15 min por IP (las rechazadas no cuentan).
const defaultLimiter = () => rateLimit({
  windowMs: 15 * 60_000, max: 5, skipFailedRequests: true, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes. Inténtalo de nuevo en unos minutos.' },
});

export function createContactRouter({ pool, env = process.env, now = () => new Date(), limiter = defaultLimiter() } = {}) {
  const router = Router();

  const fallback = async (lead, attribution) => {
    const file = leadsFile(env);
    const line = {
      name: lead.fullName, phone: lead.phone, email: lead.email, message: lead.message, propertyType: lead.propertyType,
      municipality: lead.municipality, areaM2: lead.areaM2, budget: lead.budget, qualification: lead.qualification,
      startDate: lead.startDate, lang: lead.lang, submissionId: lead.submissionId, attribution,
      receivedAt: attribution.captured_at.toISOString(), intake: 'respaldo',
    };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.appendFile(file, JSON.stringify(line) + '\n', 'utf8');
  };

  router.post('/', limiter, async (req, res) => {
    // Honeypot: un campo que una persona no ve ni rellena. Se responde igual, sin guardar nada.
    if (typeof req.body?.website === 'string' && req.body.website.trim() !== '') return res.status(201).json({ ok: true });
    let lead;
    try {
      lead = parseLead(req.body);
    } catch (e) {
      if (e instanceof LeadError) return res.status(400).json({ error: e.message });
      throw e;
    }
    const at = now();
    // La fecha de captación es la de recepción; la del navegador (cuándo entró en la web) no se usa aquí.
    const attribution = { ...parseAttribution(req.body?.attribution, at, { ownHosts: ownHostsFrom(env) }), captured_at: at };

    try {
      const db = pool || (isDbConfigured() ? getPool() : null);
      if (db) {
        await withTransaction(db, (tx) => insertLead(tx, lead, attribution, { now: at }));
        return res.status(201).json({ ok: true });
      }
    } catch (e) {
      // Sin el mensaje del error: puede contener valores del formulario.
      console.error('[contact] base de datos no disponible, se guarda de respaldo:', e.code || e.name || 'error');
    }
    try {
      await fallback(lead, attribution);
    } catch (e) {
      console.error('[contact] failed to persist lead', e.code || e.name || 'error');
      return res.status(500).json({ error: 'No se pudo guardar la solicitud' });
    }
    res.status(201).json({ ok: true });
  });

  return router;
}
