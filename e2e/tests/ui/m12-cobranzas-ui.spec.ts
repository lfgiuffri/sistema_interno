import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '../../fixtures/app.fixture';
import { ADMIN_PASSWORD, ADMIN_USERNAME, API_BASE, makeNombre } from '../../helpers/constants';
import { hardDeleteByPath } from '../../helpers/hardCleanup';

/**
 * M12.U — Editar una cuota de cobranza: período Y monto, en el mismo lugar.
 *
 * Antes el monto se editaba en una alerta de Ionic y el mes solo se podía cambiar
 * seleccionando la fila y usando «Mover de mes», que para una sola cuota es una vuelta larga.
 *
 * ⚠️ Lo que este test cuida no es solo que los dos campos funcionen, sino que **la auditoría
 * siga distinguiendo las dos cosas**. El modal es uno y el permiso también —`cobranzas:update`
 * habilita las dos desde la migración 0028— pero por debajo siguen siendo DOS endpoints, cada
 * uno con su evento (`monto_editado` y `movida`). Unificar el PERMISO no es lo mismo que
 * unificar el REGISTRO: quién puede hacerlo y qué se hizo son preguntas distintas, y la
 * segunda se responde en esta misma pantalla. Si alguien funde los endpoints, esto lo frena.
 */
test.describe('M12.U: Editar cuota de cobranza (UI)', () => {
  let clienteId = 0;
  let proyectoId = 0;

  /**
   * Cabeceras de admin para armar los datos del test.
   *
   * `app.fixture` da `page` y `request` pero no un contexto ya autenticado (eso vive en
   * `auth.fixture`, que es para los tests de API). Acá se pide el token a mano en vez de
   * mezclar los dos fixtures.
   */
  async function headersAdmin(request: APIRequestContext) {
    const res = await request.post(`${API_BASE}/auth/signin`, {
      data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
    });
    const { data } = await res.json();
    return { 'x-access-token': data.accessToken };
  }

  test.afterAll(async () => {
    if (proyectoId) await hardDeleteByPath(`proyectos/${proyectoId}`);
    if (clienteId) await hardDeleteByPath(`clientes/${clienteId}`);
  });

  test('M12.U1 - cambia mes y monto a la vez, y la auditoría registra las DOS cosas', async ({ adminPage, request }) => {
    const headers = await headersAdmin(request);

    // Datos propios: una cuota pendiente en un período conocido.
    const cli = await (await request.post(`${API_BASE}/clientes`, { headers, data: makeNombre('Cobranzas UI') })).json();
    clienteId = cli.data.id;
    const proy = await (await request.post(`${API_BASE}/proyectos`, {
      headers, data: { ...makeNombre('Cobranzas UI'), clienteId, total: 10000, moneda: 'USD', estado: 'en_diseno' },
    })).json();
    proyectoId = proy.data.id;
    await request.post(`${API_BASE}/proyectos/${proyectoId}/cobranzas`, { headers, data: { anio: 2026, mes: 3, montoUsd: 500 } });

    const errores: string[] = [];
    adminPage.on('pageerror', (e) => errores.push(e.message));

    await adminPage.goto(`/proyectos/${proyectoId}/cobranzas`);
    await adminPage.waitForLoadState('networkidle');

    await adminPage.getByRole('button', { name: 'Editar cuota' }).click();
    const modal = adminPage.locator('[role="dialog"][aria-label="Editar cuota"]');
    await expect(modal).toBeVisible();

    // Viene precargado con lo que hay: editar algo que no muestra su valor actual es a ciegas.
    await expect(modal.locator('#ed-mes')).toHaveValue('3');
    await expect(modal.locator('#ed-usd')).toHaveValue('500');

    await modal.locator('#ed-mes').selectOption('7');
    await modal.locator('#ed-anio').fill('2027');
    await modal.locator('#ed-usd').fill('750');
    await modal.getByRole('button', { name: 'Guardar' }).click();
    await expect(modal).toBeHidden();

    // Persistió de verdad, no solo en pantalla.
    const detalle = await (await request.get(`${API_BASE}/proyectos/${proyectoId}/cobranzas`, { headers })).json();
    const cuota = detalle.data.cuotas[0];
    expect(cuota.mes).toBe(7);
    expect(cuota.anio).toBe(2027);
    expect(Number(cuota.montoUsd)).toBe(750);

    // Y la bitácora conserva los dos eventos por separado.
    const tipos = (detalle.data.eventos || []).map((e: { tipo: string }) => e.tipo);
    expect(tipos).toContain('monto_editado');
    expect(tipos).toContain('movida');

    expect(errores, `la pantalla tiró errores: ${errores.join(' · ')}`).toHaveLength(0);
  });
});
