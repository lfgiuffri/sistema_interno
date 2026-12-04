/**
 * Sistema Interno MCP — Del catálogo a las herramientas MCP, y su ejecución.
 *
 * Dos responsabilidades:
 *  1. `construirTools(capabilities)` → la lista de herramientas que ESTE usuario puede ver.
 *  2. `ejecutar(nombre, argumentos, server)` → resolver el path, repartir la entrada entre
 *     query y body, pasar por la confirmación si la operación es peligrosa, llamar a la API
 *     y devolver algo legible.
 *
 * El filtrado de (1) es lo que se pidió: sin `abonos:read`, ninguna herramienta de abonos
 * existe en la sesión. Pero ojo con el modelo mental — ver `permisos.js`: quien AUTORIZA es
 * el backend. Acá se decide qué se MUESTRA. Por eso (2) vuelve a chequear antes de llamar:
 * no por desconfianza del backend, sino para dar un mensaje útil («no tenés X») en vez de
 * hacer un viaje a la API para traer un 403.
 *
 * Las operaciones PELIGROSAS tienen su propio recorrido, en `confirmacion.js`.
 */

import { randomUUID } from 'crypto';
import { revisarActualizacion } from './actualizacion.js';
import catalogo from './catalogo/index.js';
import { ErrorApi, llamar } from './api.js';
import { GRUPOS_ACTIVOS, SIN_PELIGROSAS, SOLO_LECTURA } from './config.js';
import { headersAuth, invalidarContexto, obtenerContexto } from './sesion.js';
import { faltanPara, puedeUsar } from './permisos.js';
import { consumirToken, emitirToken, pedirConfirmacionHumana, verificarToken } from './confirmacion.js';

/** Índice por nombre, para no recorrer el catálogo en cada llamada. */
const PORNOMBRE = new Map(catalogo.map(h => [h.nombre, h]));

/**
 * Herramienta que SIEMPRE está disponible, sin capability.
 *
 * Existe porque sin ella la sesión es opaca: si el usuario no ve herramientas de abonos no
 * puede distinguir «no tengo permiso» de «el MCP está roto». `GET /me` no exige ninguna
 * capability (es el endpoint con el que el frontend arma su propio menú), así que publicarla
 * siempre no abre nada que el usuario no pudiera ver entrando al sistema.
 */
const CONTEXTO = {
    nombre: 'sistema_contexto',
    descripcion: 'Quién sos en el Sistema Interno y qué podés hacer: usuario, rol, capabilities y qué herramientas de este MCP están disponibles para vos (y cuáles no, con la capability que falta). Usala primero si una herramienta que esperabas no aparece.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
};

/** Marcadores `{x}` que tiene un path. */
const paramsDeRuta = (path) => [...String(path || '').matchAll(/\{(\w+)\}/g)].map(m => m[1]);

/** ¿Esta herramienta está apagada por configuración? Devuelve el motivo o null. */
const apagadaPor = (h) => {
    if (GRUPOS_ACTIVOS.length && !GRUPOS_ACTIVOS.includes(h.grupo)) {
        return `su grupo ("${h.grupo}") no está en SI_MCP_GRUPOS`;
    }
    if (SOLO_LECTURA && h.escribe) return 'el MCP está en modo solo lectura (SI_MCP_SOLO_LECTURA)';
    if (SIN_PELIGROSAS && h.peligrosa) return 'las operaciones peligrosas están apagadas (SI_MCP_SIN_PELIGROSAS)';
    return null;
};

/**
 * Convierte una entrada del catálogo en una herramienta MCP.
 * @param {object} h - Entrada del catálogo.
 * @returns {object} Definición de herramienta MCP.
 */
const aTool = (h) => {
    // El marcador va en la descripción y no solo en las annotations: muchos clientes no las
    // muestran, y lo que decide si el modelo trata esto con cuidado es el texto que lee.
    const marca = h.peligrosa
        ? ' ⚠️ OPERACIÓN PELIGROSA: exige la confirmación de una persona antes de ejecutarse.'
        : (h.escribe ? ' [ESCRIBE: modifica datos del sistema]' : '');
    return {
        name: h.nombre,
        description: `${h.descripcion}${marca}`,
        inputSchema: {
            type: 'object',
            properties: h.entrada || {},
            ...(h.requeridos?.length ? { required: h.requeridos } : {}),
            // Sin esto, un argumento mal escrito (`clientId` en vez de `clienteId`) viajaría
            // como query string y el backend lo descartaría: la herramienta "funcionaría"
            // devolviendo el listado entero sin filtrar, que es peor que fallar.
            additionalProperties: false
        },
        annotations: {
            readOnlyHint: !h.escribe,
            destructiveHint: !!h.peligrosa,
            idempotentHint: !!h.generaOperationId
        }
    };
};

/**
 * Herramientas visibles para un set de capabilities.
 * @param {string[]} capabilities - Las del rol (de `GET /me`).
 * @returns {object[]} Definiciones MCP, con `sistema_contexto` siempre primera.
 */
export const construirTools = (capabilities) => {
    const visibles = catalogo
        .filter(h => !apagadaPor(h))
        .filter(h => puedeUsar(capabilities, h))
        .map(aTool);
    return [{ name: CONTEXTO.nombre, description: CONTEXTO.descripcion, inputSchema: CONTEXTO.inputSchema, annotations: { readOnlyHint: true } }, ...visibles];
};

/**
 * Helper de llamadas a la API para los `contexto` del catálogo.
 * @param {string} metodo - Verbo HTTP.
 * @param {string} path - Path relativo.
 * @param {object} [opciones] - query / body.
 * @returns {Promise<any>} El `data` de la respuesta.
 */
const api = async (metodo, path, opciones = {}) =>
    (await llamar({ metodo, path, ...opciones, headers: await headersAuth() })).data;

/**
 * Arma el informe de `sistema_contexto`.
 * @returns {Promise<object>} Usuario, permisos y herramientas disponibles/ocultas.
 */
const informeContexto = async () => {
    const { user, capabilities, modules } = await obtenerContexto(true);
    // El aviso de versión viaja acá porque es el único canal que el MODELO lee: el log de
    // arranque va a stderr y nadie lo mira. Si falla, se sigue sin él.
    const actualizacion = await revisarActualizacion().catch(() => null);
    const esAdmin = capabilities.includes('*');

    // Agrupadas y no en una lista plana: con más de 120 herramientas, «cuáles tengo de
    // tareas» es la pregunta real y una enumeración corrida no la contesta.
    const disponibles = {};
    const ocultas = [];
    for (const h of catalogo) {
        const apagada = apagadaPor(h);
        if (apagada) ocultas.push({ herramienta: h.nombre, motivo: apagada });
        else if (puedeUsar(capabilities, h)) (disponibles[h.grupo] ??= []).push(h.nombre);
        else ocultas.push({ herramienta: h.nombre, grupo: h.grupo, motivo: `te falta: ${faltanPara(capabilities, h)}` });
    }

    return {
        usuario: { id: user.id, username: user.username, nombre: `${user.name || ''} ${user.lastName || ''}`.trim(), rol: user.role?.label || null },
        esAdministrador: esAdmin,
        soloLectura: SOLO_LECTURA,
        peligrosasApagadas: SIN_PELIGROSAS,
        ...(actualizacion?.estado === 'desactualizado'
            ? { avisoActualizacion: `⚠️ Este cliente MCP quedó viejo (${actualizacion.cambio}). `
                + 'Decile a la persona que corra `npm run actualizar` en la carpeta donde lo instaló: puede que falten herramientas nuevas.' }
            : {}),
        capabilities: esAdmin ? ['* (todas)'] : capabilities,
        modulosCargados: modules.map(m => m.key),
        herramientasDisponibles: disponibles,
        totalDisponibles: Object.values(disponibles).reduce((t, l) => t + l.length, 0),
        herramientasOcultas: ocultas,
        nota: 'Las herramientas ocultas no están en esta sesión. Los permisos los decide el rol del usuario en el '
            + 'Sistema Interno y se piden desde Administración → Roles; este MCP no los puede otorgar. '
            + 'Aunque una herramienta estuviera visible, el backend vuelve a verificar la capability en cada llamada. '
            + 'Las marcadas como PELIGROSAS no se ejecutan sin que una persona las confirme.'
    };
};

/**
 * Resuelve el path (reemplaza `{marcadores}`) y separa lo que va en la URL de lo que va al body.
 * @param {object} h - Entrada del catálogo.
 * @param {object} argumentos - Argumentos de la herramienta.
 * @returns {{path: string, resto: object}|{error: string}} Path listo y el resto de la entrada.
 */
const resolverPath = (h, argumentos) => {
    const resto = { ...argumentos };
    let path = h.path;
    for (const p of paramsDeRuta(h.path)) {
        if (resto[p] === undefined) return { error: `Falta el parámetro "${p}" para "${h.nombre}".` };
        path = path.replace(`{${p}}`, encodeURIComponent(String(resto[p])));
        delete resto[p];
    }
    return { path, resto };
};

/**
 * Llama a la API para una entrada del catálogo.
 * @param {object} h - Entrada del catálogo.
 * @param {object} argumentos - Argumentos ya listos (sin token ni extras de control).
 * @returns {Promise<{data: any, meta: any, message: string}>} Respuesta desenvuelta.
 */
const ejecutarLlamada = async (h, argumentos) => {
    const resuelto = resolverPath(h, argumentos);
    if (resuelto.error) throw new ErrorApi(0, resuelto.error);
    const esLectura = h.metodo === 'GET';
    return llamar({
        metodo: h.metodo,
        path: resuelto.path,
        query: esLectura ? resuelto.resto : null,
        body: esLectura ? null : { ...resuelto.resto, ...(h.cuerpoFijo || {}) },
        headers: await headersAuth()
    });
};

/**
 * PASO 1 de una operación peligrosa: vista previa + token.
 *
 * El resumen que se arma acá es el que después lee la PERSONA en el cuadro de confirmación,
 * así que sale del preview real del sistema y no de un texto genérico.
 * @param {object} h - Entrada del catálogo (la del preview).
 * @param {object} argumentos - Argumentos.
 * @returns {Promise<{texto: string, error: boolean}>} Vista previa + token.
 */
const correrPreview = async (h, argumentos) => {
    // `soloContexto` = no hay endpoint de preview (un deploy no tiene nada que calcular):
    // el aviso se arma leyendo el estado real de lo que se va a tocar.
    const previa = h.soloContexto ? { data: null, meta: null } : await ejecutarLlamada(h, argumentos);
    const ctx = h.contexto ? await h.contexto(argumentos, api) : null;
    const resumen = h.resumir ? h.resumir(previa.data, argumentos, ctx) : JSON.stringify(previa.data, null, 2);

    // El operationId nace ACÁ y viaja con el token: así reaplicar el mismo token es
    // idempotente del lado del backend, y el modelo no puede inventar uno distinto.
    const extra = h.generaOperationId ? { operationId: randomUUID() } : {};
    const token = emitirToken({ operacion: h.emiteTokenPara, payload: argumentos, campos: h.camposClave, resumen, extra });

    return {
        error: false,
        texto: [
            '── VISTA PREVIA (no se ejecutó nada) ──',
            resumen,
            '',
            `Para ejecutar: ${h.emiteTokenPara} con tokenConfirmacion="${token}" y los MISMOS valores.`,
            'El token vale 10 minutos y queda atado a estos valores: si cambia alguno, deja de servir.',
            'Al ejecutar se le va a pedir la confirmación a la persona, no a vos.',
            '',
            '── Datos completos de la vista previa ──',
            JSON.stringify(ctx ? { preview: previa.data, contexto: ctx } : previa.data, null, 2)
        ].join('\n')
    };
};

/**
 * Ejecuta una herramienta.
 * @param {string} nombre - Nombre de la herramienta.
 * @param {object} argumentos - Argumentos validados por el cliente contra el inputSchema.
 * @param {object} [server] - Servidor MCP (hace falta para pedir la confirmación humana).
 * @returns {Promise<{texto: string, error: boolean}>} Resultado listo para el cliente MCP.
 */
export const ejecutar = async (nombre, argumentos = {}, server = null) => {
    if (nombre === CONTEXTO.nombre) {
        return { texto: JSON.stringify(await informeContexto(), null, 2), error: false };
    }

    const h = PORNOMBRE.get(nombre);
    if (!h) return { texto: `No existe la herramienta "${nombre}".`, error: true };

    const apagada = apagadaPor(h);
    if (apagada) return { texto: `"${nombre}" no está disponible: ${apagada}.`, error: true };

    // Revalidamos contra las capabilities actuales: entre que se listó la herramienta y esta
    // llamada pudo cambiar el rol. Da un mensaje claro en vez de un 403 crudo.
    const { capabilities } = await obtenerContexto();
    if (!puedeUsar(capabilities, h)) {
        return { texto: `No tenés permiso para "${nombre}". Hace falta: ${faltanPara(capabilities, h)}. Pedilo en Administración → Roles.`, error: true };
    }

    try {
        if (h.emiteTokenPara) return await correrPreview(h, argumentos);

        const { tokenConfirmacion, ...datosLlamada } = argumentos;
        let extra = {};
        let resumen = null;

        if (h.requiereToken) {
            if (!tokenConfirmacion) {
                return { texto: `"${nombre}" necesita el tokenConfirmacion que devuelve su vista previa. Corré primero ese paso.`, error: true };
            }
            const chequeo = verificarToken(tokenConfirmacion, h.requiereToken, datosLlamada, h.camposClave);
            if (!chequeo.ok) return { texto: `Confirmación rechazada: ${chequeo.motivo}`, error: true };
            extra = chequeo.datos.extra || {};
            resumen = chequeo.datos.resumen;
        } else if (h.peligrosa) {
            // Peligrosa sin par de preview (aprobar el canario, cambiar de rama): el contexto
            // se arma acá leyendo el estado real antes de preguntar.
            const ctx = h.contexto ? await h.contexto(argumentos, api) : null;
            resumen = h.resumir ? h.resumir(null, argumentos, ctx) : JSON.stringify(argumentos, null, 2);
        }

        if (h.peligrosa) {
            const permiso = await pedirConfirmacionHumana(server, {
                titulo: h.nombre,
                advertencia: h.advertencia || 'Esta operación modifica datos de producción.',
                resumen: resumen || '(sin detalle)'
            });
            if (!permiso.ok) return { texto: permiso.motivo, error: true };
        }

        const { data, meta, message } = await ejecutarLlamada(h, { ...datosLlamada, ...extra });
        if (h.requiereToken) consumirToken(tokenConfirmacion);

        const salida = meta ? { data, meta } : data;
        const encabezado = h.escribe && message ? `${message}\n\n` : '';
        return { texto: `${encabezado}${JSON.stringify(salida, null, 2)}`, error: false };
    } catch (e) {
        if (e instanceof ErrorApi) {
            // Un 403 desmiente el cache de capabilities: lo tiramos para que el próximo
            // tools/list salga corregido y la herramienta desaparezca si ya no corresponde.
            if (e.codigo === 403) invalidarContexto();
            const pista = e.codigo === 403
                ? ' (el backend rechazó el permiso; si esta herramienta seguía visible, era cache: ya se invalidó)'
                : '';
            return { texto: `Error ${e.codigo || ''}: ${e.message}${pista}`, error: true };
        }
        return { texto: `Error inesperado: ${e.message}`, error: true };
    }
};

export { catalogo };
