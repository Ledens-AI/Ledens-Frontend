# Inmuebles en venta (MVP)

Captación de compradores para inmuebles en venta, con precualificación ligera, reserva de visita en Cal.com y trazabilidad del origen del tráfico. Primer inmueble: `mijas-diamante-44` (Calle Diamante, Mijas). Una visita **no** es una reserva contractual del inmueble.

## Piezas

| Pieza | Dónde |
|---|---|
| Páginas públicas `/inmuebles`, `/inmuebles/:slug` | `frontend/src/components/inmuebles/` (`PropertyView.jsx` presentacional, reutilizada por la vista previa del admin); los datos llegan de la API (`frontend/src/lib/inmueblesApi.js`), **sin redespliegue** al publicar o editar |
| Panel de administración «Inmuebles» (Gestión de inmuebles, Interesados, Visitas) | `frontend/src/components/plataforma/inmuebles/`, estilos `frontend/src/styles/inmuebles-admin.css`; solo rol `admin` |
| SEO dinámico (título, descripción, canonical, Open Graph, JSON-LD) | `backend/src/marketing/seo.js`, `GET /api/inmuebles/seo[/:slug]` (shell del SPA con la `<head>` ya resuelta). Textos propios o generados por defecto con los datos guardados |
| Atribución (UTM, URL de entrada, referrer) | `frontend/src/lib/attribution.js` — **solo en memoria**, sin cookies ni storage |
| Esquema `marketing` | migraciones `060_marketing_inmuebles.sql` y `061_marketing_gestion_inmuebles.sql` |
| Lógica | `backend/src/marketing/` (`properties`, `fields`, `readiness`, `publicView`, `files`, `images`, `assets`, `storage`, `seo`, `labels`, `common` + las del MVP: `validation`, `service`, `cal`, `schedule`, `mensajes`) |
| API | `backend/src/routes/inmuebles.js` (público + consultas + webhook) y `backend/src/routes/inmueblesAdmin.js` (administración) |
| Tests | `backend/test/inmuebles.test.js`, `backend/test/inmuebles-gestion.test.js`, `frontend/test/inmuebles.test.js` |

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

1. El comprador rellena el formulario (nombre y apellidos, email, teléfono, forma de compra, ahorros —opcional y solo si aplica—, estado de la hipoteca —solo con hipoteca—, plazo). No se pide DNI, nóminas ni extractos. Nunca se rechaza a nadie automáticamente.
2. `POST /api/inmuebles/:slug/consultas` guarda contacto, consulta, precualificación (histórico), consentimientos y atribución en una transacción y devuelve la URL de reserva de Cal.com ya con nombre, email e idioma, más un `metadata[ledens_inquiry]=<token>`. En base de datos solo se guarda el SHA-256 del token.
3. El visitante reserva en el calendario embebido (Cal.com decide disponibilidad real, confirmación, cancelación y cambio).
4. Cal.com avisa por webhook; el backend verifica la firma, lo guarda de forma idempotente y refleja la cita (`marketing.appointments`), actualiza el estado comercial y avisa a Ledens. La página consulta `POST /api/inmuebles/consultas/estado` y muestra «Visita confirmada».
5. Recordatorio al comprador 24 h antes (cola de notificaciones, `event_type = 'visit_reminder'`); si reserva con menos de 24 h no hay recordatorio.

Consentimientos: dos casillas independientes, desmarcadas y opcionales (`property_alerts`, `renovation_marketing`); nunca condicionan la visita. Cada una es una fila de `marketing.consents` (propósito, estado, fecha UTC, versión del texto, idioma, origen). Es append-only (un trigger rechaza `UPDATE`).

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
| POST | `/api/inmuebles/:slug/consultas` | público; límite 8 / 15 min por IP; campo trampa `website`; máx. 5 precualificaciones/hora por contacto |
| POST | `/api/inmuebles/consultas/estado` | público, con el token de la consulta en el cuerpo (nunca en la URL); devuelve solo el estado de **esa** consulta |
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
| GET | `/visitas` | agenda de visitas (Cal.com) |
| GET / PATCH | `/consultas`, `/consultas/:id` | interesados y su estado comercial (`{ status, note? }`) |

No hay ningún endpoint público que devuelva datos de otros compradores. Los estados comerciales son: `nuevo_interesado`, `pendiente_visita`, `visita_confirmada`, `visita_realizada`, `oferta_recibida`, `no_interesado`, `operacion_cerrada`.

## Variables de entorno (sin valores)

| Variable | Dónde | Descripción |
|---|---|---|
| `CAL_BOOKING_URL` | backend (ACA) | URL pública del tipo de evento de Cal.com, p. ej. `https://cal.com/<usuario>/visita-diamante-44`. Alternativa por inmueble: `marketing.properties.booking_url` |
| `CAL_WEBHOOK_SECRET` | backend (ACA), **secreto** | Secreto de firma del webhook. Guardar en Key Vault (`cal-webhook-secret`) y referenciar con `secretref` como el resto de secretos |
| `VITE_PUBLIC_SITE_URL` | build del frontend | Dominio público si no es el de SWA (canonical, Open Graph, JSON-LD). Opcional |
| `PUBLIC_APP_URL` | backend | Base de las URLs canónicas/OG y de los enlaces para compartir. Por defecto, el host de SWA |
| `INMUEBLES_BLOB_URL` / `INMUEBLES_BLOB_CONNECTION_STRING` | backend | Cuenta de Blob para fotos y documentos. Si faltan se usa `OBRA_ARCHIVOS_BLOB_URL` (misma cuenta, identidad `id-ledens-backend`). **Sin ninguna de las dos en producción, las subidas responden 503**; nunca se guarda en el recurso compartido `/data` |
| `INMUEBLES_PUBLIC_CONTAINER` / `INMUEBLES_PRIVATE_CONTAINER` | backend | Contenedores (por defecto `inmuebles-publico` / `inmuebles-privado`). Ambos **privados**; el acceso público lo da siempre el backend |
| `INMUEBLES_DIR` | backend | Carpeta local para desarrollo/tests (fuera de producción) |
| `INMUEBLES_MAX_PHOTO_MB` / `INMUEBLES_MAX_DOC_MB` | backend | Tamaño máximo por foto (15) y documento (20) |
| `INMUEBLES_MAX_PHOTOS` / `INMUEBLES_MAX_DOCS` | backend | Máximo por inmueble (60 / 40) |
| `INMUEBLES_LINK_HOSTS` | backend | Dominios permitidos en enlaces externos (visitas virtuales, vídeos); lista separada por comas que **sustituye** a la de serie |
| `VITE_SEO_REWRITE` | build del frontend | `true` añade a SWA la regla `/inmuebles/*` → `/api/inmuebles/seo` (ver «SEO dinámico») |

Mientras falte `CAL_BOOKING_URL` **o** `CAL_WEBHOOK_SECRET`, la página guarda la consulta pero dice con claridad que la reserva online no está disponible (no simula calendario ni confirma nada).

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
3. **Fotos**: arrastrar o elegir archivos (JPG/PNG/WebP; la primera es la portada y la imagen para compartir). Se pueden reordenar, cambiar de portada, titular y describir en ES/EN.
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

## Limitaciones conocidas

- **HEIC/HEIF no se admite** (el `sharp` precompilado no lleva el códec): se rechaza con un mensaje claro; hay que convertir a JPG antes de subir.
- Los enlaces de Cal.com ya compartidos siguen siendo reservables aunque el inmueble se despublique: la disponibilidad real la decide Cal.com; la ficha solo deja de ofrecerla.
- La regla de SWA del SEO dinámico es opt-in y está sin verificar contra SWA real (ver arriba).
- Los nombres de campo del webhook de Cal.com siguen sin probarse contra el servicio real.
- Sin enlace de baja de consentimientos (se retiran escribiendo a privacidad); existe el estado `withdrawn`.
- Sin captcha: honeypot + límites de tasa. Siguiente paso razonable: Cloudflare Turnstile.
- Si un comprador reserva sin pasar por el formulario, se asocia por email; con varios inmuebles puede ser ambiguo.
- Meta Pixel (ya existente, solo tras aceptar cookies de marketing) carga en toda la web; el formulario no envía eventos ni datos personales.
- Las capturas y pruebas de interfaz se hicieron con datos de prueba generados (nunca publicados); el catálogo real solo contiene `mijas-diamante-44`, sin fotos hasta que se suban las reales desde el panel.
