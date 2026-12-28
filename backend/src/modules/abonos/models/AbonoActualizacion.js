import { DataTypes } from 'sequelize';

/**
 * Modelo AbonoActualizacion: historial INMUTABLE de actualizaciones de precio de un abono.
 * Bitácora append-only: nunca se edita ni se borra desde la app (no es paranoid a propósito).
 * `operationId` da idempotencia a los flujos preview→aplicar (un doble submit no aplica
 * el aumento dos veces — corrige el bug #10 del sistema legado).
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} El modelo AbonoActualizacion.
 */
export const defineAbonoActualizacionModel = (db) => {
    const AbonoActualizacion = db.define('abono_actualizaciones', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        abonoId: { type: DataTypes.INTEGER, allowNull: false },
        fecha: { type: DataTypes.DATEONLY, allowNull: false },
        moneda: { type: DataTypes.ENUM('ARS', 'USD'), allowNull: false },
        precioAnterior: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
        precioNuevo: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
        // Cómo se llegó al precio nuevo:
        //  - 'porcentaje'  (ARS) y 'cotizacion' (USD): los dos flujos de siempre.
        //  - 'cantidad': cambió la cantidad contratada de un abono por usuario. Es un cambio
        //    de precio como cualquier otro —se le factura otra cosa al cliente— y por eso
        //    deja fila acá, aunque se haga desde el formulario y no desde «Actualizar precio».
        //  - 'tarifa': se redefinió la tabla de precios del abono (tramos, mínimo o el tipo).
        tipo: { type: DataTypes.ENUM('porcentaje', 'cotizacion', 'cantidad', 'tarifa'), allowNull: false },
        porcentaje: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
        cotizacion: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
        // Equivalente en pesos del precio nuevo (solo abonos USD; informativo/histórico).
        precioPesos: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
        // Cantidad contratada antes y después (solo abonos por usuario). Sin estos dos, una
        // fila que dice «de USD 80 a USD 96» no distingue un aumento de precio de dos
        // usuarios nuevos, que son cosas distintas al revisar qué se le cobró a un cliente.
        cantidadAnterior: { type: DataTypes.INTEGER, allowNull: true },
        cantidadNueva: { type: DataTypes.INTEGER, allowNull: true },
        // Texto legible de la tarifa aplicada («15 usuarios × USD 8», «Plan Pro»).
        detalle: { type: DataTypes.STRING(255), allowNull: true },
        userId: { type: DataTypes.INTEGER, allowNull: true },
        // Idempotencia del flujo aplicar: mismo operationId → no se re-aplica.
        operationId: { type: DataTypes.STRING(64), allowNull: true }
    }, {
        timestamps: true,
        updatedAt: false, // bitácora: solo createdAt
        indexes: [
            { fields: ['abonoId', 'fecha'] },
            { unique: true, fields: ['abonoId', 'operationId'] }
        ]
    });

    AbonoActualizacion.associate = (models) => {
        if (models.Abono) AbonoActualizacion.belongsTo(models.Abono, { foreignKey: 'abonoId' });
        if (models.User) AbonoActualizacion.belongsTo(models.User, { foreignKey: 'userId' });
    };

    return AbonoActualizacion;
};
