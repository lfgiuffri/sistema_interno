import { DataTypes } from 'sequelize';

/**
 * Token personal del conector remoto del MCP.
 *
 * Es la credencial con la que **Claude Duet** (que corre en la nube y no puede alcanzar un
 * proceso local) habla con el Sistema Interno. Uno por persona y por cliente: el MCP actúa
 * como una persona, así que la fila cuelga de `userId` y el filtro de capabilities es el del
 * dueño.
 *
 * ⚠️ `tokenHash` guarda sha256 del valor; el token en claro se muestra UNA sola vez, al
 * crearlo. Mismo criterio que los tokens del agente de monitoreo.
 *
 * `paranoid: false` a propósito: la baja es `revocadoAt`, que es un dato con significado
 * propio —«dejó de valer tal día»— y no el borrado de una fila.
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} El modelo McpToken.
 */
export const defineMcpTokenModel = (db) => {
    const McpToken = db.define('McpToken', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        userId: { type: DataTypes.INTEGER, allowNull: false },
        nombre: { type: DataTypes.STRING(80), allowNull: false },
        tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
        ultimoUsoAt: { type: DataTypes.DATE, allowNull: true },
        revocadoAt: { type: DataTypes.DATE, allowNull: true }
    }, {
        tableName: 'mcp_tokens',
        timestamps: true,
        paranoid: false,
        indexes: [
            { fields: ['tokenHash'], unique: true, name: 'mcp_tokens_token_hash' },
            { fields: ['userId'] }
        ]
    });

    McpToken.associate = (models) => {
        if (models.User) McpToken.belongsTo(models.User, { foreignKey: 'userId', as: 'usuario' });
    };

    return McpToken;
};
