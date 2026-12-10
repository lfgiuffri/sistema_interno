/**
 * Configuración GLOBAL de la integración con Xubio: lo que es igual para todos los
 * comprobantes y no depende del cliente ni del servicio.
 *
 * Es una tabla de UNA sola fila (id = 1). Se eligió así en vez de meter las claves en el
 * registro de `app-config` porque esas se muestran en la pantalla de Configuración general,
 * donde «id 47 de la lista de precios de Xubio» no le dice nada a nadie: pertenecen a la
 * pantalla de Xubio, al lado de los catálogos de donde salen los valores.
 *
 * Todos los campos son NULLABLE a propósito: la integración se configura de a poco y el
 * sistema tiene que seguir funcionando con el mapeo a medias. Qué falta lo dice
 * `/xubio/preparacion`, no una restricción de la base.
 * @param {import('sequelize').Sequelize} db - Conexión.
 * @returns {import('sequelize').ModelStatic<any>} Modelo XubioConfig.
 */
export const defineXubioConfigModel = (db) => {
    const { DataTypes } = db.Sequelize;

    const XubioConfig = db.define('XubioConfig', {
        id: { type: DataTypes.INTEGER, primaryKey: true, defaultValue: 1 },
        // Referencias a catálogos de Xubio, obligatorias en el comprobante.
        listaPrecioId: { type: DataTypes.INTEGER, allowNull: true },
        vendedorId: { type: DataTypes.INTEGER, allowNull: true },
        depositoId: { type: DataTypes.INTEGER, allowNull: true },
        // 1 = Factura. Se guarda configurable por si algún día se emite otra cosa, pero el
        // default cubre el único caso que existe hoy.
        tipoComprobante: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 }
    }, {
        tableName: 'xubio_config',
        timestamps: true,
        paranoid: false // fila única de configuración: un soft-delete acá no significa nada
    });

    return XubioConfig;
};
