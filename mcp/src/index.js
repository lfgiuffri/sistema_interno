#!/usr/bin/env node
/**
 * Sistema Interno MCP — Servidor (transporte stdio).
 *
 * Expone la API del Sistema Interno como herramientas de Claude, con UNA regla central:
 * el MCP actúa como una persona, con su cuenta y su rol, y solo muestra lo que esa persona
 * puede hacer. Quien no tiene `abonos:read` no ve ninguna herramienta de abonos.
 *
 * Por qué stdio y no un endpoint HTTP dentro del backend:
 *  - No agrega superficie pública. El sistema ya tiene dos frentes de autenticación (la app
 *    y el portal de clientes) y sumar un tercero, con su propio flujo OAuth, es justo el tipo
 *    de cosa que salió cara la última vez.
 *  - El access token dura 15 minutos, así que un header fijo en la config del cliente MCP no
 *    serviría: haría falta un flujo de renovación igual. Acá se renueva solo.
 *  - Las credenciales no salen de la máquina del usuario.
 *
 * ⚠️ stdout es del protocolo. Todo diagnóstico va por stderr (ver `log` en config.js).
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { avisarSiDesactualizado } from './actualizacion.js';
import { API_URL, SIN_ELICITACION, SIN_PELIGROSAS, SOLO_LECTURA, TTL_CONTEXTO_MS, log } from './config.js';
import { catalogo, construirTools, ejecutar } from './herramientas.js';
import { obtenerContexto } from './sesion.js';

/** Huella del último set de capabilities publicado, para detectar cambios. */
let huellaPermisos = null;

/**
 * Lee las capabilities actuales y avisa al cliente si cambiaron.
 *
 * Esto es lo que hace que sacarle un permiso a alguien se note en la sesión ABIERTA: el
 * cliente MCP recibe `tools/list_changed` y vuelve a pedir la lista, que ahora sale sin las
 * herramientas de ese módulo. Sin esto habría que reiniciar Claude para que el recorte valga.
 * @param {Server} server - Servidor MCP.
 * @returns {Promise<string[]>} Capabilities actuales.
 */
const sincronizarPermisos = async (server) => {
    const { capabilities } = await obtenerContexto();
    const huella = [...capabilities].sort().join('|');
    if (huellaPermisos !== null && huella !== huellaPermisos) {
        log('cambiaron las capabilities del usuario: se reconstruye la lista de herramientas');
        server.sendToolListChanged();
    }
    huellaPermisos = huella;
    return capabilities;
};

/**
 * Arranca el servidor MCP.
 * @returns {Promise<void>}
 */
const main = async () => {
    const server = new Server(
        { name: 'sistema-interno', version: '1.0.0' },
        { capabilities: { tools: { listChanged: true } } }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => {
        try {
            const capabilities = await sincronizarPermisos(server);
            return { tools: construirTools(capabilities) };
        } catch (e) {
            // Sin sesión no hay forma de saber qué puede el usuario. Deny-by-default: se
            // publica solo `sistema_contexto`, que es la que explica qué pasa. Publicar todo
            // "por las dudas" sería exactamente lo contrario de lo que se pidió.
            log('no se pudo leer el contexto:', e.message);
            return { tools: construirTools([]) };
        }
    });

    server.setRequestHandler(CallToolRequestSchema, async (pedido) => {
        const { name, arguments: argumentos } = pedido.params;
        try {
            // El `server` viaja a `ejecutar` porque es por donde se le pide la confirmación a la
            // persona (`elicitInput`) en las operaciones peligrosas.
            const { texto, error } = await ejecutar(name, argumentos || {}, server);
            return { content: [{ type: 'text', text: texto }], isError: error };
        } catch (e) {
            log('fallo ejecutando', name, e.message);
            return { content: [{ type: 'text', text: `Error ejecutando ${name}: ${e.message}` }], isError: true };
        }
    });

    // Revisión periódica de permisos, además de la que hace cada tools/list. Un cliente que
    // ya tiene la lista cacheada no vuelve a pedirla solo: sin este latido, una capability
    // revocada seguiría viéndose hasta la próxima herramienta que alguien invoque.
    const latido = setInterval(() => {
        sincronizarPermisos(server).catch(e => log('latido de permisos:', e.message));
    }, TTL_CONTEXTO_MS);
    latido.unref();

    const modos = [
        SOLO_LECTURA ? 'SOLO LECTURA' : null,
        SIN_PELIGROSAS ? 'sin operaciones peligrosas' : null,
        // Se avisa fuerte: es la bandera que convierte la confirmación humana en una que
        // cumple el propio modelo.
        SIN_ELICITACION ? '⚠️ SIN CONFIRMACIÓN HUMANA' : null
    ].filter(Boolean);
    log(`API: ${API_URL}${modos.length ? ` · ${modos.join(' · ')}` : ''}`);
    await server.connect(new StdioServerTransport());

    // Después del handshake ya se sabe si el cliente sabe preguntarle a una persona. Es la
    // primera cosa que uno quiere ver en el log cuando una operación peligrosa se niega.
    // En segundo plano: avisar si el cliente quedó viejo no puede demorar el arranque ni
    // romperlo si el servidor no contesta.
    avisarSiDesactualizado().catch(() => {});

    const elicita = !!server.getClientCapabilities()?.elicitation;
    log(elicita
        ? 'el cliente sabe pedir confirmación a una persona (elicitation): las operaciones peligrosas están habilitadas'
        : 'el cliente NO declara `elicitation`: las operaciones peligrosas se van a negar (ver SI_MCP_SIN_ELICITACION)');
};

/**
 * Modo `--listar`: imprime las herramientas visibles y termina. Es para verificar el recorte
 * de permisos sin levantar Claude: se corre con la cuenta que se quiera auditar y se ve
 * exactamente qué vería esa persona.
 * @returns {Promise<void>}
 */
const listar = async () => {
    const { user, capabilities } = await obtenerContexto(true);
    const tools = construirTools(capabilities);
    process.stdout.write(`Usuario: ${user.username} (rol ${user.role?.label || '—'})\n`);
    process.stdout.write(`Capabilities: ${capabilities.includes('*') ? '* (todas)' : capabilities.length}\n`);
    process.stdout.write(`Herramientas visibles: ${tools.length}\n`);

    // Por grupo: es como se eligen con SI_MCP_GRUPOS, así que es como conviene leerlas.
    const porGrupo = new Map();
    const grupoDe = new Map(catalogo.map(h => [h.nombre, h.grupo]));
    for (const t of tools) {
        const g = grupoDe.get(t.name) || '(siempre)';
        if (!porGrupo.has(g)) porGrupo.set(g, []);
        porGrupo.get(g).push(t.name);
    }
    for (const [grupo, nombres] of porGrupo) {
        process.stdout.write(`\n${grupo} (${nombres.length})\n`);
        for (const n of nombres) process.stdout.write(`  ${n}\n`);
    }
};

const esListar = process.argv.includes('--listar');
(esListar ? listar() : main()).catch((e) => {
    log('ERROR FATAL:', e.message);
    process.exit(1);
});
