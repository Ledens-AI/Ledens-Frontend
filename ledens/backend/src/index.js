import { createApp } from './app.js';
import { getPool, isDbConfigured } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { startPayablesScheduler } from './finanzas/payables.js';
import { runRepararNombresOnce } from './presupuestos/repararNombres.js';
import { runRepararTextosOnce } from './presupuestos/repararTextos.js';
import { runRecetasInicialesOnce } from './presupuestos/recetas.js';
import { syncMateriales } from './presupuestos/materiales.js';
import { InmueblesService } from './marketing/service.js';
import { startReformasMaintenance } from './marketing/reformas/mantenimiento.js';
import { startDatabase } from './db/startup.js';

const PORT = Number(process.env.PORT || 4000);

async function start() {
  if (isDbConfigured()) {
    let reformas;
    // Everything that needs the schema: started once, when the migrations succeed (now or on a later retry).
    const background = () => {
      // Reformas: importa y reconcilia en cuanto hay esquema, sin esperar a la siguiente pasada.
      reformas?.run();
      // Cuentas por pagar: the jornales of each day that passes (hourly, idempotent).
      startPayablesScheduler(getPool());
      // Inmuebles: borra las verificaciones de correo caducadas (con sus datos personales cifrados), cada hora.
      const inmuebles = new InmueblesService(getPool());
      const purge = () => inmuebles.purgeVerifications().catch((e) => console.error('[inmuebles] limpieza de verificaciones fallida:', e.code || 'error'));
      purge();
      setInterval(purge, 3600_000).unref();
      // One-off: partida names the old PDF reader cut, restored from the obra's PDF;
      // then names and descriptions it misplaced in top-aligned tables (repararTextos.js).
      runRepararNombresOnce(getPool()).catch((e) => console.error('[reparar-nombres] failed; retried at next start', e))
        .then(() => runRepararTextosOnce(getPool())).catch((e) => console.error('[reparar-textos] failed; retried at next start', e));
      // One-off: first herramientas and materiales of every partida of the base (recetasIniciales.js).
      runRecetasInicialesOnce(getPool()).catch((e) => console.error('[recetas] failed; retried at next start', e));
      // Catalogue of materials from the segregated invoice lines (also refreshed when the screen is read).
      syncMateriales(getPool()).then((r) => console.log(`[materiales] ${r.omitido ? 'sin contabilidad todavía' : `${r.nuevas} líneas nuevas · ${r.materiales} materiales`}`)).catch((e) => console.error('[materiales] sync failed', e));
    };
    // Do not take the whole API down (and with it the lead form) because the database is
    // unreachable: it keeps serving and startDatabase() retries until the migrations pass.
    await startDatabase({ migrate: () => runMigrations(), onReady: [background] });
    // Reformas: leads.jsonl y avisos pendientes. Fuera de las migraciones: los leads de respaldo existen
    // precisamente porque la base de datos falló, y deben entrar en cuanto vuelva.
    reformas = startReformasMaintenance(getPool());
  } else {
    console.log('[db] DATABASE_URL not set — database features disabled');
  }

  const app = createApp();
  app.listen(PORT, () => {
    console.log(`Ledens backend listening on :${PORT}`);
  });
}

start();
