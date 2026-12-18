/**
 * Servidor de autorización OAuth 2.1 para el conector MCP (2026-12-18).
 *
 * ## Por qué
 *
 * El conector remoto se autenticaba con un token dentro de la URL, uno por persona. En un
 * plan Team de Claude eso no se sostiene: un conector agregado a la organización **queda
 * disponible para todos sus miembros con la MISMA credencial** (documentado por Anthropic),
 * así que la URL de un administrador le daba a todo el equipo acceso de lectura a sueldos,
 * fichas de empleados, abonos y el ERP. No era un error del filtro —que mide bien: un rol de
 * Desarrollo ve 29 de 80 herramientas y ninguna sensible— sino un choque de modelos de
 * identidad: el sistema asume «un token, una persona» y Teams reparte el token.
 *
 * OAuth lo arregla de raíz: cada persona autoriza con SU cuenta y el conector ve su rol.
 *
 * ## Las tres tablas
 *
 *  - `oauth_clients` — clientes registrados dinámicamente (RFC 7591). Claude se registra solo
 *    la primera vez; no hay que cargar nada a mano.
 *  - `oauth_codes` — códigos de autorización, de un solo uso y vida muy corta. Se guarda el
 *    HASH, como cualquier credencial: un código robado de la base no sirve.
 *  - `oauth_refresh_tokens` — refresh tokens, hasheados y **rotados** en cada uso. La rotación
 *    es obligatoria para clientes públicos, que es lo que son Claude y Claude Code (no pueden
 *    guardar un secreto). `reemplazadoPor` deja la cadena a la vista: si un refresh ya usado
 *    vuelve a aparecer, es señal de robo y se corta la familia entera.
 *
 * ⚠️ El ACCESS token no tiene tabla a propósito: es un JWT corto firmado con `JWT_SECRET`,
 * igual que los de la app. Guardar cada access token sería una escritura por pedido para
 * revocar algo que vive 15 minutos; lo que se revoca de verdad es el refresh.
 *
 * ⚠️ `mcp_tokens` NO se elimina acá. La migración `0025` la creó y todavía la usa el conector
 * viejo; sacarla en el mismo cambio que agrega lo nuevo dejaría sin conector a quien no haya
 * migrado todavía. Se elimina en la fase de unificación, cuando el camino nuevo esté probado.
 *
 * Idempotente por `showAllTables` / `describeTable`: MariaDB hace COMMIT implícito en DDL y
 * una corrida a medias no se deshace.
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @param {object} Sequelize - Constructores de tipos.
 * @returns {Promise<void>}
 */
export const up = async (sequelize, Sequelize) => {
    const q = sequelize.getQueryInterface();
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));

    if (!tablas.includes('oauth_clients')) {
        await q.createTable('oauth_clients', {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            // El `client_id` que Claude guarda y manda en cada pedido. Público, no es secreto.
            clientId: { type: Sequelize.STRING(64), allowNull: false, unique: true },
            // Hash del secret, o NULL si es un cliente PÚBLICO (Claude y Claude Code lo son:
            // corren donde el secreto no se puede esconder, y por eso va PKCE obligatorio).
            clientSecretHash: { type: Sequelize.STRING(64), allowNull: true },
            clientName: { type: Sequelize.STRING(160), allowNull: false, defaultValue: 'Cliente MCP' },
            // Lista blanca de redirects declarada al registrarse. Un redirect que no esté acá
            // se rechaza: es lo que impide que alguien se lleve el código a otro lado.
            redirectUris: { type: Sequelize.JSON, allowNull: false },
            tokenEndpointAuthMethod: { type: Sequelize.STRING(40), allowNull: false, defaultValue: 'none' },
            ultimoUsoAt: { type: Sequelize.DATE, allowNull: true },
            revocadoAt: { type: Sequelize.DATE, allowNull: true },
            createdAt: { type: Sequelize.DATE, allowNull: false },
            updatedAt: { type: Sequelize.DATE, allowNull: false }
        });
        console.log('   ✓ oauth_clients');
    }

    if (!tablas.includes('oauth_codes')) {
        await q.createTable('oauth_codes', {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            codeHash: { type: Sequelize.STRING(64), allowNull: false, unique: true },
            clientId: { type: Sequelize.STRING(64), allowNull: false },
            userId: { type: Sequelize.INTEGER, allowNull: false },
            redirectUri: { type: Sequelize.STRING(500), allowNull: false },
            // PKCE: el verificador se prueba contra este desafío al canjear el código. Sin
            // esto, un código interceptado se canjea sin más.
            codeChallenge: { type: Sequelize.STRING(128), allowNull: false },
            codeChallengeMethod: { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'S256' },
            scope: { type: Sequelize.STRING(300), allowNull: true },
            // RFC 8707: para QUÉ recurso se pidió. Se valida al emitir y al usar el access
            // token, así un token para otro servidor no entra acá.
            resource: { type: Sequelize.STRING(300), allowNull: true },
            expiresAt: { type: Sequelize.DATE, allowNull: false },
            usadoAt: { type: Sequelize.DATE, allowNull: true },
            createdAt: { type: Sequelize.DATE, allowNull: false },
            updatedAt: { type: Sequelize.DATE, allowNull: false }
        });
        await q.addIndex('oauth_codes', ['expiresAt'], { name: 'oauth_codes_expires' });
        console.log('   ✓ oauth_codes');
    }

    if (!tablas.includes('oauth_refresh_tokens')) {
        await q.createTable('oauth_refresh_tokens', {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            tokenHash: { type: Sequelize.STRING(64), allowNull: false, unique: true },
            clientId: { type: Sequelize.STRING(64), allowNull: false },
            userId: { type: Sequelize.INTEGER, allowNull: false },
            scope: { type: Sequelize.STRING(300), allowNull: true },
            resource: { type: Sequelize.STRING(300), allowNull: true },
            // Cadena de rotación: cada refresh usado apunta al que lo reemplazó. Reusar uno
            // ya rotado es la firma de un token robado.
            usadoAt: { type: Sequelize.DATE, allowNull: true },
            reemplazadoPor: { type: Sequelize.INTEGER, allowNull: true },
            // Raíz de la familia: al detectar un reuso se revoca TODA la cadena de una vez.
            familiaId: { type: Sequelize.INTEGER, allowNull: true },
            expiresAt: { type: Sequelize.DATE, allowNull: false },
            revocadoAt: { type: Sequelize.DATE, allowNull: true },
            createdAt: { type: Sequelize.DATE, allowNull: false },
            updatedAt: { type: Sequelize.DATE, allowNull: false }
        });
        await q.addIndex('oauth_refresh_tokens', ['userId'], { name: 'oauth_refresh_user' });
        await q.addIndex('oauth_refresh_tokens', ['familiaId'], { name: 'oauth_refresh_familia' });
        console.log('   ✓ oauth_refresh_tokens');
    }
};
