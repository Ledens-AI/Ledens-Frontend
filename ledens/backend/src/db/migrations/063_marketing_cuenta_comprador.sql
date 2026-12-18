-- Pedir una visita exige una cuenta de Ledens (Google, Microsoft o correo + contraseña).
-- El inmueble y sus datos públicos se siguen viendo sin cuenta; solo el formulario de
-- precualificación y la reserva piden sesión. Ver ledens/backend/INMUEBLES.md.
--
-- La cuenta fija el correo del comprador (ya no lo teclea). Una cuenta con el correo
-- verificado (Google, Microsoft de confianza, enlace de contraseña o invitación) no necesita
-- otro código; la que se registró con contraseña sin demostrar el correo (users.email_verified
-- = false) sigue pasando por el código de 6 cifras de 062, ligado a esa cuenta. Superar ese
-- código NO marca la cuenta como verificada (eso solo lo hacen los flujos de acceso, que
-- además retiran la contraseña no demostrada): vale solo para la consulta.
--
-- No se tocan 060–062. `user_id` es una clave foránea a `public.users` (no a `ledens.*`).

-- Contacto ↔ cuenta. Se rellena solo al consolidar una consulta con identidad verificada, así
-- que «contacto con cuenta» significa «esta cuenta ya demostró que el correo es suyo».
ALTER TABLE marketing.contacts
  ADD COLUMN user_id uuid REFERENCES public.users (id) ON DELETE SET NULL;
CREATE UNIQUE INDEX contacts_user_idx ON marketing.contacts (user_id) WHERE user_id IS NOT NULL;

-- La verificación pendiente pertenece a la cuenta que la pidió: otra sesión no puede usarla.
-- Las anteriores a esta migración (sin cuenta) no se pueden completar y caducan solas (30 min).
ALTER TABLE marketing.email_verifications
  ADD COLUMN user_id uuid REFERENCES public.users (id) ON DELETE CASCADE;
UPDATE marketing.email_verifications SET invalidated_at = now(), otp_hash = NULL, pending_payload = NULL
 WHERE consumed_at IS NULL AND invalidated_at IS NULL;
