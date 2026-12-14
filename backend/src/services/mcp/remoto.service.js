/**
 * Sistema Interno — MCP REMOTO, de solo lectura.
 *
 * ## Por qué existe, si el MCP es por stdio a propósito
 *
 * El MCP corre en la máquina de cada persona y eso es una decisión, no una limitación: no
 * agrega superficie pública y las credenciales no salen de ahí. **Claude Duet corre en la
 * nube**, así que no puede alcanzar un proceso local: la única forma de que vea estas
 * herramientas es un endpoint HTTP. Esto es esa excepción, y está acotada a propósito.
 *
 * ## SOLO LECTURA, y garantizado por TRES puertas independientes
 *
 * No alcanza con filtrar por la etiqueta `escribe` del catálogo: ese catálogo es data escrita
 * a mano, y una entrada mal marcada publicaría una herramienta que borra. Entonces:
 *
 *  1. **El filtro del catálogo**: se descartan `escribe` y `peligrosa`.
 *  2. **El verbo**: `ejecutar()` solo arma pedidos **GET**. Una entrada mal marcada como de
 *     lectura pero con `metodo: 'DELETE'` no tiene por dónde salir.
 *  3. **El backend**: la llamada pasa por `requireCapability` como cualquier otra, con el rol
 *     del dueño del token.
 *
 * Es el mismo criterio que la puerta de escritura de Xubio: lo que impide un accidente es que
 * no haya camino, no que esté documentado que no lo hay.
 *
 * ## El catálogo NO se duplica
 *
 * Se importa del paquete `mcp/`, que es su única fuente — la misma que audita
 * `npm run auditar`. Con una copia acá, agregar una herramienta allá dejaría este endpoint
 * desactualizado en silencio, que es exactamente el problema que el auditor existe para
 * evitar. El paquete se ubica con `ubicarPaquete()`, igual que para servir el `.tgz`.
 */

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { pathToFileURL } from 'url';
import { getRoleCapabilities } from '../../kernel/index.js';
import { ubicarPaquete } from './paquete.service.js';

/** Timeout de la llamada interna a la propia API. */
const TIMEOUT_MS = Number(process.env.MCP_REMOTO_TIMEOUT_MS || 30_000);

/** Catálogo y helpers de permisos, cargados una vez. */
let modulos = null;

/**
 * Carga el catálogo y el filtro de permisos del paquete `mcp/`.
 *
 * Import DINÁMICO y por ruta absoluta: en producción el backend corre compilado desde
 * `build/` y el paquete `mcp/` no entra en esa compilación, así que no se puede importar por
 * una ruta relativa fija. `ubicarPaquete()` ya resuelve ese problema para el `.tgz`.
 *
 * ⚠️ Se importan SOLO `catalogo/` y `permisos.js`, que son data y lógica pura. `config.js` del
 * paquete carga su propio `.env` y sale con `process.exit` si Node es viejo: importarlo desde
 * el backend sería meterle a este proceso la configuración de otro.
 * @returns {Promise<{catalogo: object[], puedeUsar: Function}>} El catálogo y el filtro.
 * @throws {Error} 503 si el paquete no está junto al backend.
 */
const cargar = async () => {
    if (modulos) return modulos;
    const dir = ubicarPaquete();
    if (!dir) {
        const e = new Error('El paquete `mcp/` no está disponible en este servidor, así que el '
            + 'conector remoto no puede publicar herramientas. Desplegá el repo completo, no solo `backend/`.');
        e.statusCode = 503;
        throw e;
    }
    const [cat, permisos] = await Promise.all([
        import(pathToFileURL(`${dir}/src/catalogo/index.js`).href),
        import(pathToFileURL(`${dir}/src/permisos.js`).href)
    ]);
    modulos = { catalogo: cat.default, puedeUsar: permisos.puedeUsar };
    return modulos;
};

/** sha256 del token, que es lo único que se guarda. */
export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

/**
 * Acuña un access token efímero para que el conector llame a su propia API como el dueño.
 *
 * ⚠️ Dura **60 segundos** y no los 15 minutos de una sesión normal: se usa para UNA llamada
 * que ocurre en el mismo instante y nunca sale de este proceso. Un token de sesión completo
 * acá no agregaría nada y ampliaría la ventana si alguna vez se filtrara por un log.
 * @param {object} user - Dueño del token del conector.
 * @returns {string} JWT de acceso, válido por un minuto.
 */
const tokenInterno = (user) => jwt.sign(
    { id: user.id, username: user.username, type: 'access' },
    process.env.JWT_SECRET,
    { expiresIn: '60s' }
);

/**
 * ¿Esta entrada del catálogo se publica en el conector remoto?
 *
 * La primera de las tres puertas. Se excluye todo lo que escribe y todo lo peligroso, y
 * también `soloContexto` (herramientas que el servidor local resuelve por su cuenta y acá no
 * tendrían de dónde salir).
 * @param {object} h - Entrada del catálogo.
 * @returns {boolean} true si es de lectura y se puede publicar.
 */
export const esDeLectura = (h) => !h.escribe && !h.peligrosa && !h.soloContexto && (h.metodo || 'GET') === 'GET';

/**
 * Las herramientas que ve una persona en el conector remoto.
 * @param {string[]} capabilities - Capabilities del rol del dueño del token.
 * @returns {Promise<object[]>} Herramientas en formato MCP.
 */
export const herramientasPara = async (capabilities) => {
    const { catalogo, puedeUsar } = await cargar();
    return catalogo
        .filter(esDeLectura)
        .filter(h => puedeUsar(capabilities, h))
        .map(h => ({
            name: h.nombre,
            description: h.descripcion,
            inputSchema: {
                type: 'object',
                properties: h.entrada || {},
                ...(h.requeridos?.length ? { required: h.requeridos } : {}),
                // Un argumento mal escrito viajaría como query string y el backend lo
                // descartaría: la herramienta «funcionaría» devolviendo el listado entero sin
                // filtrar, que es peor que fallar.
                additionalProperties: false
            },
            annotations: { readOnlyHint: true, destructiveHint: false }
        }));
};

/**
 * Resuelve una herramienta por nombre, ya filtrada por lectura y por permisos.
 * @param {string} nombre - Nombre de la herramienta.
 * @param {string[]} capabilities - Capabilities del dueño del token.
 * @returns {Promise<object>} La entrada del catálogo.
 * @throws {Error} Si no existe, no es de lectura, o el rol no la alcanza.
 */
const resolver = async (nombre, capabilities) => {
    const { catalogo, puedeUsar } = await cargar();
    const h = catalogo.find(x => x.nombre === nombre);
    if (!h) throw new Error(`No existe la herramienta «${nombre}».`);
    if (!esDeLectura(h)) {
        throw new Error(`«${nombre}» modifica datos y este conector es de SOLO LECTURA. `
            + 'Para operar sobre el sistema, usá el MCP local (ver docs/mcp.md).');
    }
    if (!puedeUsar(capabilities, h)) {
        throw new Error(`Tu rol no tiene permiso para «${nombre}». Los permisos se piden desde `
            + 'Administración → Roles del Sistema Interno.');
    }
    return h;
};

/**
 * Ejecuta una herramienta de lectura contra la propia API.
 *
 * ⚠️ Pasa por la API y no por los services directamente **a propósito**: así la llamada
 * atraviesa `requireCapability`, los validators y el envelope igual que cualquier otra, con
 * el token del dueño. Saltear eso sería reimplementar la autorización en un segundo lugar.
 * @param {string} nombre - Herramienta.
 * @param {object} argumentos - Argumentos ya validados por el esquema.
 * @param {string[]} capabilities - Capabilities del dueño.
 * @param {object} user - Dueño del token del conector.
 * @param {string} base - URL base de la API.
 * @returns {Promise<any>} El `data` de la respuesta.
 */
export const ejecutar = async (nombre, argumentos, capabilities, user, base) => {
    const h = await resolver(nombre, capabilities);

    // Los `{marcadores}` del path salen de los argumentos; el resto va como query string.
    let path = h.path;
    const query = { ...(argumentos || {}) };
    for (const clave of Object.keys(query)) {
        const marcador = `{${clave}}`;
        if (path.includes(marcador)) {
            path = path.replace(marcador, encodeURIComponent(String(query[clave])));
            delete query[clave];
        }
    }
    if (path.includes('{')) throw new Error(`Falta un argumento obligatorio para «${nombre}».`);

    const url = new URL(`${base}${path}`);
    for (const [k, v] of Object.entries(query)) {
        // Un filtro vacío NO es un filtro: `?estado=` hace que el validator lo vea presente y
        // conteste 422 con un mensaje que desde un chat no se puede accionar.
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }

    const res = await fetch(url, {
        // Literal y no `h.metodo`: la segunda puerta. Una entrada mal marcada como de lectura
        // pero con otro verbo no tiene por dónde salir.
        method: 'GET',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: 'application/json', 'x-access-token': tokenInterno(user) }
    });

    const cuerpo = await res.json().catch(() => null);
    if (!res.ok || cuerpo?.success === false) {
        const detalle = cuerpo?.message || `HTTP ${res.status}`;
        throw new Error(typeof detalle === 'string' ? detalle : JSON.stringify(detalle));
    }
    return { data: cuerpo?.data ?? null, ...(cuerpo?.meta ? { meta: cuerpo.meta } : {}) };
};

/**
 * Valida un token de conector y devuelve a quién pertenece, con sus permisos.
 *
 * Registra el uso: «¿esto todavía se usa?» es la pregunta que uno se hace justo antes de
 * revocar un conector viejo, y sin este dato no tiene respuesta.
 * @param {object} models - Modelos de la app.
 * @param {string} token - Token en claro, tal como vino en la URL.
 * @returns {Promise<{user: object, capabilities: string[]}|null>} El dueño, o null.
 */
export const dueñoDelToken = async (models, token) => {
    if (!token || !/^[0-9a-f]{64}$/.test(String(token))) return null;
    const fila = await models.McpToken.findOne({ where: { tokenHash: hashToken(token), revocadoAt: null } });
    if (!fila) return null;

    // ⚠️ El usuario se relee en CADA pedido, igual que hace `verifyAccessToken`: una baja o un
    // cambio de rol tiene que valer de inmediato, no cuando al conector se le ocurra reconectar.
    const user = await models.User.findOne({ where: { id: fila.userId, active: true } });
    if (!user) return null;

    const capabilities = await getRoleCapabilities(models, 'default', user.roleId);
    // Sin `await`: que la marca de uso falle no puede tumbar el pedido.
    fila.update({ ultimoUsoAt: new Date() }).catch(() => null);
    return { user, capabilities, tokenId: fila.id };
};
