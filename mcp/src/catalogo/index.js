/**
 * Sistema Interno MCP — Catálogo completo de herramientas.
 *
 * Junta los cuatro grupos y verifica, al importar, que no haya nombres repetidos: dos
 * entradas con el mismo `nombre` harían que una pise a la otra en silencio y la herramienta
 * que desaparece no da ningún error — simplemente deja de existir.
 */

import gente from './gente.js';
import infraestructura from './infraestructura.js';
import negocio from './negocio.js';
import peligrosas from './peligrosas.js';
import trabajo from './trabajo.js';

/** @type {import('./_tipos.js').EntradaCatalogo[]} */
const CATALOGO = [...negocio, ...trabajo, ...infraestructura, ...gente, ...peligrosas];

const vistos = new Set();
for (const h of CATALOGO) {
    if (vistos.has(h.nombre)) throw new Error(`Catálogo MCP: la herramienta "${h.nombre}" está declarada dos veces.`);
    vistos.add(h.nombre);
}

export default CATALOGO;
