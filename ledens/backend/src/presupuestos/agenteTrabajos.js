import Anthropic from '@anthropic-ai/sdk';
import { PresupuestoError } from './service.js';
import { agenteDraft, checkAgenteRequest } from './agente.js';

// The visit agent takes longer than the Static Web App proxy holds a request
// open (45 s), so POST /agente only starts it: the draft is built in the
// background and the screen polls GET /agente/:tid until it is ready. The row
// lives in the database because the poll may reach another replica.
const fail = (status, message) => { throw new PresupuestoError(status, message); };
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));

// A running job touches its row every HEARTBEAT_MS; a «trabajando» row nobody
// has touched for STALE_MS died with its replica (deploy, crash).
const HEARTBEAT_MS = 15 * 1000;
const STALE_MS = 2 * 60 * 1000;
const MAX_RUNNING = 3;

function failureMessage(e) {
  if (e instanceof PresupuestoError) return e.message;
  const status = e?.status;
  if (e instanceof Anthropic.RateLimitError || status === 429 || status === 529) return 'La IA está saturada en este momento. Inténtalo de nuevo en un minuto.';
  if (status === 401 || status === 403) return 'El agente no está bien configurado (clave de Anthropic). Avisa a un administrador.';
  if (status === 400 || status === 413) return 'La IA ha rechazado la documentación: prueba con menos archivos o más pequeños.';
  return 'No se ha podido generar el borrador. Inténtalo de nuevo.';
}

const out = (r) => ({ id: r.id, estado: r.status, borrador: r.draft, error: r.error });

// Checks everything that can be told at once, then answers { id, estado } while
// the agent keeps working. `pending` resolves when it ends (tests await it).
export async function startAgenteTrabajo(user, input, { db, translator, anthropic } = {}) {
  checkAgenteRequest(user, input, { db, anthropic });
  await db.query("DELETE FROM presupuesto_agente_trabajos WHERE created_at < now() - interval '1 day'");
  const busy = (await db.query("SELECT count(*)::int n FROM presupuesto_agente_trabajos WHERE user_id=$1 AND status='trabajando' AND updated_at > now() - interval '2 minutes'", [user.id])).rows[0].n;
  if (busy >= MAX_RUNNING) fail(429, 'Ya tienes varios borradores en marcha. Espera a que terminen.');
  const row = (await db.query('INSERT INTO presupuesto_agente_trabajos (user_id) VALUES ($1) RETURNING *', [user.id])).rows[0];
  const pending = run(row.id, user, input, { db, translator, anthropic });
  return { job: out(row), pending };
}

async function run(id, user, input, deps) {
  const { db } = deps;
  const beat = setInterval(() => { db.query("UPDATE presupuesto_agente_trabajos SET updated_at=now() WHERE id=$1 AND status='trabajando'", [id]).catch(() => {}); }, HEARTBEAT_MS);
  beat.unref?.();
  try {
    const draft = await agenteDraft(user, input, deps);
    await db.query("UPDATE presupuesto_agente_trabajos SET status='lista', draft=$2, updated_at=now() WHERE id=$1", [id, JSON.stringify(draft)]);
  } catch (e) {
    console.error('[agente-presupuesto]', e?.status || '', e?.message || e);
    await db.query("UPDATE presupuesto_agente_trabajos SET status='error', error=$2, updated_at=now() WHERE id=$1", [id, failureMessage(e)]).catch(() => {});
  } finally { clearInterval(beat); }
}

// Only the person who started it reads it.
export async function getAgenteTrabajo(user, id, { db } = {}) {
  if (!isUuid(id)) fail(404, 'Borrador no encontrado');
  const read = async () => (await db.query('SELECT * FROM presupuesto_agente_trabajos WHERE id=$1 AND user_id=$2', [id, user.id])).rows[0];
  let r = await read();
  if (!r) fail(404, 'Borrador no encontrado');
  if (r.status === 'trabajando' && Date.now() - new Date(r.updated_at).getTime() > STALE_MS) {
    await db.query("UPDATE presupuesto_agente_trabajos SET status='error', error=$2, updated_at=now() WHERE id=$1 AND status='trabajando'",
      [id, 'El agente se ha interrumpido antes de terminar (por ejemplo, por una actualización del servidor). Vuelve a intentarlo.']);
    r = await read();
  }
  return out(r);
}
