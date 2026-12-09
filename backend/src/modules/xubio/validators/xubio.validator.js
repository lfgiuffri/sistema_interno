/**
 * Validators del módulo `xubio`.
 */

import { body, param } from 'express-validator';
import { validator } from '../../../middlewares/validator.js';
import { CATALOGOS } from '../services/catalogos.service.js';

/** Credenciales de la App Cliente de Xubio. */
export const validateCredenciales = [
    body('clientId').isString().trim().notEmpty().withMessage('Falta el Client ID').isLength({ max: 255 }),
    body('secretId').isString().trim().notEmpty().withMessage('Falta el Secret ID').isLength({ max: 255 }),
    validator
];

/** Nombre de catálogo: lista blanca contra CATALOGOS. */
export const validateCatalogo = [
    // Una lista cerrada y no un string libre: sin esto el `path` lo elegiría quien llama y
    // el endpoint se convertiría en un proxy abierto a cualquier recurso de Xubio.
    param('nombre').isIn(Object.keys(CATALOGOS)).withMessage(`Catálogo inválido. Opciones: ${Object.keys(CATALOGOS).join(', ')}`),
    validator
];
