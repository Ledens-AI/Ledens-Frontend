// npm run reformas -- importar [--simular]   importa DATA_DIR/leads.jsonl a PostgreSQL (idempotente; no toca el archivo).
import { closePool, getPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { importLeads } from '../marketing/reformas/importar.js';

const [command, ...flags] = process.argv.slice(2);
if (command !== 'importar' || flags.some((f) => f !== '--simular')) {
  console.error('Uso: npm run reformas -- importar [--simular]');
  process.exit(1);
}
const dryRun = flags.includes('--simular');
try {
  if (!dryRun) await runMigrations();
  const r = await importLeads(getPool(), { dryRun });
  console.log(`${dryRun ? '[simulación] ' : ''}Líneas: ${r.lineas} · importadas: ${r.importadas} · duplicadas: ${r.duplicadas} · ya importadas: ${r.ya_importadas} · no válidas: ${r.no_validas}`);
} catch (e) {
  console.error('[reformas]', e.message);
  process.exitCode = 1;
} finally {
  await closePool();
}
