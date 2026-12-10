import { body, param, query } from 'express-validator';
import { validator } from '../../../kernel/index.js';

export const validateList = [
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 200 }),
    query('search').optional().isString().trim(),
    query('clienteId').optional().isInt({ min: 1 }),
    query('servicioId').optional().isString(),
    query('formaFacturacionId').optional().isInt({ min: 1 }),
    query('moneda').optional().isIn(['ARS', 'USD', '']),
    query('periodoMeses').optional().isInt({ min: 1 }),
    query('activo').optional().isIn(['true', 'false', '']),
    query('estado').optional().isIn(['vencido', 'proximo', 'aldia', '']),
    validator
];

export const validateId = [
    param('id').isInt({ min: 1 }),
    validator
];

export const validateCreate = [
    body('clienteId').isInt({ min: 1 }).withMessage('Seleccioná un cliente'),
    body('servicioId').isInt({ min: 1 }).withMessage('Seleccioná un servicio'),
    body('descripcion').optional({ nullable: true, checkFalsy: true }).isString().trim().isLength({ max: 255 }),
    body('moneda').isIn(['ARS', 'USD']).withMessage('Moneda inválida'),
    body('precio').isFloat({ min: 0 }).withMessage('El precio debe ser un número válido'),
    body('fechaInicio').isDate().withMessage('La fecha de inicio es obligatoria'),
    body('periodoMeses').isInt({ min: 1 }).withMessage('El período de actualización debe ser mayor a 0 meses'),
    body('fechaUltimaActualizacion').optional({ nullable: true, checkFalsy: true }).isDate(),
    body('formaFacturacionId').optional({ nullable: true }).isInt({ min: 0 }),
    body('observaciones').optional({ nullable: true, checkFalsy: true }).isString().trim(),
    // Override del producto de Xubio para este abono. Lo normal es dejarlo vacío: el producto
    // se deduce del servicio + el monto en USD. Va con `values: 'undefined'` y no con
    // `nullable: true` porque mandar null es DESFIJARLO, y `optional({nullable:true})` saltea
    // la validación y pierde el null en `matchedData` — el campo nunca llegaría y el endpoint
    // devolvería 200 sin hacer nada (la misma trampa que ya mordió en el mapeo de Xubio).
    body('xubioProductoId').optional({ values: 'undefined' })
        .custom(v => v === null || (Number.isInteger(Number(v)) && Number(v) > 0))
        .withMessage('El producto de Xubio debe ser un id válido o null')
        .customSanitizer(v => (v === null ? null : Number(v))),
    body('activo').optional().isBoolean(),
    validator
];

/**
 * ¿Esta regla de express-validator aplica a ese campo del body?
 *
 * Se usa para derivar la edición del alta sin duplicar la lista de campos: filtrar por
 * POSICIÓN en el arreglo se rompe en silencio en cuanto alguien agrega un campo en el medio.
 * @param {object} regla - Cadena de express-validator.
 * @param {string} campo - Nombre del campo.
 * @returns {boolean} true si la regla es de ese campo.
 */
const esReglaDe = (regla, campo) => regla?.builder?.fields?.includes(campo)
    || regla?.fields?.includes(campo);

/**
 * Edición de un abono: los MISMOS campos que el alta MENOS el precio.
 *
 * El precio se cambia por `/abonos/actualizar`, que escribe en `abono_actualizaciones` —la
 * bitácora con la que se audita cuánto se le cobra a cada cliente— y registra la cotización
 * del día. Dejarlo acá lo convertía en un camino paralelo que cambiaba el monto SIN dejar
 * rastro: el formulario de la pantalla reenvía el precio sin tocarlo, así que nadie lo veía,
 * pero cualquier otro cliente de la API (el MCP, un script) podía pisarlo en silencio.
 *
 * El corte vive acá y no solo en el service porque `matchedData` es la lista blanca real: lo
 * que no está declarado no llega al controller. `updateAbono` igual lo descarta por las
 * dudas, para que su contrato se sostenga solo.
 */
export const validateUpdate = [
    param('id').isInt({ min: 1 }),
    ...validateCreate.filter(regla => regla !== validator && !esReglaDe(regla, 'precio')),
    validator
];

/** ids[] + operationId comunes de los flujos preview/aplicar. */
const idsRule = body('ids').isArray({ min: 1 }).withMessage('No seleccionaste ningún abono');
const idsEach = body('ids.*').isInt({ min: 1 });
const operationIdRule = body('operationId').isString().trim().isLength({ min: 8, max: 64 })
    .withMessage('Falta el identificador de operación');

export const validateActualizarPreview = [
    idsRule, idsEach,
    body('porcentaje').optional({ nullable: true }).isString().trim(),
    body('cotizacion').optional({ nullable: true }).isString().trim(),
    body('precioUsd').optional({ nullable: true }).isString().trim(),
    body('overrides').optional({ nullable: true }).isObject(),
    validator
];

export const validateActualizarAplicar = [
    ...validateActualizarPreview.slice(0, -1),
    operationIdRule,
    validator
];

export const validateFacturarPreview = [
    idsRule, idsEach,
    body('anio').isInt({ min: 2000, max: 2100 }).withMessage('Año inválido'),
    body('mes').isInt({ min: 1, max: 12 }).withMessage('Mes inválido'),
    validator
];

/**
 * Facturar. Desde la unificación con Xubio esto también EMITE, así que lleva un escape
 * explícito.
 *
 * ⚠️ **`emitirEnXubio: false` no es una opción de uso corriente y la pantalla NUNCA lo manda.**
 * Existe por dos motivos concretos:
 *  - la suite e2e factura abonos de prueba, y sin esto cada corrida intentaría crear facturas
 *    REALES en el ERP (hoy las frena el portón porque los clientes de prueba no están mapeados,
 *    pero depender de eso es suerte, no diseño);
 *  - una instalación que no use el ERP tiene que poder facturar igual.
 *
 * Lo que NO es: la forma de «facturar igual aunque Xubio falle». Esa decisión ya se tomó al
 * revés —si no se puede emitir, no se factura— y por eso el modal no ofrece el control. Una
 * facturación sin comprobante se ve en el listado de Facturaciones con un guion en la columna
 * Xubio, así que tampoco queda escondida.
 */
export const validateFacturarAplicar = [
    ...validateFacturarPreview.slice(0, -1),
    operationIdRule,
    body('emitirEnXubio').optional().isBoolean().toBoolean(),
    validator
];

export const validateFacturacionesList = [
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 200 }),
    query('anio').optional().isInt({ min: 2000, max: 2100 }),
    query('mes').optional().isInt({ min: 1, max: 12 }),
    query('clienteId').optional().isInt({ min: 1 }),
    query('abonoId').optional().isInt({ min: 1 }),
    query('incluirAnuladas').optional().isIn(['true', 'false', '']),
    validator
];

export const validateAnular = [
    param('id').isInt({ min: 1 }),
    body('motivo').isString().trim().notEmpty().withMessage('El motivo de la anulación es obligatorio').isLength({ max: 255 }),
    validator
];
