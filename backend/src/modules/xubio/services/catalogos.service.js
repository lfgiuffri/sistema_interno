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
    clientes: { path: '/v2/clienteBean', paginado: true, etiqueta: 'Clientes' },
    productos: { path: '/ProductoVentaBean', query: { activo: 1 }, etiqueta: 'Productos de venta' },
    'puntos-venta': { path: '/puntoVentaBean', query: { activo: 1 }, etiqueta: 'Puntos de venta' },
    'centros-costo': { path: '/centroDeCostoBean', query: { activo: 1 }, etiqueta: 'Centros de costo' },
    'listas-precio': { path: '/listaPrecioBean', query: { activo: 1 }, etiqueta: 'Listas de precio' },
    vendedores: { path: '/vendedorBean', query: { activo: 1 }, etiqueta: 'Vendedores' },
    depositos: { path: '/depositos', query: { activo: 1 }, etiqueta: 'Depósitos' },
    monedas: { path: '/monedaBean', query: { activo: 1 }, etiqueta: 'Monedas' },
    provincias: { path: '/provinciaBean', etiqueta: 'Provincias' },
    'tasas-iva': { path: '/tasaImpositiva', etiqueta: 'Tasas de IVA' },
    talonarios: { path: '/talonario', etiqueta: 'Talonarios' },
    'circuitos-contables': { path: '/circuitoContableBean', query: { activo: 1 }, etiqueta: 'Circuitos contables' }
};

/** Tope de páginas al recorrer un catálogo paginado. Evita un bucle infinito si la API miente. */
const MAX_PAGINAS = 100;
/** Máximo que acepta `/v2/clienteBean`. */
const POR_PAGINA = 100;

/**
 * Saca el arreglo de una respuesta de Xubio, que a veces viene pelado y a veces envuelto.
 * @param {any} cuerpo - Respuesta.
 * @returns {Array} Las filas.
 */
const filas = (cuerpo) => {
    if (Array.isArray(cuerpo)) return cuerpo;
    for (const k of ['items', 'data', 'content', 'resultado', 'result']) {
        if (Array.isArray(cuerpo?.[k])) return cuerpo[k];
    }
    return cuerpo ? [cuerpo] : [];
};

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

    if (!def.paginado) {
        const datos = filas(await llamar(models, { path: def.path, query: def.query }));
        return { nombre, etiqueta: def.etiqueta, total: datos.length, filas: datos };
    }

    const acumulado = [];
    for (let pagina = 1; pagina <= MAX_PAGINAS; pagina += 1) {
        const tanda = filas(await llamar(models, {
            path: def.path,
            query: { ...def.query, pagina, limitePagina: POR_PAGINA }
        }));
        acumulado.push(...tanda);
        // Una página incompleta es la última. Es el único corte que la API permite: no
        // devuelve un total ni un «hay más».
        if (tanda.length < POR_PAGINA) break;
    }
    return { nombre, etiqueta: def.etiqueta, total: acumulado.length, filas: acumulado };
};

/**
 * Normaliza un nombre para comparar: minúsculas, sin acentos y sin puntuación.
 *
 * Es a propósito conservador: no saca sufijos societarios («S.A.», «SRL») ni intenta parecidos.
 * Equiparar «Acme SA» con «Acme» es justo el tipo de acierto que un día factura al cliente
 * equivocado — y acá la clasificación «sin coincidencia» no es un fracaso, es trabajo de una
 * persona que mira dos nombres y decide.
 * @param {string} s - Nombre.
 * @returns {string} Nombre normalizado.
 */
export const normalizar = (s) => String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Cruza una lista nuestra contra una de Xubio por nombre normalizado.
 * @param {Array<{id: number, nombre: string}>} nuestros - Filas nuestras.
 * @param {Array} ajenos - Filas de Xubio.
 * @param {Function} idDe - Cómo sacar el id de una fila de Xubio.
 * @param {Function} nombreDe - Cómo sacar el nombre de una fila de Xubio.
 * @returns {{unicas: Array, ambiguas: Array, sinCoincidencia: Array, resumen: object}} Conciliación.
 */
export const conciliar = (nuestros, ajenos, idDe, nombreDe) => {
    const indice = new Map();
    for (const a of ajenos) {
        const clave = normalizar(nombreDe(a));
        if (!clave) continue;
        if (!indice.has(clave)) indice.set(clave, []);
        indice.get(clave).push({ id: idDe(a), nombre: nombreDe(a) });
    }

    const unicas = [];
    const ambiguas = [];
    const sinCoincidencia = [];
    for (const n of nuestros) {
        const candidatos = indice.get(normalizar(n.nombre)) || [];
        const fila = { id: n.id, nombre: n.nombre };
        if (candidatos.length === 1) unicas.push({ ...fila, xubio: candidatos[0] });
        else if (candidatos.length > 1) ambiguas.push({ ...fila, candidatos });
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
