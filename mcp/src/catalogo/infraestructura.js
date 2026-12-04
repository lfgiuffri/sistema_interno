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

import { bool, fecha, id, opcion, texto } from './_tipos.js';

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
    {
        nombre: 'cotizacion_dolar',
        capability: 'configuracion:read',
        escribe: false,
        descripcion: 'Configuración de negocio, incluida la COTIZACION_DOLAR vigente y el REDONDEO_ABONOS. Todos los montos en pesos de los abonos en USD dependen de ese número.',
        metodo: 'GET',
        path: '/app-config'
    }
];
