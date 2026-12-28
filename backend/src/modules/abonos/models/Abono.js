import { DataTypes } from 'sequelize';

/**
 * Modelo Abono: servicio recurrente contratado por un cliente, que se factura mes a mes.
 *
 * Reglas de negocio clave (del sistema legado, ver ../analisis_app_php/05):
 *  - `periodoMeses` NO es la periodicidad de facturación (que es mensual e implícita):
 *    es cada cuántos meses corresponde ACTUALIZAR el precio.
 *  - Los abonos en USD guardan el precio EN DÓLARES; el equivalente en pesos se calcula
 *    con la cotización global y solo se congela al facturar.
 *  - Un abono NACE INACTIVO (se activa cuando el proyecto asociado está terminado).
 *    Los inactivos no se facturan, no se actualizan y no suman en totales.
 *  - `tipo` dice cómo se LLEGA al precio, no reemplaza a `precio`: en `por_usuario` y `plan`
 *    el monto sale de la tabla de tramos (`calcularPrecio`) y se guarda igual en `precio`,
 *    que sigue siendo la única columna que miran el listado, los totales, la facturación y
 *    el payload de Xubio. Calcularlo al vuelo en cada lectura habría obligado a reescribir
 *    todas esas consultas y a que el total del mes dependiera de datos que ya se movieron.
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} El modelo Abono.
 */
export const defineAbonoModel = (db) => {
    const Abono = db.define('abonos', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        clienteId: { type: DataTypes.INTEGER, allowNull: false },
        servicioId: { type: DataTypes.INTEGER, allowNull: false },
        // Referencia para distinguir dos abonos del mismo servicio (ej. qué e-commerce).
        descripcion: { type: DataTypes.STRING(255), allowNull: true },
        moneda: { type: DataTypes.ENUM('ARS', 'USD'), allowNull: false, defaultValue: 'USD' },
        precio: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
        // Cómo se calcula el precio. `fijo` es lo que hubo siempre (el precio se escribe a
        // mano); los otros dos lo derivan de `abono_tramos`.
        tipo: { type: DataTypes.ENUM('fijo', 'por_usuario', 'plan'), allowNull: false, defaultValue: 'fijo' },
        // Solo `por_usuario`: cuántos usuarios tiene hoy el cliente.
        cantidad: { type: DataTypes.INTEGER, allowNull: true },
        // Piso de FACTURACIÓN, no una validación: con un mínimo de 5 y 3 usuarios reales, se
        // le factura por 5. Es el «mínimo contratado» del acuerdo comercial, así que la
        // cantidad real se guarda tal cual y el piso se aplica solo al cobrar.
        cantidadMinima: { type: DataTypes.INTEGER, allowNull: true },
        // Qué miden «cantidad» e «importe» en ESTE abono: usuarios, sitios, conexiones,
        // pedidos, facturación… Viven acá y no en una lista fija porque dependen del sistema
        // que se está comercializando, y son lo que hace legible la línea de la factura.
        etiquetaCantidad: { type: DataTypes.STRING(40), allowNull: true },
        etiquetaImporte: { type: DataTypes.STRING(40), allowNull: true },
        fechaInicio: { type: DataTypes.DATEONLY, allowNull: false },
        // Cada cuántos meses corresponde actualizar el precio (alertas del panel).
        periodoMeses: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 12 },
        fechaUltimaActualizacion: { type: DataTypes.DATEONLY, allowNull: true },
        formaFacturacionId: { type: DataTypes.INTEGER, allowNull: true },
        observaciones: { type: DataTypes.TEXT, allowNull: true },
        // Override del producto de Xubio para ESTE abono. Lo normal es que el producto se
        // deduzca del servicio + el monto en dólares (`xubio/producto.service.js`); esta
        // columna es el escape para lo que la convención no cubre (una variante «SIN IVA», un
        // monto sin producto). Si está cargada, gana sobre todo lo demás.
        xubioProductoId: { type: DataTypes.INTEGER, allowNull: true },
        activo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }
    }, {
        timestamps: true,
        paranoid: true,
        indexes: [
            { fields: ['clienteId'] },
            { fields: ['servicioId'] },
            { fields: ['formaFacturacionId'] },
            { fields: ['activo'] },
            { fields: ['tipo'] }
        ]
    });

    Abono.associate = (models) => {
        if (models.Cliente) Abono.belongsTo(models.Cliente, { foreignKey: 'clienteId' });
        if (models.Servicio) Abono.belongsTo(models.Servicio, { foreignKey: 'servicioId' });
        if (models.FormaFacturacion) Abono.belongsTo(models.FormaFacturacion, { foreignKey: 'formaFacturacionId', as: 'formaFacturacion' });
        if (models.AbonoActualizacion) Abono.hasMany(models.AbonoActualizacion, { foreignKey: 'abonoId' });
        if (models.AbonoTramo) Abono.hasMany(models.AbonoTramo, { foreignKey: 'abonoId', as: 'tramos' });
        if (models.Facturacion) Abono.hasMany(models.Facturacion, { foreignKey: 'abonoId' });
    };

    return Abono;
};
