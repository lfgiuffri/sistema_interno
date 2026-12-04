/**
 * Sistema Interno MCP — Catálogo del módulo de TRABAJO: tareas, documentación e incidencias.
 *
 * Permiso de DOS CAPAS: estas herramientas exigen la capability (ej. `tareas:read`) y además
 * el backend verifica, tarea por tarea, el acceso al ESPACIO de trabajo. Que una herramienta
 * aparezca no significa que todos los espacios estén a la vista: un 403 acá puede ser por el
 * espacio y no por la capability.
 *
 * Qué NO está, a propósito: los DELETE (tareas, listas, documentos, comentarios, incidencias)
 * y las operaciones en lote de borrado. Borrar en masa desde un chat, donde el alcance real
 * de un filtro no se ve, es la forma más barata de perder trabajo ajeno.
 * Las listas se clonan pero no se borran; el borrado sigue siendo de la pantalla.
 */

import { bool, fecha, id, ids, opcion, texto } from './_tipos.js';

/** Estados de una tarea, de `modules/tareas/models/Tarea.js`. */
const ESTADOS_TAREA = ['abierta', 'en_progreso', 'pausada', 'en_revision', 'completada'];
/** Prioridades de una tarea (semáforo del legado). */
const PRIORIDADES = ['verde', 'amarillo', 'naranja', 'rojo'];
/** Estados de una incidencia del portal de clientes. */
const ESTADOS_INCIDENCIA = ['nueva', 'en_progreso', 'en_revision', 'resuelta'];

/** @type {import('./_tipos.js').EntradaCatalogo[]} */
export default [
    // ─── Tareas: navegación ────────────────────────────────────────────────────
    {
        nombre: 'tareas_espacios',
        capability: 'tareas:read',
        escribe: false,
        descripcion: 'Espacios de trabajo que este usuario puede ver. Es el punto de entrada: casi todo lo demás de tareas necesita un espacioId (eid).',
        metodo: 'GET',
        path: '/tareas/espacios'
    },
    {
        nombre: 'tareas_listas',
        capability: 'tareas:read',
        escribe: false,
        descripcion: 'Listas (tableros) de un espacio de trabajo, con el conteo de tareas de cada una.',
        metodo: 'GET',
        path: '/tareas/espacios/{eid}/listas',
        entrada: { eid: id('Id del espacio de trabajo.') },
        requeridos: ['eid']
    },
    {
        nombre: 'tareas_listar',
        capability: 'tareas:read',
        escribe: false,
        descripcion: 'Tareas de una lista, con 14 filtros. Por default NO trae las completadas (pasá incluirCompletadas=true para verlas). El orden es: completadas al fondo, después el orden manual (arrastrado a mano) y por último el orden automático como desempate. Para "sin asignar" usá asignadoA=-1.',
        metodo: 'GET',
        path: '/tareas/espacios/{eid}/listas/{lid}/tareas',
        entrada: {
            eid: id('Id del espacio.'),
            lid: id('Id de la lista.'),
            estado: texto(`Estado o estados separados por coma. Valores: ${ESTADOS_TAREA.join(', ')}.`),
            prioridad: texto(`Prioridad o prioridades separadas por coma. Valores: ${PRIORIDADES.join(', ')}.`),
            texto: texto('Busca en el nombre de la tarea.'),
            asignadoA: { type: 'integer', minimum: -1, description: 'Id del usuario asignado. Usá -1 para las que no tienen responsable.' },
            creadoPor: id('Id del usuario que la creó.'),
            vencDesde: fecha('Vencimiento desde'),
            vencHasta: fecha('Vencimiento hasta'),
            inicioDesde: fecha('Inicio desde'),
            inicioHasta: fecha('Inicio hasta'),
            creadaDesde: fecha('Creada desde'),
            creadaHasta: fecha('Creada hasta'),
            soloVencidas: bool('Solo las que ya pasaron su vencimiento.'),
            sinVencimiento: bool('Solo las que no tienen fecha de vencimiento.'),
            conDescripcion: bool('Incluir el HTML de la descripción en cada fila (pesado: pedilo solo si lo vas a leer).'),
            incluirCompletadas: bool('Incluir las completadas (default false).')
        },
        requeridos: ['eid', 'lid']
    },
    {
        nombre: 'tareas_ver',
        capability: 'tareas:read',
        escribe: false,
        descripcion: 'Una tarea completa: descripción, historial de cambios, comentarios y adjuntos.',
        metodo: 'GET',
        path: '/tareas/{id}',
        entrada: { id: id('Id de la tarea.') },
        requeridos: ['id']
    },
    {
        nombre: 'tareas_resumen',
        capability: 'tareas:read',
        escribe: false,
        descripcion: 'Resumen de tareas PENDIENTES por categoría (vencidas, para hoy, esta semana, sin fecha...). Se puede acotar a ciertos espacios. El filtro se interseca con los espacios visibles: un id ajeno se descarta en silencio.',
        metodo: 'GET',
        path: '/tareas/resumen',
        entrada: { e: texto('Ids de espacios separados por coma (ej. "1,4"). Omitir para ver todos los visibles.') }
    },
    {
        nombre: 'tareas_asignables',
        capability: 'tareas:read',
        escribe: false,
        descripcion: 'Usuarios a los que se les puede asignar una tarea. Útil antes de crear o reasignar, para resolver un nombre a un id.',
        metodo: 'GET',
        path: '/tareas/asignables'
    },
    {
        nombre: 'tareas_analisis',
        capability: 'tareas:analisis',
        escribe: false,
        descripcion: 'Estadísticas del módulo tareas en UNA llamada: realizadas en un período con cumplimiento contra el vencimiento, quién cerró cuánto, carga por lista, conteos por lista y por espacio, serie anual de creadas vs completadas, antigüedad de las pendientes, estancadas y pendientes por prioridad. Las fechas de cierre salen de la bitácora, no del updatedAt. Es una capability PROPIA, distinta de tareas:read, porque incluye métricas por persona.',
        metodo: 'GET',
        path: '/tareas/analisis',
        entrada: {
            desde: fecha('Inicio del período (default: el mes actual completo)'),
            hasta: fecha('Fin del período'),
            anio: { type: 'integer', description: 'Año de la serie creadas vs completadas.' },
            e: texto('Ids de espacios separados por coma; recorta TODOS los bloques.'),
            estancadas: { type: 'integer', minimum: 1, description: 'Días sin movimiento para considerar estancada una tarea (default 14).' }
        }
    },

    // ─── Tareas: escritura ─────────────────────────────────────────────────────
    {
        nombre: 'tareas_crear',
        capability: 'tareas:create',
        escribe: true,
        descripcion: 'Crea una tarea en una lista. La descripción admite HTML (se sanea en el servidor con una lista blanca). Asignar a otra persona requiere además la capability tareas:asignar y le dispara una notificación. Se puede crear la misma tarea en varias listas con listaIds.',
        metodo: 'POST',
        path: '/tareas',
        entrada: {
            nombre: texto('Título de la tarea.'),
            listaId: id('Lista donde se crea.'),
            listaIds: ids('Varias listas a la vez (en vez de listaId).'),
            descripcion: texto('Descripción en HTML.'),
            estado: opcion(ESTADOS_TAREA, 'Estado inicial (default abierta).'),
            prioridad: opcion(PRIORIDADES, 'Prioridad.'),
            asignadoA: id('Usuario responsable (ver tareas_asignables).'),
            fechaInicio: fecha('Inicio'),
            fechaVencimiento: fecha('Vencimiento')
        },
        requeridos: ['nombre']
    },
    {
        nombre: 'tareas_editar',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Edición COMPLETA de una tarea: pisa todos los campos que mandes, incluida la descripción y el estado. Si solo querés cambiar título, prioridad, fechas o responsable sin tocar la descripción, usá tareas_editar_rapida, que es un PATCH parcial de verdad.',
        metodo: 'PUT',
        path: '/tareas/{id}',
        entrada: {
            id: id('Id de la tarea.'),
            nombre: texto('Título.'),
            descripcion: texto('Descripción en HTML.'),
            estado: opcion(ESTADOS_TAREA, 'Estado.'),
            prioridad: opcion(PRIORIDADES, 'Prioridad.'),
            asignadoA: id('Responsable.'),
            fechaInicio: fecha('Inicio'),
            fechaVencimiento: fecha('Vencimiento')
        },
        requeridos: ['id', 'nombre']
    },
    {
        nombre: 'tareas_editar_rapida',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Edición parcial que NO toca la descripción ni el estado. Es la forma segura de corregir el título, la prioridad, las fechas o el responsable sin riesgo de pisar el cuerpo de la tarea.',
        metodo: 'PATCH',
        path: '/tareas/{id}/rapida',
        entrada: {
            id: id('Id de la tarea.'),
            nombre: texto('Título.'),
            prioridad: opcion(PRIORIDADES, 'Prioridad.'),
            asignadoA: id('Responsable.'),
            fechaInicio: fecha('Inicio'),
            fechaVencimiento: fecha('Vencimiento')
        },
        requeridos: ['id']
    },
    {
        nombre: 'tareas_cambiar_estado',
        capability: 'tareas:estado',
        escribe: true,
        descripcion: 'Mueve una tarea de estado. Queda en la bitácora y, si la tarea vino de una incidencia del portal, PROPAGA el estado al reclamo del cliente (y puede dispararle un mail). Ningún estado es terminal: reabrir una tarea reabre su incidencia.',
        metodo: 'PATCH',
        path: '/tareas/{id}/estado',
        entrada: { id: id('Id de la tarea.'), estado: opcion(ESTADOS_TAREA, 'Nuevo estado.') },
        requeridos: ['id', 'estado']
    },
    {
        nombre: 'tareas_mover',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Mueve una tarea a otra lista (puede ser de otro espacio, si tenés acceso a los dos). El orden manual se RESETEA: la posición era de la lista vieja y en la nueva no significa nada.',
        metodo: 'PATCH',
        path: '/tareas/{id}/mover',
        entrada: { id: id('Id de la tarea.'), listaId: id('Lista destino.') },
        requeridos: ['id', 'listaId']
    },
    {
        nombre: 'tareas_lote_estado',
        capability: 'tareas:estado',
        escribe: true,
        descripcion: 'Cambia el estado de varias tareas en una transacción. El aviso al asignado se AGRUPA: 20 tareas de la misma persona son una notificación. Pasa por las mismas reglas que de a una.',
        metodo: 'PATCH',
        path: '/tareas/lote/estado',
        entrada: { ids: ids('Ids de las tareas.'), estado: opcion(ESTADOS_TAREA, 'Nuevo estado para todas.') },
        requeridos: ['ids', 'estado']
    },
    {
        nombre: 'tareas_lote_mover',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Mueve varias tareas a otra lista en una transacción. Resetea el orden manual de todas.',
        metodo: 'PATCH',
        path: '/tareas/lote/mover',
        entrada: { ids: ids('Ids de las tareas.'), listaId: id('Lista destino.') },
        requeridos: ['ids', 'listaId']
    },
    {
        nombre: 'tareas_comentar',
        capability: 'tareas:read',
        escribe: true,
        descripcion: 'Agrega un comentario a una tarea. Admite menciones con @username, que le notifican a esa persona. Solo pide tareas:read porque comentar es parte de participar, no de administrar.',
        metodo: 'POST',
        path: '/tareas/{id}/comentarios',
        entrada: { id: id('Id de la tarea.'), texto: texto('Texto del comentario.') },
        requeridos: ['id', 'texto']
    },
    {
        nombre: 'tareas_clonar',
        capability: 'tareas:create',
        escribe: true,
        descripcion: 'Duplica una tarea con su descripción, prioridad, fechas, responsable y una copia propia de cada adjunto. La copia arranca en estado `abierta` y NO hereda historial ni comentarios. El nombre se numera solo si ya existe.',
        metodo: 'POST',
        path: '/tareas/{id}/clonar',
        entrada: { id: id('Id de la tarea a clonar.') },
        requeridos: ['id']
    },
    {
        nombre: 'tareas_crear_lista',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Crea una lista (tablero) dentro de un espacio. El nombre es único por espacio.',
        metodo: 'POST',
        path: '/tareas/espacios/{eid}/listas',
        entrada: { eid: id('Id del espacio.'), nombre: texto('Nombre de la lista.') },
        requeridos: ['eid', 'nombre']
    },
    {
        nombre: 'tareas_clonar_lista',
        capability: 'tareas:create',
        escribe: true,
        descripcion: 'Clona una lista con TODAS sus tareas — es la operación "usar esto como plantilla". Las tareas copiadas conservan su nombre y arrancan abiertas; se recorren en el orden que se ve en pantalla. Con conTareas=false clona solo la lista vacía.',
        metodo: 'POST',
        path: '/tareas/espacios/{eid}/listas/{lid}/clonar',
        entrada: {
            eid: id('Id del espacio.'),
            lid: id('Id de la lista a clonar.'),
            nombre: texto('Nombre de la copia (si se omite, se numera solo).'),
            conTareas: bool('Copiar también las tareas (default true).')
        },
        requeridos: ['eid', 'lid']
    },

    // ─── Incidencias (portal de clientes) ──────────────────────────────────────
    {
        nombre: 'incidencias_listar',
        capability: 'incidencias:read',
        escribe: false,
        descripcion: 'Reclamos cargados por los clientes desde el portal. Por default esconde las resueltas. Una incidencia con `tareaId` es DERIVADA: su estado lo manda la tarea y cambiarlo a mano no sirve.',
        metodo: 'GET',
        path: '/incidencias',
        entrada: {
            clienteId: id('Filtrar por cliente.'),
            servicioId: id('Filtrar por servicio.'),
            estado: opcion(ESTADOS_INCIDENCIA, 'Filtrar por estado.'),
            texto: texto('Busca en título y descripción.'),
            incluirCerradas: bool('Incluir las resueltas (default false).')
        }
    },
    {
        nombre: 'incidencias_ver',
        capability: 'incidencias:read',
        escribe: false,
        descripcion: 'Una incidencia con su cliente, servicio, adjuntos y la bitácora de cambios. Si no tiene tarea vinculada, trae además `borradorTarea`: el texto ya armado por el servidor para abrir la tarea.',
        metodo: 'GET',
        path: '/incidencias/{id}',
        entrada: { id: id('Id de la incidencia.') },
        requeridos: ['id']
    },
    {
        nombre: 'incidencias_cambiar_estado',
        capability: 'incidencias:estado',
        escribe: true,
        descripcion: 'Mueve el estado de una incidencia SIN tarea vinculada. ⚠️ Es lo que le dispara el mail al cliente — por eso es una capability aparte de incidencias:update. `en_revision` significa que la pelota pasó al CLIENTE (en el portal se lee "Para tu revisión") y su aviso está encendido por default. Si la incidencia tiene tarea, no uses esto: cambiá el estado de la TAREA y se propaga.',
        metodo: 'PATCH',
        path: '/incidencias/{id}/estado',
        entrada: { id: id('Id de la incidencia.'), estado: opcion(ESTADOS_INCIDENCIA, 'Nuevo estado.') },
        requeridos: ['id', 'estado']
    },
    {
        nombre: 'incidencias_crear_tarea',
        capability: ['incidencias:update', 'tareas:create'],
        escribe: true,
        descripcion: 'Convierte una incidencia en tarea y las vincula, en una sola operación atómica. A partir de ahí el estado de la incidencia lo manda la tarea. Todos los campos de la tarea son opcionales: sin nada, usa el título y el borrador que arma el servidor. `fechaVencimiento` se le copia al cliente como fecha estimada.',
        metodo: 'POST',
        path: '/incidencias/{id}/tarea',
        entrada: {
            id: id('Id de la incidencia.'),
            listaId: id('Lista donde crear la tarea.'),
            nombre: texto('Título de la tarea (default: el título del cliente).'),
            descripcion: texto('Descripción HTML (default: el borrador del servidor).'),
            prioridad: opcion(PRIORIDADES, 'Prioridad.'),
            asignadoA: id('Responsable.'),
            fechaInicio: fecha('Inicio'),
            fechaVencimiento: fecha('Vencimiento — se le muestra al cliente como fecha estimada')
        },
        requeridos: ['id']
    },

    // ─── Documentación ─────────────────────────────────────────────────────────
    {
        nombre: 'documentacion_buscar',
        capability: 'documentacion:read',
        escribe: false,
        descripcion: 'Busca en la base de conocimiento por título y contenido, acotado a los espacios de documentación visibles. Es la forma más rápida de encontrar algo sin navegar espacio por espacio.',
        metodo: 'GET',
        path: '/documentacion/buscar',
        entrada: {
            q: texto('Texto a buscar.'),
            docEspacioId: id('Acotar a un espacio de documentación.'),
            limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Máximo de resultados.' }
        },
        requeridos: ['q']
    },
    {
        nombre: 'documentacion_espacios',
        capability: 'documentacion:read',
        escribe: false,
        descripcion: 'Espacios de documentación visibles. Son PROPIOS del módulo: no son los mismos que los espacios de tareas.',
        metodo: 'GET',
        path: '/documentacion/espacios'
    },
    {
        nombre: 'documentacion_listas',
        capability: 'documentacion:read',
        escribe: false,
        descripcion: 'Listas de un espacio de documentación.',
        metodo: 'GET',
        path: '/documentacion/espacios/{eid}/listas',
        entrada: { eid: id('Id del espacio de documentación.') },
        requeridos: ['eid']
    },
    {
        nombre: 'documentacion_documentos',
        capability: 'documentacion:read',
        escribe: false,
        descripcion: 'Documentos de una lista, en su orden manual.',
        metodo: 'GET',
        path: '/documentacion/espacios/{eid}/listas/{lid}/documentos',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.') },
        requeridos: ['eid', 'lid']
    },
    {
        nombre: 'documentacion_ver',
        capability: 'documentacion:read',
        escribe: false,
        descripcion: 'Un documento con su contenido y sus adjuntos. Un documento es texto Y/O adjuntos: puede tener solo archivos.',
        metodo: 'GET',
        path: '/documentacion/documentos/{id}',
        entrada: { id: id('Id del documento.') },
        requeridos: ['id']
    },
    {
        nombre: 'documentacion_crear',
        capability: 'documentacion:create',
        escribe: true,
        descripcion: 'Crea un documento en una lista. El contenido es HTML y se sanea en el servidor.',
        metodo: 'POST',
        path: '/documentacion/documentos',
        entrada: {
            titulo: texto('Título del documento.'),
            docListaId: id('Lista donde se crea.'),
            contenido: texto('Contenido en HTML.')
        },
        requeridos: ['titulo', 'docListaId']
    },
    {
        nombre: 'documentacion_editar',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Edita un documento. Cada edición ARCHIVA la versión anterior: el historial es append-only y nada se pierde, pero tampoco se puede deshacer en silencio.',
        metodo: 'PUT',
        path: '/documentacion/documentos/{id}',
        entrada: {
            id: id('Id del documento.'),
            titulo: texto('Título.'),
            contenido: texto('Contenido en HTML.')
        },
        requeridos: ['id']
    },
    {
        nombre: 'documentacion_versiones',
        capability: 'documentacion:read',
        escribe: false,
        descripcion: 'Historial de versiones de un documento.',
        metodo: 'GET',
        path: '/documentacion/documentos/{id}/versiones',
        entrada: { id: id('Id del documento.') },
        requeridos: ['id']
    }
];
