/**
 * Validators del módulo `xubio`.
 */

import { body, param, query } from 'express-validator';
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

/**
 * ¿Es un id de un catálogo de Xubio?
 *
 * ⚠️ **Entero distinto de CERO, no «≥ 1»**: Xubio usa ids NEGATIVOS para sus registros de
 * sistema, y no es un caso de borde — el único depósito que tiene la empresa es el «Depósito
 * Universal», que es el **-2**. Con el mínimo en 1, el único valor válido del campo era
 * inválido y no se podía guardar la configuración (lo mismo vale para la moneda «Pesos
 * Argentinos», que también es -2).
 *
 * El 0 sí se rechaza, y por un motivo concreto: es el valor que queda cuando no se pudo
 * resolver la clave de id de una fila (cada recurso de Xubio usa una clave distinta y sin
 * patrón). O sea que un 0 no es un id, es un parseo fallido.
 * @param {any} v - Valor a revisar.
 * @returns {boolean} true si sirve como id.
 */
const esIdXubio = (v) => Number.isInteger(Number(v)) && Number(v) !== 0;

/**
 * Id de un catálogo de Xubio, o `null` para VACIARLO.
 *
 * ⚠️ No se puede usar `optional({ nullable: true })`: eso saltea la validación cuando el valor
 * es null, y un campo sin resultado de validación NO entra en `matchedData` — así que el null
 * se perdía y vaciar un campo devolvía 200 sin cambiar nada. Un endpoint que dice que sí y no
 * hace nada es peor que uno que falla.
 *
 * Con `values: 'undefined'` solo se saltea cuando el campo NO vino; un null presente pasa por
 * el `custom`, que lo acepta, y por lo tanto queda en la lista blanca.
 * @param {string} campo - Nombre del campo.
 * @returns {import('express-validator').ValidationChain} La cadena.
 */
const idXubioONull = (campo) => body(campo)
    .optional({ values: 'undefined' })
    .custom(v => v === null || v === '' || esIdXubio(v))
    .withMessage(`${campo} tiene que ser un id de Xubio o null para vaciarlo`)
    .customSanitizer(v => (v === null || v === '' ? null : Number(v)));

/** Configuración global: todo opcional y vaciable — se completa de a poco. */
export const validateConfig = [
    idXubioONull('listaPrecioId'),
    idXubioONull('vendedorId'),
    idXubioONull('depositoId'),
    body('tipoComprobante').optional().isInt({ min: 1, max: 6 }).toInt(),
    validator
];

/**
 * Mapeo en lote. `filas` es `[{ id, <campo>: <idDeXubio|null> }]`.
 *
 * Los ids de Xubio se aceptan NULL a propósito: desmapear es una operación legítima (el
 * producto se borró allá, se apareó mal). `isInt` sin `nullable` lo rechazaría y la única
 * salida sería editar la base a mano.
 */
export const validateMapeo = [
    param('tipo').isIn(['clientes', 'servicios', 'areas', 'formas'])
        .withMessage('Tipo de mapeo inválido: clientes, servicios, areas o formas'),
    body('filas').isArray({ min: 1, max: 500 }).withMessage('Hace falta la lista de filas'),
    body('filas.*.id').isInt({ min: 1 }).toInt(),
    // ⚠️ `esIdXubio` y no `isInt({ min: 1 })`: Xubio usa ids NEGATIVOS para sus registros de
    // sistema. Hoy ninguno de estos cuatro catálogos tiene uno, pero el de depósitos tampoco
    // parecía tenerlo hasta que se miró — y ahí el único valor posible era el -2.
    body('filas.*.xubioClienteId').optional({ nullable: true }).custom(esIdXubio)
        .withMessage('xubioClienteId tiene que ser un id de Xubio o null').toInt(),
    body('filas.*.xubioProductoId').optional({ nullable: true }).custom(esIdXubio)
        .withMessage('xubioProductoId tiene que ser un id de Xubio o null').toInt(),
    body('filas.*.xubioCentroCostoId').optional({ nullable: true }).custom(esIdXubio)
        .withMessage('xubioCentroCostoId tiene que ser un id de Xubio o null').toInt(),
    body('filas.*.xubioPuntoVentaId').optional({ nullable: true }).custom(esIdXubio)
        .withMessage('xubioPuntoVentaId tiene que ser un id de Xubio o null').toInt(),
    body('filas.*.xubioCondicionDePago').optional({ nullable: true }).isInt({ min: 1, max: 2 }).toInt(),
    // No es un id de Xubio sino una decisión nuestra, y NO admite null: una forma siempre
    // lleva IVA o no lo lleva. Dejarlo vaciable daría un tercer estado («no sé») que al
    // emitir habría que resolver adivinando, que es justo lo que esto evita.
    body('filas.*.facturaConIva').optional().isBoolean().toBoolean(),
    validator
];

/** Validación de emisión: una lista opcional de abonos (vacía = todos los activos). */
export const validateValidarEmision = [
    body('abonoIds').optional({ nullable: true }).isArray({ max: 1000 }),
    body('abonoIds.*').isInt({ min: 1 }).toInt(),
    // `profundo` resuelve además el producto de CADA línea contra el catálogo de Xubio, así
    // que necesita credenciales y una llamada a su API. Por eso se pide explícitamente y no
    // es el default: la pantalla de mapeo tiene que poder validar con Xubio caído.
    body('profundo').optional().isBoolean().toBoolean(),
    validator
];

/**
 * Vista previa de emisión: los abonos y el período.
 *
 * `abonoIds` es OBLIGATORIO acá, al revés que en `validar-emision`: armar los comprobantes de
 * «todo lo activo» sin que nadie lo haya pedido explícitamente es exactamente el descuido que
 * termina en una emisión masiva por accidente.
 */
export const validatePreviewEmision = [
    body('abonoIds').isArray({ min: 1, max: 1000 }).withMessage('Hace falta la lista de abonos'),
    body('abonoIds.*').isInt({ min: 1 }).toInt(),
    body('anio').isInt({ min: 2000, max: 2100 }).toInt(),
    body('mes').isInt({ min: 1, max: 12 }).toInt(),
    body('fecha').optional({ values: 'undefined' }).isDate().withMessage('fecha tiene que ser YYYY-MM-DD'),
    validator
];

/**
 * EMITIR. Mismos requisitos que la vista previa —el lote va explícito, nunca «todo lo
 * activo»— más la etiqueta opcional de la corrida.
 *
 * ⚠️ `operationId` NO es la protección contra duplicados y por eso es opcional: la protección
 * real es el índice UNIQUE sobre `xubio_comprobantes.externalId`, que corta antes de llegar a
 * Xubio aunque el cliente mande una etiqueta nueva en cada intento. Acá sirve para agrupar el
 * registro de una corrida.
 */
export const validateEmitir = [
    body('abonoIds').isArray({ min: 1, max: 1000 }).withMessage('Hace falta la lista de abonos'),
    body('abonoIds.*').isInt({ min: 1 }).toInt(),
    body('anio').isInt({ min: 2000, max: 2100 }).toInt(),
    body('mes').isInt({ min: 1, max: 12 }).toInt(),
    body('fecha').optional({ values: 'undefined' }).isDate().withMessage('fecha tiene que ser YYYY-MM-DD'),
    body('operationId').optional().isString().trim().isLength({ min: 8, max: 64 }),
    validator
];

/** Filtros del historial de emisiones. */
export const validateEmisiones = [
    query('anio').optional().isInt({ min: 2000, max: 2100 }).toInt(),
    query('mes').optional().isInt({ min: 1, max: 12 }).toInt(),
    query('estado').optional().isIn(['enviando', 'emitido', 'error']),
    query('clienteId').optional().isInt({ min: 1 }).toInt(),
    validator
];

/** Id de una emisión en la URL. */
export const validateEmisionId = [
    param('id').isInt({ min: 1 }).toInt(),
    validator
];

/**
 * Resolver a mano una emisión trabada.
 *
 * La nota es OBLIGATORIA: esto marca un acto fiscal como ocurrido (o como no ocurrido) sin
 * que el sistema lo haya verificado, y dentro de seis meses «¿por qué dice emitido si no hay
 * respuesta de Xubio?» tiene que tener una respuesta escrita.
 */
export const validateResolverEmision = [
    param('id').isInt({ min: 1 }).toInt(),
    body('estado').isIn(['emitido', 'error'])
        .withMessage('Decí qué pasó: `emitido` si el comprobante está en Xubio, `error` si no se creó'),
    body('nota').isString().trim().isLength({ min: 5, max: 255 })
        .withMessage('Escribí en qué te basaste para resolverlo (mínimo 5 caracteres)'),
    body('transaccionId').optional({ values: 'undefined' }).isString().trim().isLength({ max: 64 }),
    body('numeroDocumento').optional({ values: 'undefined' }).isString().trim().isLength({ max: 64 }),
    validator
];
