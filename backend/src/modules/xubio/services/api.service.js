/**
 * Módulo `xubio` — Cliente HTTP de la API de Xubio (OAuth2 client_credentials).
 *
 * FASE 0 de la integración con el ERP: por ahora SOLO LECTURA. No existe todavía ninguna
 * función que cree o modifique nada en Xubio, y es a propósito — la documentación de Xubio
 * avisa que **no hay ambiente de pruebas**: «los cambios impactarán sobre la empresa del
 * token, o sea que si eliminas un Cliente, ese cliente se eliminará realmente». Mientras el
 * mapeo de clientes, servicios, puntos de venta y centros de costo no esté resuelto, lo único
 * sensato es mirar.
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

/**
 * Llama a la API de Xubio con el token puesto, renovándolo una vez si murió.
 * @param {object} models - Modelos de la app.
 * @param {object} opciones - Parámetros.
 * @param {string} opciones.path - Path relativo a la base (ej. `/v2/clienteBean`).
 * @param {object} [opciones.query] - Query string.
 * @param {string} [opciones.metodo] - Verbo HTTP. Fase 0: solo GET.
 * @returns {Promise<any>} Cuerpo ya parseado.
 * @throws {ErrorXubio} Ante cualquier respuesta que no sirva.
 */
export const llamar = async (models, { path, query = null, metodo = 'GET' }) => {
    if (metodo !== 'GET') {
        // Guard explícito y no un comentario: la Fase 0 es de solo lectura, y lo que impide
        // un accidente es que no haya camino, no que esté documentado que no lo hay.
        throw new ErrorXubio(501, `La integración con Xubio está en modo lectura: ${metodo} no está habilitado todavía.`);
    }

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
                headers: { Accept: 'application/json', Authorization: `Bearer ${bearer}` }
            });
        } catch (e) {
            throw new ErrorXubio(0, `No se pudo contactar a Xubio: ${e.name === 'TimeoutError' ? `sin respuesta en ${TIMEOUT_MS / 1000}s` : e.message}`);
        }
        const texto = await res.text();
        let cuerpo = null;
        try { cuerpo = texto ? JSON.parse(texto) : null; } catch { cuerpo = { _crudo: texto.slice(0, 300) }; }
        return { res, cuerpo };
    };

    let { res, cuerpo } = await pedir(await obtenerToken(models));

    // Un solo reintento: si el token recién pedido también muere, el problema es otro y
    // reintentar en loop solo escondería la causa.
    if (tokenMurio(cuerpo)) {
        ({ res, cuerpo } = await pedir(await obtenerToken(models, true)));
    }

    if (tokenMurio(cuerpo)) throw new ErrorXubio(401, 'Xubio invalida el token apenas emitido. Revisá las credenciales.');
    if (!res.ok) {
        throw new ErrorXubio(res.status, `Xubio respondió ${res.status} en ${path}`,
            cuerpo?.error_description || cuerpo?.message || cuerpo?._crudo || null);
    }
    return cuerpo;
};

/**
 * Olvida el token cacheado. Se llama al cambiar las credenciales: si no, el token viejo
 * seguiría andando y nadie se enteraría de que las nuevas están mal hasta la hora siguiente.
 * @returns {void}
 */
export const olvidarToken = () => { token = null; };

/** La base contra la que se trabaja (para mostrarla en el diagnóstico). */
export const baseApi = () => BASE;
