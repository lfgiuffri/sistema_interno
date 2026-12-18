/**
 * Sistema Interno — El endpoint MCP (Streamable HTTP, autenticado con OAuth).
 *
 * Es **el único** MCP del sistema desde 2026-12-18: lo usan Claude en la web, Claude Code y
 * cualquier cliente que hable el protocolo. El paquete stdio que había que descargarse se
 * retiró, y con él su catálogo, su instalador y su autoactualización.
 *
 * ## Por qué se unificó
 *
 * El stdio tenía una propiedad real —no agrega superficie pública y la credencial no sale de
 * la máquina— pero cobraba dos catálogos que se desincronizaban, dos filtros de permisos que
 * había que tocar en el mismo commit, y un paso de instalación por persona. OAuth da lo que
 * el aislamiento daba: credencial propia de cada quien, revocable de a una, con el alcance
 * del rol de esa persona. Y a diferencia del token en la URL que tenía el conector remoto,
 * **no se puede compartir sin querer**: en un plan Team de Claude, un conector agregado a la
 * organización queda disponible para todos sus miembros, y con una credencial fija eso le
 * daba a todo el equipo el rol de quien la generó.
 *
 * ## Autenticación
 *
 * `requireBearerAuth` del SDK, con un verificador PROPIO: los tokens los emite nuestro
 * servidor OAuth (`oauth.service.js`) y los valida `verificarAccess`, que relee al usuario en
 * cada pedido —una baja o un cambio de rol valen al instante— y comprueba la audiencia.
 *
 * ## Sin estado
 *
 * `createMcpHandler` es stateless y se escala horizontalmente tal cual. La fábrica corre una
 * vez por pedido y arma el servidor con el usuario ya resuelto, así que dos personas no
 * pueden compartir estado: no hay estado que compartir.
 */

import { Router } from 'express';
import { OAuthError, OAuthErrorCode, createMcpHandler } from '@modelcontextprotocol/server';
import { requireBearerAuth } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';

import { getModels } from '../../database.js';
import { getRoleCapabilities } from '../../kernel/index.js';
import { SCOPE_MCP, verificarAccess } from './oauth.service.js';
import { construirServidor } from './servidor.service.js';
import { verificarCatalogo } from './ejecutor.service.js';
import { apiUrl } from './oauth.routes.js';

// ⚠️ Esto corre AL IMPORTAR el módulo, y tirar acá impide que el backend levante. Es a
// propósito: desde que el conector también escribe, la coherencia del catálogo (método vs.
// etiquetas) es lo que impide publicar como «de lectura» algo que borra. Que se pague al
// arrancar, y no en producción, es toda la gracia.
console.log(`🔌 [MCP] catálogo verificado: ${verificarCatalogo()} herramientas`);

const router = Router();

/** La URL de este recurso, que es la audiencia que tienen que traer los tokens. */
export const recursoUrl = () => `${apiUrl()}/mcp`;

/**
 * Verificador de tokens del SDK, apoyado en nuestro servidor OAuth.
 *
 * ⚠️ `expiresAt` es **obligatorio** para el SDK: sin él `requireBearerAuth` contesta 401
 * `invalid_token` sin más explicación, que es un síntoma que no se parece a la causa.
 * @type {{verifyAccessToken: Function}}
 */
const verificador = {
    async verifyAccessToken(token) {
        const models = getModels();
        const dueño = await verificarAccess(models, token, recursoUrl());
        if (!dueño) throw new OAuthError(OAuthErrorCode.InvalidToken, 'El token no es válido o venció.');

        const capabilities = await getRoleCapabilities(models, 'default', dueño.user.roleId);
        return {
            token,
            clientId: String(dueño.user.id),
            scopes: String(dueño.scope || SCOPE_MCP).split(/\s+/).filter(Boolean),
            // El SDK lo quiere en segundos, como el `exp` de un JWT.
            expiresAt: Math.floor(Date.now() / 1000) + 900,
            resource: new URL(recursoUrl()),
            // Lo que de verdad necesita la fábrica. Viaja acá porque es lo que el SDK le
            // entrega al handler, y volver a resolverlo adentro sería leer la base dos veces
            // por pedido para obtener exactamente lo mismo.
            extra: { user: dueño.user, capabilities }
        };
    }
};

/**
 * Fábrica: un servidor por pedido, con el usuario ya resuelto.
 * @param {object} ctx - Contexto del handler (`{ authInfo, era, requestInfo }`).
 * @returns {object} El servidor MCP de esa persona.
 */
const fabrica = ({ authInfo }) => construirServidor({
    user: authInfo.extra.user,
    capabilities: authInfo.extra.capabilities,
    base: apiUrl()
});

const nodeHandler = toNodeHandler(createMcpHandler(fabrica));

/**
 * `/mcp` — el endpoint del protocolo.
 *
 * ⚠️ `requireBearerAuth` contesta el **401 con `WWW-Authenticate`** que arranca todo el flujo
 * de OAuth: es así como un cliente descubre dónde autorizarse. Sin ese header, Claude prueba
 * rutas de metadata a ciegas y, si no las encuentra, abandona sin decir por qué.
 */
router.all('/', requireBearerAuth({
    verifier: verificador,
    requiredScopes: [SCOPE_MCP],
    resourceMetadataUrl: `${apiUrl().replace(/\/api$/, '')}/.well-known/oauth-protected-resource`,
    expectedResource: new URL(recursoUrl())
}), (req, res) => void nodeHandler(req, res, req.body));

export default router;
