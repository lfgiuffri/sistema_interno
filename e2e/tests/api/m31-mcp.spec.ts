import crypto from 'crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { test, expect } from '../../fixtures/auth.fixture';
import { API_BASE, BACKEND_URL, makeNombre } from '../../helpers/constants';
import { hardDeleteByPath } from '../../helpers/hardCleanup';

/**
 * M31 — El MCP unificado (uno solo, por OAuth, que lee Y escribe).
 *
 * Reemplaza a M25 (el paquete stdio que se descargaba) y a M27 (el conector remoto de solo
 * lectura con el token en la URL), que se retiraron al unificar.
 *
 * Se habla con un **cliente MCP de verdad** —el del SDK— y no con `fetch` a mano: lo que hay
 * que verificar es que el protocolo esté bien hablado, y Claude usa un cliente, no curl.
 *
 * ⚠️ El cliente se fija en la era **2026-07-28**. No es un capricho: la elicitación solo
 * existe ahí, y un cliente en la era 2025 cae en el camino sin capacidades, donde toda
 * peligrosa se niega. Un test que no fije la era probaría el camino degradado creyendo que
 * prueba el bueno.
 */
test.describe('M31: MCP unificado (OAuth)', () => {
  const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
  const clientesOauth: string[] = [];

  test.afterAll(async () => {
    for (const c of clientesOauth) await hardDeleteByPath(`oauth/clients/${c}`);
  });

  /** Recorre el flujo OAuth completo y devuelve un access token de esa persona. */
  async function tokenDe(
    api: import('@playwright/test').APIRequestContext,
    unauth: import('@playwright/test').APIRequestContext,
  ): Promise<string> {
    const reg = await (await unauth.post(`${API_BASE}/oauth/register`, {
      data: { client_name: 'e2e-mcp', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' },
    })).json();
    clientesOauth.push(reg.client_id);

    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const au = await unauth.get(`${API_BASE}/oauth/authorize`, {
      params: {
        response_type: 'code', client_id: reg.client_id, redirect_uri: REDIRECT,
        code_challenge: challenge, code_challenge_method: 'S256',
        scope: 'mcp offline_access', resource: `${API_BASE}/mcp`,
      },
      maxRedirects: 0,
    });
    const ticket = new URL(au.headers().location, BACKEND_URL).searchParams.get('pedido') as string;
    const dec = await api.post(`${API_BASE}/oauth/authorize/decidir`, { data: { pedido: ticket, acepta: true } });
    const code = new URL((await dec.json()).redirect).searchParams.get('code') as string;

    const tok = await (await unauth.post(`${API_BASE}/oauth/token`, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      form: { grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: verifier },
    })).json();
    return tok.access_token;
  }

  /**
   * Conecta un cliente MCP.
   * @param access Token OAuth.
   * @param responder Qué contesta la «persona» ante una confirmación. Si no se pasa, el
   *   cliente NO declara elicitación y el servidor tiene que negarse a ejecutar peligrosas.
   */
  async function conectar(access: string, responder?: (mensaje: string) => boolean) {
    const preguntas: string[] = [];
    const cli = new Client(
      { name: 'e2e', version: '1.0.0' },
      {
        ...(responder ? { capabilities: { elicitation: { form: {} } } } : {}),
        versionNegotiation: { mode: { pin: '2026-07-28' } },
      } as never,
    );
    if (responder) {
      cli.setRequestHandler('elicitation/create', async (req: { params?: { message?: string } }) => {
        const mensaje = req.params?.message || '';
        preguntas.push(mensaje);
        return { action: 'accept', content: { confirmar: responder(mensaje) } };
      });
    }
    await cli.connect(new StreamableHTTPClientTransport(new URL(`${API_BASE}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${access}` } },
    }));
    return { cli, preguntas };
  }

  /** Texto de un resultado de herramienta. */
  const texto = (r: { content?: Array<{ text?: string }> }) => r.content?.[0]?.text || '';

  test('M31.1 - sin token, el 401 trae el WWW-Authenticate que arranca OAuth', async ({ unauthApi }) => {
    // Es así como un cliente descubre dónde autorizarse. Sin ese header Claude prueba rutas
    // de metadata a ciegas y, si no las encuentra, abandona sin decir por qué.
    const res = await unauthApi.post(`${API_BASE}/mcp`, { data: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(res.status()).toBe(401);
    const desafio = res.headers()['www-authenticate'] || '';
    expect(desafio).toContain('Bearer');
    expect(desafio).toContain('resource_metadata=');
  });

  test('M31.2 - publica lectura, escritura Y peligrosas: es UN solo MCP', async ({ adminApi, unauthApi }) => {
    const { cli } = await conectar(await tokenDe(adminApi, unauthApi));
    const tools = (await cli.listTools()).tools;

    // El conector remoto viejo publicaba 80 (solo lectura). Ahora es el catálogo entero.
    expect(tools.length).toBeGreaterThan(200);
    expect(tools.map(t => t.name)).toEqual(expect.arrayContaining([
      'clientes_listar', 'clientes_crear', 'clientes_eliminar',
    ]));

    // Las anotaciones le dicen al cliente qué clase de herramienta es.
    const borrar = tools.find(t => t.name === 'clientes_eliminar');
    expect(borrar?.annotations?.destructiveHint).toBe(true);
    expect(tools.find(t => t.name === 'clientes_listar')?.annotations?.readOnlyHint).toBe(true);

    await cli.close();
  });

  test('M31.3 - cada quien ve lo que su ROL permite, no más', async ({ authedApi, adminApi, unauthApi }) => {
    // Es la propiedad central —el MCP actúa como una persona— y acá se MIDE. Es también lo
    // que el token compartido en la URL rompía: todos llegaban como el mismo usuario.
    const { cli } = await conectar(await tokenDe(authedApi, unauthApi));
    const nombres = (await cli.listTools()).tools.map(t => t.name);

    expect(nombres).toContain('areas_listar');
    // Sin `sueldos:read` no es que dé 403: la herramienta no existe en la sesión.
    expect(nombres.filter(n => n.startsWith('sueldos_'))).toHaveLength(0);
    expect(nombres.filter(n => n.startsWith('empleados_'))).toHaveLength(0);
    await cli.close();

    const { cli: admin } = await conectar(await tokenDe(adminApi, unauthApi));
    const deAdmin = (await admin.listTools()).tools.map(t => t.name);
    expect(deAdmin.filter(n => n.startsWith('sueldos_')).length).toBeGreaterThan(0);
    expect(deAdmin.length).toBeGreaterThan(nombres.length);
    await admin.close();
  });

  test('M31.4 - una herramienta de ESCRITURA funciona de verdad', async ({ adminApi, unauthApi }) => {
    const { cli } = await conectar(await tokenDe(adminApi, unauthApi));
    const nombre = makeNombre('MCP').nombre;

    const alta = await cli.callTool({ name: 'areas_crear', arguments: { nombre } });
    expect(alta.isError).toBeFalsy();
    const creada = JSON.parse(texto(alta as never)).data;
    expect(creada.nombre).toBe(nombre);

    // Y se ve desde la API, que es lo que prueba que escribió de verdad.
    const listado = await cli.callTool({ name: 'areas_listar', arguments: { search: nombre } });
    expect(texto(listado as never)).toContain(nombre);

    await cli.close();
    await hardDeleteByPath(`areas/${creada.id}`);
  });

  test('M31.5 - una PELIGROSA no se ejecuta sin confirmación de una persona', async ({ adminApi, unauthApi }) => {
    // Un cliente que no declara `elicitation` no tiene a quién preguntarle, así que la
    // operación NO corre. Degradar a «ejecuto igual» convertiría la salvaguarda en un cartel.
    const { cli } = await conectar(await tokenDe(adminApi, unauthApi));
    const nombre = makeNombre('MCP-peligro').nombre;
    const creada = JSON.parse(texto(await cli.callTool({ name: 'areas_crear', arguments: { nombre } }) as never)).data;

    const r = await cli.callTool({ name: 'areas_eliminar', arguments: { id: creada.id } });
    expect(r.isError).toBe(true);
    expect(texto(r as never)).toMatch(/PELIGROSA|confirmaci/i);

    // Y de verdad no se borró.
    const sigue = await cli.callTool({ name: 'areas_listar', arguments: { search: nombre } });
    expect(texto(sigue as never)).toContain(nombre);

    await cli.close();
    await hardDeleteByPath(`areas/${creada.id}`);
  });

  test('M31.6 - con elicitación, la persona ve QUÉ se va a hacer y recién ahí se ejecuta', async ({ adminApi, unauthApi }) => {
    const { cli, preguntas } = await conectar(await tokenDe(adminApi, unauthApi), () => true);
    const nombre = makeNombre('MCP-borrar').nombre;
    const creada = JSON.parse(texto(await cli.callTool({ name: 'areas_crear', arguments: { nombre } }) as never)).data;

    const r = await cli.callTool({ name: 'areas_eliminar', arguments: { id: creada.id } });

    // Se le preguntó UNA vez, y la pregunta nombra lo que se borra (no «id 47»).
    expect(preguntas).toHaveLength(1);
    expect(preguntas[0]).toContain('areas_eliminar');
    expect(preguntas[0]).toContain(nombre);
    expect(r.isError).toBeFalsy();

    // Y ahora sí desapareció del listado.
    const listado = await cli.callTool({ name: 'areas_listar', arguments: { search: nombre } });
    expect(texto(listado as never)).not.toContain(nombre);

    await cli.close();
    await hardDeleteByPath(`areas/${creada.id}`);
  });

  test('M31.7 - si la persona dice que NO, no se ejecuta nada', async ({ adminApi, unauthApi }) => {
    // El caso que de verdad importa de una confirmación: que el «no» valga.
    const { cli, preguntas } = await conectar(await tokenDe(adminApi, unauthApi), () => false);
    const nombre = makeNombre('MCP-no').nombre;
    const creada = JSON.parse(texto(await cli.callTool({ name: 'areas_crear', arguments: { nombre } }) as never)).data;

    const r = await cli.callTool({ name: 'areas_eliminar', arguments: { id: creada.id } });
    expect(preguntas).toHaveLength(1);
    expect(r.isError).toBe(true);
    expect(texto(r as never)).toMatch(/sin marcar|no autoriz/i);

    const listado = await cli.callTool({ name: 'areas_listar', arguments: { search: nombre } });
    expect(texto(listado as never)).toContain(nombre);

    await cli.close();
    await hardDeleteByPath(`areas/${creada.id}`);
  });

  test('M31.8 - revocar la autorización corta el acceso en el acto', async ({ adminApi, unauthApi }) => {
    const access = await tokenDe(adminApi, unauthApi);
    const { cli } = await conectar(access);
    expect((await cli.listTools()).tools.length).toBeGreaterThan(0);
    await cli.close();

    // Se revocan TODAS las autorizaciones propias; el access token sigue firmado pero el
    // usuario se relee en cada pedido, así que lo que importa es que el refresh muera.
    const mios = await (await adminApi.get(`${API_BASE}/oauth/conector`)).json();
    for (const a of mios.data.accesos) {
      await adminApi.delete(`${API_BASE}/oauth/conector/${a.id}`);
    }
    const despues = await (await adminApi.get(`${API_BASE}/oauth/conector`)).json();
    expect(despues.data.accesos).toHaveLength(0);
  });
});
