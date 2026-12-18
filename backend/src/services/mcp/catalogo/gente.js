/**
 * Sistema Interno MCP — Catálogo de GENTE: empleados, vacaciones y sueldos.
 *
 * Son los datos más sensibles del sistema (CUIL, domicilio, remuneraciones), pero el recorte
 * no lo decide esta capa: lo decide el rol de quien usa el MCP. Sin `empleados:read` no
 * aparece ninguna de estas herramientas; sin `sueldos:read` no aparecen las de plata aunque
 * sí las de la ficha. Es el mismo corte que ya hace el menú del sistema.
 *
 * Qué NO está, a propósito:
 *  - `POST /sueldos/actualizar` (aumento por % a TODA la nómina) y su preview.
 *  - `POST /sueldos/aumentos` (aumentos programados multi-mes), que PISA meses ya cargados.
 *  - `PUT /sueldos/planificacion` (la grilla de pagos completa).
 *  - Todos los DELETE.
 * Las tres primeras son masivas y tienen preview→aplicar en pantalla: el preview, con la
 * lista de a quién le toca cuánto y qué se pisa, es la parte que importa y no sobrevive a
 * un resumen en prosa.
 */

import { abmCatalogo, bool, fecha, id, numero, texto } from './_tipos.js';

/** @type {import('./_tipos.js').EntradaCatalogo[]} */
export default [
    // ─── Empleados ─────────────────────────────────────────────────────────────
    {
        nombre: 'empleados_listar',
        capability: 'empleados:read',
        escribe: false,
        descripcion: 'Nómina de empleados con su categoría y áreas.',
        metodo: 'GET',
        path: '/empleados'
    },
    {
        nombre: 'empleados_ver',
        capability: 'empleados:read',
        escribe: false,
        descripcion: 'Ficha completa de un empleado, incluido el estado de sus VACACIONES: los días otorgados por año, lo consumido y el disponible. El motor consume siempre del bucket más viejo primero, los días son corridos e inclusive, un grant vige el año siguiente y vence a los dos años.',
        metodo: 'GET',
        path: '/empleados/{id}',
        entrada: { id: id('Id del empleado.') },
        requeridos: ['id']
    },
    {
        nombre: 'empleados_crear',
        capability: 'empleados:create',
        escribe: true,
        descripcion: 'Da de alta un empleado. La categoría Freelance NO genera vacaciones. Las áreas se mandan como lista de ids y REEMPLAZAN por completo las que tuviera.',
        metodo: 'POST',
        path: '/empleados',
        entrada: {
            nombre: texto('Nombre y apellido.'),
            dni: texto('DNI.'),
            cuil: texto('CUIL.'),
            email: texto('Email.'),
            telefono: texto('Teléfono.'),
            domicilio: texto('Domicilio.'),
            nacionalidad: texto('Nacionalidad.'),
            estadoCivil: texto('Estado civil.'),
            fechaNacimiento: fecha('Nacimiento'),
            fechaIngreso: fecha('Ingreso — define desde cuándo corre todo lo demás'),
            categoria: texto('Categoría (Freelance no genera vacaciones).'),
            areas: { type: 'array', items: { type: 'integer' }, description: 'Ids de áreas. Reemplazan por completo las anteriores.' },
            cargasFamiliares: { type: 'integer', description: 'Cantidad de cargas de familia.' },
            vacDiasAnuales: { type: 'integer', description: 'Días de vacaciones por año, si pisa el default de la categoría.' },
            generaAguinaldo: { type: 'boolean', description: 'Si cobra aguinaldo (SAC). Aparece en la planificación de mayo y noviembre, que se pagan en junio y diciembre. No se deriva de la categoría: lo decide la empresa.' },
            observaciones: texto('Notas.')
        },
        requeridos: ['nombre']
    },
    {
        nombre: 'empleados_editar',
        capability: 'empleados:update',
        escribe: true,
        descripcion: '⚠️ REEMPLAZO COMPLETO: valida como un alta y pisa todos los campos. Leé primero con empleados_ver y reenviá todo. `areas` reemplaza la lista entera: si mandás una sola, las demás se van.',
        metodo: 'PUT',
        path: '/empleados/{id}',
        entrada: {
            id: id('Id del empleado.'),
            nombre: texto('Nombre y apellido.'),
            dni: texto('DNI.'),
            cuil: texto('CUIL.'),
            email: texto('Email.'),
            telefono: texto('Teléfono.'),
            domicilio: texto('Domicilio.'),
            nacionalidad: texto('Nacionalidad.'),
            estadoCivil: texto('Estado civil.'),
            fechaNacimiento: fecha('Nacimiento'),
            fechaIngreso: fecha('Ingreso'),
            categoria: texto('Categoría.'),
            areas: { type: 'array', items: { type: 'integer' }, description: 'Ids de áreas — REEMPLAZAN la lista entera.' },
            cargasFamiliares: { type: 'integer', description: 'Cargas de familia.' },
            vacDiasAnuales: { type: 'integer', description: 'Días de vacaciones por año. ⚠️ Si no lo mandás vuelve a 14: el PUT es reemplazo completo.' },
            generaAguinaldo: { type: 'boolean', description: 'Si cobra aguinaldo (SAC). ⚠️ Si no lo mandás queda en false: el PUT es reemplazo completo.' },
            observaciones: texto('Notas.')
        },
        requeridos: ['id', 'nombre']
    },

    // ─── Vacaciones ────────────────────────────────────────────────────────────
    {
        nombre: 'vacaciones_registrar_toma',
        capability: 'vacaciones:manage',
        escribe: true,
        descripcion: 'Registra un período de vacaciones tomado. Los días son CORRIDOS e inclusive (del 1 al 10 son 10 días). El servidor valida el solapamiento con otras tomas y recalcula el sobregiro; consume del bucket de días más viejo que siga vigente.',
        metodo: 'POST',
        path: '/empleados/{id}/vacaciones/tomas',
        entrada: {
            id: id('Id del empleado.'),
            fechaDesde: fecha('Primer día'),
            fechaHasta: fecha('Último día (inclusive)'),
            observacion: texto('Nota opcional.')
        },
        requeridos: ['id', 'fechaDesde', 'fechaHasta']
    },
    {
        nombre: 'vacaciones_asignar_dias',
        capability: 'vacaciones:manage',
        escribe: true,
        descripcion: 'Fija cuántos días de vacaciones le corresponden a un empleado en un año (override del cálculo automático). Rige el año siguiente y vence a los dos años.',
        metodo: 'PUT',
        path: '/empleados/{id}/vacaciones/asignacion',
        entrada: {
            id: id('Id del empleado.'),
            anio: { type: 'integer', description: 'Año del otorgamiento.' },
            dias: { type: 'integer', minimum: 0, description: 'Días otorgados.' }
        },
        requeridos: ['id', 'anio', 'dias']
    },

    // ─── Sueldos ───────────────────────────────────────────────────────────────
    {
        nombre: 'sueldos_listar',
        capability: 'sueldos:read',
        escribe: false,
        descripcion: 'Sueldo VIGENTE de cada empleado. No sale de una columna: se calcula sobre el historial tomando el último registro con fecha ≤ fin de mes (desempate por fecha DESC e id DESC), y el primer registro se extiende hacia atrás.',
        metodo: 'GET',
        path: '/sueldos'
    },
    {
        nombre: 'sueldos_historial',
        capability: 'sueldos:historial',
        escribe: false,
        descripcion: 'Historial de cambios de sueldo de un empleado. Es una capability aparte de sueldos:read: ver cuánto cobra hoy y ver toda su progresión no son lo mismo.',
        metodo: 'GET',
        path: '/sueldos/{empleadoId}/historial',
        entrada: { empleadoId: id('Id del empleado.') },
        requeridos: ['empleadoId']
    },
    {
        nombre: 'sueldos_fijar',
        capability: 'sueldos:update',
        escribe: true,
        descripcion: '⚠️ Cambia el sueldo de UN empleado y deja un registro en su historial. Es la edición individual, equivalente a la inline de la pantalla de Sueldos: no se compara contra nada ni hay preview. Los aumentos por porcentaje a toda la nómina y los aumentos programados NO están en el MCP — se hacen desde la pantalla, que muestra a quién le toca cuánto antes de aplicar.',
        metodo: 'PUT',
        path: '/sueldos/{empleadoId}',
        entrada: {
            empleadoId: id('Id del empleado.'),
            sueldo: numero('Nuevo sueldo.')
        },
        requeridos: ['empleadoId', 'sueldo']
    },
    {
        nombre: 'sueldos_planificacion',
        capability: 'planificacion:read',
        escribe: false,
        descripcion: 'Grilla de planificación de pagos empleado × cuenta para un mes. Si no se pide mes, toma el actual; las celdas arrancan copiadas del mes anterior. Solo empleados activos × cuentas activas. La escritura de la grilla no está en el MCP.',
        metodo: 'GET',
        path: '/sueldos/planificacion',
        entrada: {
            anio: { type: 'integer', description: 'Año.' },
            mes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes.' }
        }
    },
    {
        nombre: 'sueldos_cuentas',
        capability: 'cuentas:read',
        escribe: false,
        descripcion: 'Cuentas de pago con las que se liquidan los sueldos.',
        metodo: 'GET',
        path: '/sueldos/cuentas',
        entrada: { activo: bool('Filtrar por activa.') }
    },
    {
        nombre: 'empleados_activar',
        capability: 'empleados:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva un empleado. ⚠️ Un empleado inactivo desaparece de la planificación de pagos y de la serie de sueldos del gráfico — la ficha no tiene fecha de egreso, así que desactivar es la forma de marcar que ya no está.',
        metodo: 'PATCH',
        path: '/empleados/{id}/active',
        entrada: { id: id('Id del empleado.') },
        requeridos: ['id']
    },
    {
        nombre: 'empleados_eliminar',
        capability: 'empleados:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina la ficha del empleado. El backend lo RECHAZA con 409 si tiene datos asociados '
            + '(sueldos, vacaciones, pagos). Para alguien que dejó la empresa lo correcto casi siempre es '
            + 'DESACTIVARLO, no borrarlo: eliminar le saca el historial a los números de los años anteriores.',
        descripcion: 'Elimina un empleado (baja lógica). 409 si tiene datos. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/empleados/{id}',
        entrada: { id: id('Id del empleado.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { emp: await api('GET', `/empleados/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const e = ctx?.emp?.empleado || ctx?.emp || {};
            return `Empleado #${a.id}: ${e.nombre || '?'}\n\n⚠️ Si dejó la empresa, empleados_activar (desactivar) conserva el historial.`;
        }
    },
    {
        nombre: 'vacaciones_eliminar_toma',
        capability: 'vacaciones:manage',
        escribe: true,
        descripcion: 'Borra un período de vacaciones registrado (se cargó por error). Los días vuelven al bucket del que salieron y el disponible se recalcula solo — no está persistido, se deriva.',
        metodo: 'DELETE',
        path: '/empleados/{id}/vacaciones/tomas/{tomaId}',
        entrada: { id: id('Id del empleado.'), tomaId: id('Id de la toma.') },
        requeridos: ['id', 'tomaId']
    },
    {
        nombre: 'sueldos_planificacion_guardar',
        capability: 'planificacion:manage',
        escribe: true,
        peligrosa: true,
        advertencia: 'Guarda la grilla COMPLETA de planificación de pagos de ese mes: lo que mandes REEMPLAZA '
            + 'lo que había. Leé primero con sueldos_planificacion y mandá la grilla entera — una celda que '
            + 'no mandes se pierde. Un monto en 0 BORRA esa celda.',
        descripcion: 'Guarda la planificación de pagos de un mes (empleado × cuenta) y los disponibles por cuenta. Pide confirmación de la persona.',
        metodo: 'PUT',
        path: '/sueldos/planificacion',
        entrada: {
            anio: { type: 'integer', minimum: 2000, maximum: 2100, description: 'Año.' },
            mes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes.' },
            celdas: {
                type: 'array',
                description: 'Grilla COMPLETA: una entrada por empleado y cuenta.',
                items: {
                    type: 'object',
                    properties: {
                        empleadoId: { type: 'integer', minimum: 1, description: 'Empleado.' },
                        cuentaId: { type: 'integer', minimum: 1, description: 'Cuenta de pago.' },
                        monto: { type: 'number', minimum: 0, description: 'Monto. 0 borra la celda.' },
                        pagado: { type: 'boolean', description: 'Si ya se pagó.' }
                    },
                    required: ['empleadoId', 'cuentaId', 'monto', 'pagado']
                }
            },
            disponibles: {
                type: 'array',
                description: 'Saldo disponible por cuenta.',
                items: {
                    type: 'object',
                    properties: {
                        cuentaId: { type: 'integer', minimum: 1, description: 'Cuenta.' },
                        monto: { type: 'number', minimum: 0, description: 'Disponible.' }
                    },
                    required: ['cuentaId', 'monto']
                }
            }
        },
        requeridos: ['anio', 'mes', 'celdas', 'disponibles'],
        resumir: (_d, a) => {
            const total = (a.celdas || []).reduce((t, c) => t + Number(c.monto || 0), 0);
            const enCero = (a.celdas || []).filter(c => Number(c.monto) === 0).length;
            return [
                `Planificación de ${String(a.mes).padStart(2, '0')}/${a.anio}`,
                `${a.celdas.length} celda(s), total $${total.toLocaleString('es-AR')}`,
                enCero ? `⚠️ ${enCero} celda(s) en 0: se BORRAN.` : '',
                '\n⚠️ Reemplaza la grilla completa del mes.'
            ].filter(Boolean).join('\n');
        }
    },

    // ─── Cuentas de pago: el ABM completo, generado ────────────────────────────
    ...abmCatalogo({
        clave: 'sueldos_cuentas', basePath: '/sueldos/cuentas', cap: 'cuentas',
        singular: 'una cuenta de pago',
        // El módulo sueldos solo expone el LISTADO de cuentas, no el detalle por id.
        sinVer: true,
        campos: { orden: { type: 'integer', description: 'Orden en la grilla de planificación.' } },
        notaBorrado: 'Una cuenta con pagos registrados no se puede eliminar.'
    })
];
