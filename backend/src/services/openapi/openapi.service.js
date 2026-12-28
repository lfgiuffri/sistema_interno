/**
 * Sistema Interno — Generación del spec OpenAPI 3.
 *
 * Devuelve un documento OpenAPI 3 base (info, servidores, security, envelope de respuesta y
 * los endpoints de infra). Se sirve en /api/openapi.json y se renderiza con Scalar en
 * /api/docs. Los módulos feature extienden `paths` a medida que se construyen.
 */

/** Esquema reutilizable del envelope estándar de respuesta. */
const RESPONSE_ENVELOPE = {
    type: 'object',
    properties: {
        success: { type: 'boolean' },
        code: { type: 'integer' },
        message: { type: 'string' },
        timestamp: { type: 'string' },
        data: {},
        meta: { type: 'object' }
    }
};

/** Helper: define un path con respuesta envelope estándar. */
const op = (summary, tag, extra = {}) => ({
    summary,
    tags: [tag],
    responses: { '200': { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/Response' } } } } },
    ...extra
});

/** Shorthand de security con access token. */
const auth = { security: [{ accessToken: [] }] };

/**
 * Construye el documento OpenAPI 3 del Sistema Interno.
 * @returns {object} Documento OpenAPI 3.0.3.
 */
export const buildOpenApiSpec = () => ({
    openapi: '3.0.3',
    info: {
        title: `${process.env.APP_NAME || 'Sistema Interno'} API`,
        version: '1.0.0',
        description: 'API del Sistema Interno (single-tenant). Respuestas con envelope estándar { success, code, message, data, meta }.'
    },
    servers: [{ url: (process.env.PUBLIC_API_URL || 'http://localhost:3010/api'), description: 'API' }],
    components: {
        securitySchemes: {
            accessToken: { type: 'apiKey', in: 'header', name: 'x-access-token' }
        },
        schemas: { Response: RESPONSE_ENVELOPE }
    },
    tags: [
        { name: 'Auth', description: 'Login (password + MFA opcional), refresh, cambio de contraseña' },
        { name: 'Usuarios', description: 'ABM de usuarios del sistema' },
        { name: 'Roles', description: 'Roles y capabilities (permisos granulares)' },
        { name: 'Me', description: 'Contexto de sesión (usuario, módulos, capabilities)' },
        { name: 'MCP', description: 'Distribución del cliente MCP: la app reparte su propio cliente, como hace con el agente' },
        { name: 'Settings', description: 'Preferencias y configuración' },
        { name: 'Webhooks', description: 'Webhooks salientes firmados' },
        { name: 'Catálogos', description: 'Áreas, clientes, servicios y formas de facturación' },
        { name: 'Abonos', description: 'Abonos: precios, actualizaciones y facturación mensual' },
        { name: 'Proyectos', description: 'Proyectos y cobranzas en cuotas (USD, tope de presupuesto, auditoría)' },
        { name: 'Tareas', description: 'Tareas del equipo: espacios, listas, estados con historial, archivos' },
        { name: 'Empleados', description: 'Ficha del personal, vacaciones y archivos' },
        { name: 'Sueldos', description: 'Salarios: vigente por historial, aumentos, planificación y cuentas' },
        { name: 'Espacios', description: 'Espacios de trabajo: ABM y matriz de accesos por usuario (doble eje)' },
        { name: 'Documentación', description: 'Base de conocimiento: espacios propios, listas, documentos con versiones y adjuntos' },
        { name: 'Panel', description: 'Dashboard con bloques por capability' },
        { name: 'Xubio', description: 'Integración con el ERP Xubio. Fase 0: conexión, catálogos y conciliación (solo lectura)' },
        { name: 'Mantenimiento', description: 'Monitoreo de servidores (métricas del agente, umbrales) y de sitios web (disponibilidad, dominio, certificado)' }
    ],
    paths: {
        '/auth/signin': { post: op('Login con usuario/contraseña', 'Auth') },
        '/auth/refresh': { post: op('Refrescar access token', 'Auth') },
        '/auth/change-password': { post: op('Cambiar la contraseña propia (step-up)', 'Auth', auth) },
        '/auth/mfa/login': { post: op('2do factor (TOTP/backup) tras signin con MFA', 'Auth') },
        '/auth/mfa/status': { get: op('Estado del 2FA del usuario logueado ({ mfaEnabled })', 'Auth', auth) },
        '/auth/mfa/enroll': { post: op('Iniciar enrolamiento de MFA (secreto + QR + backup codes)', 'Auth', auth) },
        '/auth/mfa/activate': { post: op('Activar MFA verificando un código TOTP', 'Auth', auth) },
        '/auth/mfa/disable': { post: op('Desactivar MFA (requiere contraseña)', 'Auth', auth) },
        '/me': { get: op('Contexto de sesión: usuario + módulos + capabilities', 'Me', auth) },
        '/xubio/estado': { get: op('Estado de la conexión con Xubio: credenciales, token y contra qué EMPRESA pega (xubio:read). La doc de Xubio avisa que los cambios impactan la empresa del token, así que saber cuál es antes de escribir importa', 'Xubio', auth) },
        '/xubio/credenciales': {
            put: op('Guarda Client ID y Secret ID cifrados en el vault (xubio:config). Capability aparte de xubio:read porque elige contra qué empresa de Xubio trabaja todo el sistema', 'Xubio', auth),
            delete: op('Desconecta la integración (xubio:config)', 'Xubio', auth)
        },
        '/xubio/catalogos': { get: op('Conteo de cada catálogo de Xubio: puntos de venta, centros de costo, listas de precio, vendedores, depósitos, provincias, tasas de IVA… Son las referencias obligatorias de un comprobante (xubio:read)', 'Xubio', auth) },
        '/xubio/catalogos/{nombre}': { get: op('Contenido de un catálogo. `nombre` es una LISTA BLANCA, no un path libre: si no, el endpoint sería un proxy abierto a cualquier recurso de Xubio (xubio:read)', 'Xubio', auth) },
        '/xubio/conciliacion/clientes': { get: op('Cruza nuestros clientes activos contra los de Xubio por nombre normalizado. Clasifica en coincidencia única, ambigua y sin coincidencia — NO adivina parecidos (xubio:read)', 'Xubio', auth) },
        '/xubio/conciliacion/servicios': { get: op('Idem contra los productos de venta de Xubio: un servicio nuestro es una LÍNEA de la factura (xubio:read)', 'Xubio', auth) },
        '/xubio/mapeo': { get: op('Estado COMPLETO del mapeo: nuestras entidades, los catálogos de Xubio y qué está apareado, más sugerencias por nombre para lo que falta (xubio:read)', 'Xubio', auth) },
        '/xubio/mapeo/{tipo}': { put: op('Aplica un mapeo en LOTE y en una transacción. `tipo` es lista cerrada: clientes, servicios, areas, formas. Un id en null DESMAPEA, que es legítimo (se apareó mal, o se borró en Xubio) (xubio:config)', 'Xubio', auth) },
        '/xubio/config': {
            get: op('Configuración global del comprobante: lista de precios, vendedor y depósito. La provincia NO está acá: sale del cliente en Xubio (xubio:read)', 'Xubio', auth),
            put: op('Guarda la configuración global. Un campo en null lo VACÍA (xubio:config)', 'Xubio', auth)
        },
        '/xubio/validar-emision': { post: op('EL PORTÓN: ¿se puede facturar? Con `abonoIds` se acota a ese lote; sin ellos mira todo lo activo. Devuelve `puedeEmitir` y, si es false, qué falta mapear POR NOMBRE. Dos niveles: `bloqueante` (sin eso no hay comprobante posible) y `advertencia` (el swagger de Xubio lo pide, pero no está verificado que su API lo exija). Solo los bloqueantes cierran el portón. Con `profundo: true` resuelve ADEMÁS el producto de cada línea contra el catálogo de Xubio —el producto no se mapea, se deduce del servicio + el monto en USD del abono— y por eso esa variante necesita credenciales; la emisión la usa siempre, la pantalla de mapeo no, para que «¿cuánto falta mapear?» se conteste con Xubio caído. Es POST porque los ids van en el body; no escribe nada (xubio:read)', 'Xubio', auth) },
        '/xubio/emisiones': { get: op('Historial de comprobantes emitidos, sin los JSON pesados. `pendientes` cuenta los que quedaron en `enviando`, o sea en duda (xubio:read)', 'Xubio', auth) },
        '/xubio/emisiones/{id}': { get: op('Detalle de una emisión con el payload exacto que se mandó y la respuesta de Xubio. Es la única respuesta confiable a «¿qué le mandamos?»: el abono, la cotización y el catálogo de Xubio ya se movieron (xubio:read)', 'Xubio', auth) },
        '/xubio/emisiones/{id}/resolver': { patch: op('Destraba a mano una emisión que quedó en `enviando`. Existe porque sin él una emisión interrumpida bloquea ese cliente y ese mes para siempre. NO adivina: una persona mira Xubio y declara `emitido` o `error`, con una nota obligatoria, y queda marcado `resueltoAMano` (xubio:emitir)', 'Xubio', auth) },
        '/xubio/preparacion': { get: op('Qué falta para poder emitir: cuántos clientes, servicios, áreas y formas están mapeados y cuántos no, más los campos obligatorios que Xubio no documenta. Los conteos son datos NUESTROS y salen aunque Xubio esté caído; solo las sugerencias por nombre degradan (xubio:read)', 'Xubio', auth) },
        '/users': {
            get: op('Listar usuarios (paginado, búsqueda)', 'Usuarios', auth),
            post: op('Crear usuario', 'Usuarios', auth)
        },
        '/users/{id}': {
            get: op('Un usuario por id', 'Usuarios', auth),
            put: op('Editar usuario', 'Usuarios', auth),
            delete: op('Eliminar usuario (baja lógica)', 'Usuarios', auth)
        },
        '/users/{id}/active': { patch: op('Activar/desactivar usuario', 'Usuarios', auth) },
        '/users/my-account': { get: op('La cuenta propia', 'Usuarios', auth) },
        '/users/roles': {
            get: op('Listar roles con capabilities y usuarios', 'Roles', auth),
            post: op('Crear rol + capabilities', 'Roles', auth)
        },
        '/users/roles/create': { get: op('Catálogo de capabilities agrupado por módulo', 'Roles', auth) },
        '/users/roles/{id}': {
            get: op('Un rol con sus capabilities', 'Roles', auth),
            put: op('Editar rol + capabilities', 'Roles', auth),
            delete: op('Eliminar rol (protegido: Admin / en uso)', 'Roles', auth)
        },
        '/webhooks/subscriptions': {
            get: op('Listar webhooks salientes', 'Webhooks', auth),
            post: op('Crear webhook saliente', 'Webhooks', auth)
        },
        '/abonos': {
            get: op('Listar abonos — SIN paginar: devuelve todos los del filtro para poder facturar/actualizar en masa (page y limit se ignoran). estado=vencido incluye el que vence HOY; proximo son 1..30 días. Cada fila trae su `tipo` (fijo | por_usuario | plan) y, en los dos últimos, la tabla de precios en `tramos`. Filtros: clienteId, formaFacturacionId, moneda, tipo, estado, activo, search, orden/dir', 'Abonos', auth),
            post: op('Crear abono (nace inactivo salvo indicación)', 'Abonos', auth)
        },
        '/abonos/resumen': { get: op('Tiles del listado: activos, total mensual, próximos, vencidos', 'Abonos', auth) },
        '/abonos/{id}': {
            get: op('Un abono con días de actualización calculados', 'Abonos', auth),
            put: op('Editar abono. NO acepta `precio`, `tipo`, `cantidadMinima` ni `tramos`: lo que venga en el body se DESCARTA (el validator no los declara y `matchedData` los filtra). El monto se mueve por /abonos/actualizar o por /abonos/{id}/tarifa, que dejan la fila en `abono_actualizaciones`. La excepción es `cantidad` en un abono por usuario: cambiarla recalcula el precio y escribe su propia fila (tipo `cantidad`), pero NO corre `fechaUltimaActualizacion` — ese reloj marca la revisión del período, no una novedad operativa. En un abono escalonado tampoco se puede cambiar la `moneda` (400): los precios de la tabla están en ella', 'Abonos', auth),
            delete: op('Eliminar abono (las facturaciones históricas se conservan)', 'Abonos', auth)
        },
        '/abonos/{id}/active': { patch: op('Activar/desactivar abono', 'Abonos', auth) },
        '/abonos/{id}/actualizaciones': { get: op('Historial de actualizaciones de precio', 'Abonos', auth) },
        '/abonos/tarifa/calcular': { post: op('Qué precio da una tarifa, sin abono y sin escribir (abonos:read). Es la MISMA función que usa el alta y el cambio de tarifa: el escalonado es PLANO (15 usuarios con «hasta 20 → 8» pagan 15 × 8, no una suma por tramos), el mínimo es piso de facturación y el redondeo grueso (REDONDEO_ABONOS) se aplica solo al total y solo en pesos. Existe para que el formulario de alta no reimplemente la regla', 'Abonos', auth) },
        '/abonos/{id}/tarifa/preview': { post: op('Qué precio quedaría si a este abono se le aplicara esa tarifa, comparado con el actual. Puro (abonos:actualizar-precio)', 'Abonos', auth) },
        '/abonos/{id}/tarifa': { put: op('Redefine la tarifa de un abono: `tipo` + la tabla de `tramos` (+ mínimo, etiquetas y moneda). REEMPLAZA la tabla entera en una transacción, recalcula el precio y escribe la fila de historial (tipo `tarifa`). Pide `abonos:actualizar-precio` y NO `abonos:update`: quien edita la ficha de un abono no necesariamente puede cambiar lo que se le cobra al cliente. ⚠️ A diferencia de un cambio de cantidad, SÍ reinicia `fechaUltimaActualizacion`: redefinir la tarifa es una revisión deliberada del precio', 'Abonos', auth) },
        '/abonos/actualizar/preview': { post: op('Preview de actualización de precios (puro). En los abonos por usuario y por plan el porcentaje se aplica a CADA fila de la tabla y después se recalcula el total; en dólares, sin porcentaje el aumento es de 0% (el equivalente a «dejar el precio como está»)', 'Abonos', auth) },
        '/abonos/actualizar': { post: op('Aplicar actualización (idempotente por operationId). En los abonos escalonados escribe además los precios nuevos de la tabla: el total guardado SALE de ella, así que dejarla vieja haría que el próximo recálculo deshiciera el aumento', 'Abonos', auth) },
        '/abonos/facturar/preview': { post: op('Preview de facturación del período (abonos:facturar). Detecta los ya facturados y, además, arma en `xubio` los COMPROBANTES que se van a emitir: uno por cliente + forma de facturación, con una línea por abono y el payload completo. Si `xubio.puedeEmitir` es false, facturar va a fallar entero — `motivo` y `bloqueantes` dicen qué falta. No escribe nada', 'Abonos', auth) },
        '/abonos/facturar': { post: op('Factura el período Y EMITE las facturas en Xubio: desde que se sacó la carga manual en el ERP es UNA sola operación (abonos:facturar, y `xubio:emitir` para la parte de emisión). ⚠️ Irreversible del lado de Xubio: un comprobante no se edita ni se borra, se corrige con una nota de crédito. ⚠️ Si Xubio rechaza un comprobante, esos abonos quedan SIN facturar — decisión del negocio: registrar igual reintroduciría los dos estados desalineados que esto vino a sacar. Congela precio, cotización y monto en pesos, y es idempotente por operationId; el externalId de cada comprobante impide emitir dos veces lo mismo. `emitirEnXubio: false` factura sin emitir: es para instalaciones sin el ERP y para la suite de tests, no para uso corriente, y la pantalla nunca lo manda', 'Abonos', auth) },
        '/abonos/facturaciones': { get: op('Histórico de facturaciones (anuladas excluidas por default)', 'Abonos', auth) },
        '/abonos/facturaciones/{id}/anular': { post: op('Anular facturación (auditada, con motivo; re-facturable)', 'Abonos', auth) },
        '/proyectos': {
            get: op('Listar proyectos (filtro estado CSV, cerrados al final, días para entrega en SQL)', 'Proyectos', auth),
            post: op('Crear proyecto (5 fechas de ciclo de vida opcionales)', 'Proyectos', auth)
        },
        '/proyectos/grilla': { get: op('Grilla anual: proyectos × 12 meses, totales por mes y gran total, más lo PENDIENTE de cobrar (pendientesMes / granPendiente)', 'Proyectos', auth) },
        '/proyectos/{id}': {
            get: op('Un proyecto con cliente/servicio y días para entrega', 'Proyectos', auth),
            put: op('Editar proyecto', 'Proyectos', auth),
            delete: op('Eliminar proyecto (409 si tiene cobranzas cobradas)', 'Proyectos', auth)
        },
        '/proyectos/{id}/cobranzas': {
            get: op('Cuotas + KPIs (presupuesto/planificado/cobrado/faltantes) + auditoría', 'Proyectos', auth),
            post: op('Agregar cuota en USD (respeta el tope del presupuesto)', 'Proyectos', auth)
        },
        '/proyectos/{id}/cobranzas/mover': { patch: op('Mover cuotas PENDIENTES a otro período (batch, scoped). Pide `cobranzas:update`, la misma que editar el monto: las dos son replanificar una cuota que todavía no se cobró. Deja el evento `movida` en la bitácora, distinto del `monto_editado`', 'Proyectos', auth) },
        '/proyectos/{id}/cobranzas/{cobranzaId}': { delete: op('Eliminar cuota pendiente (auditado)', 'Proyectos', auth) },
        '/proyectos/{id}/cobranzas/{cobranzaId}/monto': { patch: op('Editar monto USD de una cuota pendiente', 'Proyectos', auth) },
        '/proyectos/{id}/cobranzas/{cobranzaId}/cobrar': { post: op('Cobrar con el peso REAL: cotización derivada y montos congelados', 'Proyectos', auth) },
        '/proyectos/{id}/cobranzas/{cobranzaId}/descobrar': { post: op('Descobrar (vuelve a pendiente; el cobro queda en la auditoría)', 'Proyectos', auth) },
        '/espacios': {
            get: op('Listado de administración: conteos + resumen de accesos', 'Espacios', auth),
            post: op('Crear espacio (el creador queda con acceso total)', 'Espacios', auth)
        },
        '/espacios/{id}': {
            get: op('Un espacio', 'Espacios', auth),
            put: op('Editar espacio', 'Espacios', auth),
            delete: op('Eliminar espacio (409 con listas o tareas)', 'Espacios', auth)
        },
        '/espacios/{id}/active': { patch: op('Activar/desactivar espacio', 'Espacios', auth) },
        '/espacios/{id}/restore': { patch: op('Reactivar espacio eliminado', 'Espacios', auth) },
        '/espacios/{id}/usuarios': {
            get: op('Matriz de accesos del EJE ESPACIO (admins informativos, por rol)', 'Espacios', auth),
            put: op('Guardar matriz eje espacio (solo gestionables; editar⇒ver)', 'Espacios', auth)
        },
        '/espacios/usuario/{userId}': {
            get: op('Matriz de accesos del EJE USUARIO', 'Espacios', auth),
            put: op('Guardar matriz eje usuario (reemplaza SOLO sus filas; admin → 403)', 'Espacios', auth)
        },
        '/tareas/espacios': { get: op('Home del módulo: espacios visibles + mi resumen (fuente única)', 'Tareas', auth) },
        '/tareas/asignables': { get: op('Usuarios que pueden recibir tareas y ser mencionados (id, nombre, username)', 'Tareas', auth) },
        '/tareas/resumen': { get: op('Resumen por categorías (f=pendientes|hoy|por_vencer|vencidas; u=todos|sin|id; e=ids de espacio separados por coma)', 'Tareas', auth) },
        // ── Incidencias (sistema interno) ──
        '/incidencias': {
            get: op('Listar incidencias (filtros: clienteId, servicioId, estado, texto; las RESUELTAS van AL FONDO)', 'Incidencias', auth),
            post: op('Cargar una incidencia en nombre de un cliente (servicioId opcional = consulta general). Notifica por campana y push a quienes tengan incidencias:read, salvo al autor', 'Incidencias', auth)
        },
        '/incidencias/{id}': {
            get: op('Detalle con bitácora y adjuntos. Si todavía no tiene tarea, suma `borradorTarea` {nombre, descripcion}: el texto con el que abre el modal de alta', 'Incidencias', auth),
            put: op('Editar título, descripción y servicio (el estado va aparte)', 'Incidencias', auth),
            delete: op('Eliminar (baja lógica; el cliente deja de verla)', 'Incidencias', auth)
        },
        '/incidencias/{id}/estado': { patch: op('Cambio MANUAL de estado (capability propia: es lo que le dispara el mail al cliente). Estados: nueva | en_progreso | en_revision | resuelta. Con tarea vinculada el estado es DERIVADO y el próximo movimiento de la tarea lo pisa', 'Incidencias', auth) },
        '/incidencias/{id}/tarea': { post: op('Crea la tarea del equipo y la VINCULA a la incidencia en una sola operación (tareas:create). Acepta el alta completa de tarea —título, descripción, asignado, prioridad, adjuntos— y también `listaIds` para crear la misma tarea en varias listas, igual que el alta normal; la incidencia se vincula a la PRIMERA. ⚠️ Los adjuntos del cliente se COPIAN al almacén de tareas (binario propio, no una referencia compartida) a cada tarea creada: `archivosCopiados` dice cuántos', 'Incidencias', auth) },
        '/incidencias/servicios/{clienteId}': { get: op('Servicios elegibles del cliente, derivados de sus abonos ACTIVOS + proyectos (puede venir vacío: ahí va «consulta general»)', 'Incidencias', auth) },
        '/incidencias/archivos': { post: op('Subir un adjunto suelto (se liga a la incidencia al guardarla)', 'Incidencias', auth) },
        '/incidencias/archivos/{nombre}': { get: op('Servir un adjunto (binario, con headers defensivos)', 'Incidencias', auth) },

        // ── Portal de clientes ──
        // Se monta FUERA de verifyAccessToken: autentica con su PROPIO token, firmado con
        // JWT_PORTAL_SECRET y con `type: portal_access`. No usa la sesión del sistema interno.
        '/portal/auth/signin': { post: op('Login del PORTAL DE CLIENTES (email + contraseña). Token propio: no sirve contra la API interna ni contra el socket', 'Portal', {}) },
        '/portal/auth/refresh': { post: op('Renueva la sesión del portal (header x-refresh-token)', 'Portal', {}) },
        '/portal/me': { get: op('Usuario de portal logueado y su cliente', 'Portal', auth) },
        '/portal/servicios': { get: op('Servicios que el cliente puede elegir (salen de SU clienteId, nunca de un parámetro)', 'Portal', auth) },
        '/portal/incidencias': {
            get: op('Incidencias del cliente logueado, con las resueltas al fondo. NO incluye la tarea vinculada (dato interno): la fecha prometida viaja en fechaEstimada', 'Portal', auth),
            post: op('Cargar una incidencia (el clienteId sale del token; el estado NO se acepta)', 'Portal', auth)
        },
        '/portal/incidencias/{id}': { get: op('Detalle de una incidencia PROPIA (una ajena devuelve 404, no 403)', 'Portal', auth) },
        '/portal/archivos': { post: op('Subir un adjunto desde el portal', 'Portal', auth) },
        '/portal/archivos/{nombre}': { get: op('Servir un adjunto PROPIO (acotado por clienteId: uno ajeno devuelve 404)', 'Portal', auth) },

        // ── Usuarios de portal de un cliente ──
        '/clientes/{id}/usuarios': {
            get: op('Accesos al portal de ese cliente (nunca devuelve el hash)', 'Clientes', auth),
            post: op('Dar acceso al portal (capability clientes:usuarios; sin auto-registro ni recuperación por mail)', 'Clientes', auth)
        },
        '/clientes/{id}/usuarios/{uid}': {
            put: op('Editar el acceso; mandar `password` es el reseteo de contraseña', 'Clientes', auth),
            delete: op('Quitar el acceso al portal', 'Clientes', auth)
        },
        '/clientes/{id}/usuarios/{uid}/active': { patch: op('Activar/desactivar el acceso (impacta de inmediato: el middleware relee la fila en cada request)', 'Clientes', auth) },

        '/tareas/espacios/{eid}/listas/{lid}/orden': { patch: op('Orden manual de las tareas abiertas de la lista (arrastrar y soltar; ids en el orden nuevo)', 'Tareas', auth) },
        '/tareas/lote/estado': { patch: op('Cambia el estado de varias tareas (ids + estado)', 'Tareas', auth) },
        '/tareas/lote/mover': { patch: op('Mueve varias tareas a otra lista (ids + listaId)', 'Tareas', auth) },
        '/tareas/lote/eliminar': { post: op('Elimina varias tareas (ids en el body; POST porque un DELETE con cuerpo se pierde en los proxies)', 'Tareas', auth) },
        '/tareas/analisis': { get: op('Análisis de tareas (capability tareas:analisis, NO tareas:read): equipo, por lista, por espacio, realizadas en un rango (desde/hasta, default mes actual; agregados por persona y carga por lista —pendientes + cerradas—, sin el detalle tarea por tarea), serie anual (anio), antigüedad/estancadas (estancadas=días) y prioridad. Filtro e=ids de espacio separados por coma', 'Tareas', auth) },
        '/tareas/espacios/{eid}/listas': {
            get: op('Listas del espacio con agregados (requiere VER el espacio)', 'Tareas', auth),
            post: op('Crear lista (requiere EDITAR el espacio; unicidad por espacio + reactivación)', 'Tareas', auth)
        },
        '/tareas/espacios/{eid}/listas/{lid}': {
            put: op('Editar lista', 'Tareas', auth),
            delete: op('Eliminar lista (409 con tareas)', 'Tareas', auth)
        },
        '/tareas/espacios/{eid}/listas/{lid}/active': { patch: op('Activar/desactivar lista', 'Tareas', auth) },
        '/tareas/espacios/{eid}/listas/{lid}/restore': { patch: op('Reactivar lista eliminada', 'Tareas', auth) },
        '/tareas/espacios/{eid}/listas/{lid}/tareas': { get: op('Listado central con los 14 filtros del legado (query string)', 'Tareas', auth) },
        '/tareas': { post: op('Crear tarea (valida asignable + capa espacio; HTML saneado)', 'Tareas', auth) },
        '/tareas/{id}': {
            get: op('Detalle: historial + tiempo trabajado + adjuntos (saneado al servir)', 'Tareas', auth),
            put: op('Edición COMPLETA (todos los campos; estado → bitácora)', 'Tareas', auth),
            delete: op('Eliminar tarea (404 real si no existe)', 'Tareas', auth)
        },
        '/tareas/{id}/rapida': { patch: op('Edición RÁPIDA: nombre/asignado/vencimiento/prioridad — NO toca descripción ni estado', 'Tareas', auth) },
        '/tareas/{id}/estado': { patch: op('Cambio de estado (inválido → 422; bitácora solo si cambió)', 'Tareas', auth) },
        '/tareas/{id}/mover': { patch: op('Mover a otra lista/espacio (mejora; exige editar AMBOS espacios)', 'Tareas', auth) },
        // Clonar CREA (tareas:create), no edita: duplicar no es modificar el original.
        '/tareas/{id}/clonar': { post: op('Duplicar la tarea (estado en abierta, adjuntos copiados; body opcional: listaId, nombre)', 'Tareas', auth) },
        '/tareas/espacios/{eid}/listas/{lid}/clonar': { post: op('Duplicar la lista con todas sus tareas (body opcional: nombre, conTareas)', 'Tareas', auth) },
        '/tareas/archivos': { post: op('Subir imagen (5 MB, firma binaria) o adjunto (15 MB, lista blanca)', 'Tareas', auth) },
        '/tareas/archivos/{nombre}': { get: op('Servir archivo (headers defensivos; nombre aleatorio validado)', 'Tareas', auth) },
        '/tareas/archivos/{id}': { delete: op('Eliminar adjunto', 'Tareas', auth) },
        '/documentacion/espacios': { get: op('Home: espacios de documentación visibles con conteos (capa 2 por usuario)', 'Documentación', auth) },
        '/documentacion/buscar': { get: op('Buscar por título y contenido (?q, min 2 chars) en los espacios visibles', 'Documentación', auth) },
        '/documentacion/espacios/{eid}/listas': {
            get: op('Listas del espacio con conteo de documentos (requiere VER el espacio)', 'Documentación', auth),
            post: op('Crear lista (requiere EDITAR; unicidad por espacio + reactivación)', 'Documentación', auth)
        },
        '/documentacion/espacios/{eid}/listas/orden': { patch: op('Reordenar listas (drag & drop; ids en el orden deseado)', 'Documentación', auth) },
        '/documentacion/espacios/{eid}/listas/{lid}': {
            put: op('Editar lista (título/descripción)', 'Documentación', auth),
            delete: op('Eliminar lista (409 si tiene documentos)', 'Documentación', auth)
        },
        '/documentacion/espacios/{eid}/listas/{lid}/active': { patch: op('Activar/desactivar lista', 'Documentación', auth) },
        '/documentacion/espacios/{eid}/listas/{lid}/restore': { patch: op('Reactivar lista eliminada', 'Documentación', auth) },
        '/documentacion/espacios/{eid}/listas/{lid}/documentos': { get: op('Documentos de la lista (livianos, con extracto y adjuntos)', 'Documentación', auth) },
        '/documentacion/espacios/{eid}/listas/{lid}/documentos/orden': { patch: op('Reordenar documentos (drag & drop)', 'Documentación', auth) },
        '/documentacion/documentos': { post: op('Crear documento (título + HTML saneado; adjuntos aparte)', 'Documentación', auth) },
        '/documentacion/documentos/{id}': {
            get: op('Documento completo (cuerpo saneado al servir + adjuntos)', 'Documentación', auth),
            put: op('Editar (si cambia título o cuerpo, archiva la versión anterior)', 'Documentación', auth),
            delete: op('Eliminar documento (soft; sus versiones quedan)', 'Documentación', auth)
        },
        '/documentacion/documentos/{id}/mover': { patch: op('Mover a otra lista (exige editar AMBOS espacios)', 'Documentación', auth) },
        '/documentacion/documentos/{id}/versiones': { get: op('Historial de versiones (append-only, más nuevas primero)', 'Documentación', auth) },
        '/documentacion/documentos/{id}/versiones/{vid}/restaurar': { post: op('Restaurar una versión (la actual se archiva)', 'Documentación', auth) },
        '/documentacion/archivos': { post: op('Subir imagen (5 MB) o adjunto (15 MB) — mismas defensas que tareas', 'Documentación', auth) },
        '/documentacion/archivos/{nombre}': { get: op('Servir archivo (headers defensivos; nombre aleatorio validado)', 'Documentación', auth) },
        '/documentacion/archivos/{id}': { delete: op('Eliminar archivo', 'Documentación', auth) },
        '/documentacion/admin/espacios': {
            get: op('Administración: todos los espacios con accesos (doc-espacios:read)', 'Documentación', auth),
            post: op('Crear espacio (el creador queda con acceso total)', 'Documentación', auth)
        },
        '/documentacion/admin/espacios/{id}': {
            put: op('Editar espacio', 'Documentación', auth),
            delete: op('Eliminar espacio (409 si tiene listas o documentos)', 'Documentación', auth)
        },
        '/documentacion/admin/espacios/{id}/active': { patch: op('Activar/desactivar espacio', 'Documentación', auth) },
        '/documentacion/admin/espacios/{id}/restore': { patch: op('Reactivar espacio eliminado', 'Documentación', auth) },
        '/documentacion/admin/espacios/{id}/accesos': {
            get: op('Matriz del eje ESPACIO (usuarios con ver/editar)', 'Documentación', auth),
            put: op('Guardar matriz del eje ESPACIO (editar⇒ver; admins intocables)', 'Documentación', auth)
        },
        '/documentacion/admin/usuarios/{userId}/espacios': {
            get: op('Matriz del eje USUARIO (espacios de documentación)', 'Documentación', auth),
            put: op('Guardar matriz del eje USUARIO', 'Documentación', auth)
        },
        '/empleados': {
            get: op('Listado con áreas y vacaciones por lote (bloques según capabilities)', 'Empleados', auth),
            post: op('Alta de ficha (el sueldo se carga desde Sueldos)', 'Empleados', auth)
        },
        '/empleados/{id}': {
            get: op('Ficha completa: datos + vacaciones (motor del legado) + archivos', 'Empleados', auth),
            put: op('Editar ficha (áreas se reemplazan completas)', 'Empleados', auth),
            delete: op('Eliminar (409 con sueldos, pagos o archivos — mejora)', 'Empleados', auth)
        },
        '/empleados/{id}/active': { patch: op('Activar/desactivar empleado', 'Empleados', auth) },
        '/empleados/{id}/vacaciones/tomas': { post: op('Registrar período (días corridos; valida disponibilidad y solapamiento)', 'Empleados', auth) },
        '/empleados/{id}/vacaciones/tomas/{tomaId}': { delete: op('Eliminar período', 'Empleados', auth) },
        '/empleados/{id}/vacaciones/asignacion': { put: op('Override de días para un año (dias null = quitar)', 'Empleados', auth) },
        '/empleados/{id}/archivos': { post: op('Subir archivo a la ficha (15 MB, whitelist + firma)', 'Empleados', auth) },
        '/empleados/archivos/{archivoId}': { get: op('Descargar (attachment + nosniff, anti-traversal)', 'Empleados', auth) },
        '/empleados/{id}/archivos/{archivoId}': { delete: op('Eliminar archivo', 'Empleados', auth) },
        '/sueldos': { get: op('Listado: vigente por historial (salarioEnMes), último cambio, futuros, masa salarial', 'Sueldos', auth) },
        '/sueldos/{empleadoId}': { put: op('Edición inline (registra contra el VIGENTE; solo activos)', 'Sueldos', auth) },
        '/sueldos/{empleadoId}/historial': { get: op('Historial con tipos (Carga inicial / Ajuste % / Edición manual) y variación', 'Sueldos', auth) },
        '/sueldos/actualizar/preview': { post: op('Preview de actualización por % (global + overrides por fila)', 'Sueldos', auth) },
        '/sueldos/actualizar': { post: op('Aplicar actualización por %', 'Sueldos', auth) },
        '/sueldos/aumentos/preview': { post: op('Preview de aumentos multi-mes: matriz + registros que se PISAN', 'Sueldos', auth) },
        '/sueldos/aumentos': { post: op('Aplicar aumentos (trx secuencial; % sobre mes base, no encadenados)', 'Sueldos', auth) },
        // ── MCP y su servidor OAuth ──
        '/mcp': { post: op('El endpoint MCP (Streamable HTTP). Autenticado con OAuth (Bearer); sin token contesta 401 con el `WWW-Authenticate` que arranca el flujo. Publica el catálogo filtrado por el rol de quien autorizó: 231 herramientas con el comodín, menos con un rol acotado. Las peligrosas piden confirmación a una persona por elicitación y, si el cliente no sabe elicitar, NO se ejecutan', 'MCP') },
        '/oauth/register': { post: op('Registro dinámico de cliente OAuth (RFC 7591). Público: así lo define el RFC y es lo que permite que conectar sea apretar un botón. Un client_id por sí solo no abre ningún dato: hace falta que una persona autorice', 'MCP') },
        '/oauth/authorize': { get: op('Inicio del flujo. Valida y redirige a la pantalla de consentimiento. PKCE obligatorio (solo S256). ⚠️ Un redirect_uri no declarado NO se redirige: el error se muestra acá, porque redirigirlo sería mandar a la persona al destino que eligió quien armó el link', 'MCP') },
        '/oauth/token': { post: op('Canje del código y rotación del refresh. ⚠️ Acepta `application/x-www-form-urlencoded`, no JSON: un 415 acá rompe el flujo. Reusar un refresh ya rotado revoca la familia entera', 'MCP') },
        '/oauth/revoke': { post: op('Revocación (RFC 7009). Contesta 200 siempre, incluso si el token no existía: el RFC lo pide así para no convertirlo en un oráculo de qué tokens son válidos', 'MCP') },
        '/oauth/conector': { get: op('La URL del conector y mis autorizaciones vigentes, agrupadas por familia de rotación. Sin capability, como /me: el alcance es duro por userId', 'MCP', auth) },
        '/oauth/conector/{id}': { delete: op('Corta una autorización MÍA. Vale en el acto', 'MCP', auth) },
        '/sueldos/planificacion': {
            get: op('Matriz empleado × cuenta del período (default: mes anterior). En los períodos de MAYO y NOVIEMBRE suma el bloque `aguinaldo` (SAC), que se cobra en junio y diciembre: sale de las mismas cuentas y del mismo disponible. El monto de cada fila es la mitad de la MEJOR remuneración del semestre HASTA el mes del período (ene-may / jul-nov: el sueldo del mes en que se cobra todavía no se devengó), prorrateada por antigüedad, y es una REFERENCIA calculada igual que `sueldoDelMes` — no se persiste. Solo aparecen los empleados con `generaAguinaldo`', 'Sueldos', auth),
            put: op('Guardar matriz (fechaPago se conserva; monto 0 borra la celda). Cada celda lleva su `concepto` (`sueldo` | `aguinaldo`); sin él se asume `sueldo`. Una celda de aguinaldo en un período que no lo devenga se descarta', 'Sueldos', auth)
        },
        '/sueldos/cuentas': {
            get: op('Cuentas de pago con usos', 'Sueldos', auth),
            post: op('Crear cuenta', 'Sueldos', auth)
        },
        '/sueldos/cuentas/{id}': {
            put: op('Editar cuenta', 'Sueldos', auth),
            delete: op('Eliminar cuenta (409 con pagos — mejora)', 'Sueldos', auth)
        },
        '/sueldos/cuentas/{id}/active': { patch: op('Activar/desactivar cuenta', 'Sueldos', auth) },
        '/sueldos/cuentas/{id}/restore': { patch: op('Reactivar cuenta eliminada', 'Sueldos', auth) },
        '/app-config': {
            get: op('Configuración de negocio (cotización, redondeo, avisos)', 'Settings', auth),
            put: op('Actualizar una clave de configuración (validada)', 'Settings', auth)
        },
        '/dashboard': { get: op('Bloques del panel según capabilities: cotización, abonos, facturación del mes, proyectos y tareas del equipo', 'Panel', auth) },
        '/dashboard/estadisticas': { get: op('Estadísticas anuales de facturación (?anio): mensual abonos vs proyectos, por servicio top-7+Otros, por área, y progreso de sueldos por empleado activo (una serie por persona; null = mes fuera de su período). Requiere estadisticas:read', 'Panel', auth) },
        '/mantenimiento/servidores': {
            get: op('Inventario de servidores con su última métrica e incidentes abiertos. ultima.discos es siempre un ARREGLO y el tokenHash del agente NO se devuelve (solo tieneToken)', 'Mantenimiento', auth),
            post: op('Alta de servidor (devuelve el token del agente UNA sola vez)', 'Mantenimiento', auth)
        },
        '/mantenimiento/servidores/{id}': {
            get: op('Ficha: métricas actuales, series (fina y diaria) e incidentes. ultima.cpu/ram/disco son números y ultima.discos un ARREGLO; el tokenHash del agente NO se devuelve (solo tieneToken)', 'Mantenimiento', auth),
            put: op('Editar servidor (umbrales propios y qué alertas crea: alertaOffline/Cpu/Ram/Disco)', 'Mantenimiento', auth),
            delete: op('Eliminar servidor (baja lógica; borra su historial)', 'Mantenimiento', auth)
        },
        // ── FullGlass: SQL masivo y deploy ──
        '/mantenimiento/servidores/{id}/config-bd': { put: op('Ruta que recorre el agente buscando sitios (servidores:bd-config). Va en endpoint PROPIO y no en el PUT del servidor: matchedData whitelistea, así que servidores:update no alcanza', 'Mantenimiento', auth) },
        '/mantenimiento/servidores/{id}/config-deploy': { put: op('Comandos de deploy de producción y desarrollo (servidores:deploy-config). Corren COMO ROOT en el VPS: por eso su capability es distinta de la de ejecutarlos. null o vacío los desconfigura', 'Mantenimiento', auth) },
        '/mantenimiento/servidores/{id}/sitios': { get: op('Inventario de sitios que reportó el agente (servidores:bd-ejecutar): ruta y nombre de base, NUNCA credenciales. Alimenta la vista previa antes de lanzar', 'Mantenimiento', auth) },
        '/mantenimiento/trabajos/analizar': { post: op('Qué tiene de peligroso un SQL (DROP, TRUNCATE, UPDATE sin WHERE) ANTES de lanzarlo. Puro: no crea nada', 'Mantenimiento', auth) },
        '/mantenimiento/trabajos': {
            get: op('Historial de ejecuciones (filtros: servidorId, tipo, estado)', 'Mantenimiento', auth),
            post: op('Lanza un lote: UN trabajo por servidor elegido. tipo=sql pide servidores:bd-ejecutar y tipo=deploy servidores:deploy-ejecutar. El SQL con sentencias peligrosas exige confirmacion=CONFIRMO. Un servidor sin contacto NO se encola: su trabajo nace en error', 'Mantenimiento', auth)
        },
        '/mantenimiento/trabajos/{id}': { get: op('Un trabajo con el detalle BASE POR BASE (filas afectadas o el error textual)', 'Mantenimiento', auth) },
        '/mantenimiento/trabajos/{id}/aprobar': { post: op('Aplicar el SQL al resto de las bases después de un canario OK. Sin esto el trabajo NO sigue', 'Mantenimiento', auth) },
        '/mantenimiento/trabajos/{id}/cancelar': { post: op('Cancela lo que el agente no tomó; pasados 45 min sin reportar, DESTRABA un trabajo huérfano', 'Mantenimiento', auth) },
        // Lado del AGENTE (token propio, sin sesión).
        '/agente/config': { get: op('Config que el agente necesita de SU servidor (ruta a recorrer, rutas de clientes fuera de ese barrido, clave de rama, hashes del worker y del script de rama)', 'Mantenimiento', {}) },
        '/agente/trabajos': { get: op('Trabajos pendientes de ESTE servidor, con la fase (canario / resto / unico)', 'Mantenimiento', {}) },
        '/agente/trabajos/{id}/tomar': { post: op('El agente avisa que empezó', 'Mantenimiento', {}) },
        '/agente/trabajos/{id}/resultado': { post: op('Cómo terminó, con el resultado por base', 'Mantenimiento', {}) },
        '/agente/sitios': { post: op('Inventario de sitios del servidor (sin credenciales)', 'Mantenimiento', {}) },
        '/mantenimiento/servidores/{id}/token': { post: op('Regenerar el token del agente (invalida el anterior)', 'Mantenimiento', auth) },
        '/mantenimiento/servidores/{id}/active': { patch: op('Activar/desactivar el monitoreo del servidor', 'Mantenimiento', auth) },
        '/mantenimiento/sitios': {
            get: op('Sitios web con estado, vencimiento de dominio y de certificado', 'Mantenimiento', auth),
            post: op('Alta de sitio (verificaMarcador=false para sitios de terceros)', 'Mantenimiento', auth)
        },
        '/mantenimiento/sitios/{id}': {
            get: op('Ficha del sitio: disponibilidad, últimos chequeos e incidentes', 'Mantenimiento', auth),
            put: op('Editar sitio (cargar dominioVenceAt a mano desactiva el refresco por RDAP)', 'Mantenimiento', auth),
            delete: op('Eliminar sitio (baja lógica; cierra sus incidentes)', 'Mantenimiento', auth)
        },
        '/mantenimiento/sitios/{id}/chequear': { post: op('Chequeo manual de disponibilidad (no abre ni cierra incidentes)', 'Mantenimiento', auth) },
        '/mantenimiento/sitios/{id}/dominio': { post: op('Consultar por RDAP el vencimiento del dominio', 'Mantenimiento', auth) },
        '/mantenimiento/sitios/{id}/active': { patch: op('Activar/desactivar el monitoreo del sitio', 'Mantenimiento', auth) },
        // Vistas: las URLs concretas que se chequean dentro de un sitio (`/`, `/ecommerce`…).
        // Cada una con su propio «lo administramos nosotros» y su override del marcador.
        '/mantenimiento/sitios/{id}/vistas': {
            get: op('Vistas que se chequean del sitio', 'Mantenimiento', auth),
            post: op('Agregar una vista al sitio', 'Mantenimiento', auth),
        },
        '/mantenimiento/sitios/{id}/vistas/orden': { put: op('Reordenar las vistas del sitio', 'Mantenimiento', auth) },
        '/mantenimiento/sitios/vistas/{id}': {
            put: op('Editar una vista', 'Mantenimiento', auth),
            delete: op('Eliminar una vista (la última del sitio → 409)', 'Mantenimiento', auth),
        },
        '/mantenimiento/sitios/vistas/{id}/active': { patch: op('Activar/desactivar el chequeo de una vista', 'Mantenimiento', auth) },
        '/mantenimiento/sitios/{id}/velocidad': { get: op('Serie de velocidad por hora, día, mes o año (query: granularidad, vistaId)', 'Mantenimiento', auth) },
        '/agente/metricas': { post: op('Reporte del agente (auth por header x-agent-token, SIN sesión): cpu, ram, disco, discos[]', 'Mantenimiento') },
        '/health': { get: op('Salud del backend y su base (público, sin sesión): lo consulta el watchdog externo', 'Mantenimiento') },
        '/agente/instalar-agente.sh': { get: op('Instalador del agente (público, sin secretos)', 'Mantenimiento') },
        '/notificaciones': { get: op('Mis notificaciones (+ conteo de no leídas) — personales, sin capability', 'Me', auth) },
        '/notificaciones/leidas': { patch: op('Marcar mis notificaciones como leídas (todas o ids)', 'Me', auth) },
        '/app-config/cotizaciones': { get: op('Histórico de la cotización del dólar (mejora §10.10)', 'Settings', auth) },
        '/tareas/{id}/comentarios': { post: op('Comentar una tarea (menciones @username notifican; requiere VER el espacio)', 'Tareas', auth) },
        '/tareas/comentarios/{id}': { delete: op('Eliminar comentario (autor o admin)', 'Tareas', auth) },
        // Catálogos (Fase 1): los cuatro comparten el mismo contrato REST.
        ...Object.fromEntries(['areas', 'clientes', 'servicios', 'formas-facturacion'].flatMap((key) => [
            [`/${key}`, {
                get: op(`Listar ${key} (paginado, búsqueda, filtro activo)${
                    key === 'formas-facturacion'
                        ? '. Cada fila suma abonosCount (todos), abonosActivos y tres totales de los ACTIVOS: totalArs y totalUsd (cada moneda en la suya) y totalEnPesos (las dos juntas, redondeando cada abono al convertirlo como hace el resumen de abonos). La cotizacion usada va en meta'
                        : ''}`, 'Catálogos', auth),
                post: op(`Crear en ${key} (409 EXISTE_ELIMINADO si hay un homónimo eliminado)`, 'Catálogos', auth)
            }],
            [`/${key}/{id}`, {
                get: op(`Un registro de ${key}`, 'Catálogos', auth),
                put: op(`Editar en ${key}`, 'Catálogos', auth),
                delete: op(`Eliminar de ${key} (409 si está en uso)`, 'Catálogos', auth)
            }],
            [`/${key}/{id}/active`, { patch: op(`Activar/desactivar en ${key}`, 'Catálogos', auth) }],
            [`/${key}/{id}/restore`, { patch: op(`Reactivar un eliminado de ${key}`, 'Catálogos', auth) }]
        ]))
    }
});
