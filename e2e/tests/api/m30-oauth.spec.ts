import crypto from 'crypto';
import { test, expect } from '../../fixtures/auth.fixture';
import { API_BASE, BACKEND_URL } from '../../helpers/constants';
import { hardDeleteByPath } from '../../helpers/hardCleanup';

/**
 * M30 — Servidor de autorización OAuth del conector MCP.
 *
 * Es la TERCERA superficie de autenticación del sistema (la app, el portal de clientes y
 * ésta), así que lo que se prueba acá no es «el flujo anda» sino las propiedades que lo hacen
 * seguro: PKCE obligatorio y solo S256, la lista blanca de redirects, el aislamiento contra
 * la sesión de la app, el código de un solo uso y la rotación del refresh con corte de
 * familia ante un reuso.
 *
 * ⚠️ Estos endpoints NO usan el envelope del sistema: devuelven lo que dicen los RFC. Por eso
 * acá no se usan `expectSuccess`/`expectError`, que validarían una forma que Claude no manda.
 */
test.describe('M30: OAuth del conector MCP', () => {
  const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
  const RECURSO = `${API_BASE}/mcp`;
  const creados: string[] = [];

  test.afterAll(async () => {
    for (const clientId of creados) await hardDeleteByPath(`oauth/clients/${clientId}`);
  });

  /** Registra un cliente público, como hace Claude la primera vez. */
  async function registrar(request: import('@playwright/test').APIRequestContext, extra: Record<string, unknown> = {}) {
    const res = await request.post(`${API_BASE}/oauth/register`, {
      data: { client_name: 'Claude (e2e)', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', ...extra },
    });
    const body = await res.json();
    if (body.client_id) creados.push(body.client_id);
    return { status: res.status(), body };
  }

  /** Par PKCE nuevo. */
  function pkce() {
    const verifier = crypto.randomBytes(32).toString('base64url');
    return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
  }

  /** Query de un pedido de autorización válido. */
  function queryAutorizacion(clientId: string, challenge: string, extra: Record<string, string> = {}) {
    return {
      response_type: 'code', client_id: clientId, redirect_uri: REDIRECT,
      code_challenge: challenge, code_challenge_method: 'S256',
      scope: 'mcp offline_access', state: 'e2e-state', resource: RECURSO, ...extra,
    };
  }

  /** Recorre autorización + consentimiento y devuelve el código. */
  async function obtenerCodigo(
    adminApi: import('@playwright/test').APIRequestContext,
    unauthApi: import('@playwright/test').APIRequestContext,
    clientId: string, challenge: string,
  ): Promise<string> {
    const au = await unauthApi.get(`${API_BASE}/oauth/authorize`, {
      params: queryAutorizacion(clientId, challenge), maxRedirects: 0,
    });
    const ticket = new URL(au.headers().location, BACKEND_URL).searchParams.get('pedido') as string;
    const dec = await adminApi.post(`${API_BASE}/oauth/authorize/decidir`, { data: { pedido: ticket, acepta: true } });
    return new URL((await dec.json()).redirect).searchParams.get('code') as string;
  }

  /**
   * Canje del código, form-encoded como lo manda Claude.
   *
   * ⚠️ El `Content-Type` va EXPLÍCITO porque los fixtures mandan `application/json` por
   * defecto: con ese header, `express.json()` intenta parsear el cuerpo form-encoded, tira, y
   * el endpoint contesta un 400 en HTML que no se parece en nada a la causa.
   */
  async function postForm(request: import('@playwright/test').APIRequestContext, form: Record<string, string>) {
    const res = await request.post(`${API_BASE}/oauth/token`, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      form,
    });
    return { status: res.status(), body: await res.json() };
  }

  /** Canje de un código de autorización. */
  async function canjear(request: import('@playwright/test').APIRequestContext, form: Record<string, string>) {
    return postForm(request, { grant_type: 'authorization_code', redirect_uri: REDIRECT, ...form });
  }

  test('M30.1 - el descubrimiento publica lo que Claude necesita para conectarse', async ({ unauthApi }) => {
    // Sin esto Claude no encuentra el servidor de autorización y el conector no se puede
    // agregar — sin un error que lo diga. Va en la RAÍZ del dominio, no bajo /api.
    const prm = await (await unauthApi.get(`${BACKEND_URL}/.well-known/oauth-protected-resource`)).json();
    expect(prm.resource).toBe(RECURSO);
    expect(prm.authorization_servers?.length).toBeGreaterThan(0);

    // Claude prueba también la variante con el path del recurso colgando.
    const conPath = await unauthApi.get(`${BACKEND_URL}/.well-known/oauth-protected-resource/api/mcp`);
    expect(conPath.status()).toBe(200);

    const as = await (await unauthApi.get(`${BACKEND_URL}/.well-known/oauth-authorization-server`)).json();
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    // `offline_access` tiene que estar anunciado o Claude NO pide refresh token y la sesión
    // se corta cada 15 minutos (Anthropic lo documenta).
    expect(as.scopes_supported).toContain('offline_access');
    expect(as.grant_types_supported).toEqual(expect.arrayContaining(['authorization_code', 'refresh_token']));

    // ⚠️ NO se anuncia CIMD, y esto lo cuida. Anthropic documenta que Claude PREFIERE ese
    // camino si el servidor lo anuncia: el `client_id` pasa a ser una URL a un documento con
    // la metadata del cliente y NO se llama a `/register`. Acá no está implementado, así que
    // anunciarlo rompe la autorización entera — pasó en producción, con Claude Code mandando
    // `client_id=https://claude.ai/oauth/claude-code-client-metadata` y muriendo en «el
    // cliente no está registrado». Lo que se publica acá no es una sugerencia: es lo que el
    // cliente va a hacer. Si algún día se implementa CIMD, este expect cambia con el código.
    expect(as.client_id_metadata_document_supported).toBeUndefined();
    // Y lo que SÍ se anuncia tiene que existir: sin registro dinámico no hay forma de entrar.
    expect(as.registration_endpoint).toBeTruthy();
  });

  test('M30.2 - el registro dinámico emite un cliente público y rechaza redirects inseguros', async ({ unauthApi }) => {
    const ok = await registrar(unauthApi);
    expect(ok.status).toBe(201);
    expect(ok.body.client_id).toBeTruthy();
    // Público: su defensa es PKCE, no un secreto que Claude no puede esconder.
    expect(ok.body.client_secret).toBeUndefined();

    // Un redirect http hacia afuera entregaría el código en texto plano.
    const malo = await registrar(unauthApi, { redirect_uris: ['http://evil.example/cb'] });
    expect(malo.status).toBe(400);
    // El loopback SÍ se acepta: es como Claude Code recibe el código en la máquina.
    const loop = await registrar(unauthApi, { redirect_uris: ['http://127.0.0.1:1410/callback'] });
    expect(loop.status).toBe(201);
  });

  test('M30.3 - PKCE es obligatorio y solo S256', async ({ unauthApi }) => {
    const { body: cli } = await registrar(unauthApi);
    const { challenge } = pkce();

    const sinPkce = queryAutorizacion(cli.client_id, challenge);
    delete (sinPkce as Record<string, string>).code_challenge;
    const r1 = await unauthApi.get(`${API_BASE}/oauth/authorize`, { params: sinPkce, maxRedirects: 0 });
    expect(r1.headers().location).toContain('error=invalid_request');

    // `plain` deja el verificador a la vista de quien intercepte el pedido.
    const r2 = await unauthApi.get(`${API_BASE}/oauth/authorize`, {
      params: queryAutorizacion(cli.client_id, challenge, { code_challenge_method: 'plain' }), maxRedirects: 0,
    });
    expect(r2.headers().location).toContain('error=invalid_request');
  });

  test('M30.4 - un redirect no declarado NO se redirige: el error se muestra acá', async ({ unauthApi }) => {
    // Redirigir el error al destino que eligió quien armó el link sería mandarle a la persona
    // (y el motivo del fallo) justo adonde quiere. Por eso este caso se corta en el servidor.
    const { body: cli } = await registrar(unauthApi);
    const { challenge } = pkce();
    const res = await unauthApi.get(`${API_BASE}/oauth/authorize`, {
      params: queryAutorizacion(cli.client_id, challenge, { redirect_uri: 'https://evil.example/cb' }), maxRedirects: 0,
    });
    expect(res.status()).toBe(400);
    expect(res.headers().location).toBeUndefined();
  });

  test('M30.5 - aprobar exige SESIÓN: el código se emite para quien está logueado', async ({ unauthApi, adminApi }) => {
    const { body: cli } = await registrar(unauthApi);
    const { challenge } = pkce();
    const au = await unauthApi.get(`${API_BASE}/oauth/authorize`, {
      params: queryAutorizacion(cli.client_id, challenge), maxRedirects: 0,
    });
    expect(au.status()).toBe(302);
    const ticket = new URL(au.headers().location, BACKEND_URL).searchParams.get('pedido') as string;

    // Sin sesión no hay a quién atribuirle la autorización.
    const anon = await unauthApi.post(`${API_BASE}/oauth/authorize/decidir`, { data: { pedido: ticket, acepta: true } });
    expect(anon.status()).toBe(401);

    const dec = await adminApi.post(`${API_BASE}/oauth/authorize/decidir`, { data: { pedido: ticket, acepta: true } });
    const destino = new URL((await dec.json()).redirect);
    expect(destino.searchParams.get('code')).toBeTruthy();
    expect(destino.searchParams.get('state')).toBe('e2e-state');

    // Rechazar devuelve `access_denied`, no un código.
    const au2 = await unauthApi.get(`${API_BASE}/oauth/authorize`, {
      params: queryAutorizacion(cli.client_id, challenge), maxRedirects: 0,
    });
    const t2 = new URL(au2.headers().location, BACKEND_URL).searchParams.get('pedido') as string;
    const no = await adminApi.post(`${API_BASE}/oauth/authorize/decidir`, { data: { pedido: t2, acepta: false } });
    expect(new URL((await no.json()).redirect).searchParams.get('error')).toBe('access_denied');
  });

  test('M30.6 - el canje es form-encoded, verifica PKCE y el código es de un solo uso', async ({ unauthApi, adminApi }) => {
    const { body: cli } = await registrar(unauthApi);
    const { verifier, challenge } = pkce();
    const code = await obtenerCodigo(adminApi, unauthApi, cli.client_id, challenge);

    // Un verificador que no corresponde no canjea, aunque el código sea bueno.
    const malo = await canjear(unauthApi, { code, client_id: cli.client_id, code_verifier: crypto.randomBytes(32).toString('base64url') });
    expect(malo.body.error).toBe('invalid_grant');

    const ok = await canjear(unauthApi, { code, client_id: cli.client_id, code_verifier: verifier });
    expect(ok.status).toBe(200);
    expect(ok.body.token_type).toBe('Bearer');
    expect(ok.body.access_token).toBeTruthy();
    // Pidió `offline_access`, así que tiene que venir refresh o la sesión moriría a los 15 min.
    expect(ok.body.refresh_token).toBeTruthy();

    // Un código reusado es la firma de uno interceptado: no se canjea una segunda vez.
    const repe = await canjear(unauthApi, { code, client_id: cli.client_id, code_verifier: verifier });
    expect(repe.body.error).toBe('invalid_grant');
  });

  test('M30.6b - el endpoint de token acepta form-encoded (un 415 acá rompe el flujo)', async ({ unauthApi }) => {
    // Anthropic documenta que si el token endpoint contesta 415 el conector no se conecta.
    // Lo cubre el `express.urlencoded` global de app.js; si alguna vez se saca, muere acá.
    const res = await unauthApi.post(`${API_BASE}/oauth/token`, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      form: { grant_type: 'refresh_token', refresh_token: 'inexistente', client_id: 'inexistente' },
    });
    expect(res.status()).not.toBe(415);
    expect(res.headers()['content-type']).toContain('application/json');
    // Y el error viene con la forma del RFC, no con el envelope del sistema.
    expect((await res.json()).error).toBeTruthy();
  });

  test('M30.7 - el token del conector NO abre una sesión de la app', async ({ unauthApi, adminApi }) => {
    // Es el cerrojo que costó aprender con el portal de clientes: `verifyAccessToken` hace
    // `findOne({ id: decoded.id })`, así que un token de otra superficie con `id` adentro
    // sería un usuario del sistema. Acá el id va en `sub` y el `type` es `mcp_access`.
    const { body: cli } = await registrar(unauthApi);
    const { verifier, challenge } = pkce();
    const code = await obtenerCodigo(adminApi, unauthApi, cli.client_id, challenge);
    const { body } = await canjear(unauthApi, { code, client_id: cli.client_id, code_verifier: verifier });

    const intruso = await unauthApi.get(`${API_BASE}/me`, { headers: { 'x-access-token': body.access_token } });
    expect(intruso.status()).toBe(401);

    const payload = JSON.parse(Buffer.from(String(body.access_token).split('.')[1], 'base64url').toString());
    expect(payload.type).toBe('mcp_access');
    expect(payload.sub).toBeTruthy();
    expect(payload.id).toBeUndefined(); // ← el cerrojo
  });

  test('M30.8 - el refresh ROTA, y reusar uno viejo corta la familia entera', async ({ unauthApi, adminApi }) => {
    const { body: cli } = await registrar(unauthApi);
    const { verifier, challenge } = pkce();
    const code = await obtenerCodigo(adminApi, unauthApi, cli.client_id, challenge);
    const { body: tok } = await canjear(unauthApi, { code, client_id: cli.client_id, code_verifier: verifier });

    const refrescar = async (rt: string) =>
      (await postForm(unauthApi, { grant_type: 'refresh_token', refresh_token: rt, client_id: cli.client_id })).body;

    const nuevo = await refrescar(tok.refresh_token);
    expect(nuevo.access_token).toBeTruthy();
    expect(nuevo.refresh_token).toBeTruthy();
    expect(nuevo.refresh_token).not.toBe(tok.refresh_token);

    // Con dos copias del mismo refresh dando vueltas no hay forma de saber cuál es la
    // legítima, así que se revoca la cadena entera: el ladrón y el dueño se quedan los dos
    // afuera y la persona vuelve a autorizar. Sin esto se turnarían rotando para siempre.
    expect((await refrescar(tok.refresh_token)).error).toBe('invalid_grant');
    expect((await refrescar(nuevo.refresh_token)).error).toBe('invalid_grant');
  });
});
