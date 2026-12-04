/**
 * Sistema Interno MCP — Persistencia del refresh token.
 *
 * Un solo archivo JSON en el home, modo 0600. Guardamos el REFRESH token y no el access:
 * el access dura 15 minutos (`ACCESS_TOKEN_EXPIRY`), así que un archivo con un access token
 * nace vencido. El refresh dura 7 días y además ROTA en cada uso (`/auth/refresh` devuelve
 * uno nuevo), así que hay que reescribirlo cada vez o la sesión se muere sola a la semana.
 */

import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { ARCHIVO_CREDENCIALES } from './config.js';

/**
 * Lee las credenciales guardadas.
 * @returns {{refreshToken: string, apiUrl: string, usuario: string, guardadoAt: string}|null} Credenciales o null si no hay.
 */
export const leerCredenciales = () => {
    try {
        return JSON.parse(readFileSync(ARCHIVO_CREDENCIALES, 'utf8'));
    } catch {
        return null;
    }
};

/**
 * Guarda (o reemplaza) las credenciales con permisos restrictivos.
 *
 * El `chmod` va DESPUÉS de escribir y no alcanza con el modo del `writeFileSync`: si el
 * archivo ya existía con permisos abiertos, el flag `mode` no se aplica a un archivo
 * existente y el token quedaría legible por todo el sistema sin que nadie se entere.
 * @param {{refreshToken: string, apiUrl: string, usuario: string}} datos - Qué guardar.
 * @returns {void}
 */
export const guardarCredenciales = (datos) => {
    mkdirSync(dirname(ARCHIVO_CREDENCIALES), { recursive: true, mode: 0o700 });
    writeFileSync(ARCHIVO_CREDENCIALES, `${JSON.stringify({ ...datos, guardadoAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(ARCHIVO_CREDENCIALES, 0o600);
};

/**
 * Borra las credenciales (cerrar sesión).
 * @returns {boolean} true si había algo para borrar.
 */
export const borrarCredenciales = () => {
    try {
        rmSync(ARCHIVO_CREDENCIALES);
        return true;
    } catch {
        return false;
    }
};
