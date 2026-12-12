-- Agente que crea partidas (src/presupuestos/partidaAgente.js, «Partidas» → «Crear con el agente»).
-- El administrador describe un trabajo; el agente investiga (materiales del catálogo de
-- Materiales, herramientas de Ledens Tools, precio de mercado en Málaga) y propone una
-- partida completa con su receta. La investigación dura minutos —más de lo que aguanta una
-- petición a través del proxy de la Static Web App—, así que corre en segundo plano y la
-- pantalla consulta este borrador hasta que está listo. El borrador no toca la base de
-- partidas: solo cuando el administrador lo revisa y pulsa «Crear partida» se añade a
-- ledens.work_items (con el siguiente PA-###) junto con su receta, y el borrador queda
-- como `creada`, con el código que recibió.
CREATE TABLE partida_agente_borradores (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  request      text NOT NULL CHECK (length(btrim(request)) BETWEEN 1 AND 4000),
  unit_hint    text CHECK (length(unit_hint) <= 20),
  status       text NOT NULL DEFAULT 'trabajando' CHECK (status IN ('trabajando', 'lista', 'error', 'creada')),
  -- Lo que el agente va haciendo, para mostrarlo mientras trabaja: [{ tipo, texto }].
  steps        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(steps) = 'array'),
  draft        jsonb,
  error        text,
  model        text,
  created_code text CHECK (length(created_code) <= 40),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX partida_agente_borradores_user_idx ON partida_agente_borradores (user_id, created_at DESC);
