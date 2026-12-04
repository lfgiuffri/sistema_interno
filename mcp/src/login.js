#!/usr/bin/env node
/**
 * Sistema Interno MCP — Inicio de sesión interactivo.
 *
 * Se corre UNA vez (`npm run login`) y deja un refresh token en el home con permisos 0600.
 * Después el servidor MCP se las arregla solo: renueva el access token cuando hace falta y
 * reescribe el refresh cada vez que rota.
 *
 * La contraseña se pide acá y no se guarda en ningún lado. Es a propósito: la alternativa
 * —ponerla en la configuración del cliente MCP— deja la credencial en un archivo que se
 * sincroniza entre máquinas, aparece en capturas de pantalla y se commitea por accidente.
 * Soporta MFA: si la cuenta lo tiene activado, pide el código de 6 dígitos (o uno de respaldo).
 */

import { createInterface } from 'readline';
import { API_URL, ARCHIVO_CREDENCIALES } from './config.js';
import { borrarCredenciales, guardarCredenciales, leerCredenciales } from './credenciales.js';
import { ingresar, ingresarMfa, obtenerContexto } from './sesion.js';

/**
 * Pregunta algo por consola.
 * @param {string} etiqueta - Texto del prompt.
 * @param {boolean} [oculto] - Si no se debe mostrar lo tipeado.
 * @returns {Promise<string>} Lo ingresado, sin espacios al borde.
 */
const preguntar = (etiqueta, oculto = false) => new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (oculto) {
        // readline no tiene modo contraseña: se intercepta la escritura al terminal para no
        // dibujar lo tipeado. Sin esto, la contraseña queda a la vista y en el scrollback.
        rl._writeToOutput = (s) => { if (!s.includes(etiqueta)) return; rl.output.write(etiqueta); };
    }
    rl.question(etiqueta, (respuesta) => {
        if (oculto) rl.output.write('\n');
        rl.close();
        resolve(respuesta.trim());
    });
});

/**
 * Muestra el estado de la sesión guardada.
 * @returns {Promise<void>}
 */
const estado = async () => {
    const guardadas = leerCredenciales();
    if (!guardadas) {
        console.log(`Sin sesión guardada. Corré: npm run login\nArchivo esperado: ${ARCHIVO_CREDENCIALES}`);
        return;
    }
    console.log(`Credenciales: ${ARCHIVO_CREDENCIALES}`);
    console.log(`API:          ${guardadas.apiUrl || API_URL}`);
    console.log(`Guardadas:    ${guardadas.guardadoAt}`);
    try {
        const { user, capabilities } = await obtenerContexto(true);
        console.log(`Sesión VÁLIDA como ${user.username} (rol ${user.role?.label || '—'}).`);
        console.log(`Capabilities: ${capabilities.includes('*') ? '* (todas)' : capabilities.length}`);
    } catch (e) {
        console.log(`Sesión NO válida: ${e.message}`);
    }
};

/**
 * Flujo de login.
 * @returns {Promise<void>}
 */
const login = async () => {
    console.log(`Sistema Interno — inicio de sesión para el MCP\nAPI: ${API_URL}\n`);
    console.log('Si la API no es esa, cancelá (Ctrl+C) y volvé a correr con SI_API_URL=https://.../api npm run login\n');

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
    console.log('\nPara ver qué herramientas vas a tener en Claude: npm run herramientas');
};

const main = async () => {
    if (process.argv.includes('--estado')) return estado();
    if (process.argv.includes('--salir')) {
        console.log(borrarCredenciales() ? 'Sesión cerrada: credenciales borradas.' : 'No había credenciales guardadas.');
        return;
    }
    return login();
};

main().catch((e) => {
    console.error(`\nError: ${e.message}`);
    process.exit(1);
});
