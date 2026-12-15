/**
 * Módulo `xubio` — FASE 3: EMITIR. Esto escribe en el ERP real.
 *
 * Es la única parte del sistema que crea un documento fiscal, y es irreversible: un
 * comprobante emitido no se edita ni se borra, se corrige con una nota de crédito, y para
 * entonces el número ya salió. Todo lo que sigue está puesto por eso.
 *
 * ## El orden de las operaciones no es casual
 *
 * 1. **El portón** (`exigirMapeoCompleto`): si falta mapear algo bloqueante, no se emite nada.
 *    Es la misma función que usa la vista previa, no una copia — si fueran dos, la pantalla
 *    podría decir «listo» mientras la emisión rechaza, o peor al revés.
 * 2. **Armar** los comprobantes con `armarComprobantes`, el MISMO armador de la vista previa.
 *    Lo que se emite es exactamente lo que se mostró.
 * 3. **Reservar la fila ANTES de llamar a Xubio.** `xubio_comprobantes.externalId` es UNIQUE,
 *    así que un segundo intento del mismo cliente+forma+período choca contra la base y nunca
 *    llega al ERP. ⚠️ Esta barrera tiene que ser nuestra: `GET /comprobanteVentaBean` solo
 *    filtra por fechas, o sea que a Xubio **no se le puede preguntar si ya emitimos esto**.
 * 4. **POST**, de a uno y en serie. Xubio no documenta rate limit, y en paralelo un fallo a
 *    mitad dejaría un desorden mucho peor de entender.
 * 5. **Registrar la facturación interna** de lo que salió bien.
 *
 * ## Por qué emitir también registra la facturación
 *
 * Cada fila de `facturaciones` es, por diseño, «lo que el ERP sabe»: sobre eso se calcula
 * `GET /abonos/cambios`, el parte de qué cargar en el ERP. Emitir sin registrar dejaría dos
 * verdades sobre el mismo mes y ese parte empezaría a mostrar como «nuevo» todo lo que ya se
 * facturó. Se registra DESPUÉS de emitir y de forma NO FATAL: si falla, la emisión ya ocurrió
 * y decir que falló sería mentir; se avisa y se arregla registrando el período a mano.
 *
 * ## El estado `enviando`
 *
 * Entre el POST y la respuesta el proceso puede morir. Ahí **no se sabe** si Xubio creó el
 * comprobante. La fila queda en `enviando` y eso significa exactamente eso: una duda. No se
 * reintenta sola —sería la forma más rápida de emitir dos veces la misma factura— y la
 * destraba una persona con `resolverPendiente`, después de mirar Xubio.
 */

import { randomUUID } from 'node:crypto';
import { Op } from 'sequelize';
import { escribir } from './api.service.js';
import { armarComprobantes } from './armado.service.js';
import { exigirMapeoCompleto } from './validacion.service.js';
import { jsonColumna } from '../../../kernel/index.js';

/**
 * Pedirle el CAE a ARCA. ⚠️ **Es un segundo llamado, y no es opcional**: lo que devuelve el
 * endpoint de creación es un comprobante que «impacta en la contabilidad pero todavía no tiene
 * validez fiscal» (palabras de Xubio). Una factura sin CAE no es una factura, así que llamar
 * «emitido» a eso sería la peor mentira que puede decir este módulo.
 */
const PATH_CAE = '/solicitarCAE';

/**
 * Cuánto se espera antes de considerar que un `enviando` quedó colgado.
 *
 * Por debajo de esto se asume que hay otra emisión EN CURSO (el timeout del cliente HTTP son
 * 30 s, así que 5 minutos es holgadísimo); por encima, que el proceso murió. Los dos casos
 * frenan igual —nunca se reintenta solo— pero el mensaje cambia, y el mensaje es lo único que
 * le dice a la persona si tiene que esperar o si tiene que ir a mirar Xubio.
 */
const VENTANA_DUDA_MS = 5 * 60 * 1000;

/** Lee una clave de la respuesta de Xubio probando sus variantes de capitalización. */
const campo = (obj, ...claves) => {
    for (const k of claves) {
        const v = obj?.[k];
        if (v !== undefined && v !== null && v !== '') return String(v);
    }
    return null;
};

/**
 * Qué hacer con una fila que ya existe para este `externalId`.
 * @param {object} fila - La fila existente.
 * @returns {{accion: 'omitir'|'reintentar', motivo?: string}} La decisión.
 */
const decidirSobreExistente = (fila) => {
    if (fila.estado === 'emitido') {
        return {
            accion: 'omitir',
            motivo: `Ya se emitió${fila.numeroDocumento ? ` (${fila.numeroDocumento})` : ''}.`
        };
    }
    if (fila.estado === 'enviando') {
        const edad = Date.now() - new Date(fila.enviadoAt || fila.createdAt).getTime();
        return edad < VENTANA_DUDA_MS
            ? { accion: 'omitir', motivo: 'Hay una emisión de este comprobante en curso. Esperá a que termine.' }
            : {
                accion: 'omitir',
                motivo: 'Quedó a medio camino y NO se sabe si Xubio lo creó. Miralo en Xubio y resolvelo a mano '
                    + 'antes de volver a emitir: reintentar a ciegas puede duplicar la factura.'
            };
    }
    // `error`: el intento anterior no llegó a crear nada, así que se puede reintentar.
    return { accion: 'reintentar' };
};

/**
 * Le pide el CAE a Xubio para un comprobante ya creado y lo guarda.
 *
 * No lanza: un fallo acá deja la factura CREADA pero sin validez fiscal, que es un estado real
 * y hay que poder contarlo. Si se propagara, la pantalla diría que la emisión falló cuando en
 * Xubio el comprobante existe — y alguien lo emitiría de nuevo.
 * @param {object} models - Modelos de la app.
 * @param {object} fila - La fila de `xubio_comprobantes`, ya emitida.
 * @returns {Promise<{cae: string|null, error: string|null}>} El CAE o el motivo.
 */
const pedirCae = async (models, fila) => {
    try {
        // `transaccionId` si lo tenemos; si no, `externalId` — Xubio acepta cualquiera de los
        // dos, y el segundo es justamente el que sobrevive a que no hayamos podido leer el
        // identificador que devolvió la creación.
        const cuerpo = fila.transaccionId
            ? { transaccionId: Number(fila.transaccionId) || fila.transaccionId }
            : { externalId: fila.externalId };
        const r = await escribir(models, { path: PATH_CAE, cuerpo });
        const cae = campo(r, 'cae', 'CAE');
        if (!cae) return { cae: null, error: 'Xubio contestó el pedido de CAE pero no vino ningún CAE.' };
        await fila.update({ cae, nota: null });
        return { cae, error: null };
    } catch (e) {
        const motivo = [e.message, e.detalle ? String(e.detalle).slice(0, 400) : null].filter(Boolean).join(' · ');
        await fila.update({ nota: `EMITIDA SIN CAE: ${motivo}`.slice(0, 255) });
        return { cae: null, error: motivo };
    }
};

/**
 * Emite en Xubio los comprobantes de un lote de abonos.
 *
 * ⚠️ **Escribe en la empresa real de Xubio.** Ver el encabezado del archivo antes de tocar
 * esta función.
 * @param {object} models - Modelos de la app.
 * @param {object} opciones - Parámetros.
 * @param {number[]} opciones.abonoIds - Abonos a facturar.
 * @param {number} opciones.anio - Año del período.
 * @param {number} opciones.mes - Mes del período.
 * @param {string|null} [opciones.fecha] - Fecha del comprobante (default: hoy).
 * @param {number|null} [opciones.userId] - Quién emite.
 * @param {string} [opciones.operationId] - Etiqueta de esta corrida (para agrupar el registro).
 * @returns {Promise<object>} Resultado comprobante por comprobante.
 */
export const emitir = async (models, { abonoIds, anio, mes, fecha = null, userId = null, operationId = null }) => {
    const { XubioComprobante } = models;
    const corrida = operationId || randomUUID();

    // EL PORTÓN. Lanza 409 si falta algo bloqueante; no se emite nada.
    await exigirMapeoCompleto(models, abonoIds);

    // El mismo armador que la vista previa: lo que se emite es lo que se mostró.
    const armado = await armarComprobantes(models, { abonoIds, anio, mes, fecha });

    const resultados = [];
    const emitidos = [];

    for (const comprobante of armado.comprobantes) {
        const externalId = comprobante.payload.externalId;
        const base = {
            clienteId: comprobante.clienteId,
            clienteNombre: comprobante.clienteNombre,
            formaNombre: comprobante.formaNombre,
            externalId,
            total: comprobante.totales.total,
            lineas: comprobante.lineas.length
        };

        // Un comprobante sin líneas no debería existir después del portón, pero emitirlo
        // sería mandar una factura en blanco: se frena acá y se dice por qué.
        if (!comprobante.lineas.length) {
            resultados.push({ ...base, estado: 'omitido', motivo: 'No quedó ninguna línea para facturar.' });
            continue;
        }

        // Defensa en profundidad: el portón ya bloquea los puntos de venta que no se pueden
        // usar, pero si por lo que sea llegara uno sin endpoint resuelto, NO se elige uno por
        // descarte. Mandar la factura por el camino equivocado es el fallo que originó todo esto.
        if (!comprobante.path) {
            resultados.push({
                ...base,
                estado: 'omitido',
                motivo: `No se sabe con qué endpoint crear esta factura: el punto de venta `
                    + `«${comprobante.puntoVentaNombre ?? '—'}» no informa un modo de numeración reconocible.`
            });
            continue;
        }

        // Si el punto de venta numera a mano y no se pudo deducir el número, NO se emite ese
        // comprobante. El resto del lote sí: frenar los 25 que sí se pueden por uno que no es
        // peor que el problema que se quiere evitar.
        if (comprobante.numeroFalta) {
            resultados.push({
                ...base,
                estado: 'omitido',
                motivo: `No se puede numerar: ${comprobante.numeroFalta}. `
                    + 'Cargale la primera factura de esa serie en Xubio, o revisá la categoría fiscal del cliente.'
            });
            continue;
        }

        // ── Reserva: esto es la protección contra duplicados, y pasa ANTES del POST ──
        const [fila, creada] = await XubioComprobante.findOrCreate({
            where: { externalId },
            defaults: {
                externalId,
                clienteId: comprobante.clienteId,
                formaFacturacionId: comprobante.formaId,
                anio,
                mes,
                estado: 'enviando',
                total: comprobante.totales.total,
                payload: comprobante.payload,
                operationId: corrida,
                userId,
                enviadoAt: new Date()
            }
        });

        if (!creada) {
            const decision = decidirSobreExistente(fila);

            // ⚠️ Un comprobante emitido al que le FALTA el CAE no está terminado: existe en la
            // contabilidad de Xubio pero no tiene validez fiscal. Reintentar la emisión
            // completa el trabajo en vez de saltearlo — si no, la única salida sería pedir el
            // CAE a mano en Xubio y este módulo dejaría facturas a medio emitir para siempre.
            if (decision.accion === 'omitir' && fila.estado === 'emitido' && !fila.cae && comprobante.pideCae) {
                const r = await pedirCae(models, fila);
                resultados.push({
                    ...base,
                    id: fila.id,
                    estado: r.cae ? 'emitido' : 'emitido_sin_cae',
                    motivo: r.cae ? 'Ya estaba emitido y le faltaba el CAE: se pidió ahora.' : r.error,
                    numeroDocumento: fila.numeroDocumento,
                    transaccionId: fila.transaccionId,
                    cae: r.cae
                });
                continue;
            }

            if (decision.accion === 'omitir') {
                resultados.push({
                    ...base,
                    id: fila.id,
                    estado: 'omitido',
                    motivo: decision.motivo,
                    numeroDocumento: fila.numeroDocumento,
                    transaccionId: fila.transaccionId
                });
                continue;
            }
            // Reintento de un intento fallido: se vuelve a congelar el payload porque pudo
            // cambiar (otro precio, otro dólar) y lo que vale es lo que se manda AHORA.
            await fila.update({
                estado: 'enviando',
                total: comprobante.totales.total,
                payload: comprobante.payload,
                respuesta: null,
                error: null,
                operationId: corrida,
                userId,
                enviadoAt: new Date(),
                // Se baja porque a partir de acá el desenlace lo confirma el SISTEMA. Si
                // quedara en true, un comprobante emitido y verificado se leería como uno que
                // alguien dio por bueno a ojo. La `nota` sí se conserva: explica por qué hubo
                // un reintento, que es historia y no estado.
                resueltoAMano: false
            });
        }

        // ── El POST. Desde acá y hasta el update de abajo es donde vive la duda ──
        try {
            // El path lo decide el MODO DE NUMERACIÓN del punto de venta, no una constante:
            // `/facturar` si Xubio pone el número, `/comprobanteVentaBean` si lo pone quien
            // llama. Mandarlo por el que no es lo rechaza (y fue el primer fallo real).
            const respuesta = await escribir(models, { path: comprobante.path, cuerpo: comprobante.payload });
            await fila.update({
                estado: 'emitido',
                transaccionId: campo(respuesta, 'transaccionid', 'transaccionId', 'id', 'ID'),
                numeroDocumento: campo(respuesta, 'numeroDocumento', 'numerodocumento'),
                cae: campo(respuesta, 'CAE', 'cae'),
                respuesta,
                error: null
            });

            // El CAE, si este punto de venta factura electrónicamente y no vino ya.
            const r = comprobante.pideCae && !fila.cae ? await pedirCae(models, fila) : { cae: fila.cae, error: null };

            // ⚠️ El número de comprobante lo asigna XUBIO y nosotros no lo mandamos — ni
            // siquiera por el endpoint cuya documentación dice que lo manda quien llama, porque
            // en la práctica Xubio lo pone igual («editable-sugerido» = se PUEDE editar). Si
            // vuelve vacío, la factura quedó sin número y eso hay que decirlo: dar por buena
            // una factura sin número es peor que un error.
            const sinNumero = !fila.numeroDocumento
                ? 'Xubio creó el comprobante pero NO devolvió número. Buscalo en Xubio por el cliente y la fecha.'
                : null;

            // ⚠️ Los importes los calcula XUBIO (nosotros solo mandamos el precio de cada
            // línea). Comparar su total contra el nuestro es lo único que avisa, el mismo día,
            // que la deducción del producto o del IVA está mal — sin esto el error se
            // descubriría en el resumen de cuenta del cliente.
            const suyo = Number(respuesta?.importetotal ?? respuesta?.importeTotal);
            const nuestro = Number(comprobante.totales.total);
            const descuadre = Number.isFinite(suyo) && Math.abs(suyo - nuestro) > 0.01
                ? `El total que calculó Xubio (${suyo}) no coincide con el nuestro (${nuestro}). `
                  + 'Revisalo antes de mandárselo al cliente.'
                : null;

            emitidos.push({ comprobante, filaId: fila.id });
            resultados.push({
                ...base,
                id: fila.id,
                estado: comprobante.pideCae && !r.cae ? 'emitido_sin_cae' : 'emitido',
                numeroDocumento: fila.numeroDocumento,
                transaccionId: fila.transaccionId,
                cae: r.cae,
                totalXubio: Number.isFinite(suyo) ? suyo : null,
                motivo: [
                    r.error ? `Se creó la factura pero NO se pudo obtener el CAE: ${r.error}` : null,
                    sinNumero,
                    descuadre
                ].filter(Boolean).join(' · ') || undefined
            });
        } catch (e) {
            // ⚠️ Dos fallos MUY distintos, y tratarlos igual es el error caro.
            //  - Xubio contestó un error (4xx/5xx): entonces NO creó nada y reintentar es
            //    seguro → `error`.
            //  - No hubo respuesta (`codigoXubio === 0`: timeout, conexión cortada): el pedido
            //    pudo haber llegado y haberse procesado igual. NO se sabe → se queda en
            //    `enviando`, que es el estado que significa «duda», y lo destraba una persona.
            const dudoso = e.codigoXubio === 0;
            await fila.update({
                estado: dudoso ? 'enviando' : 'error',
                error: [e.message, e.detalle ? JSON.stringify(e.detalle).slice(0, 2000) : null].filter(Boolean).join(' — ')
            });
            resultados.push({
                ...base,
                id: fila.id,
                estado: dudoso ? 'dudoso' : 'error',
                // ⚠️ El motivo lleva el DETALLE, no solo «Xubio respondió 401». Sin el cuerpo
                // de la respuesta no hay forma de saber si lo que falla es el payload o los
                // permisos, y la pantalla es donde se lee.
                motivo: dudoso
                    ? `${e.message} — no hubo respuesta de Xubio, así que NO se sabe si el comprobante se creó. `
                      + 'Verificalo en Xubio antes de reintentar.'
                    : [e.message, e.detalle ? String(e.detalle).slice(0, 500) : null].filter(Boolean).join(' · ')
            });
        }
    }

    // ── Registro interno de la facturación de lo que salió bien ──
    let facturacion = { registradas: 0, total: 0, aviso: null };
    if (emitidos.length) {
        try {
            facturacion = await registrarFacturacion(models, emitidos, { anio, mes, userId });
        } catch (e) {
            // NO se propaga: la emisión ya ocurrió y es irreversible. Decir que falló sería
            // mentir sobre lo más importante que pasó en esta llamada.
            facturacion = {
                registradas: 0,
                total: 0,
                aviso: `Los comprobantes se emitieron en Xubio, pero NO se pudo registrar la facturación `
                    + `interna (${e.message}). Registrá el período desde Abonos → Facturar.`
            };
        }
    }

    return {
        operationId: corrida,
        periodo: { anio, mes },
        fecha: armado.fecha,
        cotizacion: armado.cotizacion,
        resultados,
        resumen: {
            emitidos: resultados.filter(r => r.estado === 'emitido').length,
            // Se cuentan APARTE de los emitidos: la factura existe en Xubio pero sin CAE no
            // tiene validez fiscal, y sumarla a «emitidos» daría por cerrado algo que no lo está.
            sinCae: resultados.filter(r => r.estado === 'emitido_sin_cae').length,
            omitidos: resultados.filter(r => r.estado === 'omitido').length,
            errores: resultados.filter(r => r.estado === 'error').length,
            dudosos: resultados.filter(r => r.estado === 'dudoso').length,
            total: resultados.filter(r => r.estado === 'emitido' || r.estado === 'emitido_sin_cae')
                .reduce((a, r) => a + Number(r.total), 0)
        },
        facturacion
    };
};

/**
 * Registra en `facturaciones` lo que se acaba de emitir y lo ata al comprobante.
 *
 * ⚠️ Se le pasa a `aplicarFacturacion` un **operationId nuevo**, no el de la emisión. Su
 * idempotencia corta por operationId, así que reusar el de la corrida haría que un segundo
 * intento con la misma etiqueta —el caso del reintento de un comprobante que había fallado—
 * encontrara filas previas y devolviera temprano, dejando SIN registrar justo el abono que
 * ahora sí se emitió. No hace falta esa red acá: `aplicarFacturacion` ya rechequea dentro de
 * la transacción, con lock, que no haya una facturación vigente para ese abono y período.
 * @param {object} models - Modelos de la app.
 * @param {object[]} emitidos - `[{ comprobante, filaId }]`.
 * @param {object} periodo - `{ anio, mes, userId }`.
 * @returns {Promise<{registradas: number, aviso: string|null}>} Qué se registró.
 */
const registrarFacturacion = async (models, emitidos, { anio, mes, userId }) => {
    const { aplicarFacturacion } = await import('../../abonos/services/abono.service.js');

    const idsPorFila = emitidos.map(e => ({
        filaId: e.filaId,
        abonoIds: e.comprobante.lineas.map(l => l.abonoId)
    }));
    const todos = idsPorFila.flatMap(x => x.abonoIds);

    const r = await aplicarFacturacion(models, userId, todos, anio, mes, randomUUID());

    // El vínculo se pone también sobre las facturaciones que YA existían (alguien facturó
    // internamente antes de emitir): lo que importa es que el período quede atado al
    // comprobante que lo respalda, no quién lo escribió primero.
    for (const { filaId, abonoIds } of idsPorFila) {
        await models.Facturacion.update(
            { xubioComprobanteId: filaId },
            { where: { abonoId: { [Op.in]: abonoIds }, anio, mes, anuladaAt: null, xubioComprobanteId: null } }
        );
    }

    return {
        registradas: r.facturados,
        // El total INTERNO (neto, en pesos), que no es el del comprobante: ése incluye IVA.
        // Mezclarlos daría un «total facturado» que no coincide con ninguna de las dos cosas.
        total: r.total,
        aviso: r.omitidos ? `${r.omitidos} abono(s) ya tenían facturación registrada para el período.` : null
    };
};

/** Columnas del listado que se pueden traer sin el peso de los JSON. */
const CAMPOS_LISTADO = ['id', 'externalId', 'clienteId', 'formaFacturacionId', 'anio', 'mes', 'estado',
    'transaccionId', 'numeroDocumento', 'cae', 'total', 'error', 'operationId', 'userId',
    'enviadoAt', 'resueltoAMano', 'nota', 'createdAt', 'updatedAt'];

/**
 * Historial de emisiones.
 *
 * NO devuelve `payload` ni `respuesta`: son dos JSON completos por fila y en un listado de un
 * año serían megabytes que nadie mira. Están en el detalle.
 * @param {object} models - Modelos de la app.
 * @param {object} [query] - `{ anio, mes, estado, clienteId }`.
 * @returns {Promise<{rows: object[], pendientes: number}>} Las filas y cuántas quedaron en duda.
 */
export const listarEmisiones = async (models, query = {}) => {
    const { XubioComprobante, Cliente } = models;
    const where = {};
    if (query.anio) where.anio = Number(query.anio);
    if (query.mes) where.mes = Number(query.mes);
    if (query.estado) where.estado = query.estado;
    if (query.clienteId) where.clienteId = Number(query.clienteId);

    const rows = await XubioComprobante.findAll({
        where,
        attributes: CAMPOS_LISTADO,
        include: Cliente ? [{ model: Cliente, as: 'cliente', attributes: ['id', 'nombre'], required: false }] : [],
        order: [['id', 'DESC']],
        limit: 500
    });

    // Las trabadas en `enviando` se cuentan aparte: son las que piden una decisión humana y
    // en un listado largo se pierden entre las que salieron bien.
    const pendientes = await XubioComprobante.count({ where: { estado: 'enviando' } });
    return { rows: rows.map(r => r.toJSON()), pendientes };
};

/**
 * Detalle de una emisión, con el payload y la respuesta completos.
 * @param {object} models - Modelos de la app.
 * @param {number} id - Id del comprobante.
 * @returns {Promise<object>} La fila entera.
 * @throws {Error} 404 si no existe.
 */
export const verEmision = async (models, id) => {
    const fila = await models.XubioComprobante.findByPk(id);
    if (!fila) {
        const e = new Error('Esa emisión no existe.');
        e.statusCode = 404;
        throw e;
    }
    // `payload` y `respuesta` son columnas JSON: llegan parseadas o como texto según el
    // conector (ver `libs/jsonColumna.js`). La pantalla las muestra indentadas, así que con un
    // string se veían como una línea escapada ilegible — que es justo lo contrario de para qué
    // se guardan enteras.
    const fila_ = fila.toJSON();
    return { ...fila_, payload: jsonColumna(fila_.payload), respuesta: jsonColumna(fila_.respuesta) };
};

/**
 * Destraba a mano un comprobante que quedó en `enviando`.
 *
 * Existe porque sin él una emisión interrumpida bloquea ese cliente y ese mes para siempre, y
 * la única salida sería editar la base a mano. Lo que NO hace es adivinar: la persona mira
 * Xubio y dice qué pasó.
 *
 * ⚠️ `emitido` acá significa «lo verificó una persona», no «el sistema lo confirmó»: por eso
 * queda `resueltoAMano` y la nota es obligatoria. Un comprobante resuelto a mano que se leyera
 * igual que uno emitido por el sistema es peor que no tener el registro.
 * @param {object} models - Modelos de la app.
 * @param {number} id - Id del comprobante.
 * @param {object} data - `{ estado, transaccionId, numeroDocumento, nota }`.
 * @param {number|null} userId - Quién resuelve.
 * @returns {Promise<object>} La fila actualizada.
 * @throws {Error} 404 si no existe, 409 si no estaba en duda.
 */
export const resolverPendiente = async (models, id, data, userId) => {
    const fila = await models.XubioComprobante.findByPk(id);
    if (!fila) {
        const e = new Error('Esa emisión no existe.');
        e.statusCode = 404;
        throw e;
    }
    if (fila.estado !== 'enviando') {
        // Dejar reescribir un desenlace ya conocido convertiría la bitácora en algo editable,
        // que es justo lo que no puede ser.
        const e = new Error(`Esa emisión ya está resuelta (${fila.estado}): no se puede cambiar.`);
        e.statusCode = 409;
        throw e;
    }

    await fila.update({
        estado: data.estado,
        transaccionId: data.transaccionId ?? fila.transaccionId,
        numeroDocumento: data.numeroDocumento ?? fila.numeroDocumento,
        // Si se resuelve como `error`, el externalId queda libre para reintentar; el texto
        // deja dicho que la decisión fue de una persona y en qué se basó.
        error: data.estado === 'error' ? `Resuelto a mano: ${data.nota}` : fila.error,
        resueltoAMano: true,
        nota: data.nota,
        userId: userId ?? fila.userId
    });
    return fila.toJSON();
};
