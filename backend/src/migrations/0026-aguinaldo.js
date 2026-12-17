/**
 * Aguinaldo (SAC) en la planificación de pagos (2026-12-17).
 *
 * El aguinaldo se paga a mediados de junio y de diciembre. En términos de la planificación
 * —cuyo período es el mes que se DEVENGA y se abona al siguiente— eso cae en los períodos
 * **mayo** y **noviembre**, que son justo los que se están pagando en esos meses. Por eso el
 * aguinaldo no necesita una pantalla aparte ni cruzar períodos: vive en la misma matriz,
 * con las mismas cuentas y el mismo «disponible».
 *
 * Dos columnas:
 *
 *   1. `empleados.generaAguinaldo` — quién cobra. NO se deduce de la categoría en cada
 *      consulta: la ley lo da por relación de dependencia, pero acá un socio puede cobrarlo
 *      igual y un monotributista puede no cobrarlo, y esa es una decisión de la empresa que
 *      tiene que poder cambiarse sin tocar código. Nace en **0** (nadie cobra por omisión:
 *      pagar de más es peor que pagar de menos, porque lo segundo se nota) y la migración
 *      lo enciende para los de **Relación de dependencia**, que son los que la ley obliga —
 *      así la pantalla no arranca vacía y el resto se marca a mano.
 *
 *   2. `sueldo_pagos.concepto` — qué se está pagando en esa celda. El sueldo y el aguinaldo
 *      se pagan de las MISMAS cuentas y en el mismo período, así que sin este discriminador
 *      la clave única `(empleado, cuenta, año, mes)` haría que uno pise al otro. Nace en
 *      `'sueldo'`, que es lo que son todas las filas que ya existen.
 *
 * ⚠️ El ALTER del índice único va a mano y no por `queryInterface`: el conector de MariaDB
 * rompe con «Cannot delete property 'meta' of [object Array]» (migraciones 0010, 0012, 0019).
 * Idempotente por `describeTable` / `showIndex`, porque MariaDB hace COMMIT implícito en DDL
 * y una corrida a medias no se deshace.
 *
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @returns {Promise<void>}
 */
export const up = async (sequelize) => {
    const q = sequelize.getQueryInterface();
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));

    // ── 1. empleados.generaAguinaldo ──
    if (tablas.includes('empleados')) {
        const empleados = await q.describeTable('empleados');
        if (!empleados.generaAguinaldo) {
            await sequelize.query(
                'ALTER TABLE `empleados` ADD COLUMN `generaAguinaldo` TINYINT(1) NOT NULL DEFAULT 0 AFTER `categoria`'
            );
            // Semilla por categoría, UNA sola vez (va pegado al ADD COLUMN a propósito: si
            // corriera siempre, pisaría las decisiones que la empresa tome después).
            await sequelize.query(
                "UPDATE `empleados` SET `generaAguinaldo` = 1 WHERE `categoria` = 'Relación de dependencia'"
            );
            console.log('   ✓ empleados.generaAguinaldo (encendido para Relación de dependencia)');
        }
    }

    // ── 2. sueldo_pagos.concepto + clave única nueva ──
    if (!tablas.includes('sueldo_pagos')) {
        console.log('   ↷ sueldo_pagos no existe; nada que hacer');
        return;
    }

    const pagos = await q.describeTable('sueldo_pagos');
    if (!pagos.concepto) {
        await sequelize.query(
            "ALTER TABLE `sueldo_pagos` ADD COLUMN `concepto` ENUM('sueldo','aguinaldo') NOT NULL DEFAULT 'sueldo' AFTER `mes`"
        );
        console.log('   ✓ sueldo_pagos.concepto');
    }

    // La clave única tiene que incluir el concepto o el aguinaldo pisa al sueldo de la misma
    // cuenta y período. Se reemplaza: primero la nueva, después se cae la vieja — en ese
    // orden, para que la tabla nunca quede sin protección de duplicados.
    const indices = await q.showIndex('sueldo_pagos');
    const NUEVO = 'sueldo_pagos_empleado_cuenta_periodo_concepto';
    const VIEJO = 'sueldo_pagos_empleado_id_cuenta_id_anio_mes';

    if (!indices.some(i => i.name === NUEVO)) {
        await sequelize.query(
            `ALTER TABLE \`sueldo_pagos\` ADD UNIQUE INDEX \`${NUEVO}\`
             (\`empleadoId\`, \`cuentaId\`, \`anio\`, \`mes\`, \`concepto\`)`
        );
        console.log(`   ✓ índice ${NUEVO}`);
    }
    if (indices.some(i => i.name === VIEJO)) {
        await sequelize.query(`ALTER TABLE \`sueldo_pagos\` DROP INDEX \`${VIEJO}\``);
        console.log(`   ✓ índice ${VIEJO} eliminado (lo reemplaza el que incluye concepto)`);
    }
};
