import fs from 'node:fs/promises';
import path from 'node:path';
import type { APIRequest } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.fixture';
import { API_BASE, APP_ENDPOINTS, makeNombre } from '../../helpers/constants';
import { expectSuccess, expectError } from '../../helpers/response';
import { hardDeleteByPath } from '../../helpers/hardCleanup';

/**
 * M22 — Incidencias: alta desde el sistema interno, derivación de servicios, el vínculo con
 * una tarea y —lo más delicado— que el estado de la tarea baje a la incidencia por TODAS las
 * rutas por las que una tarea puede cambiar de estado.
 */
// SERIAL: es una historia sola (se carga la incidencia, se convierte en tarea, se la mueve).
test.describe.configure({ mode: 'serial' });

test.describe('M22: Incidencias', () => {
  const cleanup: string[] = [];
  let clienteId = 0;
  let servicioPropio = 0;
  let servicioAjeno = 0;
  let espacioId = 0;
  let listaId = 0;

  test.beforeAll(async ({ adminApi }) => {
    const cli = await adminApi.post(APP_ENDPOINTS.clientes, { data: makeNombre('Cliente Inc') });
    clienteId = (await cli.json()).data.id;
    cleanup.push(`clientes/${clienteId}`);

    const s1 = await adminApi.post(APP_ENDPOINTS.servicios, { data: makeNombre('Servicio Propio') });
    servicioPropio = (await s1.json()).data.id;
    const s2 = await adminApi.post(APP_ENDPOINTS.servicios, { data: makeNombre('Servicio Ajeno') });
    servicioAjeno = (await s2.json()).data.id;
    cleanup.push(`servicios/${servicioPropio}`, `servicios/${servicioAjeno}`);

    const esp = await adminApi.post(APP_ENDPOINTS.espacios, { data: makeNombre('Espacio Inc') });
    espacioId = (await esp.json()).data.id;
    cleanup.push(`espacios/${espacioId}`);
    const lista = await adminApi.post(`${APP_ENDPOINTS.tareas}/espacios/${espacioId}/listas`, { data: makeNombre('Entrantes') });
    listaId = (await lista.json()).data.id;
  });

  test.afterAll(async () => {
    for (const path of cleanup.reverse()) await hardDeleteByPath(path);
  });

  /**
   * Sube un adjunto de incidencia. ⚠️ Con contexto propio: los fixtures fijan
   * `Content-Type: application/json` y eso rompe el multipart (el server contesta un 400 en
   * HTML, que no se parece en nada a la causa). Mismo patrón que M14.12.
   */
  async function subirAdjunto(pw: { request: APIRequest }, token: string, nombre: string) {
    const up = await pw.request.newContext({
      baseURL: `${API_BASE}/`,
      extraHTTPHeaders: { 'x-access-token': token },
    });
    // PNG mínimo válido (firma + IHDR): las defensas miran el CONTENIDO, no el nombre.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const r = await up.post(`${APP_ENDPOINTS.incidencias}/archivos`, {
      multipart: {
        archivo: { name: nombre, mimeType: 'image/png', buffer: png },
        clienteId: String(clienteId),
      },
    });
    return (await expectSuccess(r, 201)).data;
  }

  test('M22.1 - servicios elegibles: se derivan de abonos ACTIVOS + proyectos, y pueden ser ninguno', async ({ adminApi }) => {
    // Los abonos nacen INACTIVOS, así que recién creado el cliente no tiene ningún servicio
    // derivable. Ese caso existe de verdad y es el motivo de que `servicioId` sea opcional.
    const vacio = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/servicios/${clienteId}`), 200);
    expect(vacio.data).toEqual([]);

    const abono = await adminApi.post(APP_ENDPOINTS.abonos, {
      data: { clienteId, servicioId: servicioPropio, moneda: 'ARS', precio: 1000, fechaInicio: '2026-01-01', periodoMeses: 6 },
    });
    const abonoId = (await abono.json()).data.id;
    cleanup.push(`abonos/${abonoId}`);
    // Inactivo todavía → sigue sin derivar nada.
    expect((await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/servicios/${clienteId}`), 200)).data).toEqual([]);

    await adminApi.patch(`${APP_ENDPOINTS.abonos}/${abonoId}/active`);
    const conAbono = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/servicios/${clienteId}`), 200);
    expect(conAbono.data.map((s: { id: number }) => s.id)).toEqual([servicioPropio]);
  });

  test('M22.2 - alta: con servicio propio, como consulta general, y rechazo del servicio ajeno', async ({ adminApi }) => {
    const conServicio = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, servicioId: servicioPropio, titulo: 'No carga el checkout', descripcion: 'Da error al pagar.' },
    }), 201);
    cleanup.push(`incidencias/${conServicio.data.id}`);
    expect(conServicio.data.estado).toBe('nueva');
    expect(conServicio.data.servicio.id).toBe(servicioPropio);
    // El alta escribe la fila de bitácora, que es también el outbox del mail.
    expect(conServicio.data.historial.map((h: { evento: string }) => h.evento)).toEqual(['creada']);

    // `servicioId` ausente = consulta general: es la salida para el cliente sin servicios.
    const general = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'Consulta general' },
    }), 201);
    cleanup.push(`incidencias/${general.data.id}`);
    expect(general.data.servicioId).toBeNull();

    // Un servicio que NO es de este cliente se rechaza, aunque exista.
    await expectError(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, servicioId: servicioAjeno, titulo: 'Servicio ajeno' },
    }), 400);

    // Sin título no hay incidencia.
    await expectError(await adminApi.post(APP_ENDPOINTS.incidencias, { data: { clienteId, titulo: '' } }), 422);
  });

  test('M22.3 - el listado pone las TERMINADAS al fondo', async ({ adminApi }) => {
    const nueva = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'La última que entra' },
    }), 201);
    cleanup.push(`incidencias/${nueva.data.id}`);

    const lista = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}?clienteId=${clienteId}`), 200);
    const terminadas = lista.data.map((i: { estado: string }) => i.estado === 'resuelta');
    // Todas las abiertas antes que cualquier resuelta: el array ordenado tiene que ser igual.
    expect([...terminadas].sort((a: boolean, b: boolean) => Number(a) - Number(b))).toEqual(terminadas);
  });

  test('M22.4 - crear tarea desde la incidencia: las vincula, y dos veces da 409', async ({ adminApi }) => {
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'Se cae el sitio', descripcion: 'Desde ayer.' },
    }), 201);
    const incId = inc.data.id;
    cleanup.push(`incidencias/${incId}`);

    const vinculada = await expectSuccess(
      await adminApi.post(`${APP_ENDPOINTS.incidencias}/${incId}/tarea`, { data: { listaId } }), 201);
    expect(vinculada.data.tareaId).toBeTruthy();
    expect(vinculada.data.tarea.nombre).toBe('Se cae el sitio');
    // `abierta → nueva`: que exista una tarea no significa que alguien la empezó.
    expect(vinculada.data.estado).toBe('nueva');

    // El UNIQUE de `tareaId` es lo que impide el doble vínculo si se aprieta dos veces.
    await expectError(await adminApi.post(`${APP_ENDPOINTS.incidencias}/${incId}/tarea`, { data: { listaId } }), 409);
  });

  test('M22.10 - el alta acepta la tarea COMPLETA (título, descripción, asignado, prioridad)', async ({ adminApi }) => {
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'no anda el mail', descripcion: 'Rebotan los envíos.' },
    }), 201);
    const incId = inc.data.id;
    cleanup.push(`incidencias/${incId}`);

    // El DETALLE trae el borrador con el que el modal abre. Se compone en el servidor para que
    // el texto —y su escapado— tengan una sola versión.
    const detalle = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incId}`), 200);
    expect(detalle.data.borradorTarea.nombre).toBe('no anda el mail');
    expect(detalle.data.borradorTarea.descripcion).toContain(`Incidencia #${incId}`);
    expect(detalle.data.borradorTarea.descripcion).toContain('Rebotan los envíos.');

    // Y el equipo lo corrige antes de guardar: «no anda el mail» no es un nombre de tarea.
    const yo = (await expectSuccess(await adminApi.get('me'), 200)).data.user.id;
    const vinc = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.incidencias}/${incId}/tarea`, {
      data: {
        listaId,
        nombre: 'Revisar rebotes de SMTP',
        descripcion: '<p>Reescrita por el equipo</p>',
        asignadoA: yo,
        prioridad: 'rojo',
        fechaVencimiento: '2026-12-15',
      },
    }), 201);

    const tarea = (await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.tareas}/${vinc.data.tareaId}`), 200)).data;
    expect(tarea.nombre).toBe('Revisar rebotes de SMTP');
    expect(tarea.descripcion).toContain('Reescrita por el equipo');
    expect(tarea.asignadoA).toBe(yo);
    expect(tarea.prioridad).toBe('rojo');
    // El vínculo y la fecha prometida al cliente siguen saliendo igual.
    expect(vinc.data.fechaEstimada).toBe('2026-12-15');
    // Y el borrador YA NO se sirve: la incidencia tiene tarea, no hay nada que redactar.
    const despues = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incId}`), 200);
    expect(despues.data.borradorTarea).toBeUndefined();
  });

  test('M22.11 - el alta rechaza una prioridad o un estado inválidos (mismas listas que una tarea)', async ({ adminApi }) => {
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'Validaciones' },
    }), 201);
    cleanup.push(`incidencias/${inc.data.id}`);
    const url = `${APP_ENDPOINTS.incidencias}/${inc.data.id}/tarea`;

    await expectError(await adminApi.post(url, { data: { listaId, prioridad: 'fucsia' } }), 422);
    await expectError(await adminApi.post(url, { data: { listaId, estado: 'inventado' } }), 422);
    await expectError(await adminApi.post(url, { data: { listaId, nombre: '' } }), 422);
  });

  test('M22.5 - el estado de la TAREA baja a la incidencia por TODAS las rutas', async ({ adminApi }) => {
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'Propagación' },
    }), 201);
    const incId = inc.data.id;
    cleanup.push(`incidencias/${incId}`);
    const vinc = await expectSuccess(
      await adminApi.post(`${APP_ENDPOINTS.incidencias}/${incId}/tarea`, { data: { listaId } }), 201);
    const tareaId = vinc.data.tareaId;

    const estado = async (): Promise<string> =>
      (await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incId}`), 200)).data.estado;

    // Ruta 1: PATCH de estado suelto. El mapeo es 5→4: el kanban interno no se le muestra al
    // cliente («pausada» le llega como «en progreso»), con UNA excepción deliberada —
    // `en_revision`, que no es un paso nuestro sino el momento en que la pelota pasa a él.
    for (const [estadoTarea, esperado] of [
      ['en_progreso', 'en_progreso'], ['pausada', 'en_progreso'],
      ['en_revision', 'en_revision'], ['completada', 'resuelta'],
    ]) {
      await expectSuccess(await adminApi.patch(`${APP_ENDPOINTS.tareas}/${tareaId}/estado`, { data: { estado: estadoTarea } }), 200);
      expect(await estado()).toBe(esperado);
    }

    // Ruta 2: PUT completo de la tarea (pasa por `registrarCambios`, no por `registrarEstado`).
    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.tareas}/${tareaId}`, {
      data: { nombre: 'Propagación', estado: 'en_progreso' },
    }), 200);
    expect(await estado()).toBe('en_progreso');

    // Ruta 3: lote.
    await expectSuccess(await adminApi.patch(`${APP_ENDPOINTS.tareas}/lote/estado`, {
      data: { ids: [tareaId], estado: 'completada' },
    }), 200);
    expect(await estado()).toBe('resuelta');
  });

  test('M22.12 - «en revisión» llega al cliente y vuelve atrás si la tarea retrocede', async ({ adminApi }) => {
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'Lista para revisar' },
    }), 201);
    const incId = inc.data.id;
    const vinc = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.incidencias}/${incId}/tarea`, {
      data: { listaId, nombre: 'Revisión' },
    }), 201);
    const tareaId = vinc.data.tareaId;
    const detalle = async () =>
      (await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incId}`), 200)).data;

    // El ciclo que pidió el negocio: la dejamos lista → el cliente la mira → nos da el OK y
    // recién ahí se completa.
    await expectSuccess(await adminApi.patch(`${APP_ENDPOINTS.tareas}/${tareaId}/estado`, { data: { estado: 'en_revision' } }), 200);
    expect((await detalle()).estado).toBe('en_revision');
    // No es terminal: `resueltaAt` sigue vacío porque todavía no está resuelta.
    expect((await detalle()).resueltaAt).toBeNull();

    await expectSuccess(await adminApi.patch(`${APP_ENDPOINTS.tareas}/${tareaId}/estado`, { data: { estado: 'completada' } }), 200);
    const resuelta = await detalle();
    expect(resuelta.estado).toBe('resuelta');
    expect(resuelta.resueltaAt).not.toBeNull();

    // Si el cliente dice que no estaba bien, la tarea vuelve a revisión y el reclamo también
    // — incluido el borrado de `resueltaAt`, que si no quedaría afirmando una fecha falsa.
    await expectSuccess(await adminApi.patch(`${APP_ENDPOINTS.tareas}/${tareaId}/estado`, { data: { estado: 'en_revision' } }), 200);
    const vuelta = await detalle();
    expect(vuelta.estado).toBe('en_revision');
    expect(vuelta.resueltaAt).toBeNull();

    await adminApi.delete(`${APP_ENDPOINTS.incidencias}/${incId}`);
  });

  test('M22.6 - NINGÚN estado es terminal: reabrir la tarea reabre el reclamo', async ({ adminApi }) => {
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'Reapertura' },
    }), 201);
    const incId = inc.data.id;
    cleanup.push(`incidencias/${incId}`);
    const vinc = await expectSuccess(
      await adminApi.post(`${APP_ENDPOINTS.incidencias}/${incId}/tarea`, { data: { listaId } }), 201);
    const tareaId = vinc.data.tareaId;

    await expectSuccess(await adminApi.patch(`${APP_ENDPOINTS.tareas}/${tareaId}/estado`, { data: { estado: 'completada' } }), 200);
    const resuelta = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incId}`), 200);
    expect(resuelta.data.estado).toBe('resuelta');
    expect(resuelta.data.resueltaAt).toBeTruthy();

    // Se reabre la tarea porque en realidad no estaba resuelta. El cliente TIENE que verlo:
    // es justo el caso en el que más le importa enterarse. Antes había un estado `cerrada`
    // que cortaba esta cadena; se sacó porque se pisaba con `resuelta`.
    await expectSuccess(await adminApi.patch(`${APP_ENDPOINTS.tareas}/${tareaId}/estado`, { data: { estado: 'en_progreso' } }), 200);
    const final = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incId}`), 200);
    expect(final.data.estado).toBe('en_progreso');
    // Y el sello de resolución se limpia: decir que se resolvió tal día ya no es cierto.
    expect(final.data.resueltaAt).toBeNull();
  });

  test('M22.9 - la fecha de vencimiento de la tarea es la fecha estimada de la incidencia', async ({ adminApi }) => {
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: 'Con fecha' },
    }), 201);
    const incId = inc.data.id;
    cleanup.push(`incidencias/${incId}`);

    // 1. Se carga al crear la tarea, sin tener que entrar después a la tarea.
    const vinc = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.incidencias}/${incId}/tarea`, {
      data: { listaId, fechaVencimiento: '2026-11-20' },
    }), 201);
    expect(vinc.data.fechaEstimada).toBe('2026-11-20');

    // 2. Y sigue a la tarea cuando alguien la corre después: el enganche está en
    //    `registrarCambios`, que es por donde pasan la edición rápida y el PUT completo.
    await expectSuccess(await adminApi.patch(`${APP_ENDPOINTS.tareas}/${vinc.data.tareaId}/rapida`, {
      data: { nombre: 'Con fecha', fechaVencimiento: '2026-12-05' },
    }), 200);
    const corrida = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incId}`), 200);
    expect(corrida.data.fechaEstimada).toBe('2026-12-05');

    // 3. Borrarla en la tarea la borra en la incidencia: no dejamos en pie una fecha estimada
    //    que ya nadie sostiene. (Se borra con el PUT completo, que es el que acepta vaciarla:
    //    la edición rápida es un PATCH y un campo ausente ahí significa «no lo toques».)
    await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.tareas}/${vinc.data.tareaId}`, {
      data: { nombre: 'Con fecha' },
    }), 200);
    const sinFecha = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incId}`), 200);
    expect(sinFecha.data.fechaEstimada).toBeNull();
  });

  test('M22.7 - borrar la tarea DESVINCULA en vez de dejar la incidencia colgada', async ({ adminApi }) => {
    // El borrado de tareas es soft-delete y no escribe estado, así que no pasa por la
    // propagación: sin un desenganche explícito la incidencia quedaría apuntando a una tarea
    // invisible y con el estado congelado para siempre (las tareas no tienen restore).
    for (const modo of ['individual', 'lote'] as const) {
      const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
        data: { clienteId, titulo: `Desvincular ${modo}` },
      }), 201);
      cleanup.push(`incidencias/${inc.data.id}`);
      const vinc = await expectSuccess(
        await adminApi.post(`${APP_ENDPOINTS.incidencias}/${inc.data.id}/tarea`, { data: { listaId } }), 201);

      if (modo === 'individual') await adminApi.delete(`${APP_ENDPOINTS.tareas}/${vinc.data.tareaId}`);
      else await adminApi.post(`${APP_ENDPOINTS.tareas}/lote/eliminar`, { data: { ids: [vinc.data.tareaId] } });

      const suelta = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${inc.data.id}`), 200);
      expect(suelta.data.tareaId).toBeNull();
      expect(suelta.data.historial[0].detalle).toContain('Se eliminó la tarea vinculada');
    }
  });

  test('M22.8 - capability gating: el fixture (sin incidencias:read) → 403', async ({ authedApi, unauthApi }) => {
    await expectError(await unauthApi.get(APP_ENDPOINTS.incidencias), 401);
    await expectError(await authedApi.get(APP_ENDPOINTS.incidencias), 403);
    await expectError(await authedApi.post(APP_ENDPOINTS.incidencias, { data: { clienteId, titulo: 'x' } }), 403);
  });

  test('M22.13 - los adjuntos del cliente se COPIAN a la tarea, y se pueden ver desde la incidencia', async ({ adminApi, adminTokens, playwright }) => {
    // Son dos módulos con su propio directorio y su propio índice: la tarea no puede quedar
    // colgada de un archivo que el cliente (o el GC) haga desaparecer, así que se copia el
    // binario en vez de compartirlo.
    const archivo = (await subirAdjunto(playwright, adminTokens.accessToken, 'adjunto.png'));

    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: makeNombre('Con adjunto').nombre, archivoIds: [archivo.id] },
    }), 201);
    const incidenciaId = inc.data.id;

    // El adjunto tiene que verse en la incidencia CON su url: sin eso no hay forma de mirarlo
    // sin pasarla antes a tarea, que era justamente el problema.
    const detalle = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.incidencias}/${incidenciaId}`), 200);
    expect(detalle.data.archivos).toHaveLength(1);
    expect(detalle.data.archivos[0].url).toContain('/incidencias/archivos/');

    // Y la url tiene que servir el binario. ⚠️ El `baseURL` del fixture YA termina en `/api`,
    // así que la ruta va relativa y sin barra inicial; con `/incidencias/...` da 404 y el 404
    // se lee como «el archivo no está» cuando en realidad es la URL del test.
    const bajado = await adminApi.get(detalle.data.archivos[0].url.replace(/^\/api\//, ''));
    expect(bajado.status()).toBe(200);

    const tareaRes = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.incidencias}/${incidenciaId}/tarea`, {
      data: { listaId },
    }), 201);
    expect(tareaRes.data.archivosCopiados).toBe(1);

    const tarea = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.tareas}/${tareaRes.data.tareaId}`), 200);
    expect(tarea.data.archivos).toHaveLength(1);
    expect(tarea.data.archivos[0].nombreOriginal).toBe('adjunto.png');
    // Copia, no referencia: el nombre en el almacén de tareas es OTRO.
    expect(tarea.data.archivos[0].nombre).not.toBe(archivo.nombre);
  });

  test('M22.14 - convertir en VARIAS listas: cada tarea con sus adjuntos, la incidencia a la primera', async ({ adminApi, adminTokens, playwright }) => {
    // El modal de alta es el mismo de una tarea normal, así que puede mandar `listaIds`
    // («crear también en otras listas»). Antes el endpoint solo aceptaba `listaId` y usar ese
    // botón desde una incidencia fallaba con un 422 y el mensaje «Error de validación» — sin
    // tarea y, de paso, sin adjuntos.
    const otra = await expectSuccess(await adminApi.post(
      `${APP_ENDPOINTS.tareas}/espacios/${espacioId}/listas`, { data: makeNombre('Segunda') },
    ), 201);
    const segundaLista = otra.data.id;

    const archivoId = (await subirAdjunto(playwright, adminTokens.accessToken, 'multi.png')).id;

    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: makeNombre('Varias listas').nombre, archivoIds: [archivoId] },
    }), 201);

    const r = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.incidencias}/${inc.data.id}/tarea`, {
      data: { listaIds: [listaId, segundaLista], nombre: 'Tarea en dos listas' },
    }), 201);

    // La incidencia se vincula a UNA sola: su estado se deriva del de SU tarea y con dos no
    // habría de cuál. Es la primera, que es la lista que la persona eligió en el modal.
    const vinculada = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.tareas}/${r.data.tareaId}`), 200);
    expect(vinculada.data.listaId).toBe(listaId);
    expect(vinculada.data.archivos).toHaveLength(1);

    // Y la copia del otro tablero también se lleva los archivos del cliente: una tarea sin
    // ellos no sirve para trabajar.
    const enSegunda = await expectSuccess(await adminApi.get(
      `${APP_ENDPOINTS.tareas}/espacios/${espacioId}/listas/${segundaLista}/tareas`,
    ), 200);
    // ⚠️ Las filas vienen en `data.tareas`, no en `data`: el endpoint devuelve además el
    // espacio, la lista y si se puede editar.
    const copia = (enSegunda.data.tareas as Array<{ id: number }>)[0];
    expect(copia, 'no se creó la tarea en la segunda lista').toBeTruthy();
    const detalleCopia = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.tareas}/${copia.id}`), 200);
    expect(detalleCopia.data.archivos).toHaveLength(1);
  });

  test('M22.15 - editar una incidencia LIGA los adjuntos que manda, en vez de perderlos', async ({ adminApi, adminTokens, playwright }) => {
    // El validator aceptaba `archivoIds` en el PUT desde siempre y el service los ignoraba: la
    // llamada daba 200, el archivo quedaba huérfano con `incidenciaId` en null —invisible en
    // la incidencia y por lo tanto nunca copiado a la tarea— y a la semana lo borraba el GC.
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: makeNombre('Editar con adjunto').nombre },
    }), 201);

    const archivoId = (await subirAdjunto(playwright, adminTokens.accessToken, 'tardio.png')).id;

    const r = await expectSuccess(await adminApi.put(`${APP_ENDPOINTS.incidencias}/${inc.data.id}`, {
      data: { titulo: 'Editada con adjunto', archivoIds: [archivoId] },
    }), 200);
    expect(r.data.archivos).toHaveLength(1);
    expect(r.data.archivos[0].nombreOriginal).toBe('tardio.png');
  });

  test('M22.16 - un adjunto sin binario NO se pierde en silencio: se nombra y el alta sigue', async ({ adminApi, adminTokens, playwright }) => {
    // El caso real de producción: la fila de `incidencia_archivos` existe y el binario no está
    // en el disco. Pasa si alguien lo borró a mano, o si se restauró la base sin restaurar
    // `storage/`.
    //
    // Antes `copiarArchivoATarea` devolvía null y el alta seguía como si nada: la tarea nacía
    // sin los archivos del cliente, el toast decía «Tarea creada» y nadie se enteraba. Era
    // indistinguible de «la incidencia no tenía adjuntos».
    const archivo = await subirAdjunto(playwright, adminTokens.accessToken, 'se-pierde.png');
    const inc = await expectSuccess(await adminApi.post(APP_ENDPOINTS.incidencias, {
      data: { clienteId, titulo: makeNombre('Binario perdido').nombre, archivoIds: [archivo.id] },
    }), 201);

    // Se borra el BINARIO y se deja la fila. Es la única forma de montar este estado: por API
    // no se puede, porque borrar un adjunto borra las dos cosas. Los tests ya tocan recursos
    // del backend directamente (`hardCleanup` va contra la base), así que es el mismo criterio.
    const binario = path.resolve(
      __dirname, '../../../backend',
      process.env.INCIDENCIAS_STORAGE_DIR || 'storage/incidencias',
      archivo.nombre,
    );
    await fs.unlink(binario);

    const r = await expectSuccess(await adminApi.post(`${APP_ENDPOINTS.incidencias}/${inc.data.id}/tarea`, {
      data: { listaId },
    }), 201);

    // 1. El alta NO se cae: una tarea sin un adjunto es mejor que no poder crear la tarea.
    expect(r.data.tareaId).toBeTruthy();
    // 2. Y NO dice que copió algo que no copió.
    expect(r.data.archivosCopiados).toBe(0);
    // 3. Lo que importa: el adjunto perdido se NOMBRA, con el motivo. Sin esto el archivo del
    //    cliente desaparece y el mensaje de éxito tapa el problema.
    expect(r.data.archivosNoCopiados).toHaveLength(1);
    expect(r.data.archivosNoCopiados[0].nombre).toBe('se-pierde.png');
    expect(r.data.archivosNoCopiados[0].motivo).toMatch(/binario/i);

    const tarea = await expectSuccess(await adminApi.get(`${APP_ENDPOINTS.tareas}/${r.data.tareaId}`), 200);
    expect(tarea.data.archivos).toHaveLength(0);
  });
});
