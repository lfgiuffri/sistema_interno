/**
 * Se va `abono_erp_marcas` — la carga manual en el ERP dejó de existir (2026-12-10).
 *
 * Esa tabla guardaba «este abono ya lo cargué a mano en Xubio»: una marca por abono con los
 * VALORES marcados, para que caducara sola cuando el precio o la cotización se movieran. Era
 * la pieza que hacía usable la pantalla «Cambios para el ERP», donde alguien iba fila por fila
 * copiando montos a Xubio y tachando lo hecho.
 *
 * Desde que facturar emite directamente en Xubio, ese trabajo manual no existe: no hay nada
 * que tachar, y una marca de «ya lo cargué» no significa nada. La pantalla, sus endpoints y el
 * cálculo del parte (`cambiosDesdeFacturacion`) se fueron con ella.
 *
 * ⚠️ **Esto BORRA datos y no se deshace.** Se eligió igual por sobre dejar la tabla huérfana:
 * las marcas eran efímeras por diseño —caducaban solas ante cualquier cambio— y no son
 * auditoría de nada. Lo que sí es auditoría, la facturación de cada período, vive en
 * `facturaciones` y ahora además está atada a su comprobante de Xubio por
 * `facturaciones.xubioComprobanteId`. Dejar schema muerto en la base es un costo permanente
 * para el próximo que la lea.
 *
 * Idempotente: si la tabla no está, no hace nada.
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @param {object} Sequelize - Tipos (sin uso acá).
 * @returns {Promise<void>}
 */
export const up = async (sequelize, Sequelize) => { // eslint-disable-line no-unused-vars
    const q = sequelize.getQueryInterface();
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));
    if (!tablas.includes('abono_erp_marcas')) return;

    // ⚠️ `DROP TABLE` a mano y no `queryInterface.dropTable`: el conector de MariaDB rompe con
    // «Cannot delete property 'meta' of [object Array]» en varias de sus operaciones de DDL
    // —ya pasó con `removeColumn` en las migraciones 0010 y 0012— y una migración que explota
    // a mitad en un motor que hace COMMIT implícito no se deshace.
    await sequelize.query('DROP TABLE abono_erp_marcas');
    console.log('   ✓ abono_erp_marcas eliminada (la carga manual en el ERP ya no existe)');
};
