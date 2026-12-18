/**
 * Sistema Interno — limpieza dura (hard delete) de datos de prueba directo en la BD.
 *
 * Los modelos usan soft-delete (paranoid), así que para tests que necesitan un estado
 * realmente limpio borramos por SQL. Es best-effort: si no hay credenciales de BD o el
 * recurso no se reconoce, no hace nada (los tests deben seguir funcionando con soft-delete).
 *
 * Soporta:
 *   - areas/:id · empleados/:id · ... → DELETE del catálogo (con hijos)
 *   - users/:id               → DELETE FROM users
 *   - users/roles/:id         → DELETE FROM role_capabilities + roles
 *   - webhooks/subscriptions/:id → DELETE FROM webhook_deliveries + webhook_subscriptions
 */
import dotenv from 'dotenv';
import path from 'path';
import mysql from 'mysql2/promise';

dotenv.config({ path: path.resolve(__dirname, '../../backend/.env') });

const dbConfig = {
  host: process.env.DB_HOST || process.env.MASTER_DBHOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || process.env.MASTER_DBUSER || '',
  password: process.env.DB_PASS || process.env.MASTER_DBPASS || '',
  database: process.env.DB_NAME || process.env.MASTER_DBNAME || 'sistema_interno',
};

function parseCleanupPath(cleanupPath: string): string[] {
  return cleanupPath.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
}

/**
 * Hard-delete de un recurso de prueba por su path lógico. Best-effort: nunca tira.
 * @param cleanupPath - Path del recurso (ej. `items/42`, `users/7`, `users/roles/3`).
 */
export async function hardDeleteByPath(cleanupPath: string): Promise<void> {
  const parts = parseCleanupPath(cleanupPath);
  if (!dbConfig.user) return; // sin credenciales de BD → soft-delete alcanza

  let conn: mysql.Connection | null = null;
  try {
    conn = await mysql.createConnection(dbConfig);

    const catalogTables: Record<string, string> = {
      'areas': 'areas',
      'clientes': 'clientes',
      'servicios': 'servicios',
      // ⚠️ `formas_facturacionS`: Sequelize pluraliza así. El typo sin la `s` final hizo que
      // esta limpieza no borrara NADA durante meses — y como todo esto es best-effort, el
      // DELETE contra una tabla inexistente moría en el catch sin decir una palabra.
      // Se acumularon 232 formas de prueba hasta que aparecieron en la pantalla de Xubio.
      'formas-facturacion': 'formas_facturacions',
      'abonos': 'abonos',
      'proyectos': 'proyectos',
      'espacios': 'espacios_trabajo',
      'listas': 'listas',
      'tareas': 'tareas',
      'empleados': 'empleados',
      'cuentas': 'cuentas_pago',
      'doc-espacios': 'doc_espacios',
      'documentos': 'documentos',
      'servidores': 'servidores',
      'sitios': 'sitios_web',
      'incidencias': 'incidencias',
    };
    // OAuth: los clientes los crea el REGISTRO DINÁMICO, así que no hay endpoint que los
  // borre — cada corrida de M30 dejaría uno más. Sus códigos y refresh cuelgan del clientId.
  if (parts[0] === 'oauth' && parts[1] === 'clients' && parts[2]) {
    const clientId = parts[2];
    await conn.query('DELETE FROM oauth_refresh_tokens WHERE clientId = ?', [clientId]);
    await conn.query('DELETE FROM oauth_codes WHERE clientId = ?', [clientId]);
    await conn.query('DELETE FROM oauth_clients WHERE clientId = ?', [clientId]);
    return;
  }

  // Webhooks: el DELETE de la API es soft, y una suscripción de prueba que sobrevive
    // engorda la tabla igual que las 232 formas de facturación. Las entregas van primero (FK).
    if (parts[0] === 'webhooks' && parts[1] === 'subscriptions' && parts[2]) {
      const id = Number(parts[2]);
      await conn.query('DELETE FROM webhook_deliveries WHERE subscriptionId = ?', [id]);
      await conn.query('DELETE FROM webhook_subscriptions WHERE id = ?', [id]);
      return;
    }

    if (catalogTables[parts[0]] && parts[1] && parts[1] !== 'roles') {
      // Proyectos: primero los hijos (cobranza_eventos + cobranzas tienen FK al proyecto).
      if (parts[0] === 'proyectos') {
        await conn.query('DELETE FROM cobranza_eventos WHERE proyectoId = ?', [Number(parts[1])]);
        await conn.query('DELETE FROM cobranzas WHERE proyectoId = ?', [Number(parts[1])]);
      }
      // Espacios: primero accesos, listas y tareas (FK).
      if (parts[0] === 'espacios') {
        await conn.query('DELETE te FROM tarea_estados te JOIN tareas t ON t.id = te.tareaId WHERE t.espacioId = ?', [Number(parts[1])]);
        await conn.query('DELETE ta FROM tarea_archivos ta JOIN tareas t ON t.id = ta.tareaId WHERE t.espacioId = ?', [Number(parts[1])]);
        await conn.query('DELETE FROM tareas WHERE espacioId = ?', [Number(parts[1])]);
        await conn.query('DELETE FROM listas WHERE espacioId = ?', [Number(parts[1])]);
        await conn.query('DELETE FROM usuario_espacios WHERE espacioId = ?', [Number(parts[1])]);
      }
      if (parts[0] === 'tareas') {
        await conn.query('DELETE FROM tarea_estados WHERE tareaId = ?', [Number(parts[1])]);
        await conn.query('DELETE FROM tarea_archivos WHERE tareaId = ?', [Number(parts[1])]);
        // Una incidencia puede apuntar a la tarea: se suelta antes de borrarla.
        await conn.query('UPDATE incidencias SET tareaId = NULL WHERE tareaId = ?', [Number(parts[1])]).catch(() => null);
      }
      // Incidencias: bitácora/outbox y adjuntos antes que la fila.
      if (parts[0] === 'incidencias') {
        await conn.query('DELETE FROM incidencia_cambios WHERE incidenciaId = ?', [Number(parts[1])]);
        await conn.query('DELETE FROM incidencia_archivos WHERE incidenciaId = ?', [Number(parts[1])]);
      }
      // Clientes: usuarios de portal e incidencias (con sus hijos) antes que el cliente.
      if (parts[0] === 'clientes') {
        const cid = Number(parts[1]);
        await conn.query('DELETE ic FROM incidencia_cambios ic JOIN incidencias i ON i.id = ic.incidenciaId WHERE i.clienteId = ?', [cid]).catch(() => null);
        await conn.query('DELETE FROM incidencia_archivos WHERE clienteId = ?', [cid]).catch(() => null);
        await conn.query('DELETE FROM incidencias WHERE clienteId = ?', [cid]).catch(() => null);
        await conn.query('DELETE FROM cliente_usuarios WHERE clienteId = ?', [cid]).catch(() => null);
      }
      // Empleados: primero todos los hijos (áreas, vacaciones, archivos, sueldos, pagos).
      if (parts[0] === 'empleados') {
        for (const tabla of ['empleado_areas', 'vacacion_asignaciones', 'vacacion_tomas', 'empleado_archivos', 'sueldo_actualizaciones', 'sueldo_pagos']) {
          await conn.query(`DELETE FROM ${tabla} WHERE empleadoId = ?`, [Number(parts[1])]);
        }
      }
      // Espacios de documentación: accesos, documentos (con versiones/archivos) y listas.
      if (parts[0] === 'doc-espacios') {
        const eid = Number(parts[1]);
        await conn.query('DELETE dv FROM documento_versiones dv JOIN documentos d ON d.id = dv.documentoId WHERE d.docEspacioId = ?', [eid]);
        await conn.query('DELETE da FROM documento_archivos da JOIN documentos d ON d.id = da.documentoId WHERE d.docEspacioId = ?', [eid]);
        await conn.query('DELETE FROM documentos WHERE docEspacioId = ?', [eid]);
        await conn.query('DELETE FROM doc_listas WHERE docEspacioId = ?', [eid]);
        await conn.query('DELETE FROM usuario_doc_espacios WHERE docEspacioId = ?', [eid]);
      }
      if (parts[0] === 'documentos') {
        await conn.query('DELETE FROM documento_versiones WHERE documentoId = ?', [Number(parts[1])]);
        await conn.query('DELETE FROM documento_archivos WHERE documentoId = ?', [Number(parts[1])]);
      }
      // Servidores: métricas, resumen diario e incidentes cuelgan del servidor.
      if (parts[0] === 'servidores') {
        for (const tabla of ['servidor_metricas', 'servidor_metricas_dia', 'servidor_incidentes']) {
          await conn.query(`DELETE FROM ${tabla} WHERE servidorId = ?`, [Number(parts[1])]);
        }
      }
      // Sitios web: chequeos e incidentes cuelgan del sitio.
      if (parts[0] === 'sitios') {
        for (const tabla of ['sitio_chequeos', 'sitio_incidentes']) {
          await conn.query(`DELETE FROM ${tabla} WHERE sitioId = ?`, [Number(parts[1])]);
        }
      }
      if (parts[0] === 'cuentas') {
        await conn.query('DELETE FROM sueldo_pagos WHERE cuentaId = ?', [Number(parts[1])]);
        await conn.query('DELETE FROM cuenta_disponibles WHERE cuentaId = ?', [Number(parts[1])]);
      }
      await conn.query(`DELETE FROM ${catalogTables[parts[0]]} WHERE id = ?`, [Number(parts[1])]);
    } else if (parts[0] === 'users' && parts[1] === 'roles' && parts[2]) {
      const roleId = Number(parts[2]);
      await conn.query('DELETE FROM role_capabilities WHERE roleId = ?', [roleId]);
      await conn.query('DELETE FROM roles WHERE id = ?', [roleId]);
    } else if (parts[0] === 'users' && parts[1]) {
      await conn.query('DELETE FROM notificaciones WHERE userId = ?', [Number(parts[1])]);
      await conn.query('DELETE FROM usuario_espacios WHERE userId = ?', [Number(parts[1])]);
      await conn.query('UPDATE tareas SET asignadoA = NULL WHERE asignadoA = ?', [Number(parts[1])]);
      await conn.query('DELETE FROM users WHERE id = ?', [Number(parts[1])]);
    }
  } catch (e) {
    // Best-effort con una excepción: si la tabla NO EXISTE, el mapa está mal y hay que
    // enterarse. Sin este aviso un typo deja de limpiar en silencio y la basura se acumula
    // hasta que alguien la ve en una pantalla (pasó: 232 formas de facturación).
    const msg = (e as { code?: string; message?: string })?.code === 'ER_NO_SUCH_TABLE'
      ? `⚠️ [hardCleanup] tabla inexistente limpiando "${cleanupPath}": ${(e as Error).message}\n`
        + '   El mapa `catalogTables` apunta a una tabla que no existe. La limpieza NO se hizo.'
      : null;
    if (msg) console.error(msg);
    // El resto se ignora: un fallo de limpieza no debe romper la suite.
  } finally {
    await conn?.end().catch(() => null);
  }
}
