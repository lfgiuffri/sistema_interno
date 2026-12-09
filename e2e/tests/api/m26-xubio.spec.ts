import { test, expect } from '../../fixtures/auth.fixture';
import { APP_ENDPOINTS } from '../../helpers/constants';
import { expectError, expectSuccessData } from '../../helpers/response';

/**
 * M26 — Integración con Xubio (ERP). FASE 0: solo lectura.
 *
 * ⚠️ Estos tests NO tocan la API de Xubio. Es deliberado: Xubio **no tiene ambiente de
 * pruebas** —su documentación avisa que los cambios impactan la empresa real del token— y una
 * suite que depende de un tercero falla por motivos que no son el código. Se prueba todo lo
 * que se puede probar sin credenciales: autorización, validación y el estado desconectado.
 */
test.describe('M26: Xubio (ERP) — fase 0', () => {
  test('M26.1 - sin token → 401 en todas las rutas', async ({ unauthApi }) => {
    for (const ruta of ['estado', 'catalogos', 'preparacion', 'conciliacion/clientes']) {
      expect((await unauthApi.get(`${APP_ENDPOINTS.xubio}/${ruta}`)).status()).toBe(401);
    }
  });

  test('M26.2 - sin la capability → 403 (el fixture no tiene xubio:read)', async ({ authedApi }) => {
    const res = await authedApi.get(`${APP_ENDPOINTS.xubio}/estado`);
    const body = await expectError(res, 403);
    expect(body.message).toContain('xubio:read');
  });

  test('M26.3 - cargar credenciales exige `xubio:config`, que es OTRA capability', async ({ authedApi }) => {
    // Quien las carga elige contra qué empresa de Xubio trabaja todo el sistema: cuando haya
    // emisión, eso decide a quién se le factura. No es lo mismo que leer un listado.
    const res = await authedApi.put(`${APP_ENDPOINTS.xubio}/credenciales`, {
      data: { clientId: 'x', secretId: 'y' },
    });
    const body = await expectError(res, 403);
    expect(body.message).toContain('xubio:config');
  });

  test('M26.4 - estado sin credenciales: lo dice sin intentar conectarse', async ({ adminApi }) => {
    const data = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/estado`), 200);
    expect(data.credencialesCargadas).toBe(false);
    expect(data.conectado).toBe(false);
    expect(data.modo).toContain('solo lectura');
    // La base queda a la vista: es el dato con el que se verifica contra qué se está pegando.
    expect(data.api).toContain('/API/1.1');
  });

  test('M26.5 - el nombre del catálogo es una LISTA BLANCA, no un path libre', async ({ adminApi }) => {
    // Sin esto el endpoint sería un proxy abierto a cualquier recurso de Xubio: quien llama
    // elegiría el path. Se prueba encodeado porque un `../` sin encodear lo normaliza el
    // cliente HTTP antes de salir y el test no probaría nada.
    await expectError(await adminApi.get(`${APP_ENDPOINTS.xubio}/catalogos/inventado`), 422);
    await expectError(await adminApi.get(`${APP_ENDPOINTS.xubio}/catalogos/%2e%2e%2f%2e%2e%2fusers`), 422);
    await expectError(await adminApi.get(`${APP_ENDPOINTS.xubio}/catalogos/miempresa`), 422);
  });

  test('M26.6 - las credenciales se validan antes de guardarse', async ({ adminApi }) => {
    await expectError(await adminApi.put(`${APP_ENDPOINTS.xubio}/credenciales`, { data: {} }), 422);
    await expectError(await adminApi.put(`${APP_ENDPOINTS.xubio}/credenciales`, { data: { clientId: '  ', secretId: 'x' } }), 422);
  });

  test('M26.7 - preparacion informa qué falta para poder emitir', async ({ adminApi }) => {
    // Sin credenciales no puede conciliar contra Xubio, pero el endpoint tiene que fallar
    // con un motivo entendible y no con un 500.
    const res = await adminApi.get(`${APP_ENDPOINTS.xubio}/preparacion`);
    expect(res.status()).toBe(412);
    const body = await res.json();
    expect(body.message).toContain('credenciales');
  });
});
