# Inmuebles en venta (MVP)

Captación de compradores para inmuebles en venta, con precualificación ligera, reserva de visita en Cal.com y trazabilidad del origen del tráfico. Primer inmueble: `mijas-diamante-44` (Calle Diamante, Mijas). Una visita **no** es una reserva contractual del inmueble.

## Piezas

| Pieza | Dónde |
|---|---|
| Páginas públicas `/inmuebles`, `/inmuebles/:slug` | `frontend/src/components/inmuebles/`, datos en `frontend/src/data/inmuebles.js` |
| Metadatos SEO (título, descripción, canonical, Open Graph, JSON-LD) | `frontend/src/lib/seoMeta.js`; el plugin de `vite.config.js` pre-renderiza `dist/inmuebles[/slug]/index.html` y añade las rutas a `staticwebapp.config.json` |
| Atribución (UTM, URL de entrada, referrer) | `frontend/src/lib/attribution.js` — **solo en memoria**, sin cookies ni storage |
| Esquema `marketing` | `backend/src/db/migrations/060_marketing_inmuebles.sql`, `062_marketing_verificacion_email.sql` (verificación del correo) y `063_marketing_cuenta_comprador.sql` (cuenta del comprador) |
| Lógica | `backend/src/marketing/` (`validation`, `service`, `verificacion`, `cal`, `schedule`, `mensajes`) |
| API | `backend/src/routes/inmuebles.js` |
| Panel de gestión comercial (admins) | `/plataforma` → Inmuebles: `frontend/src/components/plataforma/inmuebles/` (Interesados, Agenda de visitas, Captación), estilos `frontend/src/styles/inmueblesAdmin.css`; lógica `backend/src/marketing/admin.js`, migración `061_marketing_panel_interesados.sql` |
| Tests | `backend/test/inmuebles.test.js`, `backend/test/inmuebles-admin.test.js`, `frontend/test/inmuebles.test.js`, `frontend/test/inmuebles-admin.test.js` |

## Flujo

**El inmueble se ve sin registrarse; pedir visita exige una cuenta** (migración 063). En `VisitFlow.jsx`: **0 Tu cuenta (Google, Microsoft o correo y contraseña) → 1 Tus datos → 2 Verifica tu correo (solo si la cuenta no lo tiene ya comprobado) → 3 Elige fecha y hora**.

- Sin sesión, la sección muestra una puerta con Google/Microsoft (`/api/auth/<proveedor>?destino=inmueble.<slug>`, que devuelve a `/inmuebles/<slug>#visita`), «Crear cuenta» (`/registro?redirect=…`) y «Ya tengo cuenta» (`/auth?redirect=…`). Las rutas `consultas`, `verificar-email`, `reenviar-codigo` y `mi-consulta` exigen sesión (`requireAuth`, 401 `login_required`); la ficha pública y `GET /:slug/estado` siguen abiertas.
- El correo es **el de la cuenta** (se ignora el del cuerpo). Cuenta con `users.email_verified = true` (Google/Microsoft de confianza o enlace de invitación): la consulta se guarda en el acto (201, sin código). Cuenta con contraseña sin correo comprobado: flujo con código de 6 cifras ligado al `user_id` (202); acertar el código **no** marca `users.email_verified` (eso lo exige la protección contra el secuestro previo de cuentas); tras un código correcto la cuenta queda recordada (`marketing.contacts.user_id` + consulta con `identity_verified_at`) y no se vuelve a pedir.
- `GET /api/inmuebles/:slug/mi-consulta` (sesión; `private, no-store`) sustituye al token guardado en el navegador: devuelve estado, contacto, cita y enlace de reserva, y renueva el código de correlación solo si ha caducado. `POST /consultas/estado` (token) queda como compatibilidad.
- Límite conocido: la URL de reserva de Cal.com es pública; una reserva hecha directamente en cal.com sin código de correlación no se puede impedir desde aquí, y el webhook la deja en `manual_review` / `unmatched` (nunca se asocia por correo).

1. El comprador rellena el formulario (nombre y apellidos, email, teléfono, forma de compra, ahorros —opcional y solo si aplica—, estado de la hipoteca —solo con hipoteca—, plazo). No se pide DNI, nóminas ni extractos. Nunca se rechaza a nadie automáticamente.
2. `POST /api/inmuebles/:slug/consultas` **no guarda al contacto**: valida, crea una *verificación pendiente* (`marketing.email_verifications`, con los datos cifrados) y encola un correo con un código de 6 cifras. Devuelve solo `{ status: 'pending_verification', verificationId, resendAfterSeconds, codeValidMinutes }`: sin token de acceso, sin enlace de reserva y sin diferencia alguna entre un correo conocido y uno nuevo.
3. El comprador escribe el código (`POST /api/inmuebles/consultas/verificar-email`). Solo si es correcto, en **una sola transacción** que consume el código: se crea o actualiza el contacto, la consulta, la precualificación (histórico), los consentimientos expresamente marcados y la atribución original, y se devuelve el token de acceso de la consulta y la URL de reserva de Cal.com (con nombre, email, idioma y un `metadata[ledens_inquiry]=<código de correlación>`).
4. El visitante reserva en el calendario embebido (Cal.com decide disponibilidad real, confirmación, cancelación y cambio).
5. Cal.com avisa por webhook; el backend verifica la firma, **asocia la reserva solo con garantías** (ver «Asociación de reservas»), la guarda de forma idempotente (`marketing.appointments`), actualiza el estado comercial y avisa a Ledens. La página consulta `POST /api/inmuebles/consultas/estado` y muestra «Visita confirmada».
6. Recordatorio al comprador 24 h antes (cola de notificaciones, `event_type = 'visit_reminder'`); si reserva con menos de 24 h no hay recordatorio.

Consentimientos: dos casillas independientes, desmarcadas y opcionales (`property_alerts`, `renovation_marketing`); nunca condicionan la visita. **Verificar el correo no es un consentimiento comercial**: solo se registran las casillas marcadas en la solicitud verificada, y nada antes de verificar. Cada una es una fila de `marketing.consents` (propósito, estado, fecha UTC, versión del texto, idioma, origen). Es append-only (un trigger rechaza `UPDATE`).

## Verificación del correo (corrección de seguridad de la 062)

**Vulnerabilidad corregida.** La primera versión identificaba al contacto solo por su email, sin comprobar que fuera suyo: cualquiera podía sobrescribir nombre/teléfono/idioma de un contacto existente, añadirle precualificaciones y consentimientos comerciales falsos, rotar el token de una consulta ajena y, con el email, obtener el estado y el enlace de gestión de las citas de otra persona; el webhook además asociaba reservas «a ojo» por el correo del asistente.

**Mecanismo.**

- Código de 6 cifras con `crypto.randomInt`; se genera **cuando la cola reclama el mensaje** (como los enlaces de invitación y de contraseña), así el código nunca está en claro en la base ni en la cola; de él solo se guarda un HMAC-SHA256 (clave del servidor + id de la verificación + código), comparado en tiempo constante.
- Caduca a los 10 min del envío; la solicitud entera vive 30 min. Máx. 5 intentos por código; ≥ 60 s entre reenvíos; máx. 3 códigos por correo cada 15 min (`email_verification_sends`, bajo un bloqueo consultivo por correo); un código nuevo invalida los anteriores del mismo correo e inmueble; uso único.
- Verificar y consumir es atómico: la fila se bloquea (`SELECT … FOR UPDATE`) y, si el código es correcto, se consolida y se marca consumida en la misma transacción. Los intentos fallidos se confirman aparte, así que no se pueden deshacer con un fallo posterior.
- El cuerpo de `verificar-email` solo aporta `verificationId` y `code`; el correo, el inmueble y los datos salen de lo guardado al pedir el código (cifrados con AES-256-GCM, AAD = id de la verificación). El identificador que ve el cliente es opaco; en base solo está su SHA-256.
- No hay enumeración de usuarios: la respuesta pública es idéntica exista o no el correo. Un correo conocido **no** modifica ningún dato hasta verificarse, no invalida tokens previos y no da acceso a citas anteriores.
- Una limpieza (al arrancar y cada hora, `purgeVerifications()`) borra las solicitudes caducadas, las consumidas/invalidadas con más de un día y el registro de envíos de más de un día. Nada de códigos, tokens ni datos personales va a los logs.
- **Falla cerrado**: sin clave del servidor o sin poder encolar el correo, `consultas` responde 503 `verification_unavailable`, no guarda nada y no concede nada.

**Dos tokens distintos.** El *token de acceso* (aleatorio, 7 días, solo su SHA-256 en base) permite `consultas/estado` y solo existe tras verificar. El *código de correlación* del enlace de reserva (HMAC derivado de la clave del servidor, el id de la consulta y un contador de rotación; solo su SHA-256 en base, con caducidad) **solo sirve al webhook**: no consulta ni gestiona citas. Verificar de nuevo el mismo correo rota ambos. Las consultas anteriores a la 061 quedan sin token de acceso (la migración lo anula) y sin identidad verificada.

## Asociación de reservas (webhook de Cal.com)

Se acabó la asociación automática por correo. Una reserva nueva se asocia solo si hay (a) una reprogramación de una reserva ya asociada (`rescheduleUid`) o (b) un código de correlación válido y no caducado, **y** además: la consulta tiene la identidad verificada, el tipo de evento de Cal.com es el del inmueble (si el payload lo trae) y el correo de algún asistente es el del contacto verificado. Cualquier otra cosa → resultado `manual_review` (`webhook_events.review_reason`: `no_token`, `token_invalid`, `not_verified`, `property_mismatch`, `attendee_mismatch`) con un aviso interno **sin datos personales** (id de reserva y motivo), o `unmatched` si ni siquiera parece una reserva nuestra. Se mantienen la firma HMAC y la idempotencia.

## API

| Método | Ruta | Acceso |
|---|---|---|
| GET | `/api/inmuebles/:slug/estado` | público: solo si el inmueble está publicado y si la reserva está operativa |
| GET | `/api/inmuebles/:slug/mi-consulta` | **sesión**; `{ exists: false }` o estado, contacto, cita y enlace de reserva de la propia cuenta |
| POST | `/api/inmuebles/:slug/consultas` | **sesión** (401 `login_required`); 201 si la cuenta ya tiene el correo comprobado, si no  202 con `verificationId`; límite 8 / 15 min por IP; campo trampa `website` (misma respuesta, nada guardado ni enviado); máx. 3 códigos/15 min por correo |
| POST | `/api/inmuebles/consultas/verificar-email` | público, `{ verificationId, code }`; límite 30 / 15 min por IP; 200 con token de acceso y enlace de reserva; errores `code_invalid` (+`attemptsLeft`), `code_expired`, `too_many_attempts`, `verification_expired`, `code_not_sent`, `too_many_submissions` (máx. 5 precualificaciones/hora por contacto) |
| POST | `/api/inmuebles/consultas/reenviar-codigo` | público, `{ verificationId }`; límite 8 / 15 min por IP; 429 `resend_too_soon` (+`retryAfterSeconds`) / `too_many_codes`; 410 `verification_expired` |
| POST | `/api/inmuebles/consultas/estado` | público, con el token de acceso de la consulta en el cuerpo (nunca en la URL); exige identidad verificada y token vigente; devuelve solo el estado de **esa** consulta |
| POST | `/api/inmuebles/webhooks/cal` | firma HMAC-SHA256 (`X-Cal-Signature-256`) sobre el cuerpo en bruto; 404 si no hay `CAL_WEBHOOK_SECRET` |
| GET | `/api/inmuebles/admin/consultas` | solo admin. Listado **paginado en servidor** (`pagina`, `tam` ≤ 100, por defecto 25) con `orden` = `captacion` \| `visita` \| `estado` y `dir`; filtros `inmueble`, `estado`, `modalidad`, `ahorros`, `hipoteca`, `plazo`, `origen`, `desde`, `hasta` (días de Madrid), `visitas` = `con` \| `sin`, búsqueda `q` (nombre, teléfono, correo; sin distinguir acentos). Devuelve `{ consultas, total, pagina, tam, orden, dir }`, solo con las columnas de la tabla |
| GET | `/api/inmuebles/admin/resumen` | solo admin. Indicadores calculados en SQL sobre **todos** los registros que cumplen los mismos filtros: `contacts` (personas únicas), `inquiries`, `new_last_7_days`, `visits_pending`, `visits_confirmed`, `visits_done`, `offers` |
| GET | `/api/inmuebles/admin/opciones` | solo admin. Inmuebles y orígenes existentes, para los desplegables |
| GET | `/api/inmuebles/admin/consultas/:id` | solo admin. Ficha: contacto, histórico de precualificaciones, citas (sin enlace de gestión, uid ni token), próxima visita, histórico de estados, atribución y consentimientos (vigente + histórico) |
| PATCH | `/api/inmuebles/admin/consultas/:id` | solo admin; `{ status?, note?, updatedAt? }` (`updatedAt` = control de concurrencia → 409 `stale`). Solo toca `property_inquiries`: nunca crea, cancela ni confirma una cita. Queda en `audit_log` (la nota no se copia al log: solo «Nota añadida/actualizada (N caracteres)») y en `marketing.inquiry_events` |
| POST | `/api/inmuebles/admin/consultas/:id/consentimientos/:finalidad/retirada` | solo admin; `{ via }` (`email`, `telefono`, `whatsapp`, `presencial`, `otro`). Añade una fila `withdrawn` (append-only) solo si el consentimiento vigente es `granted`; auditado. **No existe ninguna ruta para conceder consentimientos en nombre del comprador** |
| GET | `/api/inmuebles/admin/visitas` | solo admin. Agenda desde `marketing.appointments` (citas `confirmed` y `conflict`), `rango` = `hoy` \| `manana` \| `semana` \| `proximas` \| `todas`, filtro `inmueble`; agrupable por `day` (Madrid) y `contadores` |
| GET | `/api/inmuebles/admin/estadisticas` | solo admin. Captación por origen, visitas confirmadas por origen, modalidades, plazos y % de consentimientos; distingue contactos únicos de consultas; sin tasas de conversión |

Todas las rutas `/admin` responden con `Cache-Control: private, no-store`, exigen rol admin en el servidor, pasan por la guarda de origen (CSRF) en las escrituras y tienen límite de 240 peticiones/min.

No hay ningún endpoint público que devuelva datos de otros compradores. Los estados comerciales son: `nuevo_interesado`, `pendiente_de_visita`, `visita_confirmada`, `visita_realizada`, `oferta_recibida`, `no_interesado`, `operacion_cerrada`.

## Variables de entorno (sin valores)

| Variable | Dónde | Descripción |
|---|---|---|
| `CAL_BOOKING_URL` | backend (ACA) | URL pública del tipo de evento de Cal.com, p. ej. `https://cal.com/<usuario>/visita-diamante-44`. Alternativa por inmueble: `marketing.properties.booking_url` |
| `CAL_WEBHOOK_SECRET` | backend (ACA), **secreto** | Secreto de firma del webhook. Guardar en Key Vault (`cal-webhook-secret`) y referenciar con `secretref` como el resto de secretos |
| `INMUEBLES_OTP_SECRET` | backend (ACA), **secreto nuevo** | Clave del servidor (≥ 32 caracteres aleatorios) para el HMAC de los códigos, el cifrado de los datos pendientes y los códigos de correlación. Crear en Key Vault (`inmuebles-otp-secret`) y referenciar con `secretref`. Si falta se deriva de `JWT_SECRET` (ya presente en ACA); sin ninguno de los dos el formulario falla cerrado (503). **Rotarla** invalida las verificaciones pendientes y deja los códigos de correlación ya emitidos sin efecto (esas reservas irán a revisión manual) |
| `VITE_PUBLIC_SITE_URL` | build del frontend | Dominio público si no es el de SWA (canonical, Open Graph, JSON-LD). Opcional |

Mientras falte `CAL_BOOKING_URL` **o** `CAL_WEBHOOK_SECRET`, la página guarda la consulta (tras verificar el correo) pero dice con claridad que la reserva online no está disponible (no simula calendario ni confirma nada).

### Envío del correo con el código

Usa la infraestructura existente, sin proveedor nuevo: la cola `ledens.transaction_alerts` (`event_type = 'email_verification'`, `payload` solo con `verification_id` y `sent_count`) y la Logic App `ledens-transaction-alerts` (cuenta de Microsoft 365 de Ledens). El destinatario, el asunto y el código se construyen al reclamar (`emailVerificationMessage` en `mensajes.js`); el asunto no lleva el código. Un envío sustituido por un reenvío o por una solicitud nueva, o ya verificado/caducado, se cierra sin enviar. **No se simula el envío en producción**: sin cola no hay código y el formulario falla cerrado.

**Latencia:** la Logic App consulta la cola **cada minuto** (`ledens/infra/build-transaction-alerts-logicapp.mjs`, `Every_minute`; hasta el 18 Dic 2026 era cada 5 minutos), de modo que el código suele llegar en 1–2 min. El cambio solo rige cuando se vuelve a desplegar la Logic App con `ledens/infra/deploy-transaction-alerts.ps1 -AuthorizedSecretRead -Enable` (sin `-Enable` el script la deja desactivada). El código vale 10 min desde que se genera al reclamar. La entrega es *at-least-once*: un reintento de la cola vuelve a generar un código y solo el último vale.

## Configuración pendiente en Cal.com (paso a paso)

1. Crear el tipo de evento «Visita Calle Diamante 44»: 30 min, ubicación presencial (dirección exacta, solo en el correo de confirmación), zona horaria Europe/Madrid.
2. Disponibilidad: lunes a viernes 17:00–19:00, sábado 10:00–14:00, domingo ninguna. Intervalo de huecos 30 min, **preaviso mínimo 2 h**, una reserva por hueco (sin asientos) y sin solapes con otros eventos.
3. Correos de confirmación al invitado y notificación al anfitrión activados; cancelar/reprogramar permitido (enlace `/booking/<uid>` en el correo).
4. **No** activar los recordatorios (workflows) de Cal.com: el de 24 h lo envía este backend.
5. Webhook: URL `https://<host de SWA>/api/inmuebles/webhooks/cal`, eventos `BOOKING_CREATED`, `BOOKING_RESCHEDULED`, `BOOKING_CANCELLED`, y el secreto = `CAL_WEBHOOK_SECRET`.
6. Hacer una reserva de prueba real y comprobar: fila en `marketing.appointments`, estado «Visita confirmada» en la página, aviso interno y recordatorio. Los nombres de campo del payload (`uid`, `rescheduleUid`, `metadata`) están basados en la documentación de Cal.com y **no se han podido probar contra el servicio real**.
7. Comprobar que el iframe de Cal.com carga dentro de la página; si no, cambiar `bookingMode` a `'link'` en `frontend/src/data/inmuebles.js`.

La cola de notificaciones y la Logic App deben estar activas para que lleguen los avisos y recordatorios (`NOTIFICATIONS.md`).

## Añadir fotografías reales

Copiar los ficheros a `frontend/public/inmuebles/<slug>/` y rellenar `photos` en `frontend/src/data/inmuebles.js` (`{ src, width, height, alt: { es, en } }`). `og:image` y el campo `image` del JSON-LD solo aparecen cuando hay al menos una.

## Añadir otro inmueble

Insertar la fila en `marketing.properties` (nueva migración, nunca editar la 060) y añadir su entrada en `PROPERTIES` del frontend con el mismo `slug`.

## Limitaciones conocidas

- Panel de administración (`/plataforma` → Inmuebles): ver «Panel de gestión comercial» más abajo para sus límites.
- Sin enlace de baja de consentimientos para el comprador; el equipo registra la retirada que el comprador pide por otro medio (ficha → Consentimientos → «Registrar retirada»).
- Sin captcha: honeypot + límites de tasa. Siguiente paso razonable: Cloudflare Turnstile.
- Sin certificado de eficiencia energética en la ficha (obligatorio en anuncios en España): pendiente de recibirlo.
- Si un comprador reserva sin pasar por el formulario (o con un código de correlación caducado/rotado), la reserva **no** se asocia: queda en `webhook_events` como `manual_review`/`unmatched` y Ledens la revisa a mano.
- Retraso del correo con el código de hasta ~5 min por la recurrencia de la Logic App (ver arriba) y posibles duplicados por la entrega *at-least-once* (solo vale el último código).
- Un tercero que conozca un correo puede agotar los 3 códigos/15 min de ese correo y bloquear temporalmente a su dueño (la contrapartida de no enumerar usuarios y limitar el envío); no obtiene ningún dato ni acceso.
- Los límites por IP son en memoria, por réplica de ACA; los límites por correo (3 códigos/15 min) y por código (5 intentos) sí son globales, en base de datos.
- Los nombres de campo del payload de Cal.com usados para endurecer la asociación (`type`/`eventType.slug`, `rescheduleUid`, `metadata`, `attendees[].email`) siguen basados en la documentación y **no se han probado contra el servicio real**; si Cal.com no devolviera `metadata`, las reservas irán a revisión manual en lugar de asociarse mal.
- La migración 062 anula los tokens de acceso de las consultas anteriores (no estaban verificados): enlaces de estado antiguos dejan de funcionar; quien vuelva a verificar su correo recupera el acceso.
- Meta Pixel (ya existente, solo tras aceptar cookies de marketing) carga en toda la web; el formulario no envía eventos ni datos personales.

## Panel de gestión comercial (`/plataforma` → Inmuebles, solo administradores)

Tres pantallas, en el menú de administración antes de «Gestión financiera»: **Interesados** (indicadores, filtros, búsqueda, tabla ordenable con paginación en servidor y ficha lateral), **Agenda de visitas** (reflejo de Cal.com por día, hora de Madrid) y **Captación** (origen del tráfico, modalidades, plazos y consentimientos).

- «Total de interesados» cuenta **personas únicas**; una persona interesada en dos inmuebles tiene dos consultas (se muestra el recuento de consultas al lado). «Nuevos» = captados en los últimos 7 días naturales de Madrid (no el estado `nuevo_interesado`, porque con Cal.com activo el formulario ya deja la consulta en `pendiente_de_visita`); al pulsar el indicador, la tabla filtra exactamente por esos días. Los indicadores de visitas cuentan consultas por **estado comercial**.
- «Próxima visita» = la siguiente cita futura `confirmed` en `marketing.appointments`. «Origen» = `utm_source` en minúsculas, o «Directo» si no hay.
- La información económica se muestra como **declarada por el comprador**, nunca como solvencia verificada, y no se usa para excluir a nadie automáticamente (no hay puntuación).
- El cambio manual de estado no toca las citas. Se puede marcar «Visita confirmada» sin cita (la ficha lo avisa); un webhook posterior de Cal.com puede volver a calcular el estado.
- El enlace de gestión de Cal.com (`manage_url`) **no se muestra** nunca: cualquiera que lo tenga puede cancelar o reprogramar. Tampoco se exponen hashes de token ni uids de reserva.
- `marketing.inquiry_events` (migración 061) guarda el histórico de estados (origen `formulario`, `cal` o `admin`) y las notas (sin texto); es append-only. La migración rellena un evento inicial por consulta existente y añade los índices del panel.
- Datos personales: viven solo en memoria mientras la pantalla está abierta (ni `localStorage` ni la URL), las respuestas no se cachean y el backend no los escribe en logs.
- Estado de verificación del correo: la ficha lo muestra (`identity_verified_at`); no hay filtro todavía (la columna `property_inquiries.identity_verified_at`, migración 062, ya existe; las consultas anteriores a la verificación quedan sin verificar). Pendiente de una iteración del panel.
- Fuera de alcance: campañas, WhatsApp masivo, CRM genérico, scoring, documentos de solvencia, verificación bancaria, embudos configurables, integraciones publicitarias, exportación masiva, ofertas y arras.
- Solo español (como el resto de paneles de equipo). En «Ver como» el módulo no muestra datos.
