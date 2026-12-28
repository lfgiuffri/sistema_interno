import { test, expect } from '../../fixtures/auth.fixture';
import { API_BASE, APP_ENDPOINTS, makeNombre } from '../../helpers/constants';
import { expectSuccess, expectError } from '../../helpers/response';
import { hardDeleteByPath } from '../../helpers/hardCleanup';

/**
 * M11 — Abonos: ABM, actualización de precios (preview/aplicar idempotente),
 * facturación mensual con montos congelados y anulación auditada.
 */
test.describe('M11: Abonos', () => {
  const cleanup: string[] = [];
  let clienteId = 0;
  let servicioId = 0;

  /** UUID simple para operationIds de prueba. */
  const opId = () => `e2e-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;

  test.beforeAll(async ({ adminApi }) => {
    const cliente = await adminApi.post(APP_ENDPOINTS.clientes, { data: makeNombre('Cliente Abonos') });
    clienteId = (await cliente.json()).data.id;
    cleanup.push(`clientes/${clienteId}`);
    const servicio = await adminApi.post(APP_ENDPOINTS.servicios, { data: makeNombre('Servicio Abonos') });
    servicioId = (await servicio.json()).data.id;
    cleanup.push(`servicios/${servicioId}`);
  });

  test.afterAll(async () => {
    for (const path of cleanup.reverse()) await hardDeleteByPath(path);
  });

  /** Alta de un abono ACTIVO de prueba. */
  async function createAbono(adminApi: import('@playwright/test').APIRequestContext, extra: Record<string, unknown> = {}) {
    const res = await adminApi.post(APP_ENDPOINTS.abonos, {
      data: {
        clienteId, servicioId, moneda: 'ARS', precio: 10000,
        fechaInicio: '2025-01-01', periodoMeses: 6, activo: true, ...extra,
      },
    });
    const body = await expectSuccess(res, 201);
    cleanup.push(`abonos/${body.data.id}`);
    return body.data;
  }

  test('M11.1 - crear abono → 201 con cliente/servicio y días calculados', async ({ adminApi }) => {
    const abono = await createAbono(adminApi);
    expect(abono.cliente).toBeTruthy();
    expect(abono.servicio).toBeTruthy();
    expect(abono).toHaveProperty('diasParaActualizar');
  });

  test('M11.2 - un abono nace INACTIVO por defecto', async ({ adminApi }) => {
    const res = await adminApi.post(APP_ENDPOINTS.abonos, {
      data: { clienteId, servicioId, moneda: 'USD', precio: 100, fechaInicio: '2026-01-01', periodoMeses: 12 },
    });
    const body = await expectSuccess(res, 201);
    cleanup.push(`abonos/${body.data.id}`);
    expect(body.data.activo).toBe(false);
  });

  test('M11.3 - cliente inexistente → 400', async ({ adminApi }) => {
    const res = await adminApi.post(APP_ENDPOINTS.abonos, {
      data: { clienteId: 99999999, servicioId, moneda: 'ARS', precio: 1, fechaInicio: '2026-01-01', periodoMeses: 12 },
    });
    const body = await expectError(res, 400);
    expect(body.message).toContain('cliente');
  });

  test('M11.4 - actualización ARS por %: redondeo al múltiplo configurado + historial', async ({ adminApi }) => {
    const abono = await createAbono(adminApi, { precio: 10150 });
    // 10150 * 1.10 = 11165 → redondeado a centena: 11200.
    const preview = await adminApi.post(`${APP_ENDPOINTS.abonos}/actualizar/preview`, {
      data: { ids: [abono.id], porcentaje: '10' },
    });
    const pBody = await expectSuccess(preview, 200);
    expect(Number(pBody.data.rows[0].precioNuevo)).toBe(11200);

    const apply = await adminApi.post(`${APP_ENDPOINTS.abonos}/actualizar`, {
      data: { ids: [abono.id], porcentaje: '10', operationId: opId() },
    });
    await expectSuccess(apply, 200);

    const hist = await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}/actualizaciones`);
    const hBody = await expectSuccess(hist, 200);
    expect(hBody.data).toHaveLength(1);
    expect(hBody.data[0].tipo).toBe('porcentaje');
    // La fecha de actualización queda en el día 1 del mes corriente (regla del legado).
    expect(hBody.data[0].fecha.endsWith('-01')).toBeTruthy();
  });

  test('M11.5 - idempotencia: re-aplicar el mismo operationId NO duplica el aumento', async ({ adminApi }) => {
    const abono = await createAbono(adminApi, { precio: 10000 });
    const operation = opId();
    const payload = { ids: [abono.id], porcentaje: '20', operationId: operation };

    await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.abonos}/actualizar`, { data: payload }), 200);
    const second = await adminApi.post(`${APP_ENDPOINTS.abonos}/actualizar`, { data: payload });
    const sBody = await expectSuccess(second, 200);
    expect(sBody.data.idempotente).toBe(true);

    const after = await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}`);
    expect(Number((await after.json()).data.precio)).toBe(12000); // una sola vez, no compuesto
  });

  test('M11.6 - actualización USD: el precio en dólares se mantiene y se registra la cotización', async ({ adminApi }) => {
    const abono = await createAbono(adminApi, { moneda: 'USD', precio: 300 });
    const apply = await adminApi.post(`${APP_ENDPOINTS.abonos}/actualizar`, {
      data: { ids: [abono.id], cotizacion: '1200', operationId: opId() },
    });
    const body = await expectSuccess(apply, 200);
    expect(Number(body.data.rows[0].precioNuevo)).toBe(300);
    expect(Number(body.data.rows[0].cotizacion)).toBe(1200);
    expect(Number(body.data.rows[0].precioPesos)).toBe(360000);
  });

  test('M11.7 - un abono inactivo NO se actualiza (se descarta del lote)', async ({ adminApi }) => {
    const inactivo = await createAbono(adminApi, { activo: false });
    const res = await adminApi.post(`${APP_ENDPOINTS.abonos}/actualizar/preview`, {
      data: { ids: [inactivo.id], porcentaje: '10' },
    });
    const body = await expectError(res, 400);
    expect(body.message).toContain('activos');
  });

  test('M11.8 - facturar congela el monto; re-facturar el período omite; anular permite re-facturar', async ({ adminApi }) => {
    const abono = await createAbono(adminApi, { precio: 5000 });
    const periodo = { anio: 2026, mes: 1 };

    // 1. Facturar.
    const first = await adminApi.post(`${APP_ENDPOINTS.abonos}/facturar`, {
      data: { ids: [abono.id], ...periodo, operationId: opId(), emitirEnXubio: false },
    });
    const fBody = await expectSuccess(first, 200);
    expect(fBody.data.facturados).toBe(1);
    expect(Number(fBody.data.total)).toBe(5000);

    // 2. Re-facturar el mismo período → 0 facturados, 1 omitido.
    const second = await adminApi.post(`${APP_ENDPOINTS.abonos}/facturar`, {
      data: { ids: [abono.id], ...periodo, operationId: opId(), emitirEnXubio: false },
    });
    const sBody = await expectSuccess(second, 200);
    expect(sBody.data.facturados).toBe(0);
    expect(sBody.data.omitidos).toBe(1);

    // 3. Anular (auditada, con motivo obligatorio) y re-facturar.
    const list = await adminApi.get(`${APP_ENDPOINTS.facturaciones}?anio=2026&mes=1&abonoId=${abono.id}`);
    const factId = (await list.json()).data.rows[0].id;

    const sinMotivo = await adminApi.post(`${APP_ENDPOINTS.facturaciones}/${factId}/anular`, { data: {} });
    await expectError(sinMotivo, 422);

    const anular = await adminApi.post(`${APP_ENDPOINTS.facturaciones}/${factId}/anular`, {
      data: { motivo: 'Facturación de prueba E2E' },
    });
    const aBody = await expectSuccess(anular, 200);
    expect(aBody.data.motivoAnulacion).toBe('Facturación de prueba E2E');

    const third = await adminApi.post(`${APP_ENDPOINTS.abonos}/facturar`, {
      data: { ids: [abono.id], ...periodo, operationId: opId(), emitirEnXubio: false },
    });
    expect((await third.json()).data.facturados).toBe(1);
  });

  test('M11.15 - el abono que toca actualizar HOY cuenta como vencido, no como próximo', async ({ adminApi }) => {
    // Se construye `fechaUltimaActualizacion` para que la próxima caiga exactamente hoy,
    // ayer y mañana (período de 1 mes): son los tres días del borde.
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const baseParaVencerEn = (offsetDias: number) => {
      const d = new Date();
      d.setDate(d.getDate() + offsetDias);
      d.setMonth(d.getMonth() - 1);
      return iso(d);
    };

    const hoyMismo = await createAbono(adminApi, {
      descripcion: 'Vence hoy', periodoMeses: 1, fechaUltimaActualizacion: baseParaVencerEn(0),
    });
    const ayer = await createAbono(adminApi, {
      descripcion: 'Vencido ayer', periodoMeses: 1, fechaUltimaActualizacion: baseParaVencerEn(-1),
    });
    const manana = await createAbono(adminApi, {
      descripcion: 'Vence mañana', periodoMeses: 1, fechaUltimaActualizacion: baseParaVencerEn(1),
    });

    const dias = async (id: number): Promise<number> => {
      const res = await adminApi.get(`${APP_ENDPOINTS.abonos}/${id}`);
      return (await expectSuccess(res, 200)).data.diasParaActualizar;
    };
    expect(await dias(hoyMismo.id)).toBe(0);
    expect(await dias(ayer.id)).toBe(-1);
    expect(await dias(manana.id)).toBe(1);

    const idsCon = async (estado: string): Promise<number[]> => {
      const res = await adminApi.get(`${APP_ENDPOINTS.abonos}?estado=${estado}&limit=200`);
      return (await expectSuccess(res, 200)).data.map((a: { id: number }) => a.id);
    };
    // El corte es `<= 0`: el día en que toca actualizarlo ya está pendiente, no «por vencer».
    const vencidos = await idsCon('vencido');
    expect(vencidos).toContain(hoyMismo.id);
    expect(vencidos).toContain(ayer.id);
    expect(vencidos).not.toContain(manana.id);

    const proximos = await idsCon('proximo');
    expect(proximos).toContain(manana.id);
    expect(proximos).not.toContain(hoyMismo.id);   // ← lo que estaba mal

    // El PANEL tiene que decir lo mismo que el listado sobre el mismo abono.
    const panel = (await expectSuccess(await adminApi.get('dashboard'), 200)).data;
    const enPanel = (lista: Array<{ id: number }>) => lista.map(a => a.id);
    expect(enPanel(panel.abonos.vencidos)).toContain(hoyMismo.id);
    expect(enPanel(panel.abonos.proximos)).not.toContain(hoyMismo.id);
  });

  test('M11.9 - resumen: totales en pesos con cotización', async ({ adminApi }) => {
    const res = await adminApi.get(`${APP_ENDPOINTS.abonos}/resumen?clienteId=${clienteId}`);
    const body = await expectSuccess(res, 200);
    expect(body.data).toHaveProperty('activos');
    expect(body.data).toHaveProperty('totalPesos');
    expect(body.data).toHaveProperty('cotizacion');
  });

  test('M11.22 - el PUT NO cambia el precio: el monto solo se mueve por la actualización', async ({ adminApi }) => {
    // Era un camino paralelo que cambiaba la plata sin escribir en `abono_actualizaciones`,
    // la bitácora con la que se audita cuánto se le cobra a cada cliente. El formulario de la
    // pantalla reenviaba el precio sin tocarlo, así que no se notaba; cualquier otro cliente
    // de la API (el MCP, un script) podía pisarlo en silencio.
    const abono = await createAbono(adminApi, { precio: 30000 });

    const res = await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}`, {
      data: {
        clienteId, servicioId, moneda: 'ARS', precio: 999999,
        fechaInicio: '2025-01-01', periodoMeses: 6, activo: true,
        observaciones: 'editado sin tocar el precio',
      },
    });
    // No es un 422: mandar `precio` no rompe nada, se descarta. Eso mantiene andando a
    // cualquier cliente viejo que lo siga mandando (el formulario lo hizo hasta hoy).
    const body = await expectSuccess(res, 200);
    expect(Number(body.data.precio)).toBe(30000);
    // El resto del PUT sí se aplicó: lo que se ignora es el precio, no la edición entera.
    expect(body.data.observaciones).toBe('editado sin tocar el precio');

    // Y no inventó una fila de historial para justificar un cambio que no pasó.
    const hist = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}/actualizaciones`), 200);
    expect(hist.data).toHaveLength(0);
  });

  test('M11.21 - el listado filtra por forma de facturación', async ({ adminApi }) => {
    const forma = await expectSuccess(await adminApi.post(APP_ENDPOINTS.formasFacturacion, {
      data: makeNombre('Forma Filtro'),
    }), 201);
    cleanup.push(`formas-facturacion/${forma.data.id}`);

    const conForma = await createAbono(adminApi, { formaFacturacionId: forma.data.id });
    const sinForma = await createAbono(adminApi);

    const { data } = await expectSuccess(
      await adminApi.get(`${APP_ENDPOINTS.abonos}?formaFacturacionId=${forma.data.id}`), 200);
    const ids = data.map((a: { id: number }) => a.id);
    expect(ids).toContain(conForma.id);
    expect(ids).not.toContain(sinForma.id);
    // Y el filtro recorta de verdad: no devuelve todo el universo.
    expect(data.every((a: { formaFacturacionId: number }) => a.formaFacturacionId === forma.data.id)).toBe(true);
  });

  // ─── Tipo de abono: precio fijo, por usuario y por plan ──────────────────────

  /** La tabla del ejemplo del negocio: hasta 10 → 10 c/u, hasta 20 → 8 c/u, más de 20 → 5 c/u. */
  const TRAMOS_USUARIO = [
    { hastaCantidad: 10, precio: 10 },
    { hastaCantidad: 20, precio: 8 },
    { hastaCantidad: null, precio: 5 },
  ];

  /** Alta de un abono por usuario, en dólares (donde no interviene el redondeo grueso). */
  async function createPorUsuario(
    adminApi: import('@playwright/test').APIRequestContext,
    extra: Record<string, unknown> = {},
  ) {
    const res = await adminApi.post(APP_ENDPOINTS.abonos, {
      data: {
        clienteId, servicioId, moneda: 'USD', fechaInicio: '2026-01-01', periodoMeses: 12,
        activo: true, tipo: 'por_usuario', cantidad: 15, tramos: TRAMOS_USUARIO, ...extra,
      },
    });
    const body = await expectSuccess(res, 201);
    cleanup.push(`abonos/${body.data.id}`);
    return body.data;
  }

  test('M11.23 - el escalonado es PLANO, no progresivo: 15 usuarios pagan 15 × 8', async ({ adminApi }) => {
    // Es la decisión del negocio (2026-12-28) y la que cambia TODOS los números: el precio del
    // tramo que corresponde se aplica a todos los usuarios, no por escalones. Progresivo daría
    // 10×10 + 5×8 = 140; plano da 120. Un test que solo pidiera «un número mayor a cero» no
    // distinguiría las dos reglas.
    const abono = await createPorUsuario(adminApi);
    expect(Number(abono.precio)).toBe(120);
    expect(Number(abono.precio)).not.toBe(140);
    expect(abono.tramos).toHaveLength(3);

    // Los bordes son inclusive y el tramo sin tope atrapa el resto.
    for (const [cantidad, esperado] of [[10, 100], [11, 88], [20, 160], [21, 105], [1, 10]]) {
      const { data } = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.abonos}/tarifa/calcular`, {
        data: { tipo: 'por_usuario', moneda: 'USD', cantidad, tramos: TRAMOS_USUARIO },
      }), 200);
      expect(Number(data.precio), `con ${cantidad} usuarios`).toBe(esperado);
    }
  });

  test('M11.24 - el mínimo es PISO DE FACTURACIÓN, no una validación', async ({ adminApi }) => {
    // Con mínimo 5 y 3 usuarios reales se cobran 5, pero el abono guarda 3: la cantidad real
    // es el dato cierto y el piso es una condición del contrato. Si fuera una validación, el
    // alta tendría que fallar — y entonces no habría forma de seguir facturándole a un cliente
    // que se achicó por debajo del mínimo.
    const abono = await createPorUsuario(adminApi, { cantidad: 3, cantidadMinima: 5 });
    expect(Number(abono.cantidad)).toBe(3);
    expect(Number(abono.precio)).toBe(50);   // 5 × 10, el tramo que cubre 5

    // Por encima del mínimo manda la cantidad real.
    const otro = await createPorUsuario(adminApi, { cantidad: 8, cantidadMinima: 5 });
    expect(Number(otro.precio)).toBe(80);
  });

  test('M11.25 - una cantidad que la tabla no cubre BLOQUEA, no elige un tramo cualquiera', async ({ adminApi }) => {
    // No hay precio acordado para esa cantidad: caer al tramo más caro o al más barato sería
    // cobrarle al cliente un número que nadie negoció.
    const res = await adminApi.post(APP_ENDPOINTS.abonos, {
      data: {
        clienteId, servicioId, moneda: 'USD', fechaInicio: '2026-01-01', periodoMeses: 12,
        tipo: 'por_usuario', cantidad: 50, tramos: [{ hastaCantidad: 10, precio: 10 }],
      },
    });
    await expectError(res, 400);

    // Y sin tabla tampoco se puede calcular un precio.
    await expectError(await adminApi.post(APP_ENDPOINTS.abonos, {
      data: {
        clienteId, servicioId, moneda: 'USD', fechaInicio: '2026-01-01', periodoMeses: 12,
        tipo: 'por_usuario', cantidad: 5, tramos: [],
      },
    }), 400);
  });

  test('M11.26 - cambiar la CANTIDAD recalcula el precio y deja historial, sin correr el reloj', async ({ adminApi }) => {
    const abono = await createPorUsuario(adminApi);
    expect(abono.fechaUltimaActualizacion).toBeNull();

    const res = await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}`, {
      data: {
        clienteId, servicioId, moneda: 'USD', fechaInicio: '2026-01-01', periodoMeses: 12,
        activo: true, cantidad: 25,
      },
    });
    const body = await expectSuccess(res, 200);
    expect(Number(body.data.precio)).toBe(125);   // 25 × 5
    // ⚠️ `fechaUltimaActualizacion` marca el ciclo de REVISIÓN de precio, no cualquier cambio
    // de monto. Si sumar un usuario lo reiniciara, un abono al que se le tocan usuarios seguido
    // no aparecería nunca en «por actualizar».
    expect(body.data.fechaUltimaActualizacion).toBeNull();

    const hist = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}/actualizaciones`), 200);
    expect(hist.data).toHaveLength(1);
    expect(hist.data[0].tipo).toBe('cantidad');
    expect(Number(hist.data[0].cantidadAnterior)).toBe(15);
    expect(Number(hist.data[0].cantidadNueva)).toBe(25);
    expect(Number(hist.data[0].precioAnterior)).toBe(120);
    expect(Number(hist.data[0].precioNuevo)).toBe(125);
    // El detalle dice POR QUÉ salió ese número, que es lo que `precio` solo no cuenta.
    expect(hist.data[0].detalle).toBe('25 usuarios × USD 5');
  });

  test('M11.27 - el PUT no toca la TARIFA: ni tipo, ni mínimo, ni tramos, ni moneda', async ({ adminApi }) => {
    // Mismo criterio que el precio (M11.22): la tarifa es lo que se negoció con el cliente y
    // moverla cambia lo que se le factura, así que va por su propio endpoint y deja historial.
    //
    // ⚠️ El corte está en DOS capas y cada una alcanza sola: el validator no declara estos
    // campos (y `matchedData` es la lista blanca real) y `updateAbono` los descarta igual.
    // Verificado rompiéndolas: con UNA sola rota este test sigue en verde, y recién falla con
    // las dos. No es un test flojo — es que la conducta se sostiene mientras quede una capa;
    // pero si alguna vez hay que comprobar una de las dos por separado, hay que romper la otra.
    const abono = await createPorUsuario(adminApi, { cantidadMinima: 5 });

    const res = await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}`, {
      data: {
        clienteId, servicioId, moneda: 'USD', fechaInicio: '2026-01-01', periodoMeses: 12,
        activo: true, cantidad: 15,
        tipo: 'fijo', cantidadMinima: 999, precio: 1, tramos: [{ hastaCantidad: null, precio: 1 }],
      },
    });
    const body = await expectSuccess(res, 200);
    expect(body.data.tipo).toBe('por_usuario');
    expect(Number(body.data.cantidadMinima)).toBe(5);
    expect(body.data.tramos).toHaveLength(3);
    expect(Number(body.data.precio)).toBe(120);

    // La MONEDA sí da 400 en vez de ignorarse: los precios de la tabla están en ella y el
    // redondeo final depende de cuál sea, así que cambiarla sin recalcular dejaría el precio
    // guardado y la tabla diciendo cosas distintas — y el desfasaje aparecería recién el día
    // que alguien sume un usuario.
    await expectError(await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}`, {
      data: {
        clienteId, servicioId, moneda: 'ARS', fechaInicio: '2026-01-01', periodoMeses: 12,
        activo: true, cantidad: 15,
      },
    }), 400);
  });

  test('M11.28 - plan: vale el precio de la variante CONTRATADA, y tiene que haber exactamente una', async ({ adminApi }) => {
    const variantes = [
      { nombre: 'Básico', hastaCantidad: 500, hastaImporte: 2000000, precio: 50 },
      { nombre: 'Pro', hastaCantidad: 2000, hastaImporte: 10000000, precio: 120, contratado: true },
      { nombre: 'Premium', hastaCantidad: null, hastaImporte: null, precio: 250 },
    ];
    const alta = {
      clienteId, servicioId, moneda: 'USD', fechaInicio: '2026-01-01', periodoMeses: 12,
      tipo: 'plan', etiquetaCantidad: 'Pedidos por mes', etiquetaImporte: 'Facturación mensual',
    };

    const abono = await expectSuccess(await adminApi.post(APP_ENDPOINTS.abonos, {
      data: { ...alta, tramos: variantes },
    }), 201);
    cleanup.push(`abonos/${abono.data.id}`);
    expect(Number(abono.data.precio)).toBe(120);
    expect(abono.data.tramos.filter((t: { contratado: boolean }) => t.contratado)).toHaveLength(1);

    // Sin ninguna contratada no se sabe qué cobrar; con dos, cuál gana dependería del orden.
    await expectError(await adminApi.post(APP_ENDPOINTS.abonos, {
      data: { ...alta, tramos: variantes.map(v => ({ ...v, contratado: false })) },
    }), 400);
    await expectError(await adminApi.post(APP_ENDPOINTS.abonos, {
      data: { ...alta, tramos: variantes.map(v => ({ ...v, contratado: true })) },
    }), 400);
    // Y cada variante necesita su nombre: es cómo se la identifica en la factura.
    await expectError(await adminApi.post(APP_ENDPOINTS.abonos, {
      data: { ...alta, tramos: [{ precio: 10, contratado: true }] },
    }), 400);
  });

  test('M11.29 - PUT /tarifa reemplaza la tabla, anota el cambio y SÍ reinicia el reloj', async ({ adminApi }) => {
    const abono = await createPorUsuario(adminApi);

    // La vista previa no escribe: es lo que hace seguro mostrarla antes de confirmar.
    const prev = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.abonos}/${abono.id}/tarifa/preview`, {
      data: { tipo: 'plan', tramos: [{ nombre: 'Pro', precio: 200, contratado: true }] },
    }), 200);
    expect(Number(prev.data.precioAnterior)).toBe(120);
    expect(Number(prev.data.precioNuevo)).toBe(200);
    expect(prev.data.detalle).toBe('Plan Pro');
    const sinTocar = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}`), 200);
    expect(Number(sinTocar.data.precio)).toBe(120);

    const res = await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}/tarifa`, {
      data: { tipo: 'plan', tramos: [{ nombre: 'Pro', precio: 200, contratado: true }] },
    });
    const body = await expectSuccess(res, 200);
    expect(body.data.tipo).toBe('plan');
    expect(Number(body.data.precio)).toBe(200);
    // REEMPLAZO: los tres tramos del tipo anterior se van, no quedan mezclados con la variante.
    expect(body.data.tramos).toHaveLength(1);
    // ⚠️ Acá SÍ se corre el reloj, al revés que en un cambio de cantidad: redefinir la tarifa
    // es una revisión deliberada del precio, no una novedad operativa.
    expect(body.data.fechaUltimaActualizacion).not.toBeNull();

    const hist = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}/actualizaciones`), 200);
    expect(hist.data[0].tipo).toBe('tarifa');
    expect(Number(hist.data[0].precioAnterior)).toBe(120);
    expect(Number(hist.data[0].precioNuevo)).toBe(200);
  });

  test('M11.30 - la actualización masiva sube los TRAMOS, no solo el total', async ({ adminApi }) => {
    const abono = await createPorUsuario(adminApi);

    const prev = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.abonos}/actualizar/preview`, {
      data: { ids: [abono.id], porcentaje: '10' },
    }), 200);
    expect(Number(prev.data.rows[0].precioNuevo)).toBe(132);   // 15 × 8,80
    expect(prev.data.rows[0].tipoAbono).toBe('por_usuario');

    await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.abonos}/actualizar`, {
      data: { ids: [abono.id], porcentaje: '10', operationId: opId() },
    }), 200);

    const tras = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}`), 200);
    expect(Number(tras.data.precio)).toBe(132);
    // ⚠️ Lo que de verdad se afirma acá: la TABLA quedó actualizada. Si solo se guardara el
    // total, el próximo recálculo —un usuario más, por ejemplo— volvería a los precios viejos
    // y deshacería el aumento sin que nadie lo note.
    const precios = tras.data.tramos
      .sort((a: { precio: string }, b: { precio: string }) => Number(a.precio) - Number(b.precio))
      .map((t: { precio: string }) => Number(t.precio));
    expect(precios).toEqual([5.5, 8.8, 11]);

    // Y se comprueba: con un usuario más, el precio sale de los tramos NUEVOS.
    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}`, {
      data: {
        clienteId, servicioId, moneda: 'USD', fechaInicio: '2026-01-01', periodoMeses: 12,
        activo: true, cantidad: 16,
      },
    }), 200);
    const conUnoMas = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}/${abono.id}`), 200);
    expect(Number(conUnoMas.data.precio)).toBe(140.8);   // 16 × 8,80, no 16 × 8
  });

  test('M11.31 - facturar congela CÓMO se llegó al precio, no solo cuánto', async ({ adminApi }) => {
    // Sin esto, `precio` dice el monto y nada más: dentro de seis meses, con la cantidad y la
    // tabla ya movidas, no hay forma de explicar por qué un período salió 120 y el otro 125.
    const abono = await createPorUsuario(adminApi);
    await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.abonos}/facturar`, {
      data: { ids: [abono.id], anio: 2026, mes: 3, operationId: opId(), emitirEnXubio: false },
    }), 200);

    const list = await expectSuccess(
      await adminApi.get(`${APP_ENDPOINTS.facturaciones}?anio=2026&mes=3&abonoId=${abono.id}`), 200);
    const fila = list.data.rows[0];
    expect(Number(fila.cantidad)).toBe(15);
    expect(fila.detalle).toBe('15 usuarios × USD 8');

    // Y después se mueve el abono: la facturación tiene que seguir diciendo lo de ese mes.
    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.abonos}/${abono.id}`, {
      data: {
        clienteId, servicioId, moneda: 'USD', fechaInicio: '2026-01-01', periodoMeses: 12,
        activo: true, cantidad: 30,
      },
    }), 200);
    const otraVez = await expectSuccess(
      await adminApi.get(`${APP_ENDPOINTS.facturaciones}?anio=2026&mes=3&abonoId=${abono.id}`), 200);
    expect(Number(otraVez.data.rows[0].cantidad)).toBe(15);
    expect(otraVez.data.rows[0].detalle).toBe('15 usuarios × USD 8');
  });

  test('M11.32 - el listado filtra por tipo', async ({ adminApi }) => {
    const porUsuario = await createPorUsuario(adminApi);
    const fijo = await createAbono(adminApi);

    const { data } = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}?tipo=por_usuario`), 200);
    const ids = data.map((a: { id: number }) => a.id);
    expect(ids).toContain(porUsuario.id);
    expect(ids).not.toContain(fijo.id);
    expect(data.every((a: { tipo: string }) => a.tipo === 'por_usuario')).toBe(true);

    // Un tipo que no existe no se descarta en silencio devolviendo TODO el listado.
    await expectError(await adminApi.get(`${APP_ENDPOINTS.abonos}?tipo=inventado`), 422);
  });

  test('M11.33 - los abonos que ya existían siguen siendo de precio fijo', async ({ adminApi }) => {
    // La migración no mueve un solo monto: un alta sin `tipo` se comporta igual que siempre.
    const abono = await createAbono(adminApi, { precio: 7777 });
    expect(abono.tipo).toBe('fijo');
    expect(Number(abono.precio)).toBe(7777);
    expect(abono.tramos).toEqual([]);
  });

  test('M11.34 - diez altas con tabla de precios EN PARALELO no se traban entre sí', async ({ adminApi }) => {
    // 🔴 Regresión de un deadlock real, encontrado al correr la suite completa (12 altas en
    // paralelo: 9 daban 500). El reemplazo de la tabla hacía `DELETE … WHERE abonoId = X`
    // también al CREAR, donde no hay nada que borrar; en InnoDB ese DELETE vacío toma un gap
    // lock exclusivo sobre el supremum del índice —el hueco «desde el último abonoId hasta el
    // infinito», justo donde caen todos los abonos nuevos— y dos altas simultáneas se traban.
    //
    // ⚠️ Un test secuencial NO lo ve: de a uno andaba perfecto, y por eso pasó la primera
    // corrida de M11.23-33. Tiene que ser en paralelo.
    const altas = await Promise.all(Array.from({ length: 10 }, (_, i) => adminApi.post(APP_ENDPOINTS.abonos, {
      data: {
        clienteId, servicioId, descripcion: `Paralelo ${i}`, moneda: 'USD',
        fechaInicio: '2026-01-01', periodoMeses: 12, tipo: 'por_usuario', cantidad: 5,
        tramos: [{ hastaCantidad: 10, precio: 10 }, { hastaCantidad: null, precio: 5 }],
      },
    })));

    const cuerpos = await Promise.all(altas.map(r => r.json()));
    for (const b of cuerpos) if (b?.data?.id) cleanup.push(`abonos/${b.data.id}`);
    // Se afirma el status de TODAS y no «al menos una»: con el bug, dos o tres pasaban.
    expect(altas.map(r => r.status())).toEqual(Array(10).fill(201));
    expect(cuerpos.every(b => Number(b.data.precio) === 50 && b.data.tramos.length === 2)).toBe(true);

    // Y lo mismo redefiniendo la tarifa, que es el caso donde SÍ hay filas viejas que borrar:
    // ahí el borrado va por clave primaria, que no toma gaps del índice secundario.
    const ids = cuerpos.map(b => b.data.id);
    const cambios = await Promise.all(ids.map(id => adminApi.put(`${APP_ENDPOINTS.abonos}/${id}/tarifa`, {
      data: { tipo: 'plan', tramos: [{ nombre: 'Pro', precio: 99, contratado: true }] },
    })));
    expect(cambios.map(r => r.status())).toEqual(Array(10).fill(200));
  });

  test('M11.35 - facturar en paralelo: abonos distintos no se traban y el mismo no se duplica', async ({ adminApi, adminTokens }) => {
    // 🔴 Mismo mecanismo que M11.34, en la parte que mueve plata. El re-chequeo dentro de la
    // transacción iba con `SELECT … FOR UPDATE` sobre `facturaciones`, y como lo normal es que
    // ese período todavía NO esté facturado, no matcheaba nada y tomaba un gap lock sobre el
    // índice `(anio, mes)`; el INSERT siguiente necesitaba su *insert intention* en ese mismo
    // hueco, así que dos facturaciones simultáneas de abonos que no tienen NADA que ver se
    // trababan. Ahora el lock va sobre la fila del ABONO, por clave primaria: serializa lo
    // que hay que serializar y nada más.
    //
    // ⚠️⚠️ Los pedidos van por `fetch` y NO por `adminApi`, y eso es lo que hace al test
    // servir para algo: un `APIRequestContext` de Playwright SERIALIZA los pedidos que salen
    // de él, así que un `Promise.all` sobre `adminApi` no produce concurrencia real y este
    // test pasaba igual con el lock sacado. Medido: con `fetch`, sin lock, aparece la
    // facturación duplicada.
    const facturar = (ids: number[], anio: number, mes: number, op: string) => fetch(`${API_BASE}/abonos/facturar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-token': adminTokens.accessToken },
      // ⚠️ `emitirEnXubio: false` SIEMPRE: sin esto se emitirían facturas REALES en el ERP.
      body: JSON.stringify({ ids, anio, mes, operationId: op, emitirEnXubio: false }),
    });

    // 1. Seis abonos distintos, el mismo período, todos a la vez: ninguno se traba.
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) ids.push((await createAbono(adminApi, { precio: 1000 })).id);
    const simultaneas = await Promise.all(ids.map((id, i) => facturar([id], 2027, 7, `${opId()}-p${i}`)));
    expect(simultaneas.map(r => r.status)).toEqual(Array(6).fill(200));

    // 2. Y lo que el lock protege: pedidos simultáneos del MISMO abono y período, con
    //    operationIds DISTINTOS —o sea, sin la red de la idempotencia— dejan UNA facturación.
    //
    // ⚠️ Van CUATRO vueltas de DOCE pedidos y el número está medido, no elegido de arriba:
    // sin el lock, 6 pedidos destapan el duplicado en 2 de 6 vueltas y 12 en 4 de 6. Con una
    // sola vuelta de 6 este test pasaba en verde con el lock sacado —el mismo tipo de test que
    // «cubre» un bug sin tocarlo—; con cuatro vueltas de doce, la chance de no verlo es ~2%.
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      const uno = await createAbono(adminApi, { precio: 1000 });
      await Promise.all(Array.from({ length: 12 }, (_, i) => facturar([uno.id], 2027, 8, `${opId()}-v${vuelta}d${i}`)));
      const list = await expectSuccess(
        await adminApi.get(`${APP_ENDPOINTS.facturaciones}?anio=2027&mes=8&abonoId=${uno.id}`), 200);
      expect(list.data.rows, `vuelta ${vuelta}: se facturó más de una vez el mismo período`).toHaveLength(1);
    }
  });

  test('M11.10 - capability gating: el fixture no ve abonos → 403', async ({ authedApi }) => {
    const res = await authedApi.get(APP_ENDPOINTS.abonos);
    const body = await expectError(res, 403);
    expect(body.message).toContain('abonos:read');
  });

  test('M11.11 - app-config: PUT valida y GET refleja', async ({ adminApi }) => {
    const bad = await adminApi.put(APP_ENDPOINTS.appConfig, { data: { name: 'COTIZACION_DOLAR', value: '-5' } });
    await expectError(bad, 400);

    const ok = await adminApi.put(APP_ENDPOINTS.appConfig, { data: { name: 'COTIZACION_DOLAR', value: '1000' } });
    await expectSuccess(ok, 200);

    const get = await adminApi.get(APP_ENDPOINTS.appConfig);
    const body = await expectSuccess(get, 200);
    const cotiz = body.data.find((c: { name: string }) => c.name === 'COTIZACION_DOLAR');
    expect(cotiz.value).toBe('1000');
  });

  test('M11.12 - dashboard: bloques según capabilities', async ({ adminApi, authedApi }) => {
    const admin = await adminApi.get(APP_ENDPOINTS.dashboard);
    const aBody = await expectSuccess(admin, 200);
    expect(aBody.data).toHaveProperty('cotizacion');
    expect(aBody.data.abonos).toBeTruthy();
    expect(aBody.data.facturacionMes).toBeTruthy();
    // Las estadísticas anuales tienen su propio endpoint (pantalla Estadísticas):
    // el panel no las calcula.
    expect(aBody.data).not.toHaveProperty('estadisticas');

    // El fixture no tiene dashboard:read → 403.
    const fixture = await authedApi.get(APP_ENDPOINTS.dashboard);
    await expectError(fixture, 403);
  });

  test('M11.13 - estadísticas: series anuales con filtro de año', async ({ adminApi, authedApi }) => {
    const res = await adminApi.get(`${APP_ENDPOINTS.estadisticas}?anio=${new Date().getFullYear()}`);
    const body = await expectSuccess(res, 200);
    expect(body.data.anio).toBe(new Date().getFullYear());
    expect(Array.isArray(body.data.anios)).toBe(true);
    // Admin (comodín) ve los cuatro gráficos: mensual (12 meses), por servicio, por área y
    // el progreso de sueldos.
    expect(body.data.mensual.abonos).toHaveLength(12);
    expect(body.data.mensual.proyectos).toHaveLength(12);
    expect(Array.isArray(body.data.servicios)).toBe(true);
    expect(Array.isArray(body.data.areas)).toBe(true);
    expect(Array.isArray(body.data.sueldos)).toBe(true);

    // Progreso de sueldos: una serie por empleado ACTIVO, 12 posiciones, y los meses que no
    // corresponden van en `null` (antes del ingreso, o todavía no transcurridos) y no en 0:
    // un cero dibujaría un sueldo de cero donde no hubo sueldo.
    for (const serie of body.data.sueldos as Array<{ label: string; data: (number | null)[]; actual: number }>) {
      expect(serie.data).toHaveLength(12);
      expect(typeof serie.label).toBe('string');
      expect(serie.label.length).toBeGreaterThan(0);
      for (const v of serie.data) expect(v === null || typeof v === 'number').toBe(true);
      // Al menos un mes dibujable: una serie entera en null no tiene por qué viajar.
      expect(serie.data.some(v => v !== null)).toBe(true);
    }
    // Ordenadas de mayor a menor sueldo actual: es lo que hace legible la leyenda.
    const actuales = (body.data.sueldos as Array<{ actual: number }>).map(s => s.actual);
    expect([...actuales].sort((a, b) => b - a)).toEqual(actuales);

    // Año fuera de rango → cae al actual (no rompe).
    const raro = await adminApi.get(`${APP_ENDPOINTS.estadisticas}?anio=1800`);
    const rBody = await expectSuccess(raro, 200);
    expect(rBody.data.anio).toBe(new Date().getFullYear());

    // El fixture no tiene estadisticas:read (capability propia de la pantalla) → 403.
    const fixture = await authedApi.get(APP_ENDPOINTS.estadisticas);
    await expectError(fixture, 403);
  });

  test('M11.16 - el listado NO pagina: trae todos los abonos del filtro (facturación masiva)', async ({ adminApi }) => {
    // Varios abonos de prueba para que el conjunto no sea trivial.
    const creados: number[] = [];
    for (let i = 0; i < 3; i++) creados.push((await createAbono(adminApi, { descripcion: `Masivo ${i}` })).id);

    // Nada de comparar totales entre dos pedidos: el proyecto `api` corre en paralelo y otros
    // tests dan de alta y de baja abonos mientras este corre. Cada respuesta se valida contra
    // SÍ MISMA y contra los ids propios, que es lo que realmente prueba que no hay páginas.
    const todos = await expectSuccess(await adminApi.get(APP_ENDPOINTS.abonos), 200);
    for (const id of creados) expect(todos.data.map((a: { id: number }) => a.id)).toContain(id);
    // Una sola página con todo: el frontend no tiene que pedir más nada para seleccionar todo.
    expect(todos.meta.totalPages).toBe(1);
    expect(todos.meta.hasNextPage).toBe(false);
    expect(todos.data).toHaveLength(todos.meta.totalItems);

    // `limit` y `page` se ignoran: con páginas de 5, la 3ra no podría traer TODOS estos ids.
    const recortado = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}?limit=5&page=3`), 200);
    expect(recortado.data.length).toBeGreaterThan(5);
    expect(recortado.data).toHaveLength(recortado.meta.totalItems);
    for (const id of creados) expect(recortado.data.map((a: { id: number }) => a.id)).toContain(id);

    // Los FILTROS siguen recortando (es lo único que achica el listado).
    const soloUno = await expectSuccess(
      await adminApi.get(`${APP_ENDPOINTS.abonos}?search=${encodeURIComponent('Masivo 1')}`), 200);
    expect(soloUno.data).toHaveLength(soloUno.meta.totalItems);
    expect(soloUno.data.map((a: { id: number }) => a.id)).toContain(creados[1]);
    expect(soloUno.data.map((a: { id: number }) => a.id)).not.toContain(creados[0]);
  });

  test('M11.14 - orden por columna en el servidor: whitelist, dirección y columna inválida', async ({ adminApi }) => {
    // El orden viene del SERVIDOR aunque el listado ya no pagine: es una sola consulta y
    // el frontend pinta lo que llega, sin reordenar por su cuenta.
    const asc = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}?orden=cliente&dir=asc&limit=20`), 200);
    const desc = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}?orden=cliente&dir=desc&limit=20`), 200);
    const nombres = (b: { data: Array<{ Cliente?: { nombre: string } }> }) => b.data.map(a => a.Cliente?.nombre ?? '');
    expect(nombres(asc).length).toBeGreaterThan(1);
    // Ascendente de verdad (comparación local, como la del frontend).
    const ordenado = [...nombres(asc)].sort((a, b) => a.localeCompare(b, 'es-AR', { sensitivity: 'base' }));
    expect(nombres(asc)).toEqual(ordenado);
    // Y la dirección opuesta arranca por el otro extremo.
    expect(nombres(desc)[0] >= nombres(asc)[0]).toBe(true);

    // Una columna que no está en la whitelist NO es un error ni se interpola en el SQL:
    // cae al orden por defecto. Así el frontend puede ofrecer columnas que el backend
    // todavía no soporta sin romper el listado.
    const raro = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.abonos}?orden=precio);DROP+TABLE+abonos;--&limit=5`), 200);
    expect(Array.isArray(raro.data)).toBe(true);

    // Facturaciones expone su propio catálogo de columnas.
    const fact = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.facturaciones}?orden=montoPesos&dir=desc&limit=10`), 200);
    const montos = fact.data.rows.map((f: { montoPesos: string }) => Number(f.montoPesos));
    expect(montos).toEqual([...montos].sort((a, b) => b - a));
  });
});
