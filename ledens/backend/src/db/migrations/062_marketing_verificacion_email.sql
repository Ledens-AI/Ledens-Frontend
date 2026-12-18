-- Verificación de la titularidad del correo antes de guardar nada de un comprador
-- (corrección de seguridad de 060: el formulario identificaba a la persona solo por el
-- correo que escribía, así que cualquiera podía sobrescribir un contacto ajeno, añadirle
-- precualificaciones y consentimientos, o rotar el código de su consulta).
--
-- Nuevo flujo: el formulario crea una VERIFICACIÓN PENDIENTE (esta tabla); no toca
-- contacts, property_inquiries, buyer_qualifications ni consents. Solo cuando la persona
-- demuestra que recibe el correo (código de 6 cifras) se consolida todo en una transacción.
-- No se edita 060: todo lo nuevo va aquí.

CREATE TABLE marketing.email_verifications (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id          uuid NOT NULL REFERENCES marketing.properties (id) ON DELETE CASCADE,
  -- HMAC(correo en minúsculas) con el secreto del servidor: sirve para limitar y para invalidar
  -- verificaciones anteriores del mismo correo sin guardar el correo en claro en una columna.
  email_hash           text NOT NULL,
  -- Identificador opaco que recibe el navegador; solo se guarda su SHA-256.
  challenge_token_hash text NOT NULL UNIQUE,
  -- Datos del formulario validados (incluye el correo), cifrados con AES-256-GCM y ligados a
  -- esta fila. Se borran al consumirse, invalidarse o caducar.
  pending_payload      text,
  -- HMAC del código vigente. El código se genera al ENVIAR el correo (cuando la cola lo reclama),
  -- así que nunca existe en claro en la base de datos ni en la cola.
  otp_hash             text,
  otp_expires_at       timestamptz,
  attempts             integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- Códigos pedidos para esta verificación (el primero + reenvíos). La cola solo envía el último.
  sent_count           integer NOT NULL DEFAULT 1 CHECK (sent_count >= 1),
  last_sent_at         timestamptz NOT NULL DEFAULT now(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  -- Vida máxima de la solicitud pendiente (el código vale menos: otp_expires_at).
  expires_at           timestamptz NOT NULL,
  verified_at          timestamptz,
  consumed_at          timestamptz,
  invalidated_at       timestamptz
);
CREATE INDEX email_verifications_email_idx ON marketing.email_verifications (property_id, email_hash)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;
CREATE INDEX email_verifications_expires_idx ON marketing.email_verifications (expires_at);

-- Un código pedido = una fila. Sirve para el límite por correo (3 cada 15 min) aunque se
-- empiece una verificación nueva o se borre la anterior. Solo el HMAC del correo.
CREATE TABLE marketing.email_verification_sends (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_hash text NOT NULL,
  sent_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_verification_sends_idx ON marketing.email_verification_sends (email_hash, sent_at DESC);

-- Quién demostró su correo, y los dos códigos de la consulta con funciones DISTINTAS:
--   access_token_hash        (060) → leer el estado de SU consulta; ahora con caducidad.
--   booking_correlation_hash        → solo el webhook de Cal.com lo usa para asociar una reserva.
--                                     No permite consultar ni gestionar nada.
ALTER TABLE marketing.property_inquiries
  ADD COLUMN identity_verified_at         timestamptz,
  ADD COLUMN access_token_expires_at      timestamptz,
  ADD COLUMN booking_correlation_hash     text UNIQUE,
  ADD COLUMN booking_correlation_expires_at timestamptz,
  ADD COLUMN correlation_rotation         integer NOT NULL DEFAULT 0;

-- Las consultas creadas antes de esta corrección no verificaron nada: sus códigos dejan de
-- valer (el comprador real, al volver a pedir visita, verificará su correo).
UPDATE marketing.property_inquiries SET access_token_hash = NULL WHERE identity_verified_at IS NULL;

-- Reservas de Cal.com que no se pueden asociar con certeza a una consulta verificada:
-- revisión manual (sin datos personales; el equipo las ve en Cal.com).
ALTER TABLE marketing.webhook_events
  DROP CONSTRAINT IF EXISTS webhook_events_outcome_check,
  ADD CONSTRAINT webhook_events_outcome_check CHECK (outcome IN ('applied', 'stale', 'ignored', 'unmatched', 'conflict', 'manual_review')),
  ADD COLUMN review_reason text CHECK (length(review_reason) <= 60);
