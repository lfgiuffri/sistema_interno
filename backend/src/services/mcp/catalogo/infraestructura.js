/**
 * Sistema Interno MCP — Catálogo de INFRAESTRUCTURA: servidores y sitios web.
 *
 * Es el módulo más delicado del sistema y por eso el recorte es el más duro:
 *
 * ⚠️ NO EXISTE acá —y no se agrega sin una conversación— nada de FullGlass: ni lanzar SQL
 * masivo contra las bases de los clientes (`POST /mantenimiento/trabajos`), ni el deploy, ni
 * el cambio de rama, ni aprobar el canario, ni configurar los comandos (`/config-bd`,
 * `/config-deploy`), ni emitir tokens de agente. Esas operaciones corren COMO ROOT en los VPS
 * de los clientes y un error tumba producción ajena. La defensa que tienen —el canario que
 * frena hasta que una persona aprueba, y el "CONFIRMO" escrito a mano ante una sentencia
 * catastrófica— está pensada para una persona mirando una pantalla, no para un modelo
 * encadenando pasos. Se siguen haciendo desde Mantenimiento → Ejecuciones.
 *
 * Lo que SÍ está es todo lo de diagnóstico, que es para lo que conviene tener el MCP:
 * ver qué está caído, por qué, desde cuándo y qué vence.
 */

import { bool, fecha, id, ids, numero, opcion, texto } from './_tipos.js';

/** @type {import('./_tipos.js').EntradaCatalogo[]} */
export default [
    // ─── Servidores ────────────────────────────────────────────────────────────
    {
        nombre: 'servidores_listar',
        capability: 'servidores:read',
        escribe: false,
        descripcion: 'Todos los VPS monitoreados con su último estado y sus métricas (CPU, RAM, disco). El estado sale del HEARTBEAT: un servidor sin reporte por N minutos es `offline`, lo que detecta al servidor colgado que un ping no ve. Los de terceros (monitorea=false) se prueban por TCP.',
        metodo: 'GET',
        path: '/mantenimiento/servidores'
    },
    {
        nombre: 'servidores_ver',
        capability: 'servidores:read',
        escribe: false,
        descripcion: 'Ficha de un servidor: métricas, umbrales efectivos, incidentes y qué alertas tiene encendidas. Apagar una alerta NO apaga el monitoreo: la métrica y el estado siguen, solo deja de avisar.',
        metodo: 'GET',
        path: '/mantenimiento/servidores/{id}',
        entrada: { id: id('Id del servidor.') },
        requeridos: ['id']
    },

    // ─── Sitios web ────────────────────────────────────────────────────────────
    {
        nombre: 'sitios_listar',
        capability: 'sitios:read',
        escribe: false,
        descripcion: 'Sitios web monitoreados con disponibilidad, vencimiento de dominio y de certificado TLS. TRES estados, no dos: `online` (2xx y el marcador del footer), `sin_marcador` (contesta pero lo que sirve no es nuestro sitio — típicamente un deploy roto) y `offline`. Un sitio resume sus vistas: "2 de 3 OK", y el estado es el PEOR de ellas. El estado de los vencimientos se deriva de la fecha en cada consulta.',
        metodo: 'GET',
        path: '/mantenimiento/sitios'
    },
    {
        nombre: 'sitios_ver',
        capability: 'sitios:read',
        escribe: false,
        descripcion: 'Ficha de un sitio: sus vistas, últimos chequeos, incidentes, dominio y TLS. Dominio y certificado son del SITIO (son del host, no de la ruta); la disponibilidad es por vista.',
        metodo: 'GET',
        path: '/mantenimiento/sitios/{id}',
        entrada: { id: id('Id del sitio.') },
        requeridos: ['id']
    },
    {
        nombre: 'sitios_vistas',
        capability: 'sitios:read',
        escribe: false,
        descripcion: 'URLs chequeables de un sitio. Cada una tiene su propio "lo administramos nosotros" y puede pisar el id del marcador. Todo sitio tiene al menos la vista `/` y la última no se puede eliminar.',
        metodo: 'GET',
        path: '/mantenimiento/sitios/{id}/vistas',
        entrada: { id: id('Id del sitio.') },
        requeridos: ['id']
    },
    {
        nombre: 'sitios_velocidad',
        capability: 'sitios:read',
        escribe: false,
        descripcion: 'Histórico de tiempo de respuesta de un sitio. `hora` sale siempre del detalle (ventana de 48 h); `dia`, `mes` y `anio` salen del rollup permanente, salvo el día de hoy, que todavía no está consolidado. El promedio IGNORA los chequeos que no respondieron: un timeout es una caída, no latencia.',
        metodo: 'GET',
        path: '/mantenimiento/sitios/{id}/velocidad',
        entrada: {
            id: id('Id del sitio.'),
            granularidad: opcion(['hora', 'dia', 'mes', 'anio'], 'Granularidad de la serie.'),
            vistaId: id('Acotar a una vista; si se omite, es el sitio entero.')
        },
        requeridos: ['id']
    },
    {
        nombre: 'sitios_chequear_ahora',
        capability: 'sitios:update',
        escribe: true,
        descripcion: 'Fuerza un chequeo inmediato de un sitio sin esperar al ciclo de 5 minutos. Es de diagnóstico: no cambia configuración. Si el resultado es un 403 con Cloudflare adelante, el motivo lo dice explícitamente — ningún chequeo HTTP puede resolver un desafío de Cloudflare.',
        metodo: 'POST',
        path: '/mantenimiento/sitios/{id}/chequear',
        entrada: { id: id('Id del sitio.') },
        requeridos: ['id']
    },
    {
        nombre: 'sitios_editar',
        capability: 'sitios:update',
        escribe: true,
        descripcion: '⚠️ REEMPLAZO COMPLETO: valida como un alta, así que leé primero con sitios_ver y reenviá todo. ⚠️ `verificaMarcador` en un sitio de terceros lo deja en `sin_marcador` para siempre: ahí tiene que ir en false. La fecha de vencimiento de dominio cargada a mano apaga el refresco automático por RDAP para que no la pise.',
        metodo: 'PUT',
        path: '/mantenimiento/sitios/{id}',
        entrada: {
            id: id('Id del sitio.'),
            nombre: texto('Nombre del sitio.'),
            url: texto('URL principal.'),
            servidorId: id('Servidor donde vive.'),
            servicioId: id('Servicio asociado.'),
            verificaMarcador: bool('Exigir el marcador del footer. false para sitios de terceros.'),
            marcadorId: texto('Id del marcador, si pisa el global.'),
            puertoChequeo: { type: 'integer', description: 'Puerto para el chequeo TCP.' },
            usaFullglass: bool('Si corre FullGlass.'),
            rutaFullglass: texto('Carpeta del cliente en el servidor — es el puente entre la URL monitoreada y el disco.'),
            dominioVenceAt: fecha('Vencimiento del dominio, a mano (apaga el refresco por RDAP)'),
            observaciones: texto('Notas.')
        },
        requeridos: ['id', 'nombre', 'url']
    },

    // ─── Panel ─────────────────────────────────────────────────────────────────
    {
        nombre: 'panel',
        capability: 'dashboard:read',
        escribe: false,
        descripcion: 'El Panel: qué está pasando AHORA. Cotización del dólar, contadores y alertas de abonos, facturación del mes, proyectos e infraestructura. Cada bloque exige su propia capability y los que no tengas simplemente no vienen. No calcula series anuales (eso es estadisticas).',
        metodo: 'GET',
        path: '/dashboard'
    },
    {
        nombre: 'estadisticas',
        capability: 'estadisticas:read',
        escribe: false,
        descripcion: 'Estadísticas anuales: abonos vs proyectos mes a mes, abonos por servicio, facturación por área y progreso de sueldos. Cada gráfico exige ver TODAS sus fuentes; si te falta alguna, ese bloque viene en null. Lo cobrado va CONGELADO.',
        metodo: 'GET',
        path: '/dashboard/estadisticas',
        entrada: { anio: { type: 'integer', description: 'Año (default: el actual).' } }
    },

    // ─── Servidores: ABM ───────────────────────────────────────────────────────
    {
        nombre: 'servidores_crear',
        capability: 'servidores:create',
        escribe: true,
        descripcion: 'Da de alta un VPS para monitorear. Después hay que instalar el agente en ese servidor con el token que devuelve servidores_regenerar_token: la app NO se conecta al servidor, es el agente el que reporta. ⚠️ `tieneFullglass` es el primer filtro de todo lo de FullGlass (SQL masivo, deploy, rama): sin esa marca el servidor no muestra ni acepta nada de eso, y marcarlo DESPUÉS de instalar el agente obliga a volver a correr el instalador ahí. `monitorea: false` es para los de terceros: se prueban por TCP en vez de esperar el heartbeat del agente.',
        metodo: 'POST',
        path: '/mantenimiento/servidores',
        entrada: {
            nombre: texto('Nombre del servidor.'),
            ip: texto('IP o host.'),
            monitorea: bool('true = reporta un agente nuestro; false = es de un tercero y se prueba por TCP.'),
            puertoChequeo: { type: 'integer', minimum: 1, maximum: 65535, description: 'Puerto para el chequeo TCP.' },
            tieneFullglass: bool('Si aloja FullGlass. Habilita SQL masivo, deploy y cambio de rama.'),
            umbralCpu: { type: 'integer', minimum: 50, maximum: 100, description: 'Override del umbral global de CPU.' },
            umbralRam: { type: 'integer', minimum: 50, maximum: 100, description: 'Override del umbral global de RAM.' },
            umbralDisco: { type: 'integer', minimum: 50, maximum: 100, description: 'Override del umbral global de disco.' },
            alertaOffline: bool('Avisar si se cae (default true).'),
            alertaCpu: bool('Avisar por CPU (default true).'),
            alertaRam: bool('Avisar por RAM (default true).'),
            alertaDisco: bool('Avisar por disco (default true).'),
            observaciones: texto('Notas.'),
            activo: bool('Si nace activo.')
        },
        requeridos: ['nombre', 'ip']
    },
    {
        nombre: 'servidores_editar',
        capability: 'servidores:update',
        escribe: true,
        descripcion: '⚠️ REEMPLAZO COMPLETO: valida como un alta, así que `nombre` e `ip` son obligatorios y lo que no mandes se pisa. Leé primero con servidores_ver. ⚠️ Los comandos de deploy y la config de base NO se pueden tocar por acá aunque los mandes: viven en endpoints propios con capabilities distintas, justamente para que tener `servidores:update` no alcance para setear un comando que corre como root. Apagar una alerta NO apaga el monitoreo (la métrica y el estado siguen) y cierra en silencio su incidente abierto.',
        metodo: 'PUT',
        path: '/mantenimiento/servidores/{id}',
        entrada: {
            id: id('Id del servidor.'),
            nombre: texto('Nombre.'),
            ip: texto('IP o host.'),
            monitorea: bool('Si reporta un agente nuestro.'),
            puertoChequeo: { type: 'integer', description: 'Puerto para el chequeo TCP.' },
            tieneFullglass: bool('Si aloja FullGlass.'),
            umbralCpu: { type: 'integer', description: 'Umbral de CPU.' },
            umbralRam: { type: 'integer', description: 'Umbral de RAM.' },
            umbralDisco: { type: 'integer', description: 'Umbral de disco.' },
            alertaOffline: bool('Avisar si se cae.'),
            alertaCpu: bool('Avisar por CPU.'),
            alertaRam: bool('Avisar por RAM.'),
            alertaDisco: bool('Avisar por disco.'),
            observaciones: texto('Notas.'),
            activo: bool('Activo.')
        },
        requeridos: ['id', 'nombre', 'ip']
    },
    {
        nombre: 'servidores_activar',
        capability: 'servidores:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva el monitoreo de un servidor.',
        metodo: 'PATCH',
        path: '/mantenimiento/servidores/{id}/active',
        entrada: { id: id('Id del servidor.') },
        requeridos: ['id']
    },
    {
        nombre: 'servidores_regenerar_token',
        capability: 'servidores:update',
        escribe: true,
        peligrosa: true,
        advertencia: 'Genera un token NUEVO e INVALIDA el anterior: el agente que esté instalado en ese '
            + 'servidor va a dejar de reportar hasta que se lo reinstale con el token nuevo. El token se '
            + 'guarda HASHEADO y se muestra UNA SOLA VEZ — si se pierde, hay que regenerarlo otra vez.',
        descripcion: 'Regenera el token del agente de un servidor. Es lo que se usa al dar de alta un servidor o si el token se comprometió. Pide confirmación de la persona.',
        metodo: 'POST',
        path: '/mantenimiento/servidores/{id}/token',
        entrada: { id: id('Id del servidor.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { servidor: await api('GET', `/mantenimiento/servidores/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const sv = ctx?.servidor || {};
            return [
                `Servidor: ${sv.nombre || `id ${a.id}`}${sv.estado ? ` [${sv.estado}]` : ''}`,
                '\n🔴 El agente instalado AHÍ va a dejar de reportar hasta que se lo reinstale con el token nuevo.',
                'El token se muestra una sola vez.'
            ].join('\n');
        }
    },
    {
        nombre: 'servidores_eliminar',
        capability: 'servidores:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Deja de monitorear ese servidor. Sus métricas e incidentes históricos quedan, pero el '
            + 'servidor desaparece de los listados y el agente que siga instalado ahí va a reportar contra '
            + 'un servidor que ya no existe.',
        descripcion: 'Elimina un servidor del monitoreo (baja lógica). Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/mantenimiento/servidores/{id}',
        entrada: { id: id('Id del servidor.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { servidor: await api('GET', `/mantenimiento/servidores/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => `Servidor: ${ctx?.servidor?.nombre || `id ${a.id}`}\nDeja de monitorearse.`
    },

    // ─── Sitios web: ABM ───────────────────────────────────────────────────────
    {
        nombre: 'sitios_crear',
        capability: 'sitios:create',
        escribe: true,
        descripcion: 'Da de alta un sitio web para monitorear. Nace con la vista `/` (la home) y se chequea cada 5 minutos. ⚠️ `verificaMarcador` en true exige que la respuesta traiga el marcador del footer para contar como `online`: en un sitio de TERCEROS hay que ponerlo en false o va a quedar en `sin_marcador` para siempre. `usaFullglass` + `rutaFullglass` son el puente entre la URL monitoreada y la carpeta del cliente en el disco: sin ese vínculo no hay forma de cruzar el sitio con el servidor para el SQL masivo o el cambio de rama.',
        metodo: 'POST',
        path: '/mantenimiento/sitios',
        entrada: {
            nombre: texto('Nombre del sitio.'),
            url: texto('URL principal (con https://).'),
            servidorId: id('Servidor donde vive (ver servidores_listar).'),
            servicioId: id('Servicio asociado.'),
            verificaMarcador: bool('Exigir el marcador del footer. false para sitios de terceros.'),
            usaFullglass: bool('Si corre FullGlass.'),
            rutaFullglass: texto('Carpeta del cliente en el servidor (ej. /home/cliente).'),
            dominioVenceAt: fecha('Vencimiento del dominio, a mano. Apaga el refresco automático por RDAP'),
            observacion: texto('Notas.'),
            activo: bool('Si nace activo.')
        },
        requeridos: ['nombre', 'url']
    },
    {
        nombre: 'sitios_activar',
        capability: 'sitios:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva el monitoreo de un sitio. Un sitio inactivo no se chequea ni alerta.',
        metodo: 'PATCH',
        path: '/mantenimiento/sitios/{id}/active',
        entrada: { id: id('Id del sitio.') },
        requeridos: ['id']
    },
    {
        nombre: 'sitios_consultar_dominio',
        capability: 'sitios:update',
        escribe: true,
        descripcion: 'Consulta por RDAP el vencimiento del dominio y lo guarda. ⚠️ Si RDAP falla, la fecha que ya estaba NO se borra. Los TLD sin RDAP (.io, .uy, .cl) hay que cargarlos a mano con sitios_editar, y esa carga manual apaga el refresco automático para que el diario no la pise.',
        metodo: 'POST',
        path: '/mantenimiento/sitios/{id}/dominio',
        entrada: { id: id('Id del sitio.') },
        requeridos: ['id']
    },
    {
        nombre: 'sitios_eliminar',
        capability: 'sitios:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Deja de monitorear ese sitio: nadie se va a enterar si se cae, si vence el dominio o '
            + 'si vence el certificado. Si solo querés pausarlo, sitios_activar es reversible.',
        descripcion: 'Elimina un sitio del monitoreo (baja lógica). Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/mantenimiento/sitios/{id}',
        entrada: { id: id('Id del sitio.') },
        requeridos: ['id'],
        contexto: async (args, api) => {
            try { return { sitio: await api('GET', `/mantenimiento/sitios/${args.id}`) }; }
            catch (e) { return { error: e.message }; }
        },
        resumir: (_d, a, ctx) => {
            const st = ctx?.sitio || {};
            return `Sitio: ${st.nombre || `id ${a.id}`}\n${st.url || ''}\n\nDeja de monitorearse.`;
        }
    },

    // ─── Vistas de un sitio (las URLs que se chequean) ─────────────────────────
    {
        nombre: 'sitios_vista_crear',
        capability: 'sitios:update',
        escribe: true,
        descripcion: 'Agrega una URL chequeable a un sitio. Cada vista tiene su propio «lo administramos nosotros» y puede pisar el id del marcador. El SITIO resume sus vistas («2 de 3 OK», estado = el peor) y la alerta es POR VISTA.',
        metodo: 'POST',
        path: '/mantenimiento/sitios/{id}/vistas',
        entrada: {
            id: id('Id del sitio.'),
            ruta: texto('Ruta a chequear (ej. /tienda).'),
            nombre: texto('Nombre para mostrar.'),
            verificaMarcador: bool('Exigir el marcador en esta vista.'),
            marcadorId: texto('Id del marcador, si pisa el global.'),
            activo: bool('Si nace activa.')
        },
        requeridos: ['id', 'ruta']
    },
    {
        nombre: 'sitios_vista_editar',
        capability: 'sitios:update',
        escribe: true,
        descripcion: 'Edita una vista. Es PARCIAL: mandá solo lo que cambia. Ojo que el id es el de la VISTA, no el del sitio.',
        metodo: 'PUT',
        path: '/mantenimiento/sitios/vistas/{id}',
        entrada: {
            id: id('Id de la VISTA.'),
            ruta: texto('Ruta.'),
            nombre: texto('Nombre.'),
            verificaMarcador: bool('Exigir el marcador.'),
            marcadorId: texto('Id del marcador.'),
            activo: bool('Activa.')
        },
        requeridos: ['id']
    },
    {
        nombre: 'sitios_vista_activar',
        capability: 'sitios:toggle',
        escribe: true,
        descripcion: 'Activa o desactiva una vista. El id es el de la VISTA.',
        metodo: 'PATCH',
        path: '/mantenimiento/sitios/vistas/{id}/active',
        entrada: { id: id('Id de la vista.') },
        requeridos: ['id']
    },
    {
        nombre: 'sitios_vistas_ordenar',
        capability: 'sitios:update',
        escribe: true,
        descripcion: 'Reordena las vistas de un sitio. Mandá los ids en el orden deseado.',
        metodo: 'PUT',
        path: '/mantenimiento/sitios/{id}/vistas/orden',
        entrada: { id: id('Id del sitio.'), ids: ids('Ids de las vistas, en el orden deseado.') },
        requeridos: ['id', 'ids']
    },
    {
        nombre: 'sitios_vista_eliminar',
        capability: 'sitios:delete',
        escribe: true,
        peligrosa: true,
        advertencia: 'Esa URL deja de chequearse. ⚠️ La ÚLTIMA vista de un sitio no se puede eliminar (409): '
            + 'un sitio sin URLs dejaría de monitorearse en silencio, que es el peor resultado.',
        descripcion: 'Elimina una vista de un sitio. El id es el de la VISTA. Pide confirmación de la persona.',
        metodo: 'DELETE',
        path: '/mantenimiento/sitios/vistas/{id}',
        entrada: { id: id('Id de la vista.') },
        requeridos: ['id'],
        resumir: (_d, a) => `Se elimina la vista #${a.id}: esa URL deja de chequearse.`
    }
];
