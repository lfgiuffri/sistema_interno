/**
 * Mapeo con el ERP Xubio — Fase 1 (2026-12-09).
 *
 * Para emitir UNA factura, Xubio exige 25 campos obligatorios en el comprobante y 10 en cada
 * línea, y casi todos son referencias a catálogos suyos. Estas columnas son el puente: dónde
 * guardamos, de cada cosa nuestra, cuál es su equivalente allá.
 *
 * Dónde vive cada una, y por qué ahí:
 *   clientes.xubioClienteId            el `cliente` del comprobante
 *   servicios.xubioProductoId          el `producto` de cada línea (una línea = un servicio)
 *   areas.xubioCentroCostoId           el `centroDeCosto` de cada línea — va en el ÁREA y no en
 *                                      el servicio porque el servicio ya tiene `areaId` y lo
 *                                      hereda: con 8 servicios en 2 áreas, mapear 2 cosas en
 *                                      vez de 8 es menos superficie para que se desincronice
 *   formas_facturacions.xubioPuntoVentaId      el `puntoVenta` del comprobante
 *   formas_facturacions.xubioCondicionDePago   1 = cuenta corriente · 2 = contado
 *
 * ⚠️ El punto de venta va en la FORMA DE FACTURACIÓN y no en el cliente porque cada forma es
 * una identidad fiscal distinta (SRL, los dos monotributos, la sucursal) y cada una factura
 * con su propio punto de venta. Es también la razón por la que una factura agrupa por
 * cliente + forma: dos abonos del mismo cliente con formas distintas no pueden ir en el mismo
 * comprobante.
 *
 * Más la tabla `xubio_config`: la configuración GLOBAL del comprobante (lista de precios,
 * vendedor, depósito, provincia), que es igual para todos y no depende del cliente ni del
 * servicio. Es de UNA sola fila (id = 1).
 *
 * Todo ADITIVO y nullable: ninguna fila existente se toca y el sistema sigue funcionando
 * igual sin mapear nada. La migración es idempotente por `describeTable`, porque MariaDB hace
 * COMMIT implícito en DDL y una corrida a medias no se deshace.
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @param {object} Sequelize - Tipos.
 * @returns {Promise<void>}
 */
export const up = async (sequelize, Sequelize) => {
    const q = sequelize.getQueryInterface();
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));

    /**
     * Agrega una columna si la tabla existe y la columna no.
     * @param {string} tabla - Tabla.
     * @param {string} columna - Columna.
     * @param {object} def - Definición Sequelize.
     * @returns {Promise<void>}
     */
    const agregar = async (tabla, columna, def) => {
        if (!tablas.includes(tabla)) return;
        const cols = await q.describeTable(tabla);
        if (cols[columna]) return;
        await q.addColumn(tabla, columna, def);
        console.log(`   ✓ ${tabla}.${columna}`);
    };

    const idXubio = { type: Sequelize.INTEGER, allowNull: true };

    await agregar('clientes', 'xubioClienteId', idXubio);
    await agregar('servicios', 'xubioProductoId', idXubio);
    await agregar('areas', 'xubioCentroCostoId', idXubio);
    await agregar('formas_facturacions', 'xubioPuntoVentaId', idXubio);
    await agregar('formas_facturacions', 'xubioCondicionDePago', {
        type: Sequelize.TINYINT, allowNull: true
    });

    // La tabla de configuración global. `createTable` con los tipos explícitos y no
    // `sync()`: la regla de la casa es que todo cambio de schema sobre una base con datos va
    // por migración.
    if (!tablas.includes('xubio_config')) {
        await q.createTable('xubio_config', {
            id: { type: Sequelize.INTEGER, primaryKey: true, defaultValue: 1 },
            listaPrecioId: { type: Sequelize.INTEGER, allowNull: true },
            vendedorId: { type: Sequelize.INTEGER, allowNull: true },
            depositoId: { type: Sequelize.INTEGER, allowNull: true },
            provinciaId: { type: Sequelize.INTEGER, allowNull: true },
            tipoComprobante: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 1 },
            createdAt: { type: Sequelize.DATE, allowNull: false },
            updatedAt: { type: Sequelize.DATE, allowNull: false }
        });
        console.log('   ✓ xubio_config');
    }
};
