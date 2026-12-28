/**
 * Service del módulo `abonos` — TODA la lógica de negocio y el acceso a datos.
 *
 * Reglas preservadas del sistema legado (../analisis_app_php/05 §1) con las correcciones
 * del PRD: idempotencia en actualizar/facturar (operationId), anulación de facturaciones
 * auditada, estado de actualización calculado en SQL (paginable), y validación de FKs.
 *
 * Conceptos:
 *  - Actualizar ARS: % sobre el precio, redondeado al múltiplo configurado (REDONDEO_ABONOS).
 *  - Actualizar USD: el precio EN DÓLARES se revisa (normalmente no cambia); se registra la
 *    cotización y se reinicia el reloj de actualización.
 *  - Toda actualización fija `fechaUltimaActualizacion` al DÍA 1 del mes corriente.
 *  - Facturar congela precio + cotización + montoPesos; una por (abono, año, mes) vigente.
 *  - Estados: vencido (días <= 0) · próximo (1..30) · al día (> 30) · sin datos (null).
 *    El día que TOCA actualizar ya cuenta como vencido: si hay que hacerlo hoy, no es algo
 *    «próximo», es algo pendiente. (El PHP legado ponía el corte en `< 0` y mandaba el abono
 *    del día a la cubeta de próximos, donde pasaba desapercibido justo el día que importaba.)
 */

import { Op } from 'sequelize';
import { getAppConfigNumber } from '../../../kernel/index.js';
import { ordenSeguro } from '../../../kernel/index.js';

/**
 * Error de negocio con status (el controller lo mapea al envelope).
 * @param {number} statusCode - HTTP status.
 * @param {string} message - Mensaje para el usuario.
 * @returns {Error} Error enriquecido.
 */
const bizError = (statusCode, message) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
};

/**
 * Redondea un monto al múltiplo configurado (half away from zero, como el legado).
 * @param {number} monto - Monto a redondear.
 * @param {number} redondeo - Múltiplo (>= 1).
 * @returns {number} Monto redondeado.
 */
export const redondear = (monto, redondeo) => {
    const paso = redondeo >= 1 ? redondeo : 1;
    return Math.sign(monto) * Math.round(Math.abs(monto) / paso) * paso;
};

/** Fragmento SQL de la fecha de próxima actualización (base + periodoMeses meses). */
const SQL_PROXIMA = '(DATE_ADD(COALESCE(`abonos`.`fechaUltimaActualizacion`, `abonos`.`fechaInicio`), INTERVAL `abonos`.`periodoMeses` MONTH))';
/**
 * Días hasta la próxima actualización: negativo = atrasada, **0 = hay que hacerla hoy**.
 * Se exporta porque el panel y los avisos diarios miran lo mismo: tenerlo escrito en tres
 * lados fue justamente lo que permitió que el corte de «vencido» quedara distinto en cada uno.
 */
export const SQL_DIAS_ACTUALIZACION = `DATEDIFF(${SQL_PROXIMA}, CURDATE())`;
const SQL_DIAS = SQL_DIAS_ACTUALIZACION;

/** Ventana de «próximo a actualizar», en días (regla del legado). */
export const VENTANA_ACTUALIZACION = 30;

/**
 * Estado de actualización de un abono a partir de sus días — FUENTE ÚNICA de la regla.
 *
 * El corte de vencido es `<= 0`, no `< 0`: el día en que toca actualizar el abono ya está
 * pendiente, no «por vencer». Es lo que se ve todos los días 1 del mes.
 * @param {number|null|undefined} dias - Días hasta la actualización (de `SQL_DIAS_ACTUALIZACION`).
 * @returns {'vencido'|'proximo'|'al_dia'|null} El estado, o null si no hay datos para calcularlo.
 */
export const estadoActualizacion = (dias) => {
    if (dias === null || dias === undefined) return null;
    if (dias <= 0) return 'vencido';
    return dias <= VENTANA_ACTUALIZACION ? 'proximo' : 'al_dia';
};

/**
 * Cotización y redondeo vigentes (configuración de negocio).
 * @param {object} models - Modelos de la app.
 * @returns {Promise<{cotizacion: number, redondeo: number}>}
 */
export const getConfigAbonos = async (models) => ({
    cotizacion: await getAppConfigNumber(models, 'COTIZACION_DOLAR'),
    redondeo: await getAppConfigNumber(models, 'REDONDEO_ABONOS'),
});

/**
 * Equivalente en pesos del precio de un abono: USD → redondeado al múltiplo; ARS → tal cual.
 * @param {{moneda: string, precio: number|string}} abono - Abono (o snapshot).
 * @param {number} cotizacion - Cotización vigente.
 * @param {number} redondeo - Múltiplo de redondeo.
 * @returns {number} Precio en pesos.
 */
export const precioEnPesos = (abono, cotizacion, redondeo) => {
    const precio = Number(abono.precio);
    return abono.moneda === 'USD' ? redondear(precio * cotizacion, redondeo) : precio;
};

// ─── Tipo de abono: cómo se llega al precio ──────────────────────────────────
//
// `tipo` dice de dónde sale el monto; `abonos.precio` sigue siendo el monto. Todo lo que
// factura, suma o informa (listado, resumen, totales por forma, grilla, vista previa, el
// payload de Xubio) lee `precio` y no sabe que esto existe: los tipos nuevos calculan el
// número y lo guardan ahí. Calcularlo al vuelo en cada lectura habría obligado a reescribir
// todas esas consultas y a que el total de un mes ya facturado dependiera de datos que
// después se movieron.

/** Tipos de abono. `fijo` es lo que hubo siempre: el precio se escribe a mano. */
export const TIPOS_ABONO = ['fijo', 'por_usuario', 'plan'];

/** Redondeo a dos decimales (la unidad mínima de cualquiera de las dos monedas). */
const dos = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Tramos ordenados **para calcular**: por tope ascendente y el tramo SIN tope siempre último.
 *
 * ⚠️ No usa la columna `orden`, que es de presentación. Si el cálculo dependiera del orden en
 * que alguien cargó las filas, una tabla cargada en desorden —«más de 20» arriba de todo—
 * facturaría todo al precio equivocado sin que nada lo avise. Acá el orden lo impone el dato.
 * @param {object[]} [tramos] - Filas de `abono_tramos`.
 * @returns {object[]} Copia ordenada.
 */
const tramosOrdenados = (tramos = []) => [...(tramos ?? [])].sort((a, b) => {
    const ta = a?.hastaCantidad, tb = b?.hastaCantidad;
    if (ta == null && tb == null) return (a?.orden ?? 0) - (b?.orden ?? 0);
    if (ta == null) return 1;   // sin tope: al final, es el que atrapa el resto
    if (tb == null) return -1;
    return Number(ta) - Number(tb);
});

/**
 * Cantidad por la que se COBRA: la real, o el mínimo contratado si la real quedó por debajo.
 *
 * El mínimo es un piso de facturación y no una validación: con un mínimo de 5 y 3 usuarios
 * reales se factura por 5, pero el abono guarda 3, que es el dato cierto.
 * @param {object} abono - Abono con `cantidad` y `cantidadMinima`.
 * @returns {number} Cantidad facturable (0 si no hay nada cargado).
 */
export const cantidadFacturable = (abono) => Math.max(
    Number(abono?.cantidad) || 0,
    Number(abono?.cantidadMinima) || 0
);

/**
 * El tramo que cubre una cantidad: el PRIMERO cuyo tope la alcanza (los topes son inclusive).
 *
 * ⚠️ El escalonado es **plano**, no progresivo (decisión del negocio, 2026-12-28): con
 * «hasta 10 → 10 · hasta 20 → 8», 15 usuarios pagan 15 × 8 = 120, no 10×10 + 5×8. El precio
 * del tramo que corresponde se aplica a TODOS los usuarios.
 * @param {object[]} filas - Tramos YA ordenados por `tramosOrdenados`.
 * @param {number} cantidad - Cantidad facturable.
 * @returns {object|null} El tramo, o null si ninguno la cubre.
 */
const tramoParaCantidad = (filas, cantidad) => filas.find(
    t => t?.hastaCantidad == null || cantidad <= Number(t.hastaCantidad)
) ?? null;

/** La variante contratada de un abono por plan (debería haber exactamente una). */
const varianteContratada = (tramos = []) => (tramos ?? []).filter(t => !!t?.contratado);

/**
 * Cierra el cálculo aplicando el redondeo de la moneda.
 *
 * En pesos se redondea al múltiplo configurado (`REDONDEO_ABONOS`), igual que hace la
 * actualización por porcentaje: así un abono por usuario en pesos cae en un número redondo
 * como el resto y no en $127.995. En dólares, dos decimales.
 * @param {object} abono - Abono (por su moneda).
 * @param {number} bruto - Monto calculado.
 * @param {number} redondeo - Múltiplo configurado.
 * @returns {number} Monto final.
 */
const finalizarPrecio = (abono, bruto, redondeo) => (abono?.moneda === 'ARS' && Number(redondeo) >= 1)
    ? redondear(bruto, Number(redondeo))
    : dos(bruto);

/**
 * **FUENTE ÚNICA** del precio de un abono. Pura: no toca la base.
 *
 * La usan el alta, la edición de la cantidad, la redefinición de la tarifa y la actualización
 * masiva. Escribir la fórmula en cada uno de esos cuatro lugares es exactamente cómo el
 * sistema terminaría cobrando un número distinto según por dónde se tocó el abono.
 * @param {object} abono - Abono con `tipo`, `moneda`, `precio`, `cantidad`, `cantidadMinima`.
 * @param {object[]} [tramos] - Su tabla de precios (ignorada si el tipo es `fijo`).
 * @param {number} [redondeo] - `REDONDEO_ABONOS` vigente.
 * @returns {number} El precio, en la moneda del abono.
 * @throws {Error} 400 si la tarifa no alcanza para calcularlo.
 */
export const calcularPrecio = (abono, tramos = [], redondeo = 0) => {
    const tipo = abono?.tipo || 'fijo';
    if (tipo === 'fijo') return dos(abono?.precio);

    const filas = tramosOrdenados(tramos);
    if (!filas.length) throw bizError(400, 'El abono no tiene cargada su tabla de precios');

    if (tipo === 'plan') {
        const contratadas = varianteContratada(filas);
        if (contratadas.length !== 1) {
            throw bizError(400, 'El abono tiene que tener exactamente una variante de plan contratada');
        }
        return finalizarPrecio(abono, Number(contratadas[0].precio), redondeo);
    }

    // por_usuario
    const etiqueta = etiquetaCantidadDe(abono);
    const facturable = cantidadFacturable(abono);
    if (facturable <= 0) throw bizError(400, `Cargá la cantidad de ${etiqueta} del abono`);

    const tramo = tramoParaCantidad(filas, facturable);
    // No se cae al tramo más caro ni al más barato: no hay precio acordado para esa cantidad,
    // y elegir uno sería cobrarle al cliente un número que nadie negoció.
    if (!tramo) {
        throw bizError(400, `La tabla de precios no cubre ${facturable} ${etiqueta}: agregá un tramo sin tope o uno que la alcance`);
    }
    return finalizarPrecio(abono, Number(tramo.precio) * facturable, redondeo);
};

/** Cómo se llaman las unidades de este abono («usuarios» si nadie lo dijo). */
const etiquetaCantidadDe = (abono) => String(abono?.etiquetaCantidad || 'usuarios').trim().toLowerCase();

/**
 * Texto legible de CÓMO se llegó al precio: «15 usuarios × USD 8», «Plan Pro».
 *
 * Se congela en cada facturación y viaja como descripción de la línea del comprobante de
 * Xubio. Un `precio` solo dice cuánto salió; esto dice por qué, que es lo que hace falta
 * cuando dentro de seis meses alguien compara dos meses del mismo cliente.
 * @param {object} abono - Abono.
 * @param {object[]} [tramos] - Su tabla de precios.
 * @returns {string|null} El detalle, o null si el abono es de precio fijo.
 */
export const detalleAbono = (abono, tramos = []) => {
    const tipo = abono?.tipo || 'fijo';
    if (tipo === 'fijo') return null;

    if (tipo === 'plan') {
        const [variante] = varianteContratada(tramos);
        const nombre = String(variante?.nombre ?? '').trim();
        if (!nombre) return 'Plan sin variante contratada';
        // Sin el prefijo, un detalle que dice «Pro» a secas no se entiende fuera de contexto;
        // con él puesto a ciegas, una variante llamada «Plan Pro» quedaría «Plan Plan Pro».
        return /^plan\b/i.test(nombre) ? nombre : `Plan ${nombre}`;
    }

    const facturable = cantidadFacturable(abono);
    const etiqueta = etiquetaCantidadDe(abono);
    const tramo = tramoParaCantidad(tramosOrdenados(tramos), facturable);
    if (!tramo) return `${facturable} ${etiqueta}`;
    // Se avisa cuando lo que se cobra es el piso y no lo que el cliente tiene: si no, la
    // línea diría «5 usuarios» para un cliente que tiene 3 y parecería un error de carga.
    const piso = (Number(abono?.cantidad) || 0) < facturable ? ' (mínimo facturable)' : '';
    return `${facturable} ${etiqueta} × ${abono?.moneda ?? ''} ${dos(tramo.precio)}${piso}`.trim();
};

/**
 * Valida y normaliza la tarifa de un abono: el tipo y su tabla de precios.
 *
 * Devuelve los tramos listos para escribir (campos del otro tipo en null, `orden` asignado).
 * Lo que un tipo no usa se BORRA en vez de dejarse pasar: un `hastaImporte` cargado en un
 * abono por usuario no haría nada, pero quedaría en la pantalla sugiriendo que sí.
 * @param {object} data - `{ tipo, tramos }` ya pasados por el validator.
 * @returns {object[]} Tramos normalizados (vacío si el tipo es `fijo`).
 * @throws {Error} 400 con el problema concreto.
 */
export const validarTarifa = (data) => {
    const tipo = data?.tipo || 'fijo';
    const entrada = Array.isArray(data?.tramos) ? data.tramos : [];

    // Un abono de precio fijo no tiene tabla: si venía con una (porque cambió de tipo), se va.
    if (tipo === 'fijo') return [];

    if (!entrada.length) throw bizError(400, 'Cargá al menos una fila en la tabla de precios');

    const tramos = entrada.map((t, i) => ({
        orden: i,
        nombre: tipo === 'plan' ? String(t?.nombre ?? '').trim() : null,
        hastaCantidad: t?.hastaCantidad === null || t?.hastaCantidad === undefined || t?.hastaCantidad === ''
            ? null
            : Number(t.hastaCantidad),
        hastaImporte: tipo === 'plan' && t?.hastaImporte !== null && t?.hastaImporte !== undefined && t?.hastaImporte !== ''
            ? dos(t.hastaImporte)
            : null,
        precio: dos(t?.precio),
        contratado: tipo === 'plan' ? !!t?.contratado : false,
    }));

    for (const t of tramos) {
        if (!Number.isFinite(t.precio) || t.precio < 0) throw bizError(400, 'Todos los precios de la tabla tienen que ser números válidos');
        if (t.hastaCantidad !== null && (!Number.isInteger(t.hastaCantidad) || t.hastaCantidad < 1)) {
            throw bizError(400, 'Los topes de cantidad tienen que ser números enteros mayores a 0 (dejalos vacíos para «sin tope»)');
        }
    }

    if (tipo === 'por_usuario') {
        const sinTope = tramos.filter(t => t.hastaCantidad === null);
        // Dos filas «sin tope» serían dos precios distintos para la misma cantidad y cuál
        // gana dependería del orden de carga.
        if (sinTope.length > 1) throw bizError(400, 'Solo puede haber UNA fila sin tope (la de «más de»)');
        const topes = tramos.filter(t => t.hastaCantidad !== null).map(t => t.hastaCantidad);
        if (new Set(topes).size !== topes.length) throw bizError(400, 'Hay dos filas con el mismo tope de cantidad');
        return tramos;
    }

    // plan
    const contratadas = tramos.filter(t => t.contratado);
    if (contratadas.length !== 1) throw bizError(400, 'Marcá exactamente UNA variante como contratada');
    if (tramos.some(t => !t.nombre)) throw bizError(400, 'Cada variante del plan necesita un nombre');
    const nombres = tramos.map(t => t.nombre.toLowerCase());
    if (new Set(nombres).size !== nombres.length) throw bizError(400, 'Hay dos variantes con el mismo nombre');
    return tramos;
};

/**
 * Reemplaza la tabla de precios de un abono por completo.
 *
 * Reemplazo y no merge: los tramos son de ESTE abono y nada más los mira (no hay catálogo
 * compartido), así que la pantalla manda la tabla entera y lo que no vino es que se borró.
 * El borrado es soft (el modelo es paranoid): las filas viejas quedan para explicar con qué
 * precios se facturó un período anterior.
 *
 * 🔴 **Se borra por ID y solo si hay algo que borrar, y eso NO es una optimización.**
 * `DELETE … WHERE abonoId = X` que no matchea ninguna fila toma en InnoDB un gap lock
 * EXCLUSIVO sobre el supremum del índice `abono_tramos_abono_id` —el hueco «desde el último
 * abonoId hasta el infinito», que es justo donde caen todos los abonos nuevos—. Dos altas
 * simultáneas lo toman las dos y después cada una necesita su *insert intention* en ese mismo
 * hueco: **deadlock**. Medido con 12 altas en paralelo: 9 fallaban con un 500. Y con la
 * transacción ya abortada, el `retry` por deadlock de Sequelize no puede salvar nada.
 *
 * Las dos mitades del arreglo importan: si no hay filas no se manda DELETE (es el caso de un
 * alta, donde por definición no hay nada que borrar) y si las hay se borra por **clave
 * primaria**, que toma locks de registro sobre esas filas y no gaps del índice secundario.
 * @param {object} models - Modelos de la app.
 * @param {number} abonoId - Id del abono.
 * @param {object[]} tramos - Tramos ya normalizados por `validarTarifa`.
 * @param {object} transaction - Transacción en curso.
 * @returns {Promise<void>}
 */
const reemplazarTramos = async (models, abonoId, tramos, transaction) => {
    const existentes = await models.AbonoTramo.findAll({
        where: { abonoId }, attributes: ['id'], transaction, raw: true,
    });
    if (existentes.length) {
        await models.AbonoTramo.destroy({
            where: { id: { [Op.in]: existentes.map(t => t.id) } }, transaction,
        });
    }
    if (!tramos.length) return;
    await models.AbonoTramo.bulkCreate(
        tramos.map((t, i) => ({ ...t, abonoId, orden: i })),
        { transaction }
    );
};

/**
 * Tramos vigentes de un abono, en orden de presentación.
 * @param {object} models - Modelos de la app.
 * @param {number} abonoId - Id del abono.
 * @param {object} [transaction] - Transacción en curso.
 * @returns {Promise<object[]>} Tramos en JSON plano.
 */
export const getTramos = async (models, abonoId, transaction = undefined) => {
    const rows = await models.AbonoTramo.findAll({
        where: { abonoId },
        order: [['orden', 'ASC'], ['id', 'ASC']],
        transaction,
    });
    return rows.map(r => r.toJSON());
};

/** Fecha de hoy en ISO corto, para las filas de bitácora. */
const hoyISO = () => new Date().toISOString().slice(0, 10);

/**
 * Includes estándar (cliente/servicio/forma/tramos) para las respuestas.
 *
 * Los tramos van con `separate: true`: es un hasMany y, embebido en el JOIN, multiplicaría
 * las filas del abono por sus tramos —lo que rompe el `count` del listado y obliga a
 * deduplicar a mano— además de impedir ordenarlos. Con una consulta aparte vienen ordenados
 * y el listado sigue costando dos consultas, no una por abono.
 */
const abonoIncludes = (models) => [
    { model: models.Cliente, attributes: ['id', 'nombre'] },
    { model: models.Servicio, attributes: ['id', 'nombre', 'areaId'] },
    ...(models.FormaFacturacion ? [{ model: models.FormaFacturacion, as: 'formaFacturacion', attributes: ['id', 'nombre'] }] : []),
    ...(models.AbonoTramo ? [{ model: models.AbonoTramo, as: 'tramos', separate: true, order: [['orden', 'ASC'], ['id', 'ASC']] }] : []),
];

/**
 * Lista abonos con filtros (cliente, servicios, forma, moneda, período, texto, activo,
 * estado de actualización). `diasParaActualizar` se calcula en SQL para que el filtro por
 * estado sea correcto (el legado filtraba en memoria).
 *
 * **NO pagina, a propósito.** La facturación (y la actualización de precios) son masivas:
 * se seleccionan abonos y se opera sobre el conjunto. Con páginas, «seleccionar todos»
 * marcaba solo la página visible y facturar el mes entero obligaba a repetir la operación
 * página por página. El universo es acotado —los abonos vigentes de la empresa, decenas— y
 * ya viene recortado por los filtros; devolverlos todos cuesta menos que la alternativa.
 * `page` y `limit` se ignoran: se responden igual en `meta` para no romper el envelope.
 * @param {object} models - Modelos de la app.
 * @param {object} [query] - Filtros (page/limit se ignoran).
 * @returns {Promise<{rows: object[], count: number, page: number, limit: number}>}
 */

/**
 * Columnas ordenables del listado de abonos (whitelist para `ordenSeguro`).
 * El precio se ordena por su valor CRUDO: mezclar ARS y USD en un mismo orden numérico
 * sería mentira, pero el usuario ordena para agrupar por moneda-y-magnitud, no para comparar.
 */
const ordenAbonos = (models) => ({
    // Ordenar por una columna de un include exige el MODELO, no el nombre de la asociación:
    // con un string Sequelize lo toma como parte del nombre de la columna y arma `a.Cliente`nombre`.
    cliente: [[models.Cliente, 'nombre', 'ASC']],
    servicio: [[models.Servicio, 'nombre', 'ASC']],
    precio: [['moneda', 'ASC'], ['precio', 'ASC']],
    proximaActualizacion: [['diasParaActualizar', 'ASC']],
    activo: [['activo', 'ASC']],
    fechaInicio: [['fechaInicio', 'ASC']],
});

export const listAbonos = async (models, query = {}) => {
    const { Abono } = models;
    const { where, literalWhere } = buildAbonoFilters(models, query);

    const { rows, count } = await Abono.findAndCountAll({
        where: literalWhere ? { [Op.and]: [where, literalWhere] } : where,
        include: abonoIncludes(models),
        attributes: { include: [[Abono.sequelize.literal(SQL_DIAS), 'diasParaActualizar'], [Abono.sequelize.literal(SQL_PROXIMA), 'proximaActualizacion']] },
        // Clientes históricos primero (por su abono más viejo lo resolvía el legado; acá
        // alcanza con cliente + inicio: mismo efecto práctico, sin subquery frágil).
        order: ordenSeguro(query, ordenAbonos(models), [[models.Cliente, 'nombre', 'ASC'], ['fechaInicio', 'ASC']]),
        distinct: true,
    });

    // Una sola página con todo: `Paginate` divide por el límite, así que nunca puede ser 0.
    return { rows: rows.map(r => r.toJSON()), count, page: 1, limit: Math.max(count, 1) };
};

/**
 * Arma el WHERE de abonos a partir de la query (compartido por listado y resumen).
 * @param {object} models - Modelos de la app.
 * @param {object} query - Filtros crudos.
 * @returns {{where: object, literalWhere: object|null}}
 */
const buildAbonoFilters = (models, query) => {
    const { Abono } = models;
    const where = {};
    if (query.clienteId) where.clienteId = Number(query.clienteId);
    if (query.servicioId) {
        const ids = String(query.servicioId).split(',').map(Number).filter(Boolean);
        if (ids.length) where.servicioId = { [Op.in]: ids };
    }
    if (query.formaFacturacionId) where.formaFacturacionId = Number(query.formaFacturacionId);
    if (query.moneda === 'ARS' || query.moneda === 'USD') where.moneda = query.moneda;
    if (TIPOS_ABONO.includes(query.tipo)) where.tipo = query.tipo;
    if (query.periodoMeses) where.periodoMeses = Number(query.periodoMeses);
    if (query.activo !== undefined && query.activo !== '') where.activo = query.activo === 'true' || query.activo === true;
    if (query.search) {
        // Busca en la descripción del abono O en el nombre del cliente. Va por subconsulta y
        // no por `$cliente.nombre$` porque este WHERE lo comparten el listado (que incluye a
        // Cliente) y el resumen (que consulta la tabla sola, sin include).
        const like = Abono.sequelize.escape(`%${query.search}%`);
        where[Op.or] = [
            { descripcion: { [Op.like]: `%${query.search}%` } },
            Abono.sequelize.literal(`\`abonos\`.\`clienteId\` IN (SELECT \`id\` FROM \`clientes\` WHERE \`nombre\` LIKE ${like})`),
        ];
    }

    // Estado de actualización, resuelto en SQL (paginable).
    let literalWhere = null;
    // Los cortes son los mismos que los de `estadoActualizacion`, pero en SQL para poder paginar.
    if (query.estado === 'vencido') literalWhere = Abono.sequelize.literal(`${SQL_DIAS} <= 0`);
    else if (query.estado === 'proximo') literalWhere = Abono.sequelize.literal(`${SQL_DIAS} BETWEEN 1 AND ${VENTANA_ACTUALIZACION}`);
    else if (query.estado === 'aldia') literalWhere = Abono.sequelize.literal(`${SQL_DIAS} > ${VENTANA_ACTUALIZACION}`);
    return { where, literalWhere };
};

/**
 * Resumen del listado (tiles): activos, total mensual en pesos, próximos y vencidos.
 * Aplica los mismos filtros del listado, siempre sobre abonos ACTIVOS.
 * @param {object} models - Modelos de la app.
 * @param {object} [query] - Filtros crudos.
 * @returns {Promise<{activos: number, totalPesos: number, proximos: number, vencidos: number}>}
 */
export const resumenAbonos = async (models, query = {}) => {
    const { Abono } = models;
    const { cotizacion, redondeo } = await getConfigAbonos(models);
    const { where, literalWhere } = buildAbonoFilters(models, { ...query, activo: 'true' });

    const rows = await Abono.findAll({
        where: literalWhere ? { [Op.and]: [where, literalWhere] } : where,
        attributes: ['id', 'moneda', 'precio', [Abono.sequelize.literal(SQL_DIAS), 'diasParaActualizar']],
        raw: true,
    });

    let totalPesos = 0, proximos = 0, vencidos = 0;
    for (const abono of rows) {
        totalPesos += precioEnPesos(abono, cotizacion, redondeo);
        const estado = estadoActualizacion(abono.diasParaActualizar);
        if (estado === 'vencido') vencidos++;
        else if (estado === 'proximo') proximos++;
    }
    return { activos: rows.length, totalPesos, proximos, vencidos, cotizacion };
};

/**
 * Un abono por id (con cliente/servicio/forma y días calculados).
 * @param {object} models - Modelos de la app.
 * @param {number} id - Id del abono.
 * @returns {Promise<object|null>} El abono o null.
 */
export const getAbono = async (models, id) => {
    const { Abono } = models;
    const abono = await Abono.findByPk(id, {
        include: abonoIncludes(models),
        attributes: { include: [[Abono.sequelize.literal(SQL_DIAS), 'diasParaActualizar'], [Abono.sequelize.literal(SQL_PROXIMA), 'proximaActualizacion']] },
    });
    return abono ? abono.toJSON() : null;
};

/**
 * Valida las FKs de un abono: cliente y servicio obligatorios y existentes; forma opcional.
 * (El legado no validaba y reventaba con un 500 de FK — bug del análisis.)
 * @param {object} models - Modelos de la app.
 * @param {object} data - { clienteId, servicioId, formaFacturacionId? }.
 * @returns {Promise<void>}
 * @throws {Error} 400 con el campo inválido.
 */
const checkRefs = async (models, data) => {
    if (data.clienteId !== undefined) {
        const cliente = await models.Cliente.findByPk(data.clienteId);
        if (!cliente) throw bizError(400, 'El cliente seleccionado no existe');
    }
    if (data.servicioId !== undefined) {
        const servicio = await models.Servicio.findByPk(data.servicioId);
        if (!servicio) throw bizError(400, 'El servicio seleccionado no existe');
    }
    if (data.formaFacturacionId) {
        const forma = await models.FormaFacturacion.findByPk(data.formaFacturacionId);
        if (!forma) throw bizError(400, 'La forma de facturación seleccionada no existe');
    }
};

/**
 * Crea un abono (nace inactivo salvo indicación explícita).
 *
 * Si el tipo no es `fijo`, el `precio` que venga en `data` se IGNORA: lo calcula
 * `calcularPrecio` a partir de la tabla de precios, que es la única fuente.
 * @param {object} models - Modelos de la app.
 * @param {object} data - Datos validados (puede traer `tramos`).
 * @returns {Promise<object>} El abono creado (con includes).
 */
export const createAbono = async (models, data) => {
    await checkRefs(models, data);
    const { tramos: tramosIn, ...datos } = data;
    const tipo = datos.tipo || 'fijo';
    const tramos = validarTarifa({ tipo, tramos: tramosIn });
    const { redondeo } = await getConfigAbonos(models);
    const precio = calcularPrecio({ ...datos, tipo }, tramos, redondeo);

    const tx = await models.Abono.sequelize.transaction();
    try {
        const created = await models.Abono.create({
            ...datos,
            tipo,
            precio,
            formaFacturacionId: datos.formaFacturacionId || null,
        }, { transaction: tx });
        await reemplazarTramos(models, created.id, tramos, tx);
        await tx.commit();
        return getAbono(models, created.id);
    } catch (err) {
        // ⚠️ `tx.finished` NO es un detalle: cuando la base aborta la transacción (un deadlock,
        // un lock timeout) ya viene deshecha, y un `rollback()` explícito TIRA su propio error
        // y REEMPLAZA al original. Así es como un deadlock llegaba al cliente como
        // «Transaction cannot be rolled back…», que no nombra la causa ni dice dónde mirar.
        if (!tx.finished) await tx.rollback();
        throw err;
    }
};

/**
 * Actualiza un abono. **No toca el precio directamente**: para eso están los flujos de
 * actualización. Lo que sí puede mover el monto por este camino es la CANTIDAD contratada
 * de un abono por usuario, y cuando lo hace deja fila en el historial.
 *
 * `precio` se DESCARTA acá aunque venga en `data`. El único camino para escribir un monto a
 * mano es `/abonos/actualizar`, que registra el precio anterior, el nuevo y la cotización del
 * día en `abono_actualizaciones`. Ese historial es con lo que se audita cuánto se le cobra a
 * cada cliente: un precio movido por este camino cambiaba la plata sin dejar una sola fila
 * que lo explicara. Lo mismo vale para `tipo`, `cantidadMinima` y los `tramos`, que son la
 * tarifa negociada y se redefinen por `PUT /abonos/:id/tarifa`.
 *
 * El validator ya no declara esos campos, así que `matchedData` tampoco los deja pasar. La
 * repetición es a propósito: esta función promete en su firma que no mueve la tarifa y tiene
 * que seguir siendo cierto si mañana la llama otro camino que no pase por ese validator.
 *
 * ⚠️ **Cambiar la cantidad NO corre `fechaUltimaActualizacion`.** Ese campo marca el ciclo de
 * REVISIÓN de precio (cada `periodoMeses`), que es otra cosa: sumar un usuario en marzo no
 * significa que el aumento anual ya se hizo. Si lo reiniciara, un abono al que se le tocan
 * usuarios seguido nunca aparecería en «por actualizar».
 * @param {object} models - Modelos de la app.
 * @param {number} id - Id a editar.
 * @param {object} data - Campos a actualizar (un `precio`/`tipo`/`tramos` que venga se ignora).
 * @param {number|null} [userId] - Quién edita (para el historial, si cambia la cantidad).
 * @returns {Promise<object|null>} El abono actualizado o null.
 */
export const updateAbono = async (models, id, data, userId = null) => {
    const abono = await models.Abono.findByPk(id);
    if (!abono) return null;
    await checkRefs(models, data);

    const { precio, tipo, tramos, cantidadMinima, ...datos } = data;
    const cantidadAnterior = abono.cantidad === null ? null : Number(abono.cantidad);
    const precioAnterior = Number(abono.precio);
    // La config se lee ANTES de abrir la transacción: adentro pediría una segunda conexión
    // del pool mientras retiene la suya, que es cómo se agota el pool bajo concurrencia.
    const config = await getConfigAbonos(models);

    // ⚠️ En un abono escalonado la MONEDA es parte de la tarifa: los precios de la tabla
    // están en ella y el redondeo final depende de cuál sea (en pesos se redondea al
    // múltiplo configurado, en dólares a dos decimales). Dejar que el PUT la cambie sin
    // recalcular dejaría el `precio` guardado y la tabla diciendo cosas distintas, y el
    // desfasaje aparecería recién el día que alguien sume un usuario.
    if ((abono.tipo || 'fijo') !== 'fijo' && datos.moneda && datos.moneda !== abono.moneda) {
        throw bizError(400, 'La moneda es parte de la tarifa de este abono: cambiala desde «Cambiar tarifa», que recalcula el precio');
    }

    const tx = await models.Abono.sequelize.transaction();
    try {
        await abono.update({
            ...datos,
            ...(datos.formaFacturacionId !== undefined && { formaFacturacionId: datos.formaFacturacionId || null }),
        }, { transaction: tx });

        const cantidadNueva = abono.cantidad === null ? null : Number(abono.cantidad);
        const cambioCantidad = datos.cantidad !== undefined && cantidadNueva !== cantidadAnterior;
        if (abono.tipo === 'por_usuario' && cambioCantidad) {
            await registrarCambioDeCantidad(models, abono, { cantidadAnterior, precioAnterior, userId, config, transaction: tx });
        }

        await tx.commit();
    } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
    }
    return getAbono(models, id);
};

/**
 * Recalcula el precio de un abono por usuario tras un cambio de cantidad y lo anota.
 *
 * La fila va aunque el total no se mueva (dos cantidades pueden caer en el mismo tramo y dar
 * lo mismo): lo que se audita es qué se le cobra a cada cliente y por qué, y «pasó de 10 a 11
 * usuarios» es parte de eso.
 * @param {object} models - Modelos de la app.
 * @param {object} abono - Instancia del abono, ya actualizada con la cantidad nueva.
 * @param {object} ctx - `{ cantidadAnterior, precioAnterior, userId, config, transaction }`.
 * @returns {Promise<void>}
 */
const registrarCambioDeCantidad = async (models, abono, { cantidadAnterior, precioAnterior, userId, config, transaction }) => {
    const tramos = await getTramos(models, abono.id, transaction);
    const { cotizacion, redondeo } = config;
    const plano = abono.get({ plain: true });
    const precioNuevo = calcularPrecio(plano, tramos, redondeo);

    await abono.update({ precio: precioNuevo }, { transaction });
    await models.AbonoActualizacion.create({
        abonoId: abono.id,
        fecha: hoyISO(),
        moneda: abono.moneda,
        precioAnterior,
        precioNuevo,
        tipo: 'cantidad',
        porcentaje: null,
        cotizacion: abono.moneda === 'USD' ? cotizacion : null,
        precioPesos: abono.moneda === 'USD' ? redondear(precioNuevo * cotizacion, redondeo) : null,
        cantidadAnterior,
        cantidadNueva: abono.cantidad === null ? null : Number(abono.cantidad),
        detalle: detalleAbono({ ...plano, precio: precioNuevo }, tramos),
        userId,
    }, { transaction });
};

/**
 * Qué precio da una tarifa, sin abono y sin tocar la base.
 *
 * Existe para que el formulario de ALTA pueda mostrar el precio mientras se carga la tabla:
 * ahí todavía no hay abono contra el cual previsualizar, y la alternativa era reimplementar
 * `calcularPrecio` en TypeScript. Dos copias de la regla —el escalonado plano, el piso del
 * mínimo, el redondeo distinto por moneda— es exactamente cómo la pantalla terminaría
 * prometiendo un número y el servidor guardando otro.
 * @param {object} models - Modelos de la app.
 * @param {object} data - `{ tipo, moneda, precio?, cantidad?, cantidadMinima?, etiqueta*, tramos }`.
 * @returns {Promise<object>} `{ tipo, moneda, precio, precioPesos, detalle, tramos, cotizacion }`.
 * @throws {Error} 400 si la tarifa no alcanza para calcular un precio.
 */
export const calcularTarifaPropuesta = async (models, data) => {
    const { cotizacion, redondeo } = await getConfigAbonos(models);
    const tramos = validarTarifa(data);
    const propuesto = {
        tipo: data.tipo || 'fijo',
        moneda: data.moneda === 'ARS' ? 'ARS' : 'USD',
        precio: data.precio ?? 0,
        cantidad: data.cantidad ?? null,
        cantidadMinima: data.cantidadMinima ?? null,
        etiquetaCantidad: data.etiquetaCantidad ?? null,
    };
    const precio = calcularPrecio(propuesto, tramos, redondeo);
    return {
        tipo: propuesto.tipo,
        moneda: propuesto.moneda,
        precio,
        precioPesos: precioEnPesos({ moneda: propuesto.moneda, precio }, cotizacion, redondeo),
        detalle: detalleAbono({ ...propuesto, precio }, tramos),
        tramos,
        cotizacion,
    };
};

/**
 * Previsualiza una redefinición de tarifa: qué precio queda si se aplica esa tabla. Pura.
 * @param {object} models - Modelos de la app.
 * @param {number} id - Id del abono.
 * @param {object} data - `{ tipo, precio?, cantidad?, cantidadMinima?, etiqueta*, tramos }`.
 * @returns {Promise<object|null>} Comparación anterior/nuevo, o null si el abono no existe.
 */
export const previewTarifa = async (models, id, data) => {
    const abono = await models.Abono.findByPk(id);
    if (!abono) return null;

    const { cotizacion, redondeo } = await getConfigAbonos(models);
    const tramos = validarTarifa(data);
    const propuesto = aplicarDatosDeTarifa(abono.get({ plain: true }), data);
    const precioNuevo = calcularPrecio(propuesto, tramos, redondeo);

    return {
        abonoId: abono.id,
        moneda: propuesto.moneda,
        tipo: propuesto.tipo,
        precioAnterior: Number(abono.precio),
        precioNuevo,
        precioPesos: precioEnPesos({ moneda: propuesto.moneda, precio: precioNuevo }, cotizacion, redondeo),
        detalle: detalleAbono({ ...propuesto, precio: precioNuevo }, tramos),
        cantidadAnterior: abono.cantidad === null ? null : Number(abono.cantidad),
        cantidadNueva: propuesto.cantidad === null ? null : Number(propuesto.cantidad),
        tramos,
        cotizacion,
    };
};

/**
 * Campos de la tarifa aplicados sobre un abono, sin escribir. Fuente única de QUÉ campos son
 * «la tarifa», para que la vista previa y el guardado no puedan divergir.
 * @param {object} abono - Abono actual (plano).
 * @param {object} data - Datos de la tarifa.
 * @returns {object} El abono con la tarifa propuesta encima.
 */
const aplicarDatosDeTarifa = (abono, data) => ({
    ...abono,
    tipo: data.tipo || 'fijo',
    // La moneda entra acá porque los precios de la tabla están EN ella: cambiarla es
    // redefinir la tarifa, y el precio se recalcula con su regla de redondeo.
    moneda: data.moneda === 'ARS' || data.moneda === 'USD' ? data.moneda : abono.moneda,
    // El precio a mano solo existe en `fijo`; en los otros lo calcula la tabla.
    precio: (data.tipo || 'fijo') === 'fijo' ? (data.precio ?? abono.precio) : abono.precio,
    cantidad: data.cantidad !== undefined ? data.cantidad : abono.cantidad,
    cantidadMinima: data.cantidadMinima !== undefined ? data.cantidadMinima : abono.cantidadMinima,
    etiquetaCantidad: data.etiquetaCantidad !== undefined ? data.etiquetaCantidad : abono.etiquetaCantidad,
    etiquetaImporte: data.etiquetaImporte !== undefined ? data.etiquetaImporte : abono.etiquetaImporte,
});

/**
 * Redefine la tarifa de un abono (tipo + tabla de precios + mínimo) y anota el cambio.
 *
 * ⚠️ A diferencia de un cambio de cantidad, esto **sí reinicia `fechaUltimaActualizacion`**:
 * redefinir la tarifa es una revisión deliberada del precio —el acuerdo con el cliente se
 * volvió a negociar—, así que el reloj del período vuelve a cero. Cambiar la cantidad es una
 * novedad operativa y no cuenta como la revisión del período.
 * @param {object} models - Modelos de la app.
 * @param {number|null} userId - Quién aplica.
 * @param {number} id - Id del abono.
 * @param {object} data - La tarifa propuesta.
 * @returns {Promise<object|null>} El abono actualizado o null.
 */
export const aplicarTarifa = async (models, userId, id, data) => {
    const abono = await models.Abono.findByPk(id);
    if (!abono) return null;

    const { cotizacion, redondeo } = await getConfigAbonos(models);
    const tramos = validarTarifa(data);
    const propuesto = aplicarDatosDeTarifa(abono.get({ plain: true }), data);
    const precioNuevo = calcularPrecio(propuesto, tramos, redondeo);
    const precioAnterior = Number(abono.precio);
    const cantidadAnterior = abono.cantidad === null ? null : Number(abono.cantidad);

    const hoy = new Date();
    const fechaAct = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-01`;

    const tx = await models.Abono.sequelize.transaction();
    try {
        await abono.update({
            tipo: propuesto.tipo,
            moneda: propuesto.moneda,
            precio: precioNuevo,
            cantidad: propuesto.cantidad ?? null,
            cantidadMinima: propuesto.cantidadMinima ?? null,
            etiquetaCantidad: propuesto.etiquetaCantidad ?? null,
            etiquetaImporte: propuesto.etiquetaImporte ?? null,
            fechaUltimaActualizacion: fechaAct,
        }, { transaction: tx });
        await reemplazarTramos(models, id, tramos, tx);

        await models.AbonoActualizacion.create({
            abonoId: id,
            fecha: fechaAct,
            moneda: propuesto.moneda,
            precioAnterior,
            precioNuevo,
            tipo: 'tarifa',
            porcentaje: null,
            cotizacion: propuesto.moneda === 'USD' ? cotizacion : null,
            precioPesos: propuesto.moneda === 'USD' ? redondear(precioNuevo * cotizacion, redondeo) : null,
            cantidadAnterior,
            cantidadNueva: propuesto.cantidad ?? null,
            detalle: detalleAbono({ ...propuesto, precio: precioNuevo }, tramos),
            userId,
        }, { transaction: tx });

        await tx.commit();
    } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
    }
    return getAbono(models, id);
};

/**
 * Alterna el estado activo. Un abono inactivo no se factura ni se actualiza.
 * @param {object} models - Modelos de la app.
 * @param {number} id - Id del abono.
 * @returns {Promise<object|null>} El abono actualizado o null.
 */
export const toggleAbono = async (models, id) => {
    const abono = await models.Abono.findByPk(id);
    if (!abono) return null;
    await abono.update({ activo: !abono.activo });
    return getAbono(models, id);
};

/**
 * Elimina (soft) un abono. Sus facturaciones son snapshots históricos y se conservan.
 * @param {object} models - Modelos de la app.
 * @param {number} id - Id del abono.
 * @returns {Promise<boolean>} true si se eliminó.
 */
export const deleteAbono = async (models, id) => {
    const abono = await models.Abono.findByPk(id);
    if (!abono) return false;
    await abono.destroy();
    return true;
};

/**
 * Historial de actualizaciones de un abono (con el usuario que las aplicó).
 * @param {object} models - Modelos de la app.
 * @param {number} abonoId - Id del abono.
 * @returns {Promise<object[]>} Historial (más nuevas primero).
 */
export const getActualizaciones = async (models, abonoId) => {
    const { AbonoActualizacion, User } = models;
    return AbonoActualizacion.findAll({
        where: { abonoId },
        include: User ? [{ model: User, attributes: ['id', 'name', 'lastName'] }] : [],
        order: [['fecha', 'DESC'], ['id', 'DESC']],
    });
};

// ─── Actualización de precios ────────────────────────────────────────────────

/**
 * Calcula la actualización de UN abono (pura, sin escritura). ARS por %, USD por cotización.
 * @param {object} abono - Abono (raw o JSON).
 * @param {object} input - { porcentaje?, cotizacion?, precioUsd? }.
 * @param {{cotizacion: number, redondeo: number}} config - Config vigente.
 * @returns {object} { abonoId, moneda, precioAnterior, precioNuevo, tipo, porcentaje, cotizacion, precioPesos }.
 * @throws {Error} 400 si falta el dato de la moneda correspondiente.
 */
export const calcularActualizacion = (abono, input, config) => {
    const precioActual = Number(abono.precio);

    // Un abono por usuario o por plan no tiene «un precio» que subir: lo que sube son los
    // precios de su tabla, y el total se vuelve a calcular con ellos.
    if ((abono.tipo || 'fijo') !== 'fijo') return actualizacionEscalonada(abono, input, config);

    if (abono.moneda === 'ARS') {
        const pct = Number(String(input.porcentaje ?? '').replace(',', '.'));
        if (!Number.isFinite(pct)) throw bizError(400, 'Ingresá el porcentaje de actualización para los abonos en pesos');
        return {
            abonoId: abono.id,
            moneda: 'ARS',
            precioAnterior: precioActual,
            precioNuevo: redondear(precioActual * (1 + pct / 100), config.redondeo),
            tipo: 'porcentaje',
            porcentaje: pct,
            cotizacion: null,
            precioPesos: null,
            tramosNuevos: [],
            cantidadAnterior: null,
            cantidadNueva: null,
            detalle: null,
        };
    }

    // USD: se revisa el precio en dólares (default: se mantiene) con una cotización > 0.
    const cotiz = Number(String(input.cotizacion ?? config.cotizacion).replace(',', '.'));
    if (!Number.isFinite(cotiz) || cotiz <= 0) throw bizError(400, 'Ingresá una cotización válida (mayor a 0)');
    const precioUsd = input.precioUsd !== undefined && input.precioUsd !== null && input.precioUsd !== ''
        ? Number(String(input.precioUsd).replace(',', '.'))
        : precioActual;
    if (!Number.isFinite(precioUsd) || precioUsd < 0) throw bizError(400, 'El precio en USD no es válido');
    return {
        abonoId: abono.id,
        moneda: 'USD',
        precioAnterior: precioActual,
        precioNuevo: precioUsd,
        tipo: 'cotizacion',
        porcentaje: null,
        cotizacion: cotiz,
        precioPesos: redondear(precioUsd * cotiz, config.redondeo),
        tramosNuevos: [],
        cantidadAnterior: null,
        cantidadNueva: null,
        detalle: null,
    };
};

/**
 * Actualización de un abono por usuario o por plan: el % se aplica a CADA fila de la tabla de
 * precios y después se recalcula el total con `calcularPrecio`.
 *
 * ⚠️ El % va sobre el precio de la fila y el redondeo grueso (`REDONDEO_ABONOS`) se aplica
 * recién al TOTAL. Redondear cada precio unitario al múltiplo convertiría una tarifa de
 * $8.500 por usuario en $8.500 o $9.000 según el múltiplo configurado, que no es lo que
 * nadie negoció; el total sí tiene que caer redondo, como el de cualquier otro abono en pesos.
 *
 * ⚠️ En dólares el flujo normal pide el precio nuevo (`precioUsd`) y acá eso no existe: no hay
 * UN precio, hay una tabla. Por eso un abono escalonado en USD también se mueve por
 * porcentaje, y sin porcentaje el aumento es de 0% — el equivalente a «dejar el precio como
 * está», que es el default del flujo en dólares desde siempre. La cotización se registra
 * igual, que es la otra mitad de lo que ese flujo hace.
 * @param {object} abono - Abono con sus `tramos`.
 * @param {object} input - `{ porcentaje?, cotizacion? }`.
 * @param {{cotizacion: number, redondeo: number}} config - Config vigente.
 * @returns {object} La misma forma que `calcularActualizacion`, con `tramosNuevos`.
 */
const actualizacionEscalonada = (abono, input, config) => {
    const tramos = abono.tramos ?? [];
    const esArs = abono.moneda === 'ARS';

    const crudo = input.porcentaje;
    const vacio = crudo === undefined || crudo === null || crudo === '';
    if (esArs && vacio) throw bizError(400, 'Ingresá el porcentaje de actualización para los abonos en pesos');
    const pct = vacio ? 0 : Number(String(crudo).replace(',', '.'));
    if (!Number.isFinite(pct)) throw bizError(400, 'El porcentaje de actualización no es válido');

    let cotiz = null;
    if (!esArs) {
        cotiz = Number(String(input.cotizacion ?? config.cotizacion).replace(',', '.'));
        if (!Number.isFinite(cotiz) || cotiz <= 0) throw bizError(400, 'Ingresá una cotización válida (mayor a 0)');
    }

    const tramosNuevos = tramos.map(t => ({
        id: t.id,
        nombre: t.nombre,
        hastaCantidad: t.hastaCantidad,
        precioAnterior: Number(t.precio),
        precioNuevo: dos(Number(t.precio) * (1 + pct / 100)),
    }));
    const porId = new Map(tramosNuevos.map(t => [t.id, t.precioNuevo]));
    const conNuevos = tramos.map(t => ({ ...t, precio: porId.get(t.id) }));
    const precioNuevo = calcularPrecio(abono, conNuevos, config.redondeo);

    return {
        abonoId: abono.id,
        moneda: abono.moneda,
        precioAnterior: Number(abono.precio),
        precioNuevo,
        // El registro conserva el flujo del que salió (el de pesos o el de dólares): es lo
        // que el historial de la pantalla sabe leer, y el detalle cuenta el resto.
        tipo: esArs ? 'porcentaje' : 'cotizacion',
        porcentaje: pct,
        cotizacion: cotiz,
        precioPesos: esArs ? null : redondear(precioNuevo * cotiz, config.redondeo),
        tramosNuevos,
        // La cantidad no la toca una actualización masiva: solo cambian los precios.
        cantidadAnterior: null,
        cantidadNueva: null,
        detalle: detalleAbono({ ...abono, precio: precioNuevo }, conNuevos),
    };
};

/**
 * Trae abonos ACTIVOS por ids (regla dura: los inactivos/eliminados no se actualizan
 * ni facturan; se descartan silenciosamente como en el legado).
 * @param {object} models - Modelos de la app.
 * @param {number[]} ids - Ids seleccionados.
 * @returns {Promise<object[]>} Abonos activos con cliente/servicio.
 * @throws {Error} 400 si no queda ninguno activo.
 */
const getAbonosActivos = async (models, ids) => {
    const rows = await models.Abono.findAll({
        where: { id: { [Op.in]: ids }, activo: true },
        include: abonoIncludes(models),
    });
    if (!rows.length) throw bizError(400, 'No hay abonos activos entre los seleccionados');
    return rows;
};

/**
 * Preview de actualización masiva (o individual con un solo id). Puro: no escribe.
 * @param {object} models - Modelos de la app.
 * @param {number[]} ids - Abonos seleccionados.
 * @param {object} input - { porcentaje?, cotizacion?, overrides? ({id: pct}) }.
 * @returns {Promise<{rows: object[], config: object}>} Cálculo por abono.
 */
export const previewActualizacion = async (models, ids, input) => {
    const config = await getConfigAbonos(models);
    const abonos = await getAbonosActivos(models, ids);
    const overrides = input.overrides || {};
    const rows = abonos.map(a => {
        const abono = a.toJSON();
        const own = { ...input, porcentaje: overrides[abono.id] ?? input.porcentaje };
        return {
            ...calcularActualizacion(abono, own, config),
            cliente: abono.cliente?.nombre,
            servicio: abono.servicio?.nombre,
            descripcion: abono.descripcion,
            // `tipo` ya está ocupado por el tipo de ACTUALIZACIÓN (porcentaje/cotización),
            // así que el del abono viaja aparte: la pantalla muestra «15 usuarios × USD 8»
            // en vez de un precio suelto que no se entiende.
            tipoAbono: abono.tipo || 'fijo',
            cantidad: abono.cantidad ?? null,
        };
    });
    return { rows, config };
};

/**
 * Aplica una actualización (individual o masiva) en UNA transacción, idempotente por
 * operationId: si ya se aplicó, devuelve lo aplicado sin re-ejecutar.
 * Fija `fechaUltimaActualizacion` al día 1 del mes corriente (regla del legado).
 * @param {object} models - Modelos de la app.
 * @param {number|null} userId - Quién aplica.
 * @param {number[]} ids - Abonos seleccionados.
 * @param {object} input - { porcentaje?, cotizacion?, overrides? }.
 * @param {string} operationId - UUID del cliente para idempotencia.
 * @returns {Promise<{aplicados: number, rows: object[], idempotente?: boolean}>}
 */
export const aplicarActualizacion = async (models, userId, ids, input, operationId) => {
    const { Abono, AbonoActualizacion } = models;

    // Idempotencia: si este operationId ya escribió historial, devolvemos eso mismo.
    const previa = await AbonoActualizacion.findOne({ where: { operationId } });
    if (previa) {
        const rows = await AbonoActualizacion.findAll({ where: { operationId } });
        return { aplicados: rows.length, rows: rows.map(r => r.toJSON()), idempotente: true };
    }

    const { rows } = await previewActualizacion(models, ids, input);

    const hoy = new Date();
    const fechaAct = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-01`;

    const tx = await Abono.sequelize.transaction();
    try {
        for (const r of rows) {
            await Abono.update(
                { precio: r.precioNuevo, fechaUltimaActualizacion: fechaAct },
                { where: { id: r.abonoId }, transaction: tx }
            );
            // Los abonos escalonados mueven además su tabla de precios: el total que se acaba
            // de guardar SALE de ella, así que dejarla vieja haría que el próximo recálculo
            // (un usuario más, por ejemplo) deshiciera el aumento sin que nadie lo note.
            for (const t of r.tramosNuevos ?? []) {
                await models.AbonoTramo.update(
                    { precio: t.precioNuevo },
                    { where: { id: t.id }, transaction: tx }
                );
            }
            await AbonoActualizacion.create({
                abonoId: r.abonoId,
                fecha: fechaAct,
                moneda: r.moneda,
                precioAnterior: r.precioAnterior,
                precioNuevo: r.precioNuevo,
                tipo: r.tipo,
                porcentaje: r.porcentaje,
                cotizacion: r.cotizacion,
                precioPesos: r.precioPesos,
                cantidadAnterior: r.cantidadAnterior ?? null,
                cantidadNueva: r.cantidadNueva ?? null,
                detalle: r.detalle ?? null,
                userId,
                operationId,
            }, { transaction: tx });
        }
        await tx.commit();
    } catch (e) {
        await tx.rollback();
        throw e;
    }
    return { aplicados: rows.length, rows };
};

// ─── Facturación mensual ─────────────────────────────────────────────────────

/**
 * Normaliza y valida un período (año 2000..2100, mes 1..12).
 * @param {number|string} anio - Año.
 * @param {number|string} mes - Mes.
 * @returns {{anio: number, mes: number}}
 * @throws {Error} 400 si el período es inválido.
 */
const checkPeriodo = (anio, mes) => {
    const a = Number(anio), m = Number(mes);
    if (!Number.isInteger(m) || m < 1 || m > 12) throw bizError(400, 'Mes inválido');
    if (!Number.isInteger(a) || a < 2000 || a > 2100) throw bizError(400, 'Año inválido');
    return { anio: a, mes: m };
};

/**
 * Carga los servicios de Xubio, si la integración está instalada.
 *
 * ⚠️ **Import DIFERIDO y con guard, igual que `formas-facturacion` hace con `precioEnPesos`.**
 * Estático sería un ciclo: el módulo `xubio` ya importa de acá (`precioEnPesos` para convertir
 * y `aplicarFacturacion` para registrar lo emitido). Y el guard no es defensivo porque sí: el
 * módulo `xubio` es pluggable, así que facturar tiene que seguir funcionando en una instalación
 * que no lo tenga montado.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object|null>} Los servicios, o null si Xubio no está disponible.
 */
const xubioSiEstá = async (models) => {
    if (!models.XubioConfig) return null;
    try {
        const [diag, armado, validacion, emision] = await Promise.all([
            import('../../xubio/services/diagnostico.service.js'),
            import('../../xubio/services/armado.service.js'),
            import('../../xubio/services/validacion.service.js'),
            import('../../xubio/services/emision.service.js')
        ]);
        return { diag, armado, validacion, emision };
    } catch {
        return null;
    }
};

/**
 * Qué se le mandaría a Xubio por este lote, si se pudiera.
 *
 * No lanza NUNCA: esto alimenta una vista previa, y que Xubio esté caído no puede dejar sin
 * respuesta a la pregunta «¿qué voy a facturar este mes?». Lo que no se pudo resolver se
 * cuenta como motivo, no como error.
 * @param {object} models - Modelos de la app.
 * @param {number[]} abonoIds - Los abonos que SÍ se van a facturar (sin los ya facturados).
 * @param {number} anio - Año del período.
 * @param {number} mes - Mes del período.
 * @returns {Promise<object>} El estado de la emisión para este lote.
 */
const previsualizarXubio = async (models, abonoIds, anio, mes) => {
    const x = await xubioSiEstá(models);
    if (!x) return { disponible: false, motivo: 'La integración con Xubio no está instalada.' };
    if (!abonoIds.length) return { disponible: true, puedeEmitir: true, comprobantes: [], bloqueantes: [] };

    const estado = await x.diag.estado(models).catch(e => ({ conectado: false, motivo: e.message }));
    if (!estado.conectado) {
        return {
            disponible: false,
            motivo: estado.credencialesCargadas
                ? `No se puede conectar con Xubio: ${estado.motivo ?? 'sin detalle'}`
                : 'Faltan las credenciales de Xubio. Cargalas en Configuración → Xubio.'
        };
    }

    try {
        const v = await x.validacion.validarEmision(models, abonoIds, { profundo: true });
        if (!v.puedeEmitir) {
            return { disponible: true, puedeEmitir: false, motivo: v.motivo, bloqueantes: v.bloqueantes, comprobantes: [] };
        }
        const armado = await x.armado.armarComprobantes(models, { abonoIds, anio, mes });
        return { disponible: true, puedeEmitir: true, bloqueantes: [], ...armado };
    } catch (e) {
        return { disponible: true, puedeEmitir: false, motivo: e.message, bloqueantes: e.detalle ?? [], comprobantes: [] };
    }
};

/**
 * Preview de facturación de un período: qué se factura, qué ya estaba facturado y el total.
 * Puro: no escribe.
 * @param {object} models - Modelos de la app.
 * @param {number[]} ids - Abonos seleccionados.
 * @param {number} anioIn - Año del período.
 * @param {number} mesIn - Mes del período.
 * @returns {Promise<{rows: object[], total: number, aFacturar: number, yaFacturados: number, cotizacion: number}>}
 */
export const previewFacturacion = async (models, ids, anioIn, mesIn) => {
    const { anio, mes } = checkPeriodo(anioIn, mesIn);
    const { Facturacion } = models;
    const config = await getConfigAbonos(models);
    const abonos = await getAbonosActivos(models, ids);

    // Facturaciones VIGENTES (no anuladas) del período para estos abonos.
    const vigentes = await Facturacion.findAll({
        where: { anio, mes, abonoId: { [Op.in]: abonos.map(a => a.id) }, anuladaAt: null },
        attributes: ['abonoId'],
        raw: true,
    });
    const yaSet = new Set(vigentes.map(v => v.abonoId));

    let total = 0;
    const rows = abonos.map(a => {
        const abono = a.toJSON();
        const montoPesos = precioEnPesos(abono, config.cotizacion, config.redondeo);
        const ya = yaSet.has(abono.id);
        if (!ya) total += montoPesos;
        return {
            abonoId: abono.id,
            cliente: abono.cliente?.nombre,
            servicio: abono.servicio?.nombre,
            descripcion: abono.descripcion,
            moneda: abono.moneda,
            precio: Number(abono.precio),
            montoPesos,
            yaFacturado: ya,
            // Cómo se llegó a ese precio. Se congela en la facturación y viaja como
            // descripción de la línea del comprobante de Xubio.
            tipo: abono.tipo || 'fijo',
            cantidad: abono.tipo === 'por_usuario' ? cantidadFacturable(abono) : null,
            detalle: detalleAbono(abono, abono.tramos ?? []),
        };
    });

    // Los comprobantes se arman SOLO con lo que se va a facturar: incluir los ya facturados
    // mostraría una factura que nunca se va a emitir, con su total inflado.
    const pendientes = rows.filter(r => !r.yaFacturado).map(r => r.abonoId);
    const xubio = await previsualizarXubio(models, pendientes, anio, mes);

    return {
        anio, mes, rows, total,
        aFacturar: pendientes.length,
        yaFacturados: yaSet.size,
        cotizacion: config.cotizacion,
        xubio
    };
};

/**
 * Factura un período en UNA transacción, idempotente por operationId. Congela precio,
 * cotización (solo USD) y montoPesos. Los ya facturados (vigentes) se omiten.
 * @param {object} models - Modelos de la app.
 * @param {number|null} userId - Quién factura.
 * @param {number[]} ids - Abonos seleccionados.
 * @param {number} anio - Año del período.
 * @param {number} mes - Mes del período.
 * @param {string} operationId - UUID del cliente para idempotencia.
 * @returns {Promise<{facturados: number, total: number, omitidos: number, idempotente?: boolean}>}
 */
export const aplicarFacturacion = async (models, userId, ids, anio, mes, operationId) => {
    const { Facturacion } = models;

    const previas = await Facturacion.findAll({ where: { operationId } });
    if (previas.length) {
        const total = previas.reduce((acc, f) => acc + Number(f.montoPesos), 0);
        return { facturados: previas.length, total, omitidos: 0, idempotente: true };
    }

    const preview = await previewFacturacion(models, ids, anio, mes);
    const aFacturar = preview.rows.filter(r => !r.yaFacturado);
    const config = await getConfigAbonos(models);
    const hoy = new Date().toISOString().slice(0, 10);

    // Snapshot de clienteId/servicioId desde los abonos (redundancia intencional).
    const abonos = await models.Abono.findAll({ where: { id: { [Op.in]: aFacturar.map(r => r.abonoId) } }, raw: true });
    const porId = Object.fromEntries(abonos.map(a => [a.id, a]));

    const tx = await Facturacion.sequelize.transaction();
    try {
        for (const r of aFacturar) {
            const abono = porId[r.abonoId];

            // Re-chequeo dentro de la transacción (carrera entre dos usuarios facturando).
            //
            // 🔴 El lock va sobre la fila del ABONO y no sobre el `findOne` de facturaciones.
            // Un `SELECT … FOR UPDATE` que no matchea nada —que es el caso normal: todavía no
            // se facturó ese período— toma un gap lock sobre el índice `(anio, mes)`, y el
            // INSERT de la línea siguiente necesita un *insert intention* en ese mismo hueco:
            // dos facturaciones simultáneas de abonos DISTINTOS se trababan entre sí. Es el
            // mismo mecanismo que el deadlock de `abono_tramos`, y acá era peor porque el gap
            // serializaba abonos que no tienen nada que ver.
            //
            // Lockear el abono por su clave primaria toma un lock de REGISTRO: dos
            // transacciones que facturan el MISMO abono se serializan (que es justo lo que hay
            // que proteger — la segunda ve la fila recién insertada y la omite) y dos que
            // facturan abonos distintos no se cruzan nunca.
            await models.Abono.findByPk(r.abonoId, { transaction: tx, lock: tx.LOCK.UPDATE });

            const vigente = await Facturacion.findOne({
                where: { abonoId: r.abonoId, anio: preview.anio, mes: preview.mes, anuladaAt: null },
                transaction: tx,
            });
            if (vigente) continue;
            await Facturacion.create({
                abonoId: r.abonoId,
                clienteId: abono.clienteId,
                servicioId: abono.servicioId,
                anio: preview.anio,
                mes: preview.mes,
                moneda: r.moneda,
                precio: r.precio,
                cotizacion: r.moneda === 'USD' ? config.cotizacion : null,
                montoPesos: r.montoPesos,
                // Snapshot de CÓMO se llegó al precio, no solo de cuánto fue: la cantidad de
                // usuarios y la tabla de precios del abono se van a mover, y sin esto el mes
                // que viene nadie puede explicar por qué un período salió 96 y el otro 80.
                cantidad: r.cantidad ?? null,
                detalle: r.detalle ?? null,
                fecha: hoy,
                userId,
                operationId,
            }, { transaction: tx });
        }
        await tx.commit();
    } catch (e) {
        await tx.rollback();
        throw e;
    }

    // El total y el conteo reales salen de lo efectivamente insertado (bug #13 del legado:
    // el mensaje mostraba el total previsto, no el insertado).
    const insertadas = await Facturacion.findAll({ where: { operationId } });
    const total = insertadas.reduce((acc, f) => acc + Number(f.montoPesos), 0);
    return { facturados: insertadas.length, total, omitidos: preview.yaFacturados };
};

/**
 * Factura un período **y lo emite en Xubio**, que desde ahora es UNA sola operación.
 *
 * ## Por qué una sola
 *
 * Antes eran dos trabajos separados: facturar acá y después cargarlo a mano en el ERP, con una
 * pantalla —«Cambios para el ERP»— cuyo único propósito era no perder el hilo entre los dos.
 * Esa pantalla desapareció porque el paso manual desapareció.
 *
 * ## Si Xubio no puede emitir, NO se factura
 *
 * Decisión del negocio, y es la que hace que la unificación sirva: si un comprobante lo rechaza
 * Xubio, ese abono queda **sin facturar** y se reintenta cuando se resuelva. La alternativa
 * —registrar igual y dejar la emisión pendiente— reintroduce exactamente los dos estados
 * desalineados que esto viene a sacar.
 *
 * Esto NO lo decide esta función: lo garantiza `emision.service.js`, que registra la
 * facturación interna **solo de los comprobantes que efectivamente se emitieron**.
 *
 * ## La excepción: Xubio sin configurar
 *
 * Si la integración no está instalada o no tiene credenciales, se factura solo acá. No es un
 * atajo: el módulo `xubio` es pluggable y facturar no puede dejar de funcionar en una
 * instalación que no lo use. La respuesta lo dice en `xubio.motivo`, y la vista previa lo
 * avisa ANTES de confirmar, para que nadie descubra después que no se emitió.
 * @param {object} models - Modelos de la app.
 * @param {number|null} userId - Quién factura.
 * @param {number[]} ids - Abonos seleccionados.
 * @param {number} anio - Año del período.
 * @param {number} mes - Mes del período.
 * @param {string} operationId - UUID del cliente para idempotencia.
 * @param {string|null} [noEmitir] - Si hay motivo para NO emitir, el texto que lo explica.
 * @returns {Promise<object>} Lo facturado y, si hubo, el detalle de la emisión.
 */
export const facturarPeriodo = async (models, userId, ids, anio, mes, operationId, noEmitir = null) => {
    const { anio: a, mes: m } = checkPeriodo(anio, mes);
    const preview = await previewFacturacion(models, ids, a, m);
    const pendientes = preview.rows.filter(r => !r.yaFacturado).map(r => r.abonoId);

    const sinEmitir = async (motivo) => {
        const r = await aplicarFacturacion(models, userId, ids, a, m, operationId);
        return { ...r, xubio: { emitido: false, motivo } };
    };

    if (!pendientes.length) return sinEmitir('No había nada para facturar en el período.');
    // El motivo lo arma el controller (permiso, o un pedido explícito de no emitir): son
    // causas distintas y cada una manda a mirar un lugar distinto.
    if (noEmitir) return sinEmitir(noEmitir);
    if (!preview.xubio?.disponible) return sinEmitir(preview.xubio?.motivo ?? 'Xubio no está disponible.');

    const x = await xubioSiEstá(models);
    // `emitir` hace el portón, arma, manda a Xubio y registra la facturación de lo que salió.
    const emision = await x.emision.emitir(models, { abonoIds: pendientes, anio: a, mes: m, userId, operationId });

    return {
        facturados: emision.facturacion.registradas,
        total: emision.facturacion.total,
        omitidos: preview.yaFacturados,
        xubio: { emitido: true, ...emision }
    };
};

/**
 * Lista facturaciones (histórico) con filtros y paginación. Las anuladas se excluyen
 * por defecto (incluirAnuladas=true las muestra, marcadas).
 * @param {object} models - Modelos de la app.
 * @param {object} [query] - { anio, mes, clienteId, abonoId, incluirAnuladas, page, limit }.
 * @returns {Promise<{rows: object[], count: number, page: number, limit: number, totalPesos: number}>}
 */
/** Columnas ordenables del listado de facturaciones. */
const ordenFacturaciones = (models) => ({
    periodo: [['anio', 'ASC'], ['mes', 'ASC']],
    cliente: [[models.Cliente, 'nombre', 'ASC']],
    servicio: [[models.Servicio, 'nombre', 'ASC']],
    precio: [['moneda', 'ASC'], ['precio', 'ASC']],
    montoPesos: [['montoPesos', 'ASC']],
    facturadaAt: [['facturadaAt', 'ASC']],
    anuladaAt: [['anuladaAt', 'ASC']],
});

export const listFacturaciones = async (models, query = {}) => {
    const { Facturacion, Cliente, Servicio, User } = models;
    const where = {};
    if (query.anio) where.anio = Number(query.anio);
    if (query.mes) where.mes = Number(query.mes);
    if (query.clienteId) where.clienteId = Number(query.clienteId);
    if (query.abonoId) where.abonoId = Number(query.abonoId);
    if (query.incluirAnuladas !== 'true') where.anuladaAt = null;

    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 200);

    const { rows, count } = await Facturacion.findAndCountAll({
        where,
        include: [
            { model: Cliente, attributes: ['id', 'nombre'] },
            { model: Servicio, attributes: ['id', 'nombre'] },
            ...(User ? [{ model: User, attributes: ['id', 'name', 'lastName'] }] : []),
        ],
        limit,
        offset: (page - 1) * limit,
        order: ordenSeguro(query, ordenFacturaciones(models), [['anio', 'DESC'], ['mes', 'DESC'], ['id', 'DESC']]),
        distinct: true,
    });

    // Total en pesos del set filtrado completo (solo vigentes, para el tile).
    const totalPesos = Number(await Facturacion.sum('montoPesos', { where: { ...where, anuladaAt: null } })) || 0;

    const filas = rows.map(r => r.toJSON());
    return { rows: await conEmisionXubio(models, filas), count, page, limit, totalPesos };
};

/**
 * Le agrega a cada facturación el estado de su comprobante en Xubio.
 *
 * ⚠️ **Se consulta en una sola query por página, no una por fila**: varias facturaciones del
 * mismo mes comparten comprobante (uno agrupa todos los abonos de un cliente + forma), así que
 * el N+1 acá sería además redundante.
 *
 * Una facturación SIN comprobante no es una anomalía: así quedó todo lo facturado antes de que
 * existiera la integración, y así queda lo que se factura con Xubio sin configurar. Por eso el
 * campo es `null` y no un estado inventado tipo «pendiente», que invitaría a buscar en Xubio
 * algo que nunca se mandó.
 * @param {object} models - Modelos de la app.
 * @param {object[]} filas - Facturaciones ya serializadas.
 * @returns {Promise<object[]>} Las mismas filas con `xubio` adentro.
 */
const conEmisionXubio = async (models, filas) => {
    const { XubioComprobante } = models;
    const ids = [...new Set(filas.map(f => f.xubioComprobanteId).filter(v => v != null))];
    if (!XubioComprobante || !ids.length) return filas.map(f => ({ ...f, xubio: null }));

    const comprobantes = await XubioComprobante.findAll({
        where: { id: { [Op.in]: ids } },
        // Sin `payload` ni `respuesta`: son dos JSON enteros por fila y acá no se miran.
        attributes: ['id', 'externalId', 'estado', 'numeroDocumento', 'cae', 'total', 'error', 'nota', 'resueltoAMano'],
        raw: true
    });
    const porId = new Map(comprobantes.map(c => [c.id, c]));
    return filas.map(f => ({ ...f, xubio: porId.get(f.xubioComprobanteId) ?? null }));
};

/**
 * Anula una facturación (no-destructivo, auditado). El período queda re-facturable.
 * @param {object} models - Modelos de la app.
 * @param {number|null} userId - Quién anula.
 * @param {number} id - Facturación a anular.
 * @param {string} motivo - Motivo (obligatorio: la anulación siempre se explica).
 * @returns {Promise<object|null>} La facturación anulada o null si no existe.
 * @throws {Error} 400 si ya estaba anulada.
 */
export const anularFacturacion = async (models, userId, id, motivo) => {
    const { Facturacion } = models;
    const fact = await Facturacion.findByPk(id);
    if (!fact) return null;
    if (fact.anuladaAt) throw bizError(400, 'La facturación ya estaba anulada');
    await fact.update({ anuladaAt: new Date(), anuladaPor: userId, motivoAnulacion: motivo });
    return fact;
};
