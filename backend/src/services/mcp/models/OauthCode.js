import { DataTypes } from 'sequelize';

/**
 * Código de autorización OAuth: el papelito de un solo uso que el navegador le lleva al
 * cliente para que lo canjee por tokens.
 *
 * ⚠️ Se guarda **hasheado**, igual que cualquier credencial. Vive menos de un minuto y viaja
 * por la barra de direcciones del navegador —queda en el historial y en los logs de quien
 * esté en el medio—, así que su defensa real no es el secreto sino que sea **de un solo uso**
 * (`usadoAt`) y que exija el verificador de **PKCE** que solo tiene quien lo pidió.
 *
 * ⚠️ `usadoAt` no se borra: un canje repetido tiene que poder distinguirse de un código que
 * nunca existió. Lo segundo es un error; lo primero es la firma de un código interceptado, y
 * ahí corresponde invalidar lo que ya se emitió.
 *
 * `resource` (RFC 8707) deja asentado PARA QUÉ servidor se pidió: el access token se emite
 * con esa audiencia y se valida al usarlo, así un token de otro recurso no entra acá.
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} El modelo OauthCode.
 */
export const defineOauthCodeModel = (db) => {
    const OauthCode = db.define('OauthCode', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        codeHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
        clientId: { type: DataTypes.STRING(64), allowNull: false },
        userId: { type: DataTypes.INTEGER, allowNull: false },
        redirectUri: { type: DataTypes.STRING(500), allowNull: false },
        codeChallenge: { type: DataTypes.STRING(128), allowNull: false },
        codeChallengeMethod: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'S256' },
        scope: { type: DataTypes.STRING(300), allowNull: true },
        resource: { type: DataTypes.STRING(300), allowNull: true },
        expiresAt: { type: DataTypes.DATE, allowNull: false },
        usadoAt: { type: DataTypes.DATE, allowNull: true }
    }, {
        tableName: 'oauth_codes',
        timestamps: true,
        paranoid: false,
        indexes: [
            { fields: ['codeHash'], unique: true, name: 'oauth_codes_code_hash' },
            { fields: ['expiresAt'], name: 'oauth_codes_expires' }
        ]
    });

    OauthCode.associate = (models) => {
        if (models.User) OauthCode.belongsTo(models.User, { foreignKey: 'userId', as: 'usuario' });
    };

    return OauthCode;
};
