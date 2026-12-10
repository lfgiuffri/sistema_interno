/**
 * Módulo `xubio` — el MODO DE NUMERACIÓN de un punto de venta, que decide **con qué endpoint**
 * se crea la factura.
 *
 * Esto no se dedujo del swagger: lo dijo Xubio al rechazar la primera emisión real, con un
 * HTTP 401 cuyo cuerpo decía «Este recurso sólo admite la creación de facturas con punto de
 * venta editable-sugerido». La guía de su centro de ayuda lo confirma:
 *
 * | Si el punto de venta numera… | la factura se crea con | el número |
 * |---|---|---|
 * | Automático | `POST /facturar` | lo pone Xubio — **no se manda** |
 * | Manual (editable sugerido) | `POST /comprobanteVentaBean` | lo manda el cliente de la API |
 *
 * O sea que mandar todo a `/comprobanteVentaBean` —que es lo que hacía la primera versión—
 * falla **justo en el punto de venta electrónico**, que es el que factura el 53 de las 53
 * facturas con CAE de la empresa.
 *
 * ⚠️ En la columna del número, «lo manda el cliente de la API» resultó ser **más fuerte de lo
 * que pasa en la práctica**: facturando por la interfaz con esos mismos puntos de venta, Xubio
 * pone el número solo. «Editable-sugerido» quiere decir que se PUEDE editar. Por eso este
 * módulo no lo calcula —ver `motivoNoEmitible`— y verifica el que vuelve.
 *
 * ⚠️ **El valor de `modoNumeracion` no se adivina.** Los datos reales de esta cuenta lo traen
 * como `"1"` (WEBSERVICES, el electrónico) y `"2"` (los tres restantes), mientras que el
 * ejemplo de la guía lo muestra como el string `"automatico"`. Por eso se reconocen las dos
 * formas, y **un valor que no se reconoce NO se asume**: bloquea. Equivocarse acá no da un
 * error, da una factura creada por el camino que no era.
 */

import { traerCatalogo } from './catalogos.service.js';

/** Endpoint de cada modo. La lista blanca de escritura de `api.service` tiene los dos. */
export const PATH_AUTOMATICO = '/facturar';
export const PATH_MANUAL = '/comprobanteVentaBean';

/**
 * Interpreta el `modoNumeracion` crudo de Xubio.
 * @param {any} valor - Lo que vino en la fila del catálogo.
 * @returns {'automatico'|'manual'|null} El modo, o null si no se reconoce.
 */
const interpretarModo = (valor) => {
    const v = String(valor ?? '').trim().toLowerCase();
    if (v === '1' || /autom/.test(v)) return 'automatico';
    if (v === '2' || /edit|sugerid|manual/.test(v)) return 'manual';
    return null;
};

/**
 * Trae los puntos de venta de Xubio indexados por id, con lo que hace falta para emitir.
 * @param {object} models - Modelos de la app.
 * @returns {Promise<Map<number, {id: number, nombre: string, modo: string|null, modoCrudo: any, electronico: boolean, path: string|null}>>}
 */
export const puntosDeVenta = async (models) => {
    const { filas } = await traerCatalogo(models, 'puntos-venta');
    const mapa = new Map();
    for (const f of filas) {
        const id = Number(f.puntoVentaId ?? f.id ?? f.ID);
        if (!Number.isInteger(id)) continue;
        const modo = interpretarModo(f.modoNumeracion);
        mapa.set(id, {
            id,
            nombre: String(f.nombre ?? `#${id}`),
            // El número del punto de venta con sus ceros (`00010`): es la parte del medio del
            // número de comprobante, y hace falta cuando lo tenemos que componer nosotros.
            numero: f.puntoVenta ? String(f.puntoVenta) : null,
            modo,
            modoCrudo: f.modoNumeracion ?? null,
            // `factElectronicaConXB` viene como 1/0, no como booleano. Decide si DESPUÉS de
            // crear la factura hay que pedirle el CAE a Xubio: sin CAE el comprobante existe
            // en la contabilidad pero NO tiene validez fiscal, y llamarlo «emitido» sería la
            // peor mentira que puede decir este módulo.
            electronico: Number(f.factElectronicaConXB) === 1,
            // El circuito contable es del PUNTO DE VENTA y no una configuración global: en
            // esta cuenta WEBSERVICES va por «default» (-2) y los de sucursal por «sucursal»
            // (991). Sacarlo de acá es lo que evita tener que mapearlo a mano y equivocarlo.
            circuitoContableId: f.circuitoContable?.id ?? f.circuitoContable?.ID ?? null,
            path: modo === 'automatico' ? PATH_AUTOMATICO : (modo === 'manual' ? PATH_MANUAL : null)
        });
    }
    return mapa;
};

/**
 * Por qué un punto de venta no se puede usar para emitir, si es que no se puede.
 * @param {object|undefined} pv - La entrada del mapa de `puntosDeVenta`.
 * @param {number|null} id - El id mapeado, para el mensaje.
 * @returns {string|null} El motivo, o null si está todo bien.
 */
export const motivoNoEmitible = (pv, id) => {
    if (!pv) return `el punto de venta ${id} no está en Xubio (¿se borró, o el mapeo quedó viejo?)`;
    if (pv.modo === null) {
        return `el punto de venta «${pv.nombre}» informa un modo de numeración desconocido `
            + `(${JSON.stringify(pv.modoCrudo)}) y de eso depende con qué endpoint se crea la factura`;
    }
    // ⚠️ El modo `manual` (editable-sugerido) **NO bloquea**, aunque la guía de Xubio diga que
    // en ese endpoint «el número lo mandás vos». Al facturar por la interfaz con esos mismos
    // puntos de venta, Xubio igual pone el número solo: «editable-sugerido» significa que se
    // PUEDE editar, no que haya que calcularlo.
    //
    // Y calcularlo nosotros sería peligroso, no solo trabajoso: Sucursal 10 lleva DOS series en
    // paralelo —`A-00010` y `B-00010`— porque la letra sale de la categoría fiscal del cliente.
    // Si Xubio deduce la letra, deduce también el correlativo; replicar esa lógica acá sería
    // reimplementar numeración fiscal a partir de un listado que encima viene paginado.
    //
    // Por eso el número NO se manda y se verifica el que vuelve: si Xubio no lo asigna, la
    // emisión lo marca en vez de dar por buena una factura sin número.
    return null;
};
