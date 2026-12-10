/**
 * Módulo `xubio` — el NÚMERO de comprobante para los puntos de venta que numeran a mano.
 *
 * ## Por qué hay que calcularlo
 *
 * `POST /comprobanteVentaBean` —el endpoint de los puntos de venta «editable-sugerido»—
 * responde **«Falta indicar el número de comprobante»** si no se manda. Y el modo de
 * numeración de un punto de venta **no se puede cambiar una vez usado**: la ayuda de Xubio es
 * explícita («si el punto de venta ha sido utilizado, este no puede ser editado o eliminado, si
 * deseás hacerlo, deberás eliminar todos los comprobantes de venta previamente cargados»). O
 * sea que no hay forma de que Xubio se haga cargo del número en esos tres puntos de venta.
 *
 * Esto nos convierte en la autoridad de numeración para esas series, que es una
 * responsabilidad fiscal y no un detalle técnico. Todo lo que sigue existe para que no sea una
 * adivinanza.
 *
 * ## De dónde sale cada parte de `A-00010-00000559`
 *
 * | Parte | De dónde | Si no se puede |
 * |---|---|---|
 * | `A` / `B` | el historial del cliente en ESE punto de venta; si no tiene, su categoría fiscal | bloquea |
 * | `00010` | el campo `puntoVenta` del punto de venta en Xubio | bloquea |
 * | `00000559` | el último de esa serie en Xubio, + 1 | bloquea si la serie no tiene historial |
 *
 * ⚠️ **Nunca arranca una serie en 1.** Si no hay ningún comprobante previo de esa serie, no se
 * inventa el primero: se bloquea y lo resuelve una persona. Un correlativo arrancado donde no
 * correspondía no se corrige con una nota de crédito.
 *
 * ## Que el listado tenga tope NO rompe esto
 *
 * `GET /comprobanteVentaBean` solo filtra por fechas, no pagina y devuelve **100 filas**. Se
 * verificó que ese tope devuelve **las más recientes**: pidiendo el año entero, los seis meses,
 * o solo diciembre, los máximos de cada serie dan EXACTAMENTE lo mismo. Por eso alcanza con
 * mirar una ventana y por eso la ventana se mide en meses, no en años — agrandarla no agrega
 * nada y agranda la respuesta.
 *
 * ## La letra: medida, no deducida de la teoría
 *
 * Contra las 100 facturas reales de la empresa, la correspondencia es limpia y sin ambigüedad:
 *
 * ```
 * Consumidor Final      @ 00010 → B×6
 * Monotributista        @ 00010 → A×4
 * Responsable Inscripto @ 00002 → A×53   @ 00010 → A×17   @ 00011 → A×14   @ 00012 → A×6
 * ```
 *
 * Se prefiere SIEMPRE el historial del cliente concreto por sobre la regla por categoría: la
 * regla es un resumen de lo observado, el historial es lo que efectivamente se le facturó a esa
 * persona. Medido sobre los 30 abonos activos de numeración manual: 25 se resuelven por
 * historial, 0 quedan ambiguos, y los 5 restantes son Responsable Inscripto, categoría sobre la
 * que hay 90 observaciones y todas dan A.
 */

import { llamar } from './api.service.js';

/** Cuántos meses hacia atrás se miran para encontrar el último número de cada serie. */
const MESES_VENTANA = 6;

/** `A-00010-00000558` → `{ letra, pv, numero }`. */
const partirNumero = (texto) => {
    const m = String(texto ?? '').match(/^([A-Z]+)-(\d+)-(\d+)$/);
    return m ? { letra: m[1], pv: m[2], numero: Number(m[3]) } : null;
};

/**
 * Arma el número completo, con el relleno de ceros que usa Xubio.
 * @param {string} letra - A, B, C…
 * @param {string} pv - Punto de venta con sus ceros (`00010`).
 * @param {number} numero - Correlativo.
 * @returns {string} Por ejemplo `A-00010-00000559`.
 */
export const formatearNumero = (letra, pv, numero) =>
    `${letra}-${pv}-${String(numero).padStart(8, '0')}`;

/**
 * Lee los comprobantes recientes de Xubio y arma de qué va cada serie.
 * @param {object} models - Modelos de la app.
 * @param {Map} clientesXubio - Id de cliente de Xubio → su fila (para la categoría fiscal).
 * @returns {Promise<object>} Los índices para sugerir números.
 */
export const cargarSeries = async (models, clientesXubio = new Map()) => {
    const hasta = new Date();
    const desde = new Date(hasta);
    desde.setMonth(desde.getMonth() - MESES_VENTANA);
    const iso = (d) => d.toISOString().slice(0, 10);

    const cuerpo = await llamar(models, {
        path: '/comprobanteVentaBean',
        query: { fechaDesde: iso(desde), fechaHasta: iso(hasta) }
    });
    const filas = Array.isArray(cuerpo) ? cuerpo : (cuerpo?.registros ?? []);

    const ultimoDeSerie = new Map();      // "A-00010" → 558
    const letraDeCliente = new Map();     // "7214942|00010" → "A"
    const letraDeCategoria = new Map();   // "Responsable Inscripto|00010" → Map("A" → 17)

    for (const c of filas) {
        const n = partirNumero(c.numeroDocumento);
        if (!n) continue;
        const serie = `${n.letra}-${n.pv}`;
        ultimoDeSerie.set(serie, Math.max(ultimoDeSerie.get(serie) ?? 0, n.numero));

        const clienteId = Number(c.cliente?.ID ?? c.cliente?.id);
        if (Number.isInteger(clienteId)) letraDeCliente.set(`${clienteId}|${n.pv}`, n.letra);

        const categoria = clientesXubio.get(clienteId)?.categoriaFiscal?.nombre;
        if (categoria) {
            const k = `${categoria}|${n.pv}`;
            if (!letraDeCategoria.has(k)) letraDeCategoria.set(k, new Map());
            const conteo = letraDeCategoria.get(k);
            conteo.set(n.letra, (conteo.get(n.letra) ?? 0) + 1);
        }
    }

    return { ultimoDeSerie, letraDeCliente, letraDeCategoria, comprobantesMirados: filas.length };
};

/**
 * Devuelve una función que va asignando números dentro de un mismo lote.
 *
 * Es un closure con estado a propósito: si dos comprobantes del lote caen en la misma serie,
 * el segundo tiene que llevar el siguiente número y no repetir el primero. Un `Map` separado
 * por llamada sería lo mismo pero obligaría a que el llamador lo pasee.
 * @param {object} series - Lo que devolvió `cargarSeries`.
 * @returns {(args: object) => object} `(cliente, categoria, pv) → {numero, letra, origen}` o `{falta}`.
 */
export const asignador = (series) => {
    const usados = new Map(series.ultimoDeSerie);

    return ({ clienteXubioId, categoria, pv, puntoVentaNombre }) => {
        if (!pv) {
            return { falta: `no se sabe el número de punto de venta de «${puntoVentaNombre ?? '—'}» en Xubio` };
        }

        // 1) Lo que efectivamente se le facturó a ESTE cliente por ESTE punto de venta.
        let letra = series.letraDeCliente.get(`${Number(clienteXubioId)}|${pv}`);
        let origen = 'historial del cliente';

        // 2) Si nunca se le facturó por ahí, la letra que llevan los de su categoría fiscal.
        if (!letra && categoria) {
            const conteo = series.letraDeCategoria.get(`${categoria}|${pv}`)
                ?? series.letraDeCategoria.get([...series.letraDeCategoria.keys()]
                    .find(k => k.startsWith(`${categoria}|`)) ?? '');
            if (conteo?.size) {
                letra = [...conteo.entries()].sort((a, b) => b[1] - a[1])[0][0];
                origen = `categoría fiscal (${categoria})`;
            }
        }

        if (!letra) {
            return {
                falta: `no se sabe con qué letra facturarle (no tiene comprobantes previos en el punto de `
                    + `venta ${pv}${categoria ? ` y no hay antecedentes para «${categoria}»` : ' y no tiene categoría fiscal cargada en Xubio'})`
            };
        }

        const serie = `${letra}-${pv}`;
        const ultimo = usados.get(serie);
        // ⚠️ Nunca se arranca una serie en 1: inventar el primer número de un talonario es
        // justo lo que no se puede deshacer.
        if (ultimo == null) {
            return { falta: `la serie ${serie} no tiene ningún comprobante previo en Xubio, así que no se puede deducir el próximo número` };
        }

        const numero = ultimo + 1;
        usados.set(serie, numero);
        return { numero: formatearNumero(letra, pv, numero), letra, serie, origen };
    };
};
