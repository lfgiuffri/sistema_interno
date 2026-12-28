/**
 * Tipo de abono: precio fijo, por usuario o por plan (2026-12-28).
 *
 * Hasta acá todo abono tenía UN precio escrito a mano. Las formas nuevas de comercializar
 * algunos sistemas necesitan dos más:
 *
 *   - **por usuario**: un precio unitario que depende de cuántos usuarios tenga el cliente,
 *     con tramos («hasta 10 → USD 10 c/u, hasta 20 → USD 8 c/u, más de 20 → USD 5 c/u») y un
 *     mínimo facturable.
 *   - **plan**: variantes negociadas con topes de cantidad y/o importe, cada una con su
 *     precio; el abono tiene una contratada.
 *
 * ## Qué NO cambia, y es lo importante
 *
 * `abonos.precio` sigue siendo la columna que factura todo el sistema. El tipo dice cómo se
 * LLEGA a ese número, y el número se guarda igual. Por eso el listado, el resumen, los totales
 * por forma de facturación, la grilla, la vista previa de facturación y el payload de Xubio
 * no se tocan: siguen leyendo `precio`. Todos los abonos que ya existen quedan en `fijo`, que
 * es exactamente lo que son, así que esta migración no mueve un solo monto.
 *
 * ## Las cuatro piezas
 *
 *   1. `abonos.tipo` + `cantidad` / `cantidadMinima` + las dos etiquetas. Las etiquetas
 *      («Usuarios», «Sitios», «Pedidos por mes») viven en el abono y no en una lista fija
 *      porque dependen del sistema que se está vendiendo.
 *   2. `abono_tramos`: la tabla de precios, propia de cada abono (no hay planes fijos — cada
 *      uno se negocia con su cliente).
 *   3. `facturaciones.cantidad` / `detalle`: congelar CÓMO se llegó al precio, no solo cuánto
 *      fue. Sin eso, en seis meses nadie puede explicar por qué un mes salió 96 y el otro 80.
 *   4. `abono_actualizaciones`: dos valores de tipo nuevos (`cantidad`, `tarifa`) y las
 *      columnas para decir de cuántos usuarios a cuántos se pasó.
 *
 * ⚠️ Los ALTER van a mano y no por `queryInterface`: el conector de MariaDB rompe con
 * «Cannot delete property 'meta' of [object Array]» (migraciones 0010, 0012, 0019, 0026).
 * Idempotente por `describeTable`, porque MariaDB hace COMMIT implícito en DDL y una corrida
 * a medias no se deshace.
 *
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @returns {Promise<void>}
 */
export const up = async (sequelize) => {
    const q = sequelize.getQueryInterface();
    // ⚠️ `showAllTables()` devuelve OBJETOS (`{ tableName, schema }`), no strings: sin
    // normalizar, el guard de idempotencia no corta nunca.
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));

    if (!tablas.includes('abonos')) {
        console.log('   ↷ abonos no existe; nada que hacer');
        return;
    }

    // ── 1. Columnas del abono ──
    const abonos = await q.describeTable('abonos');

    if (!abonos.tipo) {
        // Default `fijo`: las filas que ya existen SON de precio fijo, así que la migración
        // no cambia ningún monto ni deja a nadie sin tabla de precios.
        await sequelize.query(
            "ALTER TABLE `abonos` ADD COLUMN `tipo` ENUM('fijo','por_usuario','plan') NOT NULL DEFAULT 'fijo' AFTER `precio`"
        );
        await sequelize.query('ALTER TABLE `abonos` ADD INDEX `abonos_tipo` (`tipo`)');
        console.log('   ✓ abonos.tipo (todos los existentes quedan «fijo»)');
    }

    const columnasAbono = [
        ['cantidad', 'INT NULL', 'tipo'],
        ['cantidadMinima', 'INT NULL', 'cantidad'],
        ['etiquetaCantidad', 'VARCHAR(40) NULL', 'cantidadMinima'],
        ['etiquetaImporte', 'VARCHAR(40) NULL', 'etiquetaCantidad'],
    ];
    for (const [nombre, tipoSql, despues] of columnasAbono) {
        if (abonos[nombre]) continue;
        await sequelize.query(`ALTER TABLE \`abonos\` ADD COLUMN \`${nombre}\` ${tipoSql} AFTER \`${despues}\``);
        console.log(`   ✓ abonos.${nombre}`);
    }

    // ── 2. abono_tramos ──
    if (!tablas.includes('abono_tramos')) {
        await sequelize.query(`
            CREATE TABLE \`abono_tramos\` (
                \`id\` INT NOT NULL AUTO_INCREMENT,
                \`abonoId\` INT NOT NULL,
                \`orden\` INT NOT NULL DEFAULT 0,
                \`nombre\` VARCHAR(60) NULL,
                \`hastaCantidad\` INT NULL,
                \`hastaImporte\` DECIMAL(14,2) NULL,
                \`precio\` DECIMAL(14,2) NOT NULL DEFAULT 0,
                \`contratado\` TINYINT(1) NOT NULL DEFAULT 0,
                \`createdAt\` DATETIME NOT NULL,
                \`updatedAt\` DATETIME NOT NULL,
                \`deletedAt\` DATETIME NULL,
                PRIMARY KEY (\`id\`),
                INDEX \`abono_tramos_abono_id\` (\`abonoId\`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);
        console.log('   ✓ tabla abono_tramos');
    }

    // ── 3. Snapshot en facturaciones ──
    if (tablas.includes('facturaciones')) {
        const fact = await q.describeTable('facturaciones');
        if (!fact.cantidad) {
            await sequelize.query('ALTER TABLE `facturaciones` ADD COLUMN `cantidad` INT NULL AFTER `montoPesos`');
            console.log('   ✓ facturaciones.cantidad');
        }
        if (!fact.detalle) {
            await sequelize.query('ALTER TABLE `facturaciones` ADD COLUMN `detalle` VARCHAR(255) NULL AFTER `cantidad`');
            console.log('   ✓ facturaciones.detalle');
        }
    }

    // ── 4. Historial de precios ──
    if (tablas.includes('abono_actualizaciones')) {
        const hist = await q.describeTable('abono_actualizaciones');

        // El ENUM se amplía SIEMPRE que le falte alguno de los dos valores nuevos: a
        // diferencia de un ADD COLUMN, acá el guard no puede ser «existe la columna».
        const valores = String(hist.tipo?.type ?? '');
        if (!valores.includes('cantidad') || !valores.includes('tarifa')) {
            await sequelize.query(
                "ALTER TABLE `abono_actualizaciones` MODIFY COLUMN `tipo` ENUM('porcentaje','cotizacion','cantidad','tarifa') NOT NULL"
            );
            console.log('   ✓ abono_actualizaciones.tipo admite «cantidad» y «tarifa»');
        }

        const columnasHist = [
            ['cantidadAnterior', 'INT NULL', 'precioPesos'],
            ['cantidadNueva', 'INT NULL', 'cantidadAnterior'],
            ['detalle', 'VARCHAR(255) NULL', 'cantidadNueva'],
        ];
        for (const [nombre, tipoSql, despues] of columnasHist) {
            if (hist[nombre]) continue;
            await sequelize.query(`ALTER TABLE \`abono_actualizaciones\` ADD COLUMN \`${nombre}\` ${tipoSql} AFTER \`${despues}\``);
            console.log(`   ✓ abono_actualizaciones.${nombre}`);
        }
    }
};
