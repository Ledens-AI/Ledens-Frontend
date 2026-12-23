-- «Generar con la documentación de la visita» (src/presupuestos/agenteTrabajos.js). Leer una
-- visita tarda más de lo que aguanta una petición a través del proxy de la Static Web App
-- (45 s), así que corre en segundo plano y la pantalla consulta esta fila hasta que está lista.
-- No guarda las notas ni los archivos subidos, solo el borrador propuesto, y las filas de más
-- de un día se borran: el presupuesto no existe hasta que alguien lo guarda desde el editor.
CREATE TABLE presupuesto_agente_trabajos (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'trabajando' CHECK (status IN ('trabajando', 'lista', 'error')),
  draft      jsonb,
  error      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX presupuesto_agente_trabajos_user_idx ON presupuesto_agente_trabajos (user_id, created_at DESC);
