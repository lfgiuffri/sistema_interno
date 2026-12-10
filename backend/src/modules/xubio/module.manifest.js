/**
 * Manifest del módulo `xubio` — integración con el ERP Xubio.
 *
 * FASE 1: mapeo. FASE 2: arma el comprobante y lo deja ver. **FASE 3: lo emite.**
 *
 * ⚠️ Desde la fase 3 este módulo ESCRIBE en la empresa real de Xubio, que no tiene ambiente de
 * pruebas. La escritura está encerrada en `api.service.escribir()` —solo POST y solo contra una
 * lista blanca de paths— y detrás de la capability `xubio:emitir`, que no se otorga sola.
 *
 * El objetivo final es emitir la facturación mensual de abonos: una factura por
 * cliente + forma de facturación, con una línea por **abono** (verificado contra una factura
 * real). El agrupamiento N→1 no es un problema de mapeo —la API de Xubio NO tiene el concepto
 * de abono, eso vive solo en su interfaz— sino de emisión: se agrupa al facturar.
 *
 * Las credenciales viven cifradas en el vault del kernel; `XubioConfig` guarda lo global.
 */

import router from './routes/xubio.routes.js';

/** @type {object} */
export default {
    key: 'xubio',
    name: 'Xubio (ERP)',
    version: '0.4.0',
    description: 'Integración con el ERP Xubio: mapeo, vista previa y emisión de la facturación mensual de abonos.',
    basePath: '/xubio',
    models: ['XubioConfig', 'XubioComprobante'],
    capabilities: ['xubio:read', 'xubio:config', 'xubio:emitir'],
    // `abonos` entra por dos imports diferidos: `precioEnPesos` (armado) y `aplicarFacturacion`
    // (emisión — emitir en Xubio también registra la facturación interna).
    dependsOn: ['clientes', 'servicios', 'areas', 'formas-facturacion', 'abonos'],
    router
};
