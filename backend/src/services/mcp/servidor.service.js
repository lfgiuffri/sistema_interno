/**
 * Sistema Interno — Construcción del servidor MCP de una persona.
 *
 * Es **UN solo MCP** desde 2026-12-18. Antes eran dos: un paquete stdio que se descargaba
 * (leía y escribía) y un conector remoto de solo lectura para la nube. Esa división tenía un
 * motivo —el stdio no agrega superficie pública y las credenciales no salen de la máquina—
 * pero costaba dos catálogos que se desincronizaban, dos filtros de permisos que había que
 * tocar juntos, y un paso de instalación por persona. OAuth resuelve lo que el stdio
 * resolvía por aislamiento: la credencial es de cada quien, se revoca de a una, y el acceso
 * vale exactamente lo que el rol de esa persona.
 *
 * ## Qué ve cada quien
 *
 * El servidor se construye **por pedido**, con el usuario ya resuelto por OAuth, y publica
 * solo las herramientas que su rol alcanza. No es la seguridad —`requireCapability` del
 * backend es la que manda y se vuelve a verificar en cada llamada— sino la visibilidad: sin
 * `sueldos:read` no existe ninguna herramienta de sueldos en la sesión. Lo que no se ve no
 * se puede pedir, y el modelo no gasta intentos en 403.
 */

import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';

import catalogo from './catalogo/index.js';
import { puedeUsar } from './permisos.js';
import { ejecutar, resolver } from './ejecutor.service.js';
import { exigirConfirmacion, texto } from './confirmacion.service.js';

/** Versión que se le anuncia al cliente. */
const VERSION = '2.0.0';

/**
 * Esquema de entrada de una herramienta, a partir del catálogo.
 *
 * ⚠️ `additionalProperties: false` no es cosmético: un argumento mal escrito viajaría como
 * query string, el backend lo descartaría por no estar en el validator, y la herramienta
 * «funcionaría» devolviendo el listado entero sin filtrar — que es peor que fallar, porque
 * el modelo da por bueno un resultado que no corresponde a lo que pidió.
 * @param {object} h - Entrada del catálogo.
 * @returns {object} Esquema listo para `registerTool`.
 */
const esquemaDe = (h) => fromJsonSchema({
    type: 'object',
    properties: h.entrada || {},
    ...(h.requeridos?.length ? { required: h.requeridos } : {}),
    additionalProperties: false
});

/**
 * Anotaciones del protocolo para que el cliente sepa qué clase de herramienta es.
 * @param {object} h - Entrada del catálogo.
 * @returns {object} Anotaciones.
 */
const anotacionesDe = (h) => ({
    readOnlyHint: !h.escribe && !h.peligrosa,
    destructiveHint: !!h.peligrosa,
    // Casi todo lo que escribe acá es idempotente o corrige en vez de duplicar; las
    // excepciones reales (facturar, lanzar un deploy) son justamente las peligrosas.
    idempotentHint: !h.escribe && !h.peligrosa
});

/**
 * Handler de una herramienta: confirmación si hace falta, y después la llamada real.
 * @param {object} h - Entrada del catálogo.
 * @param {object} sesion - `{ user, capabilities, base }`.
 * @returns {Function} Handler para `registerTool`.
 */
const handlerDe = (h, sesion) => async (args, ctx) => {
    try {
        // Se revalida el permiso en cada llamada: entre que se listó la herramienta y esta
        // llamada pudo cambiar el rol, y un mensaje claro vale más que un 403 crudo.
        const herramienta = resolver(h.nombre, sesion.capabilities);

        if (herramienta.peligrosa) {
            const paso = await exigirConfirmacion(herramienta, args || {}, ctx, sesion.user, sesion.base);
            if (!paso.listo) return paso.resultado;
        }

        const r = await ejecutar(herramienta, args || {}, sesion.user, sesion.base);
        return texto(JSON.stringify(r, null, 2));
    } catch (e) {
        // El error vuelve como CONTENIDO y no como excepción del protocolo: así el modelo lo
        // lee y puede explicarlo («te falta tal capability»), en vez de recibir un fallo
        // opaco del transporte que no sabe interpretar.
        return texto(`Error: ${e.message}`, true);
    }
};

/**
 * Arma el servidor MCP de una persona.
 * @param {object} sesion - `{ user, capabilities, base }`.
 * @returns {McpServer} El servidor, con sus herramientas ya registradas.
 */
export const construirServidor = (sesion) => {
    const server = new McpServer({ name: 'sistema-interno', version: VERSION });

    for (const h of catalogo) {
        if (!puedeUsar(sesion.capabilities, h)) continue;
        server.registerTool(h.nombre, {
            description: h.descripcion,
            inputSchema: esquemaDe(h),
            annotations: anotacionesDe(h)
        }, handlerDe(h, sesion));
    }

    return server;
};

/**
 * Cuántas herramientas vería un rol. Sirve para auditar sin abrir un cliente.
 * @param {string[]} capabilities - Capabilities del rol.
 * @returns {{total: number, escriben: number, peligrosas: number, nombres: string[]}} Resumen.
 */
export const herramientasDe = (capabilities) => {
    const vistas = catalogo.filter(h => puedeUsar(capabilities, h));
    return {
        total: vistas.length,
        escriben: vistas.filter(h => h.escribe).length,
        peligrosas: vistas.filter(h => h.peligrosa).length,
        nombres: vistas.map(h => h.nombre)
    };
};
