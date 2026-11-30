-- Asistente IA (src/asistente/): conversations of the team (admins and jefes
-- de obra) with the agent that answers questions from the application's data.
-- Every message is stored exactly as it went to / came from the Claude API
-- (content jsonb: text, thinking, tool_use and tool_result blocks), in order
-- (seq), append-only: each turn replays the whole conversation as stored, so a
-- stored message is never edited. A person only ever sees their own
-- conversations; deleting one removes its messages.
CREATE TABLE IF NOT EXISTS asistente_conversaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  titulo text NOT NULL,
  -- 'respondiendo' while the agent works on the last question: a second
  -- question waits (409) unless the first one has been stuck for 5 minutes.
  estado text NOT NULL DEFAULT 'lista' CHECK (estado IN ('lista', 'respondiendo')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS asistente_conversaciones_user_idx ON asistente_conversaciones (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS asistente_mensajes (
  conversacion_id uuid NOT NULL REFERENCES asistente_conversaciones(id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 0),
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content jsonb NOT NULL,
  model text,          -- assistant: the model that answered
  usage jsonb,         -- assistant: token usage of that call
  error text,          -- assistant: set on a reply written by the app because the call failed
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversacion_id, seq)
);
