/**
 * Rutas del módulo `xubio` — integración con el ERP.
 *
 * TRES capabilities, porque son tres decisiones distintas y nadie debería tener las tres por
 * accidente:
 *  - `xubio:read` — mirar el estado, los catálogos, la conciliación y la vista previa. Es el
 *    trabajo de quien prepara el mapeo.
 *  - `xubio:config` — cargar o borrar las credenciales y escribir el mapeo. Quien carga las
 *    credenciales elige CONTRA QUÉ EMPRESA de Xubio trabaja todo el sistema.
 *  - `xubio:emitir` — apretar el botón que crea comprobantes fiscales en el ERP real. Es
 *    IRREVERSIBLE: no se edita ni se borra, se corrige con una nota de crédito y para
 *    entonces el número ya salió. Mismo criterio que separa `servidores:deploy-config` de
 *    `servidores:deploy-ejecutar`: configurar y disparar no son la misma responsabilidad.
 *
 * ⚠️ `xubio:emitir` NO se otorga sola. Al desplegar solo la tiene el rol Administrador (por
 * el comodín `*`) y hay que repartirla a mano desde Roles — igual que pasó con
 * `tareas:analisis`. Es deliberado: el objetivo era poder restringirla.
 */

import { Router } from 'express';
import { requireCapability } from '../../../kernel/index.js';
import * as controller from '../controllers/xubio.controller.js';
import {
    validateCatalogo, validateConfig, validateCredenciales, validateMapeo, validateValidarEmision,
    validateEmisiones, validateEmisionId, validateResolverEmision
} from '../validators/xubio.validator.js';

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

// ─── Mapeo (fase 1) ─────────────────────────────────────────────────────────
// Escribir el mapeo pide `xubio:config`, la misma que las credenciales: las dos son
// «configurar la integración». No se creó una capability nueva a propósito — una capability
// nueva nace sin que NADIE la tenga, y ya pasó con `tareas:analisis`.
router.get('/mapeo', requireCapability('xubio:read'), controller.mapeo);
router.put('/mapeo/:tipo', requireCapability('xubio:config'), validateMapeo, controller.guardarMapeo);
router.get('/config', requireCapability('xubio:read'), controller.config);
router.put('/config', requireCapability('xubio:config'), validateConfig, controller.guardarConfiguracion);

// EL PORTÓN: si falta mapear algo bloqueante, no se factura. Pide `xubio:read` porque es una
// consulta —no escribe nada—, y la emisión de la Fase 3 va a llamar a la MISMA función del
// service, no a este endpoint: una validación que el camino de escritura puede saltearse no
// es un portón.
router.post('/validar-emision', requireCapability('xubio:read'), validateValidarEmision, controller.validarEmisionCtrl);
// ─── Emisión ────────────────────────────────────────────────────────────────
// ⚠️ **Acá NO hay un endpoint para emitir, y es a propósito.** Emitir se dispara desde
// `POST /abonos/facturar`: facturar y emitir son UNA operación. Un segundo camino a la
// escritura sería exactamente la separación que se vino a sacar —dos lugares desde donde
// mandar una factura, cada uno con sus propias reglas— y el día que una se olvide de registrar
// la facturación interna, nadie se entera hasta que el parte del mes no cierre.
//
// Lo que sí vive acá es el historial, que es de lectura, y la salida de emergencia para una
// emisión que quedó en duda.
// El historial se lee con `xubio:read`: mirar qué se emitió es parte de preparar el mes
// siguiente, y esconderlo detrás de la capability de emitir dejaría ciego justo a quien
// revisa. Resolver una emisión trabada, en cambio, decide el desenlace de un acto fiscal:
// eso es emitir.
router.get('/emisiones', requireCapability('xubio:read'), validateEmisiones, controller.emisiones);
router.get('/emisiones/:id', requireCapability('xubio:read'), validateEmisionId, controller.emisionDetalle);
router.patch('/emisiones/:id/resolver', requireCapability('xubio:emitir'), validateResolverEmision, controller.resolverEmision);

export default router;
