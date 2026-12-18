/**
 * Sistema Interno — Confirmación humana de las operaciones peligrosas.
 *
 * ## Qué cambió al unificar, y por qué es MÁS fuerte
 *
 * El servidor stdio pedía la confirmación con un mecanismo de dos pasos: un preview emitía un
 * token atado al hash de los campos clave, y la ejecución lo exigía. Ese andamiaje existía
 * para tapar un hueco concreto: entre previsualizar y ejecutar había dos llamadas distintas,
 * y sin el token el modelo podía previsualizar algo inofensivo y ejecutar otra cosa.
 *
 * El protocolo 2026-07-28 lo resuelve de raíz. La confirmación ocurre **dentro de la misma
 * llamada**: el handler devuelve `inputRequired`, el cliente le muestra el formulario a la
 * persona, y cuando responde **el handler vuelve a correr desde cero** con esa respuesta
 * adentro. No hay hueco entre ver y hacer, así que no hay nada que atar con un token: el
 * token era la cura de una enfermedad que el protocolo nuevo no tiene.
 *
 * Lo que NO cambia es la regla, que sigue siendo la misma y es la importante:
 *
 *  1. **La vista previa sale del sistema real**, no de una advertencia genérica. Cada
 *     peligrosa trae su `resumir` —y muchas un `contexto` que lee el estado— para que el
 *     cuadro diga «se borra el cliente Acme SA, que tiene 3 abonos» y no «se borra el id 47».
 *  2. **La respuesta NO pasa por el modelo.** `elicitation/create` viaja al cliente MCP, que
 *     se la muestra a la persona; el modelo ve el resultado, no la pregunta. Un paso de
 *     confirmación que el modelo pueda cumplir solo es decoración.
 *  3. **Si el cliente no sabe elicitar, la operación NO se ejecuta.** Se devuelve un
 *     resultado normal que explica por qué. Degradar a «ejecuto igual» sería convertir la
 *     salvaguarda en un cartel.
 *
 * ⚠️ Las capacidades del cliente se leen **por llamada**, en `_meta`, y no del `initialize`:
 * así las declara Claude desde la revisión 2026-07-28, y pueden cambiar entre una llamada y
 * la siguiente. Leerlas una vez al conectar daría la respuesta equivocada.
 */

import { CLIENT_CAPABILITIES_META_KEY, acceptedContent, inputRequired, inputResponse } from '@modelcontextprotocol/server';
import * as z from 'zod';

import catalogo from './catalogo/index.js';
import { ejecutar } from './ejecutor.service.js';

/** Clave de la respuesta de confirmación dentro de `inputRequests`. */
const CLAVE = 'confirmacion';

/**
 * Esquema del formulario de confirmación.
 *
 * ⚠️ El booleano va **opcional** y no en `required`: Anthropic documenta que una casilla sin
 * marcar puede volver como `false` o directamente no venir, según el cliente. Tratar la
 * ausencia como «no» es la única lectura segura — exigirlo haría que un «no» se vea como un
 * formulario inválido y la pregunta se repita en loop.
 */
const esquemaConfirmacion = z.object({
    confirmar: z.boolean().optional().describe('Sí, ejecutar esta operación')
});

/**
 * ¿Este cliente MCP sabe pedirle algo a una persona, en ESTA llamada?
 * @param {object} ctx - Contexto del handler.
 * @returns {boolean} true si declaró la capacidad de elicitación.
 */
export const puedeElicitar = (ctx) => {
    const req = ctx?.mcpReq;
    // ⚠️ Las capacidades llegan en **`envelope`**, NO en `_meta`. En el cable viajan dentro
    // de `params._meta` —que es como lo documenta Anthropic— pero el SDK separa las claves
    // reservadas del protocolo del `_meta` de usuario y las entrega acá. Buscarlas en `_meta`
    // devuelve `undefined` SIEMPRE, y el síntoma es que toda peligrosa se niega por «el
    // cliente no sabe elicitar» aunque sepa: un fallo seguro, pero inútil y mudo. Se miran
    // las dos por si otro cliente las deja en `_meta`.
    const caps = req?.envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? req?._meta?.[CLIENT_CAPABILITIES_META_KEY];
    return !!caps?.elicitation;
};

/**
 * Cliente de lectura que se le pasa a los `contexto()` del catálogo.
 *
 * Devuelve el `data` pelado porque es lo que esas funciones esperan, y **se traga los
 * errores de lectura**: que no se pueda leer un dato accesorio no puede impedir que se
 * muestre la confirmación — dejaría la operación trabada por un detalle del adorno.
 * @param {object} user - Dueño de la sesión.
 * @param {string} base - URL base de la API.
 * @returns {Function} `api(metodo, path)`.
 */
const lector = (user, base) => async (metodo, path) => {
    const falso = { nombre: '(contexto)', path, metodo };
    const r = await ejecutar(falso, {}, user, base);
    return r.data;
};

/**
 * Arma el texto que va a leer la PERSONA antes de decidir.
 *
 * Tres fuentes, en orden de preferencia:
 *  1. El **preview hermano**, si lo hay (`emiteTokenPara` apunta a esta herramienta): se
 *     corre de verdad y se resume con su `resumir`. Es el caso de facturar y de los aumentos,
 *     donde lo que importa no es «qué se va a tocar» sino «qué números van a salir».
 *  2. El `resumir` propio de la herramienta, con su `contexto` si lo declara.
 *  3. Los argumentos crudos, que es mejor que nada pero se nota: si una peligrosa cae acá,
 *     le falta su `resumir`.
 *
 * @param {object} h - Entrada del catálogo.
 * @param {object} args - Argumentos de la llamada.
 * @param {object} user - Dueño.
 * @param {string} base - URL base.
 * @returns {Promise<string>} El resumen.
 */
export const resumirOperacion = async (h, args, user, base) => {
    const preview = catalogo.find(x => x.emiteTokenPara === h.nombre);
    const fuente = preview || h;

    let data = null;
    if (preview) {
        // El preview se corre con los mismos argumentos; los que no entienda los ignora su
        // propio validator. Si falla, se dice —ocultarlo mostraría una confirmación vacía
        // que invita a aceptar sin saber.
        try { data = (await ejecutar(preview, args, user, base)).data; }
        catch (e) { return `No se pudo calcular la vista previa: ${e.message}\n\nNO se ejecutó nada.`; }
    }

    let ctx = null;
    if (fuente.contexto) {
        try { ctx = await fuente.contexto(args, lector(user, base)); } catch { ctx = null; }
    }

    if (fuente.resumir) {
        try { return String(fuente.resumir(data, args, ctx)); }
        catch { /* cae al genérico */ }
    }
    return JSON.stringify(data ?? args, null, 2);
};

/**
 * Resuelve la confirmación de una operación peligrosa.
 *
 * Devuelve qué tiene que hacer el handler:
 *  - `{ listo: true }` — la persona ya aceptó en una ronda anterior: ejecutá.
 *  - `{ resultado }` — hay que devolver eso tal cual (la pregunta, o un rechazo).
 *
 * @param {object} h - Entrada del catálogo.
 * @param {object} args - Argumentos.
 * @param {object} ctx - Contexto del handler MCP.
 * @param {object} user - Dueño de la sesión.
 * @param {string} base - URL base de la API.
 * @returns {Promise<object>} `{ listo }` o `{ resultado }`.
 */
export const exigirConfirmacion = async (h, args, ctx, user, base) => {
    const respuestas = ctx?.mcpReq?.inputResponses;

    // ¿Ya contestó? Se mira primero la vista cruda para distinguir un RECHAZO de una
    // primera vuelta: las dos dan `undefined` en `acceptedContent`, y volver a preguntar
    // ante un «no» es insistir hasta que alguien se canse y acepte.
    const vista = inputResponse(respuestas, CLAVE);
    if (vista?.kind === 'elicit' && vista.action !== 'accept') {
        return { resultado: texto(`Cancelado: la persona no autorizó «${h.nombre}». No se ejecutó nada.`, true) };
    }

    const respuesta = acceptedContent(respuestas, CLAVE, esquemaConfirmacion);
    if (respuesta?.confirmar === true) return { listo: true };
    // Aceptó el formulario pero sin marcar la casilla: es un «no» explícito.
    if (respuesta && respuesta.confirmar !== true) {
        return { resultado: texto(`No se ejecutó «${h.nombre}»: la casilla de confirmación quedó sin marcar.`, true) };
    }

    // Primera vuelta. Sin elicitación no hay a quién preguntarle, así que NO se ejecuta.
    if (!puedeElicitar(ctx)) {
        return {
            resultado: texto(
                `«${h.nombre}» es una operación PELIGROSA y este cliente no puede pedirle confirmación a una `
                + 'persona (no declaró la capacidad `elicitation` en esta llamada), así que no se ejecutó nada.\n\n'
                + 'Hacela desde la aplicación, o usá un cliente que sepa mostrar formularios.', true)
        };
    }

    const resumen = await resumirOperacion(h, args, user, base);
    const advertencia = h.advertencia ? `\n\n⚠️ ${h.advertencia}` : '';

    return {
        resultado: inputRequired({
            inputRequests: {
                [CLAVE]: inputRequired.elicit({
                    // ⚠️ Tope de 4.000 caracteres (Anthropic). Se recorta el resumen y no el
                    // encabezado: lo que no puede faltar es QUÉ se está por hacer.
                    message: `${h.nombre}\n\n${resumen}`.slice(0, 3800) + advertencia,
                    requestedSchema: esquemaConfirmacion
                })
            }
        })
    };
};

/**
 * Resultado de texto para el cliente MCP.
 * @param {string} t - Texto.
 * @param {boolean} [error] - Si es un fallo.
 * @returns {object} CallToolResult.
 */
export const texto = (t, error = false) => ({
    content: [{ type: 'text', text: t }],
    ...(error ? { isError: true } : {})
});
