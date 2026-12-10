/**
 * Módulo `xubio` — Lecturas de los catálogos de Xubio y conciliación contra los nuestros.
 *
 * Para emitir UNA factura, Xubio exige **25 campos obligatorios** en el comprobante y **10 en
 * cada línea** (verificado en su swagger). Casi todos son referencias a catálogos suyos que
 * nosotros no tenemos: punto de venta, centro de costo, lista de precios, vendedor, depósito,
 * provincia. Esta es la capa que los trae para poder mapearlos.
 *
 * La conciliación NO adivina. Cruza por nombre normalizado y clasifica en tres: coincidencia
 * única, ambigua (más de uno matchea) y sin coincidencia. Un match difuso que se equivoca
 * acá no produce un dato raro en una pantalla: produce una factura a nombre de otro cliente.
 */

import { llamar } from './api.service.js';

/**
 * Catálogos de Xubio que hacen falta para armar un comprobante.
 * `lista` saca el arreglo de la respuesta: algunos recursos devuelven el arreglo pelado.
 */
export const CATALOGOS = {
    clientes: { path: '/v2/clienteBean', paginado: true, etiqueta: 'Clientes', idKey: 'cliente_id' },
    productos: { path: '/ProductoVentaBean', query: { activo: 1 }, etiqueta: 'Productos de venta', idKey: 'productoid' },
    'puntos-venta': { path: '/puntoVentaBean', query: { activo: 1 }, etiqueta: 'Puntos de venta', idKey: 'puntoVentaId' },
    'centros-costo': { path: '/centroDeCostoBean', query: { activo: 1 }, etiqueta: 'Centros de costo', idKey: 'centroDeCosto_id' },
    'listas-precio': { path: '/listaPrecioBean', query: { activo: 1 }, etiqueta: 'Listas de precio', idKey: 'listaPrecioID' },
    vendedores: { path: '/vendedorBean', query: { activo: 1 }, etiqueta: 'Vendedores', idKey: 'vendedorId' },
    depositos: { path: '/depositos', query: { activo: 1 }, etiqueta: 'Depósitos', idKey: 'id' },
    monedas: { path: '/monedaBean', query: { activo: 1 }, etiqueta: 'Monedas', idKey: 'moneda_id' },
    provincias: { path: '/provinciaBean', etiqueta: 'Provincias', idKey: 'provincia_id' },
    'tasas-iva': { path: '/tasaImpositiva', etiqueta: 'Tasas de IVA', idKey: 'ID' },
    talonarios: { path: '/talonario', etiqueta: 'Talonarios', idKey: 'id' },
    'circuitos-contables': { path: '/circuitoContableBean', query: { activo: 1 }, etiqueta: 'Circuitos contables', idKey: 'circuitoContable_id' }
};

/**
 * Resuelve el id de una fila de un catálogo de Xubio.
 *
 * ⚠️ **Cada recurso usa una clave distinta**, y no hay patrón: `cliente_id`, `productoid`,
 * `centroDeCosto_id`, `puntoVentaId`, `listaPrecioID`, `provincia_id`, `id`, `ID`… Por eso
 * cada catálogo declara la suya en `CATALOGOS.idKey`, medida contra la API real.
 *
 * El fallback no es por comodidad: es para que un recurso cuya clave cambie no quede en
 * silencio. La normalización vive ACÁ y no en el frontend porque el zoológico de claves es un
 * detalle de Xubio, y filtrarlo acá hace que la pantalla y el MCP reciban lo mismo: `{id, nombre}`.
 * @param {object} fila - Fila cruda de Xubio.
 * @param {string} [idKey] - Clave declarada para ese catálogo.
 * @returns {number} El id, o 0 si no se pudo resolver.
 */
const idDeFila = (fila, idKey) => {
    const directo = idKey ? fila?.[idKey] : undefined;
    if (directo != null) return Number(directo);
    // Fallback: la PRIMERA clave que termine en «id». Xubio pone la propia primero (en
    // `clienteBean` vienen después `cuentaVenta_id` y `cuentaCompra_id`, que son de otra cosa).
    const clave = Object.keys(fila ?? {}).find(k => /id$/i.test(k));
    return clave ? Number(fila[clave]) || 0 : 0;
};

/**
 * Nombre visible de una fila de un catálogo.
 * @param {object} fila - Fila cruda.
 * @returns {string} Nombre.
 */
const nombreDeFila = (fila) => String(fila?.nombre ?? fila?.razonSocial ?? fila?.nombreComercial ?? fila?.descripcion ?? '').trim();

/**
 * Convierte las filas crudas en opciones `{id, nombre}` listas para un selector.
 * @param {Array} filasCrudas - Filas de Xubio.
 * @param {string} [idKey] - Clave de id del catálogo.
 * @returns {{opciones: Array<{id: number, nombre: string}>, sinId: number}} Opciones y cuántas no se pudieron resolver.
 */
const aOpciones = (filasCrudas, idKey) => {
    const opciones = [];
    let sinId = 0;
    for (const f of filasCrudas) {
        const id = idDeFila(f, idKey);
        if (!id) { sinId += 1; continue; }
        opciones.push({ id, nombre: nombreDeFila(f) || `#${id}` });
    }
    opciones.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    return { opciones, sinId };
};

/** Tope de páginas al recorrer un catálogo paginado. Evita un bucle infinito si la API miente. */
const MAX_PAGINAS = 100;
/** Máximo que acepta `/v2/clienteBean`. */
const POR_PAGINA = 100;

/** Claves bajo las que Xubio envuelve un arreglo. `registros` es la de `/v2/*`. */
const CLAVES_ARREGLO = ['registros', 'items', 'data', 'content', 'resultado', 'result'];

/**
 * Saca el arreglo de una respuesta de Xubio, que a veces viene pelado y a veces envuelto.
 *
 * ⚠️ Si NO reconoce la forma, tira en vez de envolver el objeto en `[cuerpo]`. Esa
 * «degradación amable» costó caro: `/v2/clienteBean` devuelve `{ paginado, registros }` y
 * como `registros` no estaba en la lista, los 114 clientes se contaban como **1** — una
 * respuesta exitosa, un número plausible, y nada que indicara el error. Fallar fuerte acá
 * convierte un dato silenciosamente mal en un mensaje que dice qué claves vinieron.
 * @param {any} cuerpo - Respuesta.
 * @param {string} path - Para poder nombrarlo en el error.
 * @returns {Array} Las filas.
 * @throws {Error} Si la forma no se reconoce.
 */
const filas = (cuerpo, path = '?') => {
    if (Array.isArray(cuerpo)) return cuerpo;
    for (const k of CLAVES_ARREGLO) {
        if (Array.isArray(cuerpo?.[k])) return cuerpo[k];
    }
    if (cuerpo && typeof cuerpo === 'object') {
        const e = new Error(`No sé leer la respuesta de ${path}: esperaba un arreglo o un objeto con `
            + `${CLAVES_ARREGLO.join('/')}, y vinieron estas claves: ${Object.keys(cuerpo).join(', ')}`);
        e.statusCode = 502;
        throw e;
    }
    return [];
};

/**
 * Cache en memoria de los catálogos de Xubio, por 60 segundos.
 *
 * No es solo por velocidad, aunque también: la pantalla de mapeo trae los OCHO catálogos en
 * serie en cada carga, y una sola emisión traía el de productos **dos veces** (una la
 * validación del portón y otra el armado del comprobante).
 *
 * El motivo fuerte es de **consistencia**: con dos lecturas distintas, alguien que toca un
 * producto en Xubio entre una y otra hace que el portón valide una cosa y que se emita otra.
 * Con el cache, la validación y el payload miran el mismo catálogo.
 *
 * 60 segundos es corto a propósito: alguien que acaba de crear un producto en Xubio no debería
 * tener que esperar para mapearlo. Se vacía al cambiar las credenciales, porque ahí cambia la
 * EMPRESA y los catálogos viejos son de otra.
 */
const cache = new Map();

/** Cuánto vive una entrada del cache. */
const CACHE_MS = 60_000;

/**
 * Vacía el cache de catálogos.
 * @returns {void}
 */
export const olvidarCatalogos = () => { cache.clear(); };

/**
 * Trae un catálogo completo, recorriendo las páginas si hace falta.
 * @param {object} models - Modelos de la app.
 * @param {string} nombre - Clave de CATALOGOS.
 * @returns {Promise<{nombre: string, etiqueta: string, total: number, filas: Array}>} El catálogo.
 * @throws {Error} Si el nombre no existe.
 */
export const traerCatalogo = async (models, nombre) => {
    const def = CATALOGOS[nombre];
    if (!def) {
        const e = new Error(`Catálogo desconocido: "${nombre}". Opciones: ${Object.keys(CATALOGOS).join(', ')}`);
        e.statusCode = 400;
        throw e;
    }

    const cacheado = cache.get(nombre);
    if (cacheado && Date.now() < cacheado.hasta) return cacheado.valor;

    const resultado = await traerDeXubio(models, nombre, def);
    cache.set(nombre, { valor: resultado, hasta: Date.now() + CACHE_MS });
    return resultado;
};

/**
 * Trae el catálogo de Xubio de verdad, sin pasar por el cache.
 * @param {object} models - Modelos de la app.
 * @param {string} nombre - Clave de CATALOGOS.
 * @param {object} def - Definición del catálogo.
 * @returns {Promise<object>} El catálogo.
 */
const traerDeXubio = async (models, nombre, def) => {
    if (!def.paginado) {
        const datos = filas(await llamar(models, { path: def.path, query: def.query }), def.path);
        const { opciones, sinId } = aOpciones(datos, def.idKey);
        return { nombre, etiqueta: def.etiqueta, total: datos.length, filas: datos, opciones, ...(sinId ? { sinId } : {}) };
    }

    const acumulado = [];
    let totalDeclarado = null;
    for (let pagina = 1; pagina <= MAX_PAGINAS; pagina += 1) {
        const cuerpo = await llamar(models, {
            path: def.path,
            query: { ...def.query, pagina, limitePagina: POR_PAGINA }
        });
        const tanda = filas(cuerpo, def.path);
        acumulado.push(...tanda);

        // Xubio SÍ declara el total en `paginado.totalDeRegistros`: se usa eso en vez de
        // adivinar por «página incompleta». La heurística falla si el total es múltiplo
        // exacto del límite — pediría una página de más, inofensiva pero innecesaria.
        totalDeclarado = cuerpo?.paginado?.totalDeRegistros ?? totalDeclarado;
        if (totalDeclarado != null ? acumulado.length >= totalDeclarado : tanda.length < POR_PAGINA) break;
    }
    const { opciones, sinId } = aOpciones(acumulado, def.idKey);
    return { nombre, etiqueta: def.etiqueta, total: acumulado.length, filas: acumulado, opciones, ...(sinId ? { sinId } : {}) };
};

/**
 * Normalización base: minúsculas, sin acentos y sin puntuación.
 * @param {string} s - Nombre.
 * @returns {string} Nombre normalizado.
 */
export const normalizar = (s) => String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Sufijos societarios argentinos, ya normalizados (sin puntos ni acentos). */
const SUFIJOS_SOCIETARIOS = /\b(s a s|s r l|s a|s de r l|s h|srl|sas|sa|sh)\b/g;

/**
 * Quita los sufijos societarios: «acto medico sa» → «acto medico».
 * @param {string} s - Nombre.
 * @returns {string} Sin el sufijo.
 */
const sinSufijo = (s) => normalizar(s).replace(SUFIJOS_SOCIETARIOS, ' ').replace(/\s+/g, ' ').trim();

/**
 * El texto entre paréntesis, que en Xubio suele ser el nombre COMERCIAL:
 * «ALCIDES OSCAR VOLPI (La Cortinería)» → «la cortineria».
 * @param {string} s - Nombre.
 * @returns {string} El contenido del paréntesis, normalizado, o cadena vacía.
 */
const entreParentesis = (s) => {
    const m = String(s || '').match(/\(([^)]+)\)/);
    return m ? normalizar(m[1]) : '';
};

/**
 * Las claves con las que un nombre puede aparear.
 *
 * ⚠️ **Esto revisa una decisión anterior, y vale decir por qué.** La primera versión comparaba
 * solo por nombre exacto normalizado, con el argumento de que equiparar «Acme SA» con «Acme»
 * es el acierto que un día factura al cliente equivocado. El argumento sigue siendo válido
 * para APLICAR un apareo solo; no para SUGERIRLO. Y medido contra los datos reales, la regla
 * estricta aparea **3 de 56 clientes**: una ayuda que no ayuda.
 *
 * Los dos sistemas guardan cosas distintas —Xubio la razón social fiscal («ACTO MEDICO SA»),
 * el Sistema Interno el nombre comercial («Acto Medico»)—, así que la diferencia no es ruido:
 * es estructural. Las dos transformaciones de acá son DETERMINÍSTICAS y explicables, y quien
 * revisa la sugerencia puede verificarla de un vistazo. Con esto: **37 de 56**.
 *
 * Lo que sigue sin hacerse es el apareo por «contiene» (mediría 43), porque ahí el candidato
 * ya no se verifica de un vistazo: «BH» está adentro de «BH Complementos» y también de
 * cualquier razón social que lleve esas letras. Seis filas más no pagan esa diferencia.
 * @param {string} nombre - Nombre a indexar.
 * @returns {string[]} Claves, sin vacíos ni repetidos.
 */
export const clavesDe = (nombre) => {
    const parentesis = entreParentesis(nombre);
    return [...new Set([
        normalizar(nombre),
        sinSufijo(nombre),
        parentesis,
        parentesis ? sinSufijo(parentesis) : ''
    ].filter(Boolean))];
};

/**
 * Cruza una lista nuestra contra una de Xubio por nombre normalizado.
 * @param {Array<{id: number, nombre: string}>} nuestros - Filas nuestras.
 * @param {Array} ajenos - Filas de Xubio.
 * @param {Function} idDe - Cómo sacar el id de una fila de Xubio.
 * @param {Function} nombreDe - Cómo sacar el nombre de una fila de Xubio.
 * @returns {{unicas: Array, ambiguas: Array, sinCoincidencia: Array, resumen: object}} Conciliación.
 */
export const conciliar = (nuestros, ajenos, idDe, nombreDe) => {
    // Cada fila de Xubio se indexa bajo TODAS sus claves; un mismo candidato alcanzado por
    // dos claves distintas no es una ambigüedad, así que se deduplica por id.
    const indice = new Map();
    for (const a of ajenos) {
        const nombre = nombreDe(a);
        for (const clave of clavesDe(nombre)) {
            if (!indice.has(clave)) indice.set(clave, new Map());
            indice.get(clave).set(idDe(a), { id: idDe(a), nombre });
        }
    }

    const unicas = [];
    const ambiguas = [];
    const sinCoincidencia = [];
    for (const n of nuestros) {
        const candidatos = new Map();
        for (const clave of clavesDe(n.nombre)) {
            for (const [id, c] of (indice.get(clave) ?? new Map())) candidatos.set(id, c);
        }
        const lista = [...candidatos.values()];
        const fila = { id: n.id, nombre: n.nombre };
        if (lista.length === 1) unicas.push({ ...fila, xubio: lista[0] });
        else if (lista.length > 1) ambiguas.push({ ...fila, candidatos: lista });
        else sinCoincidencia.push(fila);
    }

    return {
        unicas,
        ambiguas,
        sinCoincidencia,
        resumen: {
            nuestros: nuestros.length,
            enXubio: ajenos.length,
            coincidenciaUnica: unicas.length,
            ambiguas: ambiguas.length,
            sinCoincidencia: sinCoincidencia.length
        }
    };
};

/**
 * Concilia NUESTROS clientes activos contra los de Xubio.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object>} Conciliación.
 */
export const conciliarClientes = async (models) => {
    const [nuestros, xubio] = await Promise.all([
        models.Cliente.findAll({ where: { activo: true }, attributes: ['id', 'nombre'], raw: true, order: [['nombre', 'ASC']] }),
        traerCatalogo(models, 'clientes')
    ]);
    return conciliar(
        nuestros,
        xubio.filas,
        (c) => c.cliente_id ?? c.id ?? c.ID,
        (c) => c.nombre || c.razonSocial || c.nombreComercial || ''
    );
};

/**
 * Concilia NUESTROS servicios activos contra los productos de venta de Xubio.
 *
 * Un servicio nuestro es una LÍNEA de la factura, así que sin este mapeo no hay comprobante
 * posible: `producto` es obligatorio en cada ítem.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object>} Conciliación.
 */
export const conciliarServicios = async (models) => {
    const [nuestros, xubio] = await Promise.all([
        models.Servicio.findAll({ where: { activo: true }, attributes: ['id', 'nombre'], raw: true, order: [['nombre', 'ASC']] }),
        traerCatalogo(models, 'productos')
    ]);
    return conciliar(
        nuestros,
        xubio.filas,
        (p) => p.productoid ?? p.id ?? p.ID,
        (p) => p.nombre || ''
    );
};
