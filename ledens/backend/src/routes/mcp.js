import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getPool, isDbConfigured } from '../db/pool.js';
import { requireAuth, checkRole } from '../auth/sessions.js';
import { requireSameOrigin } from '../auth/origin.js';
import { audit } from '../db/audit.js';
import { mcpTools, runTool, toolNames } from '../asistente/herramientas.js';

// MCP server of Ledens (/api/mcp): the same read-only tools the in-app
// assistant uses (src/asistente/herramientas.js), for an MCP client such as
// Claude Code or Claude Desktop. Streamable HTTP transport, stateless, JSON
// responses only (no SSE stream, no sessions): POST one JSON-RPC message, get
// one JSON answer. Methods: initialize, ping, tools/list, tools/call.
//
// Off unless MCP_ENABLED is exactly 'true' (404 otherwise). Authentication is
// a Ledens Mobile session token as `Authorization: Bearer <token>` (from
// POST /api/auth/mobile/login, so MOBILE_AUTH_ENABLED must be 'true' too); a
// session cookie is refused, so no browser page can call it on someone's
// behalf. Admins and jefes de obra only, each with their own permissions.
// Every connection (initialize) is written to audit_log.
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SERVER_INFO = { name: 'ledens', title: 'Ledens', version: '1.0.0' };
const INSTRUCTIONS = 'Datos de Ledens (reformas, Málaga): proyectos, obras y su avance, costes e ingresos por proyecto, compras y pagos, herramientas y trabajadores. Solo lectura, con los permisos del usuario del token. Localiza primero el proyecto con buscar_proyectos y usa su id en las demás herramientas.';

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });

export function createMcpRouter({ authenticate, pool, enabled = process.env.MCP_ENABLED === 'true', origin = process.env.CORS_ORIGIN } = {}) {
  const router = Router();
  router.use((_req, res, next) => (enabled ? next() : res.status(404).json({ error: 'No encontrado' })));
  router.use((_req, res, next) => {
    if (!pool && !isDbConfigured()) return res.status(503).json({ error: 'No disponible todavía' });
    next();
  });
  router.use(authenticate || requireAuth);
  router.use((req, res, next) => (req.authTransport === 'bearer' ? next() : res.status(401).json({ error: 'Usa un token de sesión: Authorization: Bearer <token>' })));
  router.use(checkRole('admin', 'jefe'));
  router.use(rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user.id }));
  // A Bearer request without Origin passes; one sent from a foreign page is 403
  // (the DNS-rebinding guard the MCP spec asks for).
  router.use(requireSameOrigin({ origin }));

  // No server-initiated stream and no sessions to end.
  router.get('/', (_req, res) => res.set('Allow', 'POST').status(405).json({ error: 'Usa POST' }));
  router.delete('/', (_req, res) => res.set('Allow', 'POST').status(405).json({ error: 'Usa POST' }));

  router.post('/', express.json({ limit: '64kb' }), async (req, res, next) => {
    try {
      const msg = req.body;
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') return res.status(400).json(rpcError(null, -32600, 'Invalid Request'));
      const version = req.get('mcp-protocol-version');
      if (version && !MCP_PROTOCOL_VERSIONS.includes(version)) return res.status(400).json(rpcError(msg.id, -32600, `Unsupported MCP-Protocol-Version: ${version}`));
      // Notifications (notifications/initialized…) and responses: nothing to answer.
      if (msg.id === undefined || msg.id === null || typeof msg.method !== 'string') return res.status(202).end();
      const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

      if (msg.method === 'initialize') {
        const asked = params.protocolVersion;
        const client = params.clientInfo && typeof params.clientInfo === 'object' ? params.clientInfo : {};
        await audit({ actor: { id: req.user.id, name: req.user.name || req.user.email }, action: 'Conexión MCP',
          detail: `Cliente: ${String(client.name || 'desconocido').slice(0, 100)} ${String(client.version || '').slice(0, 40)}`.trim() }, pool || getPool());
        return res.json(rpcResult(msg.id, {
          protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        }));
      }
      if (msg.method === 'ping') return res.json(rpcResult(msg.id, {}));
      if (msg.method === 'tools/list') return res.json(rpcResult(msg.id, { tools: mcpTools() }));
      if (msg.method === 'tools/call') {
        if (typeof params.name !== 'string' || !toolNames().includes(params.name)) return res.json(rpcError(msg.id, -32602, `Unknown tool: ${params.name}`));
        const o = await runTool({ db: pool || getPool(), user: req.user }, params.name, params.arguments);
        return res.json(rpcResult(msg.id, o.ok
          ? { content: [{ type: 'text', text: JSON.stringify(o.result) }], structuredContent: o.result, isError: false }
          : { content: [{ type: 'text', text: o.error }], isError: true }));
      }
      return res.json(rpcError(msg.id, -32601, `Method not found: ${msg.method}`));
    } catch (e) {
      next(e);
    }
  });
  // A body that is not JSON: a JSON-RPC parse error, not the app's generic 500.
  router.use((err, _req, res, next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json(rpcError(null, -32700, 'Parse error'));
    if (err?.type === 'entity.too.large') return res.status(413).json(rpcError(null, -32600, 'Request too large'));
    next(err);
  });
  return router;
}
