/**
 * Xubio — el producto de cada línea no se puede mapear por servicio (2026-12-09).
 *
 * La Fase 1 asumió que un servicio nuestro equivale a un producto de Xubio, 1 a 1. Leer una
 * factura real desmintió eso: **Xubio tiene un producto por servicio + MONTO EN DÓLARES**, y
 * encima duplicado con y sin IVA. En el catálogo conviven «Abono Desarrollo Sitio web» (el
 * base, para los abonos en pesos) y sus variantes 50, 80, 100, 110, 120, 130, 150, 180, 200,
 * 300 y 500. Una sola factura de un cliente usa cuatro de esos productos para el MISMO
 * servicio, así que `servicios.xubioProductoId` no alcanza: mandaría las siete líneas con el
 * producto genérico y la factura no se parecería a las que emiten hoy.
 *
 * La resolución pasa a ser por CONVENCIÓN DE NOMBRE al emitir (`producto.service.js`):
 * nombre del producto base + el monto en dólares del abono. Medido contra la factura real
 * `A-00002-00001360`, acierta en los 7 renglones que tienen referencia.
 *
 * Esta columna es el ESCAPE: cuando la convención no alcanza —un monto sin producto, una
 * variante «SIN IVA», un caso que no sigue la regla—, el abono dice explícitamente cuál es su
 * producto y eso gana sobre todo lo demás. Sin ella, un solo caso raro obligaría a inventarle
 * una excepción a la regla, que es como las reglas se vuelven inservibles.
 *
 * Es nullable y nadie la usa hasta que se la carga: lo normal sigue siendo que el producto se
 * deduzca. `servicios.xubioProductoId` NO se borra — pasa a ser el producto BASE, que es la
 * raíz del nombre que se compone y el que se usa tal cual para los abonos en pesos.
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @param {object} Sequelize - Tipos.
 * @returns {Promise<void>}
 */
export const up = async (sequelize, Sequelize) => {
    const q = sequelize.getQueryInterface();
    // ⚠️ `showAllTables()` devuelve OBJETOS con el conector de MariaDB, no strings: sin
    // normalizar, el guard de idempotencia no corta nunca.
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));
    if (!tablas.includes('abonos')) return;

    const cols = await q.describeTable('abonos');
    if (cols.xubioProductoId) return;

    await q.addColumn('abonos', 'xubioProductoId', { type: Sequelize.INTEGER, allowNull: true });
    console.log('   ✓ abonos.xubioProductoId');
};
