-- Llamadas telefónicas con el propietario del inmueble, reservadas en Cal.com (evento aparte de las visitas).
-- Ver ledens/backend/INMUEBLES.md, «Llamadas telefónicas». No se tocan 060–067.
--
-- Un mismo interesado (un contacto, una consulta por inmueble) puede tener varias llamadas y varias
-- visitas: lo que las distingue es `appointments.kind`. El estado comercial (`property_inquiries.status`)
-- sigue siendo del interesado; el de cada cita vive en la cita (`status` de Cal.com + `outcome` manual).

-- ── Configuración por inmueble (independiente de la de las visitas presenciales) ─────────────────
-- La disponibilidad real (horarios, excepciones, huecos) la define Cal.com: aquí solo se guarda a qué
-- evento apunta cada inmueble. `call_event_id` es el identificador numérico del tipo de evento de Cal.com;
-- el webhook lo comprueba contra el que llega en la reserva.
ALTER TABLE marketing.properties
  ADD COLUMN call_enabled          boolean  NOT NULL DEFAULT false,
  ADD COLUMN call_booking_url      text     CHECK (call_booking_url IS NULL OR call_booking_url ~ '^https://[^[:space:]]+$'),
  ADD COLUMN call_event_id         text     CHECK (call_event_id IS NULL OR call_event_id ~ '^[0-9]{1,18}$'),
  ADD COLUMN call_duration_minutes smallint CHECK (call_duration_minutes IS NULL OR call_duration_minutes BETWEEN 5 AND 120);

-- Evento configurado inicialmente: «Llamada Calle Diamante 44 Mijas» (15 min, Europe/Madrid, phone_call,
-- confirmación automática). Solo se rellena si el inmueble sigue sin configuración propia.
UPDATE marketing.properties
   SET call_enabled = true,
       call_booking_url = 'https://cal.com/alvaro-jose-navarro-silva/llamada-calle-diamante-44-mijas',
       call_event_id = '8373568',
       call_duration_minutes = 15
 WHERE slug = 'mijas-diamante-44' AND call_booking_url IS NULL;

-- ── Citas: visita presencial o llamada ───────────────────────────────────────────────────────────
-- `outcome`: resultado que apunta el equipo tras la hora de la cita (la llamada no sale de Cal.com):
--   done (realizada) · no_answer (no atendida) · cancelled (cancelada a mano, p. ej. avisó por teléfono;
--   NO cancela nada en Cal.com). NULL = sin resultado todavía. `status` sigue siendo el de Cal.com.
-- `internal_note`: nota del equipo sobre esa cita (la nota comercial del interesado sigue en la consulta).
ALTER TABLE marketing.appointments
  ADD COLUMN kind          text NOT NULL DEFAULT 'property_viewing' CHECK (kind IN ('property_viewing', 'phone_call')),
  ADD COLUMN outcome       text CHECK (outcome IS NULL OR outcome IN ('done', 'no_answer', 'cancelled')),
  ADD COLUMN outcome_at    timestamptz,
  ADD COLUMN internal_note text CHECK (internal_note IS NULL OR length(internal_note) <= 2000);

-- La segunda barrera contra reservas duplicadas pasa a ser por tipo: una llamada y una visita pueden
-- coincidir en hora (son eventos distintos de Cal.com, con disponibilidades independientes).
DROP INDEX IF EXISTS marketing.appointments_confirmed_slot_uq;
CREATE UNIQUE INDEX appointments_confirmed_slot_uq ON marketing.appointments (property_id, kind, starts_at) WHERE status = 'confirmed';
CREATE INDEX appointments_kind_idx ON marketing.appointments (kind, starts_at) WHERE status IN ('confirmed', 'conflict');

-- ── Solicitudes de llamada ───────────────────────────────────────────────────────────────────────
-- Una fila cada vez que una cuenta verificada pide una llamada (solo añadir). Sin precualificación
-- económica: nombre, teléfono y, si quiere, el motivo. El teléfono vigente vive en `contacts.phone`.
CREATE TABLE marketing.call_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id         uuid NOT NULL REFERENCES marketing.property_inquiries (id) ON DELETE CASCADE,
  contact_id         uuid NOT NULL REFERENCES marketing.contacts (id) ON DELETE CASCADE,
  property_id        uuid NOT NULL REFERENCES marketing.properties (id),
  preferred_language text NOT NULL CHECK (preferred_language IN ('es', 'en')),
  reason             text CHECK (reason IS NULL OR length(reason) <= 500),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX call_requests_inquiry_idx ON marketing.call_requests (inquiry_id, created_at DESC);

-- La consulta puede nacer de una llamada sin que haya precualificación: lo único obligatorio de una
-- precualificación (modalidad y plazo) sigue exigiéndolo el CHECK de 067 a cada fila que se inserte.

-- Histórico comercial: un envío de «continuar con la visita» queda como evento del interesado.
ALTER TABLE marketing.inquiry_events DROP CONSTRAINT IF EXISTS inquiry_events_kind_check;
ALTER TABLE marketing.inquiry_events
  ADD CONSTRAINT inquiry_events_kind_check CHECK (kind IN ('status', 'note', 'visit_invitation'));
