/**
 * Módulo `xubio` — FASE 2: arma el comprobante que se le mandaría a Xubio, sin mandarlo.
 *
 * Esto NO emite. Devuelve el payload exacto, campo por campo, para que una persona lo mire
 * antes de que salga un número de factura. Xubio no tiene ambiente de pruebas y un comprobante
 * mal emitido no se edita: hay que hacer una nota de crédito. La vista previa es el único
 * lugar donde el error sale gratis.
 *
 * ## De dónde sale cada campo
 *
 * Todo verificado leyendo comprobantes REALES de la empresa (`A-00002-00001360` con IVA y
 * `A-00011-00000305` sin IVA), no deducido del swagger — cuya lista de `required` incluye 25
 * de 43 campos y no es confiable.
 *
 * | Campo | De dónde |
 * |---|---|
 * | `cliente` | `clientes.xubioClienteId` |
 * | `puntoVenta`, `condicionDePago` | la forma de facturación |
 * | `provincia` | **el cliente EN XUBIO** — varía por cliente y no se replica acá |
 * | `listaDePrecio`, `deposito`, `vendedor` | `xubio_config` (global) |
 * | `producto` de cada línea | se DEDUCE (ver `producto.service.js`) |
 * | `centroDeCosto` de cada línea | el ÁREA del servicio |
 * | `precio` | el abono convertido a pesos con `precioEnPesos` + `REDONDEO_ABONOS` |
 * | `iva` | la `tasaIva` DEL PRODUCTO, no un 21 % fijo |
 *
 * ## Agrupamiento
 *
 * **Un comprobante por cliente + forma de facturación, una línea por ABONO.** Lo segundo se
 * verificó contra la factura real: sus 8 líneas llevan la descripción del abono («Amayra»,
 * «Wilson»), no el nombre del servicio — cuatro de ellas son del mismo servicio. Dos abonos del
 * mismo cliente con formas distintas NO pueden ir juntos: cada forma es una identidad fiscal
 * distinta y factura con su propio punto de venta.
 *
 * ## Los números
 *
 * `precio` es NETO y el IVA se suma aparte (verificado: precio 158100 + iva 33201 = total
 * 191301). En una línea exenta, `iva = 0` y `total = importe = precio`.
 *
 * ⚠️ **`montoExento` va en 0 incluso en las líneas exentas.** Es contraintuitivo —el nombre
 * invita a poner ahí el importe— pero es lo que tiene la factura real de monotributo, y
 * adivinarlo habría roto el total de cada comprobante sin IVA, que es casi la mitad de ellos.
 *
 * ⚠️ **El IVA sale de la tasa del PRODUCTO.** Hardcodear 21 % habría cobrado IVA en las líneas
 * exentas. `Iva Exento` ni siquiera trae la clave `porcentaje` en el catálogo de Xubio, así que
 * se cae a 0 explícitamente en vez de dar `NaN`.
 */

import { Op } from 'sequelize';
import { getAppConfigNumber } from '../../../kernel/index.js';
import { traerCatalogo } from './catalogos.service.js';
import { resolverProductos } from './producto.service.js';
import { obtenerConfig } from './mapeo.service.js';
import { puntosDeVenta, PATH_MANUAL } from './puntoVenta.service.js';
import { asignador, cargarSeries } from './numeracion.service.js';

/** Tipo de comprobante: 1 = Factura. */
const TIPO_FACTURA = 1;

/** Moneda del comprobante. Se factura TODO en pesos, por decisión del negocio. */
const MONEDA_PESOS = { ID: -2, id: -2, nombre: 'Pesos Argentinos', codigo: 'PESOS_ARGENTINOS' };

/** Redondeo a 2 decimales sin el error de coma flotante de `toFixed` encadenado. */
const dos = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Referencia a una entidad de Xubio. Manda las DOS claves porque su API usa las dos. */
const ref = (id) => (id == null ? null : { ID: Number(id), id: Number(id) });

/**
 * Saca del objeto las claves que quedaron en `null`.
 *
 * ⚠️ **Mandar `"vendedor": null` no es lo mismo que no mandar `vendedor`.** Un comprobante
 * REAL de Xubio —mirado en el detalle, no en el listado— no trae esa clave en absoluto, y el
 * único recurso de su API que responde 401 es justamente `/vendedorBean` (con un stack trace
 * de Java, o sea un error funcional disfrazado de problema de auth). Con la clave presente en
 * null, su deserializador intenta resolver una entidad que no existe y revienta en ese mismo
 * camino: el POST devolvía **401 sin crear nada**.
 *
 * La regla general es la correcta igual: a una API que modela entidades se le omite lo que no
 * se tiene, no se le manda un hueco.
 * @param {object} obj - El objeto a limpiar.
 * @returns {object} El mismo objeto sin las claves en null.
 */
const sinNulos = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null));

/**
 * Clave idempotente del comprobante.
 *
 * ⚠️ **La protección contra duplicados tiene que ser NUESTRA.** `GET /comprobanteVentaBean`
 * solo filtra por fechas, así que no se puede preguntar «¿ya emití esto?». Esta clave es
 * determinista (mismo lote + mismo período = misma clave) y viaja en `externalId`; que Xubio
 * además rechace un `externalId` repetido es algo **a probar**, no a suponer.
 * @param {object} grupo - `{ clienteId, formaId }`.
 * @param {number} anio - Año del período.
 * @param {number} mes - Mes del período.
 * @returns {string} La clave.
 */
export const externalIdDe = ({ clienteId, formaId }, anio, mes) =>
    `SI-${anio}${String(mes).padStart(2, '0')}-C${clienteId}-F${formaId}`;

/**
 * Porcentaje de IVA de un producto, según su tasa.
 * @param {object} producto - Fila cruda del catálogo de productos.
 * @param {Map} tasas - Id de tasa → porcentaje.
 * @returns {number} El porcentaje (0 si es exento).
 */
const porcentajeIva = (producto, tasas) => {
    const id = producto?.tasaIva?.id ?? producto?.tasaIva?.ID;
    if (id == null) return 0;
    // `Iva Exento` NO trae la clave `porcentaje`: sin este `?? 0` el cálculo daría NaN y el
    // total del comprobante saldría vacío en vez de fallar fuerte.
    return Number(tasas.get(Number(id)) ?? 0);
};

/**
 * Texto de la línea de la factura: qué se cobra y, si el abono no es de precio fijo, cómo se
 * llegó a ese monto.
 *
 * Se recorta a 255 porque es lo que admite el snapshot que se guarda de cada facturación, y
 * un texto que viaja a Xubio entero pero se guarda cortado dejaría la factura y nuestro
 * registro diciendo cosas distintas.
 * @param {object} abono - Abono.
 * @param {object} [servicio] - Servicio del abono (respaldo si no hay descripción).
 * @param {string|null} detalle - Detalle de la tarifa, o null si el abono es de precio fijo.
 * @returns {string} La descripción de la línea.
 */
const lineaDescripcion = (abono, servicio, detalle) => {
    const base = abono?.descripcion?.trim() || servicio?.nombre || '';
    return [base, detalle].filter(Boolean).join(' — ').slice(0, 255);
};

/**
 * Arma los comprobantes de un lote de abonos, sin emitir nada.
 * @param {object} models - Modelos de la app.
 * @param {object} opciones - `{ abonoIds, anio, mes, fecha }`.
 * @returns {Promise<object>} Comprobantes, totales y lo que falta.
 */
export const armarComprobantes = async (models, { abonoIds, anio, mes, fecha = null }) => {
    const hoy = fecha || new Date().toISOString().slice(0, 10);

    const abonos = await models.Abono.findAll({
        where: { id: { [Op.in]: abonoIds } },
        attributes: ['id', 'descripcion', 'clienteId', 'servicioId', 'formaFacturacionId', 'moneda', 'precio',
            'xubioProductoId', 'tipo', 'cantidad', 'cantidadMinima', 'etiquetaCantidad'],
        raw: true
    });

    // La tabla de precios de los abonos escalonados, en UNA consulta aparte y no como include:
    // el `raw: true` de arriba aplanaría el hasMany y multiplicaría los abonos por sus tramos.
    // Solo se usa para redactar la línea; el MONTO ya está calculado en `abonos.precio`.
    const tramosPorAbono = new Map();
    if (models.AbonoTramo) {
        const filasTramos = await models.AbonoTramo.findAll({
            where: { abonoId: { [Op.in]: abonoIds } },
            order: [['orden', 'ASC'], ['id', 'ASC']],
            raw: true
        });
        for (const t of filasTramos) {
            if (!tramosPorAbono.has(t.abonoId)) tramosPorAbono.set(t.abonoId, []);
            tramosPorAbono.get(t.abonoId).push(t);
        }
    }

    const idsDe = (campo) => [...new Set(abonos.map(a => a[campo]).filter(v => v != null))];
    const [clientes, servicios, formas, config, cotizacion, redondeo] = await Promise.all([
        models.Cliente.findAll({ where: { id: { [Op.in]: idsDe('clienteId') } }, attributes: ['id', 'nombre', 'xubioClienteId'], raw: true }),
        models.Servicio.findAll({ where: { id: { [Op.in]: idsDe('servicioId') } }, attributes: ['id', 'nombre', 'areaId', 'xubioProductoId'], raw: true }),
        models.FormaFacturacion.findAll({ where: { id: { [Op.in]: idsDe('formaFacturacionId') } }, attributes: ['id', 'nombre', 'xubioPuntoVentaId', 'xubioCondicionDePago', 'facturaConIva'], raw: true }),
        obtenerConfig(models),
        getAppConfigNumber(models, 'COTIZACION_DOLAR'),
        getAppConfigNumber(models, 'REDONDEO_ABONOS')
    ]);

    const areas = await models.Area.findAll({
        where: { id: { [Op.in]: [...new Set(servicios.map(s => s.areaId).filter(v => v != null))] } },
        attributes: ['id', 'nombre', 'xubioCentroCostoId'],
        raw: true
    });

    // Los catálogos de Xubio, en serie: su API no documenta rate limit y el resto del módulo
    // ya los recorre así.
    // ⚠️ Import DIFERIDO de `precioEnPesos`: estático sería un ciclo (el módulo `abonos`
    // ya depende de `formas-facturacion`, que a su vez usa esta misma función por la misma
    // vía). Se importa en vez de copiar la fórmula porque la regla no es obvia —redondea CADA
    // abono al convertirlo y recién después suma— y con dos copias la misma empresa daría dos
    // totales distintos en dos pantallas.
    const { precioEnPesos, detalleAbono } = await import('../../abonos/services/abono.service.js');

    const { resueltos, faltantes } = await resolverProductos(models, abonos, servicios, formas);
    const pvPorId = await puntosDeVenta(models);

    const { filas: productosXubio } = await traerCatalogo(models, 'productos');
    const { filas: clientesXubio } = await traerCatalogo(models, 'clientes');
    const { filas: tasasXubio } = await traerCatalogo(models, 'tasas-iva');

    const tasas = new Map(tasasXubio.map(t => [Number(t.ID ?? t.id), Number(t.porcentaje ?? 0)]));
    const prodPorId = new Map(productosXubio.map(p => [Number(p.productoid ?? p.id), p]));
    const cliXubioPorId = new Map(clientesXubio.map(c => [Number(c.cliente_id), c]));
    const porAbono = new Map(resueltos.map(r => [r.abonoId, r]));
    const servPorId = new Map(servicios.map(s => [s.id, s]));
    const areaPorId = new Map(areas.map(a => [a.id, a]));
    const cliPorId = new Map(clientes.map(c => [c.id, c]));
    const formaPorId = new Map(formas.map(f => [f.id, f]));

    // El número de comprobante lo tenemos que poner NOSOTROS en los puntos de venta que
    // numeran a mano (ver `numeracion.service.js`). Va DESPUÉS de `cliXubioPorId` porque la
    // letra sale, en segunda instancia, de la categoría fiscal del cliente EN XUBIO. Se lee el
    // historial una sola vez por lote, y solo si algún comprobante lo necesita: es un pedido
    // más a su API, y la mayoría de los lotes no lo precisan.
    const hayManuales = formas.some(f => pvPorId.get(Number(f.xubioPuntoVentaId))?.path === PATH_MANUAL);
    const numerar = hayManuales ? asignador(await cargarSeries(models, cliXubioPorId)) : null;

    // Agrupar: un comprobante por cliente + forma.
    const grupos = new Map();
    for (const abono of abonos) {
        const clave = `${abono.clienteId}|${abono.formaFacturacionId}`;
        if (!grupos.has(clave)) grupos.set(clave, { clienteId: abono.clienteId, formaId: abono.formaFacturacionId, abonos: [] });
        grupos.get(clave).abonos.push(abono);
    }

    const comprobantes = [];
    for (const grupo of grupos.values()) {
        const cliente = cliPorId.get(grupo.clienteId);
        const forma = formaPorId.get(grupo.formaId);
        const cliXubio = cliente?.xubioClienteId != null ? cliXubioPorId.get(Number(cliente.xubioClienteId)) : null;
        const pv = forma?.xubioPuntoVentaId != null ? pvPorId.get(Number(forma.xubioPuntoVentaId)) : null;

        // El número, cuando lo tiene que poner el sistema. `null` si lo pone Xubio.
        const num = numerar && pv?.path === PATH_MANUAL
            ? numerar({
                clienteXubioId: cliente?.xubioClienteId,
                categoria: cliXubio?.categoriaFiscal?.nombre ?? null,
                pv: pv?.numero,
                puntoVentaNombre: pv?.nombre
            })
            : null;

        const lineas = [];
        for (const abono of grupo.abonos) {
            const resuelto = porAbono.get(abono.id);
            // Un abono sin producto resuelto ya está en `faltantes` y lo frena el portón:
            // no se arma una línea a medias, que sería una factura con un renglón de menos.
            if (!resuelto) continue;

            const servicio = servPorId.get(abono.servicioId);
            const area = servicio?.areaId != null ? areaPorId.get(servicio.areaId) : null;
            const producto = prodPorId.get(Number(resuelto.productoId));

            const precio = dos(precioEnPesos(abono, cotizacion, redondeo));
            const pct = porcentajeIva(producto, tasas);
            const iva = dos(precio * pct / 100);

            lineas.push({
                abonoId: abono.id,
                // La descripción del abono es lo que la empresa pone hoy en la línea. Si está
                // vacía cae al nombre del servicio: una línea sin texto en la factura del
                // cliente no dice qué le están cobrando.
                //
                // En un abono por usuario o por plan se le suma CÓMO se llegó al monto
                // («15 usuarios × USD 8», «Plan Pro»). El producto de Xubio sigue saliendo
                // del monto total, así que sin este texto la factura mostraría un número que
                // el cliente no puede verificar contra lo que tiene contratado.
                descripcion: lineaDescripcion(abono, servicio, detalleAbono(abono, tramosPorAbono.get(abono.id) ?? [])),
                productoId: resuelto.productoId,
                productoNombre: resuelto.nombre,
                via: resuelto.via,
                sinIva: !!resuelto.sinIva,
                porcentajeIva: pct,
                monedaOrigen: abono.moneda,
                precioOrigen: Number(abono.precio),
                centroDeCostoId: area?.xubioCentroCostoId ?? null,
                centroDeCostoNombre: area?.nombre ?? null,
                precio,
                iva,
                total: dos(precio + iva)
            });
        }

        const gravado = dos(lineas.reduce((a, l) => a + l.precio, 0));
        const impuestos = dos(lineas.reduce((a, l) => a + l.iva, 0));

        comprobantes.push({
            clienteId: grupo.clienteId,
            clienteNombre: cliente?.nombre ?? '—',
            formaId: grupo.formaId,
            formaNombre: forma?.nombre ?? '—',
            provinciaNombre: cliXubio?.provincia?.nombre ?? null,
            lineas,
            totales: { gravado, impuestos, total: dos(gravado + impuestos) },
            // Con qué endpoint se crea depende del MODO DE NUMERACIÓN del punto de venta.
            // Ver `puntoVenta.service.js`: el portón ya bloqueó los que no se pueden usar.
            path: pv?.path ?? null,
            puntoVentaNombre: pv?.nombre ?? null,
            // Qué número se le va a poner, de dónde sale la letra, y si no se pudo, por qué.
            numeroDocumento: num?.numero ?? null,
            numeroOrigen: num?.origen ?? null,
            numeroFalta: num?.falta ?? null,
            // Si el punto de venta no emite factura electrónica con Xubio, el comprobante
            // queda SIN CAE — existe en la contabilidad pero no tiene validez fiscal.
            pideCae: !!pv?.electronico,
            payload: sinNulos({
                externalId: externalIdDe(grupo, anio, mes),
                cliente: ref(cliente?.xubioClienteId),
                tipo: TIPO_FACTURA,
                fecha: hoy,
                // Obligatoria cuando la condición de pago NO es contado (1 = cuenta corriente).
                fechaVto: hoy,
                puntoVenta: ref(forma?.xubioPuntoVentaId),
                condicionDePago: forma?.xubioCondicionDePago ?? null,
                // Solo en los puntos de venta que numeran a mano. En los automáticos la clave
                // ni siquiera viaja: mandarla sería pisarle la numeración a Xubio.
                numeroDocumento: num?.numero ?? null,
                moneda: MONEDA_PESOS,
                cotizacion: 1,
                deposito: ref(config.depositoId),
                // Sale del PUNTO DE VENTA, no de una configuración global: en esta cuenta
                // WEBSERVICES va por el circuito «default» y los de sucursal por «sucursal».
                circuitoContable: ref(pv?.circuitoContableId),
                listaDePrecio: ref(config.listaPrecioId),
                cotizacionListaDePrecio: 1,
                descripcion: '',
                // ⚠️ La línea manda `precio` y NADA MÁS de plata: **importe, IVA y total los
                // calcula Xubio**. Mandárselos sería pelearle el cálculo al que después emite
                // el CAE, y si no coinciden gana el suyo igual. Nuestros números siguen a la
                // vista en la vista previa, y la emisión los COMPARA contra lo que Xubio
                // devuelve: si difieren, es que la deducción del producto está mal.
                transaccionProductoItems: lineas.map(l => sinNulos({
                    producto: ref(l.productoId),
                    centroDeCosto: ref(l.centroDeCostoId),
                    deposito: ref(config.depositoId),
                    descripcion: l.descripcion,
                    cantidad: 1,
                    precio: l.precio,
                    porcentajeDescuento: 0
                }))
            })
        });
    }

    const totales = {
        comprobantes: comprobantes.length,
        lineas: comprobantes.reduce((a, c) => a + c.lineas.length, 0),
        gravado: dos(comprobantes.reduce((a, c) => a + c.totales.gravado, 0)),
        impuestos: dos(comprobantes.reduce((a, c) => a + c.totales.impuestos, 0)),
        total: dos(comprobantes.reduce((a, c) => a + c.totales.total, 0))
    };

    return {
        periodo: { anio, mes },
        fecha: hoy,
        // Un número convertido sin decir a qué cambio no se puede verificar.
        cotizacion,
        redondeo,
        comprobantes,
        totales,
        abonosSinProducto: faltantes
    };
};
