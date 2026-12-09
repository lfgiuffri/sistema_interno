/**
 * Controller del módulo `xubio` (thin): input validado → service → responseManager.
 *
 * FASE 0: solo lectura. No hay ningún endpoint que escriba en Xubio.
 */

import { matchedData } from 'express-validator';
import { responseManager, vaultDelete, vaultSet } from '../../../kernel/index.js';
import { olvidarToken, SECRETO_CLIENT_ID, SECRETO_SECRET_ID } from '../services/api.service.js';
import { conciliarClientes, conciliarServicios, traerCatalogo } from '../services/catalogos.service.js';
import * as diag from '../services/diagnostico.service.js';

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
        // las credenciales nuevas están mal.
        olvidarToken();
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
