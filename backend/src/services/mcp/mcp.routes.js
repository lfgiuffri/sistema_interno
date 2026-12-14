/**
 * Sistema Interno — Distribución del cliente MCP.
 *
 * El MCP corre en la máquina de cada persona (ver `docs/mcp.md`). Estas rutas resuelven el
 * único problema que eso traía: cómo lo consigue alguien que no tiene el repo clonado. Mismo
 * criterio que el agente de monitoreo, que la app ya reparte desde `/api/agente/*`.
 *
 * Quién puede bajar qué, y por qué:
 *  - `instalar.sh` es PÚBLICO. Quien lo corre todavía no tiene token —el script mismo es el
 *    que lo va a pedir— así que exigir uno sería circular. No lleva secretos: es lógica y una
 *    URL. Es exactamente el razonamiento del instalador del agente.
 *  - `paquete.tgz` exige SESIÓN (cualquier usuario del sistema, sin capability: es una
 *    herramienta de trabajo, como `/me`). No es que el código sea secreto, es que el catálogo
 *    describe en detalle cómo opera la empresa —qué es un canario, cómo se factura, qué toca
 *    FullGlass— y eso no tiene por qué estar abierto a internet.
 *
 * Se monta FUERA de `verifyAccessToken` en routes.js, y cada ruta decide: mismo patrón que
 * `/agente` y `/portal`.
 */

import { Router } from 'express';
import fs from 'fs';
import { authRateLimit, verifyAccessToken } from '../../middlewares/index.js';
import { responseManager } from '../../libs/responseManager.js';
import { obtenerPaquete, ubicarPaquete } from './paquete.service.js';
import remotoRoutes from './remoto.routes.js';

const router = Router();

// El conector remoto (solo lectura) y la administración de sus tokens. Van primero porque
// `/remoto/:token` tiene que resolverse antes que cualquier ruta genérica de este router.
router.use('/', remotoRoutes);

/** URL pública de la API, que es lo que el instalador necesita saber. */
const apiUrl = () => (process.env.PUBLIC_API_URL || 'http://localhost:3010/api').replace(/\/+$/, '');

/**
 * GET /mcp/instalar.sh — el instalador, público y listo para correr.
 *
 * Se le inyecta la URL de la API al servirlo, así nadie tiene que pasarla por variable: el
 * script sabe de dónde vino. Rate limit propio porque es público.
 */
router.get('/instalar.sh', authRateLimit, (req, res) => {
    const dir = ubicarPaquete();
    const archivo = dir ? `${dir}/instalar.sh` : null;
    if (!archivo || !fs.existsSync(archivo)) {
        res.type('text/plain; charset=utf-8');
        return res.status(503).send('# El instalador no está disponible en este servidor.\n'
            + '# Falta la carpeta `mcp/` del repositorio: ¿se desplegó el repo completo?\n');
    }
    res.type('text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(fs.readFileSync(archivo, 'utf8').replaceAll('{{API_URL}}', apiUrl()));
});

/**
 * GET /mcp/version — versión, tamaño y sha256 del paquete. Público.
 *
 * El instalador compara el hash con lo que descargó. ⚠️ Eso detecta una descarga cortada o
 * corrupta, NO protege contra un servidor comprometido: el hash sale del mismo lugar que el
 * archivo. Se sirve igual porque la falla que previene —un .tgz truncado que después explota
 * en `tar`— es la que de verdad pasa.
 */
router.get('/version', authRateLimit, async (req, res) => {
    try {
        const { hash, tamano, version } = obtenerPaquete();
        return await responseManager(200, { version, sha256: hash, tamano, apiUrl: apiUrl() }, req, res, false);
    } catch (e) {
        return await responseManager(503, e.message, req, res, false);
    }
});

/**
 * GET /mcp/paquete.tgz — el cliente MCP empaquetado. Requiere sesión, sin capability.
 */
router.get('/paquete.tgz', verifyAccessToken, (req, res) => {
    let paquete;
    try {
        paquete = obtenerPaquete();
    } catch (e) {
        return responseManager(503, e.message, req, res, false);
    }
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'attachment; filename="sistema-interno-mcp.tgz"');
    // El hash viaja en un header para que el instalador lo verifique sin un pedido extra.
    res.setHeader('X-Paquete-Sha256', paquete.hash);
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(paquete.ruta);
});

export default router;
