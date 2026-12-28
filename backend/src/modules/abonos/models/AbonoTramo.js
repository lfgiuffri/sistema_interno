import { DataTypes } from 'sequelize';

/**
 * Modelo AbonoTramo: una fila de la tabla de precios de UN abono.
 *
 * ## Por qué una sola tabla para dos tipos de abono
 *
 * «Por usuario» y «plan» tienen la misma FORMA —una lista de filas con topes y un precio— y
 * se diferencian solo en qué significa ese precio:
 *
 * | tipo del abono | la fila dice                          | el precio es |
 * |----------------|---------------------------------------|--------------|
 * | `por_usuario`  | «hasta 10 usuarios»                   | UNITARIO: se multiplica por la cantidad |
 * | `plan`         | «Pro: hasta 2.000 pedidos y $10M»     | el TOTAL del abono, tal cual |
 *
 * Partirlas en dos tablas duplicaría el ABM, los validators y el reemplazo transaccional del
 * conjunto para ganar dos columnas que quedan en null. Las que un tipo no usa se dejan vacías.
 *
 * ## Las filas son de CADA abono, no de un catálogo
 *
 * Decisión del negocio (2026-12-28): no hay planes fijos ni una lista de precios por sistema
 * —cada abono se negocia con su cliente—, así que los tramos nacen y mueren con su abono y no
 * se comparten. Eso es también lo que hace seguro reemplazar el conjunto entero al editarlo:
 * no hay otro abono mirando estas filas.
 *
 * ⚠️ **`hastaCantidad` / `hastaImporte` en NULL significan SIN TOPE**, no «cero». Es la fila
 * «más de 20 usuarios» del ejemplo del negocio, y es la que atrapa cualquier cantidad que no
 * entre en las anteriores. Un abono por usuario sin fila abierta es válido, pero una cantidad
 * por encima del tope más alto no se puede facturar y `calcularPrecio` lo dice: no hay precio
 * acordado para esa cantidad, y adivinarlo sería cobrarle al cliente un número inventado.
 *
 * ⚠️ **`contratado` reemplaza a un `abonos.tramoId`**, a propósito. Los tramos se editan
 * reemplazando el conjunto completo, así que un puntero desde el abono quedaría apuntando a
 * una fila dada de baja en cada edición y habría que re-apuntarlo a mano. Con la marca en la
 * fila, el conjunto nuevo llega ya diciendo cuál es la variante contratada. Solo lo usa el
 * tipo `plan` (en `por_usuario` el tramo lo elige la cantidad); el service garantiza que haya
 * exactamente uno.
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} El modelo AbonoTramo.
 */
export const defineAbonoTramoModel = (db) => {
    const AbonoTramo = db.define('abono_tramos', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        abonoId: { type: DataTypes.INTEGER, allowNull: false },
        // Orden de PRESENTACIÓN. El cálculo NO lo usa: ordena por el tope, así que una tabla
        // cargada en desorden factura bien igual (ver `tramosOrdenados`).
        orden: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        // Nombre de la variante («Básico», «Pro»). Obligatorio en los planes —es cómo se la
        // identifica en la factura y en el historial— e irrelevante en «por usuario», donde
        // la fila se nombra sola por su tope.
        nombre: { type: DataTypes.STRING(60), allowNull: true },
        // Tope superior INCLUSIVE: «hasta 10» cubre exactamente hasta 10. NULL = sin tope.
        hastaCantidad: { type: DataTypes.INTEGER, allowNull: true },
        hastaImporte: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
        // Unitario (`por_usuario`) o total del abono (`plan`), en la moneda DEL ABONO.
        precio: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
        // Solo `plan`: cuál de las variantes tiene contratada este cliente.
        contratado: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }
    }, {
        timestamps: true,
        // Se conservan los tramos dados de baja: son la tabla de precios con la que se facturó
        // un período, y el historial de precios del abono apunta a ella para explicarse.
        paranoid: true,
        indexes: [
            { fields: ['abonoId'] }
        ]
    });

    AbonoTramo.associate = (models) => {
        if (models.Abono) AbonoTramo.belongsTo(models.Abono, { foreignKey: 'abonoId' });
    };

    return AbonoTramo;
};
