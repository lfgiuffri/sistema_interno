/**
 * Sistema Interno — Ejecución de una herramienta del catálogo contra la propia API.
 *
 * ## La garantía estructural, ahora que el conector TAMBIÉN escribe
 *
 * Mientras el conector remoto era de solo lectura, lo que impedía un accidente era que no
 * hubiera camino: `ejecutar()` armaba el pedido con `method: 'GET'` **literal**, así que una
 * entrada del catálogo mal marcada no tenía por dónde salir. Al unificar los dos MCP en uno
 * solo, ese literal ya no puede ser la garantía — el conector tiene que poder escribir.
 *
 * Reemplazarlo por «confiá en la etiqueta del catálogo» sería un retroceso: el catálogo es
 * data escrita a mano y una entrada mal marcada publicaría algo que borra. Entonces la
 * garantía se mueve de sitio pero sigue siendo ESTRUCTURAL: `verificarCatalogo()` corre **al
 * arrancar** y exige que método y etiquetas sean COHERENTES entre sí —un `GET` no puede estar
 * marcado como que escribe, y un `DELETE` no puede estar sin marcar—. Una entrada incoherente
 * **no deja levantar el backend**, que es el momento en que el error es barato. Antes el
 * camino no existía; ahora existe pero no se puede abrir por accidente, porque la
 * incoherencia se paga al arranque y no en producción.
 *
 * ## Por qué sigue pasando por la API y no por los services
 *
 * Así la llamada atraviesa `requireCapability`, los validators y el envelope igual que
 * cualquier otra, con un token acuñado para el dueño. Saltear eso sería reimplementar la
 * autorización en un segundo lugar, y dos implementaciones de lo mismo se desincronizan.
 */

import jwt from 'jsonwebtoken';
import catalogo from './catalogo/index.js';
import { puedeUsar } from './permisos.js';

/** Timeout de la llamada interna. */
const TIMEOUT_MS = Number(process.env.MCP_TIMEOUT_MS || 30_000);

/** Métodos que una herramienta puede declarar. */
const METODOS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * Verifica que el catálogo sea COHERENTE. Corre al arrancar y tira si algo no cierra.
 *
 * Las tres reglas, y por qué cada una:
 *  1. El método tiene que ser uno conocido — un verbo inventado saldría como `undefined`.
 *  2. Un método que NO es GET tiene que estar marcado `escribe` o `peligrosa`. Si no, el
 *     filtro de solo lectura lo dejaría pasar y una herramienta que borra se publicaría como
 *     de consulta.
 *  3. Un GET no puede estar marcado `escribe`. Es el error inverso y es más sutil: no rompe
 *     nada, pero esconde la herramienta de quien debería verla y erosiona la confianza en la
 *     etiqueta, que es justo de lo que depende la regla 2.
 *
 * ⚠️ La regla 2 tiene UNA excepción legítima y por eso se declara a mano: un POST que no
 * escribe. Pasa cuando el filtro no entra en una query string (`xubio_validar_emision` manda
 * una lista de ids para validar). Se marca **`soloLectura: true`**, que es explícito y queda
 * a la vista de quien audite — a diferencia de simplemente no marcar nada, que es lo que
 * hace una entrada mal escrita. La excepción se declara; el olvido se castiga.
 *
 * @returns {number} Cuántas entradas se verificaron.
 * @throws {Error} Si alguna entrada es incoherente.
 */
export const verificarCatalogo = () => {
    const problemas = [];
    for (const h of catalogo) {
        if (!h.nombre) { problemas.push('Una entrada del catálogo no tiene nombre.'); continue; }
        if (!h.path) { problemas.push(`«${h.nombre}» no tiene path.`); continue; }

        const metodo = (h.metodo || 'GET').toUpperCase();
        if (!METODOS.includes(metodo)) {
            problemas.push(`«${h.nombre}» declara el método «${h.metodo}», que no existe.`);
            continue;
        }
        if (metodo !== 'GET' && !h.escribe && !h.peligrosa && !h.soloLectura) {
            problemas.push(`«${h.nombre}» es ${metodo} pero no está marcada \`escribe\` ni \`peligrosa\`: se `
                + 'publicaría como de solo lectura. Si de verdad no escribe, marcala `soloLectura: true`.');
        }
        if (metodo === 'GET' && h.escribe) {
            problemas.push(`«${h.nombre}» es GET pero está marcada \`escribe\`.`);
        }
        if (h.soloLectura && (h.escribe || h.peligrosa)) {
            problemas.push(`«${h.nombre}» está marcada \`soloLectura\` y a la vez \`escribe\`/\`peligrosa\`.`);
        }
    }
    if (problemas.length) {
        throw new Error(
            `El catálogo del MCP es incoherente y por eso el backend no arranca:\n  - ${problemas.join('\n  - ')}\n`
            + 'Corregí la entrada en backend/src/services/mcp/catalogo/ y volvé a levantar.'
        );
    }
    return catalogo.length;
};

/**
 * Acuña un access token de la APP para que la llamada interna pase por `requireCapability`.
 *
 * ⚠️ Lleva `type: 'access'` (es una sesión de la app, de 60 segundos y para UN pedido) y NO
 * se confunde con el `mcp_access` del conector: aquél entra por OAuth y éste sale hacia
 * adentro. Dura un minuto porque la llamada ocurre en el mismo instante; una sesión completa
 * acá no agregaría nada y ampliaría la ventana si alguna vez se filtrara por un log.
 * @param {object} user - Dueño de la sesión del conector.
 * @returns {string} JWT de acceso.
 */
const tokenInterno = (user) => jwt.sign(
    { id: user.id, username: user.username, type: 'access' },
    process.env.JWT_SECRET,
    { expiresIn: '60s' }
);

/**
 * Busca una herramienta y comprueba que esta persona pueda usarla.
 * @param {string} nombre - Nombre de la herramienta.
 * @param {string[]} capabilities - Capabilities del rol.
 * @returns {object} La entrada del catálogo.
 * @throws {Error} Si no existe o el rol no la alcanza.
 */
export const resolver = (nombre, capabilities) => {
    const h = catalogo.find(x => x.nombre === nombre);
    if (!h) throw new Error(`No existe la herramienta «${nombre}».`);
    if (!puedeUsar(capabilities, h)) {
        throw new Error(`Tu rol no tiene permiso para «${nombre}». Los permisos se reparten desde `
            + 'Administración → Roles del Sistema Interno.');
    }
    return h;
};

/**
 * Arma la URL y el cuerpo de una llamada a partir de los argumentos.
 *
 * Los `{marcadores}` del path salen de los argumentos; de lo que queda, un GET lo manda por
 * query string y el resto por cuerpo JSON.
 * @param {object} h - Entrada del catálogo.
 * @param {object} argumentos - Argumentos ya validados por el esquema.
 * @param {string} base - URL base de la API.
 * @returns {{url: URL, cuerpo: object|null, metodo: string}} La llamada lista.
 */
export const armarLlamada = (h, argumentos, base) => {
    const metodo = (h.metodo || 'GET').toUpperCase();
    let path = h.path;
    const resto = { ...(argumentos || {}) };

    for (const clave of Object.keys(resto)) {
        const marcador = `{${clave}}`;
        if (path.includes(marcador)) {
            path = path.replace(marcador, encodeURIComponent(String(resto[clave])));
            delete resto[clave];
        }
    }
    if (path.includes('{')) throw new Error(`Falta un argumento obligatorio para «${h.nombre}».`);

    const url = new URL(`${base}${path}`);
    if (metodo === 'GET') {
        for (const [k, v] of Object.entries(resto)) {
            // Un filtro vacío NO es un filtro: `?estado=` hace que el validator lo vea
            // presente y conteste 422 con un mensaje que desde un chat no se puede accionar.
            if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
        }
        return { url, cuerpo: null, metodo };
    }
    return { url, cuerpo: resto, metodo };
};

/**
 * Ejecuta una herramienta contra la propia API.
 * @param {object} h - Entrada del catálogo (ya resuelta y autorizada).
 * @param {object} argumentos - Argumentos.
 * @param {object} user - Dueño de la sesión.
 * @param {string} base - URL base de la API.
 * @returns {Promise<object>} `{ data, meta? }` de la respuesta.
 * @throws {Error} Con el mensaje del backend si la llamada falla.
 */
export const ejecutar = async (h, argumentos, user, base) => {
    const { url, cuerpo, metodo } = armarLlamada(h, argumentos, base);

    const res = await fetch(url, {
        method: metodo,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
            Accept: 'application/json',
            'x-access-token': tokenInterno(user),
            ...(cuerpo ? { 'Content-Type': 'application/json' } : {})
        },
        ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {})
    });

    const respuesta = await res.json().catch(() => null);
    if (!res.ok || respuesta?.success === false) {
        const detalle = respuesta?.message || `HTTP ${res.status}`;
        throw new Error(typeof detalle === 'string' ? detalle : JSON.stringify(detalle));
    }
    return { data: respuesta?.data ?? null, ...(respuesta?.meta ? { meta: respuesta.meta } : {}) };
};
