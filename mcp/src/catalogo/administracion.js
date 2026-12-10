/**
 * Sistema Interno MCP — Catálogo de ADMINISTRACIÓN: usuarios, roles, espacios de trabajo,
 * webhooks, notificaciones personales y configuración de negocio.
 *
 * Tres cosas de este grupo que no se parecen a las de los demás:
 *
 * 1. **Hay rutas SIN capability** (`sinCapability: true`): la cuenta propia y las
 *    notificaciones personales. No es un agujero — el alcance es duro por `userId` en el
 *    service, igual que `/me`: no existe forma de pedir las de otro. Se publican siempre,
 *    exactamente como hace el backend.
 *
 * 2. **Acá vive la escalada de privilegios.** Editar un rol reescribe las capabilities de
 *    TODOS los usuarios que lo tienen; editar un usuario puede cambiarle el rol o resetearle
 *    la contraseña. Por eso esas cuatro operaciones están marcadas `peligrosa` y exigen la
 *    confirmación de una persona, igual que la facturación o el SQL masivo. No es paranoia
 *    decorativa: son las únicas del sistema que cambian QUIÉN PUEDE QUÉ.
 *
 * 3. **Crear un webhook es una decisión de salida de datos.** Sin `events`, la suscripción
 *    recibe `["*"]`: TODOS los eventos del sistema, firmados y enviados a una URL que alguien
 *    escribió. Por eso también pide confirmación. Listar, ver y probar no.
 *
 * Qué NO está, como en el resto del catálogo: los DELETE (usuarios, roles, espacios,
 * suscripciones). Dar de baja a alguien o borrar un rol en uso se hace desde la pantalla.
 */

import { PAGINACION, bool, id, ids, opcion, texto } from './_tipos.js';

/** @type {import('./_tipos.js').EntradaCatalogo[]} */
export default [
    // ══ Usuarios ═══════════════════════════════════════════════════════════════
    {
        nombre: 'usuarios_listar',
        capability: 'usuarios:read',
        escribe: false,
        descripcion: 'Usuarios del sistema con su rol. Sirve para resolver un nombre a un id antes de asignar una tarea o repartir accesos. ⚠️ La respuesta NO sigue la forma del resto del sistema: las filas vienen en `data.users` y la paginación en `data.paginate`, no en `data` + `meta`. Es una herencia del kernel.',
        metodo: 'GET',
        path: '/users',
        entrada: {
            name: texto('Filtrar por nombre.'),
            username: texto('Filtrar por nombre de usuario.'),
            roles: texto('Ids de rol separados por coma.'),
            roleLabels: texto('Nombres de rol separados por coma.'),
            order: texto('Columna por la que ordenar.'),
            order_type: opcion(['ASC', 'DESC'], 'Dirección del orden.'),
            ...PAGINACION
        }
    },
    {
        nombre: 'usuarios_ver',
        capability: 'usuarios:read',
        escribe: false,
        descripcion: 'Un usuario por id, con su rol.',
        metodo: 'GET',
        path: '/users/{id}',
        entrada: { id: id('Id del usuario.') },
        requeridos: ['id']
    },
    {
        nombre: 'usuarios_crear',
        capability: 'usuarios:create',
        escribe: true,
        peligrosa: true,
        advertencia: 'Crear un usuario es DAR ACCESO al sistema: la persona va a poder entrar con esa '
            + 'contraseña y va a tener todo lo que su rol permita. El username y el email son únicos '
            + 'contra los no eliminados.',
        descripcion: 'Da de alta un usuario. El `roleId` decide qué va a poder hacer: mirá antes roles_listar. La contraseña se hashea con argon2id antes de guardarse, nunca viaja ni se almacena en texto plano. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/users',
        entrada: {
            username: texto('Nombre de usuario para entrar. Único.'),
            roleId: id('Rol que se le asigna (ver roles_listar).'),
            name: texto('Nombre.'),
            lastName: texto('Apellido.'),
            email: texto('Email. Único.'),
            password: texto('Contraseña inicial (mínimo 8 caracteres).'),
            phone: texto('Teléfono.'),
            active: bool('Si nace activo.')
        },
        requeridos: ['username', 'roleId'],
        /**
         * Resuelve el nombre del rol: en el cuadro de confirmación «rol 7» no le dice nada a
         * nadie, y justamente el rol es lo único que importa revisar al crear un usuario.
         * @param {object} args - Argumentos.
         * @param {Function} api - Helper de API.
         * @returns {Promise<object>} El rol con sus capabilities.
         */
        contexto: async (args, api) => {
            try { return { rol: await api('GET', `/users/roles/${args.roleId}`) }; }
            catch (e) { return { rol: null, error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const r = ctx?.rol?.role || ctx?.rol || {};
            const caps = ctx?.rol?.capabilities || r.capabilities || [];
            return [
                `Nuevo usuario: ${a.username}${a.name || a.lastName ? ` (${[a.name, a.lastName].filter(Boolean).join(' ')})` : ''}`,
                a.email ? `Email: ${a.email}` : '',
                `Rol: ${r.label || `id ${a.roleId}`}${ctx?.error ? ` ⚠️ (no se pudo leer: ${ctx.error})` : ''}`,
                caps.includes('*')
                    ? '\n🔴 ESE ROL TIENE EL COMODÍN `*`: el usuario va a poder hacer TODO en el sistema.'
                    : `Capabilities del rol: ${caps.length}`,
                a.password ? '\nSe le fija una contraseña inicial.' : '\n⚠️ Sin contraseña: no va a poder entrar hasta que se le asigne una.',
                a.active === false ? 'Nace INACTIVO.' : 'Nace activo.'
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'usuarios_editar',
        capability: 'usuarios:update',
        escribe: true,
        peligrosa: true,
        advertencia: 'Es un REEMPLAZO COMPLETO y toca las dos cosas más sensibles de una cuenta: si '
            + 'mandás un `roleId` distinto le cambiás los permisos a esa persona, y si mandás '
            + '`password` le reseteás la contraseña y pierde la suya. Leé primero con usuarios_ver y '
            + 'reenviá los valores que no querés cambiar.',
        descripcion: 'Edita un usuario. ⚠️ Valida como un alta: `username` y `roleId` son obligatorios y lo que no mandes se pisa. Protecciones del backend que siguen valiendo: nadie se cambia el rol a sí mismo y el ÚLTIMO administrador activo no se puede degradar. Pide confirmación de la persona.',
        metodo: 'PUT',
        path: '/users/{id}',
        entrada: {
            id: id('Id del usuario.'),
            username: texto('Nombre de usuario (obligatorio: reenvialo tal cual si no cambia).'),
            roleId: id('Rol (obligatorio: reenvialo tal cual si no cambia).'),
            name: texto('Nombre.'),
            lastName: texto('Apellido.'),
            email: texto('Email.'),
            password: texto('⚠️ Solo si querés RESETEAR la contraseña. Omitilo para dejarla como está.'),
            phone: texto('Teléfono.'),
            active: bool('Activo.')
        },
        requeridos: ['id', 'username', 'roleId'],
        /**
         * Compara contra el estado actual para poder decir QUÉ cambia, no solo qué se manda.
         * @param {object} args - Argumentos.
         * @param {Function} api - Helper de API.
         * @returns {Promise<object>} Usuario actual y rol destino.
         */
        contexto: async (args, api) => {
            const salida = {};
            try { salida.actual = await api('GET', `/users/${args.id}`); } catch (e) { salida.error = e.message; }
            try { salida.rolDestino = await api('GET', `/users/roles/${args.roleId}`); } catch { salida.rolDestino = null; }
            return salida;
        },
        resumir: (_d, a, ctx) => {
            const u = ctx?.actual?.user || ctx?.actual || {};
            const rd = ctx?.rolDestino?.role || ctx?.rolDestino || {};
            const capsDestino = ctx?.rolDestino?.capabilities || rd.capabilities || [];
            const cambiaRol = u.roleId != null && Number(u.roleId) !== Number(a.roleId);
            return [
                `Usuario: ${u.username || a.username} (id ${a.id})`,
                ctx?.error ? `⚠️ No se pudo leer el estado actual: ${ctx.error}` : '',
                cambiaRol
                    ? `\n🔴 CAMBIA DE ROL: ${u.role?.label || u.roleId} → ${rd.label || a.roleId}`
                        + (capsDestino.includes('*') ? '\n🔴 El rol destino tiene el comodín `*`: va a poder hacer TODO.' : '')
                    : `\nRol: sigue en ${rd.label || a.roleId}.`,
                a.password ? '\n🔴 SE LE RESETEA LA CONTRASEÑA: la actual deja de funcionar.' : '',
                a.active === false && u.active ? '\n⚠️ Se DESACTIVA: no va a poder entrar.' : ''
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'usuarios_activar',
        capability: 'usuarios:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva un usuario. Un usuario inactivo no puede entrar y su sesión se corta en el próximo verify (el rol y el estado se releen de la base en CADA pedido). No pide confirmación porque es reversible con la misma llamada. El backend no deja desactivarse a uno mismo ni al último administrador activo.',
        metodo: 'PATCH',
        path: '/users/{id}/active',
        entrada: { id: id('Id del usuario.') },
        requeridos: ['id']
    },

    // ══ La cuenta propia (sin capability) ══════════════════════════════════════
    {
        nombre: 'mi_cuenta_ver',
        sinCapability: true,
        escribe: false,
        descripcion: 'Tu propia cuenta. No exige ninguna capability: el alcance es duro por userId en el servidor, igual que /me.',
        metodo: 'GET',
        path: '/users/my-account'
    },
    {
        nombre: 'mi_cuenta_editar',
        sinCapability: true,
        escribe: true,
        descripcion: 'Edita TU perfil: nombre, apellido, email, avatar y contraseña. No exige capability porque solo puede tocar tu propia cuenta — los campos están whitelisteados en el servidor, así que no hay forma de cambiarse el rol por acá. Mandá solo lo que cambia: es un PATCH real. La contraseña nueva va con mínimo 8 caracteres.',
        metodo: 'PUT',
        path: '/users/my-account',
        entrada: {
            name: texto('Nombre.'),
            lastName: texto('Apellido.'),
            email: texto('Email.'),
            avatar: texto('Avatar.'),
            avatarColor: texto('Color del avatar.'),
            password: texto('Contraseña nueva (mínimo 8). Omitila para no cambiarla.')
        }
    },

    // ══ Roles y capabilities ═══════════════════════════════════════════════════
    {
        nombre: 'roles_listar',
        capability: 'roles:read',
        escribe: false,
        descripcion: 'Roles con sus capabilities y cuántos usuarios tiene cada uno. El rol Administrador es `isSystem` y tiene el comodín `*`: no se edita ni se elimina. ⚠️ Las filas vienen en `data.roles`, no en `data` (igual que usuarios_listar).',
        metodo: 'GET',
        path: '/users/roles',
        entrada: { name: texto('Filtrar por nombre.'), ...PAGINACION }
    },
    {
        nombre: 'roles_ver',
        capability: 'roles:read',
        escribe: false,
        descripcion: 'Un rol con la lista completa de sus capabilities. Devuelve `{ role, capabilities }`: el rol por un lado y el arreglo de capabilities por otro.',
        metodo: 'GET',
        path: '/users/roles/{id}',
        entrada: { id: id('Id del rol.') },
        requeridos: ['id']
    },
    {
        nombre: 'roles_capabilities_disponibles',
        capability: 'roles:create',
        escribe: false,
        descripcion: 'Catálogo COMPLETO de capabilities declaradas, agrupado por módulo. Es la fuente de verdad para armar o corregir un rol: cualquier capability que no esté acá no existe y asignarla no hace nada. Consultalo ANTES de roles_crear o roles_editar.',
        metodo: 'GET',
        path: '/users/roles/create'
    },
    {
        nombre: 'roles_crear',
        capability: 'roles:create',
        escribe: true,
        peligrosa: true,
        advertencia: 'Un rol es un conjunto de permisos. Lo que le pongas acá es lo que van a poder hacer '
            + 'todas las personas a las que después se lo asignen.',
        descripcion: 'Crea un rol con su set de capabilities. El comodín `*` NO es asignable: es exclusivo del rol Administrador del seed. Usá roles_capabilities_disponibles para saber qué nombres son válidos. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/users/roles',
        entrada: {
            label: texto('Nombre visible del rol.'),
            description: texto('Para qué es.'),
            capabilities: { type: 'array', items: { type: 'string' }, description: 'Capabilities del rol (ej. ["abonos:read","tareas:read"]).' }
        },
        requeridos: ['label'],
        resumir: (_d, a) => [
            `Nuevo rol: "${a.label}"`,
            a.description ? `Descripción: ${a.description}` : '',
            `\nCapabilities (${(a.capabilities || []).length}):`,
            (a.capabilities || []).length ? (a.capabilities || []).map(c => `  · ${c}`).join('\n') : '  (ninguna: el rol no va a poder hacer nada)',
            (a.capabilities || []).includes('*') ? '\n🔴 Incluye `*`. El backend lo va a rechazar: el comodín no es asignable.' : ''
        ].filter(Boolean).join('\n')
    },
    {
        nombre: 'roles_editar',
        capability: 'roles:update',
        escribe: true,
        peligrosa: true,
        advertencia: 'Esto cambia QUÉ PUEDE HACER todo el mundo que tenga este rol, no una persona. El '
            + 'set de capabilities se REEMPLAZA entero: las que no mandes se quitan, y quien las tenía '
            + 'las pierde en el acto (el rol se relee de la base en cada pedido). Es la operación con la '
            + 'que se da —o se saca— acceso a módulos enteros.',
        descripcion: 'Edita un rol y REEMPLAZA su set completo de capabilities. Leé primero con roles_ver y mandá la lista entera, no solo lo que agregás. El rol Administrador (isSystem) no se puede editar. Pide confirmación de la persona.',
        metodo: 'PUT',
        path: '/users/roles/{id}',
        entrada: {
            id: id('Id del rol.'),
            label: texto('Nombre visible (obligatorio: reenvialo tal cual si no cambia).'),
            description: texto('Descripción.'),
            capabilities: { type: 'array', items: { type: 'string' }, description: 'Set COMPLETO de capabilities. Reemplaza el anterior.' }
        },
        requeridos: ['id', 'label'],
        /**
         * Lee el rol actual para poder mostrar la DIFERENCIA. Un listado de 40 capabilities no
         * se puede revisar de un vistazo; «se quitan estas 3» sí.
         * @param {object} args - Argumentos.
         * @param {Function} api - Helper de API.
         * @returns {Promise<object>} El rol actual.
         */
        contexto: async (args, api) => {
            const salida = {};
            try { salida.actual = await api('GET', `/users/roles/${args.id}`); }
            catch (e) { salida.error = e.message; }
            // A CUÁNTOS afecta solo lo dice el LISTADO (`usersCount`); el detalle del rol no lo
            // trae. Es el dato que convierte «cambian 3 capabilities» en «se las sacás a 7
            // personas», así que vale la llamada extra.
            try {
                const lista = await api('GET', '/users/roles', { query: { limit: 200 } });
                salida.usuarios = (lista?.roles || []).find(r => Number(r.id) === Number(args.id))?.usersCount;
            } catch { salida.usuarios = undefined; }
            return salida;
        },
        resumir: (_d, a, ctx) => {
            const r = ctx?.actual?.role || ctx?.actual || {};
            const antes = ctx?.actual?.capabilities || r.capabilities || [];
            const despues = a.capabilities || [];
            const quitadas = antes.filter(c => !despues.includes(c));
            const agregadas = despues.filter(c => !antes.includes(c));
            const usuarios = ctx?.usuarios ?? r.usersCount;
            return [
                `Rol: "${r.label || a.label}" (id ${a.id})`,
                usuarios != null ? `Afecta a ${usuarios} usuario(s).` : '',
                ctx?.error ? `⚠️ No se pudo leer el estado actual: ${ctx.error}` : '',
                `\nCapabilities: ${antes.length} → ${despues.length}`,
                quitadas.length ? `\n🔴 SE QUITAN (${quitadas.length}):\n${quitadas.map(c => `  · ${c}`).join('\n')}` : '',
                agregadas.length ? `\n🟢 SE AGREGAN (${agregadas.length}):\n${agregadas.map(c => `  · ${c}`).join('\n')}` : '',
                !quitadas.length && !agregadas.length ? '\nEl set de capabilities no cambia.' : ''
            ].filter(Boolean).join('\n');
        }
    },

    // ══ Espacios de trabajo: ABM ═══════════════════════════════════════════════
    {
        nombre: 'espacios_listar',
        capability: 'espacios:read',
        escribe: false,
        descripcion: 'Espacios de trabajo (los de TAREAS; la documentación tiene los suyos aparte) con el conteo de listas y tareas y un resumen de quién tiene acceso.',
        metodo: 'GET',
        path: '/espacios'
    },
    {
        nombre: 'espacios_ver',
        capability: 'espacios:read',
        escribe: false,
        descripcion: 'Un espacio de trabajo con sus conteos.',
        metodo: 'GET',
        path: '/espacios/{id}',
        entrada: { id: id('Id del espacio.') },
        requeridos: ['id']
    },
    {
        nombre: 'espacios_crear',
        capability: 'espacios:create',
        escribe: true,
        descripcion: 'Crea un espacio de trabajo. Quien lo crea queda con acceso total. Los administradores entran por su rol y no hace falta agregarlos a la matriz.',
        metodo: 'POST',
        path: '/espacios',
        entrada: {
            nombre: texto('Nombre del espacio.'),
            descripcion: texto('Para qué es.'),
            activo: bool('Si nace activo.')
        },
        requeridos: ['nombre']
    },
    {
        nombre: 'espacios_editar',
        capability: 'espacios:update',
        escribe: true,
        descripcion: '⚠️ REEMPLAZO COMPLETO: valida como un alta, así que `nombre` es obligatorio y lo que no mandes se pisa. Leé primero con espacios_ver.',
        metodo: 'PUT',
        path: '/espacios/{id}',
        entrada: {
            id: id('Id del espacio.'),
            nombre: texto('Nombre (obligatorio: reenvialo tal cual si no cambia).'),
            descripcion: texto('Descripción.'),
            activo: bool('Activo.')
        },
        requeridos: ['id', 'nombre']
    },
    {
        nombre: 'espacios_activar',
        capability: 'espacios:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva un espacio de trabajo.',
        metodo: 'PATCH',
        path: '/espacios/{id}/active',
        entrada: { id: id('Id del espacio.') },
        requeridos: ['id']
    },

    // ══ Espacios de trabajo: matriz de accesos (DOBLE EJE) ═════════════════════
    {
        nombre: 'espacios_accesos_ver',
        capability: 'espacios:asignar-usuarios',
        escribe: false,
        descripcion: 'EJE ESPACIO de la matriz: quiénes tienen acceso a este espacio y con qué permiso (ver / editar). Los administradores NO aparecen acá: entran por su rol.',
        metodo: 'GET',
        path: '/espacios/{id}/usuarios',
        entrada: { id: id('Id del espacio.') },
        requeridos: ['id']
    },
    {
        nombre: 'espacios_accesos_set',
        capability: 'espacios:asignar-usuarios',
        escribe: true,
        descripcion: 'EJE ESPACIO: reemplaza la lista COMPLETA de usuarios con acceso a este espacio. Quien no esté en la lista pierde el acceso. Leé primero espacios_accesos_ver y mandá la lista entera. ⚠️ Cada eje reemplaza SOLO lo suyo: esto no toca los accesos de esos usuarios a OTROS espacios. El permiso de tareas es de dos capas (capability Y acceso al espacio), así que sacar a alguien de acá lo deja sin ver esas tareas aunque tenga tareas:read.',
        metodo: 'PUT',
        path: '/espacios/{id}/usuarios',
        entrada: {
            id: id('Id del espacio.'),
            usuarios: {
                type: 'array',
                description: 'Lista COMPLETA de accesos a este espacio.',
                items: {
                    type: 'object',
                    properties: {
                        userId: { type: 'integer', minimum: 1, description: 'Id del usuario.' },
                        ver: { type: 'boolean', description: 'Puede ver el espacio.' },
                        editar: { type: 'boolean', description: 'Puede editar en el espacio.' }
                    },
                    required: ['userId', 'ver', 'editar']
                }
            }
        },
        requeridos: ['id', 'usuarios']
    },
    {
        nombre: 'espacios_de_usuario_ver',
        capability: 'espacios:asignar-usuarios',
        escribe: false,
        descripcion: 'EJE USUARIO de la matriz: a qué espacios tiene acceso esta persona y con qué permiso. Es la vista cómoda para dar de alta a alguien nuevo.',
        metodo: 'GET',
        path: '/espacios/usuario/{userId}',
        entrada: { userId: id('Id del usuario.') },
        requeridos: ['userId']
    },
    {
        nombre: 'espacios_de_usuario_set',
        capability: 'espacios:asignar-usuarios',
        escribe: true,
        descripcion: 'EJE USUARIO: reemplaza la lista COMPLETA de espacios a los que accede esta persona. Los espacios que no estén en la lista le quedan sin acceso. Leé primero espacios_de_usuario_ver. ⚠️ Cada eje reemplaza SOLO lo suyo: esto no toca los accesos de OTROS usuarios a esos espacios.',
        metodo: 'PUT',
        path: '/espacios/usuario/{userId}',
        entrada: {
            userId: id('Id del usuario.'),
            espacios: {
                type: 'array',
                description: 'Lista COMPLETA de espacios a los que accede.',
                items: {
                    type: 'object',
                    properties: {
                        espacioId: { type: 'integer', minimum: 1, description: 'Id del espacio.' },
                        ver: { type: 'boolean', description: 'Puede verlo.' },
                        editar: { type: 'boolean', description: 'Puede editar en él.' }
                    },
                    required: ['espacioId', 'ver', 'editar']
                }
            }
        },
        requeridos: ['userId', 'espacios']
    },

    // ══ Webhooks salientes ═════════════════════════════════════════════════════
    {
        nombre: 'webhooks_listar',
        capability: 'webhooks:manage',
        escribe: false,
        descripcion: 'Suscripciones de webhooks salientes: a qué URL se mandan los eventos del sistema y cuáles. El secreto HMAC con el que se firman no se devuelve.',
        metodo: 'GET',
        path: '/webhooks/subscriptions',
        entrada: { active: opcion(['true', 'false'], 'Filtrar por activas.') }
    },
    {
        nombre: 'webhooks_ver',
        capability: 'webhooks:manage',
        escribe: false,
        descripcion: 'Una suscripción de webhook.',
        metodo: 'GET',
        path: '/webhooks/subscriptions/{id}',
        entrada: { id: id('Id de la suscripción.') },
        requeridos: ['id']
    },
    {
        nombre: 'webhooks_entregas',
        capability: 'webhooks:manage',
        escribe: false,
        descripcion: 'Log de entregas de webhooks: qué se mandó, a dónde y si llegó. Es por dónde se diagnostica una integración que no recibe.',
        metodo: 'GET',
        path: '/webhooks/deliveries',
        entrada: {
            subscriptionId: id('Filtrar por suscripción.'),
            status: opcion(['pending', 'success', 'failed'], 'Filtrar por resultado.'),
            ...PAGINACION
        }
    },
    {
        nombre: 'webhooks_crear',
        capability: 'webhooks:manage',
        escribe: true,
        peligrosa: true,
        advertencia: 'Esto manda datos de la empresa a una URL de afuera. ⚠️ Si no se especifican '
            + '`events`, la suscripción queda en ["*"]: TODOS los eventos del sistema. Revisá la URL '
            + 'carácter por carácter — una mal escrita que igual responda se lleva los datos y nadie '
            + 'se entera hasta que alguien mira el log de entregas.',
        descripcion: 'Crea una suscripción de webhook saliente. El servidor genera el secreto HMAC con el que firma cada envío. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/webhooks/subscriptions',
        entrada: {
            url: texto('URL http(s) que va a recibir los eventos.'),
            events: { type: 'array', items: { type: 'string' }, description: 'Eventos a enviar. Si se omite: ["*"], TODOS.' },
            active: bool('Si nace activa.')
        },
        requeridos: ['url'],
        resumir: (_d, a) => [
            `Destino: ${a.url}`,
            (a.events || []).length
                ? `\nEventos (${a.events.length}):\n${a.events.map(e => `  · ${e}`).join('\n')}`
                : '\n🔴 Sin `events`: va a recibir ["*"], es decir TODOS los eventos del sistema.',
            a.active === false ? '\nNace inactiva.' : '\nNace ACTIVA: empieza a enviar enseguida.'
        ].join('\n')
    },
    {
        nombre: 'webhooks_probar',
        capability: 'webhooks:manage',
        escribe: true,
        descripcion: 'Dispara un evento de PRUEBA hacia las suscripciones que correspondan. No crea ni cambia nada: sirve para confirmar que el otro extremo recibe y valida la firma. Después mirá webhooks_entregas.',
        metodo: 'POST',
        path: '/webhooks/test',
        entrada: {
            event: texto('Nombre del evento de prueba.'),
            payload: { type: 'object', description: 'Cuerpo de prueba a enviar.' }
        }
    },

    // ══ Notificaciones personales (sin capability) ═════════════════════════════
    {
        nombre: 'notificaciones_listar',
        sinCapability: true,
        escribe: false,
        descripcion: 'TUS notificaciones de la campana: tareas que te asignaron, cambios de estado, comentarios y menciones, avisos diarios y alertas de mantenimiento. No exige capability porque el alcance es duro por userId en el servidor: no hay forma de pedir las de otro.',
        metodo: 'GET',
        path: '/notificaciones',
        entrada: { limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Cuántas traer.' } }
    },
    {
        nombre: 'notificaciones_marcar_leidas',
        sinCapability: true,
        escribe: true,
        descripcion: 'Marca TUS notificaciones como leídas. Sin `ids` marca todas las pendientes. Solo puede tocar las propias.',
        metodo: 'PATCH',
        path: '/notificaciones/leidas',
        entrada: { ids: ids('Ids puntuales a marcar. Omitir para marcar todas.') }
    },

    // ══ Configuración de negocio ═══════════════════════════════════════════════
    {
        nombre: 'configuracion_ver',
        capability: 'configuracion:read',
        escribe: false,
        descripcion: 'Toda la configuración de negocio con su valor actual: COTIZACION_DOLAR, REDONDEO_ABONOS, los umbrales y tiempos de mantenimiento, el id del marcador de los sitios y los días de aviso de tareas. Cada entrada trae su etiqueta y para qué sirve.',
        metodo: 'GET',
        path: '/app-config'
    },
    {
        nombre: 'configuracion_editar',
        capability: 'configuracion:update',
        escribe: true,
        descripcion: 'Cambia UNA entrada de configuración (se manda `name` y `value`; los nombres salen de configuracion_ver). ⚠️ COTIZACION_DOLAR no es un número cualquiera: de él dependen TODOS los montos en pesos de los abonos en USD, el total mensual, el panel y el parte de cambios para el ERP —donde mover la cotización hace aparecer como «modificado» a cada abono dolarizado—. Cada cambio queda en el histórico con quién lo hizo. REDONDEO_ABONOS es el múltiplo al que se redondea cada precio al actualizarlo (100 = a la centena).',
        metodo: 'PUT',
        path: '/app-config',
        entrada: {
            name: texto('Nombre de la entrada (ej. COTIZACION_DOLAR).'),
            value: texto('Valor nuevo, como texto.')
        },
        requeridos: ['name', 'value']
    },
    {
        nombre: 'cotizaciones_historico',
        capability: 'configuracion:read',
        escribe: false,
        descripcion: 'Histórico de la cotización del dólar, de la más nueva a la más vieja, con quién la cambió. Sirve para verificar un monto convertido: un número en pesos sin saber a qué cambio se calculó no se puede auditar.',
        metodo: 'GET',
        path: '/app-config/cotizaciones'
    },

    // ─── Bajas de administración ───────────────────────────────────────────────
    {
        nombre: 'usuarios_eliminar',
        capability: 'usuarios:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Da de baja al usuario: pierde el acceso al sistema. El backend NO deja eliminarse a '
            + 'uno mismo ni al ÚLTIMO administrador activo. Para alguien que se va de la empresa, '
            + 'usuarios_activar (desactivar) hace lo mismo y es reversible — y conserva la autoría de lo '
            + 'que cargó.',
        descripcion: 'Elimina un usuario (baja lógica). Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/users/{id}',
        entrada: { id: id('Id del usuario.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { usuario: await api('GET', `/users/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const u = ctx?.usuario || {};
            return [
                `Usuario: ${u.username || `id ${a.id}`}${u.name ? ` (${u.name} ${u.lastName || ''})`.trimEnd() : ''}`,
                u.role?.label ? `Rol: ${u.role.label}` : '',
                '\n⚠️ Desactivarlo es reversible y conserva la autoría de lo que cargó.'
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'roles_eliminar',
        capability: 'roles:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina el rol. El backend lo RECHAZA con 409 si algún usuario lo tiene asignado, y el '
            + 'rol Administrador (isSystem) no se puede eliminar nunca.',
        descripcion: 'Elimina un rol sin usuarios. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/users/roles/{id}',
        entrada: { id: id('Id del rol.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try {
                const lista = await api('GET', '/users/roles', { query: { limit: 200 } });
                return { rol: (lista?.roles || []).find(r => Number(r.id) === Number(args.id)) || null };
            } catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const r = ctx?.rol || {};
            return `Rol: ${r.label || `id ${a.id}`}\nUsuarios con este rol: ${r.usersCount ?? '?'}\n\nSi tiene usuarios, el backend lo rechaza con 409.`;
        }
    },
    {
        nombre: 'espacios_restaurar',
        capability: 'espacios:create',
        escribe: true,
        descripcion: 'Recupera un espacio de trabajo ELIMINADO, con sus listas y tareas.',
        metodo: 'PATCH',
        path: '/espacios/{id}/restore',
        entrada: { id: id('Id del espacio eliminado.') },
        requeridos: ['id']
    },
    {
        nombre: 'espacios_eliminar',
        capability: 'espacios:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina el espacio de trabajo con sus listas y tareas. Es baja lógica y se restaura con '
            + 'espacios_restaurar, pero todo lo que contiene desaparece de la vista de todo el equipo.',
        descripcion: 'Elimina un espacio de trabajo. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/espacios/{id}',
        entrada: { id: id('Id del espacio.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { espacio: await api('GET', `/espacios/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const e = ctx?.espacio?.espacio || ctx?.espacio || {};
            return [
                `Espacio: ${e.nombre || `id ${a.id}`}`,
                e.listasCount != null ? `Listas: ${e.listasCount}` : '',
                e.tareasCount != null ? `Tareas: ${e.tareasCount}` : '',
                '\nSe restaura con espacios_restaurar.'
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'webhooks_eliminar',
        capability: 'webhooks:manage',
        escribe: true,
        peligrosa: true,
        advertencia: 'La integración del otro lado deja de recibir eventos, sin aviso. Si el objetivo es '
            + 'pausarla, conviene verificar antes en webhooks_entregas qué estaba recibiendo.',
        descripcion: 'Elimina una suscripción de webhook. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/webhooks/subscriptions/{id}',
        entrada: { id: id('Id de la suscripción.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { sub: await api('GET', `/webhooks/subscriptions/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const w = ctx?.sub || {};
            return `Webhook #${a.id}\nDestino: ${w.url || '?'}\nEventos: ${(w.events || []).join(', ') || '?'}`;
        }
    },

    // ─── Xubio (ERP) — fase 0: solo lectura ────────────────────────────────────
    {
        nombre: 'xubio_estado',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Estado de la conexión con el ERP Xubio: si hay credenciales, si el token sale y —lo que más importa— contra qué EMPRESA de Xubio está pegando. La doc de Xubio avisa que los cambios impactan la empresa del token, así que saber cuál es antes de escribir no es un detalle. Hoy la integración está en modo SOLO LECTURA.',
        metodo: 'GET',
        path: '/xubio/estado'
    },
    {
        nombre: 'xubio_catalogos',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Conteo de cada catálogo de Xubio: puntos de venta, centros de costo, listas de precio, vendedores, depósitos, provincias, tasas de IVA, talonarios, monedas, clientes y productos. Son las referencias obligatorias de un comprobante.',
        metodo: 'GET',
        path: '/xubio/catalogos'
    },
    {
        nombre: 'xubio_catalogo',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Contenido de un catálogo de Xubio. `nombre` es una lista cerrada: clientes, productos, puntos-venta, centros-costo, listas-precio, vendedores, depositos, monedas, provincias, tasas-iva, talonarios, circuitos-contables.',
        metodo: 'GET',
        path: '/xubio/catalogos/{nombre}',
        entrada: {
            nombre: opcion(
                ['clientes', 'productos', 'puntos-venta', 'centros-costo', 'listas-precio', 'vendedores',
                    'depositos', 'monedas', 'provincias', 'tasas-iva', 'talonarios', 'circuitos-contables'],
                'Qué catálogo traer.'
            )
        },
        requeridos: ['nombre']
    },
    {
        nombre: 'xubio_conciliacion_clientes',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Cruza nuestros clientes activos contra los de Xubio por nombre normalizado y los clasifica en coincidencia ÚNICA, AMBIGUA (matchea más de uno) y SIN COINCIDENCIA. ⚠️ No busca parecidos a propósito: equiparar «Acme SA» con «Acme» es el acierto que un día factura al cliente equivocado, así que «sin coincidencia» es trabajo de una persona, no un fracaso.',
        metodo: 'GET',
        path: '/xubio/conciliacion/clientes'
    },
    {
        nombre: 'xubio_conciliacion_servicios',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Lo mismo contra los productos de venta de Xubio: un servicio nuestro es una LÍNEA de la factura, así que sin ese mapeo no hay comprobante posible.',
        metodo: 'GET',
        path: '/xubio/conciliacion/servicios'
    },
    {
        nombre: 'xubio_preparacion',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Qué falta para poder emitir facturas en Xubio: el resumen de las dos conciliaciones más los campos obligatorios del comprobante que todavía no tienen de dónde salir (punto de venta, centro de costo, lista de precios, vendedor…). Xubio exige 25 campos obligatorios en el comprobante y 10 por línea.',
        metodo: 'GET',
        path: '/xubio/preparacion'
    },
    {
        nombre: 'xubio_desconectar',
        capability: 'xubio:config',
        escribe: true,
        peligrosa: true,
        advertencia: 'Borra las credenciales de Xubio: la integración deja de funcionar para todo el sistema '
            + 'hasta que alguien vuelva a cargarlas, y hay que pedirlas de nuevo en Xubio.',
        descripcion: 'Desconecta la integración con Xubio. ⚠️ CARGAR las credenciales NO está en el MCP a propósito: un Client Secret escrito en un chat queda en la conversación. Eso se hace desde la pantalla. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/xubio/credenciales',
        resumir: () => 'Se borran las credenciales de Xubio. La integración deja de funcionar para todo el sistema.'
    },
    {
        nombre: 'xubio_emisiones',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Historial de comprobantes emitidos en Xubio desde el sistema. Tres estados: `emitido`, `error` '
            + '(Xubio rechazó el pedido, así que NO creó nada y se puede reintentar) y `enviando` '
            + '(se cortó la comunicación en el medio y NO se sabe si el comprobante existe allá — esos '
            + 'piden que una persona mire Xubio y los resuelva desde la pantalla). El campo `pendientes` '
            + 'cuenta esos últimos. No devuelve el payload ni la respuesta completos: están en el detalle.',
        metodo: 'GET',
        path: '/xubio/emisiones',
        entrada: {
            anio: { type: 'integer', description: 'Año del período.' },
            mes: { type: 'integer', description: 'Mes del período (1-12).' },
            estado: opcion(['enviando', 'emitido', 'error'], 'Filtrar por estado.'),
            clienteId: id('Filtrar por cliente.')
        }
    },
    {
        nombre: 'xubio_emision_ver',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Detalle de una emisión, con el payload EXACTO que se le mandó a Xubio y lo que contestó. '
            + 'Es la única respuesta confiable a «¿qué le mandamos?»: reconstruirlo después es imposible porque '
            + 'el abono, la cotización y el catálogo de Xubio ya se movieron.',
        metodo: 'GET',
        path: '/xubio/emisiones/{id}',
        entrada: { id: id('Id de la emisión.') },
        requeridos: ['id']
    },
    {
        nombre: 'xubio_mapeo',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Estado COMPLETO del mapeo con Xubio: nuestras entidades (clientes, servicios, áreas, formas), los catálogos de Xubio para elegir, qué está apareado y las sugerencias por nombre de lo que falta. Es lo que necesita la pantalla de mapeo en una sola llamada.',
        metodo: 'GET',
        path: '/xubio/mapeo'
    },
    {
        nombre: 'xubio_mapear',
        capability: 'xubio:config',
        escribe: true,
        descripcion: 'Aplica un mapeo EN LOTE y en una transacción. `tipo` es una lista cerrada; los campos que acepta cada uno: clientes → xubioClienteId · servicios → xubioProductoId (el producto BASE: el de cada línea se deduce sumándole el monto en USD del abono) · areas → xubioCentroCostoId · formas → xubioPuntoVentaId, xubioCondicionDePago (1 = cuenta corriente, 2 = contado) y facturaConIva. ⚠️ `facturaConIva` NO es un id de Xubio y NO admite null: decide si la línea lleva el producto normal o el «SIN IVA», que allá es un producto distinto. Una forma lleva IVA o no lo lleva. ⚠️ Un id en `null` DESMAPEA, que es una operación legítima (se apareó mal, o el producto se borró en Xubio). ⚠️ Guardar NO valida contra la API de Xubio: un id inexistente allá queda acá como mapeado hasta que falle la emisión.',
        metodo: 'PUT',
        path: '/xubio/mapeo/{tipo}',
        entrada: {
            tipo: opcion(['clientes', 'servicios', 'areas', 'formas'], 'Qué se mapea.'),
            filas: {
                type: 'array',
                description: 'Filas a mapear: [{ id, <campo>: idDeXubio | null }].',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'integer', minimum: 1, description: 'Id NUESTRO de la fila.' },
                        xubioClienteId: { type: ['integer', 'null'], description: 'Id del cliente en Xubio.' },
                        xubioProductoId: { type: ['integer', 'null'], description: 'Id del producto de venta en Xubio. En servicios es el producto BASE: el de cada línea se deduce sumándole el monto en USD del abono y, si la forma no lleva IVA, el sufijo « SIN IVA».' },
                        facturaConIva: { type: 'boolean', description: 'Solo para formas: si es false, las líneas van con el producto «SIN IVA» de Xubio.' },
                        xubioCentroCostoId: { type: ['integer', 'null'], description: 'Id del centro de costo en Xubio.' },
                        xubioPuntoVentaId: { type: ['integer', 'null'], description: 'Id del punto de venta en Xubio.' },
                        xubioCondicionDePago: { type: ['integer', 'null'], description: '1 = cuenta corriente · 2 = contado.' }
                    },
                    required: ['id']
                }
            }
        },
        requeridos: ['tipo', 'filas']
    },
    {
        nombre: 'xubio_config_ver',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'Configuración global del comprobante: lista de precios, vendedor y depósito. Es lo que es igual para todas las facturas. ⚠️ La provincia NO está acá: sale del cliente de Xubio (uno de Rosario factura Santa Fe, uno de CABA factura CABA).',
        metodo: 'GET',
        path: '/xubio/config'
    },
    {
        nombre: 'xubio_config_guardar',
        capability: 'xubio:config',
        escribe: true,
        descripcion: 'Guarda la configuración global del comprobante. Los ids salen de xubio_catalogo (listas-precio, vendedores, depositos). Un campo en `null` lo VACÍA.',
        metodo: 'PUT',
        path: '/xubio/config',
        entrada: {
            listaPrecioId: { type: ['integer', 'null'], description: 'Lista de precios de Xubio.' },
            vendedorId: { type: ['integer', 'null'], description: 'Vendedor de Xubio.' },
            depositoId: { type: ['integer', 'null'], description: 'Depósito de Xubio.' },
            tipoComprobante: { type: 'integer', minimum: 1, maximum: 6, description: '1 = Factura (el único caso hoy).' }
        }
    },
    {
        nombre: 'xubio_preview_emision',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'FASE 2: arma el comprobante que se le mandaría a Xubio y lo devuelve SIN emitirlo. NO escribe en Xubio ni acá. Agrupa en un comprobante por cliente + forma de facturación, con una LÍNEA POR ABONO (verificado contra una factura real). Devuelve el payload completo campo por campo, los montos ya convertidos a pesos y el IVA de cada línea según la tasa del producto. ⚠️ Pasa primero por el portón: si falta mapear algo da 409 diciendo qué. ⚠️ `abonoIds` es obligatorio — armar los comprobantes de «todo lo activo» sin pedirlo es el descuido que termina en una emisión masiva por accidente.',
        metodo: 'POST',
        path: '/xubio/preview-emision',
        entrada: {
            abonoIds: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'Abonos a incluir. Obligatorio.' },
            anio: { type: 'integer', minimum: 2000, maximum: 2100, description: 'Año del período.' },
            mes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes del período.' },
            fecha: { type: 'string', description: 'Fecha del comprobante (YYYY-MM-DD). Por defecto hoy.' }
        },
        requeridos: ['abonoIds', 'anio', 'mes']
    },
    {
        nombre: 'xubio_validar_emision',
        capability: 'xubio:read',
        escribe: false,
        descripcion: 'EL PORTÓN: dice si se puede facturar en Xubio y, si no, QUÉ falta mapear y de qué entidades (por nombre, no por id). Sin `abonoIds` mira todos los abonos activos; con una lista, SOLO lo que esos abonos tocan — exigir los 56 clientes para facturarle a 10 sería un portón que nunca se abre. ⚠️ Distingue dos niveles: `bloqueante` (sin eso no se puede armar el comprobante: cliente, producto, centro de costo, punto de venta, condición de pago) y `advertencia` (campos que el swagger de Xubio marca obligatorios pero que no está verificado que su API exija — la empresa factura hoy sin ningún vendedor cargado). Solo los bloqueantes cierran el portón. ⚠️ Con `profundo` resuelve ADEMÁS el producto de cada línea contra el catálogo de Xubio: el producto no se mapea, se deduce del servicio + el monto en USD del abono, así que un abono cuyo monto no tiene producto creado allá bloquea aunque todo el mapeo figure completo. Esa variante necesita credenciales de Xubio; sin `profundo` la respuesta es local y sale aunque su API esté caída.',
        metodo: 'POST',
        path: '/xubio/validar-emision',
        entrada: {
            abonoIds: ids('Abonos a facturar. Omitir para mirar todos los activos.'),
            profundo: { type: 'boolean', description: 'Resolver también el producto de cada línea contra Xubio. Es lo que hace la emisión; cuesta una llamada a su API.' }
        }
    }
];
