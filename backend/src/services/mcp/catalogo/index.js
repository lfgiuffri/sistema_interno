/**
 * Sistema Interno MCP — Catálogo completo de herramientas.
 *
 * Junta los grupos y le pone a cada entrada el suyo (`grupo`), para que se pueda cargar solo
 * una parte con `SI_MCP_GRUPOS`. Con el catálogo entero son más de 120 herramientas y varios
 * clientes MCP se degradan pasadas las 100: quien usa el MCP para una sola cosa —seguir
 * tareas, mirar la infraestructura— no tiene por qué pagar el resto.
 *
 * Verifica al importar que no haya nombres repetidos: dos entradas con el mismo `nombre`
 * harían que una pise a la otra en silencio, y la que desaparece no da ningún error.
 */

import administracion from './administracion.js';
import gente from './gente.js';
import infraestructura from './infraestructura.js';
import negocio from './negocio.js';
import peligrosas from './peligrosas.js';
import trabajo from './trabajo.js';

/** Los grupos, en el orden en que se publican. */
export const GRUPOS = {
    negocio,
    trabajo,
    infraestructura,
    gente,
    administracion,
    peligrosas
};

/** @type {import('./_tipos.js').EntradaCatalogo[]} */
const CATALOGO = Object.entries(GRUPOS).flatMap(([grupo, entradas]) => entradas.map(h => ({ ...h, grupo })));

const vistos = new Set();
for (const h of CATALOGO) {
    if (vistos.has(h.nombre)) throw new Error(`Catálogo MCP: la herramienta "${h.nombre}" está declarada dos veces.`);
    vistos.add(h.nombre);
}

export default CATALOGO;
