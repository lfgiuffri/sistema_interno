#!/usr/bin/env node
/**
 * Sistema Interno MCP — Configuración inicial e inicio de sesión.
 *
 * Hace dos cosas, en este orden:
 *  1. Si no existe `mcp/.env`, lo crea preguntando contra qué API hablar. Esa es la razón de
 *     que conectarlo a Claude no necesite pasar variables por línea de comandos.
 *  2. Pide usuario y contraseña (y el código MFA si la cuenta lo tiene) y guarda el refresh
 *     token en el home con permisos 0600.
 *
 * La contraseña no se guarda en ningún lado. Es a propósito: la alternativa —ponerla en la
 * configuración del cliente MCP— deja la credencial en un archivo que se sincroniza entre
 * máquinas, aparece en capturas de pantalla y se commitea por accidente.
 *
 * ⚠️ Los imports de todo lo que lee configuración son DINÁMICOS y van después de asegurar el
 * `.env`: `config.js` lo carga al importarse, así que un import estático lo leería antes de
 * que exista y se quedaría con los defaults en la misma corrida que lo crea.
 */

import { createInterface } from 'readline';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const DIR_PAQUETE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ARCHIVO_ENV = join(DIR_PAQUETE, '.env');

/**
 * UNA sola interfaz de readline para toda la corrida.
 *
 * ⚠️ No se puede abrir una por pregunta: `rl.close()` deja stdin en un estado en el que la
 * siguiente interfaz no recibe nada, y el proceso se queda esperando para siempre en el
 * segundo prompt. Pasaba justo en la primera corrida —la que crea el .env y después pide el
 * usuario—, que es la peor donde fallar.
 */
let lector = null;

/** @returns {import('readline').Interface} La interfaz compartida. */
const obtenerLector = () => {
    lector ??= createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    return lector;
};

/** Cierra la interfaz compartida (si no, el proceso no termina). @returns {void} */
const cerrarLector = () => { lector?.close(); lector = null; };

/**
 * Pregunta algo por consola.
 * @param {string} etiqueta - Texto del prompt.
 * @param {boolean} [oculto] - Si no se debe mostrar lo tipeado.
 * @returns {Promise<string>} Lo ingresado, sin espacios al borde.
 */
const preguntar = (etiqueta, oculto = false) => new Promise((resolve_, rechazar) => {
    const rl = obtenerLector();
    const escribirOriginal = rl._writeToOutput;
    // Si stdin se cierra (lo típico: alguien le pasa las respuestas por pipe y el pipe
    // termina antes de la última pregunta), `question` nunca llama de vuelta y el proceso se
    // queda colgado sin decir nada. Mejor fallar con un motivo.
    rl.once('close', () => rechazar(new Error(`Se cerró la entrada antes de contestar "${etiqueta.trim()}". `
        + 'Corré el comando en una terminal interactiva.')));
    if (oculto) {
        // readline no tiene modo contraseña: se intercepta la escritura al terminal para no
        // dibujar lo tipeado. Sin esto, la contraseña queda a la vista y en el scrollback.
        rl._writeToOutput = (s) => { if (s.includes(etiqueta)) rl.output.write(etiqueta); };
    }
    rl.question(etiqueta, (respuesta) => {
        if (oculto) {
            rl._writeToOutput = escribirOriginal;
            rl.output.write('\n');
        }
        resolve_(respuesta.trim());
    });
});

/**
 * Crea `mcp/.env` si no existe, preguntando la URL de la API.
 * @returns {Promise<void>}
 */
const asegurarEnv = async () => {
    if (existsSync(ARCHIVO_ENV)) return;

    console.log('No hay configuración todavía: la creo ahora (mcp/.env).\n');
    console.log('¿Contra qué API va a trabajar el MCP? Tiene que terminar en /api.');
    console.log('  1) http://localhost:3000/api            (desarrollo)');
    console.log('  2) https://sys.positivemedia.com.ar/api (producción)\n');

    const respuesta = await preguntar('URL (1, 2, o pegá otra) [1]: ') || '1';
    const url = ({ 1: 'http://localhost:3000/api', 2: 'https://sys.positivemedia.com.ar/api' })[respuesta] || respuesta;
    if (!/^https?:\/\/.+\/api$/.test(url)) {
        throw new Error(`"${url}" no parece una URL de la API. Tiene que ser http(s) y terminar en /api.`);
    }

    // Se parte del .example para no perder los comentarios: ese archivo es la documentación
    // de qué se puede configurar, y un .env pelado obliga a ir a buscarla a otro lado.
    const ejemplo = join(DIR_PAQUETE, '.env.example');
    if (existsSync(ejemplo)) {
        copyFileSync(ejemplo, ARCHIVO_ENV);
        const contenido = readFileSync(ARCHIVO_ENV, 'utf8')
            .replace(/^SI_API_URL=.*$/m, `SI_API_URL=${url}`);
        writeFileSync(ARCHIVO_ENV, contenido);
    } else {
        writeFileSync(ARCHIVO_ENV, `SI_API_URL=${url}\n`);
    }
    console.log(`\nListo: ${ARCHIVO_ENV}\n`);
};

/**
 * Muestra el estado de la sesión guardada.
 * @param {object} mods - Módulos ya importados.
 * @returns {Promise<void>}
 */
const estado = async ({ API_URL, ARCHIVO_CREDENCIALES, leerCredenciales, obtenerContexto, revisarActualizacion }) => {
    console.log(`Configuración: ${existsSync(ARCHIVO_ENV) ? ARCHIVO_ENV : '(sin .env: se usan los defaults)'}`);
    console.log(`API:           ${API_URL}`);
    const guardadas = leerCredenciales();
    if (!guardadas) {
        console.log(`\nSin sesión guardada. Corré: npm run login\nArchivo esperado: ${ARCHIVO_CREDENCIALES}`);
        return;
    }
    console.log(`Credenciales:  ${ARCHIVO_CREDENCIALES}`);
    console.log(`Guardadas:     ${guardadas.guardadoAt}`);
    try {
        const { user, capabilities } = await obtenerContexto(true);
        console.log(`\nSesión VÁLIDA como ${user.username} (rol ${user.role?.label || '—'}).`);
        console.log(`Capabilities: ${capabilities.includes('*') ? '* (todas)' : capabilities.length}`);
    } catch (e) {
        console.log(`\nSesión NO válida: ${e.message}`);
    }

    const act = await revisarActualizacion().catch(() => null);
    if (act?.estado === 'desactualizado') console.log(`\n⚠️ ${act.detalle}\n   (${act.cambio})`);
    else if (act?.estado === 'al-dia') console.log(`\nCliente MCP: ${act.instalada} (al día).`);
    else if (act?.estado === 'repositorio') console.log('\nCliente MCP: copia del repositorio (se actualiza con `git pull`).');
};

/**
 * Flujo de login.
 * @param {object} mods - Módulos ya importados.
 * @returns {Promise<void>}
 */
const login = async ({ API_URL, ARCHIVO_CREDENCIALES, guardarCredenciales, ingresar, ingresarMfa, obtenerContexto }) => {
    console.log(`Sistema Interno — inicio de sesión para el MCP\nAPI: ${API_URL}\n`);

    const username = await preguntar('Usuario o email: ');
    const password = await preguntar('Contraseña: ', true);

    let sesion = await ingresar(username, password);

    if (sesion?.mfaRequired) {
        console.log('\nLa cuenta tiene segundo factor activado.');
        const codigo = await preguntar('Código de 6 dígitos (o uno de respaldo): ');
        sesion = await ingresarMfa(sesion.mfaToken, codigo);
    }

    if (!sesion?.refreshToken) throw new Error('La API no devolvió un refresh token. Revisá el usuario y la contraseña.');

    guardarCredenciales({ refreshToken: sesion.refreshToken, apiUrl: API_URL, usuario: sesion.user?.username || username });

    const { user, capabilities } = await obtenerContexto(true);
    console.log(`\nListo. Sesión guardada en ${ARCHIVO_CREDENCIALES} (permisos 0600).`);
    console.log(`Usuario: ${user.username} — rol ${user.role?.label || '—'}`);
    console.log(`Capabilities: ${capabilities.includes('*') ? '* (todas, rol Administrador)' : capabilities.length}`);
    console.log('\nSiguiente paso:  npm run conectar   (lo registra en Claude Code)');
    console.log('Para ver qué herramientas vas a tener:  npm run herramientas');
};

const main = async () => {
    const salir = process.argv.includes('--salir');
    const verEstado = process.argv.includes('--estado');
    // Solo el login crea el .env. `--estado` y `--salir` son consultas: ponerse a preguntar
    // ahí sorprende, y encima colgaría si se los corre sin terminal interactiva.
    if (!salir && !verEstado) await asegurarEnv();

    const [config, credenciales, sesion, actualizacion] = await Promise.all([
        import('./config.js'), import('./credenciales.js'), import('./sesion.js'), import('./actualizacion.js')
    ]);
    const mods = { ...config, ...credenciales, ...sesion, ...actualizacion };

    if (salir) {
        console.log(mods.borrarCredenciales() ? 'Sesión cerrada: credenciales borradas.' : 'No había credenciales guardadas.');
        return;
    }
    if (verEstado) return estado(mods);
    return login(mods);
};

main()
    .then(cerrarLector)
    .catch((e) => {
        cerrarLector();
        console.error(`\nError: ${e.message}`);
        process.exit(1);
    });
