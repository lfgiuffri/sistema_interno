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
import { validarEmision } from './validacion.service.js';

/**
 * Campos que el swagger de Xubio marca OBLIGATORIOS pero no documenta.
 *
 * No se puede deducir qué valor espera: hay que resolverlos contra la API antes de la primera
 * emisión real, y Xubio NO tiene ambiente de pruebas. Se listan para que aparezcan en la
 * pantalla en vez de descubrirse el día de la primera factura.
 */
export const CAMPOS_A_PROBAR = [
    { campo: 'numeroDocumento', duda: '¿lo asigna Xubio o hay que darlo?' },
    { campo: 'cantComprobantesEmitidos', duda: 'sin documentar' },
    { campo: 'mailEstado', duda: 'sin documentar' }
];

/**
 * Estado de la conexión con Xubio.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<object>} Diagnóstico.
 */
export const estado = async (models) => {
    const secretos = await vaultList(models).catch(() => []);
    const tieneCredenciales = secretos.includes(SECRETO_CLIENT_ID) && secretos.includes(SECRETO_SECRET_ID);

    // ⚠️ El modo tiene que decir la verdad: desde la fase 3 el módulo ESCRIBE (emite
    // comprobantes). Que la pantalla siguiera diciendo «solo lectura» sería la clase de dato
    // tranquilizador que hace que alguien apriete un botón sin leerlo.
    const base = {
        api: baseApi(),
        credencialesCargadas: tieneCredenciales,
        modo: 'lectura + emisión de comprobantes (xubio:emitir)'
    };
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
    // La preparación y el portón de la emisión son LA MISMA función. Si fueran dos, la
    // pantalla podría decir «listo» mientras la emisión rechaza — y la primera vez que eso
    // pase nadie va a saber a cuál creerle.
    const validacion = await validarEmision(models, null);

    let sugerencias = null;
    let avisoSugerencias = null;
    try {
        const [clientes, servicios] = await Promise.all([conciliarClientes(models), conciliarServicios(models)]);
        sugerencias = { clientes: clientes.resumen, servicios: servicios.resumen };
    } catch (e) {
        avisoSugerencias = `No se pudieron calcular las sugerencias por nombre: ${e.message}`;
    }

    return {
        ...validacion,
        // Alias histórico: la pantalla lo lee así desde la fase 0.
        listoParaEmitir: validacion.puedeEmitir,
        faltan: validacion.bloqueantes.map(b => b.pieza),
        sugerencias,
        ...(avisoSugerencias ? { avisoSugerencias } : {}),
        camposAProbar: CAMPOS_A_PROBAR,
        nota: 'Si falta mapear algo BLOQUEANTE no se puede facturar: un comprobante con un dato '
            + 'mal no se corrige editándolo, hay que hacer una nota de crédito. Las ADVERTENCIAS '
            + 'son campos que el swagger de Xubio pide pero que no está verificado que su API '
            + 'exija — se resuelve con una factura de prueba, no discutiendo el swagger.'
    };
};
