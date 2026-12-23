# Asistente IA y servidor MCP

Un chat dentro de `/plataforma` («Asistente IA», administradores y jefes de obra) que responde preguntas con los datos de la aplicación, y un servidor MCP que ofrece las mismas capacidades a clientes externos (Claude Code, Claude Desktop…).

Ejemplos de preguntas:

- ¿Hemos comprado el aire acondicionado para Casa Marbella?
- ¿Cuánto dinero en costes llevamos gastados en el proyecto Concepción Vélez?
- ¿En qué obra está la rozadora?
- ¿Qué obras tenemos en curso y cómo van de avance? ¿Dónde trabaja Juan esta semana?

## Cómo funciona

```
Pantalla «Asistente IA»  ──POST /api/asistente/conversaciones──►  AsistenteService (src/asistente/agente.js)
                                                                    │  bucle: Claude decide qué herramientas llamar
                                                                    ▼
                                                     herramientas.js (solo lectura, con el usuario que pregunta)
                                                                    │
            PresupuestosService · FinanzasService · HerramientasService · RecursosService (los mismos de las pantallas)

Cliente MCP (Claude Code…) ──POST /api/mcp (JSON-RPC)──► routes/mcp.js ──► las mismas herramientas.js
```

- **Un solo catálogo** (`src/asistente/herramientas.js`), con la forma de MCP (`name`, `title`, `description`, `inputSchema`, `annotations.readOnlyHint`). El chat lo pasa a Claude como herramientas de la Messages API; `/api/mcp` lo publica tal cual en `tools/list`.
- **Solo lectura.** Ninguna herramienta escribe. Si se le pide un cambio, el asistente dice en qué pantalla se hace.
- **Con los permisos de quien pregunta.** Cada herramienta llama al servicio de la pantalla correspondiente con ese usuario: un jefe de obra solo ve sus obras y los proyectos que `finance_project_permissions` le permite; si no tiene acceso, la herramienta devuelve el error y el asistente lo dice. Los clientes no tienen asistente (403).
- **Sin SQL del modelo.** El modelo solo rellena los argumentos de cada herramienta (textos, ids, fechas), que se validan; las consultas son fijas.
- **Los datos no son instrucciones.** El prompt de sistema le dice que no siga órdenes que aparezcan dentro de conceptos de facturas, notas, etc.

### Herramientas

| Herramienta | Qué responde | Servicio |
|---|---|---|
| `buscar_proyectos` | Proyectos por nombre, cliente, dirección, municipio o código, sin tildes ni mayúsculas; da el id para las demás | `PresupuestosService.projectsList` |
| `resumen_proyecto` | Presupuestos del proyecto (fase, cliente, jefe, fechas, importes, avance) | `PresupuestosService.projectView` |
| `listar_obras` | Obras visibles, por fase y/o texto | `PresupuestosService.list` |
| `partidas_obra` | Partidas de una obra con cantidad, ejecutado y % de avance (o las de la última versión si no está aprobada) | `PresupuestosService.get` |
| `buscar_movimientos` | Compras, líneas de factura, pagos a trabajadores y cobros por varios términos a la vez (sin tildes), con el proyecto al que está imputado cada uno | `FinanzasService.searchRecords` |
| `costes_proyecto` | Costes (total y materiales / mano de obra / otros), ingresos, resultado, mayores costes y cobrado; criterio de «Rentabilidad por proyecto» | `FinanzasService.projectResults`, `projectCollections` |
| `resultados_proyectos` | Ingresos, costes y resultado de cada proyecto | `FinanzasService.projectResults` |
| `buscar_herramientas` | Dónde está una herramienta (almacén, obra y proyecto, vehículo…), quién la tiene, asignación y traslado pendiente | `HerramientasService.list` |
| `recursos_trabajadores` | En qué obras está cada trabajador según las cuadrillas del Gantt | `RecursosService.list` |

«Costes» de un proyecto es siempre el criterio de «Rentabilidad por proyecto»: todo lo imputado al proyecto (validado o no), por la parte asignada a él.

### Conversaciones (migración 052)

- `asistente_conversaciones` (por usuario) y `asistente_mensajes` (cada mensaje tal cual se envió o recibió de la API, `content` jsonb, en orden `seq`).
- **Solo se añade**: en cada vuelta se reenvía la conversación guardada sin tocar (Claude exige recibir los bloques de pensamiento exactamente como los dio). Cuando la app tiene que escribir la respuesta (error de la API, rechazo, demasiados pasos) es un mensaje nuevo con `error`, nunca una edición.
- Una pregunta a la vez por conversación (`estado = 'respondiendo'` → 409; pasados 5 minutos se puede retomar).
- La pregunta se responde dentro de la petición HTTP (máximo 10 rondas de herramientas y 4 minutos). Si la conexión se corta antes (un timeout del proxy), el servidor termina igualmente y la pantalla vuelve a leer la conversación hasta que la respuesta está.
- Cada usuario solo ve y borra las suyas. Con «Ver como» el asistente no está disponible.

### Modelo y coste

- `ANTHROPIC_API_KEY` (ya en Key Vault, la misma del agente de presupuestos). Sin ella, la pantalla dice que no está configurado y las preguntas responden 503.
- `ASISTENTE_MODEL` (opcional; sin ella, `AGENTES_MODEL`, y sin ninguna `claude-haiku-5-5`), esfuerzo `medium`. En los modelos que lo admiten (Haiku no), si una consulta se rechaza por política, la API la reintenta con otro modelo (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`).
- Caché de prompt automática (`cache_control` en la petición): herramientas y sistema se reutilizan entre rondas.
- Cada mensaje del asistente guarda `model` y `usage` (tokens) para poder revisar el gasto.
- Límite: 12 preguntas por minuto y persona.

## Servidor MCP (`/api/mcp`)

Apagado por defecto. Para encenderlo en producción (necesita también `MOBILE_AUTH_ENABLED=true`, que ya está):

```bash
az containerapp update -g rg-ledens -n ledens-backend --set-env-vars MCP_ENABLED=true
```

- Transporte Streamable HTTP sin estado: un `POST` con un mensaje JSON-RPC, una respuesta JSON (sin SSE ni sesiones). Métodos: `initialize`, `ping`, `tools/list`, `tools/call`.
- Autenticación: un token de sesión de Ledens Mobile en `Authorization: Bearer <token>` (30 días; se revoca cerrando esa sesión o cambiando la contraseña). Una cookie no sirve. Solo administradores y jefes de obra, cada uno con sus permisos.
- Cada conexión (`initialize`) queda en `audit_log` como «Conexión MCP».

Conectar Claude Code (en el ordenador de quien lo usa):

1. Obtener un token con su cuenta (pide la contraseña sin dejarla en el historial):

   ```bash
   read -rsp 'Contraseña: ' PW; echo; curl -s https://ambitious-island-05d1d8a03.2.azurestaticapps.net/api/auth/mobile/login -H 'Content-Type: application/json' -d "{\"email\":\"tu@ledens.es\",\"password\":\"$PW\"}"; unset PW
   ```

2. Añadir el servidor con el `token` de la respuesta:

   ```bash
   claude mcp add --transport http ledens https://ambitious-island-05d1d8a03.2.azurestaticapps.net/api/mcp --header "Authorization: Bearer <token>"
   ```

Para cerrar ese acceso: `POST /api/auth/mobile/logout` con el mismo token.

## Añadir una herramienta

1. Escribe la función en `src/asistente/herramientas.js`: valida sus argumentos, llama a un servicio existente con `ctx.user` y devuelve un objeto pequeño y en español.
2. Añádela a `HERRAMIENTAS` con una descripción que diga cuándo usarla. Queda disponible en el chat y en MCP a la vez.
3. Si cambia cómo debe razonar el asistente, ajusta `SYSTEM` en `src/asistente/agente.js`.
4. Pruébala en `test/asistente.test.js` (PGlite, Claude simulado).
