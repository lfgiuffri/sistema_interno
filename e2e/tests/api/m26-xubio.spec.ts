import { test, expect } from '../../fixtures/auth.fixture';
import { APP_ENDPOINTS } from '../../helpers/constants';
import { expectError, expectSuccess, expectSuccessData } from '../../helpers/response';

/**
 * M26 — Integración con Xubio (ERP).
 *
 * ⚠️ Estos tests NO tocan la API de Xubio. Es deliberado: Xubio **no tiene ambiente de
 * pruebas** —su documentación avisa que los cambios impactan la empresa real del token— y una
 * suite que depende de un tercero falla por motivos que no son el código. Se prueba todo lo
 * que se puede probar sin credenciales: autorización, validación y el estado desconectado.
 *
 * ⚠️⚠️ **Y desde la fase 3 hay una regla más dura: NINGÚN test puede llamar a
 * `POST /xubio/emitir` con un payload que pueda llegar a ser válido.** El fixture `adminApi`
 * tiene el comodín `*`, así que una llamada bien formada le emitiría facturas REALES a
 * clientes reales cada vez que alguien corre la suite, y eso no se arregla con un `afterEach`:
 * un comprobante no se borra, se corrige con una nota de crédito. Lo único permitido acá es
 * lo que el validator rechaza antes de llegar al service (422) y lo que la capability rechaza
 * antes de llegar al validator (403). El camino feliz se verificó aparte, con la API de Xubio
 * reemplazada por un stub local que intercepta las escrituras.
 */
test.describe('M26: Xubio (ERP)', () => {
  // Varios de estos tests pasan por endpoints que consultan la API de Xubio, y `/xubio/mapeo`
  // trae los OCHO catálogos en serie: medido, **15,7 s en frío** (0,2 s con el cache caliente).
  // Con el timeout por defecto de 30 s eso falla de forma intermitente al correr la suite
  // entera, y el síntoma —«Request context disposed»— no se parece en nada a la causa.
  test.beforeEach(({}, testInfo) => { testInfo.setTimeout(90_000); });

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

  test('M26.4 - el estado es coherente, haya credenciales o no', async ({ adminApi }) => {
    const data = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/estado`), 200);
    // Si hay credenciales cargadas depende del ambiente; lo invariante es que el estado sea
    // COHERENTE: sin credenciales no se puede estar conectado, y siempre dice contra qué API
    // pega y en qué modo está.
    expect(typeof data.credencialesCargadas).toBe('boolean');
    if (!data.credencialesCargadas) expect(data.conectado).toBe(false);
    // El modo tiene que decir que el módulo EMITE: desde la fase 3 escribe en el ERP real, y
    // una pantalla que dijera «solo lectura» es exactamente el dato tranquilizador equivocado.
    expect(data.modo).toContain('emisión');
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

  test('M26.7 - preparacion devuelve los conteos del mapeo pase lo que pase con Xubio', async ({ adminApi }) => {
    // Lo que más se mira —«¿cuánto falta mapear?»— no puede depender de que un tercero
    // responda. Solo las sugerencias por nombre necesitan la API de Xubio, y degradan solas.
    const data = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/preparacion`), 200);
    expect(Array.isArray(data.piezas)).toBeTruthy();

    // `listoParaEmitir` NO se fija a un valor: cuánto hay mapeado es estado del ambiente y
    // va a ir cambiando a medida que se mapee. Lo que sí tiene que valer siempre es que el
    // semáforo COINCIDA con las piezas bloqueantes — si dijera «listo» con algo faltando,
    // la pantalla invitaría a facturar algo que `exigirMapeoCompleto` después rechaza.
    const faltaAlgoBloqueante = data.piezas
      .filter((p: { nivel: string }) => p.nivel === 'bloqueante')
      .some((p: { faltan: number }) => p.faltan > 0);
    expect(data.listoParaEmitir).toBe(!faltaAlgoBloqueante);

    const cliente = data.piezas.find((p: { pieza: string }) => p.pieza === 'cliente');
    expect(cliente.total).toBeGreaterThan(0);
    expect(cliente).toHaveProperty('mapeados');
    expect(cliente).toHaveProperty('faltan');

    // El centro de costo sale del ÁREA, no del servicio: la nota lo dice en la pantalla.
    expect(data.piezas.find((p: { pieza: string }) => p.pieza === 'centroDeCosto').nota).toContain('ÁREA');

    // Las sugerencias dependen de Xubio, así que el test NO puede asumir si hay credenciales
    // cargadas o no: ese es estado del ambiente. Lo que sí se exige es que las dos ramas sean
    // coherentes — o vienen las sugerencias, o viene el motivo por el que no.
    if (data.sugerencias === null) {
      expect(data.avisoSugerencias).toBeTruthy();
    } else {
      expect(data.sugerencias.clientes).toHaveProperty('coincidenciaUnica');
      expect(data.avisoSugerencias).toBeUndefined();
    }
  });

  test('M26.8 - el mapeo se guarda en lote y se puede DESMAPEAR con null', async ({ adminApi }) => {
    const areas = await expectSuccessData(await adminApi.get(APP_ENDPOINTS.areas), 200);
    const area = areas[0];
    expect(area).toBeTruthy();

    // Mapear
    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/areas`, {
      data: { filas: [{ id: area.id, xubioCentroCostoId: 4242 }] },
    }), 200);
    let traida = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.areas}/${area.id}`), 200);
    expect(traida.xubioCentroCostoId).toBe(4242);

    // Desmapear con null: es una operación legítima (se apareó mal, o se borró en Xubio).
    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/areas`, {
      data: { filas: [{ id: area.id, xubioCentroCostoId: null }] },
    }), 200);
    traida = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.areas}/${area.id}`), 200);
    expect(traida.xubioCentroCostoId).toBeNull();
  });

  test('M26.9 - el tipo de mapeo es una lista cerrada y los campos están whitelisteados', async ({ adminApi }) => {
    // Sin la lista cerrada, el tipo de la URL elegiría qué MODELO se escribe.
    await expectError(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/usuarios`, {
      data: { filas: [{ id: 1 }] },
    }), 422);
    await expectError(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/areas`, { data: { filas: [] } }), 422);
  });

  test('M26.10 - escribir el mapeo exige `xubio:config`, leerlo `xubio:read`', async ({ authedApi }) => {
    const leer = await expectError(await authedApi.get(`${APP_ENDPOINTS.xubio}/mapeo`), 403);
    expect(leer.message).toContain('xubio:read');
    const escribir = await expectError(await authedApi.put(`${APP_ENDPOINTS.xubio}/mapeo/areas`, {
      data: { filas: [{ id: 1, xubioCentroCostoId: 1 }] },
    }), 403);
    expect(escribir.message).toContain('xubio:config');
  });

  test('M26.12 - EL PORTÓN: si falta mapear algo bloqueante, no se puede emitir', async ({ adminApi }) => {
    // La regla del negocio: un comprobante con un dato mal no se corrige editándolo, hay que
    // hacer una nota de crédito y para entonces el número ya salió. Entre no facturar hoy y
    // facturar mal, no facturar gana.
    // Se busca al revés: desde un abono ACTIVO hacia su servicio y su área. Elegir «la primera
    // área» fallaba — las áreas sin servicios existen, y el test se salteaba justo el portón.
    const [areas, servicios, abonos] = await Promise.all([
      expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.areas}?limit=50`), 200),
      expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.servicios}?limit=50`), 200),
      expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.abonos}?activo=true`), 200),
    ]);
    const porId = new Map(servicios.map((sv: { id: number }) => [sv.id, sv]));
    const abono = abonos.find((a: { servicioId: number }) => (porId.get(a.servicioId) as { areaId?: number })?.areaId);
    test.skip(!abono, 'hace falta un abono activo cuyo servicio tenga área');
    const areaId = (porId.get(abono.servicioId) as { areaId: number }).areaId;
    const area = areas.find((a: { id: number }) => a.id === areaId);
    const original = area.xubioCentroCostoId ?? null;

    try {
      // Sin centro de costo → el portón se cierra y DICE cuál falta.
      await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/areas`, {
        data: { filas: [{ id: area.id, xubioCentroCostoId: null }] },
      }), 200);
      const cerrado = await expectSuccessData(await adminApi.post(`${APP_ENDPOINTS.xubio}/validar-emision`, {
        data: { abonoIds: [abono.id] },
      }), 200);
      expect(cerrado.puedeEmitir).toBe(false);
      expect(cerrado.motivo).toContain('centroDeCosto');
      // Nombrado, no contado: «faltan 3» obliga a ir a buscar cuáles.
      expect(cerrado.bloqueantes.find((b: { pieza: string }) => b.pieza === 'centroDeCosto').faltantes)
        .toContain(area.nombre);

      // Con el centro de costo puesto, esa pieza deja de bloquear.
      await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/areas`, {
        data: { filas: [{ id: area.id, xubioCentroCostoId: 999001 }] },
      }), 200);
      const abierto = await expectSuccessData(await adminApi.post(`${APP_ENDPOINTS.xubio}/validar-emision`, {
        data: { abonoIds: [abono.id] },
      }), 200);
      expect((abierto.motivo ?? '')).not.toContain('centroDeCosto');
    } finally {
      await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/areas`, {
        data: { filas: [{ id: area.id, xubioCentroCostoId: original }] },
      });
    }
  });

  test('M26.13 - el portón se ACOTA al lote: no exige mapear lo que no se factura', async ({ adminApi }) => {
    // Exigir los 56 clientes para facturarle a 10 sería un portón que nunca se abre.
    const todo = await expectSuccessData(await adminApi.post(`${APP_ENDPOINTS.xubio}/validar-emision`, { data: {} }), 200);
    expect(todo.alcance).toContain('todos');

    const uno = await expectSuccessData(await adminApi.post(`${APP_ENDPOINTS.xubio}/validar-emision`, {
      data: { abonoIds: [999999] },
    }), 200);
    expect(uno.alcance).toContain('1 abono');
    // Un lote vacío de verdad no tiene nada que mapear: el portón abre.
    expect(uno.puedeEmitir).toBe(true);
  });

  test('M26.14 - las ADVERTENCIAS no bloquean: el swagger de Xubio no es confiable', async ({ adminApi }) => {
    // `listaDePrecio`, `vendedor` y `deposito` están marcados `required` en el swagger, pero
    // la empresa factura hoy desde Xubio SIN ningún vendedor cargado. Hasta que una factura de
    // prueba lo resuelva, avisan pero no cierran el portón.
    const data = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/preparacion`), 200);
    const niveles = Object.fromEntries(data.piezas.map((p: { pieza: string; nivel: string }) => [p.pieza, p.nivel]));
    expect(niveles.cliente).toBe('bloqueante');
    expect(niveles.productoBase).toBe('bloqueante');
    expect(niveles.centroDeCosto).toBe('bloqueante');
    expect(niveles.puntoVenta).toBe('bloqueante');
    expect(niveles.condicionDePago).toBe('bloqueante');
    expect(niveles.vendedor).toBe('advertencia');
    expect(niveles.listaDePrecio).toBe('advertencia');
    expect(niveles.deposito).toBe('advertencia');

    // Si lo único que falta son advertencias, se puede emitir.
    const soloAdvertencias = data.bloqueantes.length === 0;
    expect(data.puedeEmitir).toBe(soloAdvertencias);
  });

  test('M26.11 - la configuración global acepta null y valida los ids', async ({ adminApi }) => {
    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.xubio}/config`, { data: { vendedorId: 7 } }), 200);
    let cfg = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/config`), 200);
    expect(cfg.vendedorId).toBe(7);

    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.xubio}/config`, { data: { vendedorId: null } }), 200);
    cfg = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/config`), 200);
    expect(cfg.vendedorId).toBeNull();

    await expectError(await adminApi.put(`${APP_ENDPOINTS.xubio}/config`, { data: { vendedorId: 0 } }), 422);
  });

  test('M26.15 - la pantalla de mapeo NO depende de Xubio: sin `profundo` no se resuelve el producto', async ({ adminApi }) => {
    // El producto de cada línea no es un mapeo: se deduce del servicio + el monto en USD del
    // abono, y eso exige el catálogo de Xubio. Resolverlo siempre haría que «¿cuánto me falta
    // mapear?» —lo que más se mira— dejara de contestarse con Xubio caído.
    const data = await expectSuccessData(await adminApi.post(`${APP_ENDPOINTS.xubio}/validar-emision`, { data: {} }), 200);
    const piezas = data.piezas.map((p: { pieza: string }) => p.pieza);
    expect(piezas).toContain('productoBase');
    expect(piezas).not.toContain('productoLinea');

    // Y `productoBase` dice que es la RAÍZ del nombre, no el producto final: sin esa nota,
    // «producto: 3/3 OK» se lee como que no falta nada y es justo lo que engañaba antes.
    const base = data.piezas.find((p: { pieza: string }) => p.pieza === 'productoBase');
    expect(base.nota).toContain('RAÍZ');
  });

  test('M26.16 - `profundo` se valida como booleano', async ({ adminApi }) => {
    await expectError(await adminApi.post(`${APP_ENDPOINTS.xubio}/validar-emision`, { data: { profundo: 'quizas' } }), 422);
  });

  test('M26.17 - un abono puede fijar su producto de Xubio a mano', async ({ adminApi }) => {
    // El override es el escape de la convención: un monto sin producto creado, una variante
    // «SIN IVA». Se verifica que el campo exista y viaje, no que la resolución acierte — eso
    // depende del catálogo de Xubio y esta suite no toca su API a propósito.
    const abonos = await expectSuccessData(await adminApi.get(APP_ENDPOINTS.abonos), 200);
    const abono = abonos[0];
    test.skip(!abono, 'No hay abonos cargados');

    const antes = abono.xubioProductoId ?? null;
    expect(abono).toHaveProperty('xubioProductoId');

    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}`, {
      data: { ...abono, xubioProductoId: 987654 }
    }), 200);
    const despues = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}`), 200);
    expect(despues.xubioProductoId).toBe(987654);

    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}`, {
      data: { ...abono, xubioProductoId: antes }
    }), 200);
  });

  test('M26.18 - el IVA es de la FORMA y decide qué producto de Xubio va en la línea', async ({ adminApi }) => {
    // Regla del negocio: si el punto de venta no es WEBSERVICES, va el producto «SIN IVA»,
    // que en Xubio es un producto DISTINTO. Vive en la forma y no se deduce comparando el
    // nombre del punto de venta: ese nombre vive en Xubio y si alguien lo renombra, todas las
    // facturas se darían vuelta en silencio.
    const mapeo = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/mapeo`), 200);
    const forma = mapeo.nuestro.formas[0];
    test.skip(!forma, 'No hay formas de facturación cargadas');
    expect(forma).toHaveProperty('facturaConIva');

    const original = !!forma.facturaConIva;
    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/formas`, {
      data: { filas: [{ id: forma.id, facturaConIva: !original }] }
    }), 200);

    const despues = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/mapeo`), 200);
    const guardada = despues.nuestro.formas.find((f: { id: number }) => f.id === forma.id);
    // ⚠️ `!!`: MariaDB devuelve el TINYINT(1) como 0/1, no como booleano. Comparar contra
    // `true` con `===` fue exactamente el bug que hacía que el sufijo «SIN IVA» no se
    // aplicara nunca, sin ningún error a la vista.
    expect(!!guardada.facturaConIva).toBe(!original);

    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/formas`, {
      data: { filas: [{ id: forma.id, facturaConIva: original }] }
    }), 200);
  });

  test('M26.19 - `facturaConIva` NO se puede vaciar: una forma lleva IVA o no lo lleva', async ({ adminApi }) => {
    const mapeo = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/mapeo`), 200);
    const forma = mapeo.nuestro.formas[0];
    test.skip(!forma, 'No hay formas de facturación cargadas');

    // A diferencia de los ids de Xubio, que sí se vacían con null para desmapear, un null acá
    // daría un tercer estado («no sé») que al emitir habría que resolver adivinando.
    await expectError(await adminApi.put(`${APP_ENDPOINTS.xubio}/mapeo/formas`, {
      data: { filas: [{ id: forma.id, facturaConIva: null }] }
    }), 422);
  });

  test('M26.20 - la provincia NO es configuración global: sale del cliente', async ({ adminApi }) => {
    // Un cliente de Rosario factura «Santa Fe» y uno de CABA factura «Ciudad Autónoma de
    // Buenos Aires». Y no se guarda acá: el clienteBean de Xubio ya la trae, igual que el CUIT.
    const prep = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/preparacion`), 200);
    expect(prep.piezas.map((p: { pieza: string }) => p.pieza)).not.toContain('provincia');

    const cfg = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/config`), 200);
    expect(cfg).not.toHaveProperty('provinciaId');
  });

  test('M26.21 - la vista previa arma el comprobante y NO emite nada', async ({ adminApi }) => {
    const abonos = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.abonos}?activo=true`), 200);
    const abono = abonos.find((a: { formaFacturacionId: number | null }) => a.formaFacturacionId != null);
    test.skip(!abono, 'No hay abonos activos con forma de facturación');

    const res = await adminApi.post(`${APP_ENDPOINTS.xubio}/preview-emision`, {
      data: { abonoIds: [abono.id], anio: 2026, mes: 12 }
    });

    // Dos respuestas válidas y el test acepta las dos: o arma, o el portón explica por qué no.
    // Cuál sea depende de qué esté mapeado, que es estado del ambiente.
    if (res.status() === 409) {
      const body = await res.json();
      expect(body.message).toContain('No se puede facturar');
      return;
    }

    const data = await expectSuccessData(res, 200);
    expect(data.comprobantes).toHaveLength(1);
    const c = data.comprobantes[0];

    // Un comprobante por cliente + forma, una línea por ABONO.
    expect(c.lineas).toHaveLength(1);
    expect(c.lineas[0].abonoId).toBe(abono.id);

    // Los campos que más fácil se mandan mal porque nadie los mira.
    expect(c.payload.externalId).toBe(`SI-202612-C${abono.clienteId}-F${abono.formaFacturacionId}`);
    expect(c.payload.tipo).toBe(1);
    expect(c.payload.cotizacion).toBe(1);
    expect(c.payload.puntoVenta).not.toBeNull();

    // ⚠️ **La plata que va en la línea es SOLO el precio.** Importe, IVA y total los calcula
    // Xubio; mandárselos es pelearle el cálculo al que después emite el CAE, y si no coinciden
    // gana el suyo igual. Nuestros números siguen a la vista en `lineas` y la emisión los
    // COMPARA contra lo que Xubio devuelve, que es lo que avisa si el producto se dedujo mal.
    const linea = c.payload.transaccionProductoItems[0];
    expect(linea.precio).toBeGreaterThan(0);
    for (const calculado of ['iva', 'importe', 'total', 'montoExento']) {
      expect(linea, `la línea manda ${calculado}, que lo calcula Xubio`).not.toHaveProperty(calculado);
    }

    // El número de comprobante tampoco se manda cuando el punto de venta numera solo.
    if (c.path === '/facturar') expect(c.payload).not.toHaveProperty('numeroDocumento');

    // Con qué endpoint se crea depende del MODO DE NUMERACIÓN del punto de venta, y es lo que
    // hizo fallar la primera emisión real: `/comprobanteVentaBean` solo acepta los de
    // numeración editable-sugerido.
    expect(['/facturar', '/comprobanteVentaBean']).toContain(c.path);

    // El total cierra: neto + IVA, y el IVA sale de la tasa del producto (0 si es exento).
    const l = c.lineas[0];
    expect(l.total).toBeCloseTo(l.precio + l.iva, 2);
    expect(l.iva).toBeCloseTo(l.precio * l.porcentajeIva / 100, 2);
    expect(c.totales.total).toBeCloseTo(c.totales.gravado + c.totales.impuestos, 2);

    // La cotización usada viaja: un monto convertido sin decir a qué cambio no se verifica.
    expect(typeof data.cotizacion).toBe('number');
  });

  test('M26.22 - la vista previa EXIGE los abonos: no arma «todo lo activo» sola', async ({ adminApi }) => {
    // Sin esto, un lote vacío armaría los comprobantes de la empresa entera, que es
    // exactamente el descuido que termina en una emisión masiva por accidente.
    await expectError(await adminApi.post(`${APP_ENDPOINTS.xubio}/preview-emision`, { data: { anio: 2026, mes: 12 } }), 422);
    await expectError(await adminApi.post(`${APP_ENDPOINTS.xubio}/preview-emision`, { data: { abonoIds: [], anio: 2026, mes: 12 } }), 422);
    await expectError(await adminApi.post(`${APP_ENDPOINTS.xubio}/preview-emision`, { data: { abonoIds: [1], mes: 12 } }), 422);
  });

  test('M26.23 - emitir es una capability APARTE de leer y de configurar', async ({ authedApi }) => {
    // Crear comprobantes fiscales en el ERP real no es lo mismo que preparar el mapeo ni que
    // cargar credenciales: es irreversible. Mismo criterio que separa `servidores:deploy-config`
    // de `servidores:deploy-ejecutar`. Al desplegar solo la tiene el rol Administrador por el
    // comodín `*`; se reparte a mano desde Roles.
    const res = await authedApi.post(`${APP_ENDPOINTS.xubio}/emitir`, {
      data: { abonoIds: [1], anio: 2026, mes: 12 },
    });
    const body = await expectError(res, 403);
    expect(body.message).toContain('xubio:emitir');
  });

  test('M26.24 - resolver una emisión trabada también pide `xubio:emitir`', async ({ authedApi }) => {
    // Declarar que un comprobante existe (o que no) decide el desenlace de un acto fiscal y
    // libera —o no— el externalId que protege del duplicado. Eso es emitir, no leer.
    const res = await authedApi.patch(`${APP_ENDPOINTS.xubio}/emisiones/1/resolver`, {
      data: { estado: 'error', nota: 'no está en Xubio' },
    });
    const body = await expectError(res, 403);
    expect(body.message).toContain('xubio:emitir');
  });

  test('M26.25 - emitir EXIGE el lote y el período: nunca factura «todo lo activo»', async ({ adminApi }) => {
    // ⚠️ Los cuatro casos son inválidos a propósito: el validator corta antes del service, así
    // que ninguno llega a Xubio. Un lote vacío que se interpretara como «todos» sería la forma
    // más cara de equivocarse que tiene este sistema.
    const ruta = `${APP_ENDPOINTS.xubio}/emitir`;
    await expectError(await adminApi.post(ruta, { data: {} }), 422);
    await expectError(await adminApi.post(ruta, { data: { anio: 2026, mes: 12 } }), 422);
    await expectError(await adminApi.post(ruta, { data: { abonoIds: [], anio: 2026, mes: 12 } }), 422);
    await expectError(await adminApi.post(ruta, { data: { abonoIds: [1], anio: 2026 } }), 422);
  });

  test('M26.26 - el historial de emisiones separa las que quedaron en duda', async ({ adminApi }) => {
    const data = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/emisiones`), 200);
    expect(Array.isArray(data.rows)).toBe(true);
    // `pendientes` son las trabadas en `enviando`: las que piden que una persona mire Xubio.
    // Van contadas aparte porque en un listado largo se pierden entre las que salieron bien.
    expect(typeof data.pendientes).toBe('number');

    // El listado NO trae los JSON completos: son dos por fila y en un año serían megabytes
    // que nadie mira. Están en el detalle.
    for (const r of data.rows) {
      expect(r).not.toHaveProperty('payload');
      expect(r).not.toHaveProperty('respuesta');
      expect(['enviando', 'emitido', 'error']).toContain(r.estado);
    }

    // Filtros: lista cerrada de estados.
    await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.xubio}/emisiones?estado=emitido`), 200);
    await expectError(await adminApi.get(`${APP_ENDPOINTS.xubio}/emisiones?estado=inventado`), 422);
  });

  test('M26.27 - resolver a mano exige decir QUÉ pasó y en qué te basaste', async ({ adminApi }) => {
    // La nota es obligatoria porque esto marca un acto fiscal como ocurrido (o como no
    // ocurrido) sin que el sistema lo haya verificado: dentro de seis meses, «¿por qué dice
    // emitido si no hay respuesta de Xubio?» tiene que tener una respuesta escrita.
    const ruta = `${APP_ENDPOINTS.xubio}/emisiones/1/resolver`;
    await expectError(await adminApi.patch(ruta, { data: {} }), 422);
    await expectError(await adminApi.patch(ruta, { data: { estado: 'emitido' } }), 422);
    await expectError(await adminApi.patch(ruta, { data: { estado: 'emitido', nota: 'ok' } }), 422);
    // `enviando` no es un desenlace: resolver es justamente salir de ese estado.
    await expectError(await adminApi.patch(ruta, { data: { estado: 'enviando', nota: 'sigue igual' } }), 422);
  });

  test('M26.28 - una emisión que no existe da 404, no 500', async ({ adminApi }) => {
    await expectError(await adminApi.get(`${APP_ENDPOINTS.xubio}/emisiones/99999999`), 404);
    await expectError(await adminApi.patch(`${APP_ENDPOINTS.xubio}/emisiones/99999999/resolver`, {
      data: { estado: 'error', nota: 'lo busqué en Xubio y no está' },
    }), 404);
  });

  test('M26.29 - un id de Xubio puede ser NEGATIVO: el único depósito de la empresa es el -2', async ({ adminApi }) => {
    // Xubio usa ids negativos para sus registros de sistema. No es un caso de borde: el
    // «Depósito Universal» es el -2 y es el ÚNICO depósito que tiene la empresa, así que con
    // un mínimo en 1 el único valor válido del campo era inválido y la configuración no se
    // podía guardar. Lo mismo pasa con la moneda «Pesos Argentinos», que también es -2.
    const previo = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.xubio}/config`), 200);

    const guardado = await expectSuccessData(await adminApi.put(`${APP_ENDPOINTS.xubio}/config`, {
      data: { depositoId: -2 },
    }), 200);
    expect(guardado.depositoId).toBe(-2);

    // El 0 SÍ se rechaza, y no por capricho: es el valor que queda cuando no se pudo resolver
    // la clave de id de una fila de Xubio (cada recurso usa una distinta). Un 0 no es un id,
    // es un parseo fallido.
    await expectError(await adminApi.put(`${APP_ENDPOINTS.xubio}/config`, { data: { depositoId: 0 } }), 422);

    // Y vaciarlo con null sigue andando: desmapear es legítimo.
    const vaciado = await expectSuccessData(await adminApi.put(`${APP_ENDPOINTS.xubio}/config`, {
      data: { depositoId: null },
    }), 200);
    expect(vaciado.depositoId).toBeNull();

    await adminApi.put(`${APP_ENDPOINTS.xubio}/config`, { data: { depositoId: previo.depositoId ?? null } });
  });

  test('M26.30 - el payload NO lleva claves en null: mandar un hueco no es lo mismo que no mandar nada', async ({ adminApi }) => {
    // Un comprobante REAL de Xubio —mirado en el DETALLE, no en el listado, que es una
    // proyección y esconde la mitad de los campos— no trae la clave `vendedor` en absoluto. Y
    // el único recurso de su API que responde 401 es justamente `/vendedorBean`. Con
    // `"vendedor": null` presente, el POST del comprobante devolvía 401 sin crear nada.
    const abonos = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.abonos}?activo=true`), 200);
    const abono = abonos.find((a: { formaFacturacionId: number | null }) => a.formaFacturacionId != null);
    test.skip(!abono, 'No hay abonos activos con forma de facturación');

    const res = await adminApi.post(`${APP_ENDPOINTS.xubio}/preview-emision`, {
      data: { abonoIds: [abono.id], anio: 2026, mes: 12 },
    });
    test.skip(res.status() === 409, 'El portón está cerrado en este ambiente');

    const data = await expectSuccessData(res, 200);
    const { payload } = data.comprobantes[0];
    for (const [k, v] of Object.entries(payload)) {
      expect(v, `la clave ${k} viaja en null`).not.toBeNull();
    }
    for (const linea of payload.transaccionProductoItems as Record<string, unknown>[]) {
      for (const [k, v] of Object.entries(linea)) {
        expect(v, `la clave ${k} de la línea viaja en null`).not.toBeNull();
      }
    }
  });

  test('M26.31 - el punto de venta decide CON QUÉ ENDPOINT se crea la factura', async ({ adminApi }) => {
    // Lo dijo Xubio al rechazar la primera emisión real: «Este recurso sólo admite la creación
    // de facturas con punto de venta editable-sugerido». Su guía lo confirma — numeración
    // automática → POST /facturar (el número lo pone Xubio) · manual → POST
    // /comprobanteVentaBean (el número lo manda quien llama). Mandar todo por el segundo
    // fallaba JUSTO en el punto de venta electrónico, que es el que emite las facturas con CAE.
    const data = await expectSuccessData(await adminApi.post(`${APP_ENDPOINTS.xubio}/validar-emision`, {
      data: { profundo: true },
    }), 200);

    const pieza = data.piezas.find((p: { pieza: string }) => p.pieza === 'puntoVentaEmitible');
    expect(pieza, 'falta la pieza que valida el modo de numeración').toBeDefined();
    // Es BLOQUEANTE: es la diferencia entre que la factura salga y que no salga.
    expect(pieza.nivel).toBe('bloqueante');

    // ⚠️ Un punto de venta de numeración MANUAL no bloquea: su endpoint es otro, nada más.
    // Lo único que bloquea es un modo que no se reconoce, porque ahí no se sabe por dónde
    // mandarla — y elegir uno por descarte fue el fallo que originó todo esto.
    if (!pieza.listo) {
      expect(data.puedeEmitir).toBe(false);
      // NO manda a «completar el mapeo»: el punto de venta ESTÁ mapeado y el problema es cómo
      // está configurado en Xubio. Mandar a mapear algo ya mapeado hace perder una tarde.
      expect(data.motivo).not.toContain('falta mapear puntoVentaEmitible');
      expect(pieza.faltantes.join(' ')).toMatch(/numeración|numera/i);
    }
  });

  test('M26.33 - el número lo manda el sistema SOLO donde Xubio no lo pone', async ({ adminApi }) => {
    // `POST /facturar` numera solo; `POST /comprobanteVentaBean` responde «Falta indicar el
    // número de comprobante». Y el modo de numeración de un punto de venta YA USADO no se
    // puede cambiar en Xubio, así que para esos tres no hay forma de delegarlo.
    //
    // Se prueba con UN abono de CADA forma a propósito: el riesgo vive justo en la que no es
    // la habitual, y las cuatro formas de esta empresa se reparten entre los dos endpoints.
    const abonos = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.abonos}?activo=true`), 200);
    const porForma = new Map<number, number>();
    for (const a of abonos) if (a.formaFacturacionId) porForma.set(a.formaFacturacionId, a.id);
    test.skip(porForma.size === 0, 'No hay abonos activos con forma de facturación');

    const res = await adminApi.post(`${APP_ENDPOINTS.xubio}/preview-emision`, {
      data: { abonoIds: [...porForma.values()], anio: 2026, mes: 12 },
    });
    test.skip(res.status() === 409, 'El portón está cerrado en este ambiente');

    const data = await expectSuccessData(res, 200);
    expect(data.comprobantes.length).toBeGreaterThan(0);
    for (const c of data.comprobantes) {
      expect(['/facturar', '/comprobanteVentaBean']).toContain(c.path);

      if (c.path === '/facturar') {
        // Mandarlo acá sería pisarle la numeración fiscal a Xubio.
        expect(c.payload.numeroDocumento ?? null, `${c.formaNombre} le manda el número a /facturar`).toBeNull();
        continue;
      }

      // Y acá, al revés: sin número el alta se rechaza. Si no se pudo deducir, el comprobante
      // queda marcado y la emisión lo saltea — nunca se inventa uno.
      if (c.numeroFalta) { expect(c.numeroDocumento).toBeNull(); continue; }
      expect(c.numeroDocumento, `${c.formaNombre} va sin número`).toMatch(/^[A-Z]+-\d{5}-\d{8}$/);
      expect(c.payload.numeroDocumento).toBe(c.numeroDocumento);
      // De dónde salió la letra tiene que estar dicho: «A» a secas no se puede auditar.
      expect(c.numeroOrigen).toBeTruthy();
    }
  });

  test('M26.34 - dentro de un lote, cada serie se numera consecutiva y sin repetir', async ({ adminApi }) => {
    // Dos comprobantes del mismo lote que caen en la misma serie no pueden llevar el mismo
    // número. Es el bug que un asignador sin estado produciría, y en una numeración fiscal no
    // se arregla con un UPDATE.
    const abonos = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.abonos}?activo=true`), 200);
    const ids = abonos.map((a: { id: number }) => a.id);
    test.skip(ids.length < 2, 'Hacen falta al menos 2 abonos activos');

    const res = await adminApi.post(`${APP_ENDPOINTS.xubio}/preview-emision`, {
      data: { abonoIds: ids, anio: 2026, mes: 12 },
    });
    test.skip(res.status() === 409, 'El portón está cerrado en este ambiente');

    const data = await expectSuccessData(res, 200);
    const numeros = data.comprobantes
      .map((c: { numeroDocumento: string | null }) => c.numeroDocumento)
      .filter(Boolean) as string[];
    test.skip(numeros.length < 2, 'Este ambiente no tiene puntos de venta de numeración manual');

    // Ninguno repetido, en ninguna serie.
    expect(new Set(numeros).size).toBe(numeros.length);

    // Y dentro de cada serie, consecutivos: un salto sería un número de talonario quemado.
    const porSerie = new Map<string, number[]>();
    for (const n of numeros) {
      const [letra, pv, correlativo] = n.split('-');
      const serie = `${letra}-${pv}`;
      porSerie.set(serie, [...(porSerie.get(serie) ?? []), Number(correlativo)]);
    }
    for (const [serie, nums] of porSerie) {
      const ordenados = [...nums].sort((a, b) => a - b);
      const esperados = Array.from({ length: nums.length }, (_, i) => ordenados[0] + i);
      expect(ordenados, `la serie ${serie} tiene saltos`).toEqual(esperados);
    }
  });

  test('M26.32 - un punto de venta no electrónico avisa que la factura queda SIN CAE', async ({ adminApi }) => {
    // Lo que crea el endpoint de alta «impacta en la contabilidad pero todavía no tiene
    // validez fiscal» (palabras de Xubio): el CAE es un segundo llamado. Si el punto de venta
    // no factura electrónicamente con Xubio, ese CAE no se puede pedir — y eso tiene que estar
    // a la vista ANTES de emitir, no descubrirse después.
    const abonos = await expectSuccessData(await adminApi.get(`${APP_ENDPOINTS.abonos}?activo=true`), 200);
    const abono = abonos.find((a: { formaFacturacionId: number | null }) => a.formaFacturacionId != null);
    test.skip(!abono, 'No hay abonos activos con forma de facturación');

    const res = await adminApi.post(`${APP_ENDPOINTS.xubio}/preview-emision`, {
      data: { abonoIds: [abono.id], anio: 2026, mes: 12 },
    });
    test.skip(res.status() === 409, 'El portón está cerrado en este ambiente');

    const data = await expectSuccessData(res, 200);
    const c = data.comprobantes[0];
    expect(typeof c.pideCae).toBe('boolean');
    expect(c.puntoVentaNombre).toBeTruthy();
  });
});
