/**
 * Sistema Interno MCP — Catálogo del módulo de NEGOCIO: clientes, abonos, proyectos,
 * cobranzas y los catálogos chicos (áreas, servicios, formas de facturación).
 *
 * Qué NO está acá, a propósito (decisión tomada al crear el MCP):
 *  - `POST /abonos/facturar` y su preview, y `POST /abonos/facturaciones/{id}/anular`.
 *  - `POST /abonos/actualizar` y su preview (actualización masiva de precios).
 *  - Todos los DELETE.
 * Las tres congelan plata o borran historial, se hacen sobre decenas de filas a la vez y en
 * la pantalla tienen un modal de dos pasos con la lista de lo que va a pasar. Ese modal ES
 * la confirmación; replicarlo en un chat, donde lo que se ve es un resumen en prosa, cambia
 * el riesgo de lugar sin avisar. Se siguen haciendo desde el sistema.
 * El parte de cambios para el ERP SÍ está: es de solo lectura y es justo lo que conviene
 * poder consultar y resumir desde el chat.
 */

import { PAGINACION, abmCatalogo, bool, fecha, id, ids, numero, opcion, texto } from './_tipos.js';

/** Estados de un proyecto, de `modules/proyectos/models/Proyecto.js`. */
const ESTADOS_PROYECTO = ['en_diseno', 'en_desarrollo', 'esperando_cliente', 'finalizado', 'finalizado_incompleto'];

/** @type {import('./_tipos.js').EntradaCatalogo[]} */
export default [
    // ─── Clientes ──────────────────────────────────────────────────────────────
    {
        nombre: 'clientes_listar',
        capability: 'clientes:read',
        escribe: false,
        descripcion: 'Lista los clientes de la empresa, con búsqueda por nombre/contacto/email y filtro por activo. Pagina.',
        metodo: 'GET',
        path: '/clientes',
        entrada: {
            search: texto('Busca en nombre, contacto y email.'),
            activo: opcion(['true', 'false'], 'Solo activos o solo inactivos. Omitir para traer los dos.'),
            ...PAGINACION
        }
    },
    {
        nombre: 'clientes_ver',
        capability: 'clientes:read',
        escribe: false,
        descripcion: 'Ficha completa de un cliente por id.',
        metodo: 'GET',
        path: '/clientes/{id}',
        entrada: { id: id('Id del cliente.') },
        requeridos: ['id']
    },
    {
        nombre: 'clientes_crear',
        capability: 'clientes:create',
        escribe: true,
        descripcion: 'Da de alta un cliente. Si ya existe uno ELIMINADO con el mismo nombre la API responde 409 EXISTE_ELIMINADO con su id, y lo correcto es reactivarlo en vez de crear un duplicado.',
        metodo: 'POST',
        path: '/clientes',
        entrada: {
            nombre: texto('Nombre o razón social.'),
            contacto: texto('Persona de contacto.'),
            email: texto('Email principal.'),
            telefono: texto('Teléfono.'),
            emailsNotificacion: texto('Emails adicionales para los avisos de incidencias, separados por coma.'),
            observaciones: texto('Notas internas.'),
            activo: bool('Si nace activo.')
        },
        requeridos: ['nombre']
    },
    {
        nombre: 'clientes_editar',
        capability: 'clientes:update',
        escribe: true,
        descripcion: '⚠️ REEMPLAZO COMPLETO, no parcial: el endpoint valida como un alta, así que lo que no mandes se pisa. Leé primero con clientes_ver y reenviá todos los campos, cambiando solo los que correspondan.',
        metodo: 'PUT',
        path: '/clientes/{id}',
        entrada: {
            id: id('Id del cliente.'),
            nombre: texto('Nombre o razón social.'),
            contacto: texto('Persona de contacto.'),
            email: texto('Email principal.'),
            telefono: texto('Teléfono.'),
            emailsNotificacion: texto('Emails adicionales para avisos, separados por coma.'),
            observaciones: texto('Notas internas.')
        },
        requeridos: ['id', 'nombre']
    },

    // ─── Abonos ────────────────────────────────────────────────────────────────
    {
        nombre: 'abonos_listar',
        capability: 'abonos:read',
        escribe: false,
        descripcion: 'Lista abonos. OJO con dos cosas: (1) NO pagina — devuelve todos los que entren en el filtro, porque facturar y actualizar precios son operaciones masivas; lo único que achica el resultado son los filtros. (2) `periodoMeses` es cada cuánto se ACTUALIZA EL PRECIO, no cada cuánto se factura. El `estado` sale calculado: `vencido` incluye el que vence HOY, `proximo` es de 1 a 30 días.',
        metodo: 'GET',
        path: '/abonos',
        entrada: {
            search: texto('Busca en descripción, cliente y servicio.'),
            clienteId: id('Filtrar por cliente.'),
            servicioId: id('Filtrar por servicio.'),
            formaFacturacionId: id('Filtrar por forma de facturación.'),
            moneda: opcion(['ARS', 'USD'], 'Moneda del abono.'),
            periodoMeses: { type: 'integer', minimum: 1, description: 'Período de actualización de precio, en meses.' },
            activo: opcion(['true', 'false'], 'Solo activos o solo inactivos.'),
            estado: opcion(['vencido', 'proximo', 'aldia'], 'Estado de actualización de precio.')
        }
    },
    {
        nombre: 'abonos_resumen',
        capability: 'abonos:read',
        escribe: false,
        descripcion: 'Totales del listado de abonos: cuántos activos, total mensual, cuántos próximos a actualizar y cuántos vencidos. Acepta los mismos filtros que abonos_listar. El total mensual redondea CADA abono al convertirlo a pesos y recién después suma.',
        metodo: 'GET',
        path: '/abonos/resumen',
        entrada: {
            clienteId: id('Filtrar por cliente.'),
            servicioId: id('Filtrar por servicio.'),
            formaFacturacionId: id('Filtrar por forma de facturación.'),
            moneda: opcion(['ARS', 'USD'], 'Moneda del abono.'),
            activo: opcion(['true', 'false'], 'Solo activos o solo inactivos.'),
            estado: opcion(['vencido', 'proximo', 'aldia'], 'Estado de actualización.')
        }
    },
    {
        nombre: 'abonos_ver',
        capability: 'abonos:read',
        escribe: false,
        descripcion: 'Un abono con los días que faltan para su actualización de precio.',
        metodo: 'GET',
        path: '/abonos/{id}',
        entrada: { id: id('Id del abono.') },
        requeridos: ['id']
    },
    {
        nombre: 'abonos_historial_precios',
        capability: 'abonos:read',
        escribe: false,
        descripcion: 'Historial de actualizaciones de precio de un abono (inmutable).',
        metodo: 'GET',
        path: '/abonos/{id}/actualizaciones',
        entrada: { id: id('Id del abono.') },
        requeridos: ['id']
    },
    {
        nombre: 'abonos_cambios_erp',
        capability: 'abonos:read',
        escribe: false,
        descripcion: 'Parte de qué hay que registrar en el ERP externo: `nuevos` (activos nunca facturados), `modificados` y `bajas`. Compara contra el snapshot congelado de la última facturación de CADA abono, así que da la diferencia NETA. El criterio es el monto EN PESOS: un abono en USD aparece aunque su precio en dólares no se haya tocado, si se movió la cotización — mirá el campo `cambios` de cada fila para saber por qué está ahí antes de reportarla.',
        metodo: 'GET',
        path: '/abonos/cambios'
    },
    {
        nombre: 'abonos_crear',
        capability: 'abonos:create',
        escribe: true,
        descripcion: 'Crea un abono. Nace INACTIVO salvo que se mande activo=true: así no entra en la facturación hasta que alguien lo revise. Un abono es ARS o USD, nunca las dos.',
        metodo: 'POST',
        path: '/abonos',
        entrada: {
            clienteId: id('Cliente.'),
            servicioId: id('Servicio.'),
            formaFacturacionId: id('Forma de facturación.'),
            descripcion: texto('Descripción del abono.'),
            moneda: opcion(['ARS', 'USD'], 'Moneda.'),
            precio: numero('Precio en pesos (si moneda=ARS).'),
            precioUsd: numero('Precio en dólares (si moneda=USD).'),
            periodoMeses: { type: 'integer', minimum: 1, description: 'Cada cuántos meses se ACTUALIZA el precio.' },
            fechaInicio: fecha('Inicio del abono'),
            observaciones: texto('Notas.'),
            activo: bool('Si nace activo (default false).')
        },
        requeridos: ['clienteId', 'servicioId', 'moneda', 'precio', 'fechaInicio', 'periodoMeses']
    },
    {
        nombre: 'abonos_editar',
        capability: 'abonos:update',
        escribe: true,
        descripcion: '⚠️ REEMPLAZO COMPLETO: valida como un alta y pisa todos los campos, así que leé primero con abonos_ver y reenviá todo. El PRECIO no entra: el endpoint no lo acepta y lo descarta si viene. Para cambiar un monto está abonos_actualizar_precios_preview + _aplicar, que deja la fila en el historial con el precio anterior, el nuevo y la cotización del día.',
        metodo: 'PUT',
        path: '/abonos/{id}',
        entrada: {
            id: id('Id del abono.'),
            clienteId: id('Cliente.'),
            servicioId: id('Servicio.'),
            formaFacturacionId: id('Forma de facturación.'),
            descripcion: texto('Descripción.'),
            moneda: opcion(['ARS', 'USD'], 'Moneda.'),
            fechaInicio: fecha('Inicio del abono'),
            periodoMeses: { type: 'integer', minimum: 1, description: 'Período de actualización, en meses.' },
            observaciones: texto('Notas.')
        },
        requeridos: ['id', 'clienteId', 'servicioId', 'moneda', 'fechaInicio', 'periodoMeses']
    },
    {
        nombre: 'abonos_activar',
        capability: 'abonos:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva un abono. Un abono inactivo no se factura ni suma al total mensual.',
        metodo: 'PATCH',
        path: '/abonos/{id}/active',
        entrada: { id: id('Id del abono.') },
        requeridos: ['id']
    },
    {
        nombre: 'facturaciones_listar',
        capability: 'facturaciones:read',
        escribe: false,
        descripcion: 'Histórico de facturaciones mensuales, con los montos CONGELADOS del momento en que se facturó. Las anuladas quedan afuera salvo que pidas incluirAnuladas.',
        metodo: 'GET',
        path: '/abonos/facturaciones',
        entrada: {
            anio: { type: 'integer', description: 'Año del período.' },
            mes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes del período.' },
            clienteId: id('Filtrar por cliente.'),
            abonoId: id('Filtrar por abono.'),
            incluirAnuladas: bool('Incluir las anuladas (default false).'),
            ...PAGINACION
        }
    },

    // ─── Proyectos y cobranzas ─────────────────────────────────────────────────
    {
        nombre: 'proyectos_listar',
        capability: 'proyectos:read',
        escribe: false,
        descripcion: 'Lista proyectos. Los cerrados van al final. Solo `fechaEstimadaEntrega` alimenta las alertas de entrega (ventana de 5 días); las otras cuatro fechas del ciclo de vida son informativas.',
        metodo: 'GET',
        path: '/proyectos',
        entrada: {
            search: texto('Busca por nombre y cliente.'),
            estado: texto('Uno o varios estados separados por coma.'),
            clienteId: id('Filtrar por cliente.'),
            ...PAGINACION
        }
    },
    {
        nombre: 'proyectos_ver',
        capability: 'proyectos:read',
        escribe: false,
        descripcion: 'Un proyecto con su cliente, servicio y días para la entrega estimada.',
        metodo: 'GET',
        path: '/proyectos/{id}',
        entrada: { id: id('Id del proyecto.') },
        requeridos: ['id']
    },
    {
        nombre: 'proyectos_crear',
        capability: 'proyectos:create',
        escribe: true,
        descripcion: 'Crea un proyecto. Las cinco fechas del ciclo de vida son independientes y opcionales.',
        metodo: 'POST',
        path: '/proyectos',
        entrada: {
            nombre: texto('Nombre del proyecto.'),
            clienteId: id('Cliente.'),
            servicioId: id('Servicio.'),
            estado: opcion(ESTADOS_PROYECTO, 'Estado inicial.'),
            moneda: opcion(['ARS', 'USD'], 'Moneda del presupuesto.'),
            total: numero('Presupuesto total.'),
            fechaConfirmacion: fecha('Confirmación'),
            fechaOnboarding: fecha('Onboarding'),
            fechaAprobacionDiseno: fecha('Aprobación del diseño'),
            fechaEstimadaEntrega: fecha('Entrega ESTIMADA — es la única que dispara alertas'),
            fechaEntrega: fecha('Entrega real'),
            observaciones: texto('Notas.')
        },
        requeridos: ['nombre', 'clienteId', 'estado', 'moneda', 'total']
    },
    {
        nombre: 'proyectos_editar',
        capability: 'proyectos:update',
        escribe: true,
        descripcion: '⚠️ REEMPLAZO COMPLETO: el endpoint valida como un alta y pisa todos los campos, el PRESUPUESTO incluido. Leé primero con proyectos_ver y reenviá todo.',
        metodo: 'PUT',
        path: '/proyectos/{id}',
        entrada: {
            id: id('Id del proyecto.'),
            nombre: texto('Nombre.'),
            clienteId: id('Cliente.'),
            servicioId: id('Servicio.'),
            estado: opcion(ESTADOS_PROYECTO, 'Estado.'),
            moneda: opcion(['ARS', 'USD'], 'Moneda del presupuesto.'),
            total: numero('Presupuesto total.'),
            fechaConfirmacion: fecha('Confirmación'),
            fechaOnboarding: fecha('Onboarding'),
            fechaAprobacionDiseno: fecha('Aprobación del diseño'),
            fechaEstimadaEntrega: fecha('Entrega estimada'),
            fechaEntrega: fecha('Entrega real'),
            observaciones: texto('Notas.')
        },
        requeridos: ['id', 'nombre', 'clienteId', 'estado', 'moneda', 'total']
    },
    {
        nombre: 'cobranzas_de_proyecto',
        capability: 'cobranzas:read',
        escribe: false,
        descripcion: 'Cuotas de un proyecto más sus KPIs (presupuesto, planificado, cobrado, faltante) y la bitácora de auditoría. Las cuotas son SIEMPRE en USD; una cuota ya cobrada tiene los montos congelados al peso real del día en que se cobró.',
        metodo: 'GET',
        path: '/proyectos/{id}/cobranzas',
        entrada: { id: id('Id del proyecto.') },
        requeridos: ['id']
    },
    {
        nombre: 'cobranzas_grilla',
        capability: ['cobranzas:read', 'proyectos:read'],
        escribe: false,
        descripcion: 'Grilla anual proyectos × 12 meses con totales por mes, gran total y lo PENDIENTE de cobrar. El pendiente lo calcula el servidor cuota por cuota: no se obtiene restando cobrado al total, porque lo cobrado está congelado y lo pendiente se convierte al dólar de hoy.',
        metodo: 'GET',
        path: '/proyectos/grilla',
        entrada: { anio: { type: 'integer', description: 'Año de la grilla (default: el actual).' } }
    },
    {
        nombre: 'cobranzas_agregar_cuota',
        capability: 'cobranzas:create',
        escribe: true,
        descripcion: 'Agrega una cuota en USD a un proyecto, en un mes y año. El total de las cuotas no puede superar el presupuesto convertido a USD (un tope de 0 significa sin tope).',
        metodo: 'POST',
        path: '/proyectos/{id}/cobranzas',
        entrada: {
            id: id('Id del proyecto.'),
            montoUsd: numero('Monto de la cuota, en dólares.'),
            anio: { type: 'integer', description: 'Año de la cuota.' },
            mes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes de la cuota.' }
        },
        requeridos: ['id', 'montoUsd', 'anio', 'mes']
    },
    {
        nombre: 'cobranzas_mover',
        capability: 'cobranzas:mover',
        escribe: true,
        descripcion: 'Mueve cuotas PENDIENTES a otro mes/año. Las ya cobradas no se mueven: primero hay que descobrarlas desde la pantalla. Queda auditado.',
        metodo: 'PATCH',
        path: '/proyectos/{id}/cobranzas/mover',
        entrada: {
            id: id('Id del proyecto.'),
            cobranzaIds: ids('Ids de las cuotas a mover.'),
            anio: { type: 'integer', description: 'Año destino.' },
            mes: { type: 'integer', minimum: 1, maximum: 12, description: 'Mes destino.' }
        },
        requeridos: ['id', 'cobranzaIds', 'anio', 'mes']
    },
    {
        nombre: 'cobranzas_editar_monto',
        capability: 'cobranzas:update',
        escribe: true,
        descripcion: 'Cambia el monto en USD de una cuota PENDIENTE. Una cuota cobrada no se edita.',
        metodo: 'PATCH',
        path: '/proyectos/{id}/cobranzas/{cobranzaId}/monto',
        entrada: {
            id: id('Id del proyecto.'),
            cobranzaId: id('Id de la cuota.'),
            montoUsd: numero('Nuevo monto en dólares.')
        },
        requeridos: ['id', 'cobranzaId', 'montoUsd']
    },

    // ─── Catálogos chicos ──────────────────────────────────────────────────────
    {
        nombre: 'areas_listar',
        capability: 'areas:read',
        escribe: false,
        descripcion: 'Áreas de la empresa: agrupan servicios y empleados y clasifican la facturación.',
        metodo: 'GET',
        path: '/areas',
        entrada: { search: texto('Busca por nombre.'), activo: opcion(['true', 'false'], 'Filtrar por activo.'), ...PAGINACION }
    },
    {
        nombre: 'servicios_listar',
        capability: 'servicios:read',
        escribe: false,
        descripcion: 'Servicios que vende la empresa, con su área.',
        metodo: 'GET',
        path: '/servicios',
        entrada: { search: texto('Busca por nombre.'), activo: opcion(['true', 'false'], 'Filtrar por activo.'), ...PAGINACION }
    },
    {
        nombre: 'formas_facturacion_listar',
        capability: 'formas-facturacion:read',
        escribe: false,
        descripcion: 'Formas de facturación con sus totales. Cada moneda va en la suya (`totalArs` y `totalUsd`, sin convertir) y además hay `totalEnPesos`, que junta las dos al cambio del día — la cotización usada viaja en `meta`. Los totales suman SOLO los abonos activos, por eso también viene `abonosActivos`.',
        metodo: 'GET',
        path: '/formas-facturacion',
        entrada: { search: texto('Busca por nombre.'), activo: opcion(['true', 'false'], 'Filtrar por activo.'), ...PAGINACION }
    },

    // ─── Clientes: altas/bajas y accesos al portal ─────────────────────────────
    {
        nombre: 'clientes_activar',
        capability: 'clientes:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva un cliente. Un cliente inactivo no aparece en los selectores de abonos, proyectos ni incidencias.',
        metodo: 'PATCH',
        path: '/clientes/{id}/active',
        entrada: { id: id('Id del cliente.') },
        requeridos: ['id']
    },
    {
        nombre: 'clientes_restaurar',
        capability: 'clientes:create',
        escribe: true,
        descripcion: 'Reactiva un cliente ELIMINADO. Es la salida del 409 EXISTE_ELIMINADO que devuelve clientes_crear cuando el nombre ya existe en un borrado.',
        metodo: 'PATCH',
        path: '/clientes/{id}/restore',
        entrada: { id: id('Id del cliente eliminado.') },
        requeridos: ['id']
    },
    {
        nombre: 'clientes_eliminar',
        capability: 'clientes:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Da de baja al cliente. Es baja lógica y se puede restaurar, pero desaparece de todos '
            + 'los listados y selectores. Sus abonos, proyectos y facturaciones NO se borran: el histórico '
            + 'se conserva, y un abono eliminado que estaba facturado aparece como BAJA en el parte del ERP.',
        descripcion: 'Elimina un cliente (baja lógica). Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/clientes/{id}',
        entrada: { id: id('Id del cliente.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { cliente: await api('GET', `/clientes/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const c = ctx?.cliente || {};
            return [
                `Cliente: ${c.nombre || `id ${a.id}`}`,
                c.abonosCount != null ? `Tiene ${c.abonosCount} abono(s).` : '',
                '\nEs baja LÓGICA: se puede restaurar con clientes_restaurar.'
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'clientes_usuarios_listar',
        capability: 'clientes:usuarios',
        escribe: false,
        descripcion: 'Cuentas del PORTAL de un cliente: las personas de ese cliente que entran a cargar incidencias. El portal tiene login y URL aparte, y estas cuentas no son usuarios del sistema interno.',
        metodo: 'GET',
        path: '/clientes/{id}/usuarios',
        entrada: { id: id('Id del cliente.') },
        requeridos: ['id']
    },
    {
        nombre: 'clientes_usuarios_crear',
        capability: 'clientes:usuarios',
        escribe: true,
        peligrosa: true,
        advertencia: 'Crea un acceso al PORTAL DE CLIENTES: esa persona va a poder entrar desde internet y '
            + 'ver las incidencias de este cliente. El portal no tiene auto-registro ni recuperación de '
            + 'contraseña — la contraseña que pongas acá es la que hay que pasarle.',
        descripcion: 'Da de alta una cuenta del portal para un cliente. La contraseña se hashea con argon2id antes de guardarse. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/clientes/{id}/usuarios',
        entrada: {
            id: id('Id del cliente.'),
            nombre: texto('Nombre de la persona.'),
            email: texto('Email con el que va a entrar. Único.'),
            password: texto('Contraseña inicial (mínimo 8 caracteres).')
        },
        requeridos: ['id', 'nombre', 'email', 'password'],
        resumir: (_d, a) => `Nuevo acceso al portal para el cliente ${a.id}: ${a.nombre} <${a.email}>.`
    },
    {
        nombre: 'clientes_usuarios_editar',
        capability: 'clientes:usuarios',
        escribe: true,
        descripcion: 'Edita una cuenta del portal. Es PARCIAL: mandá solo lo que cambia. Mandar `password` le resetea la contraseña — el portal no tiene recuperación, así que es la única forma de devolverle el acceso a alguien que la perdió.',
        metodo: 'PUT',
        path: '/clientes/{id}/usuarios/{uid}',
        entrada: {
            id: id('Id del cliente.'),
            uid: id('Id de la cuenta del portal.'),
            nombre: texto('Nombre.'),
            email: texto('Email.'),
            password: texto('Contraseña nueva (mínimo 8). Omitila para no cambiarla.')
        },
        requeridos: ['id', 'uid']
    },
    {
        nombre: 'clientes_usuarios_activar',
        capability: 'clientes:usuarios',
        escribe: true,
        descripcion: 'Activa o desactiva una cuenta del portal. Es la forma reversible de cortarle el acceso a alguien sin borrarle la cuenta.',
        metodo: 'PATCH',
        path: '/clientes/{id}/usuarios/{uid}/active',
        entrada: { id: id('Id del cliente.'), uid: id('Id de la cuenta.') },
        requeridos: ['id', 'uid']
    },
    {
        nombre: 'clientes_usuarios_eliminar',
        capability: 'clientes:usuarios',
        escribe: true,
        peligrosa: true,
        advertencia: 'Le saca el acceso al portal a esa persona. Si solo querés suspenderlo, '
            + 'clientes_usuarios_activar es reversible.',
        descripcion: 'Elimina una cuenta del portal. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/clientes/{id}/usuarios/{uid}',
        entrada: { id: id('Id del cliente.'), uid: id('Id de la cuenta.') },
        requeridos: ['id', 'uid'],
        resumir: (_d, a) => `Se elimina la cuenta de portal ${a.uid} del cliente ${a.id}.`
    },

    // ─── Abonos: baja y marcas del ERP ─────────────────────────────────────────
    {
        nombre: 'abonos_eliminar',
        capability: 'abonos:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Da de baja el abono. Sus FACTURACIONES se conservan (son snapshots históricos), y si '
            + 'estaba facturado va a aparecer como BAJA en el parte de cambios para el ERP — que es lo que '
            + 'hay que registrar allá.',
        descripcion: 'Elimina un abono (baja lógica). Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/abonos/{id}',
        entrada: { id: id('Id del abono.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { abono: await api('GET', `/abonos/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const ab = ctx?.abono || {};
            return [
                `Abono #${a.id}: ${ab.cliente?.nombre || ab.clienteNombre || '?'} — ${ab.servicio?.nombre || ab.servicioNombre || '?'}`,
                ab.precio != null ? `Precio: ${ab.precio} ${ab.moneda || ''}` : '',
                '\nLas facturaciones históricas NO se borran.'
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'abonos_marcar_cargado_erp',
        capability: 'abonos:update',
        escribe: true,
        descripcion: 'Tacha una fila del parte de cambios como YA cargada en el ERP, para no perder el hilo yendo fila por fila. ⚠️ La marca guarda los VALORES del momento —los recalcula el SERVIDOR, no se los manda el cliente—, así que CADUCA SOLA si el abono vuelve a cambiar (la cotización incluida) y la fila reaparece pendiente. Es de la EMPRESA, no de quien marcó: si uno carga media lista y sigue otro, el segundo ve lo hecho.',
        metodo: 'POST',
        path: '/abonos/cambios/{id}/marcar',
        entrada: { id: id('Id del abono.') },
        requeridos: ['id']
    },
    {
        nombre: 'abonos_desmarcar_cargado_erp',
        capability: 'abonos:update',
        escribe: true,
        descripcion: 'Saca la marca de «cargado en el ERP» (se marcó por error, o hay que volver a cargarlo).',
        metodo: 'DELETE',
        path: '/abonos/cambios/{id}/marcar',
        entrada: { id: id('Id del abono.') },
        requeridos: ['id']
    },
    {
        nombre: 'facturaciones_anular',
        capability: 'facturaciones:anular',
        escribe: true,
        peligrosa: true,
        advertencia: 'Anular deshace un cobro registrado. Queda AUDITADO con el motivo y el período vuelve a '
            + 'quedar facturable, pero la anulación en sí no se deshace. Ojo con el efecto en el ERP: una '
            + 'facturación anulada deja de contar como «lo que el ERP sabe», así que ese abono puede '
            + 'reaparecer en el parte de cambios.',
        descripcion: 'Anula una facturación con un motivo obligatorio. El abono vuelve a poder facturarse en ese período. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/abonos/facturaciones/{id}/anular',
        entrada: { id: id('Id de la facturación.'), motivo: texto('Por qué se anula. Obligatorio, queda en la auditoría.') },
        requeridos: ['id', 'motivo'],
        resumir: (_d, a) => `Se anula la facturación #${a.id}.\nMotivo: ${a.motivo}`
    },

    // ─── Proyectos y cobranzas: bajas y cobro ──────────────────────────────────
    {
        nombre: 'proyectos_eliminar',
        capability: 'proyectos:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina el proyecto. El backend lo RECHAZA con 409 si tiene cobranzas ya cobradas: esa '
            + 'plata está registrada y no se borra por un costado.',
        descripcion: 'Elimina un proyecto (baja lógica). 409 si tiene cobranzas cobradas. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/proyectos/{id}',
        entrada: { id: id('Id del proyecto.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { proyecto: await api('GET', `/proyectos/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const pr = ctx?.proyecto || {};
            return `Proyecto #${a.id}: ${pr.nombre || '?'}${pr.cliente?.nombre ? ` (${pr.cliente.nombre})` : ''}\nEstado: ${pr.estado || '?'}`;
        }
    },
    {
        nombre: 'cobranzas_cobrar',
        capability: 'cobranzas:cobrar',
        escribe: true,
        peligrosa: true,
        advertencia: 'Registrar un cobro CONGELA los montos: la cuota queda con el peso real que ingresás y '
            + 'con la cotización DERIVADA de él (pesos ÷ dólares), no con la del día. A partir de ahí la '
            + 'cuota no se mueve, no se edita y no se elimina — para cualquiera de esas cosas hay que '
            + 'descobrarla primero, y todo queda en la bitácora.',
        descripcion: 'Cobra una cuota ingresando el PESO REAL que entró. La cotización no se manda: se calcula como pesos ÷ monto en USD y se congela junto con los montos. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/proyectos/{id}/cobranzas/{cobranzaId}/cobrar',
        entrada: {
            id: id('Id del proyecto.'),
            cobranzaId: id('Id de la cuota.'),
            montoPesos: numero('El peso REAL que entró. Mayor a 0.')
        },
        requeridos: ['id', 'cobranzaId', 'montoPesos'],
        contexto: async (args, api) => {
            try {
                const c = await api('GET', `/proyectos/${args.id}/cobranzas`);
                const cuotas = Array.isArray(c) ? c : (c?.cobranzas || c?.rows || []);
                return { cuota: cuotas.find(x => Number(x.id) === Number(args.cobranzaId)) || null };
            } catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const q = ctx?.cuota;
            const usd = q?.montoUsd != null ? Number(q.montoUsd) : null;
            return [
                `Cuota #${a.cobranzaId} del proyecto ${a.id}`,
                usd != null ? `Pactada en US$ ${usd}` : '',
                `Se registra un cobro de $${Number(a.montoPesos).toLocaleString('es-AR')}`,
                usd ? `Cotización derivada: ${(Number(a.montoPesos) / usd).toFixed(2)}` : '',
                '\nLos montos quedan CONGELADOS.'
            ].filter(Boolean).join('\n');
        }
    },
    {
        nombre: 'cobranzas_descobrar',
        capability: 'cobranzas:descobrar',
        escribe: true,
        peligrosa: true,
        advertencia: 'Deshace el cobro: la cuota vuelve a PENDIENTE y pierde los montos congelados. El cobro '
            + 'original queda en la bitácora de auditoría, pero el dato de cuánto entró y a qué cambio deja '
            + 'de estar en la cuota.',
        descripcion: 'Descobra una cuota (vuelve a pendiente). Es el paso previo obligatorio para mover, editar o eliminar una cuota ya cobrada. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/proyectos/{id}/cobranzas/{cobranzaId}/descobrar',
        entrada: { id: id('Id del proyecto.'), cobranzaId: id('Id de la cuota.') },
        requeridos: ['id', 'cobranzaId'],
        resumir: (_d, a) => `Se descobra la cuota #${a.cobranzaId} del proyecto ${a.id}: vuelve a pendiente y pierde los montos congelados.`
    },
    {
        nombre: 'cobranzas_eliminar_cuota',
        capability: 'cobranzas:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Elimina la cuota. Solo se puede si está PENDIENTE: una cobrada hay que descobrarla '
            + 'primero. Queda en la bitácora de auditoría del proyecto.',
        descripcion: 'Elimina una cuota pendiente. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/proyectos/{id}/cobranzas/{cobranzaId}',
        entrada: { id: id('Id del proyecto.'), cobranzaId: id('Id de la cuota.') },
        requeridos: ['id', 'cobranzaId'],
        resumir: (_d, a) => `Se elimina la cuota #${a.cobranzaId} del proyecto ${a.id}.`
    },

    // ─── Catálogos chicos: el ABM completo, generado ───────────────────────────
    ...abmCatalogo({
        clave: 'areas', basePath: '/areas', cap: 'areas', singular: 'un área',
        campos: { descripcion: texto('Para qué es.'), orden: { type: 'integer', description: 'Orden en los listados.' } },
        notaBorrado: 'Un área con servicios asociados no se puede eliminar.'
    }),
    ...abmCatalogo({
        clave: 'servicios', basePath: '/servicios', cap: 'servicios', singular: 'un servicio',
        campos: { descripcion: texto('Para qué es.'), areaId: id('Área a la que pertenece.') },
        notaBorrado: 'Un servicio con abonos o proyectos no se puede eliminar.'
    }),
    ...abmCatalogo({
        clave: 'formas_facturacion', basePath: '/formas-facturacion', cap: 'formas-facturacion',
        singular: 'una forma de facturación',
        notaBorrado: 'Una forma con abonos asociados no se puede eliminar.'
    })
];
