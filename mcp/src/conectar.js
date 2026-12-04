#!/usr/bin/env node
/**
 * Sistema Interno MCP — Lo registra en Claude Code.
 *
 * Existe para que conectarlo no sea copiar un comando largo con una ruta absoluta y un
 * `--env` adentro. La ruta la sabe este archivo (está al lado del servidor) y la
 * configuración vive en `mcp/.env`, así que no hay nada que tipear.
 *
 * `claude mcp add` EXIGE el comando a ejecutar: es cómo el CLI sabe qué arrancar, y no hay
 * forma de registrarlo sin decírselo. Lo que sí se puede es que no lo escriba una persona.
 *
 * Se registra con `--scope user`: el MCP es una herramienta del usuario, no de este
 * repositorio. Con el scope `local` (el default) solo aparecería trabajando dentro de esta
 * carpeta, que es justo lo contrario de lo que se quiere.
 */

import { spawnSync } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import { API_URL, DIR_PAQUETE } from './config.js';

/** Nombre con el que queda registrado. */
const NOMBRE = 'sistema-interno';
/** Ruta absoluta del servidor. */
const SERVIDOR = join(DIR_PAQUETE, 'src', 'index.js');

/**
 * Corre el CLI de Claude.
 * @param {string[]} args - Argumentos.
 * @param {boolean} [mostrar] - Si se muestra la salida.
 * @returns {{ok: boolean, salida: string}} Resultado.
 */
const claude = (args, mostrar = false) => {
    const r = spawnSync('claude', args, { encoding: 'utf8', stdio: mostrar ? 'inherit' : 'pipe' });
    if (r.error?.code === 'ENOENT') {
        console.error('No encontré el comando `claude` en el PATH.');
        console.error('Registralo a mano con:\n');
        console.error(`  claude mcp add ${NOMBRE} --scope user -- node ${SERVIDOR}\n`);
        process.exit(1);
    }
    return { ok: r.status === 0, salida: `${r.stdout || ''}${r.stderr || ''}` };
};

const main = () => {
    if (!existsSync(join(DIR_PAQUETE, '.env'))) {
        console.error('Falta `mcp/.env`. Corré primero `npm run login`, que lo crea.\n');
        process.exit(1);
    }

    console.log(`Registrando "${NOMBRE}" en Claude Code…`);
    console.log(`  servidor: ${SERVIDOR}`);
    console.log(`  API:      ${API_URL}  (de mcp/.env)\n`);

    // Si ya estaba, lo reemplazamos: `add` sobre un nombre existente falla, y dejar al usuario
    // adivinando que tiene que borrarlo primero es exactamente la fricción que este script viene
    // a sacar. Re-registrar es idempotente y no pierde nada: la sesión vive en el home, no acá.
    if (claude(['mcp', 'get', NOMBRE]).ok) {
        console.log(`Ya estaba registrado: lo actualizo.\n`);
        claude(['mcp', 'remove', NOMBRE, '--scope', 'user']);
        claude(['mcp', 'remove', NOMBRE]);
    }

    const alta = claude(['mcp', 'add', NOMBRE, '--scope', 'user', '--', 'node', SERVIDOR]);
    if (!alta.ok) {
        console.error('No se pudo registrar:\n');
        console.error(alta.salida);
        console.error(`Probá a mano:\n\n  claude mcp add ${NOMBRE} --scope user -- node ${SERVIDOR}\n`);
        process.exit(1);
    }

    console.log(alta.salida.trim() || `Listo: "${NOMBRE}" quedó registrado.`);
    console.log('\nAbrí (o reiniciá) Claude Code y escribí /mcp para verlo conectado.');
    console.log('Si todavía no iniciaste sesión: npm run login');
};

main();
