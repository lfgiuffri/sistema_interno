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
    },

    // ─── Tareas: listas (ABM completo) y bajas ─────────────────────────────────
    {
        nombre: 'tareas_editar_lista',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Renombra una lista o le cambia la descripción. El nombre es único por espacio.',
        metodo: 'PUT',
        path: '/tareas/espacios/{eid}/listas/{lid}',
        entrada: {
            eid: id('Id del espacio.'),
            lid: id('Id de la lista.'),
            nombre: texto('Nombre.'),
            descripcion: texto('Para qué es.')
        },
        requeridos: ['eid', 'lid']
    },
    {
        nombre: 'tareas_activar_lista',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Archiva o desarchiva una lista (activo). Reversible con la misma llamada.',
        metodo: 'PATCH',
        path: '/tareas/espacios/{eid}/listas/{lid}/active',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.') },
        requeridos: ['eid', 'lid']
    },
    {
        nombre: 'tareas_restaurar_lista',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Recupera una lista ELIMINADA, con sus tareas.',
        metodo: 'PATCH',
        path: '/tareas/espacios/{eid}/listas/{lid}/restore',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista eliminada.') },
        requeridos: ['eid', 'lid']
    },
    {
        nombre: 'tareas_ordenar',
        capability: 'tareas:update',
        escribe: true,
        descripcion: 'Fija el ORDEN MANUAL de las tareas de una lista: mandá los ids en el orden deseado. ⚠️ Las completadas NO se ordenan: viven al fondo por su estado y el servidor las descarta. Mandá la lista COMPLETA de pendientes, no un subconjunto: ordenar un recorte deja las que no mandaste intercaladas de cualquier manera.',
        metodo: 'PATCH',
        path: '/tareas/espacios/{eid}/listas/{lid}/orden',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.'), ids: ids('Ids de las tareas, en el orden deseado.') },
        requeridos: ['eid', 'lid', 'ids']
    },
    {
        nombre: 'tareas_eliminar_lista',
        capability: 'tareas:update',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina la lista. El backend la RECHAZA con 409 si todavía tiene tareas: primero hay '
            + 'que moverlas o eliminarlas. Es baja lógica y se puede restaurar.',
        descripcion: 'Elimina una lista vacía (baja lógica). 409 si tiene tareas. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/tareas/espacios/{eid}/listas/{lid}',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.') },
        requeridos: ['eid', 'lid'],
        resumir: (_d, a) => `Se elimina la lista #${a.lid} del espacio ${a.eid}. Es baja lógica: se restaura con tareas_restaurar_lista.`
    },
    {
        nombre: 'tareas_eliminar',
        capability: 'tareas:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina la tarea con su historial, comentarios y adjuntos. Es baja lógica, pero no hay '
            + 'pantalla para recuperarla: en la práctica desaparece. Si la tarea venía de una incidencia del '
            + 'portal, el reclamo del cliente queda DESVINCULADO (no se borra) y deja de seguir el estado.',
        descripcion: 'Elimina una tarea. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/tareas/{id}',
        entrada: { id: id('Id de la tarea.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { tarea: await api('GET', `/tareas/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const t = ctx?.tarea?.tarea || ctx?.tarea || {};
            return [
                `Tarea #${a.id}: ${t.nombre || '?'}`,
                t.estado ? `Estado: ${t.estado}` : '',
                t.asignado?.name ? `Asignada a: ${t.asignado.name}` : ''
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'tareas_lote_eliminar',
        capability: 'tareas:delete',
        escribe: true,
        peligrosa: true,
        advertencia: '🔴 Elimina VARIAS tareas de una vez, en una transacción. Borrar en masa es la forma más '
            + 'barata de perder trabajo ajeno: revisá la lista de abajo tarea por tarea antes de confirmar.',
        descripcion: 'Elimina varias tareas. Va por POST y no por DELETE porque los ids van en el body. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/tareas/lote/eliminar',
        entrada: { ids: ids('Ids de las tareas a eliminar.') },
        requeridos: ['ids'],
        contexto: async (args, api) => {
            const tareas = [];
            // Se leen de a una para poder NOMBRARLAS en la confirmación: «se borran 14 tareas»
            // no es información suficiente para decidir.
            for (const tid of (args.ids || []).slice(0, 30)) {
                try {
                    const t = await api('GET', `/tareas/${tid}`);
                    tareas.push({ id: tid, nombre: (t?.tarea || t)?.nombre || '?', estado: (t?.tarea || t)?.estado });
                } catch { tareas.push({ id: tid, nombre: '(no se pudo leer)' }); }
            }
            return { tareas, truncado: (args.ids || []).length > 30 };
        },
        resumir: (_d, a, ctx) => {
            const ts = ctx?.tareas || [];
            const lista = ts.map(t => `  · #${t.id} ${t.nombre}${t.estado ? ` [${t.estado}]` : ''}`).join('\n');
            return `Se eliminan ${a.ids.length} tarea(s):\n${lista}${ctx?.truncado ? '\n  · … (solo se listaron las primeras 30)' : ''}`;
        }
    },
    {
        nombre: 'tareas_eliminar_comentario',
        capability: 'tareas:read',
        escribe: true,
        descripcion: 'Borra un comentario. Solo se puede borrar el PROPIO, salvo que seas administrador. Pide `tareas:read` y no una capability de borrado porque comentar es participar, no administrar.',
        metodo: 'DELETE',
        path: '/tareas/comentarios/{id}',
        entrada: { id: id('Id del comentario.') },
        requeridos: ['id']
    },

    // ─── Incidencias: alta, edición y baja ─────────────────────────────────────
    {
        nombre: 'incidencias_crear',
        capability: 'incidencias:create',
        escribe: true,
        descripcion: 'Carga una incidencia EN NOMBRE de un cliente (lo normal es que la cargue el cliente desde el portal). La descripción es TEXTO PLANO, no HTML. El alta avisa al equipo por campana, socket y push a quienes tengan `incidencias:read`, y puede dispararle un mail al cliente según cómo tenga configurados sus avisos.',
        metodo: 'POST',
        path: '/incidencias',
        entrada: {
            clienteId: id('Cliente que reporta.'),
            titulo: texto('Título del reclamo.'),
            descripcion: texto('Descripción en texto plano.'),
            servicioId: id('Servicio al que aplica. Puede omitirse: siempre existe «Consulta general».')
        },
        requeridos: ['clienteId', 'titulo']
    },
    {
        nombre: 'incidencias_editar',
        capability: 'incidencias:update',
        escribe: true,
        descripcion: 'Edita el título, la descripción o el servicio de una incidencia. ⚠️ NO cambia el estado: para eso está incidencias_cambiar_estado, que es una capability aparte porque el estado es lo que le dispara el mail al cliente.',
        metodo: 'PUT',
        path: '/incidencias/{id}',
        entrada: {
            id: id('Id de la incidencia.'),
            titulo: texto('Título.'),
            descripcion: texto('Descripción en texto plano.'),
            servicioId: id('Servicio.')
        },
        requeridos: ['id', 'titulo']
    },
    {
        nombre: 'incidencias_servicios_del_cliente',
        capability: 'incidencias:read',
        escribe: false,
        descripcion: 'Servicios sobre los que un cliente puede reportar: se derivan de sus abonos ACTIVOS y sus proyectos. ⚠️ Puede dar VACÍO legítimamente (los abonos nacen inactivos), y por eso el servicio es opcional en el alta.',
        metodo: 'GET',
        path: '/incidencias/servicios/{clienteId}',
        entrada: { clienteId: id('Id del cliente.') },
        requeridos: ['clienteId']
    },
    {
        nombre: 'incidencias_eliminar',
        capability: 'incidencias:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina el reclamo de un cliente. Si tenía una tarea vinculada, la TAREA no se borra: '
            + 'queda sin incidencia. El cliente deja de verla en su portal.',
        descripcion: 'Elimina una incidencia. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/incidencias/{id}',
        entrada: { id: id('Id de la incidencia.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { inc: await api('GET', `/incidencias/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const i = ctx?.inc?.incidencia || ctx?.inc || {};
            return `Incidencia #${a.id}: ${i.titulo || '?'}\nCliente: ${i.cliente?.nombre || '?'} · Estado: ${i.estado || '?'}`;
        }
    },

    // ─── Documentación: listas y documentos ────────────────────────────────────
    {
        nombre: 'documentacion_crear_lista',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Crea una lista dentro de un espacio de documentación.',
        metodo: 'POST',
        path: '/documentacion/espacios/{eid}/listas',
        entrada: { eid: id('Id del espacio de documentación.'), nombre: texto('Título de la lista.'), descripcion: texto('Para qué es.') },
        requeridos: ['eid', 'nombre']
    },
    {
        nombre: 'documentacion_editar_lista',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Renombra una lista de documentación o le cambia la descripción.',
        metodo: 'PUT',
        path: '/documentacion/espacios/{eid}/listas/{lid}',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.'), nombre: texto('Título.'), descripcion: texto('Descripción.') },
        requeridos: ['eid', 'lid']
    },
    {
        nombre: 'documentacion_activar_lista',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Archiva o desarchiva una lista de documentación.',
        metodo: 'PATCH',
        path: '/documentacion/espacios/{eid}/listas/{lid}/active',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.') },
        requeridos: ['eid', 'lid']
    },
    {
        nombre: 'documentacion_restaurar_lista',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Recupera una lista de documentación eliminada.',
        metodo: 'PATCH',
        path: '/documentacion/espacios/{eid}/listas/{lid}/restore',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.') },
        requeridos: ['eid', 'lid']
    },
    {
        nombre: 'documentacion_eliminar_lista',
        capability: 'documentacion:update',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina la lista de documentación. Es baja lógica y se restaura, pero sus documentos '
            + 'dejan de estar a la vista.',
        descripcion: 'Elimina una lista de documentación. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/documentacion/espacios/{eid}/listas/{lid}',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.') },
        requeridos: ['eid', 'lid'],
        resumir: (_d, a) => `Se elimina la lista de documentación #${a.lid}. Se restaura con documentacion_restaurar_lista.`
    },
    {
        nombre: 'documentacion_ordenar_listas',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Fija el orden manual de las listas de un espacio. Mandá los ids en el orden deseado.',
        metodo: 'PATCH',
        path: '/documentacion/espacios/{eid}/listas/orden',
        entrada: { eid: id('Id del espacio.'), ids: ids('Ids de las listas, en el orden deseado.') },
        requeridos: ['eid', 'ids']
    },
    {
        nombre: 'documentacion_ordenar_documentos',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Fija el orden manual de los documentos de una lista. Mandá los ids en el orden deseado.',
        metodo: 'PATCH',
        path: '/documentacion/espacios/{eid}/listas/{lid}/documentos/orden',
        entrada: { eid: id('Id del espacio.'), lid: id('Id de la lista.'), ids: ids('Ids de los documentos, en orden.') },
        requeridos: ['eid', 'lid', 'ids']
    },
    {
        nombre: 'documentacion_mover',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Mueve un documento a otro espacio y lista. Hay que mandar los DOS: espacio y lista destino.',
        metodo: 'PATCH',
        path: '/documentacion/documentos/{id}/mover',
        entrada: { id: id('Id del documento.'), docEspacioId: id('Espacio destino.'), docListaId: id('Lista destino.') },
        requeridos: ['id', 'docEspacioId', 'docListaId']
    },
    {
        nombre: 'documentacion_restaurar_version',
        capability: 'documentacion:update',
        escribe: true,
        descripcion: 'Restaura una versión anterior de un documento. ⚠️ NO pierde nada: el estado VIGENTE se archiva como una versión más antes de restaurar, así que el historial sigue siendo append-only y se puede volver.',
        metodo: 'POST',
        path: '/documentacion/documentos/{id}/versiones/{vid}/restaurar',
        entrada: { id: id('Id del documento.'), vid: id('Id de la versión a restaurar.') },
        requeridos: ['id', 'vid']
    },
    {
        nombre: 'documentacion_eliminar',
        capability: 'documentacion:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina el documento con su historial de versiones y sus adjuntos. Es baja lógica, pero '
            + 'no hay pantalla para recuperarlo.',
        descripcion: 'Elimina un documento. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/documentacion/documentos/{id}',
        entrada: { id: id('Id del documento.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { doc: await api('GET', `/documentacion/documentos/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const d = ctx?.doc?.documento || ctx?.doc || {};
            return `Documento #${a.id}: ${d.titulo || '?'}\nSe elimina con su historial de versiones.`;
        }
    },

    // ─── Espacios de DOCUMENTACIÓN (son propios, distintos de los de tareas) ───
    {
        nombre: 'doc_espacios_listar',
        capability: 'doc-espacios:read',
        escribe: false,
        descripcion: 'ABM de los espacios de DOCUMENTACIÓN, con conteos y resumen de accesos. ⚠️ Son espacios PROPIOS del módulo: no son los mismos que los de tareas, y sus accesos se administran aparte justamente porque la documentación puede tener recortes distintos a los tableros.',
        metodo: 'GET',
        path: '/documentacion/admin/espacios'
    },
    {
        nombre: 'doc_espacios_crear',
        capability: 'doc-espacios:create',
        escribe: true,
        descripcion: 'Crea un espacio de documentación. Quien lo crea queda con acceso total; los administradores entran por su rol.',
        metodo: 'POST',
        path: '/documentacion/admin/espacios',
        entrada: { nombre: texto('Nombre.'), descripcion: texto('Para qué es.'), activo: bool('Si nace activo.') },
        requeridos: ['nombre']
    },
    {
        nombre: 'doc_espacios_editar',
        capability: 'doc-espacios:update',
        escribe: true,
        descripcion: 'Edita un espacio de documentación.',
        metodo: 'PUT',
        path: '/documentacion/admin/espacios/{id}',
        entrada: { id: id('Id del espacio.'), nombre: texto('Nombre.'), descripcion: texto('Descripción.'), activo: bool('Activo.') },
        requeridos: ['id', 'nombre']
    },
    {
        nombre: 'doc_espacios_activar',
        capability: 'doc-espacios:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva un espacio de documentación.',
        metodo: 'PATCH',
        path: '/documentacion/admin/espacios/{id}/active',
        entrada: { id: id('Id del espacio.') },
        requeridos: ['id']
    },
    {
        nombre: 'doc_espacios_restaurar',
        capability: 'doc-espacios:update',
        escribe: true,
        descripcion: 'Recupera un espacio de documentación eliminado.',
        metodo: 'PATCH',
        path: '/documentacion/admin/espacios/{id}/restore',
        entrada: { id: id('Id del espacio.') },
        requeridos: ['id']
    },
    {
        nombre: 'doc_espacios_eliminar',
        capability: 'doc-espacios:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina el espacio de documentación con sus listas y documentos. Es baja lógica y se '
            + 'restaura, pero toda la documentación que contiene deja de estar a la vista.',
        descripcion: 'Elimina un espacio de documentación. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/documentacion/admin/espacios/{id}',
        entrada: { id: id('Id del espacio.') },
        requeridos: ['id'],
        resumir: (_d, a) => `Se elimina el espacio de documentación #${a.id}, con sus listas y documentos.`
    },
    {
        nombre: 'doc_espacios_accesos_ver',
        capability: 'doc-espacios:asignar-usuarios',
        escribe: false,
        descripcion: 'EJE ESPACIO de la matriz de documentación: quiénes acceden a este espacio y con qué permiso. Los administradores no aparecen: entran por su rol.',
        metodo: 'GET',
        path: '/documentacion/admin/espacios/{id}/accesos',
        entrada: { id: id('Id del espacio.') },
        requeridos: ['id']
    },
    {
        nombre: 'doc_espacios_accesos_set',
        capability: 'doc-espacios:asignar-usuarios',
        escribe: true,
        descripcion: 'EJE ESPACIO: reemplaza la lista COMPLETA de accesos a este espacio de documentación. Quien no esté, pierde el acceso. Leé primero doc_espacios_accesos_ver y mandá la lista entera. Cada eje reemplaza solo lo suyo.',
        metodo: 'PUT',
        path: '/documentacion/admin/espacios/{id}/accesos',
        entrada: {
            id: id('Id del espacio.'),
            accesos: {
                type: 'array',
                description: 'Lista COMPLETA de accesos.',
                items: {
                    type: 'object',
                    properties: {
                        userId: { type: 'integer', minimum: 1, description: 'Id del usuario.' },
                        ver: { type: 'boolean', description: 'Puede ver.' },
                        editar: { type: 'boolean', description: 'Puede editar.' }
                    },
                    required: ['userId', 'ver', 'editar']
                }
            }
        },
        requeridos: ['id', 'accesos']
    },
    {
        nombre: 'doc_espacios_de_usuario_ver',
        capability: 'doc-espacios:asignar-usuarios',
        escribe: false,
        descripcion: 'EJE USUARIO de la matriz de documentación: a qué espacios accede esta persona.',
        metodo: 'GET',
        path: '/documentacion/admin/usuarios/{userId}/espacios',
        entrada: { userId: id('Id del usuario.') },
        requeridos: ['userId']
    },
    {
        nombre: 'doc_espacios_de_usuario_set',
        capability: 'doc-espacios:asignar-usuarios',
        escribe: true,
        descripcion: 'EJE USUARIO: reemplaza la lista COMPLETA de espacios de documentación de esta persona. Leé primero doc_espacios_de_usuario_ver. Cada eje reemplaza solo lo suyo.',
        metodo: 'PUT',
        path: '/documentacion/admin/usuarios/{userId}/espacios',
        entrada: {
            userId: id('Id del usuario.'),
            espacios: {
                type: 'array',
                description: 'Lista COMPLETA de espacios.',
                items: {
                    type: 'object',
                    properties: {
                        docEspacioId: { type: 'integer', minimum: 1, description: 'Id del espacio de documentación.' },
                        ver: { type: 'boolean', description: 'Puede verlo.' },
                        editar: { type: 'boolean', description: 'Puede editar en él.' }
                    },
                    required: ['docEspacioId', 'ver', 'editar']
                }
            }
        },
        requeridos: ['userId', 'espacios']
    }
];
