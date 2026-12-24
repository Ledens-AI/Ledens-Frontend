# CRM de captación de reformas (MVP)

Solicitudes del formulario público de valoración (`LeadModal.jsx` → `POST /api/contact`), sin cuenta.
Cliente objetivo: reformas integrales en la provincia de Málaga de 20.000 a 50.000 €.

## Arquitectura

| Pieza | Fichero |
|---|---|
| Alta pública | `src/routes/contact.js` |
| Validación, cualificación y origen | `src/marketing/reformas/lead.js` (sanea la atribución con `marketing/validation.js`) |
| Alta, deduplicación y aviso en cola | `src/marketing/reformas/store.js` |
| Importación de `leads.jsonl` | `src/marketing/reformas/importar.js`, CLI `src/scripts/reformas.js` |
| Importación periódica, reposición de avisos y vigilancia | `src/marketing/reformas/mantenimiento.js` |
| Reintento de migraciones y estado de la base de datos | `src/db/startup.js`, `src/db/status.js` |
| Panel: listado, ficha, indicadores | `src/marketing/reformas/admin.js`, `src/routes/reformas.js` |
| Correo interno (con los datos de la solicitud y enlace a la ficha) | `src/marketing/reformas/mensajes.js` (cola de `NOTIFICATIONS.md`) |
| Interfaz «Captación de reformas» | `frontend/src/components/plataforma/reformas/` |

Las solicitudes van en su propia tabla y **no** en `marketing.contacts`: el formulario no verifica nada,
así que no modifica contactos existentes ni se asocia a cuentas por correo o teléfono. La ficha muestra,
solo como información, otras solicitudes con el mismo teléfono o correo.

## Migración 070 (`070_marketing_reformas.sql`)

Solo añade, en el esquema `marketing`:

- `reform_leads`: datos enviados, cualificación, atribución, `intake` (`web` / `respaldo` / `historico`),
  estado comercial, responsable, próximo seguimiento y `presupuesto_id` (sin clave foránea, único).
- `reform_lead_events`: histórico solo-añadir (alta, estado, nota, responsable, seguimiento, presupuesto).
- `reform_lead_imports`: líneas de `leads.jsonl` ya procesadas.

No modifica tablas existentes. Para volver atrás basta con desplegar la versión anterior: las tablas
quedan sin uso, pero las solicitudes recibidas entretanto solo están en ellas (no en `leads.jsonl`).

## Migración 071 (`071_marketing_reformas_envios.sql`)

Añade `reform_lead_submissions` (un identificador de envío → una solicitud) y la rellena con las
existentes. Si ya hubiera solicitudes repetidas con el mismo identificador, no las toca.

## Alta pública: `POST /api/contact`

Mismo contrato que antes (`name` y `phone` obligatorios; el teléfono necesita al menos 6 cifras) más
`lang`, `submissionId` (UUID del envío), `attribution` y `website` (campo trampa). Responde `{ ok: true }`,
nunca la cualificación. Límite: 5 solicitudes guardadas / 15 min por IP (las rechazadas no cuentan). No exige `Origin`, para no perder solicitudes
hechas desde otro nombre del sitio.

- **Reintentos:** un `submissionId` crea como mucho un lead, aunque cambie el contenido, llegue más tarde o
  llegue varias veces a la vez; el lead guardado no se modifica. Tampoco crea otro los mismos datos en
  10 minutos. Un lead borrado no se vuelve a crear al reintentar su envío.
- **Base de datos caída:** se escribe en `DATA_DIR/leads.jsonl` (sin IP ni navegador) y se importa después.

## Importación de `leads.jsonl`

Se ejecuta al arrancar, cuando se recupera la base de datos y cada 5 minutos, y a mano:

```bash
npm run reformas -- importar --simular
```

```bash
npm run reformas -- importar
```

Idempotente (huella de cada línea). El fichero no se modifica ni se borra. Las líneas históricas no
generan correo; las de respaldo sí. No se copian la IP ni el navegador de las líneas antiguas.

## Avisos, recuperación y vigilancia

- **Reposición:** cada 5 minutos, toda solicitud (salvo las históricas) sin fila en
  `ledens.transaction_alerts` la recibe. `event_key` único impide duplicarla. El envío fallido ya se
  reintenta cada 15 minutos desde la cola; un mensaje que no se puede componer se aparta 15 minutos sin
  bloquear a los demás. La entrega es «al menos una vez»: si el envío sale y su confirmación se pierde,
  el correo se repite.
- **Base de datos caída al arrancar:** las migraciones se reintentan (5 s … 5 min) hasta que pasan;
  entonces arrancan las tareas que dependen del esquema.
- **Estado:** `GET /api/health` añade `db` (`ok` / `migrating` / `error` / `disabled`) y sigue respondiendo
  200. `GET /api/reformas/estado` (administradores) da solo recuentos: avisos pendientes, atascados (más de
  1 h) y sin encolar, respaldos sin importar y la última pasada; el panel muestra una alerta si hay
  incidencias. Los registros escriben `[reformas] alerta: …`. No hay todavía alerta externa.

## Cualificación y estados

| Presupuesto indicado | Cualificación |
|---|---|
| Menos de 20.000 € | Por debajo del rango |
| 20.000–50.000 € | En rango objetivo |
| Más de 50.000 € | Por encima del rango |
| No lo sé / sin indicar | Pendiente de cualificar |

Es interna y no rechaza nada. El estado comercial va aparte: Nuevo, Contactado, Cualificado, Visita
programada, Presupuesto enviado, Ganado, Perdido, Descartado.

## Origen

Se guardan `utm_source/medium/campaign/content/term`, página de entrada, referente y fecha de captación.
Canal: campaña (utm), orgánico (`utm_medium=organic` o buscador sin utm), referido, directo o
desconocido. Lo que no llega queda vacío. Las líneas antiguas son «desconocido».

## API del panel (`/api/reformas`, solo administradores)

`requireRole('admin')`, `requireSameOrigin`, `no-store`, 240 peticiones/min.

| Método y ruta | Uso |
|---|---|
| `GET /leads` | Paginado (≤ 100). `q` (nombre, teléfono, correo), `municipio`, `presupuesto`, `cualificacion`, `origen`, `fuente`, `estado`, `responsable`, `seguimiento`, `desde`, `hasta`, `orden` |
| `GET /leads/:id` | Ficha, histórico, posibles repeticiones y presupuesto vinculado |
| `PATCH /leads/:id` | `status`, `ownerId` (un administrador), `nextFollowUp`, `presupuestoId`, `note`, `updatedAt` (409 si cambió). Auditado sin el texto de la nota |
| `GET /resumen` | Indicadores, con los mismos filtros |
| `GET /opciones` | Municipios, fuentes y responsables |
| `GET /estado` | Base de datos, avisos y respaldos pendientes (recuentos) |
| `GET /presupuestos?q=` | Presupuestos raíz sin lead, sin importes |

## Indicadores

- **Leads recibidos / en rango:** leads captados en el periodo filtrado.
- **Visitas programadas:** están o han pasado por ese estado.
- **Presupuestos enviados:** igual, o tienen vinculado un presupuesto ya enviado.
- **Obras ganadas:** en estado «Ganado».
- **Conversión:** ganadas / leads no descartados.
- Desglose por canal y por municipio. Las fechas son las de captación.

## Pruebas

`test/reformas.test.js` (PGlite), `test/reformas-auth.test.js` (PostgreSQL real, permisos),
`test/reformas-postgres.test.js` (concurrencia; `REFORMAS_TEST_DATABASE_URL`, base desechable),
`test/db-arranque.test.js`, `test/reformas-arranque.test.js`, `test/oauth-destino.test.js` y
`test/contact.test.js`.

## Antes de desplegar (pendiente de revisión)

- Fusionar en `main` despliega backend y frontend; las migraciones se aplican al arrancar y la
  importación de `leads.jsonl` y la reposición de avisos se ejecutan solas.
- Revisar la frase añadida a la política de privacidad (ES y EN).
- La política indica 12 meses de conservación y no hay borrado automático.
- No se recoge consentimiento comercial.
- El enlace del correo (`/plataforma?lead=<id>`) se conserva al entrar con contraseña, Google o
  Microsoft (`?destino=reforma.<id>`, sin URL libre). El de una etiqueta de herramienta todavía no.
