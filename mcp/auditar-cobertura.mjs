#!/usr/bin/env node
/**
 * Sistema Interno MCP — Auditoría de COBERTURA del catálogo.
 *
 * Mide, no mira: cruza TODAS las rutas del backend que declaran `requireCapability` contra las
 * herramientas del catálogo, en las dos direcciones.
 *
 * Existe porque el catálogo es CURADO a mano, y un catálogo curado se desactualiza en silencio:
 * se agrega un endpoint, nadie agrega la herramienta, y el agujero recién aparece el día que
 * alguien le pide a Claude algo que no puede hacer. Pasó con `sitios_crear` (2026-12-09), y
 * entonces faltaban 116 rutas sin que nada lo dijera.
 *
 * Revisa las dos direcciones porque fallan distinto:
 *  - rutas SIN herramienta → funcionalidad que el MCP no puede hacer (el agujero que motivó esto);
 *  - herramientas con un path que NO EXISTE → un 404 que el modelo no sabe interpretar (un typo
 *    en el catálogo no lo detecta ningún test: el catálogo es data, no código que se ejecute).
 *
 * Salida distinta de 0 si hay algo no previsto → sirve como chequeo en CI.
 *
 * Uso:  npm run auditar
 */

import { readFileSync, readdirSync, existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(RAIZ, 'backend/src');

/**
 * Rutas que a propósito NO tienen herramienta, con el motivo.
 *
 * Que estén acá es la diferencia entre «falta» y «se decidió». Sin esta lista, las 13 serían
 * ruido permanente y la auditoría dejaría de mirarse — que es exactamente cómo un chequeo se
 * vuelve inútil.
 */
const EXCLUIDAS = {
    'POST /tareas/archivos': 'subida multipart: una herramienta MCP intercambia JSON, no archivos',
    'DELETE /tareas/archivos/:x': 'va con la subida',
    'GET /tareas/archivos/:x': 'descarga binaria: no hay forma de devolverla por MCP',
    'POST /documentacion/archivos': 'subida multipart',
    'DELETE /documentacion/archivos/:x': 'va con la subida',
    'GET /documentacion/archivos/:x': 'descarga binaria',
    'POST /incidencias/archivos': 'subida multipart',
    'DELETE /incidencias/archivos/:x': 'va con la subida',
    'GET /incidencias/archivos/:x': 'descarga binaria',
    'POST /empleados/:x/archivos': 'subida multipart',
    'DELETE /empleados/:x/archivos/:x': 'va con la subida',
    'GET /empleados/archivos/:x': 'descarga binaria',
    'PUT /xubio/credenciales': 'un Client Secret escrito en un chat queda en la conversación: se carga desde la pantalla',
    'POST /xubio/emitir': 'emite comprobantes fiscales IRREVERSIBLES en el ERP real. La decisión se toma mirando '
        + 'el payload completo en la vista previa, que son cientos de líneas de JSON por lote: eso se revisa en '
        + 'una pantalla, no en un cuadro de confirmación. No hay camino desde el MCP a propósito',
    'PATCH /xubio/emisiones/:x/resolver': 'declara si un comprobante existe o no en Xubio cuando el sistema no lo '
        + 'pudo confirmar. Se resuelve ABRIENDO Xubio y mirando; ni el modelo ni el MCP pueden hacer eso, y '
        + 'equivocarse duplica una factura o esconde una emitida'
};

/**
 * Rutas cuya autorización vive DENTRO del controller y no en `requireCapability`.
 *
 * Los trabajos de FullGlass eligen la capability según el `tipo` (sql → bd-ejecutar,
 * deploy → deploy-ejecutar), así que el extractor por regex no las ve y aparecerían como
 * «path inexistente». Están verificadas a mano contra `mantenimiento.controller.js`.
 */
const AUTORIZAN_EN_CONTROLLER = new Set([
    'POST /mantenimiento/trabajos',
    'GET /mantenimiento/trabajos',
    'GET /mantenimiento/trabajos/:x',
    'POST /mantenimiento/trabajos/:x/aprobar',
    'POST /mantenimiento/trabajos/:x/cancelar'
]);

/** Rutas sin capability a propósito (alcance duro por userId, como /me). */
const SIN_CAPABILITY = ['GET /notificaciones', 'PATCH /notificaciones/leidas', 'GET /users/my-account', 'PUT /users/my-account'];

/** Routers de kernel/services que se montan explícitos (no los descubre el moduleLoader). */
const ROUTERS_EXPLICITOS = [
    ['kernel/users/routes/users.routes.js', '/users'],
    ['kernel/users/routes/roles.routes.js', '/users/roles'],
    ['kernel/registry/routes/appConfig.routes.js', '/app-config'],
    ['services/webhooks/routes/webhooks.routes.js', '/webhooks']
];

/** Normaliza los parámetros para comparar (`:id` y `{id}` son lo mismo). */
const norm = (p) => String(p || '').replace(/:\w+/g, ':x').replace(/\{(\w+)\}/g, ':x');

/**
 * Extrae `METODO path → capability` de un archivo de rutas.
 * @param {string} archivo - Ruta absoluta.
 * @param {string} base - basePath del módulo.
 * @param {Map} destino - Donde acumular.
 * @returns {void}
 */
const extraer = (archivo, base, destino) => {
    const t = readFileSync(archivo, 'utf8');
    const re = /router\.(get|post|put|patch|delete)\(\s*'([^']*)'([^;]*?)requireCapability\('([^']+)'\)/gs;
    let m;
    while ((m = re.exec(t))) {
        const p = norm((base + m[2]).replace(/\/$/, '') || base);
        destino.set(`${m[1].toUpperCase()} ${p}`, m[4]);
    }
};

/** @returns {Map<string,string>} Todas las rutas del backend con su capability. */
const rutasDelBackend = () => {
    const rutas = new Map();
    for (const mod of readdirSync(join(SRC, 'modules'))) {
        const man = join(SRC, 'modules', mod, 'module.manifest.js');
        if (!existsSync(man)) continue;
        const base = (readFileSync(man, 'utf8').match(/basePath:\s*'([^']+)'/) || [, ''])[1];
        const dir = join(SRC, 'modules', mod, 'routes');
        if (!existsSync(dir)) continue;
        for (const f of readdirSync(dir)) if (f.endsWith('.js')) extraer(join(dir, f), base, rutas);
    }
    for (const [rel, base] of ROUTERS_EXPLICITOS) extraer(join(SRC, rel), base, rutas);
    for (const r of SIN_CAPABILITY) rutas.set(r, '(sin capability)');
    for (const r of AUTORIZAN_EN_CONTROLLER) rutas.set(r, '(en el controller)');
    return rutas;
};

const rutas = rutasDelBackend();
const { default: catalogo } = await import(join(RAIZ, 'mcp/src/catalogo/index.js'));

// ── Dirección 1: rutas sin herramienta ───────────────────────────────────────
const enCatalogo = new Set(catalogo.map(h => `${h.metodo || 'GET'} ${norm(h.path)}`));
const sinHerramienta = [];
for (const [clave, cap] of rutas) {
    if (enCatalogo.has(clave) || EXCLUIDAS[clave] || cap === '(en el controller)') continue;
    sinHerramienta.push({ clave, cap });
}

// ── Dirección 2: herramientas apuntando a la nada ────────────────────────────
const sinRuta = [];
const capEquivocada = [];
for (const h of catalogo) {
    if (h.soloContexto) continue;
    const clave = `${h.metodo || 'GET'} ${norm(h.path)}`;
    if (!rutas.has(clave)) { sinRuta.push(`${h.nombre} → ${clave}`); continue; }
    const real = rutas.get(clave);
    if (h.sinCapability || real.startsWith('(')) continue;
    const declaradas = h.capabilityAlguna || (Array.isArray(h.capability) ? h.capability : [h.capability]);
    if (!declaradas.includes(real)) {
        capEquivocada.push(`${h.nombre}: declara [${declaradas.join(', ')}] pero la ruta exige "${real}"`);
    }
}

// ── Informe ──────────────────────────────────────────────────────────────────
const cubiertas = rutas.size - sinHerramienta.length - Object.keys(EXCLUIDAS).length;
console.log('Auditoría de cobertura del catálogo MCP\n');
console.log(`  rutas del backend      ${rutas.size}`);
console.log(`  herramientas           ${catalogo.length}`);
console.log(`  excluidas a propósito  ${Object.keys(EXCLUIDAS).length}`);
console.log(`  sin herramienta        ${sinHerramienta.length}`);
console.log(`  cobertura              ${((cubiertas / (rutas.size - Object.keys(EXCLUIDAS).length)) * 100).toFixed(1)}%\n`);

if (sinHerramienta.length) {
    console.log(`── RUTAS SIN HERRAMIENTA (${sinHerramienta.length}) ──`);
    for (const { clave, cap } of sinHerramienta.sort((a, b) => a.clave.localeCompare(b.clave))) {
        console.log(`  ✗ ${clave.padEnd(52)} ${cap}`);
    }
    console.log();
}
if (sinRuta.length) {
    console.log(`── HERRAMIENTAS CON UN PATH QUE NO EXISTE (${sinRuta.length}) ──`);
    sinRuta.forEach(x => console.log(`  ✗ ${x}`));
    console.log();
}
if (capEquivocada.length) {
    console.log(`── CAPABILITY MAL DECLARADA (${capEquivocada.length}) ──`);
    capEquivocada.forEach(x => console.log(`  ✗ ${x}`));
    console.log();
}

const problemas = sinHerramienta.length + sinRuta.length + capEquivocada.length;
if (!problemas) {
    console.log('✓ Todo cubierto. Las excluidas tienen su motivo documentado en este archivo.');
} else {
    console.log(`${problemas} cosa(s) para resolver: agregá la herramienta, corregí el path, o sumá la ruta`);
    console.log('a EXCLUIDAS en este archivo con el motivo por el que no corresponde.');
}
process.exit(problemas ? 1 : 0);
