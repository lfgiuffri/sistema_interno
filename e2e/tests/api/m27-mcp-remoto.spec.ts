import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.fixture';
import { APP_ENDPOINTS } from '../../helpers/constants';
import { expectError, expectSuccess, expectSuccessData } from '../../helpers/response';
import { hayRastro } from '../../helpers/auditoria';

/**
 * M27 — Conector MCP remoto (solo lectura).
 *
 * El MCP del sistema corre por stdio en la máquina de cada persona, a propósito. Esto es la
 * excepción: **Claude Duet corre en la nube** y no puede alcanzar un proceso local.
 *
 * Lo que estos tests cuidan, en orden de importancia:
 *  1. Que NO se pueda escribir por este camino, ni nombrando una herramienta de escritura a
 *     mano. Son tres puertas independientes y acá se prueba el resultado de las tres.
 *  2. Que cada conector vea lo que el ROL DE SU DUEÑO permite, y nada más.
 *  3. Que el token identifique a una persona, se revoque de a uno y no quede escrito en la
 *     auditoría.
 *
 * ⚠️ Se habla con un **cliente MCP de verdad** (el del SDK) y no con `fetch` a mano: lo que
 * hay que verificar es que el protocolo esté bien hablado, y eso un POST armado a mano no lo
 * prueba — Duet usa un cliente, no curl.
 */
test.describe('M27: MCP remoto (solo lectura)', () => {
  /** Abre un cliente MCP contra una URL de conector. */
  async function conectar(url: string): Promise<Client> {
    const cliente = new Client({ name: 'e2e', version: '1.0.0' }, { capabilities: {} });
    await cliente.connect(new StreamableHTTPClientTransport(new URL(url)));
    return cliente;
  }

  /**
   * Crea un conector, lo usa y lo revoca.
   *
   * ⚠️ Revoca dentro del test y no en un `afterAll`: el tope de 5 conectores activos por
   * persona es una decisión de producto —una lista de credenciales de larga vida que crece
   * sola es una lista que nadie revisa— y acumularlos hacía que el sexto test fallara con un
   * 409 que no tiene nada que ver con lo que se estaba probando.
   */
  async function conConector<T>(
    api: APIRequestContext,
    nombre: string,
    fn: (r: { id: number; url: string; aviso: string }) => Promise<T>,
  ): Promise<T> {
    const r = await expectSuccessData(
      await api.post(`${APP_ENDPOINTS.mcp}/conector`, { data: { nombre } }), 201,
    );
    try {
      return await fn(r);
    } finally {
      await api.delete(`${APP_ENDPOINTS.mcp}/conector/${r.id}`).catch(() => null);
    }
  }

  test('M27.1 - crear un conector devuelve la URL UNA vez, y el token no se puede recuperar', async ({ adminApi }) => {
    await conConector(adminApi, 'E2E conector', async (r) => {
      expect(r.url).toMatch(/\/mcp\/remoto\/[0-9a-f]{64}$/);
      // El aviso no es decorativo: el token vive hasheado y ésta es la única vez que se ve.
      expect(r.aviso).toContain('no se puede volver a ver');

      const token = r.url.split('/').pop() as string;
      const lista = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.mcp}/conector`), 200);
      const mio = lista.conectores.find((c: { id: number }) => c.id === r.id);
      expect(mio).toBeTruthy();
      // Ni el token ni su hash vuelven por el listado: si volvieran, guardarlo hasheado no
      // serviría de nada.
      expect(JSON.stringify(mio)).not.toContain(token);
      expect(mio).not.toHaveProperty('tokenHash');
    });
  });

  test('M27.2 - un cliente MCP real hace el handshake y solo ve herramientas de LECTURA', async ({ adminApi }) => {
    await conConector(adminApi, 'E2E lectura', async (r) => {
      const cliente = await conectar(r.url);
      const { tools } = await cliente.listTools();

      // El admin tiene el comodín, así que ve TODAS las de lectura: si esto diera cero, el
      // filtro estaría apagando todo y los demás asserts pasarían por el motivo equivocado.
      expect(tools.length).toBeGreaterThan(20);

      // ⚠️ Lo que de verdad importa: ninguna que escriba, ni por anotación ni por nombre.
      const escriben = tools.filter((t) => t.annotations?.readOnlyHint === false);
      expect(escriben, `se publicaron herramientas de escritura: ${escriben.map((t) => t.name).join(', ')}`).toHaveLength(0);
      const sospechosas = tools.filter((t) => /_(crear|editar|eliminar|activar|restaurar|aplicar|lanzar|facturar|anular|mover|clonar)$/.test(t.name));
      expect(sospechosas, `nombres de escritura publicados: ${sospechosas.map((t) => t.name).join(', ')}`).toHaveLength(0);

      await cliente.close();
    });
  });

  test('M27.3 - nombrar una herramienta de escritura a mano NO la ejecuta', async ({ adminApi }) => {
    // Es la puerta que importa: el modelo podría inventar el nombre de una herramienta que no
    // está publicada. El servidor la rechaza igual, y dice por qué.
    await conConector(adminApi, 'E2E escritura', async (r) => {
      const cliente = await conectar(r.url);
      const res = await cliente.callTool({ name: 'clientes_crear', arguments: { nombre: 'NO DEBERIA EXISTIR' } });

      expect(res.isError).toBe(true);
      expect((res.content as Array<{ text: string }>)[0].text).toContain('SOLO LECTURA');

      // Y no se creó nada.
      const clientes = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.clientes}?search=NO DEBERIA EXISTIR`), 200);
      expect(clientes.filter((c: { nombre: string }) => c.nombre === 'NO DEBERIA EXISTIR')).toHaveLength(0);

      await cliente.close();
    });
  });

  test('M27.4 - una herramienta de lectura devuelve datos reales de la API', async ({ adminApi }) => {
    await conConector(adminApi, 'E2E datos', async (r) => {
      const cliente = await conectar(r.url);
      const res = await cliente.callTool({ name: 'clientes_listar', arguments: {} });

      expect(res.isError).toBeFalsy();
      // Viene el envelope ya desenvuelto: `data` con las filas, que es lo que el modelo lee.
      expect(JSON.parse((res.content as Array<{ text: string }>)[0].text)).toHaveProperty('data');

      await cliente.close();
    });
  });

  test('M27.5 - revocar corta el acceso en el acto, y un token inexistente no entra', async ({ adminApi }) => {
    const r = await expectSuccessData(
      await adminApi.post(`${APP_ENDPOINTS.mcp}/conector`, { data: { nombre: 'E2E revocar' } }), 201,
    );

    const antes = await conectar(r.url);
    expect((await antes.listTools()).tools.length).toBeGreaterThan(0);
    await antes.close();

    await expectSuccess(await adminApi.delete(`${APP_ENDPOINTS.mcp}/conector/${r.id}`), 200);

    // ⚠️ El token se valida contra la base en CADA pedido, no al abrir una sesión. Sin eso,
    // revocar no significaría nada hasta que al cliente se le ocurriera reconectar.
    await expect(conectar(r.url)).rejects.toThrow();

    // Un token con el formato correcto pero inexistente tampoco entra (y no es un 500).
    await expect(conectar(r.url.replace(/[0-9a-f]{64}$/, '0'.repeat(64)))).rejects.toThrow();
  });

  test('M27.6 - administrar conectores es PERSONAL: sin capability y sin ver los ajenos', async ({ adminApi, authedApi }) => {
    // Sin capability, igual que `/me`: pedir una obligaría a repartir un permiso nuevo para
    // que cada uno pueda conectar su propio Claude.
    await conConector(authedApi, 'E2E del fixture', async (r) => {
      const suyos = await expectSuccessData(await authedApi.get(`${APP_ENDPOINTS.mcp}/conector`), 200);
      expect(suyos.conectores.map((c: { id: number }) => c.id)).toContain(r.id);

      // El admin NO lo ve: el alcance es duro por userId, como en `mi-cuenta`.
      const delAdmin = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.mcp}/conector`), 200);
      expect(delAdmin.conectores.map((c: { id: number }) => c.id)).not.toContain(r.id);

      // Y no lo puede revocar: un id ajeno da 404 y no «no autorizado», que ya confirmaría
      // que existe.
      await expectError(await adminApi.delete(`${APP_ENDPOINTS.mcp}/conector/${r.id}`), 404);
    });
  });

  test('M27.7 - cada conector ve lo que el ROL DE SU DUEÑO permite, no más', async ({ authedApi }) => {
    // El fixture tiene un set chico de capabilities (areas + usuarios:read). Es la propiedad
    // central del MCP —actúa como una persona— y acá se MIDE, no se asume.
    await conConector(authedApi, 'E2E acotado', async (r) => {
      const cliente = await conectar(r.url);
      const nombres = (await cliente.listTools()).tools.map((t) => t.name);

      expect(nombres).toContain('areas_listar');
      // Sin `abonos:read` no existe ninguna herramienta de abonos: no es que dé 403, es que
      // no está en la lista. Lo que no se ve no se puede pedir.
      expect(nombres.filter((n) => n.startsWith('abonos_'))).toHaveLength(0);
      expect(nombres.filter((n) => n.startsWith('sueldos_'))).toHaveLength(0);

      await cliente.close();
    });
  });

  test('M27.8 - el token NO queda en texto plano en la auditoría', async ({ adminApi }) => {
    // Es la misma fuga que costó 38.553 filas con el `x-access-token` en claro. Acá la
    // credencial viaja en la URL porque un conector de Claude no admite headers a medida, así
    // que `redactarUrl` la tacha antes de persistirla.
    await conConector(adminApi, 'E2E auditoria', async (r) => {
      const token = r.url.split('/').pop() as string;

      const cliente = await conectar(r.url);
      await cliente.listTools();
      await cliente.close();

      expect(await hayRastro(token), 'el token del conector quedó escrito en la auditoría').toBe(false);
    });
  });

  test('M27.9 - hay un tope de conectores activos por persona', async ({ authedApi }) => {
    // Una lista de credenciales de larga vida que crece sola es una lista que nadie revisa.
    const ids: number[] = [];
    try {
      for (let i = 0; i < 5; i += 1) {
        const r = await expectSuccessData(
          await authedApi.post(`${APP_ENDPOINTS.mcp}/conector`, { data: { nombre: `tope ${i}` } }), 201,
        );
        ids.push(r.id);
      }
      const body = await expectError(await authedApi.post(`${APP_ENDPOINTS.mcp}/conector`, { data: { nombre: 'uno más' } }), 409);
      expect(body.message).toContain('Revocá');

      // Y revocar libera lugar: el tope cuenta los ACTIVOS, no los que existieron.
      await expectSuccess(await authedApi.delete(`${APP_ENDPOINTS.mcp}/conector/${ids[0]}`), 200);
      const ok = await expectSuccessData(await authedApi.post(`${APP_ENDPOINTS.mcp}/conector`, { data: { nombre: 'ahora sí' } }), 201);
      ids.push(ok.id);
    } finally {
      for (const id of ids) await authedApi.delete(`${APP_ENDPOINTS.mcp}/conector/${id}`).catch(() => null);
    }
  });
});
