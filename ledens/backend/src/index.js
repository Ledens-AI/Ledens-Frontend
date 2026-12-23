import { createApp } from './app.js';
import { getPool, isDbConfigured } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { startPayablesScheduler } from './finanzas/payables.js';
import { runRepararNombresOnce } from './presupuestos/repararNombres.js';
import { runRepararTextosOnce } from './presupuestos/repararTextos.js';
import { runRecetasInicialesOnce } from './presupuestos/recetas.js';
import { syncMateriales } from './presupuestos/materiales.js';
import { InmueblesService } from './marketing/service.js';
import { importLeads } from './marketing/reformas/importar.js';

const PORT = Number(process.env.PORT || 4000);

async function start() {
  if (isDbConfigured()) {
    try {
      await runMigrations();
      // Cuentas por pagar: the jornales of each day that passes (hourly, idempotent).
      startPayablesScheduler(getPool());
      // Inmuebles: borra las verificaciones de correo caducadas (con sus datos personales cifrados), cada hora.
      const inmuebles = new InmueblesService(getPool());
      const purge = () => inmuebles.purgeVerifications().catch((e) => console.error('[inmuebles] limpieza de verificaciones fallida:', e.code || 'error'));
      purge();
      setInterval(purge, 3600_000).unref();
      // Reformas: importa leads.jsonl (históricos y de respaldo) al arrancar y cada 10 minutos. Idempotente.
      const importar = () => importLeads(getPool())
        .then((r) => { if (r.importadas || r.duplicadas) console.log(`[reformas] ${r.importadas} leads importados · ${r.duplicadas} duplicados · ${r.no_validas} líneas no válidas`); })
        .catch((e) => console.error('[reformas] importación fallida:', e.code || e.name || 'error'));
      importar();
      setInterval(importar, 10 * 60_000).unref();
      // One-off: partida names the old PDF reader cut, restored from the obra's PDF;
      // then names and descriptions it misplaced in top-aligned tables (repararTextos.js).
      runRepararNombresOnce(getPool()).catch((e) => console.error('[reparar-nombres] failed; retried at next start', e))
        .then(() => runRepararTextosOnce(getPool())).catch((e) => console.error('[reparar-textos] failed; retried at next start', e));
      // One-off: first herramientas and materiales of every partida of the base (recetasIniciales.js).
      runRecetasInicialesOnce(getPool()).catch((e) => console.error('[recetas] failed; retried at next start', e));
      // Catalogue of materials from the segregated invoice lines (also refreshed when the screen is read).
      syncMateriales(getPool()).then((r) => console.log(`[materiales] ${r.omitido ? 'sin contabilidad todavía' : `${r.nuevas} líneas nuevas · ${r.materiales} materiales`}`)).catch((e) => console.error('[materiales] sync failed', e));
    } catch (err) {
      // Do not take the whole API down (and with it the lead form) because the
      // database is unreachable — log loudly and keep serving.
      console.error('[db] startup migrations failed — continuing without a ready database', err);
    }
  } else {
    console.log('[db] DATABASE_URL not set — database features disabled');
  }

  const app = createApp();
  app.listen(PORT, () => {
    console.log(`Ledens backend listening on :${PORT}`);
  });
}

start();
