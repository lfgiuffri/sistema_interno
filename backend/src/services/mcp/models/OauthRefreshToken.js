import { DataTypes } from 'sequelize';

/**
 * Refresh token del conector MCP: la credencial de larga vida de una persona.
 *
 * Es **lo único que se revoca de verdad**. El access token es un JWT de 15 minutos sin fila
 * propia: guardar cada uno sería una escritura por pedido para poder cortar algo que expira
 * solo. Cortar acá deja a la sesión sin forma de renovarse.
 *
 * ## Rotación, y por qué la cadena se guarda
 *
 * Claude y Claude Code son clientes **públicos** (no pueden guardar un secreto), así que el
 * refresh se **rota**: cada canje invalida el anterior y entrega uno nuevo. `usadoAt` marca
 * el que ya se canjeó y `reemplazadoPor` apunta al siguiente.
 *
 * ⚠️ Esa cadena no es contabilidad: es la **detección de robo**. Si aparece un refresh que ya
 * figura usado, hay dos copias dando vueltas —la legítima y una robada— y no hay forma de
 * saber cuál es cuál. Por eso se revoca la **familia entera** (`familiaId`) y la persona
 * vuelve a autorizar. Sin la cadena, el ladrón y el dueño se turnarían rotando el token para
 * siempre y nadie se enteraría.
 *
 * `paranoid: false`: la baja es `revocadoAt`, que significa «dejó de valer tal día».
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} El modelo OauthRefreshToken.
 */
export const defineOauthRefreshTokenModel = (db) => {
    const OauthRefreshToken = db.define('OauthRefreshToken', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
        clientId: { type: DataTypes.STRING(64), allowNull: false },
        userId: { type: DataTypes.INTEGER, allowNull: false },
        scope: { type: DataTypes.STRING(300), allowNull: true },
        resource: { type: DataTypes.STRING(300), allowNull: true },
        usadoAt: { type: DataTypes.DATE, allowNull: true },
        reemplazadoPor: { type: DataTypes.INTEGER, allowNull: true },
        // Raíz de la cadena. El primero de la familia la lleva en NULL y se referencia a sí
        // mismo por id; los sucesores la heredan, así revocar es UNA consulta.
        familiaId: { type: DataTypes.INTEGER, allowNull: true },
        expiresAt: { type: DataTypes.DATE, allowNull: false },
        revocadoAt: { type: DataTypes.DATE, allowNull: true }
    }, {
        tableName: 'oauth_refresh_tokens',
        timestamps: true,
        paranoid: false,
        indexes: [
            { fields: ['tokenHash'], unique: true, name: 'oauth_refresh_token_hash' },
            { fields: ['userId'], name: 'oauth_refresh_user' },
            { fields: ['familiaId'], name: 'oauth_refresh_familia' }
        ]
    });

    OauthRefreshToken.associate = (models) => {
        if (models.User) OauthRefreshToken.belongsTo(models.User, { foreignKey: 'userId', as: 'usuario' });
    };

    return OauthRefreshToken;
};
