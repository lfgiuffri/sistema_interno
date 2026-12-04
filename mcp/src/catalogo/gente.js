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

import { bool, fecha, id, numero, texto } from './_tipos.js';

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
    }
];
