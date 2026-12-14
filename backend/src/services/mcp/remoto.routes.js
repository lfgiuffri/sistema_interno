/**
 * Sistema Interno — Rutas del conector MCP remoto (solo lectura).
 *
 * Dos superficies muy distintas, y por eso están separadas:
 *
 *  - **`/mcp/conector`** — administrar MIS tokens. Pide sesión y NO pide capability, igual que
 *    `/me` o `mi-cuenta`: el alcance es duro por `userId`, nadie puede ver ni revocar los de
 *    otro. Pedir una capability acá obligaría a repartir un permiso nuevo para que la gente
 *    pueda conectar su propio Claude.
 *
 *  - **`/mcp/remoto/:token`** — el endpoint que habla MCP. Es **público** en el sentido de que
 *    no pasa por `verifyAccessToken`: se autentica con el token del conector, porque quien
 *    llama es Claude Duet desde la nube y no tiene una sesión del sistema. Mismo patrón que
 *    `/agente` y `/portal`.
 *
 * ⚠️ **El token viaja en la URL.** No es lo ideal —una URL se escribe en los logs del
 * servidor— pero es lo que un conector de Claude permite configurar: acepta servidores sin
 * auth o con OAuth, no headers a medida. Mitigaciones: el token es por persona y revocable de
 * a uno, se guarda hasheado, y `libs/redaccion.js` lo tacha antes de que `actionTracking` lo
 * escriba. ⚠️ Al desplegar, conviene que nginx NO loguee el path de `/api/mcp/remoto/`.
 */

import { Router } from 'express';
import crypto from 'crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { authRateLimit, verifyAccessToken } from '../../middlewares/index.js';
import { responseManager } from '../../libs/responseManager.js';
import { dueñoDelToken, ejecutar, hashToken, herramientasPara } from './remoto.service.js';

const router = Router();

/** URL pública de la API: es la base de lo que se le pega al conector y de la llamada interna. */
const apiUrl = () => (process.env.PUBLIC_API_URL || 'http://localhost:3010/api').replace(/\/+$/, '');

// ─────────────────────────── Mis tokens de conector ───────────────────────────

/**
 * GET /mcp/conector — mis conectores (sin el secreto, que no se puede recuperar).
 */
router.get('/conector', verifyAccessToken, async (req, res) => {
    try {
        const filas = await req.models.McpToken.findAll({
            where: { userId: req.user.id },
            attributes: ['id', 'nombre', 'ultimoUsoAt', 'revocadoAt', 'createdAt'],
            order: [['id', 'DESC']]
        });
        return await responseManager(200, { conectores: filas, base: `${apiUrl()}/mcp/remoto` }, req, res, false);
    } catch (e) { return responseManager(500, e.message, req, res, true); }
});

/**
 * POST /mcp/conector — crea uno y devuelve la URL COMPLETA, una sola vez.
 *
 * El token se muestra acá y nunca más: en la base vive hasheado. Es el mismo trato que los
 * tokens del agente de monitoreo, y la respuesta lo dice para que nadie cierre la pantalla
 * pensando que puede volver a buscarlo.
 */
router.post('/conector', verifyAccessToken, async (req, res) => {
    try {
        const nombre = String(req.body?.nombre || '').trim().slice(0, 80) || 'Claude';
        // ⚠️ Tope por persona: un token de conector es una credencial de larga vida, y una
        // lista que crece sola es una lista que nadie revisa. Cinco alcanza para los clientes
        // de una persona (Duet, el celular, la web) y obliga a limpiar lo viejo.
        const vigentes = await req.models.McpToken.count({ where: { userId: req.user.id, revocadoAt: null } });
        if (vigentes >= 5) {
            return await responseManager(409, 'Ya tenés 5 conectores activos. Revocá alguno antes de crear otro.', req, res, false);
        }

        const token = crypto.randomBytes(32).toString('hex');
        const fila = await req.models.McpToken.create({
            userId: req.user.id, nombre, tokenHash: hashToken(token)
        });

        return await responseManager(201, {
            id: fila.id,
            nombre: fila.nombre,
            url: `${apiUrl()}/mcp/remoto/${token}`,
            aviso: 'Guardá esta URL ahora: el token no se puede volver a ver. Si la perdés, revocá este '
                + 'conector y creá otro. Da acceso de LECTURA a todo lo que tu rol puede ver.'
        }, req, res, false);
    } catch (e) { return responseManager(500, e.message, req, res, true); }
});

/**
 * DELETE /mcp/conector/:id — revoca uno MÍO.
 *
 * El `userId` va en el WHERE y no se chequea después: así un id ajeno no devuelve «no
 * autorizado» —que ya confirma que existe— sino simplemente 404.
 */
router.delete('/conector/:id', verifyAccessToken, async (req, res) => {
    try {
        const [filas] = await req.models.McpToken.update(
            { revocadoAt: new Date() },
            { where: { id: Number(req.params.id), userId: req.user.id, revocadoAt: null } }
        );
        if (!filas) return await responseManager(404, 'Ese conector no existe o ya estaba revocado', req, res, false);
        return await responseManager(200, { revocado: true }, req, res, false);
    } catch (e) { return responseManager(500, e.message, req, res, true); }
});

// ─────────────────────────── El endpoint MCP ───────────────────────────

/**
 * Arma un servidor MCP acotado a lo que puede ver una persona.
 * @param {object} models - Modelos de la app.
 * @param {object} dueño - `{ user, capabilities }`.
 * @returns {Server} Servidor listo para conectar a un transporte.
 */
const armarServidor = (models, dueño) => {
    const server = new Server(
        { name: 'sistema-interno', version: '1.0.0' },
        { capabilities: { tools: {} } }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: await herramientasPara(dueño.capabilities)
    }));

    server.setRequestHandler(CallToolRequestSchema, async (pedido) => {
        try {
            const r = await ejecutar(
                pedido.params.name, pedido.params.arguments || {},
                dueño.capabilities, dueño.user, apiUrl()
            );
            return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
        } catch (e) {
            // El error vuelve como CONTENIDO y no como excepción del protocolo: así el modelo
            // lo lee y puede explicarlo («te falta tal capability»), en vez de recibir un
            // fallo opaco del transporte que no sabe interpretar.
            return { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true };
        }
    });

    return server;
};

/**
 * POST /mcp/remoto/:token — el endpoint que habla MCP (Streamable HTTP).
 *
 * **Sin estado**: cada pedido arma su servidor y su transporte y los cierra al terminar
 * (`sessionIdGenerator: undefined`). Para un conector de solo lectura no hay nada que
 * recordar entre llamadas, y sin sesiones no hay nada que expirar, limpiar ni filtrar entre
 * usuarios: dos personas distintas no pueden compartir estado porque no hay estado.
 */
router.post('/remoto/:token', authRateLimit, async (req, res) => {
    const dueño = await dueñoDelToken(req.models, req.params.token).catch(() => null);
    if (!dueño) {
        // 401 y un cuerpo JSON-RPC: un HTML de error deja al cliente MCP sin nada que mostrar.
        return res.status(401).json({
            jsonrpc: '2.0',
            error: { code: -32001, message: 'Token de conector inválido o revocado.' },
            id: null
        });
    }

    const server = armarServidor(req.models, dueño);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close(); server.close(); });

    try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    } catch (e) {
        if (!res.headersSent) {
            res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: e.message }, id: null });
        }
    }
});

/**
 * GET/DELETE /mcp/remoto/:token — el cliente intenta abrir un canal SSE o cerrar la sesión.
 *
 * Sin estado no hay canal que abrir ni sesión que cerrar, y el protocolo pide contestar 405 en
 * vez de dejar la conexión colgada esperando eventos que nunca van a llegar.
 */
router.all('/remoto/:token', (req, res) => {
    res.status(405).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Este conector es sin estado: solo acepta POST.' },
        id: null
    });
});

export default router;
