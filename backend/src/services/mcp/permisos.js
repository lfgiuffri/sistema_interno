/**
 * Sistema Interno MCP — Decisión de permisos.
 *
 * ⚠️ ESTO NO ES LA SEGURIDAD DEL SISTEMA. Es la capa de VISIBILIDAD.
 *
 * Quien autoriza de verdad es `requireCapability` en el backend, que corre en cada ruta y
 * relee el rol de la base en cada pedido. Si este filtro fallara y publicara una herramienta
 * de más, la llamada igual terminaría en un 403: el backend no confía en el cliente y hace
 * bien. Lo que aporta este archivo es que el usuario (y el modelo) no VEA funcionalidad que
 * no puede usar — que es exactamente lo que se pidió: sin `abonos:read` no tiene que existir
 * ninguna herramienta de abonos en la sesión.
 *
 * La regla es una copia literal de `roleHasCapability` de `kernel/capability.js`. Si allá
 * cambia (por ejemplo, si algún día se aceptan comodines por módulo tipo `abonos:*`), acá
 * hay que cambiarla en el mismo commit o las dos capas opinan distinto.
 */

/** Capability comodín: el rol Administrador la tiene y puede todo. */
const COMODIN = '*';

/**
 * ¿El set de capabilities cubre la requerida?
 * @param {string[]} caps - Capabilities del rol (las de `GET /me`).
 * @param {string} cap - Capability requerida.
 * @returns {boolean} true si puede.
 */
export const tieneCapability = (caps, cap) => caps.includes(COMODIN) || caps.includes(cap);

/**
 * ¿El usuario puede usar esta herramienta?
 *
 * Una herramienta puede exigir VARIAS capabilities y se piden TODAS, no alguna: por ejemplo
 * la grilla de cobranzas necesita `cobranzas:read` y `proyectos:read` porque muestra las dos
 * cosas, y publicarla con una sola daría una herramienta que devuelve la mitad o un 403.
 * @param {string[]} caps - Capabilities del rol.
 * @param {object} herramienta - Entrada del catálogo.
 * @returns {boolean} true si se publica.
 */
export const puedeUsar = (caps, herramienta) => {
    // Algunas rutas no llevan capability PORQUE el alcance es duro por `userId` en el
    // service: la cuenta propia y las notificaciones personales, igual que `/me`. No es un
    // agujero: no hay forma de pedir las de otro. Se publican siempre, como el backend.
    if (herramienta.sinCapability) return true;
    // `capabilityAlguna` = alcanza con UNA. Espeja a `puedeAlguna` del controller de
    // mantenimiento: el historial de trabajos mezcla SQL y deploy, y se ve entero con
    // cualquiera de las dos capabilities de ejecución.
    if (herramienta.capabilityAlguna) {
        return herramienta.capabilityAlguna.some(cap => tieneCapability(caps, cap));
    }
    const requeridas = Array.isArray(herramienta.capability) ? herramienta.capability : [herramienta.capability];
    return requeridas.every(cap => tieneCapability(caps, cap));
};

/**
 * Las capabilities que le faltan al usuario para una herramienta, en texto.
 * @param {string[]} caps - Capabilities del rol.
 * @param {object} herramienta - Entrada del catálogo.
 * @returns {string} Qué falta, listo para mostrar.
 */
export const faltanPara = (caps, herramienta) => {
    if (herramienta.sinCapability) return '(ninguna)';
    if (herramienta.capabilityAlguna) return `alguna de ${herramienta.capabilityAlguna.join(' o ')}`;
    const requeridas = Array.isArray(herramienta.capability) ? herramienta.capability : [herramienta.capability];
    return requeridas.filter(c => !tieneCapability(caps, c)).join(' + ');
};
