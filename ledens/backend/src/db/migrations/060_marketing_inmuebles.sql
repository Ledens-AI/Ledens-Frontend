-- Comercialización de inmuebles (MVP): esquema `marketing`.
-- Página pública /inmuebles/<slug>, formulario de precualificación, consentimientos
-- y citas de visita. Las citas las gestiona Cal.com (disponibilidad, confirmaciones,
-- cancelaciones); aquí solo se guardan el interesado, su precualificación, el
-- origen del tráfico y el reflejo de la cita que Cal.com notifica por webhook.
-- Ver ledens/backend/INMUEBLES.md.
--
-- Como en 033/044: ninguna clave foránea hacia `ledens.*` ni hacia tablas de otros
-- módulos; el esquema solo depende de sí mismo.
-- Datos personales (contacts) y económicos (buyer_qualifications): sin API pública
-- de lectura; solo el panel de administradores (requireRole('admin')).
CREATE SCHEMA IF NOT EXISTS marketing;

-- Un inmueble en comercialización. La ficha rica (fotos, textos ES/EN) vive en el
-- frontend (src/data/inmuebles.js); aquí solo lo que el backend necesita validar.
CREATE TABLE marketing.properties (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  title          text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  locality       text NOT NULL,
  price_eur      numeric(12,2) NOT NULL CHECK (price_eur > 0),
  -- Solo 'published' admite consultas nuevas.
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'reserved', 'sold', 'withdrawn')),
  -- Enlace de reserva de Cal.com de este inmueble; NULL ⇒ se usa CAL_BOOKING_URL.
  booking_url    text CHECK (booking_url IS NULL OR booking_url ~ '^https://[^\s]+$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

INSERT INTO marketing.properties (slug, title, locality, price_eur, status)
VALUES ('mijas-diamante-44', 'Calle Diamante 44, Mijas (Málaga)', 'Mijas', 365000, 'published');

-- Una persona, una fila (email sin distinguir mayúsculas).
CREATE TABLE marketing.contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name   text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 2 AND 120),
  email       text NOT NULL CHECK (length(email) <= 254),
  phone       text NOT NULL CHECK (length(phone) BETWEEN 7 AND 20),
  language    text NOT NULL DEFAULT 'es' CHECK (language IN ('es', 'en')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX contacts_email_uq ON marketing.contacts (lower(email));

-- El interés de un contacto en un inmueble: una sola fila por pareja, de modo que
-- reenviar el formulario no duplica registros (añade una precualificación nueva).
CREATE TABLE marketing.property_inquiries (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id        uuid NOT NULL REFERENCES marketing.properties (id),
  contact_id         uuid NOT NULL REFERENCES marketing.contacts (id) ON DELETE CASCADE,
  status             text NOT NULL DEFAULT 'nuevo_interesado' CHECK (status IN (
                       'nuevo_interesado', 'pendiente_de_visita', 'visita_confirmada',
                       'visita_realizada', 'oferta_recibida', 'no_interesado', 'operacion_cerrada')),
  -- Solo el SHA-256 del código que el navegador guarda para consultar el estado de
  -- su visita y que viaja como metadato de la reserva de Cal.com.
  access_token_hash  text UNIQUE,
  -- Atribución de la primera captación (primer contacto, no se sobrescribe).
  utm_source         text CHECK (length(utm_source) <= 100),
  utm_medium         text CHECK (length(utm_medium) <= 100),
  utm_campaign       text CHECK (length(utm_campaign) <= 100),
  utm_content        text CHECK (length(utm_content) <= 100),
  entry_url          text CHECK (length(entry_url) <= 400),
  referrer           text CHECK (length(referrer) <= 300),
  captured_at        timestamptz,
  internal_note      text CHECK (length(internal_note) <= 2000),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, contact_id)
);
CREATE INDEX property_inquiries_property_status_idx ON marketing.property_inquiries (property_id, status, created_at DESC);

-- Respuestas de precualificación. Se conserva el histórico (una fila por envío);
-- vale la última. Nunca se usan para rechazar automáticamente a nadie.
CREATE TABLE marketing.buyer_qualifications (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id           uuid NOT NULL REFERENCES marketing.property_inquiries (id) ON DELETE CASCADE,
  purchase_mode        text NOT NULL CHECK (purchase_mode IN ('contado', 'hipoteca', 'condicionada_venta', 'valorando')),
  savings_range        text CHECK (savings_range IN ('lt_50k', '50k_75k', '75k_100k', '100k_150k', 'gt_150k', 'prefiero_comentarlo')),
  mortgage_status      text CHECK (mortgage_status IN ('preaprobada', 'solicitando', 'sin_consultar')),
  purchase_timeframe   text NOT NULL CHECK (purchase_timeframe IN ('lt_30d', '1_3m', '3_6m', 'gt_6m', 'explorando')),
  -- El estado de la hipoteca solo tiene sentido si necesita hipoteca.
  CHECK (mortgage_status IS NULL OR purchase_mode = 'hipoteca'),
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX buyer_qualifications_inquiry_idx ON marketing.buyer_qualifications (inquiry_id, created_at DESC);

-- Consentimientos comerciales OPCIONALES, uno por finalidad, solo-añadir: el estado
-- vigente de una finalidad es su fila más reciente. Reservar una visita nunca
-- depende de ellos. 'withdrawn' lo registra quien atienda una baja.
CREATE TABLE marketing.consents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id    uuid NOT NULL REFERENCES marketing.contacts (id) ON DELETE CASCADE,
  inquiry_id    uuid REFERENCES marketing.property_inquiries (id) ON DELETE SET NULL,
  purpose       text NOT NULL CHECK (purpose IN ('property_alerts', 'renovation_marketing')),
  status        text NOT NULL CHECK (status IN ('granted', 'not_granted', 'withdrawn')),
  text_version  text NOT NULL CHECK (length(text_version) BETWEEN 1 AND 60),
  language      text NOT NULL CHECK (language IN ('es', 'en')),
  source        text NOT NULL CHECK (length(source) BETWEEN 1 AND 160),
  recorded_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consents_contact_purpose_idx ON marketing.consents (contact_id, purpose, recorded_at DESC);

CREATE FUNCTION marketing.consents_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'marketing.consents es solo de añadir: un cambio de decisión es una fila nueva';
END $$;
CREATE TRIGGER consents_no_update BEFORE UPDATE ON marketing.consents
  FOR EACH ROW EXECUTE FUNCTION marketing.consents_append_only();

-- Reflejo de las reservas de Cal.com (una fila por reserva de Cal.com, `uid`).
-- Un cambio de hora en Cal.com crea una reserva nueva: la anterior pasa a 'rescheduled'.
CREATE TABLE marketing.appointments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id            uuid NOT NULL REFERENCES marketing.property_inquiries (id) ON DELETE CASCADE,
  contact_id            uuid NOT NULL REFERENCES marketing.contacts (id) ON DELETE CASCADE,
  property_id           uuid NOT NULL REFERENCES marketing.properties (id),
  provider              text NOT NULL DEFAULT 'cal.com',
  provider_booking_uid  text NOT NULL CHECK (length(provider_booking_uid) BETWEEN 1 AND 200),
  starts_at             timestamptz NOT NULL,
  ends_at               timestamptz NOT NULL,
  -- 'conflict': Cal.com confirmó una reserva en una hora ya ocupada por otra
  -- confirmada (no debería pasar); no bloquea la hora y avisa al equipo.
  status                text NOT NULL CHECK (status IN ('confirmed', 'cancelled', 'rescheduled', 'conflict')),
  manage_url            text CHECK (manage_url IS NULL OR manage_url ~ '^https://[^\s]+$'),
  last_event_at         timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  UNIQUE (provider, provider_booking_uid)
);
-- Segunda barrera contra reservas duplicadas (la primera es Cal.com): una sola
-- visita confirmada por inmueble y hora de inicio.
CREATE UNIQUE INDEX appointments_confirmed_slot_uq ON marketing.appointments (property_id, starts_at) WHERE status = 'confirmed';
CREATE INDEX appointments_inquiry_idx ON marketing.appointments (inquiry_id, starts_at DESC);

-- Entregas de webhook ya procesadas (idempotencia). Sin cuerpo ni datos personales:
-- solo la huella SHA-256 del cuerpo recibido.
CREATE TABLE marketing.webhook_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider      text NOT NULL DEFAULT 'cal.com',
  event_key     text NOT NULL UNIQUE,
  trigger_event text NOT NULL CHECK (length(trigger_event) <= 60),
  booking_uid   text,
  outcome       text NOT NULL CHECK (outcome IN ('applied', 'stale', 'ignored', 'unmatched', 'conflict')),
  received_at   timestamptz NOT NULL DEFAULT now()
);
