/**
 * Módulo `xubio` — EL PORTÓN: decide si se puede emitir o no.
 *
 * Regla del negocio, innegociable: **si falta mapear algo, no se factura.** Un comprobante
 * emitido con un dato mal no se corrige editándolo — hay que hacer una nota de crédito, y para
 * entonces el número ya salió. Entre no facturar hoy y facturar mal, no facturar siempre gana.
 *
 * Por eso esta validación vive en el SERVIDOR y en UN solo lugar: la pantalla la muestra, pero
 * cuando exista la emisión va a llamar a esta misma función. Una validación que solo vive en el
 * frontend es una sugerencia, no un portón.
 *
 * ## Dos niveles, y la diferencia importa
 *
 * **BLOQUEANTE** — sin esto no se puede ni armar el payload: no hay con qué llenar el campo.
 * Son los mapeos de entidades: cliente, producto, centro de costo, punto de venta y condición
 * de pago.
 *
 * **ADVERTENCIA** — el swagger de Xubio los marca `required`, pero su lista no es confiable:
 * incluye 25 de 43 campos, entre ellos `cantComprobantesEmitidos` y `mailEstado`, lo que delata
 * una generación automática desde el bean de Java y no una curaduría. Además la empresa factura
 * hoy desde la interfaz de Xubio **sin ningún vendedor cargado** (su endpoint ni siquiera
 * responde), así que al menos ese no puede ser obligatorio de verdad.
 *
 * ⚠️ **Esto se resuelve con UNA factura de prueba, no discutiendo el swagger.** Xubio no tiene
 * ambiente de pruebas, así que esa prueba va a ser contra la empresa real y hay que hacerla a
 * propósito, una vez, antes de la primera emisión masiva. Si resulta que sí los exige, mover
 * una pieza de `advertencia` a `bloqueante` es cambiar una palabra acá.
 *
 * Medido contra una factura real (2026-12-09): el comprobante **no trae `vendedor` ni como
 * clave**, así que ése no es obligatorio; `listaDePrecio` y `deposito` sí vienen cargados, con
 * lo que parecen ser los valores por defecto de la cuenta.
 *
 * ⚠️ **La provincia NO es global y por eso no está en esta lista**: es del cliente (uno de
 * Rosario factura «Santa Fe», uno de CABA factura «Ciudad Autónoma de Buenos Aires»). Tampoco
 * se guarda: el `clienteBean` de Xubio ya la trae, así que se lee de ahí al emitir — igual que
 * los CUIT, que tampoco se replican acá. Lo que sí se valida, en la capa profunda, es que el
 * cliente mapeado la tenga cargada allá.
 *
 * ## Dos capas: local y profunda
 *
 * La validación LOCAL mira solo nuestras columnas de mapeo y no habla con nadie. Es la que usa
 * `/xubio/preparacion`, que a propósito funciona sin credenciales: lo que más se mira —«¿cuánto
 * falta mapear?»— no puede depender de que un tercero responda.
 *
 * La capa PROFUNDA (`profundo: true`) resuelve además **el producto de cada línea** contra el
 * catálogo de Xubio, porque el producto no es un mapeo: se deduce del servicio + el monto en
 * dólares del abono (ver `producto.service.js`). Eso exige credenciales y una llamada a su API,
 * así que no corre en la pantalla de mapeo — pero **sí en la emisión**, donde es obligatoria:
 * un abono cuyo producto no existe no se puede facturar, y es un caso real (hay abonos cuyo
 * monto no tiene producto creado en Xubio).
 */

import { Op } from 'sequelize';
import { obtenerConfig } from './mapeo.service.js';
import { resolverProductos } from './producto.service.js';
import { traerCatalogo } from './catalogos.service.js';
import { motivoNoEmitible, puntosDeVenta } from './puntoVenta.service.js';

/** Qué falta en la configuración global, y con qué nivel. */
const PIEZAS_GLOBALES = [
    { pieza: 'listaDePrecio', campo: 'listaPrecioId', nivel: 'advertencia' },
    { pieza: 'vendedor', campo: 'vendedorId', nivel: 'advertencia' },
    { pieza: 'deposito', campo: 'depositoId', nivel: 'advertencia' }
];

/**
 * Valida los mapeos de ENTIDAD, acotado a un conjunto de abonos o a todo lo activo.
 *
 * Acotar importa: exigir que los 56 clientes estén mapeados para poder facturarle a 10 sería
 * un portón que nunca se abre. Lo que tiene que estar mapeado es lo que ESTA facturación toca.
 * @param {object} models - Modelos de la app.
 * @param {number[]|null} abonoIds - Abonos a facturar, o null para mirar todo lo activo.
 * @returns {Promise<object[]>} Una entrada por pieza, con lo que falta nombrado.
 */
const piezasDeEntidad = async (models, abonoIds = null) => {
    const where = abonoIds?.length
        ? { id: { [Op.in]: abonoIds } }
        : { activo: true };

    const abonos = await models.Abono.findAll({
        where,
        attributes: ['id', 'clienteId', 'servicioId', 'formaFacturacionId'],
        raw: true
    });

    const unicos = (campo) => [...new Set(abonos.map(a => a[campo]).filter(v => v != null))];

    const [clientes, servicios, formas] = await Promise.all([
        models.Cliente.findAll({ where: { id: { [Op.in]: unicos('clienteId') } }, attributes: ['id', 'nombre', 'xubioClienteId'], raw: true }),
        models.Servicio.findAll({ where: { id: { [Op.in]: unicos('servicioId') } }, attributes: ['id', 'nombre', 'areaId', 'xubioProductoId'], raw: true }),
        models.FormaFacturacion.findAll({ where: { id: { [Op.in]: unicos('formaFacturacionId') } }, attributes: ['id', 'nombre', 'xubioPuntoVentaId', 'xubioCondicionDePago'], raw: true })
    ]);

    // El centro de costo sale del ÁREA del servicio, así que solo importan las áreas que esos
    // servicios usan. Un servicio SIN área tampoco se puede facturar: no habría de dónde sacarlo.
    const areaIds = [...new Set(servicios.map(s => s.areaId).filter(v => v != null))];
    const areas = await models.Area.findAll({ where: { id: { [Op.in]: areaIds } }, attributes: ['id', 'nombre', 'xubioCentroCostoId'], raw: true });
    const sinArea = servicios.filter(s => s.areaId == null);

    /**
     * Arma la entrada de una pieza listando lo que falta POR NOMBRE.
     * @param {string} pieza - Nombre del campo del comprobante.
     * @param {string} donde - En el comprobante o en cada línea.
     * @param {Array} filas - Filas a revisar.
     * @param {string} campo - Columna del mapeo.
     * @param {string} [nota] - Aclaración.
     * @returns {object} La pieza.
     */
    const pieza = (pieza_, donde, filas, campo, nota) => {
        const faltantes = filas.filter(f => f[campo] == null);
        return {
            pieza: pieza_,
            donde,
            nivel: 'bloqueante',
            total: filas.length,
            mapeados: filas.length - faltantes.length,
            faltan: faltantes.length,
            listo: faltantes.length === 0,
            // Los nombres, no los ids: «falta mapear Acto Medico» se puede accionar;
            // «faltan 3 clientes» obliga a ir a buscar cuáles.
            faltantes: faltantes.map(f => f.nombre),
            ...(nota ? { nota } : {})
        };
    };

    const resultado = [
        pieza('cliente', 'comprobante', clientes, 'xubioClienteId'),
        pieza('productoBase', 'cada línea', servicios, 'xubioProductoId',
            'es la RAÍZ del nombre: el producto final se deduce sumándole el monto en USD'),
        pieza('centroDeCosto', 'cada línea', areas, 'xubioCentroCostoId', 'sale del ÁREA del servicio'),
        pieza('puntoVenta', 'comprobante', formas, 'xubioPuntoVentaId', 'sale de la forma de facturación'),
        pieza('condicionDePago', 'comprobante', formas, 'xubioCondicionDePago', 'sale de la forma de facturación')
    ];

    // Un servicio sin área es un bloqueante distinto: no es que falte mapear el centro de
    // costo, es que no hay área de la que sacarlo. Se reporta aparte para que el mensaje diga
    // qué hacer (asignarle un área) y no «mapeá el centro de costo» sobre algo que no existe.
    if (sinArea.length) {
        resultado.push({
            pieza: 'servicioSinArea',
            donde: 'cada línea',
            nivel: 'bloqueante',
            total: servicios.length,
            mapeados: servicios.length - sinArea.length,
            faltan: sinArea.length,
            listo: false,
            faltantes: sinArea.map(s => s.nombre),
            nota: 'el centro de costo sale del área: sin área no hay de dónde sacarlo'
        });
    }

    return resultado;
};

/**
 * Valida la configuración global (las piezas de nivel advertencia).
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object[]>} Una entrada por pieza global.
 */
const piezasGlobales = async (models) => {
    const config = await obtenerConfig(models);
    return PIEZAS_GLOBALES.map(({ pieza, campo, nivel }) => ({
        pieza,
        donde: 'comprobante',
        nivel,
        total: 1,
        mapeados: config[campo] ? 1 : 0,
        faltan: config[campo] ? 0 : 1,
        listo: !!config[campo],
        faltantes: config[campo] ? [] : ['configuración global'],
        nota: 'el swagger lo pide, pero no está verificado que la API lo exija'
    }));
};

/**
 * Resuelve el producto de cada línea contra el catálogo de Xubio y lo devuelve como una pieza
 * más, para que el veredicto sea uno solo.
 *
 * Va aparte de `piezasDeEntidad` porque es la única parte de la validación que necesita hablar
 * con Xubio, y mezclarlas haría que toda la pantalla de mapeo dependiera de que su API responda.
 * @param {object} models - Modelos de la app.
 * @param {number[]|null} abonoIds - Abonos a facturar.
 * @returns {Promise<object>} La pieza `productoLinea`, con el detalle de lo resuelto.
 */
const piezaProductoDeLinea = async (models, abonoIds = null) => {
    const where = abonoIds?.length ? { id: { [Op.in]: abonoIds } } : { activo: true };
    const abonos = await models.Abono.findAll({
        where,
        attributes: ['id', 'descripcion', 'servicioId', 'formaFacturacionId', 'moneda', 'precio', 'xubioProductoId'],
        raw: true
    });
    const servicioIds = [...new Set(abonos.map(a => a.servicioId).filter(v => v != null))];
    const formaIds = [...new Set(abonos.map(a => a.formaFacturacionId).filter(v => v != null))];
    const [servicios, formas] = await Promise.all([
        models.Servicio.findAll({
            where: { id: { [Op.in]: servicioIds } },
            attributes: ['id', 'nombre', 'xubioProductoId'],
            raw: true
        }),
        // `facturaConIva` decide si la línea lleva el producto «SIN IVA»: sin esto, los 30
        // abonos activos que salen por monotributo o sucursal se facturarían con IVA.
        models.FormaFacturacion.findAll({
            where: { id: { [Op.in]: formaIds } },
            attributes: ['id', 'nombre', 'facturaConIva'],
            raw: true
        })
    ]);

    const { resueltos, faltantes, duplicados } = await resolverProductos(models, abonos, servicios, formas);
    return {
        pieza: 'productoLinea',
        donde: 'cada línea',
        nivel: 'bloqueante',
        total: abonos.length,
        mapeados: resueltos.length,
        faltan: faltantes.length,
        listo: faltantes.length === 0,
        // El nombre del abono Y lo que se buscó: «falta el producto de Berkana» no alcanza
        // para accionar, «buscó "Abono Desarrollo Sitio web 50"» dice qué crear en Xubio.
        faltantes: faltantes.map(f => `${f.falta} (buscó «${f.buscado}»)`),
        detalle: { resueltos, faltantes },
        nota: 'el producto se deduce del servicio + el monto en USD; se puede fijar por abono',
        ...(duplicados.length ? { avisoDuplicados: duplicados } : {})
    };
};

/**
 * ¿Los clientes de este lote tienen PROVINCIA cargada en Xubio?
 *
 * La provincia del comprobante sale del cliente y no se guarda acá: el `clienteBean` de Xubio
 * ya la trae. Lo que puede faltar, entonces, no es un mapeo nuestro sino un dato de ellos.
 *
 * ⚠️ **Es ADVERTENCIA y no bloqueante**, a diferencia del resto. Dos razones: entra en el mismo
 * tier de «el swagger lo pide pero no está verificado que la API lo exija», y además es
 * plausible que Xubio la complete sola desde el cliente al recibir el POST — que es exactamente
 * lo que haríamos nosotros a mano. Lo resuelve la factura de prueba; si resulta que sí la
 * exige, cambiar `nivel` acá la promueve. Mientras tanto se NOMBRA a los clientes, porque el
 * arreglo es cargarles la provincia en Xubio y para eso hay que saber cuáles son.
 * @param {object} models - Modelos de la app.
 * @param {number[]|null} abonoIds - Abonos a facturar.
 * @returns {Promise<object>} La pieza `provinciaCliente`.
 */
const piezaProvinciaCliente = async (models, abonoIds = null) => {
    const where = abonoIds?.length ? { id: { [Op.in]: abonoIds } } : { activo: true };
    const abonos = await models.Abono.findAll({ where, attributes: ['clienteId'], raw: true });
    const clienteIds = [...new Set(abonos.map(a => a.clienteId).filter(v => v != null))];
    const clientes = await models.Cliente.findAll({
        where: { id: { [Op.in]: clienteIds } },
        attributes: ['id', 'nombre', 'xubioClienteId'],
        raw: true
    });

    // `filas` y no `opciones`: la provincia es un campo crudo del cliente de Xubio y la
    // normalización a `{id, nombre}` justamente lo descarta.
    const { filas } = await traerCatalogo(models, 'clientes');
    const porId = new Map(filas.map(c => [Number(c.cliente_id), c]));

    const mapeados = clientes.filter(c => c.xubioClienteId != null);
    const sinProvincia = mapeados.filter(c => {
        const x = porId.get(Number(c.xubioClienteId));
        return !x?.provincia || x.provincia.id == null;
    });

    return {
        pieza: 'provinciaCliente',
        donde: 'comprobante',
        nivel: 'advertencia',
        total: mapeados.length,
        mapeados: mapeados.length - sinProvincia.length,
        faltan: sinProvincia.length,
        listo: sinProvincia.length === 0,
        faltantes: sinProvincia.map(c => c.nombre),
        nota: 'la provincia ya no viaja en el comprobante: la pone Xubio desde el cliente, '
            + 'así que a éstos hay que cargársela ALLÁ'
    };
};

/**
 * ¿Los puntos de venta de este lote se pueden usar para emitir por API?
 *
 * Es BLOQUEANTE y no una advertencia porque es la diferencia entre que la factura salga y que
 * no salga: el modo de numeración del punto de venta decide con qué endpoint se crea, y
 * mandarla por el que no es devuelve un error (lo dijo Xubio al rechazar la primera emisión
 * real). Hoy se emite solo por puntos de venta con numeración **automática**; los de
 * numeración manual necesitan que alguien ponga el número de comprobante, y de eso este
 * sistema no tiene fuente.
 *
 * ⚠️ Se valida por FORMA de facturación y no por abono: el punto de venta vive en la forma, y
 * nombrar «32 abonos» cuando el problema son 3 formas manda a revisar la lista equivocada.
 * @param {object} models - Modelos de la app.
 * @param {number[]|null} abonoIds - Abonos a facturar.
 * @returns {Promise<object>} La pieza `puntoVentaEmitible`.
 */
const piezaPuntoVentaEmitible = async (models, abonoIds = null) => {
    const where = abonoIds?.length ? { id: { [Op.in]: abonoIds } } : { activo: true };
    const abonos = await models.Abono.findAll({ where, attributes: ['formaFacturacionId'], raw: true });
    const formaIds = [...new Set(abonos.map(a => a.formaFacturacionId).filter(v => v != null))];
    const formas = await models.FormaFacturacion.findAll({
        where: { id: { [Op.in]: formaIds } },
        attributes: ['id', 'nombre', 'xubioPuntoVentaId'],
        raw: true
    });

    const mapa = await puntosDeVenta(models);
    const problemas = [];
    for (const f of formas) {
        // Que la forma NO tenga punto de venta ya lo dice la pieza `puntoVenta`; acá se mira
        // solo si el que tiene sirve, para no contar el mismo problema dos veces.
        if (f.xubioPuntoVentaId == null) continue;
        const motivo = motivoNoEmitible(mapa.get(Number(f.xubioPuntoVentaId)), f.xubioPuntoVentaId);
        if (motivo) problemas.push(`${f.nombre}: ${motivo}`);
    }

    const conPv = formas.filter(f => f.xubioPuntoVentaId != null);
    return {
        pieza: 'puntoVentaEmitible',
        donde: 'forma de facturación',
        nivel: 'bloqueante',
        total: conPv.length,
        mapeados: conPv.length - problemas.length,
        faltan: problemas.length,
        listo: problemas.length === 0,
        faltantes: problemas,
        nota: 'el modo de numeración del punto de venta decide con qué endpoint se crea la '
            + 'factura; el número lo asigna Xubio en los dos casos'
    };
};

/**
 * ¿Se puede emitir? La respuesta completa, con el porqué.
 * @param {object} models - Modelos de la app.
 * @param {number[]|null} abonoIds - Abonos a facturar, o null para todo lo activo.
 * @param {object} [opciones] - `{ profundo }` para resolver también el producto de cada línea.
 * @returns {Promise<object>} Veredicto, piezas y qué falta.
 */
export const validarEmision = async (models, abonoIds = null, { profundo = false } = {}) => {
    const [entidad, globales] = await Promise.all([
        piezasDeEntidad(models, abonoIds),
        piezasGlobales(models)
    ]);
    const piezas = [...entidad, ...globales];

    // La capa profunda va DESPUÉS y solo si lo local ya cerró: si el servicio ni siquiera
    // tiene producto base, resolver el tier no puede dar nada útil y sería una llamada a
    // Xubio para confirmar algo que ya sabemos.
    if (profundo && !entidad.some(p => p.pieza === 'productoBase' && !p.listo)) {
        // En serie y no en paralelo: las dos leen catálogos de Xubio, que no documenta rate
        // limit — el resto del módulo ya los recorre así.
        piezas.push(await piezaProductoDeLinea(models, abonoIds));
        piezas.push(await piezaProvinciaCliente(models, abonoIds));
        piezas.push(await piezaPuntoVentaEmitible(models, abonoIds));
    }

    const bloqueantes = piezas.filter(p => p.nivel === 'bloqueante' && !p.listo);
    const advertencias = piezas.filter(p => p.nivel === 'advertencia' && !p.listo);

    return {
        // El veredicto es UNO y es booleano a propósito: quien emite pregunta esto y nada más.
        puedeEmitir: bloqueantes.length === 0,
        alcance: abonoIds?.length ? `${abonoIds.length} abono(s)` : 'todos los abonos activos',
        piezas,
        bloqueantes: bloqueantes.map(p => ({ pieza: p.pieza, faltan: p.faltan, faltantes: p.faltantes })),
        advertencias: advertencias.map(p => ({ pieza: p.pieza, nota: p.nota })),
        // ⚠️ «Falta mapear» no vale para todos los bloqueantes: `puntoVentaEmitible` está
        // mapeado y aun así no sirve, y mandar a mapear algo que ya está mapeado es la clase
        // de mensaje que hace perder una tarde.
        motivo: bloqueantes.length
            ? bloqueantes.map(p => (p.pieza === 'puntoVentaEmitible'
                ? `no se puede emitir por ${p.faltan} forma(s) de facturación`
                : `falta mapear ${p.pieza} (${p.faltan})`)).join(', ')
            : null
    };
};

/**
 * Lanza si no se puede emitir. Es el portón que va a usar la emisión de la Fase 3.
 *
 * Existe aparte de `validarEmision` para que el camino de escritura no pueda «olvidarse» de
 * mirar el booleano: llamar a esto es la única forma de seguir.
 * @param {object} models - Modelos de la app.
 * @param {number[]|null} abonoIds - Abonos a facturar.
 * @returns {Promise<object>} La validación, si pasó.
 * @throws {Error} 409 con el detalle de lo que falta.
 */
export const exigirMapeoCompleto = async (models, abonoIds = null) => {
    // `profundo: true` SIEMPRE acá: el producto de cada línea no es un mapeo que se pueda
    // mirar en una pantalla, hay que resolverlo contra el catálogo, y emitir sin él es
    // justamente facturar con el producto equivocado.
    const v = await validarEmision(models, abonoIds, { profundo: true });
    if (!v.puedeEmitir) {
        // El qué-hacer depende de QUÉ falta, y decir «completá el mapeo» cuando lo que falta
        // es un producto de Xubio manda a la persona a una pantalla donde no está la solución.
        const todos = (pieza) => v.bloqueantes.every(b => b.pieza === pieza);
        const comoArreglarlo = todos('productoLinea')
            ? 'Creá ese producto en Xubio, o fijale el producto a ese abono.'
            : todos('puntoVentaEmitible')
                // Acá NO se manda a mapear: el punto de venta está mapeado y el problema es
                // cómo está configurado EN XUBIO. El detalle de cada forma va en `faltantes`.
                ? `Revisá el punto de venta en Xubio: ${v.bloqueantes.flatMap(b => b.faltantes).join(' · ')}`
                : 'Completá el mapeo en Configuración → Xubio.';
        const e = new Error(`No se puede facturar: ${v.motivo}. ${comoArreglarlo}`);
        e.statusCode = 409;
        e.detalle = v.bloqueantes;
        throw e;
    }
    return v;
};
