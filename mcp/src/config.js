/**
 * Sistema Interno MCP — Configuración del servidor.
 *
 * Dos cosas y nada más: contra qué API hablamos y dónde guardamos las credenciales.
 *
 * Las credenciales NO viven en el repo ni en la config de Claude: viven en el home del
 * usuario con permisos 0600. La config de Claude (`~/.claude.json`, `claude_desktop_config.json`)
 * se sincroniza, se comparte en capturas de pantalla y se commitea por accidente; un refresh
 * token ahí adentro es una sesión de 7 días regalada. Por eso el flujo es `npm run login`
 * una vez y listo.
 */

import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

/** Raíz del paquete `mcp/` (este archivo vive en `mcp/src/`). */
export const DIR_PAQUETE = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Carga `mcp/.env` si existe.
 *
 * Es lo que hace que conectarlo a Claude sea `-- node .../src/index.js` a secas, sin arrastrar
 * un `--env SI_API_URL=...` en la línea de comandos: la URL de la API y los interruptores no
 * cambian de una corrida a otra, así que son configuración del paquete, no argumentos de
 * invocación. Un parámetro que hay que repetir cada vez es un parámetro que alguna vez se va a
 * escribir mal.
 *
 * ⚠️ `loadEnvFile` NO pisa lo que ya está en el entorno, y eso es a propósito: el archivo es el
 * DEFAULT y una variable puesta a mano manda. Así `SI_MCP_SOLO_LECTURA=1 npm run herramientas`
 * sigue funcionando sin tocar el .env.
 */
if (typeof process.loadEnvFile !== 'function') {
    // ⚠️ `process.loadEnvFile` existe desde Node 20.12. En una versión anterior, envolver esto
    // en un try/catch a secas haría que el .env se ignore EN SILENCIO y el MCP apunte al
    // default (localhost:3010) teniendo el archivo bien puesto al lado. Es el tipo de falla
    // que se diagnostica mal durante una hora, así que corta acá y lo dice.
    process.stderr.write(`[sistema-interno-mcp] Node ${process.version} es muy viejo: hace falta 20.12 o `
        + 'posterior (process.loadEnvFile). Actualizá Node y volvé a intentar.\n');
    process.exit(1);
}
try {
    process.loadEnvFile(join(DIR_PAQUETE, '.env'));
} catch {
    // Sin .env se usan los defaults de abajo. No es un error: `npm run login` lo crea.
}

/** URL base de la API, con `/api` incluido. */
export const API_URL = (process.env.SI_API_URL || 'http://localhost:3010/api').replace(/\/+$/, '');

/** Carpeta de credenciales (respeta XDG si está definido). */
export const DIR_CONFIG = process.env.SI_MCP_CONFIG_DIR
    || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'sistema-interno-mcp');

/** Archivo donde se guarda el refresh token. Modo 0600. */
export const ARCHIVO_CREDENCIALES = join(DIR_CONFIG, 'credenciales.json');

/**
 * Interruptor de solo lectura. Con esto en `1`, el servidor no publica NINGUNA herramienta
 * que escriba, aunque el usuario tenga las capabilities. Sirve para apuntar el MCP a
 * producción con la tranquilidad de que no puede tocar nada.
 */
export const SOLO_LECTURA = ['1', 'true', 'si', 'sí'].includes(String(process.env.SI_MCP_SOLO_LECTURA || '').toLowerCase());

/**
 * Qué GRUPOS del catálogo se cargan. Vacío = todos.
 *
 * El catálogo entero pasa las 120 herramientas y varios clientes MCP empiezan a elegir mal
 * pasadas las 100. Esto no es seguridad —el filtro por capability y la confirmación humana
 * siguen igual—: es para que quien abre el MCP a seguir tareas no cargue también sueldos,
 * facturación e infraestructura.
 *
 * Grupos: negocio, trabajo, infraestructura, gente, administracion, peligrosas.
 */
export const GRUPOS_ACTIVOS = String(process.env.SI_MCP_GRUPOS || '')
    .split(',').map(g => g.trim().toLowerCase()).filter(Boolean);

/**
 * Apaga las operaciones PELIGROSAS (SQL masivo y deploy de FullGlass, facturación mensual,
 * actualizaciones masivas de precios y de sueldos) sin apagar el resto de las escrituras.
 *
 * Es el escalón intermedio entre «todo» y `SI_MCP_SOLO_LECTURA`: deja cargar una tarea o
 * editar un cliente, pero no tocar lo que mueve plata o producción.
 */
export const SIN_PELIGROSAS = ['1', 'true', 'si', 'sí'].includes(String(process.env.SI_MCP_SIN_PELIGROSAS || '').toLowerCase());

/**
 * Permite ejecutar operaciones peligrosas en clientes MCP que NO saben elicitar.
 *
 * ⚠️ Leer esto antes de usarlo: la elicitación es lo único que hace que la confirmación la dé
 * una PERSONA. Sin ella, el «confirmá» lo cumple el propio modelo llamando a las dos
 * herramientas seguidas, y la vista previa pasa a ser un trámite que nadie leyó. Queda como
 * escape a propósito, no como default.
 */
export const SIN_ELICITACION = ['1', 'true', 'si', 'sí'].includes(String(process.env.SI_MCP_SIN_ELICITACION || '').toLowerCase());

/**
 * Cada cuánto se relee `GET /me` para detectar un cambio de permisos (ms).
 *
 * No es un detalle de performance: si a alguien le sacan una capability, las herramientas de
 * ese módulo tienen que DESAPARECER de la sesión abierta, no en el próximo reinicio de Claude.
 * El backend ya rechazaría la llamada igual, pero una herramienta visible que siempre da 403
 * es una invitación a que el modelo la siga intentando.
 */
export const TTL_CONTEXTO_MS = Number(process.env.SI_MCP_TTL_CONTEXTO_MS || 60_000);

/** Timeout de cada llamada a la API (ms). */
export const TIMEOUT_MS = Number(process.env.SI_MCP_TIMEOUT_MS || 30_000);

/**
 * Escribe una línea de diagnóstico. SIEMPRE por stderr.
 *
 * stdout es el canal del protocolo MCP: un `console.log` suelto le mete basura al JSON-RPC y
 * el cliente corta la conexión con un error de parseo que no dice nada. Este helper existe
 * para que no haya tentación de usar console.log.
 * @param {...any} partes - Qué loguear.
 * @returns {void}
 */
export const log = (...partes) => {
    process.stderr.write(`[sistema-interno-mcp] ${partes.map(p => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`);
};
