/**
 * Sistema Interno MCP — Cliente HTTP contra la API.
 *
 * Toda la API responde con el envelope `{ success, code, message, timestamp, data, meta }`,
 * así que acá se desenvuelve una sola vez y el resto del servidor trabaja con `data`/`meta`
 * limpios. Los errores se convierten en `ErrorApi`, que conserva el código HTTP: el 403 es
 * el que más importa, porque es el que avisa que las capabilities cambiaron.
 */

import { API_URL, TIMEOUT_MS } from './config.js';

/** Error de la API con el código HTTP a mano. */
export class ErrorApi extends Error {
    /**
     * @param {number} codigo - Código HTTP.
     * @param {string} mensaje - Mensaje del envelope.
     * @param {any} [datos] - `data` de la respuesta, si vino.
     */
    constructor(codigo, mensaje, datos = null) {
        super(mensaje);
        this.name = 'ErrorApi';
        this.codigo = codigo;
        this.datos = datos;
    }
}

/**
 * Detalle de un error de validación, listo para pegar al mensaje.
 *
 * `express-validator` + el responseManager dejan los errores en claves NUMÉRICAS del nivel
 * superior del envelope (`{ "0": { path, msg }, "1": {...}, success: false, ... }`), no
 * dentro de `data`. Sin esto, un 422 llega como «Error de validación» a secas: desde un chat
 * eso no se puede arreglar, porque no dice qué campo falta.
 * @param {object} cuerpo - Cuerpo de la respuesta ya parseado.
 * @returns {string} Texto con los campos en falta, o cadena vacía.
 */
const detalleValidacion = (cuerpo) => {
    const fallas = Object.entries(cuerpo || {})
        .filter(([clave, valor]) => /^\d+$/.test(clave) && valor && typeof valor === 'object' && valor.path)
        .map(([, v]) => `${v.path}: ${v.msg}`);
    // Un mismo campo puede fallar dos reglas (vacío y formato) y repetirlo no agrega nada.
    const unicas = [...new Set(fallas)];
    return unicas.length ? ` — ${unicas.join('; ')}` : '';
};

/**
 * Hace una llamada a la API y devuelve el envelope ya desenvuelto.
 * @param {object} opciones - Parámetros.
 * @param {string} opciones.metodo - Verbo HTTP.
 * @param {string} opciones.path - Path relativo a la base (`/abonos/3`).
 * @param {object} [opciones.query] - Query string.
 * @param {object} [opciones.body] - Cuerpo JSON.
 * @param {object} [opciones.headers] - Headers extra (auth).
 * @returns {Promise<{data: any, meta: any, message: string}>} Respuesta desenvuelta.
 * @throws {ErrorApi} Si la respuesta no es exitosa.
 */
export const llamar = async ({ metodo = 'GET', path, query = null, body = null, headers = {} }) => {
    const url = new URL(`${API_URL}${path}`);
    for (const [k, v] of Object.entries(query || {})) {
        // Un filtro vacío NO es un filtro: mandar `?estado=` hace que el validator lo vea
        // presente y rechace el pedido con un 422 que no se entiende desde el chat.
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }

    const corte = AbortSignal.timeout(TIMEOUT_MS);
    let res;
    try {
        res = await fetch(url, {
            method: metodo,
            signal: corte,
            headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
            body: body ? JSON.stringify(body) : undefined
        });
    } catch (e) {
        const motivo = e.name === 'TimeoutError' ? `sin respuesta en ${TIMEOUT_MS / 1000}s` : String(e.cause?.code || e.message);
        throw new ErrorApi(0, `No se pudo conectar con la API (${API_URL}): ${motivo}`);
    }

    const texto = await res.text();
    let cuerpo = null;
    try {
        cuerpo = texto ? JSON.parse(texto) : null;
    } catch {
        // Un HTML acá casi siempre es nginx contestando por un backend caído, o una URL
        // base mal puesta (sin `/api`). Decirlo ahorra el viaje a los logs.
        throw new ErrorApi(res.status, `La API devolvió algo que no es JSON (${res.status}). ¿`
            + `SI_API_URL apunta bien? Es "${API_URL}" y tiene que terminar en /api.`);
    }

    if (!res.ok || cuerpo?.success === false) {
        throw new ErrorApi(res.status, `${cuerpo?.message || `HTTP ${res.status}`}${detalleValidacion(cuerpo)}`, cuerpo?.data ?? null);
    }
    return { data: cuerpo?.data ?? null, meta: cuerpo?.meta ?? null, message: cuerpo?.message ?? '' };
};
