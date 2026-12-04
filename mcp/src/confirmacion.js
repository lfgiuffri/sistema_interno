/**
 * Sistema Interno MCP — Confirmación de las operaciones peligrosas.
 *
 * El problema que resuelve, dicho sin vueltas: **un paso de confirmación que el modelo pueda
 * cumplir solo no es una confirmación, es decoración.** Si alcanzara con llamar a una
 * herramienta «confirmar» y después a la que ejecuta, el modelo haría las dos seguidas y
 * ninguna persona habría leído nada.
 *
 * Por eso la defensa son TRES cosas, y la del medio es la única que pone a una persona:
 *
 * 1. **Vista previa obligatoria.** No se inventa una advertencia genérica: se llama al
 *    preview QUE EL SISTEMA YA TIENE (`/facturar/preview`, `/actualizar/preview`,
 *    `/trabajos/analizar`...) y se muestra lo que realmente va a pasar. Es la misma
 *    información que la pantalla pone en su modal de dos pasos.
 * 2. **Elicitación.** `elicitInput` le pide el OK al cliente MCP, que se lo pregunta a la
 *    persona. El modelo no puede contestar por ella: la respuesta viaja por otro canal. Esto
 *    es lo que hace que la confirmación sea real y no una formalidad.
 * 3. **Token ligado al payload.** El preview emite un token atado al hash de los campos
 *    clave. Si entre el preview y la ejecución cambia aunque sea un id, el token no sirve.
 *    Cierra el hueco de «mostrar algo inofensivo y ejecutar otra cosa».
 *
 * Si el cliente MCP no sabe elicitar, la operación NO se ejecuta (ver `SI_MCP_SIN_ELICITACION`
 * en config.js): preferimos que no ande a que ande sin que nadie haya confirmado.
 */

import { randomUUID, createHash } from 'crypto';
import { SIN_ELICITACION, log } from './config.js';

/** Cuánto vale un token antes de vencer (ms). Corto: es para usarlo en el acto. */
const TTL_TOKEN_MS = 10 * 60 * 1000;

/** La palabra que hay que escribir. Es la misma que ya usa el sistema para el SQL catastrófico. */
export const PALABRA_CONFIRMACION = 'CONFIRMO';

/** Tokens vivos: token → { operacion, hash, resumen, extra, vence }. */
const tokens = new Map();

/**
 * Hash de los campos que tienen que ser IDÉNTICOS entre la vista previa y la ejecución.
 *
 * Solo los campos clave, no el payload entero: cosas como `operationId` se generan recién al
 * aplicar y harían fallar siempre la comparación. Las listas se ordenan porque `[1,2]` y
 * `[2,1]` son el mismo conjunto de abonos y rechazar eso sería ruido sin seguridad.
 * @param {object} payload - Argumentos de la herramienta.
 * @param {string[]} campos - Campos clave de la operación.
 * @returns {string} Hash hexadecimal.
 */
const hashDe = (payload, campos) => {
    const normalizado = {};
    for (const c of [...campos].sort()) {
        const v = payload?.[c];
        normalizado[c] = Array.isArray(v) ? [...v].map(String).sort() : (v ?? null);
    }
    return createHash('sha256').update(JSON.stringify(normalizado)).digest('hex');
};

/**
 * Emite un token de confirmación para una operación ya previsualizada.
 * @param {object} datos - Datos del token.
 * @param {string} datos.operacion - Nombre de la operación (el de la herramienta que aplica).
 * @param {object} datos.payload - Argumentos con los que se hizo el preview.
 * @param {string[]} datos.campos - Campos clave a congelar.
 * @param {string} datos.resumen - Qué va a pasar, en castellano. Es lo que lee la persona.
 * @param {object} [datos.extra] - Valores que el aplicar necesita y nacen acá (ej. operationId).
 * @returns {string} Token a pasar a la herramienta que aplica.
 */
export const emitirToken = ({ operacion, payload, campos, resumen, extra = {} }) => {
    const token = `conf_${randomUUID()}`;
    tokens.set(token, { operacion, hash: hashDe(payload, campos), resumen, extra, vence: Date.now() + TTL_TOKEN_MS });
    // Limpieza oportunista: sin esto un proceso largo acumula tokens vencidos para siempre.
    for (const [k, v] of tokens) if (v.vence < Date.now()) tokens.delete(k);
    return token;
};

/**
 * Valida un token contra la operación y el payload con el que se lo quiere usar.
 * @param {string} token - Token recibido.
 * @param {string} operacion - Operación que se está por ejecutar.
 * @param {object} payload - Argumentos de la ejecución.
 * @param {string[]} campos - Campos clave.
 * @returns {{ok: boolean, motivo?: string, datos?: object}} Resultado de la validación.
 */
export const verificarToken = (token, operacion, payload, campos) => {
    const guardado = tokens.get(token);
    if (!guardado) return { ok: false, motivo: 'El token de confirmación no existe. Corré primero la vista previa.' };
    if (guardado.vence < Date.now()) {
        tokens.delete(token);
        return { ok: false, motivo: 'El token de confirmación venció (dura 10 minutos). Volvé a correr la vista previa.' };
    }
    if (guardado.operacion !== operacion) {
        return { ok: false, motivo: `Ese token es de "${guardado.operacion}", no de "${operacion}".` };
    }
    if (guardado.hash !== hashDe(payload, campos)) {
        return {
            ok: false,
            motivo: 'Lo que se quiere ejecutar NO es lo que se previsualizó: cambió alguno de '
                + `${campos.join(', ')}. Volvé a correr la vista previa con los valores definitivos.`
        };
    }
    return { ok: true, datos: guardado };
};

/**
 * Marca un token como usado. Se llama solo cuando la operación salió bien.
 *
 * Si fallara la llamada a la API el token sigue vivo a propósito: un error de red no tiene
 * por qué obligar a repetir la vista previa y a molestar de nuevo a la persona.
 * @param {string} token - Token a consumir.
 * @returns {void}
 */
export const consumirToken = (token) => { tokens.delete(token); };

/**
 * Le pide a una PERSONA que confirme, a través del cliente MCP.
 *
 * Esta es la parte que el modelo no puede falsear: `elicitation/create` viaja al cliente y el
 * cliente se lo muestra al usuario. La respuesta no pasa por el modelo.
 * @param {object} server - Servidor MCP.
 * @param {object} datos - Qué mostrar.
 * @param {string} datos.titulo - Qué operación es.
 * @param {string} datos.advertencia - Por qué es peligrosa.
 * @param {string} datos.resumen - Qué va a pasar exactamente (del preview).
 * @returns {Promise<{ok: boolean, motivo?: string}>} Si se puede seguir.
 */
export const pedirConfirmacionHumana = async (server, { titulo, advertencia, resumen }) => {
    const puedeElicitar = !!server?.getClientCapabilities?.()?.elicitation;

    if (!puedeElicitar) {
        if (!SIN_ELICITACION) {
            return {
                ok: false,
                motivo: 'Este cliente MCP no sabe pedirle una confirmación a una persona '
                    + '(no declara la capacidad `elicitation`), así que la operación no se ejecuta. '
                    + 'Hacela desde la pantalla del sistema, o —si entendés el riesgo— arrancá el MCP '
                    + 'con SI_MCP_SIN_ELICITACION=1, que deja la confirmación en manos del modelo y '
                    + 'por lo tanto NO es una confirmación humana.'
            };
        }
        log(`⚠️ ${titulo}: ejecutada SIN confirmación humana (SI_MCP_SIN_ELICITACION=1)`);
        return { ok: true };
    }

    const mensaje = [
        `⚠️ OPERACIÓN PELIGROSA — ${titulo}`,
        '',
        advertencia,
        '',
        '── Qué va a pasar ──',
        resumen,
        '',
        `Escribí ${PALABRA_CONFIRMACION} para ejecutar. Cualquier otra cosa la cancela.`
    ].join('\n');

    let respuesta;
    try {
        respuesta = await server.elicitInput({
            message: mensaje,
            requestedSchema: {
                type: 'object',
                properties: {
                    confirmacion: {
                        type: 'string',
                        title: `Escribí ${PALABRA_CONFIRMACION} para continuar`,
                        description: 'La operación se cancela con cualquier otro valor.'
                    }
                },
                required: ['confirmacion']
            }
        });
    } catch (e) {
        // Ante una elicitación que falla NO se sigue: no saber qué contestó la persona no es
        // lo mismo que un sí.
        return { ok: false, motivo: `No se pudo pedir la confirmación: ${e.message}. La operación no se ejecutó.` };
    }

    if (respuesta?.action !== 'accept') {
        return { ok: false, motivo: `Operación CANCELADA por el usuario (${respuesta?.action || 'sin respuesta'}).` };
    }
    const escrito = String(respuesta?.content?.confirmacion || '').trim().toUpperCase();
    if (escrito !== PALABRA_CONFIRMACION) {
        return { ok: false, motivo: `Operación CANCELADA: había que escribir ${PALABRA_CONFIRMACION}.` };
    }
    return { ok: true };
};
