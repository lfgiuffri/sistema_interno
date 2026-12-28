/**
 * Sistema Interno — Servidor de autorización OAuth 2.1 para el conector MCP.
 *
 * ## Qué problema resuelve
 *
 * El conector remoto se autenticaba con un token dentro de la URL, uno por persona. En un
 * plan Team de Claude eso no se sostiene: Anthropic documenta que un conector agregado a la
 * organización queda disponible para **todos** sus miembros **con la misma credencial**. La
 * URL de un administrador le daba a todo el equipo acceso de lectura a sueldos, fichas de
 * empleados, abonos y el ERP. El filtro de capabilities medía bien —un rol de Desarrollo ve
 * 29 de 80 herramientas y ninguna sensible—, pero nunca llegaba a aplicarse al rol correcto,
 * porque todos llegaban como la misma persona.
 *
 * Con OAuth cada quien autoriza con SU cuenta y el conector ve su rol. La propiedad que el
 * módulo siempre tuvo —«el MCP actúa como una persona»— vuelve a sostenerse.
 *
 * ## TERCERA superficie de autenticación del sistema
 *
 * Ya hay dos (la app y el portal de clientes) y ésta es la tercera, así que vale el mismo
 * cuidado que costó aprender con el portal. Dos cerrojos INDEPENDIENTES, cualquiera alcanza:
 *
 *   1. **`type: 'mcp_access'`** — `verifyAccessToken` corta con `decoded.type !== 'access'`,
 *      así que un token de acá no abre una sesión de la app.
 *   2. **El id en `sub`, NUNCA en `id`** — `verifyAccessToken` hace `findOne({ id: decoded.id })`.
 *      Si mañana alguien afloja el chequeo de `type`, `decoded.id` sigue siendo `undefined` y
 *      no resuelve ningún usuario. Es exactamente el cerrojo del portal y existe porque el
 *      primero puede relajarse sin que nadie note lo que destraba.
 *
 * ## Clientes PÚBLICOS y PKCE
 *
 * Claude y Claude Code no pueden guardar un secreto, así que se registran como clientes
 * públicos. Lo que protege el intercambio no es un secreto compartido sino **PKCE**: quien
 * pide la autorización guarda un verificador y solo él puede canjear el código. Se acepta
 * **únicamente S256** — `plain` deja el verificador a la vista de quien intercepte el pedido
 * y la spec lo permite solo por compatibilidad con clientes viejos, que acá no hay.
 */

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { Op } from 'sequelize';
import { jsonColumnaArray } from '../../kernel/index.js';

/** Vida del código de autorización. Corto a propósito: viaja por la barra del navegador. */
const CODIGO_SEGUNDOS = 60;
/** Vida del access token. Igual que el de la app: el rol se relee en cada pedido igual. */
const ACCESS_SEGUNDOS = 15 * 60;
/** Vida del refresh. Se rota en cada uso, así que es una ventana de inactividad. */
const REFRESH_DIAS = 30;

/** El único scope que concede algo. El alcance real lo decide el ROL, no el scope. */
export const SCOPE_MCP = 'mcp';
/** Scope estándar con el que el cliente pide un refresh token. */
export const SCOPE_OFFLINE = 'offline_access';

/** sha256 en hex: lo único que se guarda de cualquier credencial. */
export const hash = (valor) => crypto.createHash('sha256').update(String(valor)).digest('hex');

/** Error de OAuth con el `error` que manda el RFC (el cliente lo lee y actúa distinto). */
const oauthError = (status, error, descripcion) => {
    const e = new Error(descripcion || error);
    e.statusCode = status;
    e.oauthError = error;
    return e;
};

/**
 * Comparación de tiempo constante, para no filtrar por cuánto tardó en fallar.
 * @param {string} a - Uno.
 * @param {string} b - Otro.
 * @returns {boolean} true si son iguales.
 */
const igualSeguro = (a, b) => {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

// ─────────────────────────── Metadata de descubrimiento ───────────────────────────

/**
 * Metadata del RECURSO protegido (RFC 9728), que es por donde Claude empieza.
 *
 * ⚠️ `resource` tiene que ser **idéntica a la URL que la persona escribe** en el conector,
 * path incluido: Claude la compara y si no coincide abandona el flujo. Por eso sale de
 * `PUBLIC_API_URL` y no se arma a mano en dos lugares.
 * @param {string} base - URL pública de la API (sin barra final).
 * @returns {object} El documento de metadata.
 */
export const metadataRecurso = (base) => ({
    resource: `${base}/mcp`,
    authorization_servers: [base.replace(/\/api$/, '')],
    scopes_supported: [SCOPE_MCP, SCOPE_OFFLINE],
    bearer_methods_supported: ['header'],
    resource_documentation: `${base.replace(/\/api$/, '')}/configuracion`
});

/**
 * Metadata del servidor de AUTORIZACIÓN (RFC 8414).
 *
 * ⚠️ `scopes_supported` incluye `offline_access` a propósito: Anthropic documenta que Claude
 * pide ese scope **solo si figura acá**. Sin él no habría refresh token y la sesión se
 * cortaría a los 15 minutos, obligando a reautorizar todo el tiempo.
 *
 * ⚠️ `code_challenge_methods_supported` anuncia SOLO `S256`. Es lo que el cliente mira para
 * saber cómo armar el desafío, y declarar `plain` sería ofrecer el modo débil.
 *
 * ⚠️ **NO se anuncia `client_id_metadata_document_supported`, y es a propósito.** CIMD es un
 * camino alternativo al registro dinámico en el que el `client_id` es una URL que apunta a un
 * documento con la metadata del cliente, y el servidor la va a buscar en vez de registrarlo.
 * Anthropic documenta que Claude lo PREFIERE si el servidor lo anuncia — y acá no está
 * implementado. Anunciarlo igual fue un error que llegó a producción: Claude Code mandó
 * `client_id=https://claude.ai/oauth/claude-code-client-metadata`, nunca llamó a `/register`,
 * y la autorización moría con «el cliente no está registrado» sin ninguna forma de salir.
 * La regla: **no anunciar una capacidad que no se implementa**; lo que el cliente lee acá no
 * es una sugerencia, es lo que va a hacer. Sin esta clave cae en registro dinámico, que sí
 * está implementado y probado (M30.2).
 * @param {string} raiz - Origen público (sin `/api`).
 * @returns {object} El documento de metadata.
 */
export const metadataServidor = (raiz) => ({
    issuer: raiz,
    authorization_endpoint: `${raiz}/api/oauth/authorize`,
    token_endpoint: `${raiz}/api/oauth/token`,
    registration_endpoint: `${raiz}/api/oauth/register`,
    revocation_endpoint: `${raiz}/api/oauth/revoke`,
    scopes_supported: [SCOPE_MCP, SCOPE_OFFLINE],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post']
});

// ─────────────────────────── Registro dinámico (RFC 7591) ───────────────────────────

/**
 * ¿Es un redirect de loopback? (Claude Code escucha en un puerto efímero.)
 * @param {URL} u - URL ya parseada.
 * @returns {boolean} true si es localhost/127.0.0.1 por http.
 */
const esLoopback = (u) => u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');

/**
 * Valida un redirect declarado al registrarse.
 *
 * Se exige **HTTPS**, con la única excepción del loopback, que es como Claude Code recibe el
 * código en la máquina de la persona. Un `http://` hacia afuera entregaría el código en texto
 * plano a cualquiera que esté en el medio.
 * @param {string} uri - El redirect.
 * @returns {boolean} true si se acepta.
 */
const redirectValido = (uri) => {
    try {
        const u = new URL(uri);
        if (u.hash) return false; // un fragmento no llega al servidor y confunde el matcheo
        return u.protocol === 'https:' || esLoopback(u);
    } catch { return false; }
};

/**
 * Registra un cliente OAuth (lo hace Claude solo, la primera vez).
 * @param {object} models - Modelos de la app.
 * @param {object} metadata - Lo que manda el cliente (RFC 7591).
 * @returns {Promise<object>} La respuesta de registro, con el `client_id`.
 * @throws {Error} 400 si los redirects no sirven.
 */
export const registrarCliente = async (models, metadata) => {
    const uris = Array.isArray(metadata?.redirect_uris) ? metadata.redirect_uris : [];
    if (!uris.length) throw oauthError(400, 'invalid_redirect_uri', 'Hay que declarar al menos un redirect_uri.');
    if (!uris.every(redirectValido)) {
        throw oauthError(400, 'invalid_redirect_uri',
            'Los redirect_uri tienen que ser https, salvo loopback (http://localhost o 127.0.0.1).');
    }

    const metodo = metadata.token_endpoint_auth_method || 'none';
    const clientId = crypto.randomBytes(24).toString('hex');
    // Solo se emite secret si el cliente lo pidió. Claude y Claude Code son públicos y van
    // con `none`: su protección es PKCE, no un secreto que no pueden esconder.
    const secret = metodo === 'none' ? null : crypto.randomBytes(32).toString('hex');

    await models.OauthClient.create({
        clientId,
        clientSecretHash: secret ? hash(secret) : null,
        clientName: String(metadata.client_name || 'Cliente MCP').slice(0, 160),
        redirectUris: uris,
        tokenEndpointAuthMethod: metodo
    });

    return {
        client_id: clientId,
        ...(secret ? { client_secret: secret } : {}),
        client_name: String(metadata.client_name || 'Cliente MCP').slice(0, 160),
        redirect_uris: uris,
        token_endpoint_auth_method: metodo,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code']
    };
};

/**
 * Busca un cliente vigente.
 * @param {object} models - Modelos de la app.
 * @param {string} clientId - El id.
 * @returns {Promise<object>} El cliente.
 * @throws {Error} 401 si no existe o está revocado.
 */
export const buscarCliente = async (models, clientId) => {
    const cli = await models.OauthClient.findOne({ where: { clientId: String(clientId || ''), revocadoAt: null } });
    if (!cli) throw oauthError(401, 'invalid_client', 'El cliente no está registrado o fue revocado.');
    return cli;
};

/**
 * ¿El redirect pedido está entre los declarados?
 *
 * Comparación EXACTA, con una sola excepción: en loopback se **ignora el puerto**, porque
 * Claude Code escucha en uno efímero distinto cada vez y Anthropic pide aceptarlo en
 * cualquiera. Todo lo demás —esquema, host, path— tiene que coincidir.
 * @param {object} cliente - Fila de OauthClient.
 * @param {string} redirectUri - El pedido.
 * @returns {boolean} true si se acepta.
 */
export const redirectPermitido = (cliente, redirectUri) => {
    // ⚠️ `redirectUris` es una columna JSON y va SIEMPRE por `jsonColumnaArray`: en MariaDB
    // JSON es un alias de LONGTEXT, así que con el conector `mysql` (el de producción) llega
    // como TEXTO y un `Array.isArray(...)` la descarta entera. El efecto no es un error: la
    // lista blanca queda vacía y **no se puede autorizar ningún conector**, con un mensaje que
    // culpa al cliente («el redirect_uri no coincide»). Es el mismo bug mudo que ya mordió en
    // los webhooks y en los backup codes de MFA. El helper es idempotente: sirve igual con los
    // dos conectores.
    const declarados = jsonColumnaArray(cliente.redirectUris);
    if (declarados.includes(redirectUri)) return true;
    let pedido;
    try { pedido = new URL(redirectUri); } catch { return false; }
    if (!esLoopback(pedido)) return false;
    return declarados.some(d => {
        try {
            const u = new URL(d);
            return esLoopback(u) && u.hostname === pedido.hostname && u.pathname === pedido.pathname;
        } catch { return false; }
    });
};

// ─────────────────────────── Autorización ───────────────────────────

/**
 * Valida un pedido de autorización ANTES de mostrarle nada a la persona.
 *
 * El orden importa: todo lo que se valide acá se puede contestar con un error legible; una
 * vez que se redirige al cliente, el error se lo come él. Y un `redirect_uri` inválido NUNCA
 * se redirige —sería mandar el error (y a la persona) al lugar que el atacante eligió—: se
 * muestra en nuestra pantalla.
 * @param {object} models - Modelos de la app.
 * @param {object} q - Query del pedido.
 * @returns {Promise<object>} Datos normalizados del pedido.
 * @throws {Error} Con `redirigible: false` cuando el error no se le puede mandar al cliente.
 */
export const validarAutorizacion = async (models, q) => {
    const cliente = await buscarCliente(models, q.client_id).catch(() => null);
    if (!cliente) {
        const e = oauthError(400, 'invalid_client', 'El cliente no está registrado. Volvé a conectar el conector desde Claude.');
        e.redirigible = false;
        throw e;
    }
    const redirectUri = String(q.redirect_uri || '');
    if (!redirectPermitido(cliente, redirectUri)) {
        const e = oauthError(400, 'invalid_redirect_uri', 'El redirect_uri no coincide con el que registró el cliente.');
        e.redirigible = false;
        throw e;
    }
    // A partir de acá el error SÍ viaja al cliente, que es lo que el RFC pide.
    if (String(q.response_type) !== 'code') {
        throw oauthError(400, 'unsupported_response_type', 'Solo se admite response_type=code.');
    }
    if (!q.code_challenge) {
        throw oauthError(400, 'invalid_request', 'Falta code_challenge: PKCE es obligatorio.');
    }
    if (String(q.code_challenge_method || '') !== 'S256') {
        throw oauthError(400, 'invalid_request', 'Solo se admite code_challenge_method=S256.');
    }
    return {
        cliente,
        redirectUri,
        state: q.state ? String(q.state) : null,
        scope: String(q.scope || SCOPE_MCP),
        resource: q.resource ? String(q.resource) : null,
        codeChallenge: String(q.code_challenge)
    };
};

/**
 * Emite el código de autorización, ya con la persona identificada y habiendo aceptado.
 * @param {object} models - Modelos de la app.
 * @param {object} pedido - Lo que devolvió `validarAutorizacion`.
 * @param {number} userId - Quién autorizó.
 * @returns {Promise<string>} El código en claro (va una sola vez, al redirect).
 */
export const emitirCodigo = async (models, pedido, userId) => {
    const code = crypto.randomBytes(32).toString('hex');
    await models.OauthCode.create({
        codeHash: hash(code),
        clientId: pedido.cliente.clientId,
        userId,
        redirectUri: pedido.redirectUri,
        codeChallenge: pedido.codeChallenge,
        codeChallengeMethod: 'S256',
        scope: pedido.scope,
        resource: pedido.resource,
        expiresAt: new Date(Date.now() + CODIGO_SEGUNDOS * 1000)
    });
    return code;
};

// ─────────────────────────── Tokens ───────────────────────────

/**
 * Acuña el access token del conector.
 *
 * ⚠️ `type: 'mcp_access'` y el id en **`sub`**: los dos cerrojos que impiden que esto abra una
 * sesión de la app (ver el encabezado del archivo). No agregar nunca un campo `id` acá.
 * @param {object} user - Dueño.
 * @param {string} clientId - Cliente que lo pidió.
 * @param {string|null} resource - Audiencia (RFC 8707).
 * @param {string} scope - Scopes concedidos.
 * @returns {string} El JWT.
 */
const acunarAccess = (user, clientId, resource, scope) => jwt.sign(
    { sub: String(user.id), username: user.username, type: 'mcp_access', client_id: clientId, scope, ...(resource ? { aud: resource } : {}) },
    process.env.JWT_SECRET,
    { expiresIn: ACCESS_SEGUNDOS }
);

/**
 * Crea un refresh token nuevo, enlazado a su familia de rotación.
 * @param {object} models - Modelos de la app.
 * @param {object} datos - { clientId, userId, scope, resource, familiaId }.
 * @returns {Promise<{token: string, fila: object}>} El token en claro y su fila.
 */
const crearRefresh = async (models, datos) => {
    const token = crypto.randomBytes(32).toString('hex');
    const fila = await models.OauthRefreshToken.create({
        tokenHash: hash(token),
        clientId: datos.clientId,
        userId: datos.userId,
        scope: datos.scope,
        resource: datos.resource,
        familiaId: datos.familiaId ?? null,
        expiresAt: new Date(Date.now() + REFRESH_DIAS * 24 * 3600 * 1000)
    });
    // El primero de la cadena es su propia familia: así revocar es siempre una sola consulta.
    if (!fila.familiaId) await fila.update({ familiaId: fila.id });
    return { token, fila };
};

/**
 * Arma la respuesta del endpoint de token.
 * @param {object} models - Modelos de la app.
 * @param {object} user - Dueño.
 * @param {object} datos - { clientId, scope, resource, familiaId }.
 * @returns {Promise<object>} La respuesta OAuth.
 */
const responderTokens = async (models, user, datos) => {
    const access = acunarAccess(user, datos.clientId, datos.resource, datos.scope);
    const salida = {
        access_token: access,
        token_type: 'Bearer',
        expires_in: ACCESS_SEGUNDOS,
        scope: datos.scope
    };
    // El refresh solo si lo pidieron: sin `offline_access` la sesión dura lo que el access.
    if (String(datos.scope || '').split(/\s+/).includes(SCOPE_OFFLINE)) {
        const { token } = await crearRefresh(models, { ...datos, userId: user.id });
        salida.refresh_token = token;
    }
    return salida;
};

/**
 * Autentica al cliente en el endpoint de token.
 * @param {object} models - Modelos de la app.
 * @param {object} body - Cuerpo form-encoded.
 * @returns {Promise<object>} El cliente.
 * @throws {Error} 401 si el secret no corresponde.
 */
const autenticarCliente = async (models, body) => {
    const cliente = await buscarCliente(models, body.client_id);
    if (cliente.clientSecretHash) {
        if (!body.client_secret || !igualSeguro(hash(body.client_secret), cliente.clientSecretHash)) {
            throw oauthError(401, 'invalid_client', 'client_secret inválido.');
        }
    }
    return cliente;
};

/**
 * Canjea un código de autorización por tokens, verificando PKCE.
 * @param {object} models - Modelos de la app.
 * @param {object} body - Cuerpo form-encoded.
 * @returns {Promise<object>} La respuesta OAuth.
 * @throws {Error} Si el código no sirve o el verificador no corresponde.
 */
export const canjearCodigo = async (models, body) => {
    const cliente = await autenticarCliente(models, body);
    if (!body.code_verifier) throw oauthError(400, 'invalid_request', 'Falta code_verifier.');

    const fila = await models.OauthCode.findOne({ where: { codeHash: hash(body.code) } });
    if (!fila) throw oauthError(400, 'invalid_grant', 'El código no existe o ya venció.');

    // ⚠️ Un código REUSADO no es lo mismo que uno inexistente: significa que alguien más lo
    // tuvo. La spec manda invalidar lo que se emitió con él, así que se corta la familia.
    if (fila.usadoAt) {
        await models.OauthRefreshToken.update(
            { revocadoAt: new Date() },
            { where: { userId: fila.userId, clientId: fila.clientId, revocadoAt: null } }
        );
        throw oauthError(400, 'invalid_grant', 'El código ya fue usado. Por seguridad se revocaron los accesos de ese cliente.');
    }
    if (new Date(fila.expiresAt).getTime() < Date.now()) throw oauthError(400, 'invalid_grant', 'El código venció.');
    if (fila.clientId !== cliente.clientId) throw oauthError(400, 'invalid_grant', 'El código es de otro cliente.');
    if (fila.redirectUri !== String(body.redirect_uri || '')) {
        throw oauthError(400, 'invalid_grant', 'El redirect_uri no coincide con el de la autorización.');
    }

    // PKCE: S256(verificador) tiene que dar el desafío que se guardó.
    const calculado = crypto.createHash('sha256').update(String(body.code_verifier)).digest('base64url');
    if (!igualSeguro(calculado, fila.codeChallenge)) {
        throw oauthError(400, 'invalid_grant', 'El code_verifier no corresponde al code_challenge.');
    }

    await fila.update({ usadoAt: new Date() });

    const user = await models.User.findOne({ where: { id: fila.userId, active: true } });
    if (!user) throw oauthError(400, 'invalid_grant', 'El usuario ya no está activo.');

    await cliente.update({ ultimoUsoAt: new Date() }).catch(() => null);
    return responderTokens(models, user, {
        clientId: cliente.clientId, scope: fila.scope, resource: fila.resource, familiaId: null
    });
};

/**
 * Rota un refresh token.
 *
 * ⚠️ El REUSO de un refresh ya rotado se trata como robo y revoca la familia entera: con dos
 * copias dando vueltas no hay forma de saber cuál es la legítima, y sin esto el ladrón y el
 * dueño se turnarían rotando para siempre sin que nadie lo note.
 * @param {object} models - Modelos de la app.
 * @param {object} body - Cuerpo form-encoded.
 * @returns {Promise<object>} La respuesta OAuth.
 * @throws {Error} 400 `invalid_grant` ante cualquier problema (es lo que Claude espera).
 */
export const rotarRefresh = async (models, body) => {
    const cliente = await autenticarCliente(models, body);
    const fila = await models.OauthRefreshToken.findOne({ where: { tokenHash: hash(body.refresh_token) } });
    if (!fila) throw oauthError(400, 'invalid_grant', 'El refresh token no existe.');

    if (fila.usadoAt || fila.revocadoAt) {
        await models.OauthRefreshToken.update(
            { revocadoAt: new Date() },
            { where: { familiaId: fila.familiaId ?? fila.id, revocadoAt: null } }
        );
        throw oauthError(400, 'invalid_grant',
            'Ese refresh token ya se había usado. Por seguridad se revocó la sesión entera; volvé a conectar el conector.');
    }
    if (new Date(fila.expiresAt).getTime() < Date.now()) throw oauthError(400, 'invalid_grant', 'El refresh token venció.');
    if (fila.clientId !== cliente.clientId) throw oauthError(400, 'invalid_grant', 'El refresh token es de otro cliente.');

    const user = await models.User.findOne({ where: { id: fila.userId, active: true } });
    if (!user) throw oauthError(400, 'invalid_grant', 'El usuario ya no está activo.');

    const familiaId = fila.familiaId ?? fila.id;
    const { token, fila: nueva } = await crearRefresh(models, {
        clientId: fila.clientId, userId: fila.userId, scope: fila.scope, resource: fila.resource, familiaId
    });
    await fila.update({ usadoAt: new Date(), reemplazadoPor: nueva.id });

    const access = acunarAccess(user, fila.clientId, fila.resource, fila.scope);
    return {
        access_token: access,
        token_type: 'Bearer',
        expires_in: ACCESS_SEGUNDOS,
        scope: fila.scope,
        refresh_token: token
    };
};

/**
 * Revoca un refresh token (RFC 7009). Siempre contesta 200, incluso si no existía.
 * @param {object} models - Modelos de la app.
 * @param {string} token - El token a revocar.
 * @returns {Promise<void>}
 */
export const revocar = async (models, token) => {
    const fila = await models.OauthRefreshToken.findOne({ where: { tokenHash: hash(token) } });
    if (!fila) return;
    await models.OauthRefreshToken.update(
        { revocadoAt: new Date() },
        { where: { familiaId: fila.familiaId ?? fila.id, revocadoAt: null } }
    );
};

/**
 * Verifica un access token del conector y resuelve a quién pertenece.
 *
 * ⚠️ Valida la AUDIENCIA (RFC 8707): un token emitido para otro recurso no entra acá aunque
 * lo haya firmado este mismo servidor. Sin eso, un servidor MCP vecino al que la persona
 * también autorizó podría reusar su token contra el Sistema Interno.
 * @param {object} models - Modelos de la app.
 * @param {string} token - El Bearer.
 * @param {string} recursoEsperado - La URL de este recurso.
 * @returns {Promise<{user: object, scope: string}|null>} El dueño, o null.
 */
export const verificarAccess = async (models, token, recursoEsperado) => {
    let payload;
    try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch { return null; }
    if (payload.type !== 'mcp_access') return null;
    if (payload.aud && payload.aud !== recursoEsperado) return null;

    // El usuario se relee SIEMPRE: una baja o un cambio de rol vale en el acto, no cuando
    // venza el token. Misma garantía que `verifyAccessToken`.
    const user = await models.User.findOne({ where: { id: Number(payload.sub), active: true } });
    if (!user) return null;
    return { user, scope: payload.scope || SCOPE_MCP };
};

/**
 * Limpia códigos vencidos y refresh caducados. Lo llama el scheduler.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<{codigos: number, refresh: number}>} Cuánto se borró.
 */
export const limpiarVencidos = async (models) => {
    const ahora = new Date();
    const codigos = await models.OauthCode.destroy({ where: { expiresAt: { [Op.lt]: ahora } } });
    // Los refresh vencidos se conservan 30 días más: son la evidencia con la que se detecta
    // un reuso tardío, y sin la fila el reuso se vería como «no existe».
    const corte = new Date(ahora.getTime() - REFRESH_DIAS * 24 * 3600 * 1000);
    const refresh = await models.OauthRefreshToken.destroy({ where: { expiresAt: { [Op.lt]: corte } } });
    return { codigos, refresh };
};
