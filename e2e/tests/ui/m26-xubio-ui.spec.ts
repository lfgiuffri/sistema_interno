import { expect, test } from '../../fixtures/app.fixture';

/**
 * M26 (UI) — el selector con buscador del mapeo de Xubio.
 *
 * Existe porque este componente falló de una forma que ningún test de API ni `vue-tsc` podía
 * ver: la primera versión intercambiaba un botón por un input con `v-if`, y al hacer clic el
 * botón se desmontaba, su `focusout` salía con `relatedTarget` en null y el handler cerraba el
 * desplegable en el mismo tick. No había error en consola ni en el type-check: el HTML quedaba
 * idéntico antes y después del clic. Solo se ve manejando un navegador de verdad.
 *
 * No se fija en ningún cliente concreto: toma un nombre de la lista real y busca por su ÚLTIMA
 * palabra, que es justo lo que el `<select>` nativo no sabe hacer (su salto por teclado matchea
 * el principio del texto, y acá los nombres son razones sociales).
 */
test.describe('M26 (UI) · Mapeo de Xubio', () => {
  test('M26.U1 · el select buscable abre, filtra por una palabra del medio y elige', async ({ adminPage }) => {
    const page = adminPage;
    await page.goto('http://localhost:8100/xubio');
    await page.waitForLoadState('networkidle');

    const seccion = page.locator('section', { hasText: 'Clientes' }).first();
    const celda = seccion.locator('table tbody tr').first().locator('td').nth(1);
    const entrada = celda.locator('input[role="combobox"]');
    const lista = celda.locator('[role="listbox"]');
    const opciones = celda.locator('[role="option"]');

    // Abre con un clic. Acá fallaba la primera versión.
    await entrada.click();
    await expect(lista).toBeVisible();

    // Busca por la ÚLTIMA palabra de un nombre de la lista, no por su principio.
    const nombres = await opciones.allInnerTexts();
    const conVariasPalabras = nombres.map((n) => n.trim()).find((n) => n.split(/\s+/).length > 1);
    test.skip(!conVariasPalabras, 'No hay clientes de Xubio con nombre de varias palabras');
    const palabra = conVariasPalabras!.split(/\s+/).pop()!;

    await entrada.fill(palabra);
    await expect(opciones.first()).toBeVisible();
    for (const texto of await opciones.allInnerTexts()) {
      expect(texto.toLowerCase()).toContain(palabra.toLowerCase());
    }

    // Elegir cierra y deja el nombre a la vista (el input no es texto libre: muestra lo elegido).
    const elegido = (await opciones.first().innerText()).trim();
    await opciones.first().click();
    await expect(lista).toHaveCount(0);
    await expect(entrada).toHaveValue(elegido);

    // Escape cierra sin mover el foco, así que el clic siguiente no dispara `focus`:
    // es el único camino que cubre el handler de `click` y por el que el desplegable
    // se quedaba trabado cerrado.
    await entrada.click();
    await expect(lista).toBeVisible();
    await entrada.press('Escape');
    await expect(lista).toHaveCount(0);
    await entrada.click();
    await expect(lista).toBeVisible();
  });

  test('M26.U2 · la vista previa de emisión arma el comprobante y muestra el payload', async ({ adminPage }) => {
    // Esta pantalla existe para que una persona MIRE el payload antes de que salga un número
    // fiscal, así que lo que se verifica es que el payload esté a la vista, no que la página
    // cargue.
    const page = adminPage;
    await page.goto('http://localhost:8100/xubio/emision');
    await page.waitForLoadState('networkidle');

    await expect(page.getByRole('button', { name: /Seleccionar todos/i })).toBeVisible();
    await page.getByRole('button', { name: /Seleccionar todos/i }).click();

    const verQueSeMandaria = page.getByRole('button', { name: /Ver qué se mandaría/i });
    await expect(verQueSeMandaria).toBeEnabled();
    await verQueSeMandaria.click();

    // O arma los comprobantes, o el portón dice por qué no. Las dos son respuestas correctas
    // y dependen de qué haya mapeado, así que el test acepta las dos y exige que se VEA una.
    const porton = page.getByText('No se puede facturar').first();
    const resumen = page.getByRole('button', { name: /Ver el JSON exacto/i });
    await expect(porton.or(resumen).first()).toBeVisible({ timeout: 30_000 });

    if (await porton.isVisible()) {
      // El cartel tiene que decir qué falta, no solo que no se puede.
      // El cartel tiene que decir qué hacer, y eso depende de QUÉ falta: mapear algo, crear
      // un producto en Xubio, o revisar el punto de venta (que está mapeado y aun así no
      // sirve, porque numera a mano).
      await expect(page.getByText(/falta mapear|Creá ese producto|Revisá el punto de venta/i)).toBeVisible();
      return;
    }

    // Con comprobantes armados, el JSON exacto tiene que poder abrirse.
    const verJson = resumen.first();
    await expect(verJson).toBeVisible();
    await verJson.click();
    const json = page.locator('pre').first();
    await expect(json).toBeVisible();

    // Los campos que más fácil se mandan mal, y que son justo los que nadie mira.
    const texto = await json.innerText();
    for (const campo of ['externalId', 'puntoVenta', 'condicionDePago', 'centroDeCosto', 'transaccionProductoItems']) {
      expect(texto).toContain(campo);
    }

    // ⚠️ Y los que NO tienen que estar: la `provincia` la pone Xubio desde el cliente y el
    // `vendedor` ni siquiera existe en un comprobante real — mandarlo en null fue, en su
    // momento, lo que rompió la primera emisión. (El `numeroDocumento` no entra acá: va o no
    // según el punto de venta, y eso lo cubre M26.33, que mira los dos casos por separado.)
    for (const campo of ['provincia', 'vendedor']) {
      expect(texto, `el payload manda ${campo}, que lo resuelve Xubio`).not.toContain(`"${campo}"`);
    }
  });

  test('M26.U3 · no se puede emitir lo que no se miró: cambiar la selección invalida la vista previa', async ({ adminPage }) => {
    // ⚠️ Este test NUNCA aprieta «Emitir»: el admin tiene el comodín `*` y emitiría facturas
    // REALES a clientes reales cada vez que corre la suite. Lo que se verifica es justo lo
    // contrario — que el botón NO esté disponible cuando la vista previa dejó de corresponder
    // a lo seleccionado. Sin esto, alguien podía previsualizar un abono, tildar otros cinco y
    // emitir seis comprobantes que nunca vio. No lo agarra `vue-tsc` ni un test de API.
    const page = adminPage;
    await page.goto('http://localhost:8100/xubio/emision');
    await page.waitForLoadState('networkidle');

    const filas = page.locator('tbody input[type="checkbox"]');
    await expect(filas.first()).toBeVisible();
    test.skip(await filas.count() < 2, 'Hacen falta al menos 2 abonos activos');

    await filas.first().check();
    await page.getByRole('button', { name: /Ver qué se mandaría/i }).click();

    const porton = page.getByText('No se puede facturar').first();
    const emitir = page.getByRole('button', { name: /^Emitir en Xubio$/ });
    const aviso = page.getByText(/La selección cambió/i);
    await expect(porton.or(emitir).or(aviso).first()).toBeVisible({ timeout: 30_000 });
    test.skip(await porton.isVisible(), 'El portón está cerrado en este ambiente: no hay vista previa que invalidar');

    // Con la vista previa recién armada, el botón de emitir está y el aviso no.
    await expect(emitir).toBeVisible();
    await expect(aviso).toHaveCount(0);

    // Se tilda OTRO abono: la vista previa que está en pantalla ya no es la de la selección.
    await filas.nth(1).check();
    await expect(aviso).toBeVisible();
    await expect(emitir).toHaveCount(0);

    // Y volver a la selección original lo restituye: se compara el CONJUNTO, no la cantidad
    // (destildar uno y tildar otro deja el mismo número y un lote distinto).
    await filas.nth(1).uncheck();
    await expect(emitir).toBeVisible();
    await expect(aviso).toHaveCount(0);
  });
});
