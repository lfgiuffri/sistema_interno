/**
 * Xubio — el IVA sale de la forma, la provincia sale del cliente (2026-12-09).
 *
 * Dos correcciones que vinieron del negocio y que la lectura de una sola factura no podía dar.
 *
 * ## 1. `formas_facturacions.facturaConIva`
 *
 * Regla: **si el punto de venta no es WEBSERVICES, el producto que va es el «SIN IVA»**. En el
 * catálogo de Xubio cada abono existe duplicado («Abono Desarrollo Sitio web 100» y «Abono
 * Desarrollo Sitio web 100 SIN IVA»), y cuál de los dos corresponde depende de con qué
 * identidad fiscal se factura. No es un caso de borde: hoy 30 de los 69 abonos activos salen
 * por una forma que no es la SRL.
 *
 * ⚠️ **La bandera vive en la FORMA y no se decide comparando el nombre del punto de venta.**
 * Las dos cosas dan el mismo resultado hoy, pero el nombre vive en Xubio: si alguien renombra
 * «WEBSERVICES», todas las facturas se darían vuelta en silencio y el error se vería recién en
 * la factura emitida. Además la forma de facturación YA es la identidad fiscal del sistema
 * (SRL, los dos monotributos, la sucursal), que es exactamente lo que determina si lleva IVA:
 * el punto de venta es una consecuencia de eso, no la causa.
 *
 * El seed reproduce la realidad de HOY en esta instalación: con IVA la forma mapeada al punto
 * de venta 144674 (WEBSERVICES), sin IVA las demás que ya tengan punto de venta. Una forma sin
 * mapear queda en el default `true` y no importa: sin punto de venta no se puede emitir igual.
 *
 * ## 2. Se va `xubio_config.provinciaId`
 *
 * La provincia NO es global: es del cliente — un cliente de Rosario factura «Santa Fe» y uno
 * de CABA factura «Ciudad Autónoma de Buenos Aires». Y no hace falta guardarla, porque **el
 * cliente de Xubio ya la trae**: su `clienteBean` devuelve `provincia: {id, nombre}`. Se lee
 * de ahí al emitir, igual que los CUIT, que tampoco se replican acá. Un dato duplicado es un
 * dato que se desincroniza.
 *
 * La columna se borra para que no quede un control en la pantalla que no hace nada: una
 * configuración que se puede cargar y que el sistema ignora es peor que no tenerla.
 *
 * ⚠️ El DROP va con un ALTER a mano y no con `queryInterface.removeColumn`, que rompe con el
 * conector de MariaDB («Cannot delete property 'meta' of [object Array]»). Mismo choque que
 * en las migraciones 0010 y 0012.
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @param {object} Sequelize - Tipos.
 * @returns {Promise<void>}
 */
export const up = async (sequelize, Sequelize) => {
    const q = sequelize.getQueryInterface();
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));

    if (tablas.includes('formas_facturacions')) {
        const cols = await q.describeTable('formas_facturacions');
        if (!cols.facturaConIva) {
            await q.addColumn('formas_facturacions', 'facturaConIva', {
                type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true
            });
            // El id del punto de venta WEBSERVICES en la cuenta de Xubio de la empresa. Va
            // literal a propósito: es un seed de los datos que ya existen, y a partir de acá
            // el dato es explícito y se edita desde la pantalla de formas de facturación.
            const [filas] = await sequelize.query(
                'UPDATE formas_facturacions SET facturaConIva = (xubioPuntoVentaId = 144674) WHERE xubioPuntoVentaId IS NOT NULL'
            );
            console.log(`   ✓ formas_facturacions.facturaConIva (sembradas ${filas?.affectedRows ?? '?'} formas ya mapeadas)`);
        }
    }

    if (tablas.includes('xubio_config')) {
        const cols = await q.describeTable('xubio_config');
        if (cols.provinciaId) {
            await sequelize.query('ALTER TABLE xubio_config DROP COLUMN provinciaId');
            console.log('   ✓ xubio_config.provinciaId eliminada (la provincia sale del cliente)');
        }
    }
};
