/**
 * Sistema Interno MCP — Operaciones PELIGROSAS, con confirmación humana obligatoria.
 *
 * Son las que mueven plata o tocan producción de los clientes: SQL masivo y deploy de
 * FullGlass, facturación mensual, actualización masiva de precios y de sueldos. Todas
 * estaban afuera del MCP en la primera versión; entraron con una condición: **ninguna se
 * ejecuta sin que una persona lo confirme**.
 *
 * Cómo funciona (el detalle y los porqués, en `../confirmacion.js`):
 *  - Las que tienen vista previa van de a PARES: `_preview` muestra lo que el sistema mismo
 *    calcula que va a pasar y emite un token atado a ese payload; `_aplicar` exige el token.
 *    Cambiar un solo id entre los dos pasos invalida el token.
 *  - Antes de ejecutar, el servidor MCP le pide el OK a la PERSONA con `elicitInput`. El
 *    modelo no puede contestar por ella. Sin esa confirmación no se llama a la API.
 *  - Las que no tienen preview propio (aprobar el canario, cancelar) arman el contexto
 *    leyendo el estado real antes de preguntar.
 *
 * ⚠️ Lo que NO se puede cambiar sin pensarlo de nuevo: el **canario** del SQL existe para que
 * una persona mire el resultado sobre UNA base antes de seguir con las demás. Aprobarlo desde
 * acá solo es aceptable porque la elicitación le muestra a esa persona el resultado del
 * canario y le exige escribir CONFIRMO. Si algún día se saca la elicitación, hay que sacar
 * también `fullglass_canario_aprobar`.
 */

import { bool, id, ids, numero, opcion, texto } from './_tipos.js';

/** Capabilities de FullGlass: ver el historial alcanza con cualquiera de las dos (espeja `puedeAlguna`). */
const CAPS_FULLGLASS = ['servidores:bd-ejecutar', 'servidores:deploy-ejecutar'];

/**
 * Recorta una lista larga para el resumen que lee la persona.
 * @param {Array} lista - Elementos.
 * @param {number} [tope] - Cuántos mostrar.
 * @returns {string} Texto con los primeros y cuántos quedan.
 */
const muestra = (lista, tope = 8) => {
    const vistos = lista.slice(0, tope).map(x => `  · ${x}`).join('\n');
    return lista.length > tope ? `${vistos}\n  · … y ${lista.length - tope} más` : vistos;
};

/** Filas de un preview, venga como arreglo o envuelto en `rows`. */
const filas = (data) => (Array.isArray(data) ? data : (data?.rows || data?.filas || []));

/** @type {import('./_tipos.js').EntradaCatalogo[]} */
export default [
    // ══ Facturación mensual ════════════════════════════════════════════════════
    {
        nombre: 'abonos_facturar_preview',
        capability: 'abonos:facturar',
        escribe: false,
        peligrosa: true,
        emiteTokenPara: 'abonos_facturar_aplicar',
        camposClave: ['ids', 'anio', 'mes'],
        generaOperationId: true,
        descripcion: 'PASO 1 de la facturación mensual. Calcula qué se facturaría del período sin tocar nada y devuelve un token de confirmación para el paso 2. Marca los abonos YA facturados en ese período, que se omiten. Es obligatorio: abonos_facturar_aplicar no corre sin este token. ⚠️ Devuelve además `xubio`: los comprobantes AGRUPADOS (uno por cliente + forma de facturación) que se van a emitir en el ERP, porque facturar y emitir son UNA sola operación. Si `xubio.puedeEmitir` es false, facturar va a fallar entero: mirá `xubio.motivo` y `xubio.bloqueantes` antes de seguir.',
        metodo: 'POST',
        path: '/abonos/facturar/preview',
        entrada: {
            ids: ids('Ids de los abonos a facturar.'),
            anio: { type: 'integer', minimum: 2000, maximum: 2100, description: 'Año del período.' },
            mes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes del período.' }
        },
        requeridos: ['ids', 'anio', 'mes'],
        resumir: (data, a) => {
            const rs = filas(data);
            const nuevos = rs.filter(r => !r.yaFacturado);
            const omitidos = rs.length - nuevos.length;
            return [
                `Período: ${String(a.mes).padStart(2, '0')}/${a.anio}`,
                `Se facturarían ${nuevos.length} abono(s)${omitidos ? `, y se omiten ${omitidos} ya facturado(s) en ese período` : ''}.`,
                data?.total != null ? `Total: $${Number(data.total).toLocaleString('es-AR')}` : '',
                nuevos.length ? `\nAbonos:\n${muestra(nuevos.map(r => `${r.cliente || r.clienteNombre || 'cliente ?'} — ${r.descripcion || r.servicio || ''} ${r.montoPesos != null ? `($${Number(r.montoPesos).toLocaleString('es-AR')})` : ''}`.trim()))}` : ''
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'abonos_facturar_aplicar',
        capability: 'abonos:facturar',
        escribe: true,
        peligrosa: true,
        requiereToken: 'abonos_facturar_aplicar',
        camposClave: ['ids', 'anio', 'mes'],
        advertencia: 'Facturar EMITE LAS FACTURAS EN XUBIO, el ERP real, y además congela los montos del '
            + 'período. Un comprobante emitido NO se edita ni se borra: se corrige con una nota de crédito, '
            + 'y para entonces el número fiscal ya salió. Deshacer la facturación interna es anular una por '
            + 'una, con motivo, y eso NO deshace nada en Xubio.',
        descripcion: 'PASO 2: ejecuta la facturación que se vio en abonos_facturar_preview. ⚠️ Esto EMITE en Xubio: facturar y emitir son una sola operación desde que se sacó la carga manual en el ERP. Si Xubio rechaza un comprobante, esos abonos quedan SIN facturar (no se registran a medias). Antes de ejecutar, el sistema le muestra a la persona qué se va a facturar y espera su OK. Es idempotente: el operationId lo genera el preview, así que repetir no duplica, y el externalId de cada comprobante impide emitir dos veces lo mismo.',
        metodo: 'POST',
        path: '/abonos/facturar',
        entrada: {
            ids: ids('Los MISMOS ids del preview.'),
            anio: { type: 'integer', description: 'El MISMO año del preview.' },
            mes: { type: 'integer', description: 'El MISMO mes del preview.' },
            operationId: texto('El operationId que devolvió abonos_facturar_preview. Es lo que hace idempotente la aplicación: repetirlo NO factura dos veces.')
        },
        requeridos: ['ids', 'anio', 'mes', 'operationId']
    },

    // ══ Tarifa de UN abono (tipo de precio + tabla) ════════════════════════════
    {
        nombre: 'abonos_tarifa_aplicar',
        capability: 'abonos:actualizar-precio',
        escribe: true,
        peligrosa: true,
        advertencia: 'Cambia lo que se le cobra a ESTE cliente todos los meses. Reemplaza la tabla de '
            + 'precios ENTERA (lo que no venga en `tramos` se borra), recalcula el precio y reinicia el '
            + 'período de actualización. Leé el precio nuevo que sigue antes de confirmar.',
        descripcion: 'Redefine la tarifa de un abono: su tipo de precio (fijo / por usuario / plan) y su tabla. Es el único camino para cambiar la tabla de precios: abonos_editar la descarta. Deja fila en el historial de precios con el monto anterior y el nuevo. ⚠️ Es un REEMPLAZO: mandá la tabla completa, no solo la fila que cambia. Para cambiar nada más la cantidad contratada de un abono por usuario, alcanza con abonos_editar.',
        metodo: 'PUT',
        path: '/abonos/{id}/tarifa',
        entrada: {
            id: id('Id del abono.'),
            tipo: opcion(['fijo', 'por_usuario', 'plan'], 'Cómo se calcula el precio. Obligatorio: si no viaja, el abono pasaría a precio fijo y perdería su tabla.'),
            moneda: opcion(['ARS', 'USD'], 'Moneda nueva, si cambia. Si no viaja, se queda con la suya.'),
            precio: numero('Precio, solo si tipo=fijo.'),
            cantidad: { type: ['integer', 'null'], description: 'Unidades contratadas (solo por_usuario).' },
            cantidadMinima: { type: ['integer', 'null'], description: 'Piso de facturación: con mínimo 5 y 3 usuarios reales se cobran 5.' },
            etiquetaCantidad: texto('Qué se cuenta en este abono.'),
            etiquetaImporte: texto('Qué mide la columna de importe del plan.'),
            tramos: {
                type: 'array',
                description: 'La tabla de precios COMPLETA. En por_usuario el precio de cada fila es unitario y se multiplica por la cantidad (escalonado PLANO); en plan es el total del abono. Un tope en null = sin tope, y puede haber una sola fila así. En plan cada fila necesita nombre y exactamente UNA lleva contratado=true.',
                items: {
                    type: 'object',
                    properties: {
                        nombre: texto('Nombre de la variante (solo plan).'),
                        hastaCantidad: { type: ['integer', 'null'], description: 'Tope de cantidad, inclusive. null = sin tope.' },
                        hastaImporte: { type: ['number', 'null'], description: 'Tope de importe (solo plan). null = sin tope.' },
                        precio: numero('Precio de la fila.'),
                        contratado: bool('Si es la variante contratada (solo plan).')
                    },
                    required: ['precio']
                }
            }
        },
        requeridos: ['id', 'tipo']
    },

    // ══ Actualización masiva de precios de abonos ══════════════════════════════
    {
        nombre: 'abonos_actualizar_precios_preview',
        capability: 'abonos:actualizar-precio',
        escribe: false,
        peligrosa: true,
        emiteTokenPara: 'abonos_actualizar_precios_aplicar',
        camposClave: ['ids', 'porcentaje', 'cotizacion', 'precioUsd', 'overrides'],
        generaOperationId: true,
        descripcion: 'PASO 1 del aumento de precios. Calcula el precio nuevo de cada abono sin aplicarlo, YA REDONDEADO al múltiplo configurado (REDONDEO_ABONOS), y devuelve el token para el paso 2. Es el único camino que deja el cambio en el historial de precios.',
        metodo: 'POST',
        path: '/abonos/actualizar/preview',
        entrada: {
            ids: ids('Ids de los abonos a actualizar.'),
            porcentaje: texto('Porcentaje de aumento para todos (ej. "10"). Se manda como texto.'),
            cotizacion: texto('Cotización a usar para los abonos en USD.'),
            precioUsd: texto('Precio en dólares a fijar, si se fija uno.'),
            overrides: { type: 'object', description: 'Porcentaje distinto para abonos puntuales: { "<abonoId>": "15" }.' }
        },
        requeridos: ['ids'],
        resumir: (data) => {
            const rs = filas(data);
            const suben = rs.filter(r => Number(r.precioNuevo) !== Number(r.precioAnterior));
            return [
                `Se cambiaría el precio de ${suben.length} abono(s) (de ${rs.length} seleccionados).`,
                suben.length ? `\n${muestra(suben.map(r => `${r.cliente || r.clienteNombre || `abono ${r.id ?? r.abonoId}`}: ${r.precioAnterior} → ${r.precioNuevo} ${r.moneda || ''}`.trim()))}` : ''
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'abonos_actualizar_precios_aplicar',
        capability: 'abonos:actualizar-precio',
        escribe: true,
        peligrosa: true,
        requiereToken: 'abonos_actualizar_precios_aplicar',
        camposClave: ['ids', 'porcentaje', 'cotizacion', 'precioUsd', 'overrides'],
        advertencia: 'Cambia lo que se le cobra a los clientes. Cada abono queda con su precio nuevo y '
            + 'una fila en el historial de actualizaciones; no hay un botón para deshacerlo, habría que '
            + 'aplicar otro aumento en sentido contrario y quedarían las dos filas.',
        descripcion: 'PASO 2: aplica el aumento que se vio en el preview. Antes de ejecutar, el sistema le muestra a la persona qué cambia y espera su OK. Idempotente por operationId (lo genera el preview): repetir no aumenta dos veces. Los abonos INACTIVOS se descartan solos.',
        metodo: 'POST',
        path: '/abonos/actualizar',
        entrada: {
            ids: ids('Los MISMOS ids del preview.'),
            porcentaje: texto('El MISMO porcentaje del preview.'),
            cotizacion: texto('La MISMA cotización del preview.'),
            precioUsd: texto('El MISMO precioUsd del preview.'),
            overrides: { type: 'object', description: 'Los MISMOS overrides del preview.' },
            operationId: texto('El operationId que devolvió el preview. Es lo que hace idempotente la aplicación: repetirlo NO aplica dos veces.')
        },
        requeridos: ['ids', 'operationId']
    },

    // ══ Actualización masiva de sueldos ════════════════════════════════════════
    {
        nombre: 'sueldos_actualizar_preview',
        capability: 'sueldos:actualizar',
        escribe: false,
        peligrosa: true,
        emiteTokenPara: 'sueldos_actualizar_aplicar',
        camposClave: ['ids', 'porcentaje', 'overrides'],
        descripcion: 'PASO 1 del aumento de sueldos por porcentaje. Calcula el sueldo nuevo de cada empleado sin aplicarlo y devuelve el token para el paso 2.',
        metodo: 'POST',
        path: '/sueldos/actualizar/preview',
        entrada: {
            ids: ids('Ids de los empleados.'),
            porcentaje: texto('Porcentaje de aumento (ej. "12").'),
            overrides: { type: 'object', description: 'Porcentaje distinto por empleado: { "<empleadoId>": "20" }.' }
        },
        requeridos: ['ids', 'porcentaje'],
        resumir: (data) => {
            const rs = filas(data);
            return [
                `Se actualizaría el sueldo de ${rs.length} empleado(s).`,
                rs.length ? `\n${muestra(rs.map(r => `${r.nombre || `empleado ${r.empleadoId}`}: ${r.base} → ${r.nuevo}${r.porcentaje != null ? ` (+${r.porcentaje}%)` : ''}`))}` : ''
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'sueldos_actualizar_aplicar',
        capability: 'sueldos:actualizar',
        escribe: true,
        peligrosa: true,
        requiereToken: 'sueldos_actualizar_aplicar',
        camposClave: ['ids', 'porcentaje', 'overrides'],
        advertencia: 'Cambia la remuneración de varias personas a la vez y deja un registro por cada una '
            + 'en el historial de sueldos. El vigente de cada empleado pasa a ser el nuevo valor.',
        descripcion: 'PASO 2: aplica el aumento de sueldos del preview. Antes de ejecutar, el sistema le muestra a la persona qué cambia y espera su OK.',
        metodo: 'POST',
        path: '/sueldos/actualizar',
        entrada: {
            ids: ids('Los MISMOS ids del preview.'),
            porcentaje: texto('El MISMO porcentaje del preview.'),
            overrides: { type: 'object', description: 'Los MISMOS overrides del preview.' },
            operationId: texto('El operationId que devolvió el preview. Es lo que hace idempotente la aplicación: repetirlo NO aplica dos veces.')
        },
        requeridos: ['ids', 'porcentaje', 'operationId']
    },

    // ══ Aumentos programados (multi-mes) ═══════════════════════════════════════
    {
        nombre: 'sueldos_aumentos_preview',
        capability: 'aumentos:read',
        escribe: false,
        peligrosa: true,
        emiteTokenPara: 'sueldos_aumentos_aplicar',
        camposClave: ['ids', 'baseAnio', 'baseMes', 'lineas'],
        descripcion: 'PASO 1 de los aumentos programados multi-mes. Calcula los sueldos de los meses futuros a partir de un mes base y AVISA qué meses ya cargados se PISARÍAN. Los porcentajes son sobre el mes base, NO encadenados.',
        metodo: 'POST',
        path: '/sueldos/aumentos/preview',
        entrada: {
            ids: ids('Ids de los empleados.'),
            baseAnio: { type: 'integer', description: 'Año del mes base del cálculo.' },
            baseMes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes base del cálculo.' },
            lineas: {
                type: 'array',
                description: 'Un aumento por mes destino.',
                items: {
                    type: 'object',
                    properties: {
                        anio: { type: 'integer', description: 'Año destino.' },
                        mes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes destino.' },
                        tipo: { type: 'string', enum: ['pct', 'fijo'], description: 'Porcentaje sobre el mes base, o monto fijo.' },
                        valor: { type: 'string', description: 'El porcentaje o el monto, como texto.' }
                    },
                    required: ['anio', 'mes', 'tipo', 'valor']
                }
            }
        },
        requeridos: ['ids', 'baseAnio', 'baseMes', 'lineas'],
        resumir: (data, a) => {
            const rs = filas(data);
            const pisados = rs.flatMap(r => (r.valores || []).filter(v => v.pisa || v.pisado)
                .map(v => `${r.nombre || r.empleadoId}: ${String(v.mes).padStart(2, '0')}/${v.anio}`));
            return [
                `${rs.length} empleado(s) × ${a.lineas.length} mes(es) programado(s), tomando como base ${String(a.baseMes).padStart(2, '0')}/${a.baseAnio}.`,
                pisados.length
                    ? `\n⚠️ SE PISAN ${pisados.length} mes(es) que ya tenían un sueldo cargado:\n${muestra(pisados)}`
                    : '\nNo se pisa ningún mes ya cargado.'
            ].join('\n');
        }
    },
    {
        nombre: 'sueldos_aumentos_aplicar',
        capability: 'aumentos:manage',
        escribe: true,
        peligrosa: true,
        requiereToken: 'sueldos_aumentos_aplicar',
        camposClave: ['ids', 'baseAnio', 'baseMes', 'lineas'],
        advertencia: 'Escribe sueldos en MESES FUTUROS y REEMPLAZA por mes calendario lo que ya hubiera '
            + 'cargado ahí. Mirá en el resumen la lista de meses pisados: eso es trabajo de otra persona '
            + 'que se sobrescribe.',
        descripcion: 'PASO 2: aplica los aumentos programados del preview. Antes de ejecutar, el sistema le muestra a la persona qué cambia y espera su OK.',
        metodo: 'POST',
        path: '/sueldos/aumentos',
        entrada: {
            ids: ids('Los MISMOS ids del preview.'),
            baseAnio: { type: 'integer', description: 'El MISMO año base.' },
            baseMes: { type: 'integer', description: 'El MISMO mes base.' },
            lineas: { type: 'array', description: 'Las MISMAS líneas del preview.', items: { type: 'object' } },
            operationId: texto('El operationId que devolvió el preview. Es lo que hace idempotente la aplicación: repetirlo NO aplica dos veces.')
        },
        requeridos: ['ids', 'baseAnio', 'baseMes', 'lineas', 'operationId']
    },

    // ══ FullGlass: SQL masivo ══════════════════════════════════════════════════
    {
        nombre: 'fullglass_sql_preview',
        capability: 'servidores:bd-ejecutar',
        escribe: false,
        peligrosa: true,
        emiteTokenPara: 'fullglass_sql_lanzar',
        camposClave: ['sql', 'servidorIds', 'sitios'],
        descripcion: 'PASO 1 del SQL masivo. Analiza el SQL (cuenta sentencias y detecta las CATASTRÓFICAS: DROP, TRUNCATE, UPDATE/DELETE sin WHERE, GRANT) y cuenta contra cuántas bases correría en cada servidor. No ejecuta nada. Devuelve el token para el paso 2 y dice si va a hacer falta escribir CONFIRMO también en el body. ⚠️ ESCRIBÍ UNA SENTENCIA POR RENGLÓN: el analizador parte por `;` seguido de salto de línea (es un split simple, no un parser de SQL), así que varias sentencias en un mismo renglón cuentan como UNA y el detector de peligros se las puede perder — por ejemplo un DELETE sin WHERE pegado a un UPDATE que sí lo tiene.',
        metodo: 'POST',
        path: '/mantenimiento/trabajos/analizar',
        entrada: {
            sql: texto('El SQL a correr. Puede tener varias sentencias.'),
            servidorIds: ids('Servidores donde correría (se usa para contar las bases).'),
            sitios: { type: 'array', items: { type: 'string' }, description: 'Clientes puntuales. Vacío = todos los que encuentre el agente en cada servidor.' }
        },
        requeridos: ['sql', 'servidorIds'],
        /**
         * Suma al análisis del SQL el inventario de cada servidor, que es lo que convierte
         * «vas a correr esto» en «vas a correr esto en 247 bases». Sin ese número el aviso no
         * dice lo único que realmente importa acá.
         * @param {object} args - Argumentos de la herramienta.
         * @param {Function} api - Helper para llamar a la API autenticado.
         * @returns {Promise<object>} Contexto extra para el resumen.
         */
        contexto: async (args, api) => {
            const servidores = [];
            for (const sid of args.servidorIds || []) {
                try {
                    const [srv, inv] = await Promise.all([
                        api('GET', `/mantenimiento/servidores/${sid}`),
                        api('GET', `/mantenimiento/servidores/${sid}/sitios`)
                    ]);
                    const lista = filas(inv).length || (Array.isArray(inv) ? inv.length : 0);
                    servidores.push({ id: sid, nombre: srv?.nombre || `servidor ${sid}`, estado: srv?.estado, bases: lista });
                } catch (e) {
                    servidores.push({ id: sid, nombre: `servidor ${sid}`, error: e.message });
                }
            }
            return { servidores };
        },
        resumir: (data, a, ctx) => {
            const servidores = ctx?.servidores || [];
            const totalBases = servidores.reduce((t, s) => t + (s.bases || 0), 0);
            const alcance = a.sitios?.length
                ? `${a.sitios.length} cliente(s) elegido(s) a mano`
                : `TODOS los clientes de cada servidor (≈ ${totalBases} base(s) en total)`;
            return [
                `SQL: ${(data?.sentencias || []).length} sentencia(s) detectada(s).`,
                ...(data?.sentencias || []).length ? [`\n${muestra((data.sentencias || []).map(x => String(x).slice(0, 160)), 5)}`] : [],
                data?.peligros?.length
                    ? `\n🔴 SENTENCIAS CATASTRÓFICAS DETECTADAS (${data.peligros.length}) — hay que mandar confirmacion="CONFIRMO" en el paso 2:\n${muestra(data.peligros.map(p => `${p.que}: ${p.sentencia}`))}`
                    : '\nNo se detectaron sentencias catastróficas.',
                `\nServidores (${servidores.length}):\n${muestra(servidores.map(s => `${s.nombre}${s.estado ? ` [${s.estado}]` : ''} — ${s.error ? `⚠️ ${s.error}` : `${s.bases} base(s)`}`))}`,
                `\nAlcance: ${alcance}.`,
                '\nCorre primero en UNA base por servidor (canario) y se frena hasta que alguien apruebe.'
            ].join('\n');
        }
    },
    {
        nombre: 'fullglass_sql_lanzar',
        capability: 'servidores:bd-ejecutar',
        escribe: true,
        peligrosa: true,
        requiereToken: 'fullglass_sql_lanzar',
        camposClave: ['sql', 'servidorIds', 'sitios'],
        advertencia: 'Esto corre SQL contra las bases de producción de los clientes. Un ALTER no se '
            + 'puede deshacer: MySQL hace commit implícito en DDL. La red es el canario (una base por '
            + 'servidor y se frena hasta que una persona apruebe), no la posibilidad de volver atrás.',
        descripcion: 'PASO 2: encola el SQL. Corre primero el CANARIO en una sola base por servidor y queda esperando aprobación humana (fullglass_canario_aprobar) antes de seguir con el resto. Antes de encolar, el sistema le muestra a la persona qué servidores y qué SQL, y espera su OK. Si el análisis detectó sentencias catastróficas hay que mandar además confirmacion="CONFIRMO". Un servidor sin contacto NO se encola: su trabajo nace en error.',
        metodo: 'POST',
        path: '/mantenimiento/trabajos',
        cuerpoFijo: { tipo: 'sql' },
        entrada: {
            sql: texto('El MISMO SQL del preview.'),
            servidorIds: ids('Los MISMOS servidores del preview.'),
            sitios: { type: 'array', items: { type: 'string' }, description: 'Los MISMOS clientes del preview.' },
            confirmacion: texto('Escribir "CONFIRMO" si el análisis detectó sentencias catastróficas.')
        },
        requeridos: ['sql', 'servidorIds', 'operationId']
    },

    // ══ FullGlass: deploy ══════════════════════════════════════════════════════
    {
        nombre: 'fullglass_deploy_lanzar',
        capability: 'servidores:deploy-ejecutar',
        escribe: true,
        peligrosa: true,
        requiereToken: 'fullglass_deploy_lanzar',
        camposClave: ['servidorIds', 'entorno'],
        advertencia: 'El comando de deploy corre COMO ROOT en el VPS del cliente. Lo que haga es lo que '
            + 'esté configurado en ese servidor, no algo que se decida acá. Si sale mal, el sitio del '
            + 'cliente queda roto hasta que alguien entre a arreglarlo.',
        descripcion: 'PASO 2: dispara el deploy en los servidores del preview. Antes de ejecutar, el sistema le muestra a la persona qué cambia y espera su OK. El comando se COPIA al trabajo al lanzarlo: si alguien lo edita mientras tanto, corre el que se aprobó.',
        metodo: 'POST',
        path: '/mantenimiento/trabajos',
        cuerpoFijo: { tipo: 'deploy' },
        entrada: {
            servidorIds: ids('Los MISMOS servidores del preview.'),
            entorno: opcion(['produccion', 'desarrollo'], 'El MISMO entorno del preview.')
        },
        requeridos: ['servidorIds', 'entorno', 'operationId']
    },

    // ══ FullGlass: cambio de rama ══════════════════════════════════════════════
    {
        nombre: 'fullglass_rama_cambiar',
        capability: 'servidores:deploy-ejecutar',
        escribe: true,
        peligrosa: true,
        advertencia: 'Reescribe los archivos de configuración del cliente para apuntarlo a otra rama de '
            + 'FullGlass. Es lo que decide qué código ve ese cliente en producción. El script verifica y '
            + 'escribe con respaldo, pero mandar la rama equivocada manda al cliente a otro código.',
        descripcion: 'Cambia la rama de FullGlass de clientes puntuales. La rama destino va EXPLÍCITA (nunca se alterna: con la app y el servidor desfasados un instante, alternar mandaría al cliente a la rama contraria). La rama de pruebas se llama "development", no "dev". Con detectar=true NO mueve nada: solo averigua en qué rama está el cliente y la deja declarada — y en ese caso va de a UN cliente y no hace falta rama. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/mantenimiento/trabajos',
        cuerpoFijo: { tipo: 'rama' },
        entrada: {
            servidorIds: ids('Servidor (uno) donde vive el cliente.'),
            sitios: { type: 'array', items: { type: 'string' }, description: 'Carpetas de los clientes a cambiar. Con detectar=true, exactamente una.' },
            rama: texto('Rama destino: "main" (estable) o "development" (pruebas). No hace falta con detectar=true.'),
            detectar: bool('Solo detectar la rama actual y declararla, sin mover nada.')
        },
        requeridos: ['servidorIds', 'sitios'],
        /**
         * Resuelve el nombre de los servidores para que el aviso no sea una lista de ids.
         * @param {object} args - Argumentos.
         * @param {Function} api - Helper de API.
         * @returns {Promise<object>} Nombres.
         */
        contexto: async (args, api) => {
            const nombres = [];
            for (const sid of args.servidorIds || []) {
                try { nombres.push((await api('GET', `/mantenimiento/servidores/${sid}`))?.nombre || `servidor ${sid}`); }
                catch { nombres.push(`servidor ${sid}`); }
            }
            return { nombres };
        },
        resumir: (_d, a, ctx) => (a.detectar
            ? `DETECTAR la rama de ${a.sitios.join(', ')} en ${(ctx?.nombres || []).join(', ')}.\nNo mueve nada: solo averigua y declara.`
            : [
                `Mover ${a.sitios.length} cliente(s) a la rama "${a.rama}".`,
                `Servidor(es): ${(ctx?.nombres || []).join(', ')}`,
                `\nClientes:\n${muestra(a.sitios)}`
            ].join('\n'))
    },

    // ══ FullGlass: seguimiento y canario ═══════════════════════════════════════
    {
        nombre: 'fullglass_trabajos_listar',
        capabilityAlguna: CAPS_FULLGLASS,
        escribe: false,
        descripcion: 'Historial de trabajos de FullGlass (SQL, deploy y cambios de rama) con su estado. Es el seguimiento de lo lanzado: acá se ve si un trabajo quedó esperando la aprobación del canario.',
        metodo: 'GET',
        path: '/mantenimiento/trabajos',
        entrada: {
            servidorId: id('Filtrar por servidor.'),
            tipo: opcion(['sql', 'deploy', 'rama'], 'Filtrar por tipo.'),
            estado: texto('Filtrar por estado (ej. canario, corriendo, ok, error).'),
            limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Cuántos traer.' }
        }
    },
    {
        nombre: 'fullglass_trabajo_ver',
        capabilityAlguna: CAPS_FULLGLASS,
        escribe: false,
        descripcion: 'Un trabajo con su detalle BASE POR BASE: filas afectadas o el error textual de cada una. Si está en estado canario, acá se lee el resultado sobre la base de prueba — que es lo que hay que mirar antes de aprobar.',
        metodo: 'GET',
        path: '/mantenimiento/trabajos/{id}',
        entrada: { id: id('Id del trabajo.') },
        requeridos: ['id']
    },
    {
        nombre: 'fullglass_canario_aprobar',
        capabilityAlguna: CAPS_FULLGLASS,
        escribe: true,
        peligrosa: true,
        advertencia: 'Aprobar el canario es decidir que el SQL se aplique a TODAS las bases restantes. El '
            + 'canario existe justamente para que una persona mire el resultado sobre UNA base antes de '
            + 'seguir. Leé el detalle que sigue antes de confirmar.',
        descripcion: 'Aprueba el canario de un trabajo y libera el resto de las bases. Trae el resultado del canario y se lo muestra a la persona antes de pedirle la confirmación.',
        metodo: 'POST',
        path: '/mantenimiento/trabajos/{id}/aprobar',
        entrada: { id: id('Id del trabajo en estado canario.') },
        requeridos: ['id'],
        /**
         * Trae el trabajo para poder mostrar el resultado del canario en la confirmación.
         * Sin esto la persona estaría aprobando a ciegas, que es exactamente lo que el canario
         * viene a evitar.
         * @param {object} args - Argumentos.
         * @param {Function} api - Helper de API.
         * @returns {Promise<object>} El trabajo.
         */
        contexto: async (args, api) => ({ trabajo: await api('GET', `/mantenimiento/trabajos/${args.id}`) }),
        resumir: (_d, _a, ctx) => {
            const t = ctx?.trabajo || {};
            const res = filas(t.resultados || t.detalle || []);
            const malas = res.filter(r => r.error);
            // ⚠️ `servidore`, en singular y sin tilde, es como lo nombra Sequelize al
            // singularizar «servidores». No es un error de tipeo: es la clave que llega.
            const servidor = t.servidore?.nombre || t.servidorNombre || `servidor ${t.servidorId ?? '?'}`;
            return [
                `Trabajo #${t.id ?? '?'} — ${t.tipo ?? '?'} en ${servidor}`,
                `Estado: ${t.estado ?? '?'}`,
                t.sql ? `\nSQL:\n${String(t.sql).slice(0, 600)}` : '',
                t.comando ? `\nComando:\n${String(t.comando).slice(0, 300)}` : '',
                `\nResultado del canario (${res.length} base(s) corrida(s)):\n${res.length ? muestra(res.map(r => `${r.sitio || r.base || '?'}: ${r.error ? `🔴 ${r.error}` : `✓ ${r.filasAfectadas ?? 0} fila(s)`}`)) : '  (sin detalle)'}`,
                t.error ? `\n🔴 Error del trabajo: ${String(t.error).slice(0, 300)}` : '',
                t.salida ? `\nSalida:\n${String(t.salida).slice(0, 400)}` : '',
                malas.length ? `\n🔴 ${malas.length} base(s) con error. Aprobar igual aplica el SQL al resto.` : '',
                t.estado !== 'canario'
                    ? `\n⚠️ Este trabajo NO está esperando aprobación (está en "${t.estado}"). Aprobarlo probablemente no haga nada o dé error.`
                    : '',
                '\nAl aprobar, el SQL se aplica a TODAS las bases restantes del servidor.'
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'fullglass_trabajo_cancelar',
        capabilityAlguna: CAPS_FULLGLASS,
        escribe: true,
        descripcion: 'Frena un trabajo que el agente todavía no tomó. No es peligroso —cancelar es el lado seguro— así que no pide confirmación. Lo ya aplicado en el servidor no se revierte.',
        metodo: 'POST',
        path: '/mantenimiento/trabajos/{id}/cancelar',
        entrada: { id: id('Id del trabajo.') },
        requeridos: ['id']
    },
    {
        nombre: 'fullglass_servidor_bases',
        capability: 'servidores:bd-ejecutar',
        escribe: false,
        descripcion: 'Inventario de clientes/bases que el agente encontró en un servidor. Sirve para elegir a mano a qué clientes apuntar antes de lanzar un SQL. ⚠️ No trae credenciales: las de los clientes nunca salen del servidor.',
        metodo: 'GET',
        path: '/mantenimiento/servidores/{id}/sitios',
        entrada: { id: id('Id del servidor.') },
        requeridos: ['id']
    },
    {
        nombre: 'fullglass_config_bd',
        capability: 'servidores:bd-config',
        escribe: true,
        peligrosa: true,
        advertencia: 'Define QUÉ CARPETA recorre el agente para encontrar los clientes de ese servidor. '
            + 'Apuntarla mal hace que el SQL masivo corra contra el conjunto equivocado de bases — o contra '
            + 'ninguna, y ahí el error es silencioso. `claveRama` es la key del config_site.php de la que el '
            + 'agente lee la rama de cada cliente: cambiarla deja la columna «Rama» en blanco en todo el '
            + 'servidor.',
        descripcion: 'Configura dónde busca el agente los clientes de un servidor FullGlass. Capability PROPIA (`servidores:bd-config`), separada de `servidores:update`: estos campos NO se pueden tocar por el PUT del servidor aunque se manden. Pide confirmación de la persona.',
        metodo: 'PUT',
        path: '/mantenimiento/servidores/{id}/config-bd',
        entrada: {
            id: id('Id del servidor.'),
            rutaSitios: texto('Carpeta que recorre el agente buscando clientes (ej. /home).'),
            claveRama: texto('Key del config_site.php donde está la rama. Default: branch.')
        },
        requeridos: ['id', 'rutaSitios'],
        contexto: async (args, api) => {
            try { return { servidor: await api('GET', `/mantenimiento/servidores/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const sv = ctx?.servidor || {};
            return [
                `Servidor: ${sv.nombre || `id ${a.id}`}`,
                sv.rutaSitios ? `Carpeta actual: ${sv.rutaSitios}` : '(sin carpeta configurada)',
                `Carpeta nueva:  ${a.rutaSitios}`,
                a.claveRama ? `Clave de rama: ${a.claveRama}` : '',
                '\n⚠️ Define contra qué bases va a correr el SQL masivo de este servidor.'
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'fullglass_config_deploy',
        capability: 'servidores:deploy-config',
        escribe: true,
        peligrosa: true,
        advertencia: '🔴 Estos comandos CORREN COMO ROOT en el VPS del cliente. Quien los edita puede hacer '
            + 'cualquier cosa ahí adentro — por eso configurarlos es una capability distinta de ejecutarlos. '
            + 'Leé el comando carácter por carácter antes de confirmar.',
        descripcion: 'Configura los comandos de deploy y de cambio de rama de un servidor FullGlass. `comandoCambiarRama` es un OVERRIDE opcional: por defecto la app usa el script que ella misma distribuye. Los marcadores {sitio} y {rama} se entrecomillan al resolver. Capability PROPIA (`servidores:deploy-config`). Pide confirmación de la persona.',
        metodo: 'PUT',
        path: '/mantenimiento/servidores/{id}/config-deploy',
        entrada: {
            id: id('Id del servidor.'),
            comandoDeployProd: texto('Comando para desplegar producción.'),
            comandoDeployDev: texto('Comando para desplegar desarrollo.'),
            comandoCambiarRama: texto('Override del script de cambio de rama. Marcadores {sitio} y {rama}. Vacío = usa el que distribuye la app.')
        },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { servidor: await api('GET', `/mantenimiento/servidores/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const sv = ctx?.servidor || {};
            const linea = (etiqueta, v) => (v === undefined ? '' : `${etiqueta}: ${v || '(se vacía)'}`);
            return [
                `Servidor: ${sv.nombre || `id ${a.id}`}`,
                '\nComandos que van a correr COMO ROOT en ese VPS:',
                linea('  producción ', a.comandoDeployProd),
                linea('  desarrollo ', a.comandoDeployDev),
                linea('  cambio rama', a.comandoCambiarRama)
            ].filter(Boolean).join('\n');
        }
    }
];
