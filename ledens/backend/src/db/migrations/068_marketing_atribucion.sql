-- Atribución del tráfico de /inmuebles que sobrevive al registro y al inicio de sesión
-- (Google, Microsoft, correo + contraseña). Ver ledens/backend/INMUEBLES.md, «Atribución».
-- No se tocan 060–065. Sin claves foráneas hacia `ledens.*`; `user_id` apunta a `public.users`.
--
-- Tres piezas:
--   1. `utm_term` en la consulta (el generador no lo emite, pero un enlace externo puede traerlo).
--   2. `attribution_flows`: atribución TEMPORAL de un visitante que ha empezado a crear una cuenta
--      o a iniciar sesión para pedir una visita. Un identificador opaco (solo se guarda su
--      SHA-256) la ata al navegador durante el viaje a Google/Microsoft; caduca en 2 h y se borra.
--      No guarda IP, agente de usuario, cookie ni dato personal alguno.
--   3. Origen asignado a mano: `origin_override` (lo vigente) e `inquiry_origin_changes` (histórico
--      solo-añadir). El origen capturado automáticamente (`utm_*`, `entry_url`, `referrer`) NO se toca.

ALTER TABLE marketing.property_inquiries
  ADD COLUMN utm_term text CHECK (length(utm_term) <= 100),
  ADD COLUMN origin_override jsonb;

-- ── Atribución temporal ligada al flujo de acceso ────────────────────────────
CREATE TABLE marketing.attribution_flows (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SHA-256 del identificador opaco (32 bytes aleatorios, base64url) que viaja en la URL de
  -- retorno o en el arranque de OAuth. El identificador en claro nunca se guarda.
  token_hash       text NOT NULL UNIQUE,
  property_id      uuid NOT NULL REFERENCES marketing.properties (id) ON DELETE CASCADE,
  utm_source       text CHECK (length(utm_source) <= 100),
  utm_medium       text CHECK (length(utm_medium) <= 100),
  utm_campaign     text CHECK (length(utm_campaign) <= 100),
  utm_content      text CHECK (length(utm_content) <= 100),
  utm_term         text CHECK (length(utm_term) <= 100),
  entry_url        text CHECK (length(entry_url) <= 400),
  referrer         text CHECK (length(referrer) <= 300),
  captured_at      timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  -- Cuenta que la ha usado: a partir de ahí solo esa cuenta puede aprovecharla.
  user_id          uuid REFERENCES public.users (id) ON DELETE CASCADE,
  -- SHA-256 del `state` de OAuth del intento en curso: así el retorno de Google/Microsoft
  -- (que solo trae ese `state`) sabe a qué atribución pertenece, sin cookie nueva.
  oauth_state_hash text
);
CREATE INDEX attribution_flows_state_idx ON marketing.attribution_flows (oauth_state_hash) WHERE oauth_state_hash IS NOT NULL;
CREATE INDEX attribution_flows_user_idx ON marketing.attribution_flows (user_id, property_id) WHERE user_id IS NOT NULL;
CREATE INDEX attribution_flows_expiry_idx ON marketing.attribution_flows (expires_at);

-- ── Histórico del origen asignado a mano ─────────────────────────────────────
-- Solo-añadir (un trigger rechaza UPDATE). `previous` = el origen EFECTIVO antes del cambio y
-- `next` = el nuevo origen manual (NULL = se volvió al capturado automáticamente), ambos con
-- {kind, source, medium, campaign, content, term}. `reason` es obligatorio. No datos personales.
CREATE TABLE marketing.inquiry_origin_changes (
  id          bigserial PRIMARY KEY,
  inquiry_id  uuid NOT NULL REFERENCES marketing.property_inquiries (id) ON DELETE CASCADE,
  previous    jsonb NOT NULL,
  next        jsonb,
  reason      text NOT NULL CHECK (length(reason) BETWEEN 5 AND 300),
  actor_label text CHECK (actor_label IS NULL OR length(actor_label) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inquiry_origin_changes_inquiry_idx ON marketing.inquiry_origin_changes (inquiry_id, created_at DESC, id DESC);

CREATE FUNCTION marketing.inquiry_origin_changes_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'marketing.inquiry_origin_changes es solo de añadir';
END $$;
CREATE TRIGGER inquiry_origin_changes_no_update BEFORE UPDATE ON marketing.inquiry_origin_changes
  FOR EACH ROW EXECUTE FUNCTION marketing.inquiry_origin_changes_append_only();
