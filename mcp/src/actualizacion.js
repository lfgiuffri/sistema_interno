/**
 * Sistema Interno MCP — Avisar (y aplicar) actualizaciones del cliente.
 *
 * El catálogo de herramientas vive en esta carpeta, así que una copia instalada hace meses no
 * conoce las herramientas nuevas ni los cambios de reglas. Esto detecta ese desfasaje.
 *
 * ⚠️ **AVISA, no se autoactualiza — y es una decisión, no una falta.** El agente de monitoreo
 * sí se autoactualiza, y ahí está bien: corre en un VPS de la empresa que la app ya puede
 * comandar. Acá es distinto: el MCP corre en la computadora PERSONAL de alguien. Dejar que el
 * servidor reemplace código ahí convierte un servidor comprometido en ejecución de código en
 * todas las máquinas del equipo — llaves SSH, archivos personales, credenciales de otras
 * cosas. Es un salto de alcance que no compensa ahorrar un comando.
 *
 * Así que: se compara, se avisa por los tres lugares donde alguien mira (el log de arranque,
 * `sistema_contexto` y `npm run estado`) y actualizar es `npm run actualizar`, que no vuelve a
 * pedir la contraseña porque la sesión ya está.
 */

import { spawnSync } from 'child_process';
import crypto from 'crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { API_URL, DIR_PAQUETE, log } from './config.js';
import { headersAuth } from './sesion.js';

/** Dónde se anota de qué paquete vino esta instalación. Lo escribe el instalador. */
export const ARCHIVO_INSTALADO = path.join(DIR_PAQUETE, '.instalado.json');

/** Timeout del chequeo de versión. Corto: es un aviso, no puede demorar el arranque. */
const TIMEOUT_CHEQUEO_MS = 5000;

/**
 * Lee la marca de instalación.
 * @returns {{version: string, sha256: string, instaladoAt: string}|null} La marca, o null.
 */
const leerInstalado = () => {
    try { return JSON.parse(readFileSync(ARCHIVO_INSTALADO, 'utf8')); } catch { return null; }
};

/**
 * ¿Hay una versión más nueva en el servidor?
 *
 * Nunca lanza: es un aviso de cortesía y un servidor caído o una red lenta no pueden impedir
 * que el MCP arranque. Ante cualquier problema devuelve `estado: 'desconocido'`.
 * @returns {Promise<{estado: string, instalada?: string, disponible?: string, detalle?: string}>} Resultado.
 */
export const revisarActualizacion = async () => {
    const instalado = leerInstalado();
    if (!instalado) {
        // Sin marca, esta copia salió del repositorio (un clone), no del instalador. Bajarle
        // el .tgz encima le pisaría archivos versionados: ahí se actualiza con git.
        return { estado: 'repositorio', detalle: 'Esta copia salió del repositorio: actualizá con `git pull`.' };
    }

    let remoto;
    try {
        const res = await fetch(`${API_URL}/mcp/version`, { signal: AbortSignal.timeout(TIMEOUT_CHEQUEO_MS) });
        remoto = (await res.json())?.data;
    } catch {
        return { estado: 'desconocido', detalle: 'No se pudo consultar la versión del servidor.' };
    }
    if (!remoto?.sha256) return { estado: 'desconocido', detalle: 'El servidor no informó una versión.' };

    // Se compara el HASH y no el número de versión: el paquete se arma del fuente desplegado,
    // así que cambia aunque nadie se acuerde de tocar el `version` del package.json. Un paso
    // manual que alguien olvida es un aviso que nunca aparece.
    if (remoto.sha256 === instalado.sha256) {
        return { estado: 'al-dia', instalada: instalado.version, disponible: remoto.version };
    }
    return {
        estado: 'desactualizado',
        instalada: instalado.version,
        disponible: remoto.version,
        // El número de versión casi nunca cambia (el paquete se arma del fuente, no de un
        // release), así que decir «tenés 1.0.0, hay 1.0.0» parece un error. Se nombra la
        // versión solo cuando de verdad cambió.
        cambio: instalado.version === remoto.version
            ? `misma versión (${remoto.version}) pero el código cambió`
            : `${instalado.version} → ${remoto.version}`,
        detalle: 'Hay una versión más nueva del cliente MCP. Actualizá con `npm run actualizar` '
            + 'dentro de la carpeta donde está instalado.'
    };
};

/**
 * Descarga el paquete del servidor y lo aplica sobre esta instalación.
 *
 * El orden importa: se verifica TODO antes de tocar un solo archivo. Si el paquete llegó
 * cortado o no tiene la forma esperada, la instalación queda como estaba.
 * @returns {Promise<{actualizado: boolean, de?: string, a?: string, motivo?: string}>} Resultado.
 */
export const aplicarActualizacion = async () => {
    const instalado = leerInstalado();
    if (!instalado) {
        return { actualizado: false, motivo: 'Esta copia salió del repositorio (no hay .instalado.json): actualizá con `git pull`.' };
    }

    const res = await fetch(`${API_URL}/mcp/version`, { signal: AbortSignal.timeout(TIMEOUT_CHEQUEO_MS) });
    const remoto = (await res.json())?.data;
    if (!remoto?.sha256) throw new Error('El servidor no informó una versión del paquete.');
    if (remoto.sha256 === instalado.sha256) {
        return { actualizado: false, motivo: 'Ya estás en la última versión.', de: instalado.version, a: remoto.version };
    }

    const tmp = mkdtempSync(path.join(os.tmpdir(), 'si-mcp-'));
    const tgz = path.join(tmp, 'paquete.tgz');
    try {
        const descarga = await fetch(`${API_URL}/mcp/paquete.tgz`, { headers: await headersAuth() });
        if (!descarga.ok) throw new Error(`El servidor respondió ${descarga.status} al pedir el paquete.`);
        const bytes = Buffer.from(await descarga.arrayBuffer());

        // Mismas defensas que la autoactualización del agente: que lo descargado coincida con
        // el hash anunciado, y que tenga la forma esperada antes de reemplazar nada.
        const hash = crypto.createHash('sha256').update(bytes).digest('hex');
        if (hash !== remoto.sha256) throw new Error('Lo descargado no coincide con el hash que anuncia el servidor. No se tocó nada.');
        writeFileSync(tgz, bytes);

        const listado = spawnSync('tar', ['-tzf', tgz], { encoding: 'utf8' });
        if (listado.status !== 0 || !String(listado.stdout).includes('package/package.json')) {
            throw new Error('El paquete descargado no tiene la forma esperada. No se tocó nada.');
        }

        // Recién acá se escribe. `.env`, `node_modules` y las credenciales no están en el
        // paquete, así que no se tocan: lo que se reemplaza es el código.
        const extraer = spawnSync('tar', ['-xzf', tgz, '-C', DIR_PAQUETE, '--strip-components=1'], { encoding: 'utf8' });
        if (extraer.status !== 0) throw new Error(`No se pudo extraer: ${extraer.stderr}`);

        const npm = spawnSync('npm', ['install', '--omit=dev'], { cwd: DIR_PAQUETE, encoding: 'utf8' });
        if (npm.status !== 0) throw new Error(`Se actualizó el código pero falló npm install: ${npm.stderr}`);

        writeFileSync(ARCHIVO_INSTALADO, `${JSON.stringify({
            version: remoto.version, sha256: remoto.sha256, instaladoAt: new Date().toISOString()
        }, null, 2)}\n`);

        return { actualizado: true, de: instalado.version, a: remoto.version };
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
};

/**
 * Chequeo de arranque: avisa por stderr si quedó viejo. No bloquea ni falla.
 * @returns {Promise<void>}
 */
export const avisarSiDesactualizado = async () => {
    const r = await revisarActualizacion().catch(() => null);
    if (r?.estado === 'desactualizado') {
        log(`⚠️ hay una versión más nueva del cliente MCP (${r.cambio}). Actualizá con \`npm run actualizar\`.`);
    }
};
