import { DataTypes } from 'sequelize';

/**
 * Cliente OAuth registrado contra el servidor de autorización del conector MCP.
 *
 * Los crea el **registro dinámico** (RFC 7591): Claude se presenta solo la primera vez y no
 * hay nada que cargar a mano. Por eso esta tabla no tiene ABM: lo que se administra son los
 * accesos de cada persona (los refresh tokens), no los clientes.
 *
 * ⚠️ `clientSecretHash` en NULL significa **cliente público**, que es lo que son Claude y
 * Claude Code: corren donde un secreto no se puede esconder. La seguridad del intercambio no
 * la da un secreto compartido sino **PKCE**, que es obligatorio y se verifica en el canje.
 *
 * ⚠️ `redirectUris` es una LISTA BLANCA y es la defensa central del flujo: el código de
 * autorización se entrega al redirect, así que uno no declarado permitiría llevárselo a otro
 * lado. Se compara exacto, salvo el caso loopback de Claude Code (ver `oauth.service.js`).
 *
 * `paranoid: false`: la baja es `revocadoAt`, un dato con significado propio.
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} El modelo OauthClient.
 */
export const defineOauthClientModel = (db) => {
    const OauthClient = db.define('OauthClient', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        clientId: { type: DataTypes.STRING(64), allowNull: false, unique: true },
        clientSecretHash: { type: DataTypes.STRING(64), allowNull: true },
        clientName: { type: DataTypes.STRING(160), allowNull: false, defaultValue: 'Cliente MCP' },
        redirectUris: { type: DataTypes.JSON, allowNull: false },
        tokenEndpointAuthMethod: { type: DataTypes.STRING(40), allowNull: false, defaultValue: 'none' },
        ultimoUsoAt: { type: DataTypes.DATE, allowNull: true },
        revocadoAt: { type: DataTypes.DATE, allowNull: true }
    }, {
        tableName: 'oauth_clients',
        timestamps: true,
        paranoid: false,
        indexes: [{ fields: ['clientId'], unique: true, name: 'oauth_clients_client_id' }]
    });

    return OauthClient;
};
