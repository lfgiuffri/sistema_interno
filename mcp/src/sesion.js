/**
 * Sistema Interno MCP — Sesión del usuario: tokens y capabilities.
 *
 * El servidor MCP actúa SIEMPRE como una persona concreta, nunca como el sistema. No existe
 * una llave de servicio ni un token de administrador: se usa la cuenta del usuario, con su
 * rol y sus permisos. Por eso la respuesta a «¿qué puede hacer este MCP?» es siempre
 * «exactamente lo mismo que puede hacer esa persona entrando por la pantalla».
 *
 * Dos cosas se cachean, por motivos distintos:
 *  - el ACCESS TOKEN, porque dura 15 minutos y pedir uno nuevo en cada llamada sería un
 *    viaje de ida y vuelta extra por herramienta;
 *  - las CAPABILITIES, con TTL corto, porque el listado de herramientas se arma con ellas y
 *    un cambio de rol tiene que reflejarse en la sesión abierta (ver TTL_CONTEXTO_MS).
 */

import { llamar, ErrorApi } from './api.js';
import { guardarCredenciales, leerCredenciales } from './credenciales.js';
import { TTL_CONTEXTO_MS, log } from './config.js';

/** Margen con el que se considera vencido un access token (ms). */
const MARGEN_VENCIMIENTO_MS = 60_000;

let accessToken = null;
let accessVenceAt = 0;
let contexto = null;      // { user, capabilities, modules }
let contextoAt = 0;

/**
 * Lee el `exp` de un JWT sin validar la firma.
 *
 * Validar acá no tendría sentido: no tenemos el secreto, y de todas formas quien decide si
 * el token sirve es el backend. Esto es solo para saber cuándo conviene renovarlo y evitar
 * el 401 previsible.
 * @param {string} token - JWT.
 * @returns {number} Timestamp de vencimiento en ms, o 0 si no se pudo leer.
 */
const vencimientoDe = (token) => {
    try {
        const carga = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        return carga.exp ? carga.exp * 1000 : 0;
    } catch {
        return 0;
    }
};

/**
 * Login con usuario y contraseña. Devuelve la sesión o el pedido de segundo factor.
 * @param {string} username - Usuario o email.
 * @param {string} password - Contraseña.
 * @returns {Promise<object>} `{ accessToken, refreshToken, user }` o `{ mfaRequired, mfaToken }`.
 */
export const ingresar = async (username, password) => {
    const { data } = await llamar({ metodo: 'POST', path: '/auth/signin', body: { username, password } });
    return data;
};

/**
 * Segundo factor (TOTP o código de respaldo).
 * @param {string} mfaToken - Token intermedio que devolvió el signin.
 * @param {string} codigo - Código de 6 dígitos o de respaldo.
 * @returns {Promise<object>} Sesión completa.
 */
export const ingresarMfa = async (mfaToken, codigo) => {
    const { data } = await llamar({ metodo: 'POST', path: '/auth/mfa/login', body: { mfaToken, token: codigo } });
    return data;
};

/**
 * Canjea el refresh token guardado por un access token nuevo.
 *
 * ⚠️ `/auth/refresh` ROTA el refresh token: devuelve uno nuevo cada vez. Si no se reescribe
 * el archivo, el guardado se vuelve el de hace una semana y la sesión se corta sola sin que
 * nadie entienda por qué.
 * @returns {Promise<string>} Access token fresco.
 * @throws {Error} Si no hay credenciales o el refresh ya no sirve.
 */
const renovar = async () => {
    const guardadas = leerCredenciales();
    if (!guardadas?.refreshToken) {
        throw new Error('No hay sesión guardada. Corré `npm run login` dentro de la carpeta mcp/ para iniciarla.');
    }

    let data;
    try {
        ({ data } = await llamar({ metodo: 'POST', path: '/auth/refresh', headers: { 'x-refresh-token': guardadas.refreshToken } }));
    } catch (e) {
        if (e instanceof ErrorApi && (e.codigo === 401 || e.codigo === 403)) {
            throw new Error('La sesión guardada venció o el usuario fue dado de baja. Volvé a correr `npm run login`.');
        }
        throw e;
    }

    accessToken = data.accessToken;
    accessVenceAt = vencimientoDe(accessToken);
    if (data.refreshToken && data.refreshToken !== guardadas.refreshToken) {
        guardarCredenciales({ ...guardadas, refreshToken: data.refreshToken });
    }
    return accessToken;
};

/**
 * Devuelve un access token válido, renovándolo si hace falta.
 * @returns {Promise<string>} Access token.
 */
export const tokenValido = async () => {
    if (accessToken && Date.now() < accessVenceAt - MARGEN_VENCIMIENTO_MS) return accessToken;
    return renovar();
};

/**
 * Headers de autenticación para una llamada a la API.
 * @returns {Promise<object>} `{ 'x-access-token': ... }`.
 */
export const headersAuth = async () => ({ 'x-access-token': await tokenValido() });

/**
 * Trae el contexto de sesión (`GET /me`): usuario, módulos y capabilities.
 * @param {boolean} [forzar] - Ignorar el cache y volver a pedirlo.
 * @returns {Promise<{user: object, capabilities: string[], modules: object[]}>} Contexto.
 */
export const obtenerContexto = async (forzar = false) => {
    if (!forzar && contexto && Date.now() - contextoAt < TTL_CONTEXTO_MS) return contexto;
    const { data } = await llamar({ metodo: 'GET', path: '/me', headers: await headersAuth() });
    contexto = { user: data.user, capabilities: data.capabilities || [], modules: data.modules || [] };
    contextoAt = Date.now();
    return contexto;
};

/**
 * Invalida el contexto cacheado.
 *
 * Se llama ante un 403: el backend acaba de decir que no se puede algo que según nuestro
 * cache sí, así que el cache está viejo. Releerlo hace que el listado de herramientas se
 * corrija en el acto en vez de esperar al TTL.
 * @returns {void}
 */
export const invalidarContexto = () => { contextoAt = 0; };

/**
 * Cierra la sesión en memoria (no toca el archivo de credenciales).
 * @returns {void}
 */
export const olvidarSesion = () => {
    accessToken = null;
    accessVenceAt = 0;
    contexto = null;
    contextoAt = 0;
    log('sesión en memoria descartada');
};
