/**
 * Módulo `xubio` — qué PRODUCTO de Xubio va en cada línea de la factura.
 *
 * ## Por qué esto no es un mapeo
 *
 * La Fase 1 asumió que un servicio nuestro equivale a un producto de Xubio. Leer la factura
 * real `A-00002-00001360` lo desmintió: sus 8 líneas usan **cinco productos distintos**, y
 * cuatro de ellas son del mismo servicio (E-commerce). El catálogo de Xubio tiene un producto
 * por servicio + **monto en dólares**:
 *
 *     Abono Desarrollo Sitio web          ← el base
 *     Abono Desarrollo Sitio web 80
 *     Abono Desarrollo Sitio web 100
 *     Abono Desarrollo Sitio web 150
 *     Abono Desarrollo Sitio web 200 …    (50, 110, 120, 130, 180, 300, 500)
 *
 * O sea que el producto es función de (servicio, precio), no de (servicio). Con un mapeo 1:1
 * las siete líneas de E-commerce saldrían todas con el producto genérico y la factura dejaría
 * de parecerse a las que la empresa emite hoy.
 *
 * ## La regla
 *
 * 1. Si el abono tiene `xubioProductoId`, **ese gana**. Es el escape para lo que la convención
 *    no cubre, y no admite discusión: alguien lo eligió a mano.
 * 2. Si el abono está en **USD** → se busca por nombre exacto `«<base> <monto>»`.
 * 3. Si el abono está en **ARS** → se usa el producto base tal cual. El tier es un monto en
 *    dólares; un abono en pesos no tiene cuál, y así lo factura la empresa hoy (verificado en
 *    las líneas «Wilson» y «Amayra (SEM)» de esa misma factura).
 * 4. Y si la forma de facturación **no lleva IVA**, al nombre se le suma `« SIN IVA»`. Cada
 *    abono existe duplicado en el catálogo de Xubio y cuál va depende de con qué identidad
 *    fiscal se factura: la SRL lleva IVA, los monotributos y la sucursal no. No es un caso de
 *    borde — hoy 30 de los 69 abonos activos salen por una forma sin IVA.
 *
 * El `base` sale de `servicios.xubioProductoId`, que no se tira: pasa de ser «el producto» a
 * ser **la raíz del nombre** que se compone.
 *
 * ⚠️ **Se busca por nombre EXACTO, nunca por «contiene».** «Abono Desarrollo Sitio web 10»
 * es prefijo de «… 100» y «… 110»; con una búsqueda laxa, un abono de USD 10 se facturaría
 * como uno de USD 100. El error se pagaría en pesos reales y en la cuenta de un cliente.
 *
 * ⚠️ **Si no existe el producto, NO se cae al base.** Un abono de USD 50 cuyo producto no
 * existe tiene que BLOQUEAR, no facturarse con el genérico: el genérico es otro precio y otra
 * línea en los reportes de ellos. Medido: «Abono Desarrollo Sitio web 50» no existe (sí su
 * variante «50 SIN IVA»), y ese abono es justamente uno que la empresa hoy no factura.
 *
 * ⚠️ **El sufijo SIN IVA sale de `formas_facturacions.facturaConIva`, no de comparar el nombre
 * del punto de venta contra «WEBSERVICES».** Dan lo mismo hoy, pero ese nombre vive en Xubio:
 * si alguien lo renombra, todas las facturas se darían vuelta en silencio. La forma de
 * facturación ya ES la identidad fiscal, que es lo que determina el IVA.
 *
 * ⚠️ **No todos los tiers tienen variante SIN IVA** (existen hasta 200; 300 y 500 no, y de
 * Marketing solo «Digital»). Eso no es un agujero de la regla: es un producto que hay que crear
 * en Xubio, y el portón lo nombra diciendo exactamente qué nombre buscó.
 */

import { traerCatalogo } from './catalogos.service.js';

/**
 * Formatea el monto como lo escribe Xubio en el nombre del producto: sin decimales cuando es
 * entero («100.00» → «100»), con ellos cuando no.
 *
 * `precio` viene como string DECIMAL de Sequelize, así que el `Number()` no es decorativo.
 * @param {string|number} precio - Precio del abono.
 * @returns {string} El monto como texto.
 */
const montoEnNombre = (precio) => {
    const n = Number(precio);
    if (!Number.isFinite(n)) return '';
    // `toFixed(2)` y después podar: 100 → «100», 87.5 → «87.5». Sin esto, 87.50 daría «87.5»
    // en un lado y «87.50» en otro según de dónde venga el número.
    return n.toFixed(2).replace(/\.?0+$/, '');
};

/** Normaliza un nombre para comparar: sin mayúsculas ni espacios de más. */
const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * ¿Esta forma de facturación va SIN IVA?
 *
 * ⚠️ **No se puede comparar con `=== false`.** Las consultas de la validación van con
 * `raw: true`, y así el conector de MariaDB devuelve el TINYINT(1) como NÚMERO (`0`/`1`), no
 * como booleano: `0 === false` es falso, así que el sufijo «SIN IVA» no se agregaba nunca y
 * los 30 abonos activos que salen por monotributo o sucursal se habrían facturado CON IVA.
 * No había error ni aviso — la factura simplemente salía con el producto equivocado.
 *
 * Se distingue «no lleva IVA» de «no sé»: una forma que no llegó devuelve null y el que llama
 * lo trata como un bloqueante, porque facturar sin saber la identidad fiscal es exactamente
 * el error que esto evita.
 * @param {object|null} forma - Forma de facturación, o null.
 * @returns {boolean|null} true sin IVA, false con IVA, null si no se sabe.
 */
const vaSinIva = (forma) => {
    if (forma?.facturaConIva == null) return null;
    return !forma.facturaConIva;
};

/**
 * Resuelve el producto de UN abono contra el catálogo de Xubio ya traído.
 *
 * Se le pasa el catálogo en vez de buscarlo adentro porque esto corre una vez por abono y el
 * catálogo es el mismo para todos: pedirlo por línea serían 50 llamadas a una API que no
 * documenta rate limit.
 * @param {object} abono - Abono con `moneda`, `precio` y `xubioProductoId`.
 * @param {object} servicio - Servicio con `xubioProductoId` (el base) y `nombre`.
 * @param {object} indice - `{ porId: Map, porNombre: Map }` del catálogo de productos.
 * @param {object} [forma] - Forma de facturación, por su `facturaConIva`.
 * @returns {object} `{ productoId, nombre, via }` o `{ falta, buscado, motivo }`.
 */
export const resolverProducto = (abono, servicio, indice, forma = null) => {
    const etiqueta = abono?.descripcion?.trim() || servicio?.nombre || `abono ${abono?.id}`;

    // 1) El override manda. Se verifica que exista igual: un id que quedó apuntando a un
    //    producto borrado en Xubio es peor que no tener override, porque nadie lo mira.
    if (abono?.xubioProductoId != null) {
        const p = indice.porId.get(Number(abono.xubioProductoId));
        if (p) return { productoId: p.id, nombre: p.nombre, via: 'override' };
        return {
            falta: etiqueta,
            buscado: `id ${abono.xubioProductoId}`,
            motivo: 'el producto elegido a mano para este abono ya no existe en Xubio'
        };
    }

    const sinIva = vaSinIva(forma);
    if (sinIva === null) {
        return {
            falta: etiqueta,
            buscado: '—',
            motivo: 'el abono no tiene forma de facturación, así que no se sabe si lleva IVA ni con qué punto de venta se emite'
        };
    }
    const sufijo = sinIva ? ' SIN IVA' : '';

    const base = servicio?.xubioProductoId != null ? indice.porId.get(Number(servicio.xubioProductoId)) : null;
    if (!base) {
        return {
            falta: etiqueta,
            buscado: servicio?.nombre ?? '—',
            motivo: 'el servicio no tiene producto base mapeado'
        };
    }

    // 3) En pesos no hay tier: el base. 2) En dólares, el base + el monto.
    //    4) Y en los dos casos, el sufijo de IVA si la forma no lo lleva.
    const enPesos = abono?.moneda !== 'USD';
    const buscado = enPesos
        ? `${base.nombre}${sufijo}`
        : `${base.nombre} ${montoEnNombre(abono.precio)}${sufijo}`;

    // Sin sufijo y en pesos el buscado ES el base: se devuelve directo y no se vuelve a buscar.
    if (enPesos && !sinIva) return { productoId: base.id, nombre: base.nombre, via: 'base' };

    const p = indice.porNombre.get(norm(buscado));
    if (p) return { productoId: p.id, nombre: p.nombre, via: enPesos ? 'base' : 'tier', sinIva };

    return {
        falta: etiqueta,
        buscado,
        motivo: enPesos
            ? `no existe ese producto en Xubio (la forma «${forma?.nombre ?? '—'}» factura sin IVA)`
            : `no existe ese producto en Xubio (el abono es de USD ${montoEnNombre(abono.precio)}${sinIva ? `, y la forma «${forma?.nombre ?? '—'}» factura sin IVA` : ''})`
    };
};

/**
 * Indexa el catálogo de productos por id y por nombre normalizado.
 *
 * ⚠️ Dos productos con el MISMO nombre no se pueden desempatar y la convención dejaría de ser
 * determinista, así que se avisa en vez de quedarse con uno al azar.
 * @param {object[]} productos - Filas `{ id, nombre }` ya normalizadas por `catalogos.service`.
 * @returns {object} `{ porId, porNombre, duplicados }`.
 */
export const indexarProductos = (productos) => {
    const porId = new Map();
    const porNombre = new Map();
    const duplicados = [];
    for (const p of productos ?? []) {
        if (!p?.id) continue;
        porId.set(Number(p.id), p);
        const clave = norm(p.nombre);
        if (porNombre.has(clave)) duplicados.push(p.nombre);
        else porNombre.set(clave, p);
    }
    return { porId, porNombre, duplicados };
};

/**
 * Resuelve el producto de una lista de abonos. Es el punto de entrada del portón y del preview.
 *
 * ⚠️ **Necesita hablar con Xubio**, a diferencia del resto de la validación, que es toda local.
 * Por eso no se mete dentro de `/xubio/preparacion`, que a propósito funciona sin credenciales:
 * lo que más se mira —«¿cuánto falta mapear?»— no puede depender de que un tercero responda.
 * @param {object} models - Modelos de la app.
 * @param {object[]} abonos - Abonos a resolver.
 * @param {object[]} servicios - Servicios de esos abonos.
 * @param {object[]} [formas] - Formas de facturación de esos abonos (por su `facturaConIva`).
 * @returns {Promise<object>} `{ resueltos, faltantes, duplicados }`.
 */
export const resolverProductos = async (models, abonos, servicios, formas = []) => {
    // `opciones` y no `filas`: las crudas traen el zoológico de claves de id de Xubio, y
    // normalizarlas a `{id, nombre}` es justamente lo que `catalogos.service` ya hace.
    const { opciones } = await traerCatalogo(models, 'productos');
    const indice = indexarProductos(opciones);
    const servPorId = new Map(servicios.map(s => [Number(s.id), s]));
    const formaPorId = new Map(formas.map(f => [Number(f.id), f]));

    const resueltos = [];
    const faltantes = [];
    for (const abono of abonos) {
        const r = resolverProducto(
            abono,
            servPorId.get(Number(abono.servicioId)),
            indice,
            formaPorId.get(Number(abono.formaFacturacionId)) ?? null
        );
        if (r.falta) faltantes.push({ abonoId: abono.id, ...r });
        else resueltos.push({ abonoId: abono.id, ...r });
    }
    return { resueltos, faltantes, duplicados: indice.duplicados };
};
