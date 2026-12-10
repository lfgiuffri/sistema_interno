/**
 * Registro de cada comprobante que se le mandó (o se intentó mandar) a Xubio.
 *
 * Es la pieza que convierte «emitir» en una operación con memoria. Hace tres cosas que ninguna
 * otra tabla puede hacer:
 *
 * 1. **Evita el duplicado.** `externalId` es UNIQUE y la fila se reserva ANTES de llamar a
 *    Xubio. No se puede preguntarle a Xubio si ya emitimos algo (`GET /comprobanteVentaBean`
 *    solo filtra por fechas), así que la única barrera posible es la nuestra — y vive en el
 *    motor, no en un `if`, porque dos personas apretando el botón a la vez pasan los dos `if`.
 * 2. **Congela qué se mandó.** Un comprobante emitido no se edita. Cuando algo sale distinto a
 *    lo esperado, `payload` es la única respuesta confiable a «¿qué le mandamos exactamente?»:
 *    reconstruirlo después es imposible porque el abono, el dólar y el catálogo de Xubio ya se
 *    movieron.
 * 3. **Deja a la vista lo que NO se sabe.** Si el proceso muere entre el POST y la respuesta,
 *    la fila queda en `enviando` y eso significa literalmente «no sabemos si se emitió». Lo
 *    resuelve una persona mirando Xubio (`resueltoAMano`), nunca un reintento automático.
 *
 * `paranoid: false` a propósito, contra la convención del proyecto: esto es una bitácora de
 * actos fiscales irreversibles. Un soft-delete acá escondería del listado un comprobante que
 * en Xubio sigue existiendo, y encima dejaría ocupado el `externalId` que protege del
 * duplicado. No se borra; a lo sumo queda en `error`.
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} Modelo XubioComprobante.
 */
export const defineXubioComprobanteModel = (db) => {
    const { DataTypes } = db.Sequelize;

    const XubioComprobante = db.define('XubioComprobante', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        externalId: { type: DataTypes.STRING(64), allowNull: false, unique: true },
        clienteId: { type: DataTypes.INTEGER, allowNull: false },
        formaFacturacionId: { type: DataTypes.INTEGER, allowNull: true },
        anio: { type: DataTypes.SMALLINT, allowNull: false },
        mes: { type: DataTypes.TINYINT, allowNull: false },
        estado: {
            type: DataTypes.ENUM('enviando', 'emitido', 'error'),
            allowNull: false,
            defaultValue: 'enviando'
        },
        // Identificadores de Xubio. STRING y no INTEGER: son identificadores, no números con
        // los que se vaya a hacer aritmética, y el CAE tiene ceros a la izquierda.
        transaccionId: { type: DataTypes.STRING(64), allowNull: true },
        numeroDocumento: { type: DataTypes.STRING(64), allowNull: true },
        cae: { type: DataTypes.STRING(32), allowNull: true },
        total: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
        payload: { type: DataTypes.JSON, allowNull: true },
        respuesta: { type: DataTypes.JSON, allowNull: true },
        error: { type: DataTypes.TEXT, allowNull: true },
        operationId: { type: DataTypes.STRING(64), allowNull: true },
        userId: { type: DataTypes.INTEGER, allowNull: true },
        enviadoAt: { type: DataTypes.DATE, allowNull: true },
        resueltoAMano: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        nota: { type: DataTypes.STRING(255), allowNull: true }
    }, {
        tableName: 'xubio_comprobantes',
        timestamps: true,
        paranoid: false,
        indexes: [
            { fields: ['externalId'], unique: true, name: 'xubio_comprobantes_external_id' },
            { fields: ['anio', 'mes'] },
            { fields: ['clienteId'] },
            { fields: ['operationId'] }
        ]
    });

    XubioComprobante.associate = (models) => {
        if (models.Cliente) XubioComprobante.belongsTo(models.Cliente, { foreignKey: 'clienteId', as: 'cliente' });
        if (models.User) XubioComprobante.belongsTo(models.User, { foreignKey: 'userId', as: 'usuario' });
    };

    return XubioComprobante;
};
