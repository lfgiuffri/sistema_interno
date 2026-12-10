/**
 * Controller del módulo `xubio` (thin): input validado → service → responseManager.
 *
 * ⚠️ Todo acá es de lectura MENOS `emitirCtrl`, que crea comprobantes en la empresa real de
 * Xubio y es irreversible. Esa ruta pide `xubio:emitir`, una capability aparte.
 */

import { matchedData } from 'express-validator';
import { responseManager, vaultDelete, vaultSet } from '../../../kernel/index.js';
import { olvidarToken, SECRETO_CLIENT_ID, SECRETO_SECRET_ID } from '../services/api.service.js';
import { conciliarClientes, conciliarServicios, olvidarCatalogos, traerCatalogo } from '../services/catalogos.service.js';
import * as diag from '../services/diagnostico.service.js';
import { aplicarMapeo, estadoMapeo, guardarConfig, obtenerConfig } from '../services/mapeo.service.js';
import { validarEmision, exigirMapeoCompleto } from '../services/validacion.service.js';
import { armarComprobantes } from '../services/armado.service.js';
import * as emision from '../services/emision.service.js';

/**
 * Mapea un error del service al envelope. Un fallo de Xubio NO es un 500 nuestro: se devuelve
 * su código para que la pantalla pueda distinguir «faltan credenciales» de «Xubio está caído».
 * @param {Error} e - Error capturado.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
const bizCatch = async (e, req, res) => {
    const code = e.statusCode || 500;
    const payload = e.detalle ? { message: e.message, detalle: e.detalle } : e.message;
    return responseManager(code, payload, req, res, code >= 500);
};

/**
 * GET /xubio/estado — ¿hay credenciales? ¿el token se obtiene? ¿contra qué empresa pegamos?
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const estado = async (req, res) => {
    try {
        return await responseManager(200, await diag.estado(req.models), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * PUT /xubio/credenciales — guarda Client ID y Secret ID cifrados en el vault.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const guardarCredenciales = async (req, res) => {
    try {
        const { clientId, secretId } = matchedData(req);
        await vaultSet(req.models, SECRETO_CLIENT_ID, clientId);
        await vaultSet(req.models, SECRETO_SECRET_ID, secretId);
        // Sin esto, el token viejo sigue sirviendo hasta una hora y nadie se entera de que
        // las credenciales nuevas están mal. Y los catálogos cacheados son de la empresa
        // ANTERIOR: dejarlos sería mapear contra el padrón de otra.
        olvidarToken();
        olvidarCatalogos();
        return await responseManager(200, await diag.estado(req.models), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * DELETE /xubio/credenciales — desconecta la integración.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const borrarCredenciales = async (req, res) => {
    try {
        await vaultDelete(req.models, SECRETO_CLIENT_ID).catch(() => null);
        await vaultDelete(req.models, SECRETO_SECRET_ID).catch(() => null);
        olvidarToken();
        olvidarCatalogos();
        return await responseManager(200, { desconectado: true }, req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/catalogos — conteo de cada catálogo de Xubio.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const catalogos = async (req, res) => {
    try {
        return await responseManager(200, await diag.resumenCatalogos(req.models), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/catalogos/:nombre — el contenido de un catálogo.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const catalogo = async (req, res) => {
    try {
        const { nombre } = matchedData(req);
        return await responseManager(200, await traerCatalogo(req.models, nombre), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/conciliacion/clientes — nuestros clientes contra los de Xubio.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const conciliacionClientes = async (req, res) => {
    try {
        return await responseManager(200, await conciliarClientes(req.models), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/conciliacion/servicios — nuestros servicios contra los productos de Xubio.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const conciliacionServicios = async (req, res) => {
    try {
        return await responseManager(200, await conciliarServicios(req.models), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/preparacion — qué falta para poder emitir una factura.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const preparacion = async (req, res) => {
    try {
        return await responseManager(200, await diag.preparacion(req.models), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/mapeo — el estado completo: lo nuestro, los catálogos de Xubio y qué está apareado.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const mapeo = async (req, res) => {
    try {
        return await responseManager(200, await estadoMapeo(req.models), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/config — la configuración global (lo igual para todos los comprobantes).
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const config = async (req, res) => {
    try {
        return await responseManager(200, await obtenerConfig(req.models), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * PUT /xubio/config — guarda la configuración global.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const guardarConfiguracion = async (req, res) => {
    try {
        const data = matchedData(req);
        return await responseManager(200, await guardarConfig(req.models, data), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * Qué columna escribe cada mapeo. Lista cerrada: el tipo viene de la URL, así que sin esto
 * quien llama elegiría qué modelo y qué columnas se tocan.
 */
const MAPEOS = {
    clientes: { modelo: 'Cliente', campos: ['xubioClienteId'] },
    servicios: { modelo: 'Servicio', campos: ['xubioProductoId'] },
    areas: { modelo: 'Area', campos: ['xubioCentroCostoId'] },
    formas: { modelo: 'FormaFacturacion', campos: ['xubioPuntoVentaId', 'xubioCondicionDePago', 'facturaConIva'] }
};

/**
 * PUT /xubio/mapeo/:tipo — aplica un mapeo en lote, en una transacción.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const guardarMapeo = async (req, res) => {
    try {
        const { tipo, filas } = matchedData(req);
        const def = MAPEOS[tipo];
        if (!def) return await responseManager(400, `Tipo de mapeo inválido: ${tipo}`, req, res, false);
        const r = await aplicarMapeo(req.models, def.modelo, filas, def.campos);
        if (req.io) req.io.to('app').emit('xubio:mapeo', { tipo, ...r });
        return await responseManager(200, r, req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

export { MAPEOS };

/**
 * POST /xubio/validar-emision — ¿se puede facturar este lote?
 *
 * Es POST y no GET porque los ids van en el body y pueden ser muchos. No escribe nada: es la
 * consulta que la emisión va a hacer antes de mandar, expuesta para poder mirarla antes.
 *
 * Con `profundo: true` resuelve además el PRODUCTO de cada línea contra el catálogo de Xubio
 * —que no es un mapeo sino una deducción por servicio + monto en USD— y por eso esa variante
 * sí necesita credenciales. La emisión lo usa siempre; la pantalla de mapeo, no.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const validarEmisionCtrl = async (req, res) => {
    try {
        const { abonoIds, profundo } = matchedData(req);
        const data = await validarEmision(req.models, abonoIds ?? null, { profundo: !!profundo });
        return await responseManager(200, data, req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * POST /xubio/preview-emision — FASE 2: qué se le mandaría a Xubio, sin mandarlo.
 *
 * Pasa PRIMERO por `exigirMapeoCompleto`, que lanza 409. No es redundante con la pantalla de
 * mapeo: una vista previa de un comprobante que no se puede emitir invita a revisar números
 * que nunca van a salir, y peor, a creer que están bien.
 *
 * Devuelve el payload COMPLETO campo por campo, no un resumen: el objetivo es que una persona
 * pueda compararlo contra una factura real antes de que salga un número. Xubio no tiene
 * ambiente de pruebas y un comprobante mal emitido se arregla con nota de crédito.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const previewEmision = async (req, res) => {
    try {
        const { abonoIds, anio, mes, fecha } = matchedData(req);
        await exigirMapeoCompleto(req.models, abonoIds);
        const data = await armarComprobantes(req.models, { abonoIds, anio, mes, fecha: fecha ?? null });
        return await responseManager(200, data, req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * POST /xubio/emitir — FASE 3: EMITE EN XUBIO DE VERDAD.
 *
 * ⚠️ Irreversible. Un comprobante emitido no se edita ni se borra: se corrige con una nota de
 * crédito, y para entonces el número fiscal ya salió. Por eso esta ruta pide una capability
 * PROPIA (`xubio:emitir`) y por eso la vista previa existe.
 *
 * El `operationId` es una etiqueta de la corrida, no la protección contra duplicados: ésa es
 * el índice UNIQUE sobre `externalId`, que corta ANTES de llegar a Xubio. Ver
 * `emision.service.js`.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const emitirCtrl = async (req, res) => {
    try {
        const { abonoIds, anio, mes, fecha, operationId } = matchedData(req);
        const data = await emision.emitir(req.models, {
            abonoIds, anio, mes, fecha: fecha ?? null,
            userId: req.user?.id ?? null,
            operationId: operationId ?? null
        });
        if (req.io) {
            req.io.to('app').emit('xubio:emision', {
                periodo: data.periodo, resumen: data.resumen, userId: req.user?.id ?? null
            });
        }
        return await responseManager(200, data, req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/emisiones — historial de comprobantes emitidos (sin los JSON pesados).
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const emisiones = async (req, res) => {
    try {
        return await responseManager(200, await emision.listarEmisiones(req.models, matchedData(req)), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * GET /xubio/emisiones/:id — el detalle, con el payload que se mandó y lo que contestó Xubio.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const emisionDetalle = async (req, res) => {
    try {
        const { id } = matchedData(req);
        return await responseManager(200, await emision.verEmision(req.models, id), req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};

/**
 * PATCH /xubio/emisiones/:id/resolver — destraba a mano una emisión que quedó en duda.
 *
 * La decisión la toma una PERSONA mirando Xubio: el sistema no puede saber si el comprobante
 * se creó cuando se cortó la conexión en el medio, y adivinar es cómo se emite dos veces la
 * misma factura.
 * @param {import('express').Request} req - Request.
 * @param {import('express').Response} res - Response.
 * @returns {Promise<void>}
 */
export const resolverEmision = async (req, res) => {
    try {
        const { id, ...data } = matchedData(req);
        const r = await emision.resolverPendiente(req.models, id, data, req.user?.id ?? null);
        return await responseManager(200, r, req, res, false);
    } catch (e) { return bizCatch(e, req, res); }
};
