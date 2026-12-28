# Módulo `abonos` — cómo se calcula el precio

> Este doc cubre **el precio de un abono**: los tres tipos (`fijo`, `por_usuario`, `plan`), la
> tabla de precios y los cuatro caminos por los que un monto se puede mover. El resto del
> módulo —actualización masiva de precios, facturación mensual con montos congelados,
> anulación auditada— está en `CLAUDE.md` § Fase 2, y la emisión en el ERP en
> [`xubio.md`](xubio.md).

---

## La idea de una línea

**`tipo` dice cómo se LLEGA al precio; `abonos.precio` sigue siendo el precio.**

Todo lo que factura, suma o informa —el listado, el resumen, los totales por forma de
facturación, la grilla, la vista previa de facturación, el payload de Xubio— lee `precio` y no
sabe que los tipos nuevos existen. Los abonos escalonados calculan el número con
`calcularPrecio()` y lo guardan ahí.

Calcularlo al vuelo en cada lectura era la alternativa, y se descartó por dos motivos: obligaba
a reescribir siete consultas que hoy leen una columna, y hacía que el total de un mes ya
facturado dependiera de datos (la cantidad de usuarios, la tabla de precios) que para entonces
ya se movieron.

**Los abonos que ya existían quedaron todos en `fijo`**, que es exactamente lo que son. La
migración `0029` no mueve un solo monto.

---

## Los tres tipos

### `fijo`

Lo de siempre: un precio escrito a mano, en ARS o USD.

### `por_usuario`

Un precio **unitario** que depende de cuántas unidades tenga el cliente, con tramos y un mínimo
facturable.

```
cantidad contratada: 15        mínimo facturable: 5

  hasta   precio c/u
  ─────────────────
    10      USD 10
    20      USD  8
    —       USD  5        ← sin tope: atrapa cualquier cantidad por encima

  precio = 15 × 8 = USD 120
```

🔴 **El escalonado es PLANO, no progresivo** (decisión del negocio, 2026-12-28). El precio del
tramo que corresponde se aplica a **todos** los usuarios: 15 usuarios pagan 15 × 8 = 120, no
10×10 + 5×8 = 140. Es la regla que cambia todos los números del módulo y la que prueba
**M11.23**, que afirma los dos lados (`toBe(120)` y `not.toBe(140)`): un test que solo pidiera
«un número mayor a cero» no distinguiría las dos reglas.

⚠️ Como corolario del escalonado plano, **el total puede BAJAR al sumar una unidad**: con la
tabla de arriba, 20 usuarios pagan 160 y 21 pagan 105. No es un error de cálculo, es lo que
dice el acuerdo comercial; si algún día molesta, se arregla cargando los tramos de otra manera,
no cambiando la regla.

⚠️ **El `cantidadMinima` es un piso de FACTURACIÓN, no una validación.** Con mínimo 5 y 3
usuarios reales se le cobran 5, pero el abono guarda **3**: la cantidad real es el dato cierto y
el piso es una condición del contrato. Si fuera una validación, un cliente que se achica por
debajo del mínimo no se podría seguir facturando. El detalle legible lo dice —«5 usuarios × USD
10 (mínimo facturable)»— porque sin esa aclaración la línea parecería un error de carga.

⚠️ **Una cantidad que la tabla no cubre BLOQUEA** (400). No se cae al tramo más caro ni al más
barato: no hay precio acordado para esa cantidad, y elegir uno sería cobrarle al cliente un
número que nadie negoció. Para evitarlo, la última fila va sin tope.

### `plan`

Variantes negociadas con ese cliente, cada una con sus topes y su precio. El abono tiene **una
contratada**.

```
«cantidad» mide: Pedidos por mes      «importe» mide: Facturación mensual

  variante   cantidad    importe        precio
  ────────────────────────────────────────────
  Básico          500   $ 2.000.000    USD  50
  Pro           2.000   $10.000.000    USD 120   ← contratada
  Premium       5.000   — (sin tope)   USD 250

  precio = USD 120
```

Un plan puede usar solo la columna de cantidad, solo la de importe, o las dos: lo que no se usa
queda en null (= sin tope). Las **etiquetas** de las dos columnas se cargan por abono
(«Usuarios», «Sitios», «Conexiones», «Pedidos por mes», «Facturación mensual») porque dependen
del sistema que se esté comercializando.

---

## Dónde viven los tramos

🔴 **En cada abono, no en un catálogo.** No hay planes fijos ni una lista de precios por
sistema: cada abono se negocia con su cliente. Por eso `abono_tramos` tiene `abonoId`, las filas
nacen y mueren con su abono y nadie más las mira — que es también lo que hace seguro
**reemplazar el conjunto entero** al editarlo.

Una sola tabla sirve para los dos tipos escalonados porque tienen la misma forma; lo único que
cambia es qué significa el precio de la fila:

| tipo | la fila dice | el precio es |
|------|--------------|--------------|
| `por_usuario` | «hasta 10 usuarios» | **unitario**: se multiplica por la cantidad |
| `plan` | «Pro: hasta 2.000 pedidos y $10M» | el **total** del abono, tal cual |

Partirlas en dos tablas habría duplicado el ABM, los validators y el reemplazo transaccional
para ganar dos columnas que quedan en null.

⚠️ **`contratado` es una marca en la fila y no un `abonos.tramoId`.** Los tramos se editan
reemplazando el conjunto, así que un puntero desde el abono quedaría apuntando a una fila dada
de baja en cada edición. Con la marca, el conjunto nuevo llega ya diciendo cuál es la variante
contratada.

⚠️ **El cálculo NO usa la columna `orden`**, que es de presentación: ordena por el tope, con el
tramo sin tope siempre último. Si dependiera del orden de carga, una tabla con «más de 20»
arriba de todo facturaría todo al precio equivocado sin que nada lo avise.

---

## Los cuatro caminos a un monto

El precio de un abono nunca se escribe «de paso». Hay exactamente cuatro formas de moverlo y
**las cuatro dejan fila en `abono_actualizaciones`**, la bitácora con la que se audita cuánto se
le cobra a cada cliente.

| Camino | Endpoint | Capability | `tipo` de la fila | ¿Reinicia el reloj? |
|--------|----------|------------|-------------------|:---:|
| Aumento / revisión masiva | `POST /abonos/actualizar` | `abonos:actualizar-precio` | `porcentaje` / `cotizacion` | ✅ |
| Redefinir la tarifa | `PUT /abonos/:id/tarifa` | `abonos:actualizar-precio` | `tarifa` | ✅ |
| Cambiar la cantidad | `PUT /abonos/:id` | `abonos:update` | `cantidad` | ❌ |
| (el alta) | `POST /abonos` | `abonos:create` | — | — |

«El reloj» es `fechaUltimaActualizacion`, que marca el ciclo de **revisión** de precio (cada
`periodoMeses`) y alimenta los estados vencido/próximo/al día.

🔴 **Por qué un cambio de cantidad NO corre el reloj.** Sumar un usuario en marzo no significa
que la revisión anual ya se hizo. Si lo reiniciara, un abono al que se le tocan usuarios seguido
nunca aparecería en «por actualizar» — justo el abono que más se mueve sería el que nadie
revisa. Redefinir la tarifa **sí** lo corre: ahí el acuerdo con el cliente se volvió a negociar,
que es exactamente lo que el reloj mide. Lo cubren **M11.26** y **M11.29**.

### Qué NO entra por el PUT

`PUT /abonos/:id` descarta `precio`, `tipo`, `cantidadMinima` y `tramos`. El corte está en **dos
capas y cada una alcanza sola**: el validator no los declara (`matchedData` es la lista blanca
real) y `updateAbono` los destructura afuera igual, para que su contrato se sostenga si mañana
la llama otro camino.

⚠️ Al verificar esto con un test, tener presente que **hay que romper las DOS capas** para verlo
fallar: con una sola rota, la conducta sigue siendo correcta y M11.27 queda en verde. No es un
test flojo; es defensa en profundidad.

⚠️ **La `moneda` de un abono escalonado tampoco se cambia por el PUT, pero da 400 en vez de
ignorarse.** Los precios de la tabla están en ella y el redondeo final depende de cuál sea, así
que cambiarla sin recalcular dejaría el `precio` guardado y la tabla diciendo cosas distintas —
y el desfasaje aparecería recién el día que alguien sume un usuario. Se cambia desde
`PUT /abonos/:id/tarifa`, que recalcula.

### La actualización masiva, en los escalonados

El porcentaje se aplica a **cada fila de la tabla** y después se recalcula el total.

🔴 **Hay que escribir los precios nuevos de los tramos, no solo el total.** El total guardado
SALE de la tabla: si la tabla quedara vieja, el próximo recálculo —un usuario más, por ejemplo—
volvería a los precios anteriores y **deshacería el aumento sin que nadie lo note**. Lo cubre
**M11.30**, que después de aplicar el 10% suma un usuario y verifica que el precio salga de los
tramos nuevos.

⚠️ El porcentaje va sobre el precio de la fila con dos decimales, y el redondeo grueso
(`REDONDEO_ABONOS`) se aplica recién al **total** y solo en pesos. Redondear cada precio
unitario al múltiplo convertiría una tarifa de $8.500 por usuario en otra cosa; el total sí tiene
que caer redondo, como el de cualquier otro abono en pesos.

⚠️ En dólares el flujo normal pide el precio nuevo (`precioUsd`), y en un abono escalonado eso no
existe: no hay *un* precio, hay una tabla. Por eso ahí también se mueve por porcentaje, y **sin
porcentaje el aumento es de 0%** — el equivalente a «dejar el precio como está», que es el
default del flujo en dólares desde siempre. La cotización se registra igual.

---

## La regla vive en UN solo lugar

`calcularPrecio(abono, tramos, redondeo)` en `abono.service.js` es la fuente única. La usan el
alta, el cambio de cantidad, la redefinición de la tarifa y la actualización masiva.

Por eso existe **`POST /abonos/tarifa/calcular`** (`abonos:read`): una calculadora pura, sin
abono, que el formulario de alta llama en cada cambio para mostrar el precio. La alternativa era
reimplementar la regla en TypeScript, y dos copias del escalonado plano + el piso del mínimo +
el redondeo por moneda es exactamente cómo la pantalla termina prometiendo un número y la base
guardando otro.

Es un `POST` que no escribe (una tabla de precios no entra en una query string), así que el
catálogo del MCP lo declara con `soloLectura: true` — `verificarCatalogo()` no deja levantar el
backend si un método distinto de `GET` no declara que escribe o la excepción.

---

## Qué se congela al facturar

`facturaciones` guardaba cuánto salió; ahora guarda también **cómo se llegó a ese número**:

- `cantidad` — las unidades que se cobraron ese mes (ya con el piso aplicado).
- `detalle` — el texto legible: «15 usuarios × USD 8», «Plan Pro».

Sin eso, dentro de seis meses —con la cantidad y la tabla ya movidas— no hay forma de explicar
por qué un período salió 120 y el otro 125. Lo cubre **M11.31**, que después de facturar mueve
el abono y verifica que la facturación siga diciendo lo de su mes.

`detalle` es además el texto que viaja como **descripción de la línea** del comprobante de
Xubio, pegado a la descripción del abono: el producto de Xubio sigue saliendo del monto total,
así que sin ese texto la factura mostraría un número que el cliente no puede verificar contra lo
que tiene contratado.

---

## Xubio: qué cambia y qué no

🔴 **Nada de la regla del producto.** `producto.service.js` sigue buscando `«<base> <monto>»` por
nombre exacto, y el monto es `abonos.precio`, que ahora es el total calculado. Un abono por
usuario de 12 × USD 8 = 96 va a buscar «… 96» y, **si no existe, BLOQUEA la emisión** — decisión
del negocio, consistente con la regla de que sin mapeo completo no se factura. El portón nombra
exactamente qué producto buscó.

Para los montos que no justifiquen crear un producto en Xubio, el escape ya existía:
`abonos.xubioProductoId`, el override por abono, que gana sobre todo.

⚠️ La línea sigue mandando `cantidad: 1` y el total: los importes los calcula Xubio a partir de
`precio`, y mandar `cantidad: N` con el unitario haría que su total no coincida con el nuestro
por el redondeo. La cantidad real se cuenta en la descripción de la línea.

---

## El deadlock que encontró la suite completa

🔴 **Un `DELETE` que no matchea ninguna fila no es gratis.** `reemplazarTramos` hacía
`DELETE FROM abono_tramos WHERE abonoId = X` también al **crear**, donde por definición no hay
nada que borrar. En InnoDB ese DELETE vacío toma un gap lock **exclusivo** sobre el *supremum*
del índice `abono_tramos_abono_id` — el hueco «desde el último `abonoId` hasta el infinito»,
que es exactamente donde caen todos los abonos nuevos. Dos altas simultáneas lo toman las dos y
después cada una necesita su *insert intention* en ese mismo hueco: **deadlock**.

Medido: **9 de 12 altas en paralelo daban 500**. De a una andaba perfecto, y por eso los once
tests de la feature pasaron en su primera corrida — apareció recién al correr la suite entera.

El arreglo tiene dos mitades y las dos importan: **si no hay filas no se manda DELETE**, y si
las hay se borra **por clave primaria**, que toma locks de registro sobre esas filas y no gaps
del índice secundario.

⚠️ **El `retry` por deadlock de Sequelize no salva esto**: reintenta la consulta, pero la
transacción ya viene abortada por la base, así que el reintento falla con «rollback has been
called on this transaction».

⚠️ **El `catch` tapaba la causa.** Un `tx.rollback()` explícito sobre una transacción que la
base ya deshizo tira su propio error y **reemplaza al original**, así que el deadlock llegaba al
cliente como «Transaction cannot be rolled back because it has been finished with state:
rollback» — un mensaje que no nombra la causa ni dice dónde mirar. Por eso los tres rollbacks
del service van con `if (!tx.finished)`.

Lo cubre **M11.34**, que crea diez abonos **en paralelo a propósito**: un test secuencial no lo
ve. Verificado volviendo a poner el `DELETE` por `abonoId` — 8 de 10 fallan.

### El mismo mecanismo, en la facturación

El re-chequeo que protege de facturar dos veces el mismo período iba con un
`SELECT … FOR UPDATE` sobre `facturaciones`. Como lo normal es que ese período **todavía no
esté facturado**, no matcheaba nada y tomaba un gap lock sobre el índice `(anio, mes)`; el
INSERT de la línea siguiente necesitaba su *insert intention* en ese mismo hueco. Resultado:
dos facturaciones simultáneas de **abonos que no tienen nada que ver** se trababan entre sí.

Ahora el lock va sobre la fila del **abono**, por clave primaria. Serializa exactamente lo que
hay que serializar —dos intentos de facturar el MISMO abono y período— y deja pasar en paralelo
todo lo demás. La protección no se debilitó: medido con pedidos concurrentes de verdad y
`operationId` distintos (o sea, sin la red de la idempotencia), sin el lock aparece la
facturación duplicada; con él, nunca. Lo cubre **M11.35**.

⚠️ **Ese test tuvo que medirse para servir.** Dos trampas: los pedidos van por `fetch` y no por
`adminApi`, porque un `APIRequestContext` de Playwright **serializa** lo que sale de él y un
`Promise.all` sobre él no produce concurrencia real; y la cantidad está calibrada —sin el lock,
6 pedidos destapan el duplicado en 2 de 6 vueltas y 12 en 4 de 6—, así que van **cuatro vueltas
de doce**. La primera versión, con una vuelta de seis y por `adminApi`, pasaba en verde con el
lock sacado.

⚠️ **El mismo patrón vive en otros cuatro lugares del backend** y no se tocó en este cambio:
`empleado.service.js` (`EmpleadoArea`), `espacio.service.js` y `docEspacio.service.js` (las
matrices de accesos) y `trabajo.service.js` (`ServidorSitio`, que lo escriben los agentes de
varios servidores en paralelo — el más expuesto de los cuatro).

---

## Tests

| Test | Qué afirma |
|------|------------|
| **M11.23** | El escalonado es plano (120), no progresivo (140). Bordes inclusive y tramo sin tope |
| **M11.24** | El mínimo es piso de facturación: se cobran 5, el abono guarda 3 |
| **M11.25** | Una cantidad fuera de la tabla bloquea; sin tabla, también |
| **M11.26** | Cambiar la cantidad recalcula, deja fila `cantidad` con el salto, y **no** corre el reloj |
| **M11.27** | El PUT no toca tipo/mínimo/tramos; la moneda da 400 |
| **M11.28** | Plan: exactamente una variante contratada, y cada una con nombre |
| **M11.29** | `PUT /tarifa` reemplaza la tabla, anota `tarifa` y **sí** corre el reloj |
| **M11.30** | La masiva sube los tramos, no solo el total (verificado sumando un usuario después) |
| **M11.31** | La facturación congela `cantidad` y `detalle` |
| **M11.32** | El listado filtra por tipo; un tipo inválido da 422 y no devuelve todo |
| **M11.33** | Un alta sin `tipo` sigue siendo de precio fijo |
| **M11.U1-U4** | La pantalla MUESTRA el precio y el detalle, el piso se ve, la variante contratada es una sola y a 390px no se desborda |

Los cinco centrales (M11.23, .24, .26, .30, .31) se verificaron **rompiendo la regla a
propósito**: escalonado progresivo, mínimo ignorado, reloj corrido, tramos sin actualizar y
facturación sin snapshot — cada uno hizo fallar exactamente su test. Los de UI se verificaron
con el bug de leer el envelope un nivel de menos (el de la pantalla del conector): los cuatro
fallan, mientras `vue-tsc` y `npm run build` quedan en verde.
