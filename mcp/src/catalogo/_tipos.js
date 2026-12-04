/**
 * Sistema Interno MCP — Forma de una entrada del catálogo y helpers de esquema.
 *
 * Cada entrada describe UNA herramienta MCP y de dónde sale su dato. El catálogo es
 * declarativo a propósito: la ejecución (armar la URL, mandar el token, desenvolver el
 * envelope) es siempre la misma y vive en un solo lugar (`herramientas.js`). Agregar una
 * herramienta es agregar un objeto, no escribir código.
 *
 * @typedef {object} EntradaCatalogo
 * @property {string} nombre - Nombre de la herramienta MCP (`modulo_accion`, snake_case).
 * @property {string|string[]} capability - Capability(es) que el rol debe tener. Se piden TODAS.
 * @property {boolean} escribe - true si modifica datos (lo apaga `SI_MCP_SOLO_LECTURA`).
 * @property {string} descripcion - Qué hace y las reglas no obvias. La lee el modelo: acá se
 *   gana o se pierde que use bien la herramienta.
 * @property {string} metodo - Verbo HTTP.
 * @property {string} path - Path con marcadores `{id}` que se reemplazan con la entrada.
 * @property {object} [entrada] - Propiedades del JSON Schema de entrada.
 * @property {string[]} [requeridos] - Propiedades obligatorias.
 */

/** Entero positivo (id). */
export const id = (descripcion) => ({ type: 'integer', minimum: 1, description: descripcion });
/** Texto libre. */
export const texto = (descripcion, extra = {}) => ({ type: 'string', description: descripcion, ...extra });
/** Enumerado. */
export const opcion = (valores, descripcion) => ({ type: 'string', enum: valores, description: descripcion });
/** Booleano. */
export const bool = (descripcion) => ({ type: 'boolean', description: descripcion });
/** Número decimal. */
export const numero = (descripcion, extra = {}) => ({ type: 'number', description: descripcion, ...extra });
/** Fecha YYYY-MM-DD. */
export const fecha = (descripcion) => ({ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: `${descripcion} (YYYY-MM-DD).` });
/** Lista de enteros. */
export const ids = (descripcion) => ({ type: 'array', items: { type: 'integer', minimum: 1 }, description: descripcion });

/** Paginación estándar de los listados que sí paginan. */
export const PAGINACION = {
    page: { type: 'integer', minimum: 1, description: 'Página (default 1).' },
    limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Filas por página (default 10).' }
};
