import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { getPool, isDbConfigured } from '../db/pool.js';
import { enqueueLead, saveLead } from '../contact/leads.js';

const isString = (v, max = 500) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const PROPERTY_TYPES = ['piso', 'chalet', 'unifamiliar', 'otro'];
// Tramo de presupuesto → cualificación comercial interna (objetivo: 20.000–50.000 €).
// Se guarda con el lead; nunca se devuelve al visitante.
const BUDGETS = {
  menos_10k: 'por_debajo', '10k_20k': 'por_debajo',
  '20k_35k': 'en_rango', '35k_50k': 'en_rango',
  mas_50k: 'por_encima', no_se: 'sin_definir',
};

const given = (v) => v !== undefined && v !== null && v !== '';
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

const isEmail = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 200;

// Sin base de datos no hay cola de correo: la solicitud queda solo en el fichero.
const notifyTeam = async (id) => { if (isDbConfigured()) await enqueueLead(getPool(), id); };

export function createContactRouter({ notify = notifyTeam } = {}) {
  const router = Router();
  router.post('/', async (req, res) => {
    const { name, phone, email, message, propertyType, municipality, area, budget, startDate } = req.body || {};

    if (!isString(name, 120))  return res.status(400).json({ error: 'Nombre requerido' });
    if (!isString(phone, 40))  return res.status(400).json({ error: 'Teléfono requerido' });
    if (email && !isEmail(email)) return res.status(400).json({ error: 'Email no válido' });
    if (message && (typeof message !== 'string' || message.length > 2000)) {
      return res.status(400).json({ error: 'Mensaje demasiado largo' });
    }

    // Opcionales en la API: una web anterior (o en caché) que no los envíe sigue funcionando.
    if (given(propertyType) && !PROPERTY_TYPES.includes(propertyType)) return res.status(400).json({ error: 'Tipo de inmueble no válido' });
    if (given(municipality) && !isString(municipality, 80)) return res.status(400).json({ error: 'Municipio no válido' });
    // El tipo se comprueba antes de convertir: un objeto manipulado haría lanzar la conversión y caería el proceso.
    if (given(area) && !['string', 'number'].includes(typeof area)) return res.status(400).json({ error: 'Superficie no válida' });
    const areaM2 = given(area) ? Number(area) : null;
    if (areaM2 !== null && !(areaM2 >= 1 && areaM2 <= 10000)) return res.status(400).json({ error: 'Superficie no válida' });
    if (given(budget) && !(typeof budget === 'string' && Object.hasOwn(BUDGETS, budget))) return res.status(400).json({ error: 'Presupuesto no válido' });
    if (given(startDate) && !isDate(startDate)) return res.status(400).json({ error: 'Fecha no válida' });

    const lead = {
      id: randomUUID(),
      name: name.trim(),
      phone: phone.trim(),
      email: email ? email.trim() : null,
      message: message ? message.trim() : null,
      propertyType: propertyType || null,
      municipality: municipality ? municipality.trim() : null,
      areaM2,
      budget: budget || null,
      qualification: given(budget) ? BUDGETS[budget] : 'sin_definir',
      startDate: startDate || null,
      ip: req.ip,
      ua: req.get('user-agent') || null,
      receivedAt: new Date().toISOString(),
    };

    try {
      await saveLead(lead);
    } catch (err) {
      console.error('[contact] failed to persist lead', err);
      return res.status(500).json({ error: 'No se pudo guardar la solicitud' });
    }

    console.log(`[contact] new lead from ${lead.name} (${lead.phone})`);
    // Sin esperar: la solicitud ya está guardada y la cola no puede retrasar ni romper el formulario.
    notify(lead.id).catch((e) => console.error('[contact] no se pudo encolar el aviso:', e.code || 'error'));
    res.status(201).json({ ok: true });
  });
  return router;
}

export default createContactRouter();
