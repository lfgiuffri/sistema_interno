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
  // La vista previa de facturación consulta los catálogos de Xubio: medido, hasta ~16 s en
  // frío. Con el timeout por defecto de 30 s falla de forma intermitente y el síntoma no se
  // parece a la causa.
  test.beforeEach(({}, testInfo) => { testInfo.setTimeout(120_000); });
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

  test('M26.U2 · facturar muestra la factura que se va a emitir, agrupada y con su JSON', async ({ adminPage }) => {
    // Facturar y emitir son UNA operación, así que el detalle de lo que se le manda a Xubio
    // tiene que estar en la pantalla donde se aprieta el botón. Antes vivía en una pantalla
    // aparte y era justo el trabajo separado que se vino a unificar.
    //
    // ⚠️ Este test NUNCA confirma: el admin tiene el comodín y emitiría facturas REALES. Solo
    // abre la vista previa, que no escribe nada.
    const page = adminPage;
    await page.goto('http://localhost:8100/abonos');
    await page.waitForLoadState('networkidle');

    // ⚠️ Se usa «Seleccionar todos» y no la primera fila: el listado trae activos e inactivos
    // mezclados, la casilla de un inactivo no hace nada (un abono pausado no se factura) y el
    // test terminaba abriendo el modal sin ninguna selección. Este control selecciona solo los
    // activos, que además es el caso real: facturar el mes entero.
    await expect(page.locator('tbody input[type="checkbox"]').first()).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Seleccionar todos').check();

    await page.getByRole('button', { name: /^Facturar$/ }).click();
    const modal = page.getByRole('dialog', { name: /Facturar abonos/i });
    await expect(modal).toBeVisible();

    // Un período futuro, para que el abono elegido no esté ya facturado: si lo estuviera, el
    // modal mostraría «no hay nada para facturar» y el test no probaría lo que vino a probar.
    // ⚠️ El mes se cambia DESPUÉS del año: cada cambio relanza la vista previa, y hacerlo al
    // revés deja una corriendo contra el período viejo.
    await modal.locator('#fact-anio').fill('2031');
    await modal.locator('#fact-mes').selectOption({ label: 'Noviembre' });

    // O arma la factura, o el portón explica por qué no. Las dos son respuestas correctas y
    // dependen de qué esté mapeado, que es estado del ambiente.
    const porton = modal.getByText('No se puede facturar todavía');
    const verJson = modal.getByRole('button', { name: /Ver el JSON exacto/i }).first();
    const sinXubio = modal.getByText(/Se factura sin emitir en Xubio/i);
    const nadaQueFacturar = modal.getByText(/No hay nada para facturar/i);
    await expect(porton.or(verJson).or(sinXubio).or(nadaQueFacturar).first()).toBeVisible({ timeout: 90_000 });
    test.skip(await nadaQueFacturar.isVisible(), 'El abono elegido ya está facturado este mes');

    if (await porton.isVisible()) {
      // Tiene que decir qué falta Y que facturar quedaría a medias: «no se puede» a secas no
      // alcanza para saber si hay que esperar o ir a arreglar algo.
      await expect(modal.getByText(/quedaría registrado acá y sin factura en Xubio/i)).toBeVisible();
      // Y el botón de facturar tiene que estar apagado: ésa es la decisión del negocio.
      await expect(modal.getByRole('button', { name: /^Facturar/ })).toBeDisabled();
      return;
    }
    test.skip(await sinXubio.isVisible(), 'Xubio no está configurado en este ambiente');

    await verJson.click();
    const json = modal.locator('pre').first();
    await expect(json).toBeVisible();

    // Los campos que más fácil se mandan mal, y que son justo los que nadie mira.
    const texto = await json.innerText();
    for (const campo of ['externalId', 'puntoVenta', 'condicionDePago', 'centroDeCosto', 'transaccionProductoItems']) {
      expect(texto).toContain(campo);
    }
    // Y los que NO: la provincia la pone Xubio desde el cliente, y el vendedor ni siquiera
    // existe en un comprobante real — mandarlo en null fue lo que rompió la primera emisión.
    for (const campo of ['provincia', 'vendedor']) {
      expect(texto, `el payload manda ${campo}, que lo resuelve Xubio`).not.toContain(`"${campo}"`);
    }
  });
});
