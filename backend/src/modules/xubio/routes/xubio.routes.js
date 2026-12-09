/**
 * Rutas del módulo `xubio` — integración con el ERP. FASE 0: SOLO LECTURA.
 *
 * Dos capabilities y no una, porque son dos decisiones distintas:
 *  - `xubio:read` — mirar el estado, los catálogos y la conciliación. Es trabajo de quien
 *    prepara el mapeo.
 *  - `xubio:config` — cargar o borrar las credenciales. Quien las carga elige CONTRA QUÉ
 *    EMPRESA de Xubio va a trabajar todo el sistema; cuando existan las emisiones, eso decide
 *    a quién se le factura. No es lo mismo que leer un listado.
 */

import { Router } from 'express';
import { requireCapability } from '../../../kernel/index.js';
import * as controller from '../controllers/xubio.controller.js';
import { validateCatalogo, validateCredenciales } from '../validators/xubio.validator.js';

const router = Router();

// ─── Conexión ───────────────────────────────────────────────────────────────
router.get('/estado', requireCapability('xubio:read'), controller.estado);
router.put('/credenciales', requireCapability('xubio:config'), validateCredenciales, controller.guardarCredenciales);
router.delete('/credenciales', requireCapability('xubio:config'), controller.borrarCredenciales);

// ─── Catálogos de Xubio ─────────────────────────────────────────────────────
router.get('/catalogos', requireCapability('xubio:read'), controller.catalogos);
router.get('/catalogos/:nombre', requireCapability('xubio:read'), validateCatalogo, controller.catalogo);

// ─── Conciliación con lo nuestro ────────────────────────────────────────────
router.get('/conciliacion/clientes', requireCapability('xubio:read'), controller.conciliacionClientes);
router.get('/conciliacion/servicios', requireCapability('xubio:read'), controller.conciliacionServicios);
router.get('/preparacion', requireCapability('xubio:read'), controller.preparacion);

export default router;
