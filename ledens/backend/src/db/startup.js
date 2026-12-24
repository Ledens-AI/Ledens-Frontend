// Arranque con la base de datos: aplica las migraciones y, si fallan (base caída o inaccesible), reintenta
// con espera creciente hasta que funcionen. Las tareas que necesitan el esquema arrancan entonces, una vez.
import { setDbPhase } from './status.js';

export const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];
const later = (fn, ms) => setTimeout(fn, ms).unref();

/** Resuelve tras el primer intento (true si fue bien); los reintentos siguen en segundo plano. */
export async function startDatabase({ migrate, onReady = [], delays = RETRY_DELAYS_MS, schedule = later }) {
  let failures = 0;
  const attempt = async () => {
    try {
      await migrate();
    } catch (err) {
      setDbPhase('error');
      const wait = delays[Math.min(failures, delays.length - 1)];
      failures += 1;
      // La API sigue atendiendo (el formulario guarda en leads.jsonl): nunca se cae por la base de datos.
      console.error(`[db] migraciones fallidas (intento ${failures}); se reintenta en ${Math.round(wait / 1000)} s:`, err.message || err.code || 'error');
      schedule(attempt, wait);
      return false;
    }
    setDbPhase('ready');
    if (failures) console.log(`[db] base de datos recuperada tras ${failures} intentos fallidos`);
    for (const task of onReady) {
      try { await task(); } catch (e) { console.error('[db] una tarea de arranque falló:', e.code || e.message || 'error'); }
    }
    return true;
  };
  setDbPhase('migrating');
  return attempt();
}
