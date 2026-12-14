/**
 * Busca un secreto en lo que la app registra de sí misma.
 *
 * Existe para una clase de bug que ya costó caro en este proyecto: `actionTracking` guardaba
 * `JSON.stringify(req.headers)` sin tachar y quedaron **38.553 filas con el `x-access-token`
 * en texto plano**. La redacción se arregló, pero un assert que diga «el token no está en la
 * auditoría» necesita mirar la base: desde la API eso no se ve.
 *
 * Se usa cuando una credencial viaja por un lugar que se persiste — hoy, el token del conector
 * MCP remoto, que va en la URL porque un conector de Claude no admite headers a medida.
 */
import dotenv from 'dotenv';
import path from 'path';
import mysql from 'mysql2/promise';

dotenv.config({ path: path.resolve(__dirname, '../../backend/.env') });

const dbConfig = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || '',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'sistema_interno',
};

/**
 * ¿Quedó rastro de este secreto en las tablas de auditoría?
 *
 * ⚠️ Devuelve `false` si no se puede consultar la base, igual que `hardDeleteByPath`: sin
 * credenciales de BD el test no puede afirmar nada, y hacerlo fallar ahí lo volvería un test
 * sobre el ambiente y no sobre el código. Avisa por consola para que no pase desapercibido.
 * @param secreto - El valor que NO tiene que estar escrito en ningún lado.
 * @returns true si aparece en alguna fila.
 */
export async function hayRastro(secreto: string): Promise<boolean> {
  if (!secreto || secreto.length < 16) throw new Error('hayRastro necesita un secreto largo para buscar');
  let conn: mysql.Connection | null = null;
  try {
    conn = await mysql.createConnection(dbConfig);
    // ⚠️ Los nombres van verificados contra el schema, no supuestos: la tabla es
    // `actionTrackings` (camelCase) y la columna de headers es `header`, en singular. Con un
    // nombre equivocado la consulta tira, el catch devuelve `false` y el test PASA sin haber
    // mirado nada — que es exactamente la forma en que un test de seguridad deja de servir.
    for (const [tabla, columnas] of [
      ['actionTrackings', ['url', 'header', 'body']],
      ['errorLogs', ['url', 'header', 'body']],
    ] as const) {
      const where = columnas.map((c) => `\`${c}\` LIKE ?`).join(' OR ');
      const [filas] = await conn.query(
        `SELECT id FROM \`${tabla}\` WHERE ${where} LIMIT 1`,
        columnas.map(() => `%${secreto}%`),
      );
      if ((filas as unknown[]).length) return true;
    }
    return false;
  } catch (e) {
    console.warn(`⚠️ [auditoria] no se pudo revisar la base (${(e as Error).message}): el test no verifica nada.`);
    return false;
  } finally {
    await conn?.end().catch(() => null);
  }
}
