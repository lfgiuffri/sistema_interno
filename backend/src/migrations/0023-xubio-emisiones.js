/**
 * Emisión de comprobantes en Xubio — Fase 3 (2026-12-10).
 *
 * Hasta acá la integración solo leía. Esta migración crea el REGISTRO de lo que se emite, que
 * es lo que hace que emitir sea una operación segura y no un disparo a ciegas.
 *
 * ## `xubio_comprobantes` — por qué existe una tabla nuestra
 *
 * ⚠️ **No se le puede preguntar a Xubio «¿ya emití esto?»**: `GET /comprobanteVentaBean` solo
 * filtra por fechas, no por `externalId`. Así que la protección contra duplicados tiene que
 * ser NUESTRA, y por eso `externalId` lleva un índice **UNIQUE**: la fila se reserva ANTES de
 * llamar a Xubio, de modo que un segundo intento del mismo lote choca contra la base y no
 * contra el ERP. La restricción vive en el motor y no en un `if` del service porque dos
 * personas apretando el botón a la vez pasan los dos `if`.
 *
 * ## Por qué se guarda el payload y la respuesta enteros
 *
 * Un comprobante emitido no se edita: se corrige con una nota de crédito. Cuando algo sale
 * distinto a lo esperado, la pregunta es «¿qué le mandamos exactamente?», y reconstruirlo
 * después es imposible: el abono pudo cambiar de precio, el dólar se movió y el catálogo de
 * Xubio también. El payload congelado es la única respuesta confiable.
 *
 * ## Los tres estados, y por qué `enviando` no es un detalle
 *
 * `enviando` → `emitido` | `error`. El estado intermedio existe porque entre el POST y la
 * respuesta el proceso puede morir (un reinicio, un timeout de red) y ahí **no se sabe** si
 * Xubio creó el comprobante o no. Una fila trabada en `enviando` es justamente eso: una duda,
 * y la resuelve una persona mirando Xubio. Reintentar sola sería la forma más rápida de
 * emitirle dos facturas al mismo cliente.
 *
 * ## `facturaciones.xubioComprobanteId`
 *
 * Emitir en Xubio TAMBIÉN registra la facturación interna, y esta columna las ata. Sin el
 * vínculo quedarían dos verdades sobre el mismo mes y `GET /abonos/cambios` —cuya base entera
 * es «cada Facturacion es lo que el ERP sabe»— empezaría a mentir.
 *
 * Todo aditivo: ninguna fila existente se toca. Idempotente por `describeTable` / lista de
 * tablas, porque MariaDB hace COMMIT implícito en DDL y una corrida a medias no se deshace.
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @param {object} Sequelize - Tipos.
 * @returns {Promise<void>}
 */
export const up = async (sequelize, Sequelize) => {
    const q = sequelize.getQueryInterface();
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));

    if (!tablas.includes('xubio_comprobantes')) {
        await q.createTable('xubio_comprobantes', {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            // La clave idempotente: `SI-<añomes>-C<cliente>-F<forma>`. UNIQUE más abajo.
            externalId: { type: Sequelize.STRING(64), allowNull: false },
            clienteId: { type: Sequelize.INTEGER, allowNull: false },
            formaFacturacionId: { type: Sequelize.INTEGER, allowNull: true },
            anio: { type: Sequelize.SMALLINT, allowNull: false },
            mes: { type: Sequelize.TINYINT, allowNull: false },
            estado: {
                type: Sequelize.ENUM('enviando', 'emitido', 'error'),
                allowNull: false,
                defaultValue: 'enviando'
            },
            // Lo que devuelve Xubio. `transaccionid` es su identificador interno y es lo que
            // permite volver a encontrar el comprobante allá; el número y el CAE son lo que ve
            // el cliente. Los tres como STRING: son identificadores, no números con los que se
            // vaya a hacer aritmética.
            transaccionId: { type: Sequelize.STRING(64), allowNull: true },
            numeroDocumento: { type: Sequelize.STRING(64), allowNull: true },
            cae: { type: Sequelize.STRING(32), allowNull: true },
            total: { type: Sequelize.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
            // Congelados: qué se mandó y qué contestó. Ver el encabezado.
            payload: { type: Sequelize.JSON, allowNull: true },
            respuesta: { type: Sequelize.JSON, allowNull: true },
            error: { type: Sequelize.TEXT, allowNull: true },
            operationId: { type: Sequelize.STRING(64), allowNull: true },
            userId: { type: Sequelize.INTEGER, allowNull: true },
            enviadoAt: { type: Sequelize.DATE, allowNull: true },
            // Marca que el desenlace lo decidió una PERSONA mirando Xubio, no el sistema. Sin
            // esto, una fila resuelta a mano se leería como una emisión verificada.
            resueltoAMano: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
            nota: { type: Sequelize.STRING(255), allowNull: true },
            createdAt: { type: Sequelize.DATE, allowNull: false },
            updatedAt: { type: Sequelize.DATE, allowNull: false }
        });
        await q.addIndex('xubio_comprobantes', ['externalId'], {
            unique: true, name: 'xubio_comprobantes_external_id'
        });
        await q.addIndex('xubio_comprobantes', ['anio', 'mes']);
        await q.addIndex('xubio_comprobantes', ['clienteId']);
        await q.addIndex('xubio_comprobantes', ['operationId']);
        console.log('   ✓ xubio_comprobantes');
    }

    if (tablas.includes('facturaciones')) {
        const cols = await q.describeTable('facturaciones');
        if (!cols.xubioComprobanteId) {
            await q.addColumn('facturaciones', 'xubioComprobanteId', {
                type: Sequelize.INTEGER, allowNull: true
            });
            await q.addIndex('facturaciones', ['xubioComprobanteId']);
            console.log('   ✓ facturaciones.xubioComprobanteId');
        }
    }
};
