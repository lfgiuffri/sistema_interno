import { test, expect } from '../../fixtures/auth.fixture';
import { APP_ENDPOINTS } from '../../helpers/constants';
import { expectSuccess, expectSuccessData, expectError } from '../../helpers/response';
import { hardDeleteByPath } from '../../helpers/hardCleanup';
import { createServer, type Server } from 'node:http';
import { createHmac } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';

/**
 * M29 — Webhooks: a quién le llega cada evento, y que le llegue de verdad.
 *
 * No había NINGUNA cobertura, y eso dejó pasar un bug que en producción hacía que **no se
 * disparara un solo webhook**: `webhook_subscriptions.events` es una columna JSON y llega
 * como TEXTO con el conector `mysql`, así que `eventMatches` —que arranca con
 * `Array.isArray(...)`— no matcheaba nunca. Sin error, sin entrega fallida y sin nada que
 * mirar en el historial: `dispatch` devolvía `dispatched: 0`, que se lee igual que «no había
 * nadie suscripto».
 *
 * ⚠️ Para que M29.1/M29.2 MUERDAN hay que correrlos contra un backend con el conector de
 * producción: `cd backend && DBDRIVER=mysql npm run dev`. Con `mariadb` el conector parsea
 * solo y pasan igual con el bug puesto.
 *
 * ⚠️ **Nada se afirma sobre el `dispatched` global**, y es a propósito: la base puede tener
 * suscripciones reales (una a `*` recibe TODO), así que ese número depende del entorno. Todo
 * se mide sobre las entregas DE LA SUSCRIPCIÓN del test (`?subscriptionId=`), que es lo que
 * de verdad se quiere saber y no cambia según lo que haya cargado al lado.
 */
test.describe.configure({ mode: 'serial' });

test.describe('M29: Webhooks', () => {
  /** Las que siguen vivas: M29.8 las da de baja por la API (que es parte del contrato). */
  const creadas: number[] = [];
  /** TODAS las que este spec creó, para el hard-delete final. Ésta nunca se achica: una que
   *  ya se dio de baja por la API sigue existiendo en la tabla, porque ese borrado es soft. */
  const todas: number[] = [];
  /** Lo que recibió el receptor local, en orden. */
  const recibidos: Array<{ event: string; firma: string; cuerpo: string; delivery: string }> = [];
  let servidor: Server;
  let urlReceptor = '';

  test.beforeAll(async () => {
    // Receptor real: así se prueba la entrega entera (HTTP + firma HMAC), no solo el filtro.
    servidor = createServer((req, res) => {
      let cuerpo = '';
      req.on('data', (c) => { cuerpo += c; });
      req.on('end', () => {
        recibidos.push({
          event: String(req.headers['x-sistema-interno-event'] ?? ''),
          firma: String(req.headers['x-sistema-interno-signature'] ?? ''),
          delivery: String(req.headers['x-sistema-interno-delivery'] ?? ''),
          cuerpo,
        });
        res.writeHead(200).end('ok');
      });
    });
    await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
    urlReceptor = `http://127.0.0.1:${(servidor.address() as { port: number }).port}/recibir`;
  });

  test.afterAll(async () => {
    await new Promise<void>((listo) => servidor.close(() => listo()));
    // El DELETE de la API es SOFT: la fila queda. Sin este hard-delete las suscripciones de
    // prueba se acumulan corrida tras corrida, que es como se juntaron 232 formas de
    // facturación antes de que alguien las viera en una pantalla.
    for (const id of todas) await hardDeleteByPath(`webhooks/subscriptions/${id}`);
  });

  /** Alta de suscripción, anotándola para el cleanup. Devuelve la fila (con su `secret`). */
  const suscribir = async (
    api: APIRequestContext,
    events: string[] | undefined,
    extra: { url?: string; active?: boolean } = {},
  ) => {
    const res = await api.post(APP_ENDPOINTS.webhookSubscriptions, {
      data: { url: extra.url ?? urlReceptor, ...(events ? { events } : {}), ...(extra.active !== undefined ? { active: extra.active } : {}) },
    });
    const sub = await expectSuccessData(res, 201);
    creadas.push(sub.id);
    todas.push(sub.id);
    return sub;
  };

  /** Entregas registradas para UNA suscripción (el log es la fuente, no el contador global). */
  const entregasDe = async (api: APIRequestContext, subscriptionId: number) => {
    const res = await api.get(`${APP_ENDPOINTS.webhookDeliveries}?subscriptionId=${subscriptionId}&limit=100`);
    return (await expectSuccessData(res, 200)) as Array<{ id: number; event: string; status: string }>;
  };

  /**
   * Espera a que el receptor reciba la entrega firmada con ESE secreto.
   * La entrega es fire-and-forget (el dispatch no la espera, para no bloquear la operación que
   * la disparó), así que hay que sondear. ⚠️ El receptor es UNO para todas las suscripciones,
   * así que «la entrega de este evento» puede ser la de otra: se identifica por la FIRMA, que
   * cada suscripción calcula con su propio secreto.
   */
  const esperarRecepcion = async (event: string, secret: string, ms = 10_000) => {
    const firmaDe = (cuerpo: string) => `sha256=${createHmac('sha256', secret).update(cuerpo).digest('hex')}`;
    const limite = Date.now() + ms;
    while (Date.now() < limite) {
      const hit = recibidos.find((r) => r.event === event && r.firma === firmaDe(r.cuerpo));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`El receptor nunca recibió "${event}" firmado con ese secreto (llegaron: ${recibidos.map(r => r.event).join(', ') || 'ninguno'})`);
  };

  test('M29.1 - una suscripción a un evento concreto recibe ESE evento y ningún otro', async ({ adminApi }) => {
    // ⚠️ Éste es el test del bug real: con `events` llegando como texto, `eventMatches` daba
    // false siempre y esta suscripción no recibía NADA, ni su propio evento.
    const evento = `e2e.evento.${Date.now()}`;
    const sub = await suscribir(adminApi, [evento]);

    await expectSuccess(await adminApi.post(APP_ENDPOINTS.webhookTest, { data: { event: `${evento}.otro` } }), 200);
    expect(await entregasDe(adminApi, sub.id), 'un evento que no es el suyo no le genera entrega').toEqual([]);

    await expectSuccess(await adminApi.post(APP_ENDPOINTS.webhookTest, { data: { event: evento } }), 200);
    const entregas = await entregasDe(adminApi, sub.id);
    expect(entregas.length).toBe(1);
    expect(entregas[0].event).toBe(evento);
  });

  test('M29.2 - sin `events`, la suscripción queda en ["*"] y recibe TODO', async ({ adminApi }) => {
    // Es el default del service, y la razón por la que `webhooks_crear` está marcada como
    // peligrosa en el MCP: una suscripción sin eventos manda todo el sistema a una URL ajena.
    const sub = await suscribir(adminApi, undefined);
    expect(sub.events).toEqual(['*']);

    const evento = `e2e.cualquier.cosa.${Date.now()}`;
    await expectSuccess(await adminApi.post(APP_ENDPOINTS.webhookTest, { data: { event: evento } }), 200);
    expect((await entregasDe(adminApi, sub.id)).some((d) => d.event === evento)).toBe(true);

    // Se da de baja acá mismo: una suscripción a `*` recibe TODO, así que mientras viva se
    // lleva también los eventos de los tests que siguen.
    await expectSuccess(await adminApi.delete(`${APP_ENDPOINTS.webhookSubscriptions}/${sub.id}`), 200);
    creadas.splice(creadas.indexOf(sub.id), 1);
  });

  test('M29.3 - la entrega LLEGA al receptor, firmada con HMAC sobre el body exacto', async ({ adminApi }) => {
    const evento = `e2e.entrega.${Date.now()}`;
    const sub = await suscribir(adminApi, [evento]);
    const payload = { hola: 'mundo', n: 42 };

    await expectSuccess(await adminApi.post(APP_ENDPOINTS.webhookTest, { data: { event: evento, payload } }), 200);

    // La firma se calcula sobre los BYTES del body, no sobre el objeto: se verifica contra el
    // texto crudo que llegó y no contra un `JSON.stringify` nuestro, que podría diferir.
    const recibido = await esperarRecepcion(evento, sub.secret);
    expect(JSON.parse(recibido.cuerpo)).toEqual(payload);
    expect(recibido.firma).toBe(`sha256=${createHmac('sha256', sub.secret).update(recibido.cuerpo).digest('hex')}`);
    expect(Number(recibido.delivery)).toBeGreaterThan(0);
  });

  test('M29.4 - una suscripción INACTIVA no recibe nada', async ({ adminApi }) => {
    const evento = `e2e.inactiva.${Date.now()}`;
    const activa = await suscribir(adminApi, [evento]);
    const apagada = await suscribir(adminApi, [evento], { active: false });

    await expectSuccess(await adminApi.post(APP_ENDPOINTS.webhookTest, { data: { event: evento } }), 200);

    // Las dos matchean el evento: la única diferencia es `active`, y es la que tiene que mandar.
    expect((await entregasDe(adminApi, activa.id)).length).toBe(1);
    expect(await entregasDe(adminApi, apagada.id)).toEqual([]);
  });

  test('M29.5 - la entrega que SALE BIEN queda en el log como `success`', async ({ adminApi }) => {
    const evento = `e2e.registro.${Date.now()}`;
    const sub = await suscribir(adminApi, [evento]);
    await expectSuccess(await adminApi.post(APP_ENDPOINTS.webhookTest, { data: { event: evento } }), 200);
    await esperarRecepcion(evento, sub.secret);

    // El estado se escribe DESPUÉS de que el receptor contesta, así que se sondea: que el
    // receptor ya haya recibido no significa que la fila esté actualizada.
    await expect.poll(async () => (await entregasDe(adminApi, sub.id))[0]?.status, { timeout: 10_000 }).toBe('success');
  });

  test('M29.6 - un receptor caído deja la entrega en `failed` y NO rompe el dispatch', async ({ adminApi }) => {
    // El webhook es un side-effect: que el receptor esté caído no puede tumbar la operación
    // que lo disparó. Puerto 9 (discard): la conexión se rechaza enseguida.
    const evento = `e2e.caido.${Date.now()}`;
    const sub = await suscribir(adminApi, [evento], { url: 'http://127.0.0.1:9/no-existe' });

    // El dispatch contesta 200 igual: la entrega se intenta aparte, con backoff.
    await expectSuccess(await adminApi.post(APP_ENDPOINTS.webhookTest, { data: { event: evento } }), 200);

    const entregas = await entregasDe(adminApi, sub.id);
    expect(entregas.length, 'la entrega queda registrada aunque el receptor no exista').toBe(1);
    expect(['pending', 'failed']).toContain(entregas[0].status);
  });

  test('M29.7 - sin auth → 401; sin `webhooks:manage` → 403; URL inválida → 422', async ({ unauthApi, authedApi, adminApi }) => {
    await expectError(await unauthApi.get(APP_ENDPOINTS.webhookSubscriptions), 401);
    await expectError(await authedApi.get(APP_ENDPOINTS.webhookSubscriptions), 403);
    await expectError(await adminApi.post(APP_ENDPOINTS.webhookSubscriptions, { data: { url: 'no-es-una-url' } }), 422);
  });

  test('M29.8 - limpieza: las suscripciones de prueba se eliminan', async ({ adminApi }) => {
    // Va como test y no como `afterAll` porque borrar es parte del contrato que se prueba, y
    // porque una suscripción de prueba que sobrevive se lleva eventos de las corridas futuras.
    for (const id of creadas) {
      await expectSuccess(await adminApi.delete(`${APP_ENDPOINTS.webhookSubscriptions}/${id}`), 200);
    }
    const quedan = (await expectSuccessData(await adminApi.get(APP_ENDPOINTS.webhookSubscriptions), 200)) as Array<{ id: number }>;
    for (const id of creadas) expect(quedan.some((s) => s.id === id)).toBe(false);
  });
});
