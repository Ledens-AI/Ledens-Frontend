# Inmuebles en venta (MVP)

Captación de compradores para inmuebles en venta, con precualificación ligera, reserva de visita en Cal.com y trazabilidad del origen del tráfico. Primer inmueble: `mijas-diamante-44` (Calle Diamante, Mijas). Una visita **no** es una reserva contractual del inmueble.

## Piezas

| Pieza | Dónde |
|---|---|
| Páginas públicas `/inmuebles`, `/inmuebles/:slug` | `frontend/src/components/inmuebles/`, datos en `frontend/src/data/inmuebles.js` |
| Metadatos SEO (título, descripción, canonical, Open Graph, JSON-LD) | `frontend/src/lib/seoMeta.js`; el plugin de `vite.config.js` pre-renderiza `dist/inmuebles[/slug]/index.html` y añade las rutas a `staticwebapp.config.json` |
| Atribución (UTM, URL de entrada, referrer) | `frontend/src/lib/attribution.js` — **solo en memoria**, sin cookies ni storage |
| Esquema `marketing` | `backend/src/db/migrations/060_marketing_inmuebles.sql` y `062_marketing_verificacion_email.sql` (verificación del correo) |
| Lógica | `backend/src/marketing/` (`validation`, `service`, `verificacion`, `cal`, `schedule`, `mensajes`) |
| API | `backend/src/routes/inmuebles.js` |
| Panel de gestión comercial (admins) | `/plataforma` → Inmuebles: `frontend/src/components/plataforma/inmuebles/` (Interesados, Agenda de visitas, Captación), estilos `frontend/src/styles/inmueblesAdmin.css`; lógica `backend/src/marketing/admin.js`, migración `061_marketing_panel_interesados.sql` |
| Tests | `backend/test/inmuebles.test.js`, `backend/test/inmuebles-admin.test.js` (incluye los `privacy:` de la búsqueda y la referencia `test/fixtures/inmuebles-admin-busqueda-golden.json`), `frontend/test/inmuebles.test.js`, `frontend/test/inmuebles-admin.test.js`, `frontend/test/inmuebles-admin-busqueda.test.js` |

## Flujo

Tres pasos en `VisitFlow.jsx`: **1 Tus datos → 2 Verifica tu correo → 3 Elige fecha y hora**.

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
| POST | `/api/inmuebles/:slug/consultas` | público; 202 con `verificationId`; límite 8 / 15 min por IP; campo trampa `website` (misma respuesta, nada guardado ni enviado); máx. 3 códigos/15 min por correo |
| POST | `/api/inmuebles/consultas/verificar-email` | público, `{ verificationId, code }`; límite 30 / 15 min por IP; 200 con token de acceso y enlace de reserva; errores `code_invalid` (+`attemptsLeft`), `code_expired`, `too_many_attempts`, `verification_expired`, `code_not_sent`, `too_many_submissions` (máx. 5 precualificaciones/hora por contacto) |
| POST | `/api/inmuebles/consultas/reenviar-codigo` | público, `{ verificationId }`; límite 8 / 15 min por IP; 429 `resend_too_soon` (+`retryAfterSeconds`) / `too_many_codes`; 410 `verification_expired` |
| POST | `/api/inmuebles/consultas/estado` | público, con el token de acceso de la consulta en el cuerpo (nunca en la URL); exige identidad verificada y token vigente; devuelve solo el estado de **esa** consulta |
| POST | `/api/inmuebles/webhooks/cal` | firma HMAC-SHA256 (`X-Cal-Signature-256`) sobre el cuerpo en bruto; 404 si no hay `CAL_WEBHOOK_SECRET` |
| POST | `/api/inmuebles/admin/consultas/buscar` | solo admin, **solo lectura**. Los criterios van en el **cuerpo JSON**, nunca en la URL: `{ filtros?: { q, inmueble, estado, modalidad, ahorros, hipoteca, plazo, origen, desde, hasta, visitas }, orden?, dir?, pagina?, tam? }`. Listado **paginado en servidor** (`pagina` entero 1–100000, `tam` entero 1–100, por defecto 25) con `orden` = `captacion` \| `visita` \| `estado` y `dir`; `desde`/`hasta` son días de Madrid, `visitas` = `con` \| `sin`, `q` busca por nombre, teléfono o correo (máx. 100 caracteres; sin distinguir acentos). Campo desconocido, estructura que no sea un objeto, tipo incorrecto o valor fuera de límites ⇒ 400 (el mensaje nombra el campo, nunca repite el valor); `Content-Type` distinto de JSON ⇒ 415; con query string ⇒ 400 `query_not_allowed`. Devuelve `{ consultas, total, pagina, tam, orden, dir }`, solo con las columnas de la tabla |
| POST | `/api/inmuebles/admin/resumen` | solo admin, solo lectura. Cuerpo `{ filtros? }` (los mismos filtros; sin paginación). Indicadores calculados en SQL sobre **todos** los registros que cumplen los filtros: `contacts` (personas únicas), `inquiries`, `new_last_7_days`, `visits_pending`, `visits_confirmed`, `visits_done`, `offers` |
| GET | `/api/inmuebles/admin/consultas`, `/admin/resumen`, `/admin/estadisticas` | **RETIRADOS** (antes llevaban `?q=` y los filtros en la URL). Responden **410** `endpoint_retirado` sin leer la URL, sin datos y sin redirigir. Ver «Privacidad de la búsqueda» |
| GET | `/api/inmuebles/admin/opciones` | solo admin. Inmuebles y orígenes existentes, para los desplegables (no admite parámetros) |
| GET | `/api/inmuebles/admin/consultas/:id` | solo admin (el id es un UUID; no admite parámetros). Ficha: contacto, histórico de precualificaciones, citas (sin enlace de gestión, uid ni token), próxima visita, histórico de estados, atribución y consentimientos (vigente + histórico) |
| PATCH | `/api/inmuebles/admin/consultas/:id` | solo admin; `{ status?, note?, updatedAt? }` (`updatedAt` = control de concurrencia → 409 `stale`). Solo toca `property_inquiries`: nunca crea, cancela ni confirma una cita. Queda en `audit_log` (la nota no se copia al log: solo «Nota añadida/actualizada (N caracteres)») y en `marketing.inquiry_events` |
| POST | `/api/inmuebles/admin/consultas/:id/consentimientos/:finalidad/retirada` | solo admin; `{ via }` (`email`, `telefono`, `whatsapp`, `presencial`, `otro`). Añade una fila `withdrawn` (append-only) solo si el consentimiento vigente es `granted`; auditado. **No existe ninguna ruta para conceder consentimientos en nombre del comprador** |
| GET | `/api/inmuebles/admin/visitas` | solo admin; solo admite `rango` e `inmueble` (sin datos personales; cualquier otro parámetro, incluido `q`, ⇒ 400). Agenda desde `marketing.appointments` (citas `confirmed` y `conflict`), `rango` = `hoy` \| `manana` \| `semana` \| `proximas` \| `todas`, filtro `inmueble`; agrupable por `day` (Madrid) y `contadores` |
| POST | `/api/inmuebles/admin/estadisticas` | solo admin, solo lectura; cuerpo `{ filtros? }`. Captación por origen, visitas confirmadas por origen, modalidades, plazos y % de consentimientos; distingue contactos únicos de consultas; sin tasas de conversión |

Todas las rutas `/admin` (también las respuestas de error) llevan `Cache-Control: private, no-store, max-age=0`, `Pragma: no-cache` y `Vary: Cookie`, exigen rol admin en el servidor, pasan por la guarda de origen (CSRF) en todo lo que no es GET — **las tres búsquedas POST incluidas**, que llevan la cookie de sesión — y tienen límite de 240 peticiones/min.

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

## Privacidad de la búsqueda del panel (corrección de la auditoría del PR #204)

**Problema.** El listado, los indicadores y las estadísticas eran `GET` con los criterios en la query string, y `q` puede ser un nombre, un correo o un teléfono. Una URL se registra en proxies, balanceadores, monitorización y herramientas de análisis; un cuerpo, no.

**Solución.** Los tres endpoints que aceptan criterios son ahora `POST` de **solo lectura** con cuerpo JSON (tabla de la API). `admin.js` valida el cuerpo de forma estricta (`parseSearch` → `parseFilters`/`parsePaging`): solo campos conocidos, enteros JSON dentro de sus límites (fuera de rango se rechaza, ya no se recorta), nada de `null`, arrays ni objetos donde va un texto. Las consultas SQL son las mismas y siguen parametrizadas. Los `GET` que quedan (`opciones`, `visitas`, ficha por UUID) solo aceptan los parámetros que declaran y rechazan `q` (400 `query_not_allowed`).

**Rutas antiguas.** Su único consumidor era el panel (`plataforma/inmuebles/api.js`), ya migrado. `GET /admin/consultas`, `/admin/resumen` y `/admin/estadisticas` **no sirven datos**: devuelven 410 para que una pestaña con la versión anterior del panel reciba un mensaje claro («recarga la página») en vez de un 404. No leen la URL, no la repiten y no redirigen. **Retirada:** borrar esas tres líneas de `routes/inmuebles.js` (`retired`) pasada una versión del panel (p. ej. el 18 ene 2027) y su caso en `inmuebles-admin.test.js` (`privacy: the old GET searches are retired`).

**Orden de despliegue.** Backend y frontend se despliegan por workflows distintos. El frontend nuevo necesita el backend nuevo (si llega antes, el panel recibe 404 en las búsquedas hasta que termine el despliegue del backend); la pestaña antigua con el backend nuevo recibe el 410.

**En el navegador.** El término de búsqueda vive solo en el estado de React: ni URL, ni `localStorage`/`sessionStorage`/cookies, ni historial, ni telemetría (prueba estática en `frontend/test/inmuebles-admin-busqueda.test.js`). El Pixel de Meta —lo único de terceros que la app puede cargar, solo con consentimiento de marketing— estaba inicializado en todas las rutas, `/plataforma` incluida; ahora **no se carga en `/plataforma`** y, si ya estaba cargado en una página pública, se pausa con `fbq('consent','revoke')` al entrar (`lib/metaPixel.js`, `App.jsx`).

### Registros y monitorización (qué se ha comprobado y qué no)

Comprobado **en el repositorio** (18 dic 2026, sobre `main` en `459dda6` + esta rama):

| Componente | Resultado |
|---|---|
| Express (`src/app.js`) | No hay middleware de registro de peticiones (ni `morgan` ni equivalente): no se escribe ni la URL, ni el cuerpo, ni las cabeceras, ni las cookies, ni las respuestas. |
| Errores de `/api/inmuebles` | `send()` registra solo `err.code` / `err.name` (prueba `logs:` de `inmuebles-admin.test.js`). |
| Manejador global de errores | **Corregido.** Hacía `console.error('[error]', err)`: un JSON mal formado trae el cuerpo recibido en `err.body`, así que una búsqueda con un correo mal serializada habría acabado en `stdout` → Container Apps → Log Analytics. Ahora, para errores del analizador de JSON y para cualquier error bajo `/api/inmuebles`, solo se registra un código (`entity.parse.failed`…); responde 400/413 en vez de 500. El resto de errores conserva su registro completo. |
| Otros `console.*` con datos de la petición | Solo dos fuera de este alcance, **no modificados**: `routes/oauth.js` (texto de error devuelto por Microsoft) y `routes/ingestion.js` (nombre de fichero hacia `AlertService`, no a la consola). Ninguno recibe términos de búsqueda. |
| Auditoría (`audit_log`) | Las búsquedas no escriben nada (prueba `only SELECTs`); los cambios de estado/nota registran identificadores, nunca la nota ni datos del comprador. |
| Cabeceras de autenticación / cookies / tokens | No se registran en ningún punto de la app. |
| `frontend/nginx.conf` (solo `docker compose` local) | Usa el `access_log` por defecto de nginx, que registra la línea de petición **con su query string**: con los `GET` antiguos habría guardado `?q=`; con `POST` ya no. No registra cuerpos. |
| SDK de telemetría (Application Insights, OpenTelemetry…) | No hay ninguno en `backend/package.json` ni en el frontend. |

**No se ha podido comprobar desde el repositorio** (no hay acceso a Azure desde la sesión; `az` no está disponible). Hay que revisarlo a mano en el portal, en la suscripción `Ledens-subscription-1`, grupo `rg-ledens`:

1. **Container Apps Environment `ledens-env`** → *Monitoring → Logging options / Diagnostic settings*: a qué destinos van los registros de consola y de sistema (el script de aprovisionamiento solo lo enlaza a `log-ledens`) y si hay **registros de acceso HTTP** del ingress activados. Solo debería llegar a `ContainerAppConsoleLogs_CL` lo que escribe la app.
2. **Container App `ledens-backend`** → *Monitoring → Diagnostic settings* y *Application Insights* (la hoja «Observability»): que no tenga App Insights con captura de URL/cuerpo de dependencias o de peticiones.
3. **Static Web App `swa-ledens`** → *Monitoring → Application Insights* y *Diagnostic settings*: SWA hace de proxy de `/api/*`; comprobar que no exporta registros de peticiones con URL a ningún destino.
4. **Log Analytics `log-ledens`** → *Tables / Usage*: qué tablas reciben datos (`ContainerAppConsoleLogs_CL`, `ContainerAppSystemLogs_CL`, `AppRequests`, `AppTraces`, `AzureDiagnostics`…), reglas de exportación de datos (*Data export*), reglas de alertas y libros que citen consultas de usuarios, y quién tiene acceso (*Access control*).
5. **Cualquier otro destino** de esos diagnósticos (cuenta de almacenamiento, Event Hub, SIEM) y su retención.
6. **Meta Events Manager** (píxel `1441327277814616`) → *Configuración → Coincidencia avanzada automática* y *Configuración automática de eventos*: desactivarlas si no se usan (el código del Pixel ya no se carga en `/plataforma`, pero la configuración es de la cuenta de Meta).

### Información histórica (¿pudieron registrarse búsquedas personales?)

- **Periodo expuesto como máximo:** desde el despliegue del PR #204 (`823196e`, 18 dic 2026, workflows de despliegue lanzados a las 15:00 UTC) hasta el despliegue de esta corrección. Antes de #204 no existía el panel ni sus `GET`.
- **Tipología:** el texto escrito en el buscador del panel (nombre, correo o teléfono de interesados) como parámetro `q` de `GET /api/inmuebles/admin/consultas|resumen|estadisticas`, junto a los demás filtros (estado, modalidad, rango de ahorros, hipoteca, plazo…: datos económicos de compradores, pero sin identificar a nadie por sí solos).
- **Sistemas en los que podría haber quedado (no verificable desde el repositorio):** (a) registros del ingress de Container Apps o diagnósticos de Static Web Apps, solo si alguien activó los registros de acceso HTTP; (b) `ContainerAppConsoleLogs_CL` no: la app nunca escribió URLs (ver la tabla anterior); (c) Meta: el Pixel informa de la URL de la **página** (`/plataforma`, que no cambia al buscar), no de las llamadas `fetch`; y no cabe descartar que leyera campos de formulario si la coincidencia avanzada automática estaba activa y quien administraba había aceptado las cookies de marketing.
- **Conservación:** el workspace `log-ledens` se creó con retención de **30 días** (`deploy-new-subscription.sh`), así que cualquier registro del periodo caduca solo, como muy tarde, el **17 ene 2027**; el resto de destinos (si existen) tienen la suya.
- **Consultas para comprobarlo** (Log Analytics `log-ledens`, desde `2026-12-18T15:00:00Z`):

```kusto
// Registros de la app y del sistema que contengan rutas de administración con parámetros
union withsource=T ContainerAppConsoleLogs_CL, ContainerAppSystemLogs_CL
| where TimeGenerated > datetime(2026-12-18T15:00:00Z)
| where * has "/api/inmuebles/admin" and (* has "q=" or * has "%40" or * has "?")
| project TimeGenerated, T

// Si existe Application Insights / diagnósticos con URL de peticiones
union isfuzzy=true AppRequests, AppDependencies, AppTraces, AzureDiagnostics
| where TimeGenerated > datetime(2026-12-18T15:00:00Z)
| where * has "/api/inmuebles/admin" and (* has "q=" or * has "%40")
| take 100
```

- **Si aparece algo:** (1) no borrar nada a mano ni masivamente; anotar tabla, rango de fechas y volumen; (2) dejarlo caducar por retención (≤ 30 días) o, si el responsable de privacidad lo decide, usar la API de *purge* de Log Analytics acotada a esas filas (`/api/inmuebles/admin` + `q=`); (3) valorar si procede notificarlo según el RGPD (art. 33) con el DPO/asesor; (4) revisar quién tuvo acceso a ese workspace. **Los registros de auditoría (`audit_log`) no se tocan:** no contienen términos de búsqueda.
