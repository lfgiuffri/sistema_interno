#!/usr/bin/env node
/**
 * Sistema Interno MCP — `npm run actualizar`.
 *
 * Baja la última versión del cliente desde el servidor y la aplica. No vuelve a pedir la
 * contraseña: usa la sesión que ya está guardada.
 *
 * No toca `.env`, `node_modules` ni las credenciales — el paquete no los contiene, así que la
 * configuración y la sesión sobreviven a la actualización.
 */

import { aplicarActualizacion, revisarActualizacion } from './actualizacion.js';

const main = async () => {
    const estado = await revisarActualizacion();

    if (estado.estado === 'repositorio') {
        console.log(estado.detalle);
        return;
    }
    if (estado.estado === 'desconocido') {
        console.log(`No se pudo consultar al servidor: ${estado.detalle}`);
        console.log('¿Está bien SI_API_URL en el .env? Mirá `npm run estado`.');
        process.exitCode = 1;
        return;
    }
    if (estado.estado === 'al-dia') {
        console.log(`Ya estás en la última versión (${estado.instalada}).`);
        return;
    }

    console.log(`Hay una versión más nueva: ${estado.cambio}`);
    console.log('Descargando y verificando…');
    const r = await aplicarActualizacion();

    if (!r.actualizado) {
        console.log(r.motivo);
        return;
    }
    // Mismo criterio que el aviso: nombrar la versión solo si de verdad cambió.
    console.log(r.de === r.a ? `\nListo: actualizado a la última versión (${r.a}).` : `\nListo: ${r.de} → ${r.a}`);
    console.log('Tu configuración y tu sesión quedaron como estaban.');
    console.log('\nReiniciá Claude para que tome las herramientas nuevas.');
};

main().catch((e) => {
    console.error(`\nError: ${e.message}`);
    process.exit(1);
});
