/**
 * Módulo `xubio` — Diagnóstico de la conexión y de lo que falta para poder facturar.
 *
 * Contesta dos preguntas distintas que conviene no mezclar:
 *  1. ¿La conexión funciona? (credenciales, token, contra qué empresa estamos pegando)
 *  2. ¿Qué falta para emitir una factura? Que la conexión ande no significa que se pueda
 *     facturar: Xubio exige 25 campos obligatorios en el comprobante y 10 por línea, y la
 *     mayoría son referencias a catálogos que todavía no están mapeados.
 *
 * La segunda es la que importa en esta fase, y es la que evita la sorpresa de descubrir en la
 * primera emisión real que falta un punto de venta.
 */

import { vaultList } from '../../../kernel/index.js';
import { baseApi, llamar, obtenerToken, SECRETO_CLIENT_ID, SECRETO_SECRET_ID } from './api.service.js';
import { CATALOGOS, conciliarClientes, conciliarServicios, traerCatalogo } from './catalogos.service.js';

/**
 * Qué datos obligatorios del comprobante todavía no tienen de dónde salir.
 *
 * Es una lista EXPLÍCITA y escrita a mano contra el swagger, no derivada: el día que Xubio
 * agregue un campo obligatorio, esto no se va a enterar solo. Pero una lista que dice la
 * verdad hoy vale más que una derivación que nadie revisa.
 */
export const PENDIENTES_PARA_FACTURAR = [
    { campo: 'puntoVenta', donde: 'comprobante', viveEn: 'forma de facturación', estado: 'sin mapear' },
    { campo: 'condicionDePago', donde: 'comprobante', viveEn: 'forma de facturación', estado: 'sin mapear' },
    { campo: 'centroDeCosto', donde: 'cada línea', viveEn: 'servicio o área (a definir)', estado: 'sin mapear' },
    { campo: 'cliente', donde: 'comprobante', viveEn: 'mapeo cliente → Xubio', estado: 'sin mapear' },
    { campo: 'producto', donde: 'cada línea', viveEn: 'mapeo servicio → producto de Xubio', estado: 'sin mapear' },
    { campo: 'listaDePrecio', donde: 'comprobante', viveEn: 'configuración global', estado: 'sin mapear' },
    { campo: 'vendedor', donde: 'comprobante', viveEn: 'configuración global', estado: 'sin mapear' },
    { campo: 'deposito', donde: 'comprobante', viveEn: 'configuración global', estado: 'sin mapear' },
    { campo: 'provincia', donde: 'comprobante', viveEn: 'configuración global o del cliente', estado: 'sin mapear' },
    { campo: 'iva', donde: 'cada línea', viveEn: 'tasa del producto en Xubio', estado: 'sin mapear' },
    // Estos tres el swagger los marca obligatorios pero no los documenta. No se puede
    // deducir qué valor espera: hay que probarlo contra la API antes de la primera emisión.
    { campo: 'numeroDocumento', donde: 'comprobante', viveEn: '¿lo asigna Xubio?', estado: 'a probar' },
    { campo: 'cantComprobantesEmitidos', donde: 'comprobante', viveEn: 'sin documentar', estado: 'a probar' },
    { campo: 'mailEstado', donde: 'comprobante', viveEn: 'sin documentar', estado: 'a probar' }
];

/**
 * Estado de la conexión con Xubio.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object>} Diagnóstico.
 */
export const estado = async (models) => {
    const secretos = await vaultList(models).catch(() => []);
    const tieneCredenciales = secretos.includes(SECRETO_CLIENT_ID) && secretos.includes(SECRETO_SECRET_ID);

    const base = { api: baseApi(), credencialesCargadas: tieneCredenciales, modo: 'solo lectura (fase 0)' };
    if (!tieneCredenciales) {
        return { ...base, conectado: false, motivo: 'Faltan las credenciales. Se generan en Xubio, en «API de Xubio».' };
    }

    try {
        await obtenerToken(models, true);
    } catch (e) {
        return { ...base, conectado: false, motivo: e.message };
    }

    // `/miempresa` confirma CONTRA QUÉ EMPRESA está pegando el token. Es el dato que importa:
    // la doc avisa que los cambios impactan la empresa del token, así que antes de escribir
    // nada hay que poder leer en pantalla a quién le estaríamos facturando.
    let empresa = null;
    let aviso = null;
    try {
        empresa = await llamar(models, { path: '/miempresa' });
    } catch (e) {
        aviso = `El token se obtuvo pero /miempresa falló: ${e.message}`;
    }

    return { ...base, conectado: true, empresa, aviso };
};

/**
 * Conteo de cada catálogo: la foto de con qué datos se va a trabajar.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object[]>} Un renglón por catálogo.
 */
export const resumenCatalogos = async (models) => {
    const salida = [];
    // En serie y no en paralelo: Xubio no documenta su rate limit, y doce pedidos simultáneos
    // es justo la forma de descubrirlo de la peor manera.
    for (const nombre of Object.keys(CATALOGOS)) {
        try {
            const c = await traerCatalogo(models, nombre);
            salida.push({ catalogo: nombre, etiqueta: c.etiqueta, total: c.total });
        } catch (e) {
            salida.push({ catalogo: nombre, etiqueta: CATALOGOS[nombre].etiqueta, error: e.message });
        }
    }
    return salida;
};

/**
 * Qué tan lejos estamos de poder emitir: conciliación + campos sin resolver.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object>} Informe de preparación.
 */
export const preparacion = async (models) => {
    const [clientes, servicios] = await Promise.all([
        conciliarClientes(models),
        conciliarServicios(models)
    ]);
    return {
        clientes: clientes.resumen,
        servicios: servicios.resumen,
        camposPendientes: PENDIENTES_PARA_FACTURAR,
        nota: 'Fase 0: solo lectura. Ningún dato se escribe en Xubio. Los campos "a probar" son '
            + 'obligatorios según el swagger pero no están documentados: hay que resolverlos contra '
            + 'la API antes de la primera emisión real, y Xubio NO tiene ambiente de pruebas.'
    };
};
