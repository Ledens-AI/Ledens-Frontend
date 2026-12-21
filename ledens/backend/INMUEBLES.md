# Inmuebles en venta (MVP)

Captación de compradores para inmuebles en venta, con precualificación ligera, reserva de visita en Cal.com y trazabilidad del origen del tráfico. Primer inmueble: `mijas-diamante-44` (Calle Diamante, Mijas). Una visita **no** es una reserva contractual del inmueble.

## Piezas

| Pieza | Dónde |
|---|---|
| Páginas públicas `/inmuebles`, `/inmuebles/:slug` | `frontend/src/components/inmuebles/` (`PropertyView.jsx` presentacional, reutilizada por la vista previa del admin); los datos llegan de la API (`frontend/src/lib/inmueblesApi.js`), **sin redespliegue** al publicar o editar |
| Panel de administración «Inmuebles» (Gestión de inmuebles, Interesados, Visitas) | `frontend/src/components/plataforma/inmuebles/`, estilos `frontend/src/styles/inmuebles-admin.css`; solo rol `admin` |
| SEO dinámico (título, descripción, canonical, Open Graph, JSON-LD) | `backend/src/marketing/seo.js`, `GET /api/inmuebles/seo[/:slug]` (shell del SPA con la `<head>` ya resuelta). Textos propios o generados por defecto con los datos guardados |
| Atribución (UTM, URL de entrada, referrer) | `frontend/src/lib/attribution.js` — **solo en memoria**, sin cookies ni storage del navegador; lo que debe sobrevivir a Google/Microsoft, al registro o a una recarga se guarda 2 h en el servidor con un identificador opaco (ver «Atribución») · `backend/src/marketing/atribucion.js` |
| Esquema `marketing` | migraciones `060_marketing_inmuebles.sql`, `061_marketing_panel_interesados.sql`, `062_marketing_verificacion_email.sql` (verificación del correo), `063_marketing_cuenta_comprador.sql` (cuenta del comprador), `064_marketing_gestion_inmuebles.sql` (gestión de fichas) `065_marketing_ficha_contenido.sql` (contenido editorial de la ficha), `067_marketing_tipo_interesado.sql` (particular o inmobiliaria) y `068_marketing_atribucion.sql` (atribución temporal, `utm_term` y origen manual), `069_marketing_llamadas_telefonicas.sql` (llamadas telefónicas: configuración por inmueble, tipo de cita, resultado y solicitudes) |
| Lógica | `backend/src/marketing/` (gestión: `properties`, `fields`, `readiness`, `publicView`, `files`, `images`, `assets`, `storage`, `seo`, `labels`, `common`; consultas: `validation`, `service`, `verificacion`, `cal`, `schedule`, `mensajes`, `admin`) |
| API | `backend/src/routes/inmuebles.js` (público + consultas + webhook + panel comercial) y `backend/src/routes/inmueblesAdmin.js` (gestión de fichas) |
| Panel de administración «Inmuebles» (Gestión de inmuebles, Interesados, Agenda de visitas, Captación) | `frontend/src/components/plataforma/inmuebles/` (gestión: `Lista`, `Editor`, `apiPropiedades.js`, estilos `inmuebles-admin.css`; comercial: `Interesados`, `Agenda`, `Captacion`, `api.js`, estilos `inmueblesAdmin.css`); solo rol `admin` |
| Tests | `backend/test/inmuebles.test.js`, `inmuebles-admin.test.js`, `inmuebles-gestion.test.js`, `frontend/test/inmuebles.test.js`, `inmuebles-admin.test.js` |

## Arquitectura de la gestión de inmuebles

- **Un inmueble = una fila de `marketing.properties`** con los apartados A–F (general, ubicación, características, equipamiento, gastos, certificado energético) más reserva y SEO. Lo privado (apartado G: propietario, cargas, hipoteca, notas…) vive en **otra tabla** (`marketing.property_private`) que ninguna consulta pública toca: la respuesta pública se construye con una lista blanca de campos (`publicView.js`), nunca «quitando» campos de la fila.
- **Valores desconocidos = `NULL`**; el cero es un valor (`0 terrazas` ≠ «sin indicar»). No se inventan importes, superficies, calificaciones energéticas ni fotos. La superficie de `mijas-diamante-44` (130 m²) **no** se atribuye a construida ni útil.
- **Concurrencia optimista**: cada ficha lleva `version`; guardar con una versión vieja devuelve 409 y no sobrescribe. Fotos y documentos tienen su propia vida y no suben la versión.
- **Estados** (`draft`, `published`, `reserved`, `sold`, `withdrawn`, `archived`) con tabla de transiciones; cada cambio queda en `audit_log`. Para pasar a `published` desde borrador/retirado se exige la lista de requisitos (`readiness.js`: título, descripción, municipio y provincia, precio, al menos una foto real, estado del certificado energético…) **y** que el admin confirme las fotos. Los inmuebles con consultas, visitas o contactos no se borran: se archivan (`DELETE` solo funciona en borradores que nunca se publicaron y sin actividad comercial).
- **Slugs**: editable; el anterior queda en `marketing.property_slug_history` y la API pública devuelve `{ redirectTo }` (el endpoint SEO responde 301), así los enlaces ya compartidos —y los de Cal.com— siguen funcionando.
- **Privacidad de ubicación**: `locationPrecision` (`exact`, `street`, `area`, `municipality`) decide qué se publica; la calle, el número y las coordenadas exactas solo salen si el nivel lo permite.
- **Archivos** (`storage.js`, `images.js`, `files.js`, `assets.js`): fotos con `sharp` → WebP completo (≤ 2400 px) + miniatura (480 px), se eliminan EXIF/GPS, el tipo se comprueba por los bytes (no por extensión ni `Content-Type`), nombres seguros, duplicados detectados por SHA-256. **Nunca** hay imágenes en Postgres (solo metadatos y la clave del blob). Los documentos públicos se sirven por `GET /api/inmuebles/documentos/:id` solo si la ficha está publicada; los privados únicamente por la ruta de admin con sesión. Contenedores separados (público/privado) y ningún enlace del blob es directo.
- **Cal.com no se toca**: la ficha solo decide si se ofrece la reserva (`bookingEnabled`, modo, enlace y duración por inmueble). Webhook, firma e idempotencia son los del MVP.

## Flujo del comprador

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

### Pública

| Método | Ruta | Acceso |
|---|---|---|
| GET | `/api/inmuebles/catalogo` | público: solo inmuebles publicados, reservados o vendidos, campos de la lista blanca |
| GET | `/api/inmuebles/catalogo/:slug` | público: ficha completa pública; `{ redirectTo }` si el slug cambió |
| GET | `/api/inmuebles/media/:id/:variant` | público: foto de un inmueble publicado (`full` / `thumb`) |
| GET | `/api/inmuebles/documentos/:id` | público: solo documentos públicos de un inmueble publicado |
| GET | `/api/inmuebles/seo`, `/api/inmuebles/seo/:slug` | público: SPA con `<head>` dinámica; 301 si el slug cambió |
| GET | `/api/inmuebles/:slug/estado` | público: solo si el inmueble está publicado y si la reserva está operativa |
| GET | `/api/inmuebles/:slug/mi-consulta` | **sesión**; `{ exists: false }` o estado, contacto, cita y enlace de reserva de la propia cuenta |
| POST | `/api/inmuebles/:slug/consultas` | **sesión** (401 `login_required`); 201 si la cuenta ya tiene el correo comprobado, si no  202 con `verificationId`; límite 8 / 15 min por IP; campo trampa `website` (misma respuesta, nada guardado ni enviado); máx. 3 códigos/15 min por correo |
| POST | `/api/inmuebles/:slug/llamadas` | **sesión** (401 `login_required`), mismo origen; solicitud de **llamada telefónica** (ver «Llamadas telefónicas»). Misma respuesta que `consultas` (201 con `call: { url }` o 202 con `verificationId`); límite por IP como `consultas`, 5 solicitudes/hora por consulta; campo trampa `website`; 409 `call_unavailable` si el inmueble no tiene la llamada operativa |
| POST | `/api/inmuebles/consultas/verificar-email` | público, `{ verificationId, code }`; límite 30 / 15 min por IP; 200 con token de acceso y enlace de reserva; errores `code_invalid` (+`attemptsLeft`), `code_expired`, `too_many_attempts`, `verification_expired`, `code_not_sent`, `too_many_submissions` (máx. 5 precualificaciones/hora por contacto) |
| POST | `/api/inmuebles/consultas/reenviar-codigo` | público, `{ verificationId }`; límite 8 / 15 min por IP; 429 `resend_too_soon` (+`retryAfterSeconds`) / `too_many_codes`; 410 `verification_expired` |
| POST | `/api/inmuebles/:slug/atribucion` | público, mismo origen, `{ attribution }` → `{ token, expiresAt }` o `{ token: null }`; límite 30 / 15 min por IP. Guarda la atribución del visitante 2 h con un identificador opaco **solo** si hay campaña o referido (directo/desconocido no se guarda). Ver «Atribución» |
| POST | `/api/inmuebles/consultas/estado` | público, con el token de acceso de la consulta en el cuerpo (nunca en la URL); exige identidad verificada y token vigente; devuelve solo el estado de **esa** consulta |
| POST | `/api/inmuebles/webhooks/cal` | firma HMAC-SHA256 (`X-Cal-Signature-256`) sobre el cuerpo en bruto; 404 si no hay `CAL_WEBHOOK_SECRET` |

### Administración (`/api/inmuebles/admin/*`, solo rol `admin`, `requireSameOrigin`, auditada)

| Método | Ruta | Descripción |
|---|---|---|
| GET / POST | `/propiedades` | lista con filtros, KPIs, nº de interesados y visitas · crear borrador |
| GET / PATCH | `/propiedades/:id` | ficha completa · guardar con `{ version, fields }` (409 si la versión es vieja) |
| DELETE | `/propiedades/:id` | solo borradores que nunca se publicaron y sin interesados ni visitas |
| POST | `/propiedades/:id/estado` | cambio de estado `{ to, version?, confirmPhotos? }` (422 con la lista de requisitos al publicar desde borrador/retirado; 409 si la transición no está permitida) |
| GET | `/propiedades/:id/vista-previa` | lo que vería la web, aunque sea borrador |
| GET / PUT | `/propiedades/:id/privado` | información privada (apartado G), se guarda aparte |
| POST | `/propiedades/:id/fotos` | subida (cuerpo = fichero, nombre en `X-Archivo-Nombre`, habitación en `X-Foto-Habitacion`) |
| PUT | `/propiedades/:id/fotos/orden` | reordenar |
| PATCH / DELETE | `/fotos/:fid` · `POST /fotos/:fid/portada` | título, texto alternativo ES/EN, habitación · portada |
| GET | `/fotos/:fid/:variant` | imagen para el panel (también de borradores) |
| POST | `/propiedades/:id/documentos`, `/documentos/enlace` | subir PDF/imagen o añadir enlace externo (lista blanca de dominios) |
| PUT / PATCH / DELETE | `/propiedades/:id/documentos/orden`, `/documentos/:did` | orden, metadatos y visibilidad, baja |
| GET | `/documentos/:did/archivo` | descarga con sesión (también privados) |
| GET / POST / PATCH | `/caracteristicas[/:key]` | catálogo de equipamiento ampliable sin código |

Los interesados, las visitas y las estadísticas (`/admin/consultas`, `/admin/visitas`, `/admin/resumen`, `/admin/estadisticas`…) pertenecen al panel comercial:

| GET | `/api/inmuebles/admin/consultas` | solo admin. Listado **paginado en servidor** (`pagina`, `tam` ≤ 100, por defecto 25) con `orden` = `captacion` \| `visita` \| `estado` y `dir`; filtros `inmueble`, `estado`, `modalidad`, `ahorros`, `hipoteca`, `plazo`, `origen`, `desde`, `hasta` (días de Madrid), `visitas` = `con` \| `sin`, búsqueda `q` (nombre, teléfono, correo; sin distinguir acentos). Devuelve `{ consultas, total, pagina, tam, orden, dir }`, solo con las columnas de la tabla |
| GET | `/api/inmuebles/admin/resumen` | solo admin. Indicadores calculados en SQL sobre **todos** los registros que cumplen los mismos filtros: `contacts` (personas únicas), `inquiries`, `new_last_7_days`, `visits_pending`, `visits_confirmed`, `visits_done`, `offers` |
| GET | `/api/inmuebles/admin/opciones` | solo admin. Inmuebles y orígenes existentes, para los desplegables |
| GET | `/api/inmuebles/admin/consultas/:id` | solo admin. Ficha: contacto, histórico de precualificaciones, citas (sin enlace de gestión, uid ni token), próxima visita, histórico de estados, atribución y consentimientos (vigente + histórico) |
| PATCH | `/api/inmuebles/admin/consultas/:id` | solo admin; `{ status?, note?, updatedAt? }` (`updatedAt` = control de concurrencia → 409 `stale`). Solo toca `property_inquiries`: nunca crea, cancela ni confirma una cita. Queda en `audit_log` (la nota no se copia al log: solo «Nota añadida/actualizada (N caracteres)») y en `marketing.inquiry_events` |
| PUT | `/api/inmuebles/admin/consultas/:id/origen` | solo admin; `{ origin: { kind, source, medium?, campaign?, content?, term? } \| null, reason }`. Asigna a mano el origen (`null` = volver al capturado automáticamente). Motivo obligatorio (5–300), mismas reglas de saneamiento que los UTM del navegador. Lo capturado no se toca; cada cambio queda en `marketing.inquiry_origin_changes` (solo añadir) y en `audit_log` sin el texto del motivo |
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
| `PUBLIC_APP_URL` | backend | Base de las URLs canónicas/OG y de los enlaces para compartir. Por defecto, el host de SWA |
| `INMUEBLES_BLOB_URL` / `INMUEBLES_BLOB_CONNECTION_STRING` | backend | Cuenta de Blob para fotos y documentos. Si faltan se usa `OBRA_ARCHIVOS_BLOB_URL` (misma cuenta, identidad `id-ledens-backend`). **Sin ninguna de las dos en producción, las subidas responden 503**; nunca se guarda en el recurso compartido `/data` |
| `INMUEBLES_PUBLIC_CONTAINER` / `INMUEBLES_PRIVATE_CONTAINER` | backend | Contenedores (por defecto `inmuebles-publico` / `inmuebles-privado`). Ambos **privados**; el acceso público lo da siempre el backend |
| `INMUEBLES_DIR` | backend | Carpeta local para desarrollo/tests (fuera de producción) |
| `INMUEBLES_MAX_PHOTO_MB` / `INMUEBLES_MAX_DOC_MB` | backend | Tamaño máximo por foto (15) y documento (20) |
| `INMUEBLES_MAX_PHOTOS` / `INMUEBLES_MAX_DOCS` | backend | Máximo por inmueble (60 / 40) |
| `INMUEBLES_LINK_HOSTS` | backend | Dominios permitidos en enlaces externos (visitas virtuales, vídeos); lista separada por comas que **sustituye** a la de serie |
| `VITE_SEO_REWRITE` | build del frontend | `true` añade a SWA la regla `/inmuebles/*` → `/api/inmuebles/seo` (ver «SEO dinámico») |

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
7. Comprobar que el iframe de Cal.com carga dentro de la página; si no, cambiar «Cómo se muestra» a «Enlace a Cal.com» en la pestaña Reservas del inmueble.

La cola de notificaciones y la Logic App deben estar activas para que lleguen los avisos y recordatorios (`NOTIFICATIONS.md`).

## Uso del panel

1. **Crear**: «Gestión de inmuebles» → «Nuevo inmueble» (título y municipio; nace en borrador con referencia `INM-000n`).
2. **Rellenar** las pestañas General, Ubicación, Características, Equipamiento, Gastos, Energía, Fotografías, Documentos, Reservas, SEO y enlaces y Privado. El indicador lateral dice qué falta para publicar. «Guardar cambios» envía solo lo modificado; «Privado» se guarda aparte.
3. **Fotos**: arrastrar o elegir archivos (JPG/PNG/WebP; la primera es la portada y la imagen para compartir; mover otra al primer puesto o pulsar ★ la cambia). Se pueden reordenar, cambiar de portada, titular y describir en ES/EN.
4. **Vista previa** (ES/EN) muestra lo guardado con la misma pieza que la web pública.
5. **Publicar**: botón «Publicar» → el diálogo lista los requisitos pendientes y pide confirmar las fotos. «Despublicar», «Marcar reservado», «Marcar vendido» y «Archivar» siguen la tabla de transiciones.
6. **SEO y enlaces**: títulos/descripciones propios (si se dejan vacíos se generan), imagen para compartir, previsualizaciones de Google y redes, y generador de enlaces con UTM para Idealista, Fotocasa, Habitaclia, Pisos.com, Facebook, Instagram, Google y WhatsApp.
7. **Equipamiento no previsto**: «Gestionar catálogo» permite añadir características sin tocar código.

## SEO dinámico (qué es automático y qué no)

- Los metadatos se resuelven en el **cliente** con `property.seo[lang]` (título, descripción, canonical, Open Graph, JSON-LD) y, para rastreadores que no ejecutan JS, el backend sirve `GET /api/inmuebles/seo/:slug` (el `index.html` con la `<head>` ya sustituida, escapada, 301 si el slug cambió).
- Para que ese endpoint atienda las URLs públicas hace falta que SWA reescriba `/inmuebles/*` hacia él. **No se ha podido comprobar** que SWA admita reescribir hacia el backend enlazado, por eso la regla es opt-in (`VITE_SEO_REWRITE=true` al construir). Verificación tras activarla:

```bash
curl -s -A "facebookexternalhit/1.1" https://<host de SWA>/inmuebles/<slug> | grep -E "og:title|og:image|canonical"
```

  Si responde con el `<head>` del inmueble, está activo; si devuelve el genérico, dejar la variable sin definir (el cliente sigue actualizando la cabecera para navegadores y Googlebot con JS).

## Despliegue del almacenamiento

`ledens/infra/setup-inmuebles-storage.sh` (idempotente) crea los dos contenedores privados y da «Storage Blob Data Contributor» a `id-ledens-backend`; después, `az containerapp update … --set-env-vars INMUEBLES_BLOB_URL=…`. Aplica la migración 061 con el arranque normal del backend (no hay que ejecutar nada a mano); `mijas-diamante-44` conserva id, slug, precio, estado, enlace de reserva, contactos, consentimientos y citas.

## Atribución (UTM → panel «Interesados» y «Captación»)

Objetivo: que el origen con el que llegó el comprador (p. ej. `utm_source=fotocasa&utm_medium=portal&utm_campaign=mijas_diamante_44&utm_content=respuesta_privada`) llegue intacto a PostgreSQL y al panel, aunque se registre con Google, Microsoft o correo y contraseña, ya tenga cuenta, recargue o cambie de idioma. El generador de enlaces («SEO y enlaces») no se ha tocado.

**Por qué se perdía.** `attribution.js` guardaba la atribución solo en memoria y Google/Microsoft sacan a la persona de la web con una navegación completa: al volver a `/inmuebles/<slug>#visita` la memoria estaba vacía y la URL de retorno no llevaba los UTM. Además, `document.referrer` tras volver era `accounts.google.com`, un «referido» falso.

**Cómo se conserva ahora (`frontend/src/lib/attribution.js`, `backend/src/marketing/atribucion.js`, `routes/oauth.js`).**

1. *Captura.* `main.jsx` recuerda cómo entró el documento (`captureLanding`) y `InmueblePage` captura la de **esa** ficha (`captureForProperty(slug)`): `utm_source`, `utm_medium`, `utm_campaign`, `utm_content` y `utm_term`, la ruta de entrada (solo ruta + `utm_*`, nunca el resto de la query) y el referrer (solo origen + ruta segura; se ignoran los proveedores de login —Google, Microsoft, Apple— y la propia web). Cada inmueble tiene su atribución; nunca se mezclan. Gana la **primera con información**: volver de Google o un acceso directo posterior no la sustituyen. El referrer del documento solo cuenta para la ficha con la que se cargó; si se llegó por otra página con campaña (p. ej. la lista de inmuebles), esa campaña vale para las fichas que se abran después sin salir de la web.
2. *Atribución temporal en el servidor.* Solo cuando la persona pulsa «Continuar con Google/Microsoft», «Crear cuenta» o «Ya tengo cuenta» (`VisitFlow.jsx`), el navegador llama a `POST /:slug/atribucion` y el servidor guarda la atribución en `marketing.attribution_flows` con un identificador de 32 bytes aleatorios (solo se guarda su SHA-256), **2 horas de vida**, sin IP, agente de usuario, cookie ni dato personal. Directo y desconocido no se guardan (son ausencia de atribución). Si el servidor no contesta en 2,5 s el proceso sigue igual: pedir una visita nunca depende de esto.
3. *Correo y contraseña.* El identificador viaja en la URL de retorno (`/inmuebles/<slug>?atr=<id>#visita`, dentro del parámetro `redirect` de `/registro` y `/auth`), así sobrevive a recargas y al paso entre registro e inicio de sesión. `parseVisitRedirect` solo admite exactamente esa forma (slug válido + 43 caracteres base64url): nada de URLs externas.
4. *Google y Microsoft.* El enlace de inicio lleva `?destino=inmueble.<slug>&atr=<id>`. El servidor ata el identificador al **hash del `state`** de OAuth (sin cookie nueva, sin enviar nada al proveedor); en el callback, **después** de comprobar el `state` y de crear la sesión, ata la atribución a la cuenta y gasta el `state`. El retorno a `#visita` (sin UTM ni identificador) la recupera por la sesión. Si el login no termina (cancelado, correo ya registrado con contraseña, fallo del proveedor) la persona vuelve a `/auth` con un identificador **nuevo** para la misma atribución, para poder probar otro método sin perderla. La app móvil no usa nada de esto. No se toca la validación de `state`, el destino de retorno (sigue siendo fijo) ni las cookies de OAuth.
5. *Al registrar la consulta* (`createInquiry`/`#consolidate`): `resolveAttribution` junta la que manda el navegador con las atribuciones temporales **de esa cuenta y de ese inmueble** y elige la primera con información (campaña/referido > directo > desconocido; a igualdad, la más antigua). Un identificador solo se liga a una cuenta si aún no tenía dueño, es de ese inmueble y no ha caducado: otra cuenta, otro inmueble o un identificador caducado, mal formado o inventado no heredan nada (y no rompen la consulta). La atribución viaja sellada con el resto de la solicitud pendiente cuando hay código de 6 cifras, así que sobrevive a la verificación.
6. *Primera atribución válida.* Si ya existe la consulta, las atribuciones posteriores **no** la sobrescriben, salvo para mejorar «directo/desconocido» a campaña o referido (`UPDATE … WHERE rankSql(actual) < nuevo`); la fecha de captación no se mueve. Un login posterior o un acceso directo nunca la pisan.
7. *Limpieza.* `purgeVerifications` borra los flujos caducados; el identificador se olvida en el navegador al terminar.

**Tipos de origen** (se derivan al leer, no se guarda un tipo): **campaña** (algún `utm_*`), **referido** (viene de otra web sin `utm_*`; clave `referido:<web sin www>`), **directo** (se capturó la entrada y nada la atribuye; clave `(directo)`), **desconocido** (no hay atribución —consultas antiguas o que no llegaron a capturarla—; clave `(desconocido)`). Una campaña sin `utm_source` es `(sin fuente)`. Las claves con paréntesis o `:` no pueden colisionar con valores UTM (ese alfabeto no las admite). Cambio respecto a antes: lo que no tenía ninguna atribución dejaba de contarse como «Directo»; ahora es «Desconocido» (y un referrer que fuese un proveedor de login se considera sin referrer).

**Saneamiento (frontend y backend, mismas reglas).** Cada `utm_*` ≤ 100 caracteres, solo letras, cifras, espacios y `_ . - + ~` (sin `@ : / ? # = & % ( ) < >`), y además se descarta lo que *parece* dato personal o secreto: correo, URL, JWT, tokens de 32+ caracteres alfanuméricos, IBAN, DNI/NIE, teléfonos y números de tarjeta (Luhn). Claves desconocidas, query ajena y rutas con caracteres raros no se guardan. El mismo saneamiento se aplica al origen que asigna un administrador.

**Origen manual.** Desde la ficha del interesado → «Origen y atribución de marketing» → «Asignar origen a mano» (tipo, fuente, medio, campaña, contenido, término y **motivo obligatorio**). Se guarda en `property_inquiries.origin_override` sin tocar lo capturado; el origen efectivo (lista, filtros, KPIs de Captación y correo al equipo) es el manual si existe. «Volver al origen automático» lo quita. Cada cambio queda en `marketing.inquiry_origin_changes` (quién, cuándo, antes, después y motivo; no se puede modificar) y en `audit_log` sin el texto del motivo. Un acceso posterior del comprador nunca altera el origen manual.

**Privacidad y consentimiento (punto a revisar por quien lleve el RGPD/LSSI).** Decisión de diseño: la atribución es **de primera parte**, no usa cookies ni almacenamiento del dispositivo (ni siquiera `sessionStorage`), no usa huella digital, no se envía a ninguna herramienta de analítica o publicidad y no contiene datos personales; el registro temporal del servidor solo existe cuando la persona decide crear cuenta o iniciar sesión, caduca en 2 h y no lleva IP ni agente. Se considera necesaria para atender la consulta y medir de dónde llega el interés, y por eso **no depende** de las preferencias de cookies (analítica o marketing, que solo controlan Meta Pixel) ni condiciona ver el inmueble ni reservar la visita. La política de privacidad lo menciona. Si el criterio legal fuese otro, bastaría con no llamar a `ensureFlow` y a `captureLanding` cuando no haya consentimiento; no hay otra dependencia.

**Tests.** `backend/test/inmuebles-atribucion.test.js` (saneamiento, aceptación Fotocasa/Habitaclia, código de correo, identificador tras recarga, OAuth con `state`, seguridad del identificador, primera atribución, varios inmuebles, directo/referido/desconocido, cookies de analítica rechazadas, origen manual), `backend/test/oauth-atribucion.test.js` (callback real de Google con PostgreSQL), `backend/test/oauth-destino.test.js` (`atr` sin base de datos), `frontend/test/atribucion.test.js` (captura por inmueble, primera gana, URLs de retorno, `ensureFlow`, nada en cookies/storage, paridad de saneamiento con el servidor).

## Limitaciones conocidas

- **HEIC/HEIF no se admite** (el `sharp` precompilado no lleva el códec): se rechaza con un mensaje claro; hay que convertir a JPG antes de subir.
- La regla de SWA del SEO dinámico es opt-in y está sin verificar contra SWA real (ver arriba).
- Las capturas y pruebas de interfaz se hicieron con datos de prueba generados (nunca publicados); el catálogo real solo contiene `mijas-diamante-44`, sin fotos hasta que se suban las reales desde el panel.
- Sin enlace de baja de consentimientos para el comprador; el equipo registra la retirada que el comprador pide por otro medio (ficha → Consentimientos → «Registrar retirada»).
- Sin captcha: honeypot + límites de tasa. Siguiente paso razonable: Cloudflare Turnstile.
- Sin certificado de eficiencia energética en la ficha (obligatorio en anuncios en España): pendiente de recibirlo.
- Si un comprador reserva sin pasar por el formulario (o con un código de correlación caducado/rotado), la reserva **no** se asocia: queda en `webhook_events` como `manual_review`/`unmatched` y Ledens la revisa a mano.
- Retraso del correo con el código de hasta ~5 min por la recurrencia de la Logic App (ver arriba) y posibles duplicados por la entrega *at-least-once* (solo vale el último código).
- Un tercero que conozca un correo puede agotar los 3 códigos/15 min de ese correo y bloquear temporalmente a su dueño (la contrapartida de no enumerar usuarios y limitar el envío); no obtiene ningún dato ni acceso.
- Los límites por IP son en memoria, por réplica de ACA; los límites por correo (3 códigos/15 min) y por código (5 intentos) sí son globales, en base de datos.
- Los nombres de campo del payload de Cal.com usados para endurecer la asociación (`type`/`eventType.slug`, `rescheduleUid`, `metadata`, `attendees[].email`) siguen basados en la documentación y **no se han probado contra el servicio real**; si Cal.com no devolviera `metadata`, las reservas irán a revisión manual en lugar de asociarse mal.
- La migración 062 anula los tokens de acceso de las consultas anteriores (no estaban verificados): enlaces de estado antiguos dejan de funcionar; quien vuelva a verificar su correo recupera el acceso.
- La reserva directa en la URL pública de Cal.com no pasa por nuestro formulario y no lleva atribución (queda en `manual_review`/`unmatched`).
- Las consultas anteriores a la migración 068 no tienen `utm_term` ni origen manual; las que no capturaron nada se muestran como «Desconocido», no «Directo».
- Meta Pixel (ya existente, solo tras aceptar cookies de marketing) carga en toda la web; el formulario no envía eventos ni datos personales.

## Panel de gestión comercial (`/plataforma` → Inmuebles, solo administradores)

Tres pantallas, en el menú de administración antes de «Gestión financiera»: **Interesados** (indicadores, filtros, búsqueda, tabla ordenable con paginación en servidor y ficha lateral), **Agenda de visitas** (reflejo de Cal.com por día, hora de Madrid) y **Captación** (origen del tráfico, modalidades, plazos y consentimientos).

- «Total de interesados» cuenta **personas únicas**; una persona interesada en dos inmuebles tiene dos consultas (se muestra el recuento de consultas al lado). «Nuevos» = captados en los últimos 7 días naturales de Madrid (no el estado `nuevo_interesado`, porque con Cal.com activo el formulario ya deja la consulta en `pendiente_de_visita`); al pulsar el indicador, la tabla filtra exactamente por esos días. Los indicadores de visitas cuentan consultas por **estado comercial**.
- «Próxima visita» = la siguiente cita futura `confirmed` en `marketing.appointments`. «Origen» = el origen **efectivo** (ver «Atribución»): el asignado a mano si lo hay, y si no el capturado; con medio y campaña debajo.
- La información económica se muestra como **declarada por el comprador**, nunca como solvencia verificada, y no se usa para excluir a nadie automáticamente (no hay puntuación).
- El cambio manual de estado no toca las citas. Se puede marcar «Visita confirmada» sin cita (la ficha lo avisa); un webhook posterior de Cal.com puede volver a calcular el estado.
- El enlace de gestión de Cal.com (`manage_url`) **no se muestra** nunca: cualquiera que lo tenga puede cancelar o reprogramar. Tampoco se exponen hashes de token ni uids de reserva.
- `marketing.inquiry_events` (migración 061) guarda el histórico de estados (origen `formulario`, `cal` o `admin`) y las notas (sin texto); es append-only. La migración rellena un evento inicial por consulta existente y añade los índices del panel.
- Datos personales: viven solo en memoria mientras la pantalla está abierta (ni `localStorage` ni la URL), las respuestas no se cachean y el backend no los escribe en logs.
- Estado de verificación del correo: la ficha lo muestra (`identity_verified_at`); no hay filtro todavía (la columna `property_inquiries.identity_verified_at`, migración 062, ya existe; las consultas anteriores a la verificación quedan sin verificar). Pendiente de una iteración del panel.
- Fuera de alcance: campañas, WhatsApp masivo, CRM genérico, scoring, documentos de solvencia, verificación bancaria, embudos configurables, integraciones publicitarias, exportación masiva, ofertas y arras.
- Solo español (como el resto de paneles de equipo). En «Ver como» el módulo no muestra datos.

## Contenido editorial de la ficha (migración 065)

Tres módulos opcionales del diseño «Ficha de inmueble» que se editan en el panel y no necesitan despliegue:

- **Destacados** (pestaña General): hasta 6 frases cortas, una por línea, ES/EN.
- **Entorno cercano** (pestaña Ubicación): hasta 8 líneas «Lugar | distancia», ES/EN.
- **Reforma** (pestaña Reforma): interruptor `renovationShowcase` (actívalo solo si la reforma la hizo Ledens), trabajos y materiales (hasta 8 líneas cada uno) y el comparador antes/después, que usa las fotografías con estancia «Antes de la reforma» y «Después de la reforma» (necesita las dos).

Todo vale `NULL` hasta que se escribe y la web no pinta el módulo vacío; nunca hay texto de relleno. La API pública devuelve `highlights`, `nearby` y `renovation` (esta última `null` si no está activada o no hay nada que mostrar). Las fotos de antes/después no se repiten en la galería.

## Particular o inmobiliaria (migración 067)

El formulario de la visita pregunta primero **quién consulta**: un particular (por defecto) o una inmobiliaria.

- **Particular**: igual que antes (precualificación de compra, ahorros, hipoteca, plazo).
- **Inmobiliaria**: no responde nada económico. Se guardan sus datos de contacto básicos y obligatorios —**nombre de la inmobiliaria**, **persona de contacto** (nombre y apellidos), **teléfono** y el correo de su cuenta, verificado como siempre— y, opcional, **lo que quiere contarnos** (texto libre, hasta 1.000 caracteres). Después **reserva una cita con la misma reserva de Cal.com** que una visita (mismo enlace, misma correlación y mismo webhook): lo único que cambia son los textos («cita» en vez de «visita»).
- Se guarda en la precualificación (`buyer_qualifications.buyer_type|agency_name|agency_message`; vale la última): `purchase_mode` y `purchase_timeframe` pasan a admitir NULL y un `CHECK` impide que una inmobiliaria lleve respuestas económicas o que un particular no las tenga. Las filas anteriores son todas de particulares.
- Servidor: `validateQualification` (sin `buyerType` ⇒ particular; tipo fuera de lista ⇒ 400 `buyer_type_invalid`; inmobiliaria sin nombre ⇒ 400 `agency_name_required`). `GET /:slug/mi-consulta` devuelve `buyerType` y `agencyName` para retomar el formulario.
- Panel: filtro «Tipo de interesado», la búsqueda también encuentra por nombre de la inmobiliaria, insignia «Inmobiliaria» con su nombre bajo el del contacto, sección «Lo que la inmobiliaria quiere contarnos» en la ficha, y «Particulares e inmobiliarias» en Captación (`buyer_types`). «Ahorros sin indicar» no incluye inmobiliarias.
- El aviso interno a Ledens dice que es una inmobiliaria y su nombre; el mensaje libre solo está en el panel.


## Llamadas telefónicas (migración 069)

Segunda acción de la ficha, **independiente** de la visita: una llamada gratuita de 15 minutos, sin compromiso, con la persona propietaria. Se reserva en su propio evento de Cal.com (tipo «llamada telefónica», confirmación automática, **disponibilidad independiente de las visitas**). Cal.com es la fuente de verdad de los horarios: Ledens no tiene horarios fijos ni calcula huecos o conflictos.

### Configuración por inmueble (reutilizable)

`marketing.properties.call_enabled`, `call_booking_url` (https), `call_event_id` (solo cifras) y `call_duration_minutes` (informativa, 5–120). Se editan en el panel (inmueble → Reservas → «Llamada telefónica»), independientes de `booking_*` y de las visitas. La API pública solo expone `call: { enabled, durationMinutes }`; **nunca** la URL ni el id del evento. `enabled` exige URL, inmueble publicado y, en el servidor, `CAL_WEBHOOK_SECRET` y la clave de correlación. Un inmueble sin esa configuración no muestra ninguna opción de llamada. La migración deja `mijas-diamante-44` configurado: evento **8373568**, `https://cal.com/alvaro-jose-navarro-silva/llamada-calle-diamante-44-mijas`, 15 min.

### Flujo del comprador

1. En la ficha: «Concertar visita presencial» / «Book a viewing» (principal) y «Reservar llamada telefónica» / «Book a phone call» (secundaria), con el aviso de 15 min, gratuita y sin compromiso (tarjeta de precio y barra móvil). Se abre el mismo diálogo (`#llamada`; `#visita` para la visita).
2. Cuenta: se reutiliza todo (Google, Microsoft, contraseña + código por correo). Sin sesión, la puerta de acceso conserva **inmueble, acción, idioma y atribución UTM** (la acción viaja en el fragmento de la ruta de retorno y en `?destino=inmueble.<slug>.llamada` de OAuth; la atribución, con el mismo identificador opaco `?atr=` de la 066, sin duplicarlo). Una cuenta ya verificada no se vuelve a verificar.
3. Formulario corto: nombre y apellidos, correo de la cuenta (solo lectura; el del cuerpo se ignora), **teléfono con prefijo internacional obligatorio** (se normaliza a `+<cifras>`, 7–15 cifras; sin prefijo → 400 `phone_prefix_required`), idioma preferido y motivo opcional (≤ 500). **Sin precualificación ni datos económicos** (si llegan en el cuerpo se ignoran). Consentimientos comerciales opcionales, independientes y desmarcados.
4. `POST /:slug/llamadas` (misma verificación/OTP que la visita) guarda el contacto **único por correo**, la **misma consulta** `(inmueble, contacto)` que tendría por una visita (nunca un duplicado), una fila de `marketing.call_requests`, los consentimientos y la atribución original (la primera válida se conserva) y devuelve el enlace de reserva con el **código de correlación**. Pedir después una visita reutiliza contacto y consulta.
5. `mi-consulta` devuelve `callRequested`, `callAppointment` (próxima llamada confirmada) y `call.url` (solo si no hay una próxima); la visita, `visitRequested`/`appointment`/`booking` (solo si hay precualificación). Mientras se elige hora, la página sondea y pasa a «Llamada confirmada».

### Cal.com: dos tipos de cita y control de asociación

`marketing.appointments.kind` = `property_viewing` | `phone_call` (el índice único de hueco es por `(inmueble, tipo, inicio)`). El webhook **no cambia de endpoint ni de firma** (`/webhooks/cal`, HMAC, idempotencia por hash del cuerpo). El tipo se decide por el **id del evento** del payload (`eventTypeId`) y, solo si no hay id, por el slug: si el inmueble tiene `call_event_id` y el payload trae id, **tienen que coincidir** (el id manda sobre el slug). Reglas:

- Evento de **otro inmueble** o de ningún evento nuestro → `manual_review` (`property_mismatch`) o `unmatched`; nunca se asocia.
- Payload sin id ni slug en un inmueble con llamada → `manual_review` (`event_unknown`): ambiguo entre visita y llamada.
- Una **visita** además exige una precualificación previa (`visit_not_requested` → `manual_review`): no se registra una visita de quien solo pidió una llamada.
- Reprogramar conserva el tipo; cancelar la marca `cancelled`. Las llamadas **no cambian el estado comercial** del interesado (eso es solo de las visitas); el estado comercial y el de cada cita son cosas separadas.
- Como siempre: hace falta código de correlación válido (o reprogramación de una cita ya asociada), consulta verificada y el correo de un asistente igual al del contacto verificado. **Nunca por correo solo.**

### Evaluación de la API de Cal.com y límite de la URL pública

La URL pública del evento **no se puede proteger desde Ledens**: cualquiera con el enlace puede reservar sin pasar por el formulario, y ocultar el enlace no es autenticación. Qué se hace, y qué no, en este MVP:

- **Control implementado (detectar y no confiar):** una reserva que no llega con un código de correlación válido, de un contacto verificado, del evento del inmueble y con el correo del contacto no se asocia ni se cuenta como llamada/visita de nadie: queda en `manual_review`/`unmatched` (aviso al equipo sin datos personales) para decidir a mano. Es una limitación conocida: esas reservas existen en Cal.com y ocupan hueco, y no llevan atribución.
- **Opciones evaluadas, no implementadas** (a confirmar contra la documentación y el plan reales de Cal.com antes de decidir): (a) crear la reserva desde el servidor con la API v2 de reservas — elimina el enlace público como vía de reserva, pero exige guardar una clave de API de Cal.com en Key Vault y un cliente nuevo, y hay que decidir qué pasa con la gestión de horarios; (b) enlaces privados/ocultos de Cal.com con caducidad o un solo uso, generados por Ledens por comprador, si el plan lo permite; (c) obligar a confirmar manualmente las reservas del evento en Cal.com, con lo que las no correlacionadas no ocupan hueco hasta ser aceptadas. Se deja para una segunda iteración; hoy **no hay ninguna clave de Cal.com en el backend ni en el navegador**.

### Notificaciones (infraestructura existente)

Cola `ledens.transaction_alerts`; sin proveedor nuevo y **sin duplicar los correos de Cal.com**: Cal.com envía al comprador la confirmación y los avisos de cambio/cancelación del evento; Ledens envía los avisos al equipo (`call_request`, `call_confirmed`, `call_rescheduled`, `call_cancelled`, `call_conflict`: sin teléfono, sin motivo —«ver panel»— y sin datos económicos) y el **recordatorio** `call_reminder` al comprador **2 h antes** (no se encola si falta menos). **No activar los recordatorios (workflows) de Cal.com del evento de llamada.** La invitación a la visita tras una llamada realizada es `visit_invitation` (ver abajo).

### Panel

- **Ficha del interesado**: «Llamadas telefónicas» (próxima llamada, solicitudes con motivo e idioma, historial de llamadas con estado, resultado y nota de cada una) y «Visitas presenciales», con historiales separados; origen/UTM original y consentimientos como siempre. Resultado de una llamada confirmada: **Realizada**, **No atendida** o **Cancelada** (`PATCH /admin/citas/:id` `{ outcome, note, updatedAt }`; realizada/no atendida solo después de la hora de inicio; 409 `stale` si cambió; audita sin el texto de la nota). Apuntar el resultado **no crea, mueve ni cancela** ninguna reserva de Cal.com. «Pendiente» = pidió la llamada y aún no hay cita. Estados: Pendiente, Confirmada, Realizada, Cancelada, No atendida (y Cambiada de hora / En conflicto).
- **Continuar a una visita**: `POST /admin/consultas/:id/invitar-visita` (solo tras una llamada **realizada**, inmueble publicado con la reserva de visitas operativa, sin visita ya confirmada, una invitación cada 24 h): registra el evento y encola `visit_invitation` con el enlace `<web>/inmuebles/<slug>#visita`. No crea ninguna cita; el comprador sigue el flujo normal (precualificación incluida). Requiere `PUBLIC_APP_URL` si no es el host de SWA.
- **Interesados**: columna y filtro «Llamada» (`con`, `sin`, `pendiente`, `proxima`, `realizada`, `no_atendida`) y orden por próxima llamada.
- **Agenda**: visitas y llamadas, con icono/color por tipo, filtro por tipo e inmueble, rango «Llamadas sin resultado» (pasadas, últimos 30 días), botón **Llamar** (`tel:`) y WhatsApp, resultado rápido y acceso a la nota. El teléfono solo lo ven administradores (todo `/admin` lo exige). La disponibilidad y los conflictos se gestionan en Cal.com.
- **Captación**: solicitudes de llamada, llamadas confirmadas, realizadas, no atendidas, visitas presenciales confirmadas (aparte), conversión llamada → visita (sobre interesados con llamada confirmada) y llamadas por plataforma de origen. Es **analítica operativa** calculada de la base de datos propia; no se envía nada a herramientas de analítica o publicidad y no depende de las preferencias de cookies.

### Configuración requerida (Azure / Cal.com)

1. Cal.com: el evento «Llamada Calle Diamante 44 Mijas» (id 8373568, 15 min, Europe/Madrid, `phone_call`, confirmación automática, disponibilidad propia).
2. Webhook de Cal.com con los eventos `BOOKING_CREATED`, `BOOKING_RESCHEDULED`, `BOOKING_CANCELLED` del evento de llamada (el mismo endpoint y secreto que el de visitas).
3. `CAL_WEBHOOK_SECRET` (Key Vault, ya requerido), `INMUEBLES_OTP_SECRET` (o `JWT_SECRET`) y `PUBLIC_APP_URL` si el host no es el de SWA. **Sin `CAL_WEBHOOK_SECRET` no se ofrece la llamada.**
4. Cola de notificaciones y Logic App activas (`NOTIFICATIONS.md`). No activar los workflows de recordatorio de Cal.com.
5. Aplicar la migración `069_marketing_llamadas_telefonicas.sql` (se aplica sola al arrancar el backend).
6. Prueba real con una reserva: fila `kind = 'phone_call'` en `marketing.appointments`, «Llamada confirmada» en la página, aviso al equipo y recordatorio. Como con las visitas, los campos del payload (`eventTypeId`, `uid`, `rescheduleUid`, `metadata`) siguen **sin probarse contra el servicio real**.

### Pruebas

`backend/test/inmuebles-llamadas.test.js` (los 14 escenarios: anónimo, cuenta, Google/Microsoft, contraseña + OTP, UTM, sin precualificación, agenda, visita posterior sin duplicar contacto, cancelar/reprogramar, webhook duplicado, evento de otro inmueble, sin acceso a llamadas ajenas, la visita existente intacta, resultados y conversión), `frontend/test/inmuebles-llamadas.test.js` (teléfono con prefijo, formulario, rutas de retorno/OAuth con la acción, textos ES/EN, el formulario no pide datos económicos, ajustes del inmueble y estados del panel).

### Limitaciones

- La URL pública de Cal.com no se puede bloquear (ver arriba): las reservas directas van a revisión, no se asocian ni cuentan.
- El teléfono se valida por formato y longitud (prefijo obligatorio), no por país ni por existencia.
- El resultado de la llamada lo apunta el equipo a mano: Cal.com no sabe si la conversación ocurrió.
- Sin captcha en `llamadas` (honeypot, límites por IP —en memoria, por réplica— y 5 solicitudes/hora por consulta).
- No se graban las llamadas ni hay telefonía integrada: el botón «Llamar» abre el marcador del dispositivo del equipo (`tel:`).
