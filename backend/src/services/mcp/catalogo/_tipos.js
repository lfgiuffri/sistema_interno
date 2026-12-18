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

/**
 * Genera las herramientas de un ABM de catálogo chico (áreas, servicios, formas, cuentas).
 *
 * Los cuatro se comportan igual —mismo contrato de unicidad, misma reactivación de eliminados
 * vía 409 EXISTE_ELIMINADO + restore, mismas protecciones de borrado— porque del lado del
 * backend salieron de la misma plantilla y del lado del frontend los pinta el mismo
 * `CatalogoPage`. Repetir 24 entradas a mano garantizaba que una quedara distinta de las otras.
 *
 * NO genera el `listar`: cada uno tiene filtros o totales propios (formas de facturación trae
 * `totalArs`/`totalUsd`), y esa descripción es justamente lo que el modelo necesita leer.
 * @param {object} def - Definición del catálogo.
 * @param {string} def.clave - Prefijo de los nombres de herramienta (ej. `areas`).
 * @param {string} def.basePath - Path base en la API (ej. `/areas`).
 * @param {string} def.cap - Prefijo de capability (ej. `areas`).
 * @param {string} def.singular - Cómo nombrarlo en las descripciones (ej. `un área`).
 * @param {object} [def.campos] - Campos propios del alta/edición, además de `nombre`.
 * @param {string} [def.notaBorrado] - Qué protege el borrado, si aplica.
 * @param {boolean} [def.sinVer] - true si el recurso NO tiene `GET /{basePath}/{id}`.
 * @returns {Array} Las herramientas del ABM.
 */
export const abmCatalogo = ({ clave, basePath, cap, singular, campos = {}, notaBorrado = '', sinVer = false }) => [
    // ⚠️ No todos los catálogos tienen el GET por id: las cuentas de pago, por ejemplo, solo
    // tienen el listado. Generar una herramienta para una ruta inexistente da un 404 que el
    // modelo no puede interpretar, así que se omite en vez de asumirla.
    ...(sinVer ? [] : [{
        nombre: `${clave}_ver`,
        capability: `${cap}:read`,
        escribe: false,
        descripcion: `Trae ${singular} por id.`,
        metodo: 'GET',
        path: `${basePath}/{id}`,
        entrada: { id: id('Id.') },
        requeridos: ['id']
    }]),
    {
        nombre: `${clave}_crear`,
        capability: `${cap}:create`,
        escribe: true,
        descripcion: `Da de alta ${singular}. El nombre es único: si ya existe uno ELIMINADO con ese nombre, la API responde 409 con el código EXISTE_ELIMINADO y el id — ahí lo correcto es reactivarlo con ${clave}_restaurar, no crear un duplicado.`,
        metodo: 'POST',
        path: basePath,
        entrada: { nombre: texto('Nombre. Único.'), ...campos, activo: bool('Si nace activo.') },
        requeridos: ['nombre']
    },
    {
        nombre: `${clave}_editar`,
        capability: `${cap}:update`,
        escribe: true,
        descripcion: `Edita ${singular}. ⚠️ REEMPLAZO COMPLETO: valida como un alta, así que \`nombre\` es obligatorio y lo que no mandes se pisa. Leé primero con ${clave}_ver.`,
        metodo: 'PUT',
        path: `${basePath}/{id}`,
        entrada: { id: id('Id.'), nombre: texto('Nombre.'), ...campos, activo: bool('Activo.') },
        requeridos: ['id', 'nombre']
    },
    {
        nombre: `${clave}_activar`,
        capability: `${cap}:toggle`,
        escribe: true,
        descripcion: `Activa o desactiva ${singular}. Reversible con la misma llamada.`,
        metodo: 'PATCH',
        path: `${basePath}/{id}/active`,
        entrada: { id: id('Id.') },
        requeridos: ['id']
    },
    {
        nombre: `${clave}_restaurar`,
        capability: `${cap}:create`,
        escribe: true,
        descripcion: `Reactiva ${singular} que estaba ELIMINADO. Es la salida del 409 EXISTE_ELIMINADO: pide \`${cap}:create\` porque devolver algo a la vida equivale a crearlo.`,
        metodo: 'PATCH',
        path: `${basePath}/{id}/restore`,
        entrada: { id: id('Id del eliminado.') },
        requeridos: ['id']
    },
    {
        nombre: `${clave}_eliminar`,
        capability: `${cap}:delete`,
        escribe: true,
        peligrosa: true,
        advertencia: `Elimina ${singular}. Es baja LÓGICA (se puede restaurar con ${clave}_restaurar), `
            + `pero desaparece de todos los listados y selectores.${notaBorrado ? ` ${notaBorrado}` : ''}`,
        descripcion: `Elimina ${singular} (baja lógica). El backend lo rechaza con 409 si está en uso.${notaBorrado ? ` ${notaBorrado}` : ''} Pide confirmación de la persona.`,
        metodo: 'DELETE',
        path: `${basePath}/{id}`,
        entrada: { id: id('Id.') },
        requeridos: ['id'],
        // ⚠️ Lee el NOMBRE antes de preguntar. Un cuadro de confirmación que dice «se elimina
        // el id 743» le pide a una persona que apruebe algo que no puede verificar: para
        // saber qué es ese id tendría que ir a buscarlo, y nadie lo hace. La regla de la casa
        // es que la confirmación nombre lo que se borra.
        contexto: async (a, api) => {
            // `sinVer` = este catálogo no tiene GET /{base}/{id} (cuentas de pago no lo
            // tiene). Ahí el nombre sale del listado, que es más caro pero existe siempre.
            try {
                if (!sinVer) return { fila: await api('GET', `${basePath}/${a.id}`) };
                const filas = await api('GET', `${basePath}?limit=200`);
                const lista = Array.isArray(filas) ? filas : (filas?.rows || filas?.data || []);
                return { fila: lista.find(f => Number(f.id) === Number(a.id)) || null };
            } catch { return { fila: null }; }
        },
        resumir: (_d, a, ctx) => {
            const f = ctx?.fila;
            // Sin nombre se dice el id Y que no se pudo leer: callarlo haría parecer que el
            // id es todo lo que hay, cuando en realidad la lectura falló.
            const quien = f?.nombre ? `«${f.nombre}» (id ${a.id})` : `el id ${a.id} (no se pudo leer su nombre)`;
            return `Se elimina ${quien}. Es baja lógica: se puede restaurar con ${clave}_restaurar.`;
        }
    }
];
