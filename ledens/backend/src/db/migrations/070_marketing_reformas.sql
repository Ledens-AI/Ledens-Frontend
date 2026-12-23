-- CRM de captación de reformas (MVP): solicitudes del formulario público «valoración de mi proyecto»
-- (POST /api/contact), su atribución, su estado comercial y su histórico. Ver ledens/backend/REFORMAS.md.
--
-- Separadas a propósito de las consultas de inmuebles y de `marketing.contacts`: el formulario es público
-- y NO verifica nada, y `contacts` es única por correo (la usa el comprador ya verificado). Reutilizarla
-- dejaría que un envío anónimo modificara un contacto ajeno o quedara asociado a él solo por coincidir
-- el correo. Por lo mismo no hay vínculo con ninguna cuenta (`users`) por correo ni por teléfono.
--
-- Como en 033/044/060: sin claves foráneas hacia `ledens.*` ni hacia tablas de otros módulos (salvo
-- `public.users` para el responsable, como 063). `presupuesto_id` es un uuid de `public.presupuestos`
-- validado al vincular; no se copia ningún importe.

CREATE TABLE marketing.reform_leads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Lo que envió la persona (no se modifica desde el panel).
  full_name       text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 120),
  phone           text NOT NULL CHECK (length(btrim(phone)) BETWEEN 1 AND 40),
  email           text CHECK (length(email) <= 200),
  property_type   text CHECK (property_type IN ('piso', 'chalet', 'unifamiliar', 'otro')),
  municipality    text CHECK (length(municipality) <= 80),
  area_m2         numeric(8,2) CHECK (area_m2 BETWEEN 1 AND 10000),
  budget_band     text CHECK (budget_band IN ('menos_10k', '10k_20k', '20k_35k', '35k_50k', 'mas_50k', 'no_se')),
  start_date      date,
  message         text CHECK (length(message) <= 2000),
  language        text CHECK (language IN ('es', 'en')),

  -- Cualificación interna por presupuesto. Independiente del estado comercial; nunca rechaza a nadie.
  qualification   text NOT NULL CHECK (qualification IN ('por_debajo', 'en_rango', 'por_encima', 'sin_definir')),

  -- Atribución, ya saneada (marketing/validation.js). `origin_kind` se calcula al guardar y no cambia.
  utm_source      text CHECK (length(utm_source) <= 100),
  utm_medium      text CHECK (length(utm_medium) <= 100),
  utm_campaign    text CHECK (length(utm_campaign) <= 100),
  utm_content     text CHECK (length(utm_content) <= 100),
  utm_term        text CHECK (length(utm_term) <= 100),
  entry_url       text CHECK (length(entry_url) <= 400),
  referrer        text CHECK (length(referrer) <= 300),
  origin_kind     text NOT NULL DEFAULT 'unknown' CHECK (origin_kind IN ('campaign', 'organic', 'referral', 'direct', 'unknown')),
  origin_source   text CHECK (length(origin_source) <= 300),
  captured_at     timestamptz NOT NULL,

  -- Cómo llegó a la tabla: formulario, línea de respaldo (la base falló) o importación histórica.
  intake          text NOT NULL DEFAULT 'web' CHECK (intake IN ('web', 'respaldo', 'historico')),
  -- Huella de lo enviado e identificador del envío del navegador: los reintentos no duplican.
  fingerprint     text NOT NULL,
  submission_id   uuid,

  -- Gestión comercial.
  status          text NOT NULL DEFAULT 'nuevo' CHECK (status IN (
                    'nuevo', 'contactado', 'cualificado', 'visita_programada',
                    'presupuesto_enviado', 'ganado', 'perdido', 'descartado')),
  owner_id        uuid REFERENCES public.users (id) ON DELETE SET NULL,
  next_follow_up  date,
  presupuesto_id  uuid,

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reform_leads_captured_idx ON marketing.reform_leads (captured_at DESC);
CREATE INDEX reform_leads_status_idx ON marketing.reform_leads (status, captured_at DESC);
CREATE INDEX reform_leads_fingerprint_idx ON marketing.reform_leads (fingerprint, created_at DESC);
CREATE INDEX reform_leads_followup_idx ON marketing.reform_leads (next_follow_up) WHERE next_follow_up IS NOT NULL;
-- Un presupuesto pertenece como mucho a un lead: así una obra no se cuenta dos veces.
CREATE UNIQUE INDEX reform_leads_presupuesto_uq ON marketing.reform_leads (presupuesto_id) WHERE presupuesto_id IS NOT NULL;

-- Histórico del lead: cambios de estado, notas internas, responsable, seguimiento y vínculo con el
-- presupuesto. Solo-añadir (un trigger rechaza UPDATE); las notas no se editan, se añade otra.
CREATE TABLE marketing.reform_lead_events (
  id           bigserial PRIMARY KEY,
  lead_id      uuid NOT NULL REFERENCES marketing.reform_leads (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('created', 'status', 'note', 'owner', 'follow_up', 'presupuesto')),
  from_value   text CHECK (length(from_value) <= 200),
  to_value     text CHECK (length(to_value) <= 200),
  note         text CHECK (length(note) <= 2000),
  actor_label  text CHECK (actor_label IS NULL OR length(actor_label) <= 200),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'note' OR note IS NOT NULL)
);
CREATE INDEX reform_lead_events_lead_idx ON marketing.reform_lead_events (lead_id, created_at DESC, id DESC);

CREATE FUNCTION marketing.reform_lead_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'marketing.reform_lead_events es solo de añadir';
END $$;
CREATE TRIGGER reform_lead_events_no_update BEFORE UPDATE ON marketing.reform_lead_events
  FOR EACH ROW EXECUTE FUNCTION marketing.reform_lead_events_append_only();

-- Líneas de DATA_DIR/leads.jsonl ya procesadas. La importación es idempotente por esta tabla, y un lead
-- borrado (derecho de supresión) no vuelve a importarse: la fila queda con lead_id a NULL.
CREATE TABLE marketing.reform_lead_imports (
  import_key   text PRIMARY KEY,
  lead_id      uuid REFERENCES marketing.reform_leads (id) ON DELETE SET NULL,
  imported_at  timestamptz NOT NULL DEFAULT now()
);
