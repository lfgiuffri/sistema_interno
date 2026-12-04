/**
 * Sistema Interno — Empaquetado del cliente MCP para distribuirlo.
 *
 * El servidor MCP (`mcp/`) corre en la máquina de cada persona, no acá. Esto resuelve el
 * único problema que eso traía: cómo lo consigue alguien que no tiene el repositorio clonado.
 * Mismo criterio que el agente de monitoreo, que ya se distribuye desde la app
 * (`/api/agente/*`): la app reparte su propio cliente y nadie tiene que subir nada a mano.
 *
 * El `.tgz` se arma **a demanda y se cachea**, en vez de generarlo en el deploy:
 *  - no agrega un paso al deploy que alguien se puede olvidar (y ahí el paquete que se baja
 *    queda viejo sin que nadie se entere, que es el peor modo de falla);
 *  - se rehace solo cuando cambia el fuente, comparando la fecha de modificación.
 * Se usa `tar` del sistema y no una librería: está en cualquier Linux y evita una dependencia
 * nueva en el backend para algo que se ejecuta una vez cada muchos días.
 */

import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

/** Qué entra en el paquete. Todo lo demás (node_modules, .env, credenciales) queda afuera. */
const CONTENIDO = ['src', 'package.json', '.env.example', 'README.md', 'instalar.sh'];

/** Dónde se deja el .tgz armado. */
const DESTINO = path.join(os.tmpdir(), 'sistema-interno-mcp.tgz');

let cache = null; // { hash, generadoAt, fuenteMtime, tamano }

/**
 * Ubica la carpeta `mcp/` del repositorio.
 *
 * Se prueban varias rutas porque en producción el backend corre COMPILADO desde `build/`, así
 * que la distancia hasta la raíz del repo no es la misma que en desarrollo. Resolver contra
 * `process.cwd()` tampoco sirve: systemd lo arranca con el WorkingDirectory que tenga puesto.
 * @returns {string|null} Ruta absoluta de `mcp/`, o null si no está.
 */
export const ubicarPaquete = () => {
    const aqui = path.dirname(fileURLToPath(import.meta.url));
    const candidatas = [
        path.resolve(aqui, '../../../../mcp'),     // backend/src/services/mcp → raíz/mcp
        path.resolve(aqui, '../../../../../mcp'),  // backend/build/services/mcp → raíz/mcp
        path.resolve(process.cwd(), '../mcp'),
        path.resolve(process.cwd(), 'mcp')
    ];
    return candidatas.find(c => fs.existsSync(path.join(c, 'package.json'))) || null;
};

/**
 * Fecha de modificación más nueva del fuente, para saber si el cache quedó viejo.
 * @param {string} dir - Carpeta `mcp/`.
 * @returns {number} Timestamp en ms.
 */
const mtimeFuente = (dir) => {
    let mayor = 0;
    /**
     * Recorre una ruta sumando su mtime (y el de sus hijos si es carpeta).
     * @param {string} p - Ruta.
     * @returns {void}
     */
    const mirar = (p) => {
        let st;
        try { st = fs.statSync(p); } catch { return; }
        mayor = Math.max(mayor, st.mtimeMs);
        if (st.isDirectory()) for (const hijo of fs.readdirSync(p)) mirar(path.join(p, hijo));
    };
    for (const entrada of CONTENIDO) mirar(path.join(dir, entrada));
    return mayor;
};

/**
 * Devuelve el paquete listo, rearmándolo si el fuente cambió.
 * @returns {{ruta: string, hash: string, tamano: number, version: string}} Datos del paquete.
 * @throws {Error} Si no se encuentra `mcp/` o falla `tar`.
 */
export const obtenerPaquete = () => {
    const dir = ubicarPaquete();
    if (!dir) {
        throw new Error('No encuentro la carpeta `mcp/` del repositorio. '
            + '¿Se desplegó el repo completo o solo backend/?');
    }

    const mtime = mtimeFuente(dir);
    if (cache && cache.fuenteMtime === mtime && fs.existsSync(DESTINO)) {
        return { ruta: DESTINO, hash: cache.hash, tamano: cache.tamano, version: cache.version };
    }

    // Las entradas que falten se saltean: `instalar.sh` y el README pueden no estar en una
    // copia parcial, y es mejor servir un paquete usable que fallar entero por eso.
    const presentes = CONTENIDO.filter(e => fs.existsSync(path.join(dir, e)));

    // `--transform` mete todo bajo `package/`, igual que hace `npm pack`. Sin ese prefijo,
    // descomprimir el .tgz desparrama los archivos en el directorio actual, y el instalador
    // (que extrae con --strip-components=1, la convención de npm) se come el package.json y
    // deja una instalación que no arranca.
    const r = spawnSync('tar', ['-czf', DESTINO, '--transform', 's|^|package/|', '-C', dir, ...presentes], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`No se pudo armar el paquete: ${r.stderr || r.error?.message || 'tar falló'}`);

    // Se verifica el resultado en vez de confiar: un `tar` sin soporte de --transform (bsdtar)
    // devuelve 0 y arma el .tgz SIN el prefijo. Mejor fallar acá, donde se entiende, que
    // servir un paquete que rompe recién en la máquina del que lo instala.
    const listado = spawnSync('tar', ['-tzf', DESTINO], { encoding: 'utf8' });
    if (!String(listado.stdout || '').includes('package/package.json')) {
        throw new Error('El `tar` de este servidor no armó el paquete con el prefijo `package/` '
            + '(¿no soporta --transform?). No se sirve un paquete que no se puede instalar.');
    }

    const bytes = fs.readFileSync(DESTINO);
    const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    cache = {
        hash: crypto.createHash('sha256').update(bytes).digest('hex'),
        tamano: bytes.length,
        fuenteMtime: mtime,
        version,
        generadoAt: new Date().toISOString()
    };
    return { ruta: DESTINO, hash: cache.hash, tamano: cache.tamano, version };
};
