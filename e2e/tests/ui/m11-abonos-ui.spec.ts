import { test, expect } from '../../fixtures/app.fixture';
import { ROUTES } from '../../helpers/constants';

/**
 * M11.U — El editor de tarifa de un abono (precio fijo / por usuario / plan).
 *
 * ⚠️ Lo que este test cuida es algo que `vue-tsc` y `npm run build` no ven: que la pantalla
 * efectivamente MUESTRE el precio. El editor no lo calcula —se lo pregunta al servidor en
 * cada cambio, para que la regla viva en un solo lugar—, así que entre la tabla cargada y el
 * número en pantalla hay una llamada HTTP, un debounce y un render. Cualquiera de los tres
 * puede romperse con el proyecto en verde: es exactamente lo que pasó con la pantalla del
 * conector (M31.U1), que compilaba y devolvía 200 mientras se veía en blanco.
 *
 * Por eso se afirma el CONTENIDO —«15 usuarios × USD 8» y «US$ 120»— y no solo que no haya
 * errores de consola: un test que mirara la consola pasaría con media pantalla vacía.
 */
test.describe('M11.U: Editor de tarifa de abonos (UI)', () => {
  /** La tabla del ejemplo del negocio, cargada a mano en el formulario. */
  async function cargarTramosPorUsuario(page: import('@playwright/test').Page): Promise<void> {
    await page.selectOption('#tf-tipo', 'por_usuario');
    await page.getByLabel('Tope de cantidad de la fila 1').fill('10');
    await page.getByLabel('Precio de la fila 1').fill('10');
    await page.getByRole('button', { name: 'Agregar fila' }).click();
    await page.getByLabel('Tope de cantidad de la fila 2').fill('20');
    await page.getByLabel('Precio de la fila 2').fill('8');
    await page.getByRole('button', { name: 'Agregar fila' }).click();
    // La tercera queda sin tope: es la fila «más de 20».
    await page.getByLabel('Precio de la fila 3').fill('5');
  }

  test('M11.U1 - el alta por usuario muestra el precio calculado y el detalle', async ({ adminPage: page }) => {
    await page.goto(`${ROUTES.abonos}/nuevo`);
    await page.waitForLoadState('domcontentloaded');

    await cargarTramosPorUsuario(page);
    await page.fill('#tf-cantidad', '15');

    const resultado = page.getByTestId('tarifa-resultado');
    // El escalonado es PLANO: 15 × 8 = 120. Si fuera progresivo diría 140, así que este
    // número distingue las dos reglas en la pantalla, no solo en el backend.
    await expect(resultado).toContainText('15 usuarios × USD 8', { timeout: 10_000 });
    await expect(resultado).toContainText('US$ 120');

    // El campo «Precio» de arriba no queda vacío: muestra lo que calculó el servidor, porque
    // si no, la pantalla no diría en ningún lado cuánto se va a cobrar hasta bajar a la tabla.
    await expect(page.locator('#ab-precio')).toHaveValue('120');
    await expect(page.locator('#ab-precio')).toBeDisabled();
  });

  test('M11.U2 - el mínimo se ve aplicado como piso de facturación', async ({ adminPage: page }) => {
    await page.goto(`${ROUTES.abonos}/nuevo`);
    await page.waitForLoadState('domcontentloaded');

    await page.selectOption('#tf-tipo', 'por_usuario');
    await page.fill('#tf-cantidad', '3');
    await page.fill('#tf-minimo', '5');
    await page.getByLabel('Tope de cantidad de la fila 1').fill('10');
    await page.getByLabel('Precio de la fila 1').fill('10');

    const resultado = page.getByTestId('tarifa-resultado');
    // Y lo DICE: una línea que mostrara «5 usuarios» para un cliente que tiene 3 parecería
    // un error de carga en vez de la condición del contrato.
    await expect(resultado).toContainText('5 usuarios × USD 10 (mínimo facturable)', { timeout: 10_000 });
    await expect(resultado).toContainText('US$ 50');
  });

  test('M11.U3 - plan: la variante contratada es una sola y manda su precio', async ({ adminPage: page }) => {
    await page.goto(`${ROUTES.abonos}/nuevo`);
    await page.waitForLoadState('domcontentloaded');

    await page.selectOption('#tf-tipo', 'plan');
    await page.getByLabel('Nombre de la variante 1').fill('Básico');
    await page.getByLabel('Precio de la fila 1').fill('50');
    await page.getByRole('button', { name: 'Agregar fila' }).click();
    await page.getByLabel('Nombre de la variante 2').fill('Pro');
    await page.getByLabel('Precio de la fila 2').fill('120');
    await page.getByLabel('Marcar la variante 2 como contratada').check();

    await expect(page.getByTestId('tarifa-resultado')).toContainText('Plan Pro', { timeout: 10_000 });
    await expect(page.getByTestId('tarifa-resultado')).toContainText('US$ 120');

    // Marcar una desmarca la otra: con dos contratadas, cuál gana dependería del orden de
    // carga y el servidor rechazaría el alta con un 400 que llega tarde.
    await expect(page.getByLabel('Marcar la variante 1 como contratada')).not.toBeChecked();
    await page.getByLabel('Marcar la variante 1 como contratada').check();
    await expect(page.getByLabel('Marcar la variante 2 como contratada')).not.toBeChecked();
  });

  test('M11.U4 - en el celular la tabla se apila y la página no se corre de costado', async ({ adminPage: page }) => {
    // El sistema se usa desde el teléfono a diario. Una tabla de inputs es justo lo que
    // desborda: acá las filas se apilan en tarjetas con su etiqueta en vez de comprimirse.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${ROUTES.abonos}/nuevo`);
    await page.waitForLoadState('domcontentloaded');

    await cargarTramosPorUsuario(page);
    await page.fill('#tf-cantidad', '15');
    await expect(page.getByTestId('tarifa-resultado')).toContainText('US$ 120', { timeout: 10_000 });

    // Se MIDE, no se mira: el ancho del documento no puede superar el de la ventana.
    const { scroll, cliente } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      cliente: document.documentElement.clientWidth,
    }));
    expect(scroll, 'la página se corre de costado a 390px').toBeLessThanOrEqual(cliente);

    // Y cada campo sigue estando rotulado: en el celular no hay encabezados de columna.
    await expect(page.getByLabel('Precio de la fila 1')).toBeVisible();
  });
});
