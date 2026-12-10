/**
 * Módulo `xubio` — Cliente HTTP de la API de Xubio (OAuth2 client_credentials).
 *
 * ⚠️ **Xubio no tiene ambiente de pruebas.** Su propia documentación avisa que «los cambios
 * impactarán sobre la empresa del token, o sea que si eliminas un Cliente, ese cliente se
 * eliminará realmente». Por eso la escritura está encerrada en UNA función —`escribir()`— que
 * acepta solo POST y solo contra una lista blanca de paths; todo el resto del módulo pasa por
 * `llamar()`, que rechaza por guard cualquier verbo que no sea GET. La separación no es
 * estilística: lo que impide un accidente es que no haya camino.
 *
 * Autenticación (verificada contra el spec `https://xubio.com/API/1.1/swagger.json`):
 *   POST {base}/TokenEndpoint  con Basic client-id:secret  y  grant_type=client_credentials
 *   → { access_token, token_type: "Bearer", expires_in: "3600" }   ⚠️ expires_in viene STRING
 *   Después: Authorization: Bearer <token> en cada pedido.
 *
 * ⚠️ El token vencido NO se reporta con un 401: la doc muestra que la respuesta es un cuerpo
 * `{"error":"invalid_token","error_description":"token died"}`. Por eso se revisa el CUERPO y
 * no solo el status — mirar el status alcanzaría para no enterarse nunca.
 */

import { vaultGet } from '../../../kernel/index.js';

/** Nombres con los que viven las credenciales en el vault (cifradas AES-256-GCM). */
export const SECRETO_CLIENT_ID = 'xubio_client_id';
export const SECRETO_SECRET_ID = 'xubio_secret_id';

/** Base de la API. Configurable solo por si Xubio publica otra versión. */
const BASE = (process.env.XUBIO_API_URL || 'https://xubio.com/API/1.1').replace(/\/+$/, '');

/** Timeout de cada llamada. Xubio no documenta su latencia; 30 s es holgado. */
const TIMEOUT_MS = Number(process.env.XUBIO_TIMEOUT_MS || 30_000);

/** Margen con el que se renueva el token antes de que venza (ms). */
const MARGEN_MS = 60_000;

/** Token en memoria: { valor, venceAt }. Se pierde al reiniciar, que está bien. */
let token = null;

/** Error de la integración con el código HTTP a mano. */
export class ErrorXubio extends Error {
    /**
     * @param {number} codigo - Código HTTP (0 si no hubo respuesta).
     * @param {string} mensaje - Qué pasó.
     * @param {any} [detalle] - Cuerpo de la respuesta, si sirve.
     */
    constructor(codigo, mensaje, detalle = null) {
        super(mensaje);
        this.name = 'ErrorXubio';
        this.statusCode = codigo >= 400 && codigo < 600 ? codigo : 502;
        this.codigoXubio = codigo;
        this.detalle = detalle;
    }
}

/**
 * Lee las credenciales del vault.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<{clientId: string, secretId: string}>} Credenciales.
 * @throws {ErrorXubio} 412 si no están cargadas.
 */
const credenciales = async (models) => {
    const [clientId, secretId] = await Promise.all([
        vaultGet(models, SECRETO_CLIENT_ID),
        vaultGet(models, SECRETO_SECRET_ID)
    ]);
    if (!clientId || !secretId) {
        throw new ErrorXubio(412, 'Faltan las credenciales de Xubio. Cargalas en Configuración → Xubio '
            + '(se generan en Xubio, en «API de Xubio»).');
    }
    return { clientId, secretId };
};

/**
 * ¿El cuerpo de la respuesta dice que el token murió?
 * @param {any} cuerpo - Cuerpo ya parseado.
 * @returns {boolean} true si hay que renovar.
 */
const tokenMurio = (cuerpo) => cuerpo?.error === 'invalid_token';

/**
 * Pide un access token nuevo.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<string>} El token.
 * @throws {ErrorXubio} Si Xubio rechaza las credenciales.
 */
const pedirToken = async (models) => {
    const { clientId, secretId } = await credenciales(models);
    const basico = Buffer.from(`${clientId}:${secretId}`).toString('base64');

    let res;
    try {
        res = await fetch(`${BASE}/TokenEndpoint`, {
            method: 'POST',
            signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${basico}` },
            body: 'grant_type=client_credentials'
        });
    } catch (e) {
        throw new ErrorXubio(0, `No se pudo contactar a Xubio (${BASE}): ${e.name === 'TimeoutError' ? 'sin respuesta' : e.message}`);
    }

    const cuerpo = await res.json().catch(() => null);
    if (!res.ok || !cuerpo?.access_token) {
        // El mensaje NUNCA incluye las credenciales: este error termina en un log y en la
        // pantalla de alguien.
        throw new ErrorXubio(res.status, 'Xubio rechazó las credenciales. Revisá el Client ID y el Secret ID.',
            cuerpo?.error_description || cuerpo?.error || null);
    }

    // `expires_in` llega como STRING ("3600"): sin el Number() la suma concatena y el token
    // "vence" dentro de 50 mil años, o sea nunca se renueva.
    const duracion = Number(cuerpo.expires_in) || 3600;
    token = { valor: cuerpo.access_token, venceAt: Date.now() + duracion * 1000 };
    return token.valor;
};

/**
 * Devuelve un token válido, renovándolo si hace falta.
 * @param {object} models - Modelos de la app.
 * @param {boolean} [forzar] - Ignorar el cacheado.
 * @returns {Promise<string>} Token.
 */
export const obtenerToken = async (models, forzar = false) => {
    if (!forzar && token && Date.now() < token.venceAt - MARGEN_MS) return token.valor;
    return pedirToken(models);
};

/** Paths a los que se permite ESCRIBIR. Lista cerrada: ver `escribir()`. */
const PATHS_ESCRITURA = new Set([
    // Crear la factura. CUÁL de los dos depende del modo de numeración del punto de venta
    // (ver `puntoVenta.service.js`): automático → /facturar · manual → /comprobanteVentaBean.
    '/facturar',
    '/comprobanteVentaBean',
    // Pedirle el CAE a ARCA. Es un segundo paso y no un detalle: lo que crea el endpoint de
    // arriba es un comprobante SIN validez fiscal hasta que esto responde.
    '/solicitarCAE'
]);

/**
 * Qué contar de un error de Xubio.
 *
 * ⚠️ **El status HTTP de Xubio miente, y su envelope de error tiene nombres propios.** Medido
 * contra `GET /vendedorBean`, que responde **401** con este cuerpo:
 *
 * ```
 * { "error": "No se pudo completar la operación. - FunctionalException",
 *   "description": "El nombre o apellido no fue encontrado.",
 *   "codeResponse": "400", "stackTrace": [ … ] }
 * ```
 *
 * O sea: el 401 no es un problema de autenticación —el mismo token anda en todo lo demás— sino
 * un error FUNCIONAL, y Xubio lo dice en `codeResponse`. El motivo real vive en
 * **`description`**, que no es ninguna de las claves habituales (`message` viene en null).
 *
 * ⚠️ Y el `stackTrace` se TIRA. No es prolijidad: en la serialización de Java los frames van
 * ANTES que `message`, así que recortar por largo se come justo lo único que explica el fallo
 * —y son 2 KB de `org.glassfish.jersey…` que no dicen nada de nuestro payload. Se conserva el
 * PRIMER frame, que sí sirve: dice en qué método de Xubio explotó.
 * @param {any} cuerpo - Cuerpo ya parseado.
 * @returns {any} Lo que convenga mostrar, o null si no vino nada.
 */
const detalleDeError = (cuerpo) => {
    if (cuerpo == null) return null;

    const frame = Array.isArray(cuerpo.stackTrace) ? cuerpo.stackTrace[0] : null;
    const donde = frame ? `en ${frame.className}.${frame.methodName}:${frame.lineNumber}` : null;

    // `description` primero: es donde Xubio pone el motivo en castellano. Lo que sigue son las
    // formas de otros errores suyos (OAuth, y el texto crudo cuando ni siquiera es JSON).
    const motivo = cuerpo.description || cuerpo.error_description || cuerpo.message
        || cuerpo.localizedMessage || cuerpo.error || cuerpo._crudo;

    if (motivo) {
        const extra = [
            cuerpo.description && cuerpo.error && cuerpo.error !== cuerpo.description ? cuerpo.error : null,
            cuerpo.codeResponse ? `codeResponse ${cuerpo.codeResponse}` : null,
            donde
        ].filter(Boolean);
        return [String(motivo), ...extra].join(' · ').slice(0, 2000);
    }

    // Sin motivo reconocible: el cuerpo entero menos el ruido, para no perder nada.
    const resto = Object.fromEntries(Object.entries(cuerpo)
        .filter(([k]) => !['stackTrace', 'suppressed'].includes(k)));
    try { return [JSON.stringify(resto), donde].filter(Boolean).join(' · ').slice(0, 2000); } catch { return String(cuerpo).slice(0, 2000); }
};

/**
 * Hace el pedido HTTP con el token puesto, renovándolo una vez si murió.
 *
 * Interna a propósito: la única forma de llegar acá es por `llamar()` (GET) o por `escribir()`
 * (POST contra la lista blanca). No se exporta porque entonces cualquiera podría armarse un
 * PUT o un DELETE contra la empresa real.
 * @param {object} models - Modelos de la app.
 * @param {object} opciones - `{ path, query, metodo, cuerpo }`.
 * @returns {Promise<any>} Cuerpo ya parseado.
 * @throws {ErrorXubio} Ante cualquier respuesta que no sirva.
 */
const ejecutar = async (models, { path, query = null, metodo = 'GET', cuerpo = null }) => {
    const url = new URL(`${BASE}${path}`);
    for (const [k, v] of Object.entries(query || {})) {
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }

    /**
     * Hace el pedido con un token dado.
     * @param {string} bearer - Access token.
     * @returns {Promise<{res: Response, cuerpo: any}>} Respuesta y cuerpo.
     */
    const pedir = async (bearer) => {
        let res;
        try {
            res = await fetch(url, {
                method: metodo,
                signal: AbortSignal.timeout(TIMEOUT_MS),
                headers: {
                    Accept: 'application/json',
                    Authorization: `Bearer ${bearer}`,
                    ...(cuerpo ? { 'Content-Type': 'application/json' } : {})
                },
                ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {})
            });
        } catch (e) {
            throw new ErrorXubio(0, `No se pudo contactar a Xubio: ${e.name === 'TimeoutError' ? `sin respuesta en ${TIMEOUT_MS / 1000}s` : e.message}`);
        }
        const texto = await res.text();
        let parsed = null;
        try { parsed = texto ? JSON.parse(texto) : null; } catch { parsed = { _crudo: texto.slice(0, 300) }; }
        return { res, cuerpo: parsed };
    };

    let { res, cuerpo: respuesta } = await pedir(await obtenerToken(models));

    // ⚠️ El reintento por token vencido SOLO vale para GET. En una escritura no se sabe si el
    // primer intento llegó a crear algo —puede haber muerto el token DESPUÉS de que Xubio
    // procesara el pedido— y reintentar sería emitir el comprobante dos veces. Ante la duda,
    // se falla y que lo mire una persona.
    if (tokenMurio(respuesta) && metodo === 'GET') {
        ({ res, cuerpo: respuesta } = await pedir(await obtenerToken(models, true)));
    }

    if (tokenMurio(respuesta)) {
        throw new ErrorXubio(401, metodo === 'GET'
            ? 'Xubio invalida el token apenas emitido. Revisá las credenciales.'
            : 'El token de Xubio venció justo durante la escritura. NO se reintentó automáticamente: '
              + 'revisá en Xubio si el comprobante se creó antes de volver a emitir.');
    }
    if (!res.ok) {
        // ⚠️ El status HTTP de Xubio miente: un error funcional suyo sale con **401** y el
        // código que de verdad quiso mandar viene en el cuerpo, en `codeResponse` (medido
        // contra `/vendedorBean`: HTTP 401, `codeResponse: "400"`). Se usa el del cuerpo para
        // no hacer pasar por «problema de credenciales» algo que es un dato mal mandado.
        const real = Number(respuesta?.codeResponse) || res.status;
        const dice = real === res.status ? `${res.status}` : `${res.status} (en realidad ${real})`;
        throw new ErrorXubio(real, `Xubio respondió ${dice} en ${path}`, detalleDeError(respuesta));
    }
    return respuesta;
};

/**
 * Lee de la API de Xubio. **Solo GET**, por guard y no por convención.
 * @param {object} models - Modelos de la app.
 * @param {object} opciones - Parámetros.
 * @param {string} opciones.path - Path relativo a la base (ej. `/v2/clienteBean`).
 * @param {object} [opciones.query] - Query string.
 * @param {string} [opciones.metodo] - Verbo HTTP. Acá solo se acepta GET.
 * @returns {Promise<any>} Cuerpo ya parseado.
 * @throws {ErrorXubio} Ante cualquier respuesta que no sirva.
 */
export const llamar = async (models, { path, query = null, metodo = 'GET' }) => {
    if (metodo !== 'GET') {
        // Guard explícito y no un comentario: toda la integración menos la emisión es de solo
        // lectura, y lo que impide un accidente es que no haya camino, no que esté documentado
        // que no lo hay. Escribir tiene su propia puerta, angosta: `escribir()`.
        throw new ErrorXubio(501, `${metodo} no está habilitado en las lecturas de Xubio. `
            + 'Lo único que escribe es la emisión de comprobantes.');
    }
    return ejecutar(models, { path, query, metodo: 'GET' });
};

/**
 * Escribe en Xubio. **Esto impacta sobre la empresa REAL: Xubio no tiene ambiente de pruebas.**
 *
 * Es la única puerta de escritura de toda la integración y es angosta a propósito:
 *  - solo **POST** — un PUT o un DELETE modifican o borran algo que ya existe, y nada en este
 *    sistema tiene por qué hacer eso;
 *  - solo contra los paths de `PATHS_ESCRITURA`, para que un bug que componga mal una ruta no
 *    pueda terminar escribiendo en otro recurso;
 *  - sin reintento automático (ver `ejecutar`).
 *
 * El llamador es responsable de haber reservado la protección contra duplicados ANTES: ver
 * `emision.service.js`, que crea la fila con `externalId` UNIQUE antes de llegar acá.
 * @param {object} models - Modelos de la app.
 * @param {object} opciones - Parámetros.
 * @param {string} opciones.path - Path de la lista blanca.
 * @param {object} opciones.cuerpo - El objeto a crear.
 * @returns {Promise<any>} Lo que devolvió Xubio (el objeto creado).
 * @throws {ErrorXubio} Si el path no está habilitado o Xubio rechaza el pedido.
 */
export const escribir = async (models, { path, cuerpo }) => {
    if (!PATHS_ESCRITURA.has(path)) {
        throw new ErrorXubio(501, `Escribir en ${path} no está habilitado. `
            + `Lo único que esta integración crea en Xubio es: ${[...PATHS_ESCRITURA].join(', ')}.`);
    }
    if (!cuerpo || typeof cuerpo !== 'object') {
        throw new ErrorXubio(400, 'No se puede escribir en Xubio sin un cuerpo.');
    }
    return ejecutar(models, { path, metodo: 'POST', cuerpo });
};

/**
 * Olvida el token cacheado. Se llama al cambiar las credenciales: si no, el token viejo
 * seguiría andando y nadie se enteraría de que las nuevas están mal hasta la hora siguiente.
 * @returns {void}
 */
export const olvidarToken = () => { token = null; };

/** La base contra la que se trabaja (para mostrarla en el diagnóstico). */
export const baseApi = () => BASE;
