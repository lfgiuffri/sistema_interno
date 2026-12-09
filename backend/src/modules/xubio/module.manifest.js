/**
 * Manifest del módulo `xubio` — integración con el ERP Xubio.
 *
 * FASE 0 (2026-12-04): conexión y lectura. Trae los catálogos de Xubio y los concilia contra
 * nuestros clientes y servicios, para poder armar el mapeo. **No escribe nada en Xubio.**
 *
 * El objetivo final es emitir la facturación mensual de abonos: una factura por
 * cliente + forma de facturación, con una línea por servicio. El agrupamiento N→1 no es un
 * problema de mapeo —la API de Xubio NO tiene el concepto de abono, eso vive solo en su
 * interfaz— sino de emisión: se agrupa al facturar, que es lo que el módulo `abonos` ya hace.
 *
 * Sin modelos propios todavía: las credenciales viven cifradas en el vault del kernel.
 */

import router from './routes/xubio.routes.js';

/** @type {object} */
export default {
    key: 'xubio',
    name: 'Xubio (ERP)',
    version: '0.1.0',
    description: 'Integración con el ERP Xubio. Fase 0: conexión, catálogos y conciliación (solo lectura).',
    basePath: '/xubio',
    models: [],
    capabilities: ['xubio:read', 'xubio:config'],
    dependsOn: ['clientes', 'servicios'],
    router
};
