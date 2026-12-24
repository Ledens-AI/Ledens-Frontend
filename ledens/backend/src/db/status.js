// Estado de la base de datos para GET /api/health y el panel. Lo actualiza el arranque (startup.js).
import { getPool, isDbConfigured } from './pool.js';

const CACHE_MS = 10_000;
let phase = null; // null: arranque no gestionado (pruebas) · 'migrating' · 'ready' · 'error'
let ping = { at: 0, value: null };

export function setDbPhase(next) { phase = next; ping = { at: 0, value: null }; }

/** 'ok' | 'migrating' | 'error' | 'disabled'. Con las migraciones hechas comprueba que la base responde. */
export async function dbHealth({ pool, configured = isDbConfigured(), now = Date.now() } = {}) {
  if (!configured) return 'disabled';
  if (phase === 'migrating' || phase === 'error') return phase;
  if (now - ping.at < CACHE_MS) return ping.value;
  let value = 'ok';
  try { await (pool || getPool()).query('SELECT 1'); } catch { value = 'error'; }
  ping = { at: now, value };
  return value;
}
