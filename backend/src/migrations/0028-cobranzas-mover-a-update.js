import { QueryTypes } from 'sequelize';

/**
 * `cobranzas:mover` se absorbe en `cobranzas:update` (2026-12-22).
 *
 * Eran dos capabilities para lo mismo: editar una cuota PENDIENTE. Una dejaba cambiar el
 * monto y la otra el período, pero las dos son la misma decisión —replanificar una cobranza
 * que todavía no se cobró— y separarlas obligaba a repartir dos permisos para que alguien
 * pudiera hacer su trabajo. Lo que de verdad hay que proteger ya está protegido aparte:
 * `cobranzas:cobrar` y `cobranzas:descobrar` tocan plata real, `cobranzas:delete` borra.
 *
 * ⚠️ **Nadie pierde lo que tenía.** El orden importa y es el único detalle delicado:
 *   1. A todo rol que tenga `cobranzas:mover` se le concede `cobranzas:update` (si ya la
 *      tenía, no se duplica).
 *   2. Recién ahí se borran las filas de `cobranzas:mover`.
 * Al revés —borrar primero— dejaría sin poder mover a quien tenía `mover` y no `update`, y
 * eso se nota el día que alguien va a replanificar y el botón no está.
 *
 * ⚠️ La bitácora de `cobranza_eventos` NO se toca: sigue distinguiendo `monto_editado` de
 * `movida`. Que ahora el mismo permiso habilite las dos cosas no cambia qué pasó, y el
 * historial de un proyecto es justamente donde esa diferencia se lee.
 *
 * ⚠️ El rol Administrador tiene el comodín `*`: no aparece acá ni hace falta.
 *
 * Idempotente: la segunda corrida no encuentra filas de `cobranzas:mover` y no hace nada.
 * @param {import('sequelize').Sequelize} sequelize - Conexión.
 * @returns {Promise<void>}
 */
export const up = async (sequelize) => {
    const q = sequelize.getQueryInterface();
    const tablas = (await q.showAllTables()).map(t => String(t?.tableName ?? t));
    if (!tablas.includes('role_capabilities')) {
        console.log('   ↷ role_capabilities no existe; nada que hacer');
        return;
    }

    // 1) Conceder `cobranzas:update` a quien tenga `cobranzas:mover` y no la tenga ya.
    //    El INSERT…SELECT con NOT EXISTS evita duplicar sin necesitar leer y comparar en JS.
    await sequelize.query(`
        INSERT INTO \`role_capabilities\` (\`roleId\`, \`capability\`, \`createdAt\`, \`updatedAt\`)
        SELECT m.\`roleId\`, 'cobranzas:update', NOW(), NOW()
          FROM \`role_capabilities\` m
         WHERE m.\`capability\` = 'cobranzas:mover'
           AND NOT EXISTS (
               SELECT 1 FROM (SELECT * FROM \`role_capabilities\`) u
                WHERE u.\`roleId\` = m.\`roleId\` AND u.\`capability\` = 'cobranzas:update'
           )
    `);

    // 2) Y recién ahora se va la vieja.
    // ⚠️ El conteo se hace ANTES del DELETE y no con su `affectedRows`: esa metadata cambia de
    // forma según el conector (medido: con `mariadb` llegaba `undefined` y el log informaba
    // «0 filas» después de migrar DOS). Un mensaje que no se puede creer es peor que no tenerlo.
    const [filas] = await sequelize.query(
        "SELECT COUNT(*) AS n FROM `role_capabilities` WHERE `capability` = 'cobranzas:mover'",
        { type: QueryTypes.SELECT }
    ).then(r => [Number(r?.n ?? r?.[0]?.n ?? 0)]).catch(() => [0]);

    await sequelize.query("DELETE FROM `role_capabilities` WHERE `capability` = 'cobranzas:mover'");
    console.log(`   ✓ cobranzas:mover absorbida en cobranzas:update (${filas} rol(es) migrado(s))`);
};
