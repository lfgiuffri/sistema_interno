import { test, expect } from '../../fixtures/app.fixture';

/**
 * M31.U — La pantalla del conector de Claude RENDERIZA.
 *
 * Existe por un bug concreto: la sección leía la respuesta un nivel de más
 * (`data.accesos` en vez de `data.data.accesos`, porque axios entrega el cuerpo en `data` y
 * ese cuerpo es el envelope del sistema). `accesos` quedaba en `undefined`, el `.length` del
 * template tiraba, y el render moría **después del encabezado**: se veía el título y el resto
 * en blanco.
 *
 * Lo que lo hace valioso probar en un navegador es que NADA lo agarraba: `vue-tsc` quedaba
 * verde (la respuesta de axios no está tipada), `npm run build` también, la suite de API
 * también —el endpoint devolvía 200 y bien— y el error solo aparecía en la consola del
 * navegador, donde nadie mira. Llegó a producción así.
 *
 * Por eso lo que se afirma acá no es «no hay error» sino **que el contenido está**: un test
 * que solo mirara la consola pasaría con media pantalla en blanco.
 */
test.describe('M31.U: Conector de Claude (UI)', () => {
  test('M31.U1 - la sección muestra la URL y el bloque de accesos, sin reventar', async ({ adminPage }) => {
    const errores: string[] = [];
    adminPage.on('pageerror', (e) => errores.push(e.message));

    await adminPage.goto('/configuracion?section=conector');
    await adminPage.waitForLoadState('networkidle');

    const panel = adminPage.locator('main.settings-content');

    // El encabezado NO alcanza como prueba: con el bug puesto, esto pasaba igual. Lo que
    // muere es todo lo que viene DESPUÉS, que es lo que se verifica abajo.
    await expect(panel.getByRole('heading', { name: 'Conector de Claude' })).toBeVisible();

    // La URL que hay que pegar en Claude: es el único dato accionable de la pantalla.
    const url = panel.locator('input[readonly]');
    await expect(url).toBeVisible();
    expect(await url.inputValue()).toMatch(/\/api\/mcp$/);

    // El bloque de accesos renderiza aunque no haya ninguno: ese vacío es un estado legítimo
    // (nadie autorizó todavía) y es exactamente donde el `.length` sobre `undefined` rompía.
    await expect(panel.getByRole('heading', { name: 'Accesos autorizados' })).toBeVisible();
    await expect(panel.getByText(/no autorizaste ningún cliente|Autorizado el/)).toBeVisible();

    expect(errores, `la pantalla tiró errores: ${errores.join(' · ')}`).toHaveLength(0);
  });
});
