-- Panel de gestión comercial de interesados en inmuebles (ledens.es/plataforma → Inmuebles).
-- Ver ledens/backend/INMUEBLES.md. No cambia ninguna tabla existente: añade
--   · el histórico de cambios del estado comercial (quién, cuándo y por qué vía) y
--   · los índices que necesitan la paginación, el orden, el filtrado y la agenda.
-- Como en 033/044/060: sin claves foráneas hacia `ledens.*`; el esquema solo depende de sí mismo.

-- Histórico del estado comercial de una consulta. Solo-añadir (un trigger rechaza UPDATE).
-- No guarda datos personales: ni el texto de las notas ni nada del comprador; `actor_label`
-- es el nombre de quien del equipo hizo el cambio (NULL cuando lo hizo el sistema).
--   source: 'formulario' (el comprador rellenó el formulario), 'cal' (reflejo de una reserva
--           de Cal.com) o 'admin' (cambio manual en el panel).
--   kind:   'status' (cambio de estado) o 'note' (se editó la nota interna; sin su texto).
CREATE TABLE marketing.inquiry_events (
  id           bigserial PRIMARY KEY,
  inquiry_id   uuid NOT NULL REFERENCES marketing.property_inquiries (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('status', 'note')),
  from_status  text,
  to_status    text,
  source       text NOT NULL CHECK (source IN ('formulario', 'cal', 'admin')),
  actor_label  text CHECK (actor_label IS NULL OR length(actor_label) <= 200),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'status' OR to_status IS NOT NULL)
);
CREATE INDEX inquiry_events_inquiry_idx ON marketing.inquiry_events (inquiry_id, created_at DESC, id DESC);

CREATE FUNCTION marketing.inquiry_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'marketing.inquiry_events es solo de añadir';
END $$;
CREATE TRIGGER inquiry_events_no_update BEFORE UPDATE ON marketing.inquiry_events
  FOR EACH ROW EXECUTE FUNCTION marketing.inquiry_events_append_only();

-- Las consultas ya existentes (anteriores a esta migración) arrancan con su estado actual como
-- primer evento, para que el histórico nunca quede vacío. Su origen real no se puede saber.
INSERT INTO marketing.inquiry_events (inquiry_id, kind, from_status, to_status, source, created_at)
SELECT id, 'status', NULL, status, 'formulario', created_at FROM marketing.property_inquiries;

-- Listado (orden por fecha de captación, que es COALESCE(captured_at, created_at)).
CREATE INDEX property_inquiries_captured_idx ON marketing.property_inquiries ((COALESCE(captured_at, created_at)) DESC);
-- Filtro y agrupación por origen (utm_source sin distinguir mayúsculas).
CREATE INDEX property_inquiries_source_idx ON marketing.property_inquiries ((lower(utm_source)));
-- Unir con el contacto (la restricción UNIQUE (property_id, contact_id) solo sirve buscando por inmueble).
CREATE INDEX property_inquiries_contact_idx ON marketing.property_inquiries (contact_id);
-- Agenda y «próxima visita»: citas vigentes por hora de inicio.
CREATE INDEX appointments_live_starts_idx ON marketing.appointments (starts_at) WHERE status IN ('confirmed', 'conflict');
