# Inmuebles en venta (MVP)

Captación de compradores para inmuebles en venta, con precualificación ligera, reserva de visita en Cal.com y trazabilidad del origen del tráfico. Primer inmueble: `mijas-diamante-44` (Calle Diamante, Mijas). Una visita **no** es una reserva contractual del inmueble.

## Piezas

| Pieza | Dónde |
|---|---|
| Páginas públicas `/inmuebles`, `/inmuebles/:slug` | `frontend/src/components/inmuebles/`, datos en `frontend/src/data/inmuebles.js` |
| Metadatos SEO (título, descripción, canonical, Open Graph, JSON-LD) | `frontend/src/lib/seoMeta.js`; el plugin de `vite.config.js` pre-renderiza `dist/inmuebles[/slug]/index.html` y añade las rutas a `staticwebapp.config.json` |
| Atribución (UTM, URL de entrada, referrer) | `frontend/src/lib/attribution.js` — **solo en memoria**, sin cookies ni storage |
| Esquema `marketing` | `backend/src/db/migrations/060_marketing_inmuebles.sql` |
| Lógica | `backend/src/marketing/` (`validation`, `service`, `cal`, `schedule`, `mensajes`) |
| API | `backend/src/routes/inmuebles.js` |
| Panel de gestión comercial (admins) | `/plataforma` → Inmuebles: `frontend/src/components/plataforma/inmuebles/` (Interesados, Agenda de visitas, Captación), estilos `frontend/src/styles/inmueblesAdmin.css`; lógica `backend/src/marketing/admin.js`, migración `061_marketing_panel_interesados.sql` |
| Tests | `backend/test/inmuebles.test.js`, `backend/test/inmuebles-admin.test.js`, `frontend/test/inmuebles.test.js`, `frontend/test/inmuebles-admin.test.js` |

## Flujo

1. El comprador rellena el formulario (nombre y apellidos, email, teléfono, forma de compra, ahorros —opcional y solo si aplica—, estado de la hipoteca —solo con hipoteca—, plazo). No se pide DNI, nóminas ni extractos. Nunca se rechaza a nadie automáticamente.
2. `POST /api/inmuebles/:slug/consultas` guarda contacto, consulta, precualificación (histórico), consentimientos y atribución en una transacción y devuelve la URL de reserva de Cal.com ya con nombre, email e idioma, más un `metadata[ledens_inquiry]=<token>`. En base de datos solo se guarda el SHA-256 del token.
3. El visitante reserva en el calendario embebido (Cal.com decide disponibilidad real, confirmación, cancelación y cambio).
4. Cal.com avisa por webhook; el backend verifica la firma, lo guarda de forma idempotente y refleja la cita (`marketing.appointments`), actualiza el estado comercial y avisa a Ledens. La página consulta `POST /api/inmuebles/consultas/estado` y muestra «Visita confirmada».
5. Recordatorio al comprador 24 h antes (cola de notificaciones, `event_type = 'visit_reminder'`); si reserva con menos de 24 h no hay recordatorio.

Consentimientos: dos casillas independientes, desmarcadas y opcionales (`property_alerts`, `renovation_marketing`); nunca condicionan la visita. Cada una es una fila de `marketing.consents` (propósito, estado, fecha UTC, versión del texto, idioma, origen). Es append-only (un trigger rechaza `UPDATE`).

## API

| Método | Ruta | Acceso |
|---|---|---|
| GET | `/api/inmuebles/:slug/estado` | público: solo si el inmueble está publicado y si la reserva está operativa |
| POST | `/api/inmuebles/:slug/consultas` | público; límite 8 / 15 min por IP; campo trampa `website`; máx. 5 precualificaciones/hora por contacto |
| POST | `/api/inmuebles/consultas/estado` | público, con el token de la consulta en el cuerpo (nunca en la URL); devuelve solo el estado de **esa** consulta |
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
| `VITE_PUBLIC_SITE_URL` | build del frontend | Dominio público si no es el de SWA (canonical, Open Graph, JSON-LD). Opcional |

Mientras falte `CAL_BOOKING_URL` **o** `CAL_WEBHOOK_SECRET`, la página guarda la consulta pero dice con claridad que la reserva online no está disponible (no simula calendario ni confirma nada).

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
- Si un comprador reserva sin pasar por el formulario, se asocia por email; con varios inmuebles puede ser ambiguo.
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
- Estado de verificación del correo: no existe (el formulario no verifica el correo), por eso se indica «No disponible» y no hay filtro.
- Fuera de alcance: campañas, WhatsApp masivo, CRM genérico, scoring, documentos de solvencia, verificación bancaria, embudos configurables, integraciones publicitarias, exportación masiva, ofertas y arras.
- Solo español (como el resto de paneles de equipo). En «Ver como» el módulo no muestra datos.
