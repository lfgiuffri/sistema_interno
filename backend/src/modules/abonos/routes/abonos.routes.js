import { Router } from 'express';
import { requireCapability } from '../../../kernel/index.js';
import * as controller from '../controllers/abonos.controller.js';
import {
    validateList, validateId, validateCreate, validateUpdate,
    validateActualizarPreview, validateActualizarAplicar, validateTarifa, validateTarifaCalculo,
    validateFacturarPreview, validateFacturarAplicar,
    validateFacturacionesList, validateAnular,
} from '../validators/abonos.validator.js';

const router = Router();

// ── Facturaciones (histórico + anulación) — ANTES de /:id para no colisionar ──
router.get('/facturaciones', requireCapability('facturaciones:read'), validateFacturacionesList, controller.facturaciones);
router.post('/facturaciones/:id/anular', requireCapability('facturaciones:anular'), validateAnular, controller.anular);

// ── Flujos de dos pasos ──
router.post('/actualizar/preview', requireCapability('abonos:actualizar-precio'), validateActualizarPreview, controller.actualizarPreview);
router.post('/actualizar', requireCapability('abonos:actualizar-precio'), validateActualizarAplicar, controller.actualizarAplicar);
router.post('/facturar/preview', requireCapability('abonos:facturar'), validateFacturarPreview, controller.facturarPreview);
router.post('/facturar', requireCapability('abonos:facturar'), validateFacturarAplicar, controller.facturarAplicar);

// Calculadora de tarifas: pura, sin abono, para que el alta muestre el precio mientras se
// carga la tabla. Va ANTES de /:id para no caer en el CRUD.
router.post('/tarifa/calcular', requireCapability('abonos:read'), validateTarifaCalculo, controller.tarifaCalcular);

// ── Resumen del listado ──
router.get('/resumen', requireCapability('abonos:read'), validateList, controller.resumen);

// ── CRUD ──
router.get('/', requireCapability('abonos:read'), validateList, controller.list);
router.get('/:id', requireCapability('abonos:read'), validateId, controller.getById);
router.get('/:id/actualizaciones', requireCapability('abonos:read'), validateId, controller.actualizaciones);
// Redefinir la tarifa mueve el monto, así que pide la MISMA capability que «Actualizar
// precio» y no `abonos:update`: quien puede editar la ficha de un abono no necesariamente
// puede cambiar lo que se le cobra al cliente.
router.post('/:id/tarifa/preview', requireCapability('abonos:actualizar-precio'), validateTarifa, controller.tarifaPreview);
router.put('/:id/tarifa', requireCapability('abonos:actualizar-precio'), validateTarifa, controller.tarifaAplicar);
router.post('/', requireCapability('abonos:create'), validateCreate, controller.create);
router.put('/:id', requireCapability('abonos:update'), validateUpdate, controller.update);
router.patch('/:id/active', requireCapability('abonos:toggle'), validateId, controller.toggle);
router.delete('/:id', requireCapability('abonos:delete'), validateId, controller.remove);

export default router;
