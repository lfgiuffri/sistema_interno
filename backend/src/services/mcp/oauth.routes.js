/**
 * Sistema Interno — Rutas del servidor de autorización OAuth del conector MCP.
 *
 * ⚠️ **Acá NO se usa `responseManager`, y es la única excepción del sistema.** El envelope
 * `{ success, code, message, timestamp, data }` es nuestro; estos endpoints los consume
 * Claude, que espera exactamente lo que dicen los RFC (6749, 7591, 7009, 8414, 9728):
 * `{ access_token, token_type, expires_in }` arriba de todo y `{ error, error_description }`
 * en los fallos. Envolverlo rompería el flujo sin un mensaje que lo explique — el cliente
 * simplemente no encontraría el token.
 *
 * ⚠️ El endpoint de **token acepta `application/x-www-form-urlencoded`**, no JSON. Anthropic
 * documenta que si contesta 415 el flujo falla. Lo cubre el `express.urlencoded` global de
 * `app.js`: si alguna vez se saca de ahí, este endpoint deja de funcionar sin tocar este
 * archivo, y el síntoma es un 415 que no se parece a la causa (lo cubre M30.6).
 *
 * ## El flujo de autorización pasa por el FRONTEND
 *
 * `/authorize` no muestra nada: valida y redirige a la pantalla de consentimiento de la app,
 * que es la que sabe pedir login y MFA. El pedido ya validado viaja **firmado** en un JWT
 * corto en vez de guardarse en una tabla: no hay estado que limpiar y nadie puede alterar el
 * `client_id` o el `redirect_uri` entre la validación y la aprobación.
 */

import { Router } from 'express';
import jwt from 'jsonwebtoken';

import { authRateLimit, verifyAccessToken } from '../../middlewares/index.js';
import { getModels } from '../../database.js';
// Las rutas de OAuth contestan la forma de los RFC, pero las de administración («mis
// autorizaciones») son de la app y sí van con el envelope del sistema.
import { responseManager } from '../../libs/responseManager.js';
import {
    canjearCodigo, emitirCodigo, metadataRecurso, metadataServidor,
    registrarCliente, revocar, rotarRefresh, validarAutorizacion
} from './oauth.service.js';

const router = Router();

/** Vida del pedido firmado: lo que una persona puede tardar en loguearse y aceptar. */
const PEDIDO_MINUTOS = 10;

/** URL pública de la API, sin barra final. */
export const apiUrl = () => (process.env.PUBLIC_API_URL || 'http://localhost:3010/api').replace(/\/+$/, '');
/** Origen público (sin `/api`). Es el `issuer` del servidor de autorización. */
export const raizUrl = () => apiUrl().replace(/\/api$/, '');
/**
 * Origen del FRONTEND, que es adonde va la pantalla de consentimiento.
 *
 * ⚠️ No se deriva de `PUBLIC_API_URL`. En producción coinciden —nginx sirve el frontend en la
 * raíz y el backend en `/api`— pero en desarrollo el front vive en `:8100` y el back en otro
 * puerto, así que derivarlo mandaba el redirect al backend, que no sirve la app: la persona
 * llegaba a un 404 en vez del login y el flujo moría ahí. Que sean dos cosas distintas es la
 * verdad, y además deja el caso soportado si algún día el front se sirve de otro dominio.
 */
export const appUrl = () => (process.env.PUBLIC_APP_URL || raizUrl()).replace(/\/+$/, '');

/** Modelos sin depender de `dbContext` (estas rutas se montan fuera del pipeline normal). */
const modelos = (req) => req.models || getModels();

/**
 * Contesta un error con la forma que manda el RFC.
 * @param {import('express').Response} res - Response.
 * @param {Error} e - Error, con `oauthError` y `statusCode` si los tiene.
 * @returns {void}
 */
const errorOauth = (res, e) => {
    res.status(e.statusCode || 400).json({
        error: e.oauthError || 'invalid_request',
        error_description: e.message
    });
};

// ─────────────────────────── Descubrimiento ───────────────────────────

/**
 * Metadata del recurso protegido (RFC 9728). Se monta en la RAÍZ del dominio.
 * @returns {Router} Router con las rutas de metadata.
 */
export const wellKnownRouter = () => {
    const r = Router();
    // Claude prueba la ruta con el path del recurso colgando y, si no, la pelada. Se sirven
    // las dos porque cuál use depende de si el 401 trajo el header `resource_metadata`.
    const recurso = (_req, res) => res.json(metadataRecurso(apiUrl()));
    const servidor = (_req, res) => res.json(metadataServidor(raizUrl()));
    // ⚠️ El comodín va NOMBRADO (`*resto`): Express 5 usa path-to-regexp v8, donde un `*`
    // pelado tira «Missing parameter name» AL ARRANCAR. El backend no levanta y el error no
    // menciona OAuth por ningún lado.
    r.get('/oauth-protected-resource', recurso);
    r.get('/oauth-protected-resource/*resto', recurso);
    r.get('/oauth-authorization-server', servidor);
    r.get('/oauth-authorization-server/*resto', servidor);
    return r;
};

// ─────────────────────────── Registro dinámico ───────────────────────────

/**
 * POST /oauth/register — registro dinámico de cliente (RFC 7591).
 *
 * Es **público a propósito**: así lo define el RFC y es lo que permite que conectar el
 * conector sea apretar un botón en Claude en vez de cargar credenciales a mano. Lo que un
 * registro otorga es nada por sí mismo: sin que una persona autorice, un `client_id` no
 * abre ningún dato. El rate limit evita que alguien llene la tabla.
 */
router.post('/register', authRateLimit, async (req, res) => {
    try {
        const salida = await registrarCliente(modelos(req), req.body || {});
        return res.status(201).json(salida);
    } catch (e) { return errorOauth(res, e); }
});

// ─────────────────────────── Autorización ───────────────────────────

/**
 * GET /oauth/authorize — valida el pedido y manda a la pantalla de consentimiento.
 *
 * ⚠️ Un `client_id` o un `redirect_uri` inválidos NO se redirigen: el error se muestra en
 * nuestra pantalla. Redirigir ahí sería mandar a la persona (y el motivo del fallo) al lugar
 * que eligió quien armó el link.
 */
router.get('/authorize', async (req, res) => {
    let pedido;
    try {
        pedido = await validarAutorizacion(modelos(req), req.query || {});
    } catch (e) {
        if (e.redirigible === false) {
            return res.status(e.statusCode || 400).type('html').send(
                `<!doctype html><meta charset="utf-8"><title>No se pudo autorizar</title>`
                + `<body style="font-family:system-ui;max-width:34rem;margin:4rem auto;line-height:1.5">`
                + `<h1 style="font-size:1.25rem">No se pudo autorizar el conector</h1>`
                + `<p>${e.message}</p></body>`
            );
        }
        // El resto de los errores SÍ viajan al cliente, como pide el RFC.
        const destino = new URL(String(req.query.redirect_uri));
        destino.searchParams.set('error', e.oauthError || 'invalid_request');
        destino.searchParams.set('error_description', e.message);
        if (req.query.state) destino.searchParams.set('state', String(req.query.state));
        return res.redirect(destino.toString());
    }

    // El pedido ya validado viaja FIRMADO: entre esta pantalla y la aprobación nadie puede
    // cambiarle el cliente ni el redirect.
    const ticket = jwt.sign({
        type: 'oauth_pedido',
        clientId: pedido.cliente.clientId,
        clientName: pedido.cliente.clientName,
        redirectUri: pedido.redirectUri,
        scope: pedido.scope,
        resource: pedido.resource,
        codeChallenge: pedido.codeChallenge,
        state: pedido.state
    }, process.env.JWT_SECRET, { expiresIn: `${PEDIDO_MINUTOS}m` });

    return res.redirect(`${appUrl()}/oauth/autorizar?pedido=${encodeURIComponent(ticket)}`);
});

/**
 * GET /oauth/pedido — qué está pidiendo el conector, para pintar la pantalla.
 *
 * Exige sesión: el nombre del cliente y el alcance no son datos públicos, y además así la
 * pantalla falla temprano y clarito si la sesión venció mientras la persona decidía.
 */
router.get('/pedido', verifyAccessToken, async (req, res) => {
    try {
        const p = jwt.verify(String(req.query.pedido || ''), process.env.JWT_SECRET);
        if (p.type !== 'oauth_pedido') throw new Error('tipo');
        return res.json({
            clientName: p.clientName,
            scope: p.scope,
            // Se muestra el host del redirect: es lo único que le dice a la persona ADÓNDE
            // va a parar el acceso que está por conceder.
            destino: new URL(p.redirectUri).host,
            usuario: { username: req.user.username, nombre: req.user.name || req.user.username }
        });
    } catch {
        return res.status(400).json({ error: 'invalid_request', error_description: 'El pedido venció o no es válido. Volvé a conectar desde Claude.' });
    }
});

/**
 * POST /oauth/authorize/decidir — la persona acepta o rechaza.
 *
 * Exige sesión de la app (`verifyAccessToken`), que es lo que ata la autorización a una
 * persona concreta: el código se emite para `req.user.id` y nunca para lo que diga el body.
 */
router.post('/authorize/decidir', verifyAccessToken, async (req, res) => {
    let p;
    try {
        p = jwt.verify(String(req.body?.pedido || ''), process.env.JWT_SECRET);
        if (p.type !== 'oauth_pedido') throw new Error('tipo');
    } catch {
        return res.status(400).json({ error: 'invalid_request', error_description: 'El pedido venció. Volvé a conectar desde Claude.' });
    }

    const destino = new URL(p.redirectUri);
    if (p.state) destino.searchParams.set('state', p.state);

    if (!req.body?.acepta) {
        destino.searchParams.set('error', 'access_denied');
        destino.searchParams.set('error_description', 'La persona no autorizó el acceso.');
        return res.json({ redirect: destino.toString() });
    }

    try {
        const models = modelos(req);
        const cliente = await models.OauthClient.findOne({ where: { clientId: p.clientId, revocadoAt: null } });
        if (!cliente) throw new Error('El cliente ya no está registrado.');

        const code = await emitirCodigo(models, {
            cliente, redirectUri: p.redirectUri, scope: p.scope, resource: p.resource, codeChallenge: p.codeChallenge
        }, req.user.id);

        destino.searchParams.set('code', code);
        return res.json({ redirect: destino.toString() });
    } catch (e) {
        return res.status(500).json({ error: 'server_error', error_description: e.message });
    }
});

// ─────────────────────────── Tokens ───────────────────────────

/**
 * POST /oauth/token — canje del código y rotación del refresh.
 *
 * ⚠️ El cuerpo llega form-encoded y lo parsea el middleware global de `app.js`.
 */
router.post('/token', authRateLimit, async (req, res) => {
    try {
        const body = req.body || {};
        const models = modelos(req);
        if (body.grant_type === 'authorization_code') {
            return res.json(await canjearCodigo(models, body));
        }
        if (body.grant_type === 'refresh_token') {
            return res.json(await rotarRefresh(models, body));
        }
        return res.status(400).json({
            error: 'unsupported_grant_type',
            error_description: 'Solo se admiten authorization_code y refresh_token.'
        });
    } catch (e) { return errorOauth(res, e); }
});

/**
 * POST /oauth/revoke — revocación (RFC 7009).
 *
 * Contesta 200 siempre, incluso si el token no existía: el RFC lo pide así para no convertir
 * el endpoint en un oráculo que dice qué tokens son válidos.
 */
router.post('/revoke', authRateLimit, async (req, res) => {
    try { await revocar(modelos(req), String(req.body?.token || '')); } catch { /* 200 igual */ }
    return res.status(200).json({});
});

// ─────────────────────── Mis autorizaciones (el «conector») ───────────────────────

/**
 * GET /oauth/conector — la URL para pegar en Claude y mis autorizaciones vigentes.
 *
 * Exige sesión y NO capability, igual que `/me`: el alcance es duro por `userId` y pedir una
 * obligaría a repartir un permiso nuevo para que cada uno conecte su propio Claude.
 *
 * ⚠️ Con OAuth esto cambió de naturaleza y conviene no confundirlo con lo de antes: ya no se
 * «crean» conectores ni hay un secreto que copiar una sola vez. La URL es PÚBLICA y la misma
 * para todos —lo que identifica a cada quien es la autorización que concede al conectarse—,
 * así que acá no hay nada que guardar con cuidado. Lo que sí se administra es qué
 * autorizaciones siguen vivas y cortarlas.
 */
router.get('/conector', verifyAccessToken, async (req, res) => {
    try {
        const models = modelos(req);
        const filas = await models.OauthRefreshToken.findAll({
            where: { userId: req.user.id, revocadoAt: null },
            include: [],
            order: [['id', 'DESC']],
            limit: 50
        });
        // Se agrupa por FAMILIA: una sesión que se renovó veinte veces son veinte filas y una
        // sola autorización. Mostrar las veinte haría ilegible la única pregunta que importa,
        // que es «¿qué accesos tengo abiertos?».
        const porFamilia = new Map();
        for (const f of filas) {
            const clave = f.familiaId ?? f.id;
            const previo = porFamilia.get(clave);
            if (!previo || new Date(f.createdAt) > new Date(previo.ultimoUsoAt)) {
                porFamilia.set(clave, {
                    id: clave,
                    clientId: f.clientId,
                    ultimoUsoAt: f.createdAt,
                    desde: previo?.desde || f.createdAt,
                    expiraAt: f.expiresAt
                });
            }
        }
        const clientes = await models.OauthClient.findAll({ attributes: ['clientId', 'clientName'], raw: true });
        const nombres = Object.fromEntries(clientes.map(c => [c.clientId, c.clientName]));

        return await responseManager(200, {
            url: `${apiUrl()}/mcp`,
            accesos: [...porFamilia.values()].map(a => ({ ...a, nombre: nombres[a.clientId] || 'Cliente MCP' }))
        }, req, res, false);
    } catch (e) { return responseManager(500, e.message, req, res, true); }
});

/**
 * DELETE /oauth/conector/:id — corta una autorización MÍA.
 *
 * El `userId` va en el WHERE y no se chequea después: así un id ajeno no devuelve «no es
 * tuyo» —que confirmaría que existe— sino simplemente que no se encontró.
 */
router.delete('/conector/:id', verifyAccessToken, async (req, res) => {
    try {
        const models = modelos(req);
        const familia = Number(req.params.id);
        const [n] = await models.OauthRefreshToken.update(
            { revocadoAt: new Date() },
            { where: { familiaId: familia, userId: req.user.id, revocadoAt: null } }
        );
        if (!n) return await responseManager(404, 'No se encontró esa autorización', req, res, false);
        return await responseManager(200, { revocadas: n }, req, res, false);
    } catch (e) { return responseManager(500, e.message, req, res, true); }
});

export default router;
