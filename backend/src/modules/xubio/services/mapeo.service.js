/**
 * Módulo `xubio` — El MAPEO entre nuestras entidades y las de Xubio.
 *
 * Es el trabajo de la Fase 1: para emitir una factura, Xubio exige referencias a catálogos
 * suyos (cliente, producto, centro de costo, punto de venta, lista de precios, vendedor,
 * depósito, provincia). Acá se guarda, de cada cosa nuestra, cuál es su equivalente allá.
 *
 * Dónde vive cada pieza, y por qué:
 *  - `clientes.xubioClienteId` y `servicios.xubioProductoId` — uno a uno.
 *  - `areas.xubioCentroCostoId` — el centro de costo es POR LÍNEA, y una línea es un servicio;
 *    el servicio lo hereda de su área. Con 8 servicios en 2 áreas, mapear 2 cosas en vez de 8
 *    es menos superficie para que se desincronice.
 *  - `formas_facturacions.xubioPuntoVentaId` + `xubioCondicionDePago` — cada forma es una
 *    identidad fiscal distinta y factura con su propio punto de venta. Es la misma razón por
 *    la que un comprobante agrupa por cliente + forma.
 *  - `XubioConfig` — lo que es igual para todos los comprobantes.
 *
 * ⚠️ Guardar un mapeo NO valida contra Xubio. A propósito: validar exigiría una llamada por
 * fila y dejaría la pantalla inusable con 56 clientes. La pantalla ofrece los ids desde los
 * catálogos reales, y el que de verdad verifica si el conjunto sirve es `/xubio/preparacion`.
 */

import { conciliar, traerCatalogo } from './catalogos.service.js';

/** Condiciones de pago de Xubio (de la descripción de `condicionDePago` en su swagger). */
export const CONDICIONES_DE_PAGO = { 1: 'Cuenta corriente', 2: 'Contado' };

/**
 * Trae (o crea) la fila única de configuración global.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object>} La config.
 */
export const obtenerConfig = async (models) => {
    const [fila] = await models.XubioConfig.findOrCreate({ where: { id: 1 }, defaults: { id: 1 } });
    return fila;
};

/**
 * Guarda la configuración global.
 * @param {object} models - Modelos de la app.
 * @param {object} data - Campos a guardar.
 * @returns {Promise<object>} La config actualizada.
 */
export const guardarConfig = async (models, data) => {
    const fila = await obtenerConfig(models);
    await fila.update(data);
    return fila;
};

/**
 * Aplica un mapeo en lote sobre una tabla nuestra.
 *
 * En UNA transacción: un mapeo a medias es peor que ninguno, porque deja un conjunto que
 * `/xubio/preparacion` va a dar por bueno en parte y nadie sabe cuál parte.
 * @param {object} models - Modelos de la app.
 * @param {string} modelo - Nombre del modelo ('Cliente', 'Servicio', 'Area', 'FormaFacturacion').
 * @param {Array<object>} filas - `[{ id, ...campos }]`.
 * @param {string[]} campos - Qué campos se permiten escribir.
 * @returns {Promise<{actualizados: number}>} Cuántas filas cambiaron.
 */
export const aplicarMapeo = async (models, modelo, filas, campos) => {
    const Modelo = models[modelo];
    if (!Modelo) throw Object.assign(new Error(`Modelo desconocido: ${modelo}`), { statusCode: 500 });

    return Modelo.sequelize.transaction(async (t) => {
        let actualizados = 0;
        for (const fila of filas) {
            // Lista blanca explícita: lo que llega del navegador no elige qué columnas escribe.
            const data = {};
            for (const c of campos) if (fila[c] !== undefined) data[c] = fila[c] === null ? null : fila[c];
            if (!Object.keys(data).length) continue;
            const [n] = await Modelo.update(data, { where: { id: fila.id }, transaction: t });
            actualizados += n;
        }
        return { actualizados };
    });
};

/**
 * El estado COMPLETO del mapeo: lo nuestro, lo de Xubio y qué está apareado.
 *
 * Trae todo junto en una sola llamada porque la pantalla necesita las dos mitades para poder
 * ofrecer un selector: con el mapeo sin los catálogos, lo único que se puede mostrar es un
 * número de id.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object>} Mapeo + catálogos + sugerencias.
 */
export const estadoMapeo = async (models) => {
    const [config, clientes, servicios, areas, formas] = await Promise.all([
        obtenerConfig(models),
        models.Cliente.findAll({ where: { activo: true }, attributes: ['id', 'nombre', 'xubioClienteId'], raw: true, order: [['nombre', 'ASC']] }),
        models.Servicio.findAll({ where: { activo: true }, attributes: ['id', 'nombre', 'areaId', 'xubioProductoId'], raw: true, order: [['nombre', 'ASC']] }),
        models.Area.findAll({ where: { activo: true }, attributes: ['id', 'nombre', 'xubioCentroCostoId'], raw: true, order: [['nombre', 'ASC']] }),
        models.FormaFacturacion.findAll({ where: { activo: true }, attributes: ['id', 'nombre', 'xubioPuntoVentaId', 'xubioCondicionDePago', 'facturaConIva'], raw: true, order: [['nombre', 'ASC']] })
    ]);

    // Los catálogos de Xubio, en SERIE: su API no documenta rate limit.
    //
    // Se mandan las OPCIONES ya normalizadas (`{id, nombre}`) y no las filas crudas: cada
    // recurso de Xubio usa una clave de id distinta (`cliente_id`, `productoid`,
    // `centroDeCosto_id`, `puntoVentaId`, `listaPrecioID`…) y resolver eso del lado del
    // navegador significaba una lista de claves que se desactualiza en silencio — pasó: los
    // selectores de centro de costo y punto de venta salían VACÍOS sin ningún error.
    const catalogos = {};
    const errores = {};
    for (const nombre of ['clientes', 'productos', 'centros-costo', 'puntos-venta', 'listas-precio', 'vendedores', 'depositos', 'provincias']) {
        try {
            catalogos[nombre] = (await traerCatalogo(models, nombre)).opciones;
        } catch (e) {
            catalogos[nombre] = [];
            errores[nombre] = e.message;
        }
    }

    // Sugerencias por nombre SOLO para lo que no está mapeado todavía: una vez que alguien
    // decidió el apareo, proponerle otra cosa es ruido.
    const sinMapear = (lista, campo) => lista.filter(x => !x[campo]);
    // Las opciones ya vienen normalizadas, así que los accesores son triviales.
    const sugClientes = conciliar(sinMapear(clientes, 'xubioClienteId'), catalogos.clientes || [], c => c.id, c => c.nombre);
    const sugServicios = conciliar(sinMapear(servicios, 'xubioProductoId'), catalogos.productos || [], p => p.id, p => p.nombre);

    return {
        config,
        nuestro: { clientes, servicios, areas, formas },
        catalogos,
        sugerencias: { clientes: sugClientes, servicios: sugServicios },
        condicionesDePago: CONDICIONES_DE_PAGO,
        ...(Object.keys(errores).length ? { erroresCatalogos: errores } : {})
    };
};
