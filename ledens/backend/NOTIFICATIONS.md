# Avisos de transacciones de Ledens

Destinatarios: alvaro.navarro@ledens.es y ajnavarrosilva@gmail.com (campo To separado por «;»; también en los grupos de acción de Azure Monitor), salvo los mensajes con destinatario propio (más abajo). Remitente: la cuenta Microsoft 365 autorizada en office365-ledens-alerts. Sin contraseñas en el código.

## Cobertura

Recepción, extracción correcta, documentos en revisión, archivo trimestral, duplicados detectados, conciliación confirmada o parcial, Bridge pendiente/revisión, modificaciones de asignación y validación contable, errores técnicos de las rutas de ingesta y evaluaciones Bridge. No se notifican las comprobaciones sin archivos, el estado OCR analyzing ni los reintentos que no cambian el resultado. Los movimientos históricos sin una nueva operación no generan una ráfaga de avisos. Se incluyen documentos de las últimas 24 horas al aplicar la migración, para avisar del documento de prueba.

El mensaje incluye fecha e ID del evento, estado, motivo, archivo/documento, importes y conceptos, movimientos y sus referencias, importe Bridge y saldo de conceptos sin proyecto. Datos del evento y estado actual se distinguen. Los importes conservan el signo de origen y nunca se suman facturas con pagos como costes. El correo no adjunta originales ni contiene credenciales.

## Cola y entrega

011_transaction_alerts.sql crea una cola con eventos capturados dentro de las transacciones de negocio. Unicidad por operación/estado evita el correo por cada reintento. Los errores idénticos se agrupan por hora. Los eventos quedan guardados si Outlook falla.

Logic App Consumption ledens-transaction-alerts, cada minuto (cada 5 hasta el 18 Dic 2026: el código de verificación del correo de los inmuebles y los enlaces de contraseña/invitación no pueden esperar tanto), una ejecución simultánea, máximo 10 mensajes por lote, envío secuencial a destinatarios fijos, o al campo `to` del mensaje cuando lo trae (`To = @coalesce(items('Deliver_messages')?['to'], '<destinatarios fijos>')`). POST /api/v1/facturas/ingesta/notifications/claim reserva 30 minutos. POST /notifications/{id}/ack con lease_token y delivered confirma o programa reintento en 15 minutos. Autenticación Bearer existente; el navegador no recibe acceso a estos endpoints.

La entrega es al menos una vez: si Outlook acepta el correo pero se pierde la respuesta o falla la confirmación, podría repetirse. El ID de evento permite identificarlo. No se promete entrega exactamente una vez por SMTP/Outlook. Los errores de correo no revierten facturas ni conciliaciones. Los eventos se conservan para auditoría; no existe limpieza automática destructiva.

## Mensajes con destinatario propio: invitaciones de cliente

Las invitaciones de cliente (migración 023, `src/invitaciones/service.js`) usan la misma cola y la misma Logic App, con `event_type = 'invitation'`. La fila de la cola solo guarda el id de la invitación y su número de envío (`payload = { invitacion_id, sent_count }`), nunca el enlace.

- Al reclamar (`claim`), `AlertService` llama a `invitationMessage`: genera en ese momento el token del enlace, guarda solo su SHA-256 en `invitaciones.token_hash` y devuelve el mensaje con `to` (el email invitado), `subject` y `html` en el idioma elegido (ES/EN). El enlace es `<PUBLIC_APP_URL>/invitacion#<token>`: el token va en el fragmento, que el navegador no envía a ningún servidor.
- Si la invitación ya no está abierta (aceptada, revocada, caducada) o un reenvío la ha sustituido (otro `sent_count`), el mensaje se cierra sin enviarse (`last_error = 'invitation_not_pending'`).
- Un reintento tras un fallo de Outlook vuelve a reclamar y genera un token nuevo, que invalida el anterior: con la entrega al menos una vez, si llegan dos correos solo funciona el último enlace.
- El correo no incluye datos del presupuesto, solo el título de la obra, quién invita y la caducidad.

Los **enlaces para crear o restablecer la contraseña** (migración 025, `src/auth/passwordLinks.js`) siguen el mismo camino con `event_type = 'password_link'` y `payload = { link_id }`: el token se genera al reclamar, el enlace es `<base>/contrasena#<token>` y un enlace usado, caducado o sustituido por otro más reciente se cierra sin enviarse (`password_link_not_pending`).

`PUBLIC_APP_URL` es la base del enlace (en producción `https://ledens.es`, fijada por `deploy-backend.yml`); sin ella se usa `CORS_ORIGIN`.

## Solicitudes del formulario de contacto

`POST /api/contact` guarda la solicitud en PostgreSQL y encola `event_type = 'reform_lead'` (migración 070, `src/marketing/reformas/mensajes.js`) con `payload = { lead_id }`, sin datos personales. El correo (datos de la solicitud, cualificación, origen y enlace a la ficha) se compone al reclamarlo y va a los destinatarios fijos. Si la cola falla, la solicitud se guarda igual y ese aviso se pierde; si falla la base, va a `leads.jsonl` y avisa al importarse. Los avisos `contact_lead` encolados antes (`src/contact/leads.js`) se siguen enviando. Límite: 5 solicitudes guardadas cada 15 min por IP. Ver `REFORMAS.md`.

## Despliegue

1. Fusionar y desplegar backend; el mecanismo habitual aplica migración 011. CI ejecuta integración PostgreSQL 16.
2. Autorizar office365-ledens-alerts con la cuenta remitente.
3. Generar plantilla con node ledens/infra/build-transaction-alerts-logicapp.mjs work/transaction-alerts-logicapp.json. Desplegar inicialmente Disabled.
4. Conceder a su identidad administrada Key Vault Secrets User solo sobre invoice-ingest-token, previa autorización explícita solicitada al usuario.
5. Preparar alertas Azure Monitor RunsFailed para ingesta, Bridge y correo (transaction-alerts-monitoring.json), con grupo de acción por email. Esto cubre errores antes de que el backend pueda escribir en la cola.
6. Activar tras validar backend y conexión; comprobar una entrega real y su delivered_at antes de considerarlo operativo.

Para las alertas no hay nuevas variables de entorno de backend (las invitaciones añaden `PUBLIC_APP_URL`, opcional). Se reutiliza INGEST_TOKEN_SHA256; la Logic App obtiene el token de Key Vault. Las nuevas ejecuciones y acciones consumen el plan de Logic Apps existente y Microsoft 365 requiere un buzón habilitado. El sincronizador Revolut externo conserva sus alertas existentes; esta entrega no sustituye su implementación ni notifica cada movimiento histórico importado.

## Estado de activación

Activo y verificado (4 Nov 2026): la conexión Outlook `office365-ledens-alerts` está `Connected`, la Logic App `ledens-transaction-alerts` está `Enabled` y corría cada 5 minutos (ahora cada minuto, ver arriba); una entrega real de `password_link` se comprobó de extremo a extremo (`Claim_messages` → `Send_email` → `Mark_delivered`, los tres `Succeeded`). Las invitaciones de cliente usan la misma cola y Logic App, así que también deberían entregarse — si una parece no haber llegado, reenviarla cuenta como una entrega nueva, no hace falta reactivar nada.

Los **inmuebles en venta** (migración 060, `src/marketing/mensajes.js`) usan la misma cola: `event_type = 'property_inquiry'` (aviso interno de nueva consulta o cambio de visita; solo ids en `payload`, sin ahorros ni hipoteca) y `event_type = 'visit_reminder'` (recordatorio al comprador 24 h antes, `next_attempt_at = inicio - 24 h`; se cierra sin enviar si la cita ya no está confirmada, cambió o pasó). El contenido se construye al reclamar. Ver `INMUEBLES.md`. `event_type = 'email_verification'` (migración 061) lleva el código de 6 cifras de la verificación del correo del comprador: `payload` solo `{ verification_id, sent_count }`; el código se genera al reclamar (nunca está en claro en la cola ni en la base) y el mensaje se cierra sin enviar (`last_error = 'email_verification_not_pending'`) si ya fue sustituido, verificado, invalidado o caducó. `AlertService` acepta `{ now }` para fijar el reloj en pruebas.
