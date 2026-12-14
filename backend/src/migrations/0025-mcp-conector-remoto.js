/**
 * Conector remoto del MCP — tokens personales (2026-12-14).
 *
 * El MCP del Sistema Interno corre por **stdio** en la máquina de cada persona, y eso es una
 * decisión de diseño, no una limitación: no agrega superficie pública, y las credenciales no
 * salen de la computadora. Lo que esta tabla habilita es la excepción: **Claude Duet corre en
 * la nube**, así que un proceso local le resulta inalcanzable y la única forma de que lo vea
 * es un endpoint HTTP.
 *
 * ## Por qué un token propio y no el access token de la app
 *
 * El access token dura 15 minutos. Un conector se configura UNA vez y tiene que seguir
 * andando; pegar ahí un token de sesión significa que deja de funcionar esa misma tarde.
 *
 * ## Por qué uno POR PERSONA y no uno del sistema
 *
 * Es la propiedad central del MCP: **actúa como una persona, nunca como el sistema**. Un token
 * compartido rompería las dos cosas que se derivan de eso — que cada quien vea solo lo que su
 * rol permite, y que lo que se consultó tenga un dueño. Por eso la fila cuelga de `userId`, el
 * filtro de capabilities sigue siendo el del dueño, y revocar uno no afecta a los demás.
 *
 * ## El token se guarda HASHEADO
 *
 * Mismo patrón que los tokens del agente de monitoreo: sha256 en la base, el valor en claro se
 * muestra una sola vez al crearlo. Si alguien se queda con una copia de la base, no se queda
 * con los conectores.
 *
 * ⚠️ `revocadoAt` en vez de borrar la fila: saber que un conector EXISTIÓ y cuándo dejó de
 * valer es justamente lo que se quiere poder responder después.
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @param {object} Sequelize - Tipos.
 * @returns {Promise<void>}
 */
export const up = async (sequelize, Sequelize) => {
    const q = sequelize.getQueryInterface();
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));
    if (tablas.includes('mcp_tokens')) return;

    await q.createTable('mcp_tokens', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        userId: { type: Sequelize.INTEGER, allowNull: false },
        // Para distinguir «mi Duet» de «mi Claude del celular» al revocar.
        nombre: { type: Sequelize.STRING(80), allowNull: false },
        tokenHash: { type: Sequelize.STRING(64), allowNull: false },
        // Sirve para contestar «¿esto todavía se usa?» antes de revocarlo.
        ultimoUsoAt: { type: Sequelize.DATE, allowNull: true },
        revocadoAt: { type: Sequelize.DATE, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false }
    });
    // UNIQUE: el hash es la credencial, y dos filas con el mismo valor serían dos dueños para
    // un mismo secreto. Además es el índice por el que se busca en cada pedido del conector.
    await q.addIndex('mcp_tokens', ['tokenHash'], { unique: true, name: 'mcp_tokens_token_hash' });
    await q.addIndex('mcp_tokens', ['userId']);
    console.log('   ✓ mcp_tokens');
};
