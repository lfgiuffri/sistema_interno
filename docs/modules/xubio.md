# Módulo `xubio` — integración con el ERP

Estado: **Fase 3 (emisión)**. Conecta, mapea nuestras entidades contra las suyas, arma el
comprobante para que se pueda revisar y **lo emite**.

⚠️ **Dónde está cada cosa.** Este módulo tiene UNA pantalla: Administración → Xubio (conexión,
credenciales y mapeo). **La emisión no vive acá**: se dispara desde **Abonos → Facturar**,
porque facturar y emitir son una sola operación. No existe un `POST /xubio/emitir`; el camino de
escritura es `POST /abonos/facturar`. Un segundo endpoint para emitir sería exactamente la
separación que esta unificación vino a sacar.

⚠️ **Desde la fase 3 este módulo escribe en la empresa REAL de Xubio**, que no tiene ambiente
de pruebas. La escritura está encerrada en una sola función (`api.service.escribir()`: solo
POST, solo contra una lista blanca de paths) y detrás de una capability propia,
`xubio:emitir`, que no se otorga sola.

## El hallazgo que define el diseño: Xubio no tiene abonos en la API

La documentación navegable (`https://xubio.com/API/documentation/index.html`) renderiza los
recursos con JavaScript y no los sirve en el HTML. El spec real está en:

```
https://xubio.com/API/1.1/swagger.json      (OpenAPI 2.0 · 63 endpoints · 73 definiciones)
```

Buscando en **todo** ese documento: `abono`, `recurren`, `suscrip`, `plantilla`, `periodic`,
`renov` → **cero coincidencias**. El abono que se ve en la interfaz de Xubio es una función de
su aplicación, no de la API.

**Consecuencia**: no hay un «abono de Xubio» con el que aparear los nuestros. Lo que la API
expone es emitir comprobantes. Entonces el problema «N abonos nuestros = 1 abono de Xubio»
**no es un mapeo, es un agrupamiento en el momento de emitir** — y el módulo `abonos` ya
agrupa, porque `POST /abonos/facturar` recibe N abonos y congela N snapshots de un período.

```
Sistema Interno                            Xubio
──────────────────────────────             ──────────────────────────
abono (Cliente X · Hosting)   ┐
abono (Cliente X · Diseño)    ├──────────► 1 comprobante, 3 líneas
abono (Cliente X · SEO)       ┘            externalId = SI-2026-12-9-3
```

## Decisiones tomadas (2026-12-04)

| Qué | Decisión |
|-----|----------|
| ¿Quién emite? | **El Sistema Interno emite la factura en Xubio** |
| Clave de agrupación | **cliente + forma de facturación** |
| Moneda | **Todo se factura en ARS.** Los abonos en USD se convierten con la regla que ya existe (`precioEnPesos` + `REDONDEO_ABONOS`) |
| CUIT y datos fiscales | **Viven en Xubio**, no se replican acá. De este lado solo el `xubioClienteId` |
| CAE | **Queda en Xubio.** Hay clientes a los que no se les hace factura con CAE |
| Centro de costo | **Sale del ÁREA** del servicio (2026-12-09) |

## Lo que Xubio exige para emitir: 25 + 10 campos

`ComprobanteVentaBean` tiene **25 campos obligatorios** de 43, y cada ítem de
`transaccionProductoItems` tiene **10 obligatorios** de 14. La mayoría son referencias a
catálogos de Xubio que nosotros no tenemos. De dónde va a salir cada uno:

| Campo | Dónde | De dónde sale | Estado |
|-------|-------|---------------|--------|
| `cliente` | comprobante | mapeo cliente → Xubio | a mapear |
| `puntoVenta` | comprobante | **forma de facturación** | a mapear |
| `condicionDePago` | comprobante | **forma de facturación** (1=cta cte, 2=contado) | a mapear |
| `producto` | cada línea | mapeo servicio → producto de Xubio | a mapear |
| `centroDeCosto` | **cada línea** | servicio o área — **a definir** | a mapear |
| `iva` | cada línea | tasa del producto en Xubio | a mapear |
| `listaDePrecio`, `vendedor`, `deposito`, `provincia` | comprobante | configuración global | a mapear |
| `cotizacion`, `cotizacionListaDePrecio` | comprobante | 1 (todo en ARS) | resuelto |
| `tipo` | comprobante | 1 = Factura | resuelto |
| `externalId` | comprobante | `SI-{anio}{mes}-{clienteId}-{formaId}` | resuelto |
| `numeroDocumento` | comprobante | ¿lo asigna Xubio? | **a probar** |
| `cantComprobantesEmitidos`, `mailEstado` | comprobante | sin documentar | **a probar** |

⚠️ Los tres «a probar» el swagger los marca obligatorios pero **no los describe**. No se puede
deducir qué espera: hay que resolverlos contra la API antes de la primera emisión real.

`tienePeriodoServicio` + `fechaFacturacionServicioDesde/Hasta` existen y son justo lo que un
abono necesita.

## Dónde vive cada pieza del mapeo (Fase 1)

| Pieza | Columna | Por qué ahí |
|-------|---------|-------------|
| `cliente` | `clientes.xubioClienteId` | uno a uno |
| `producto` | `servicios.xubioProductoId` | una línea de la factura es un servicio |
| `centroDeCosto` | `areas.xubioCentroCostoId` | va en cada LÍNEA, y el servicio lo hereda de su área |
| `puntoVenta` | `formas_facturacions.xubioPuntoVentaId` | cada forma es una identidad fiscal distinta |
| `condicionDePago` | `formas_facturacions.xubioCondicionDePago` | 1 = cuenta corriente · 2 = contado |
| lista de precios, vendedor, depósito, provincia | `xubio_config` (fila única) | igual para todos los comprobantes |

**Por qué el centro de costo va en el ÁREA y no en el servicio**: el servicio ya tiene
`areaId` y lo hereda. Con 8 servicios en 2 áreas, mapear 2 cosas en vez de 8 es menos
superficie para que se desincronice. Si algún día hiciera falta más granularidad, agregar un
override por servicio es aditivo.

**Por qué el punto de venta va en la FORMA y no en el cliente**: las formas reales son cuatro
—SRL, los dos monotributos y la sucursal— y **cada una es una identidad fiscal** que factura
con su propio punto de venta. Es también la razón por la que un comprobante agrupa por
cliente + forma: dos abonos del mismo cliente con formas distintas no pueden ir juntos.

### El mapeo se guarda en LOTE

`PUT /xubio/mapeo/:tipo` recibe todas las filas y las aplica en UNA transacción. Un mapeo a
medias deja un conjunto que `/xubio/preparacion` da por bueno en parte y nadie sabe cuál
parte. `:tipo` es una lista cerrada y cada tipo tiene sus columnas whitelisteadas: sin eso, lo
que llega del navegador elegiría qué modelo y qué columnas se escriben.

⚠️ Un id en **`null` DESMAPEA**, y es una operación legítima: se apareó mal, o el producto se
borró en Xubio. Ojo con el validator — `optional({ nullable: true })` **no sirve**: saltea la
validación y el campo no entra en `matchedData`, así que el null se pierde y el endpoint
devuelve 200 sin hacer nada. Hay que usar `optional({ values: 'undefined' })` + un `custom`
que acepte null. Lo cubre **M26.11**.

⚠️ **Guardar un mapeo NO valida contra Xubio.** Validar exigiría una llamada por fila y
dejaría la pantalla inusable con 56 clientes. La pantalla ofrece los ids desde los catálogos
reales; un id borrado allá figura acá como mapeado hasta que falle la emisión.

### Al guardar hay que APLICAR el valor sobre la fila local

La pantalla muestra, por cada select, el valor **pendiente** si lo hay y si no el de la fila.
Al guardar limpia los pendientes — así que si el store no actualiza la fila local, el select
cae de vuelta al valor viejo y **se ven todos en «sin mapear» aunque el guardado haya salido
bien**, hasta recargar la vista. Fue un bug real.

`guardarMapeo` parchea las filas en memoria con lo que se guardó, en vez de volver a pedir
`/xubio/mapeo`: esa llamada trae de nuevo los 8 catálogos de Xubio (en serie, porque su API no
documenta rate limit) y el servidor ya confirmó qué quedó guardado. Sí se recarga
`/xubio/preparacion`, que es una consulta local.

⚠️ **Para reproducirlo hace falta partir de un valor DISTINTO.** Si la fila ya tenía el mismo
valor que se elige, el síntoma no aparece: al limpiar los pendientes el select cae al valor de
la fila, que casualmente es el correcto. El primer test que escribí pasaba con el bug puesto
justamente por eso — y un test que no falla con el bug no prueba nada.

### Los selects son un combobox con buscador, no un `<select>` nativo

`components/shared/SelectBuscable.vue`. Con 114 clientes de Xubio, el desplegable nativo obliga
a recorrerlos a ojo: su salto por teclado matchea el **principio** del texto, y acá los nombres
son razones sociales («ACTO MEDICO SA»), así que tipear «acto» funciona pero «medico» no
encuentra nada. El componente busca **parcial, sin acentos y por palabras sueltas en cualquier
orden** — «cortineria» encuentra «ALCIDES OSCAR VOLPI (La Cortinería)», que es justamente el
caso de buscar por el nombre comercial cuando el registro está a nombre de una persona.

No acepta texto libre: el input es un filtro y solo se puede elegir de la lista. Un id mal
tipeado acá termina en una factura al cliente equivocado. Pinta como mucho 50 resultados y
dice cuántos quedaron afuera — si no, el que falta parece no existir.

⚠️ **Hay UN input siempre, no un botón que se cambia por un input al abrir.** La primera
versión intercambiaba los dos elementos con `v-if` y **no abría nunca**: al hacer clic, el
botón se desmontaba, su `focusout` salía con `relatedTarget` en null y el handler cerraba el
desplegable en el mismo tick en que se había abierto. No había error en consola ni en
`vue-tsc`; el HTML quedaba idéntico antes y después del clic. Solo se ve manejando un navegador
de verdad, y por eso quedó cubierto por **M26.U1** (`e2e/tests/ui/`), que es el único test de
UI del módulo.

⚠️ El input escucha `focus` **y** `click`. Después de apretar Escape el foco no se mueve, así
que el clic siguiente no dispara `focus` y sin el segundo handler el desplegable quedaba
trabado cerrado. Ese es el camino que verifica la última parte de M26.U1 — con un clic simple
los dos handlers se tapan entre sí y el test no distinguiría cuál falta.

### Las sugerencias no se aplican solas

`/xubio/mapeo` trae sugerencias por nombre normalizado, pero **solo las coincidencias ÚNICAS**
y la pantalla las deja como cambio PENDIENTE: una persona revisa y guarda. Las ambiguas (más
de un candidato con el mismo nombre) las resuelve alguien. Aceptar una ambigua
automáticamente es cómo se termina facturando al cliente equivocado.

### `/xubio/preparacion` funciona sin credenciales

Los conteos del mapeo son datos NUESTROS y salen aunque Xubio esté caído. Solo las sugerencias
por nombre necesitan su API, y degradan solas con el motivo a la vista. La parte que más se
mira —«¿cuánto falta mapear?»— no puede depender de que responda un tercero.

## Las tres limitaciones que condicionan todo

1. **No hay ambiente de pruebas.** La doc de Xubio lo dice sin vueltas: *«los cambios
   impactarán sobre la empresa del token, o sea que si eliminas un Cliente, ese cliente se
   eliminará realmente»*. Por eso la Fase 0 es de solo lectura y `llamar()` tiene un **guard
   explícito** que rechaza todo lo que no sea `GET`: lo que impide un accidente es que no haya
   camino, no que esté documentado que no lo hay.
2. **No se puede buscar un comprobante por `externalId`.** `GET /comprobanteVentaBean` solo
   filtra por `fechaDesde`/`fechaHasta`. La protección contra duplicados tiene que ser
   **nuestra**: guardar el `transaccionid` que devuelve el POST en la misma transacción que la
   facturación. Y si Xubio rechaza un `externalId` repetido es algo **a probar**, no a suponer.
3. **No hay rate limit documentado.** Por eso `resumenCatalogos()` recorre los catálogos **en
   serie**: doce pedidos simultáneos es la forma de descubrirlo de la peor manera.

## Autenticación

OAuth2 `client_credentials`:

```
POST https://xubio.com/API/1.1/TokenEndpoint
  Authorization: Basic base64(client-id:secret-id)
  Content-Type: application/x-www-form-urlencoded
  grant_type=client_credentials
→ { access_token, token_type: "Bearer", expires_in: "3600" }
```

⚠️ **`expires_in` llega como STRING.** Sin el `Number()`, la suma concatena y el token «vence»
dentro de milenios: no se renovaría nunca.

⚠️ **Un token vencido NO da 401.** La doc muestra que la respuesta es un cuerpo
`{"error":"invalid_token","error_description":"token died"}`. Por eso `llamar()` revisa el
CUERPO y no solo el status — mirar el status alcanzaría para no enterarse nunca. Renueva y
reintenta **una vez**: si el token recién emitido también muere, el problema es otro y
reintentar en bucle solo escondería la causa.

Las credenciales viven **cifradas en el vault** (`xubio_client_id`, `xubio_secret_id`,
AES-256-GCM). Nunca aparecen en un mensaje de error.

⚠️ `vaultDelete` es **soft-delete** (convención del proyecto): desconectar deja el secreto
cifrado en la tabla con `deletedAt`. Si hiciera falta que desaparezca de verdad, es un cambio
al vault y afecta a todos los secretos, no solo a estos.

## Capabilities

| Capability | Para qué |
|------------|----------|
| `xubio:read` | Estado, catálogos, conciliación, vista previa y el historial de emisiones |
| `xubio:config` | Cargar o borrar las credenciales, y escribir el mapeo |
| `xubio:emitir` | **Emitir comprobantes en el ERP real** (al facturar) y resolver una emisión trabada |

Son tres y no una porque son decisiones distintas. Quien carga las credenciales elige **contra
qué empresa de Xubio** trabaja todo el sistema, y eso decide a quién se le factura: no es lo
mismo que leer un listado. Y emitir es irreversible —un comprobante no se edita ni se borra, se
corrige con una nota de crédito y para entonces el número fiscal ya salió—, que es el mismo
criterio por el que `servidores:deploy-config` está separada de `servidores:deploy-ejecutar`.

⚠️ **`xubio:emitir` no se otorga sola.** No hay migración que la reparta: al desplegar solo la
tiene el rol Administrador por el comodín `*`, y se asigna a mano desde Roles. Es deliberado —
el objetivo era poder restringirla—, igual que con `tareas:analisis`.

El historial (`GET /xubio/emisiones`) va con `xubio:read` y no con `xubio:emitir`: mirar qué se
emitió es parte de preparar el mes siguiente, y esconderlo detrás de la capability de emitir
dejaría ciego justo a quien revisa. Resolver una emisión trabada, en cambio, decide el
desenlace de un acto fiscal: eso es emitir.

## Endpoints

```
GET    /xubio/estado                    ¿hay credenciales? ¿el token sale? ¿qué empresa es?
PUT    /xubio/credenciales              guardar Client ID + Secret ID        (xubio:config)
DELETE /xubio/credenciales              desconectar                          (xubio:config)
GET    /xubio/catalogos                 conteo de cada catálogo
GET    /xubio/catalogos/:nombre         el contenido de uno
GET    /xubio/conciliacion/clientes     nuestros clientes vs los de Xubio
GET    /xubio/conciliacion/servicios    nuestros servicios vs sus productos
GET    /xubio/preparacion               qué falta para poder emitir
GET    /xubio/mapeo                     lo nuestro + catálogos de Xubio + sugerencias
PUT    /xubio/mapeo/:tipo               aplica un mapeo en lote              (xubio:config)
GET    /xubio/config                    configuración global del comprobante
PUT    /xubio/config                    la guarda                            (xubio:config)
POST   /xubio/validar-emision           EL PORTÓN: ¿se puede facturar este lote?
GET    /xubio/emisiones                 historial de lo emitido
GET    /xubio/emisiones/:id             el payload que se mandó y la respuesta
PATCH  /xubio/emisiones/:id/resolver    destraba una emisión en duda         (xubio:emitir)
```

Escribir el mapeo pide **`xubio:config`**, la misma que las credenciales: las dos son
«configurar la integración». No se creó una capability nueva a propósito — una capability
nueva nace sin que NADIE la tenga, y ya pasó con `tareas:analisis`.

Pantalla: **Administración → Xubio (ERP)** (`views/xubio/XubioPage.vue`).

`:nombre` es una **lista blanca** contra `CATALOGOS`, no un path libre: sin eso el endpoint
sería un proxy abierto a cualquier recurso de Xubio, eligiendo el path quien llama.

## La conciliación: por qué el apareo por nombre exacto no alcanzaba

**Los dos sistemas guardan cosas distintas.** Xubio tiene la razón social fiscal; el Sistema
Interno, el nombre comercial:

| Sistema Interno | Xubio |
|---|---|
| `Acto Medico` | `ACTO MEDICO SA` |
| `BH` | `BH Complementos` |
| — | `ALCIDES OSCAR VOLPI (La Cortinería)` |

Medido contra los datos reales (56 clientes nuestros, 114 en Xubio), el apareo por nombre
exacto normalizado daba **3 de 56**. Una ayuda que no ayuda.

`clavesDe()` indexa cada nombre bajo varias claves: el nombre normalizado, el nombre **sin
sufijo societario** (`s a`, `srl`, `sas`…) y el **texto entre paréntesis**, que en Xubio suele
ser el nombre comercial. Con eso: **37 de 56**.

| Estrategia | Únicas | Ambiguas | A mano |
|---|---|---|---|
| exacto normalizado | 3 | 0 | 53 |
| + sin sufijo societario | 19 | 0 | 37 |
| + texto entre paréntesis | 21 | 1 | 34 |
| **las dos (implementada)** | **37** | **1** | **18** |
| «contiene» (medida, NO implementada) | 43 | 1 | 12 |

⚠️ **Esto revisa una decisión anterior.** La primera versión comparaba solo por nombre exacto,
con el argumento de que equiparar «Acme SA» con «Acme» es el acierto que un día factura al
cliente equivocado. Ese argumento vale para **aplicar** un apareo solo; no para **sugerirlo** —
y las sugerencias nunca se aplican solas: quedan como cambio pendiente que una persona revisa
y guarda.

Las dos transformaciones que sí se hacen son **determinísticas y explicables**: quien ve la
sugerencia la verifica de un vistazo. El apareo por «contiene» mediría 43, pero ahí el
candidato ya no se verifica así de rápido («BH» está dentro de «BH Complementos» y de
cualquier razón social con esas letras). Seis filas más no pagan esa diferencia.

Siguen sin aplicarse solas **las ambiguas**: más de un candidato es trabajo de una persona.

## El producto de cada línea NO es un mapeo

Esto corrige un supuesto de la Fase 1. Leer una factura real (`A-00002-00001360`, 8 líneas)
mostró que **Xubio tiene un producto por servicio + MONTO EN DÓLARES**, y encima duplicado con
y sin IVA:

```
Abono Desarrollo Sitio web          ← el base
Abono Desarrollo Sitio web 80
Abono Desarrollo Sitio web 100
Abono Desarrollo Sitio web 150
Abono Desarrollo Sitio web 200 …     (50, 110, 120, 130, 180, 300, 500)
```

Esa factura usa **cinco productos distintos**, y cuatro de sus líneas son del mismo servicio
(E-commerce). O sea que el producto es función de (servicio, precio), no de (servicio). Con el
mapeo 1:1 de la Fase 1, las siete líneas de E-commerce habrían salido con el genérico y la
factura habría dejado de parecerse a las que la empresa emite hoy.

También quedó claro que **las líneas son una por ABONO, no una por servicio** (con la
descripción del abono: «Amayra», «Wilson», «Berkana»), al revés de lo que decía esta doc.

### La regla, en `producto.service.js`

1. Si el abono tiene **`xubioProductoId`**, ése gana. Es el escape, y no se discute: alguien lo
   eligió a mano.
2. Si el abono está en **USD** → se busca por nombre EXACTO `«<base> <monto>»`.
3. Si el abono está en **ARS** → el producto base tal cual. El tier es un monto en dólares y un
   abono en pesos no tiene cuál; así lo factura la empresa hoy (líneas «Wilson» y «Amayra (SEM)»
   de esa misma factura).

`servicios.xubioProductoId` no se tira: pasa de ser «el producto» a ser **la raíz del nombre**.

⚠️ **Nombre EXACTO, nunca «contiene».** «Abono Desarrollo Sitio web 10» es prefijo de «… 100» y
«… 110»: con una búsqueda laxa, un abono de USD 10 se facturaría como uno de USD 100.

⚠️ **Si el producto no existe, BLOQUEA; no cae al base.** El genérico es otro precio y otra
línea en los reportes de ellos. Es un caso real: «Abono Desarrollo Sitio web 50» no existe (sí
su variante «50 SIN IVA»), y ese abono es justamente uno que hoy no se factura.

### El IVA sale de la forma de facturación

Regla del negocio: **si el punto de venta no es WEBSERVICES, el producto que va es el «SIN
IVA»**. En Xubio cada abono existe duplicado («Abono Desarrollo Sitio web 100» y «… 100 SIN
IVA») y son productos distintos. No es un caso de borde: hoy **30 de los 69 abonos activos**
salen por una forma que no es la SRL.

Se agrega como paso 4 de la regla: al nombre compuesto se le suma `« SIN IVA»`.

⚠️ **La bandera vive en `formas_facturacions.facturaConIva`, no se deduce comparando el nombre
del punto de venta contra «WEBSERVICES».** Dan lo mismo hoy, pero ese nombre vive en Xubio: si
alguien lo renombra, todas las facturas se darían vuelta en silencio y el error se vería recién
en la factura emitida. Además la forma de facturación YA es la identidad fiscal del sistema, que
es lo que determina el IVA — el punto de venta es consecuencia de eso, no la causa. La migración
`0022` siembra el dato con la realidad de hoy y de ahí en más es explícito y editable.

⚠️ **`facturaConIva` NO admite null.** Una forma lleva IVA o no lo lleva; un tercer estado
habría que resolverlo adivinando al emitir. Un abono SIN forma de facturación bloquea con ese
mensaje, en vez de asumir que lleva IVA.

⚠️ **El bug que esto escondió**: la primera versión comparaba `forma.facturaConIva === false`.
Las consultas van con `raw: true` y ahí el conector de MariaDB devuelve el TINYINT(1) como
**número** (`0`/`1`), así que `0 === false` es falso, el sufijo no se agregaba nunca y las 30
líneas sin IVA se habrían facturado CON IVA. No había error ni aviso: la factura salía con el
producto equivocado. Se ve midiendo —«¿cuántas líneas resolvieron sin IVA?» daba cero—, no
leyendo el código.

⚠️ **No todos los tiers tienen variante SIN IVA** (existen hasta 200; 300 y 500 no, y de
Marketing solo «Digital»). Eso no es un agujero de la regla: es un producto que hay que crear en
Xubio, y el portón lo nombra diciendo qué nombre exacto buscó.

### La provincia sale del CLIENTE, y no se guarda

No es global: un cliente de Rosario factura «Santa Fe» y uno de CABA factura «Ciudad Autónoma de
Buenos Aires». Y no hace falta replicarla, porque **el `clienteBean` de Xubio ya la trae**
(`provincia: {id, nombre}`): se lee de ahí al emitir, igual que los CUIT. Un dato duplicado es un
dato que se desincroniza.

Por eso `xubio_config.provinciaId` se **eliminó** (migración `0022`) junto con su selector: una
configuración que se puede cargar y que el sistema ignora es peor que no tenerla.

Lo que sí se valida, en la capa profunda, es que el cliente mapeado tenga provincia **allá**
(pieza `provinciaCliente`). Medido: **6 de los 56 clientes no la tienen** (BH, PLD, Smile Pack,
Decormagic, Sunsun Market, Luco). Es **advertencia y no bloqueante** por dos razones: entra en el
mismo tier de «el swagger lo pide pero no está verificado», y es plausible que Xubio la complete
sola desde el cliente al recibir el POST — que es exactamente lo que haríamos a mano. Lo resuelve
la factura de prueba; promoverla es cambiar `nivel` en un lugar.

**Medición contra la factura real**: la regla acierta en los 7 renglones que tienen referencia.
Los dos desvíos no son fallas de la regla — uno es una diferencia de datos (el abono «Lesedife»
figura en USD 150 en el sistema y Xubio facturó USD 200) y el otro es el USD 50 que bloquea bien.

### Dos capas de validación, y por qué

La capa **local** mira solo nuestras columnas y no habla con nadie: es la de `/xubio/preparacion`,
que a propósito funciona sin credenciales. La capa **profunda** (`profundo: true`) resuelve
además el producto de cada línea, lo que exige el catálogo de Xubio.

La emisión usa SIEMPRE la profunda (`exigirMapeoCompleto`). La pantalla de mapeo, nunca: si no,
«¿cuánto me falta mapear?» —lo que más se mira— dejaría de contestarse con Xubio caído. Por eso
la pieza local se llama **`productoBase`** y la profunda **`productoLinea`**: son dos cosas
distintas sobre el mismo concepto, y `productoBase: 3/3 OK` leído como «no falta nada» es
exactamente lo que engañaba antes.

## El portón: si falta mapear, no se factura

**Regla del negocio, innegociable.** Un comprobante emitido con un dato mal no se corrige
editándolo: hay que hacer una nota de crédito, y para entonces el número ya salió. Entre no
facturar hoy y facturar mal, no facturar gana siempre.

`validacion.service.js` es ese portón, y vive en el **servidor**: la pantalla lo muestra, pero
la emisión de la Fase 3 va a llamar a **la misma función** (`exigirMapeoCompleto`, que lanza
409 en vez de devolver un booleano, para que el camino de escritura no pueda olvidarse de
mirarlo). Una validación que solo vive en el frontend es una sugerencia, no un portón. Y
`/xubio/preparacion` llama a la misma función: si fueran dos, la pantalla podría decir «listo»
mientras la emisión rechaza, y nadie sabría a cuál creerle.

### Se acota al lote

`POST /xubio/validar-emision` acepta `abonoIds`. Con ellos revisa **solo lo que esos abonos
tocan**; sin ellos, todo lo activo. Exigir los 56 clientes mapeados para poder facturarle a 10
sería un portón que no se abre nunca. Por eso el informe dice `cliente 36/50` y no `42/56`:
cuenta los clientes **con abonos activos**, que son los únicos que pueden aparecer en una
factura.

### Dos niveles, y la diferencia importa

| Nivel | Piezas | Qué hace |
|---|---|---|
| **bloqueante** | `cliente`, `producto`, `centroDeCosto`, `puntoVenta`, `condicionDePago` | Cierra el portón: sin esto no se puede ni armar el payload |
| **advertencia** | `listaDePrecio`, `vendedor`, `deposito`, `provincia` | Avisa, no bloquea |

⚠️ **Por qué esos cuatro son advertencia y no bloqueante.** El swagger los marca `required`,
pero su lista **no es confiable**: incluye 25 de 43 campos, entre ellos
`cantComprobantesEmitidos` y `mailEstado`, lo que delata una generación automática desde el
bean de Java y no una curaduría. Y el dato que decide: **la empresa factura hoy desde la
interfaz de Xubio sin ningún vendedor cargado** —su endpoint ni siquiera responde—, así que al
menos ése no puede ser obligatorio de verdad.

**Esto se resuelve con UNA factura de prueba, no discutiendo el swagger.** Xubio no tiene
ambiente de pruebas, así que esa prueba va a ser contra la empresa real y hay que hacerla a
propósito, una vez, antes de la primera emisión masiva. Si resulta que sí los exige, mover una
pieza de `advertencia` a `bloqueante` es cambiar una palabra en `PIEZAS_GLOBALES`.

### Un servicio sin área es su propio bloqueante

El centro de costo sale del área, así que un servicio sin área no tiene de dónde sacarlo. Se
reporta como pieza aparte (`servicioSinArea`) para que el mensaje diga qué hacer —asignarle un
área— y no «mapeá el centro de costo» sobre algo que no existe.

### Lo que falta se nombra, no se cuenta

Cada pieza trae `faltantes` con los **nombres**: «falta mapear Doccia» se puede accionar,
«faltan 3 clientes» obliga a ir a buscar cuáles. Tests **M26.12 a M26.14**.

## Trampas de la API que costaron un diagnóstico

### El punto de venta decide CON QUÉ ENDPOINT se crea la factura

**La causa real del 401 de la primera emisión.** El cuerpo lo dijo: «Este recurso sólo admite
la creación de facturas con punto de venta editable-sugerido». La
[guía de la API de Xubio](https://ayuda.xubio.com/es-ar/como-facturo-con-la-api/) lo confirma:

| Si el punto de venta numera… | la factura se crea con | el número de comprobante |
|---|---|---|
| **Automático** | `POST /facturar` | lo pone Xubio — **no se manda** |
| **Manual (editable sugerido)** | `POST /comprobanteVentaBean` | lo manda quien llama |

Mandar todo por `/comprobanteVentaBean` —lo que hacía la primera versión— fallaba **justo en el
punto de venta electrónico**, que es el que emite las 53 de 53 facturas con CAE de la empresa.

Cómo están los cuatro puntos de venta mapeados hoy:

| Punto de venta | Formas | `modoNumeracion` | `factElectronicaConXB` | Facturas reales / con CAE |
|---|---|---|---|---|
| WEBSERVICES | SRL | 1 (automático) | 1 | 53 / **53** |
| Sucursal 10 | Sucursal | 2 (manual) | 0 | 27 / 0 |
| MT Leo | Monotributo Leo | 2 (manual) | 0 | 14 / 0 |
| MT Santiago | Monotributo Santi | 2 (manual) | 0 | 6 / 0 |

⚠️ **El valor de `modoNumeracion` no se adivina**: los datos de esta cuenta lo traen como `"1"`
y `"2"`, mientras que el ejemplo de la guía lo muestra como el string `"automatico"`. Se
reconocen las dos formas y **un valor desconocido NO se asume: bloquea**. Equivocarse acá no da
un error, da una factura creada por el camino que no era.

### El número de comprobante: Xubio en un endpoint, nosotros en el otro

`POST /facturar` numera solo. `POST /comprobanteVentaBean` contesta **«Falta indicar el número
de comprobante»** — probado contra la empresa real, no deducido.

Y **no se puede esquivar cambiando la configuración**: la ayuda de Xubio dice que «si el punto
de venta ha sido utilizado, este no puede ser editado o eliminado, si deseás hacerlo, deberás
eliminar todos los comprobantes de venta previamente cargados». Los tres puntos de venta
manuales tienen 47 facturas entre ellos, así que su modo de numeración es inamovible.

Eso nos convierte en **la autoridad de numeración de esas series**, que es una responsabilidad
fiscal. `numeracion.service.js` existe para que no sea una adivinanza:

| Parte de `A-00010-00000559` | De dónde sale | Si no se puede |
|---|---|---|
| `A` / `B` | el historial del cliente en ESE punto de venta; si no tiene, su categoría fiscal | no se emite ese comprobante |
| `00010` | el campo `puntoVenta` del punto de venta en Xubio | ídem |
| `00000559` | el último de esa serie en Xubio, **+1** | ídem si la serie no tiene historial |

⚠️ **Nunca arranca una serie en 1.** Si no hay ningún comprobante previo de esa serie no se
inventa el primero: un correlativo arrancado donde no correspondía no se corrige con una nota
de crédito. Y **el lote no se frena por uno**: el comprobante que no se puede numerar se saltea
con su motivo, los demás salen.

**Que el listado tenga tope no rompe esto.** `GET /comprobanteVentaBean` solo filtra por fechas,
no pagina y devuelve 100 filas — pero se verificó que ese tope trae **las más recientes**:
pidiendo el año entero, seis meses o solo diciembre, los máximos de cada serie dan exactamente
lo mismo. Por eso alcanza con una ventana de meses.

**La letra está medida, no deducida de la teoría.** Contra las 100 facturas reales:

```
Consumidor Final      @ 00010 → B×6
Monotributista        @ 00010 → A×4
Responsable Inscripto @ 00002 → A×53   @ 00010 → A×17   @ 00011 → A×14   @ 00012 → A×6
```

Se prefiere siempre el historial del cliente concreto por sobre la regla por categoría: la
regla es un resumen de lo observado, el historial es lo que efectivamente se le facturó a esa
persona. Medido sobre los 30 abonos activos de numeración manual: **25 por historial, 0
ambiguos**, y los 5 restantes son Responsable Inscripto, categoría con 90 observaciones y todas
A.

Verificado de punta a punta sobre el padrón completo: 50 comprobantes, 25 automáticos y 25 a
numerar, las cuatro series continúan desde el último real (`A-00010` venía en 558 → arranca en
559) y los números de cada serie salen **consecutivos y sin repetir** dentro del lote. Lo
cubren **M26.33** (cada endpoint con su regla) y **M26.34** (consecutivos, sin saltos ni
repetidos).

El número se muestra en la vista previa **con el origen de la letra**, porque «A» a secas no se
puede auditar. Se recalcula al emitir, para que una factura cargada a mano en el medio no deje
el lote pisando números.

Lo único que la pieza `puntoVentaEmitible` bloquea, entonces, es un **modo de numeración que no
se reconoce**: ahí no se sabe por qué endpoint mandarla, y elegir uno por descarte es lo que
originó todo esto. Su mensaje no manda a «completar el mapeo» —el punto de venta ESTÁ mapeado—
sino a revisar la configuración en Xubio.

### El CAE es un segundo llamado, y sin él la factura no vale

Lo que devuelve el endpoint de alta «impacta en tu contabilidad, pero todavía no tiene validez
fiscal» (palabras de Xubio). El CAE se pide aparte: `POST /solicitarCAE` con `transaccionId` o
`externalId`.

Por eso la emisión tiene **dos pasos** y el resultado distingue `emitido` de
**`emitido_sin_cae`**, que se cuenta aparte en el resumen: sumarlo a «emitidos» daría por
cerrado algo que no lo está. Si el CAE falla, la fila queda con `nota` = «EMITIDA SIN CAE: …» y
**reintentar la emisión pide el CAE en vez de saltear el comprobante** — si no, la única salida
sería pedirlo a mano en Xubio y el módulo dejaría facturas a medio emitir para siempre.

### Los importes los calcula XUBIO

La línea manda `producto`, `cantidad` y `precio`. **Importe, IVA y total no se envían.**
Mandárselos es pelearle el cálculo al que después emite el CAE, y si no coinciden gana el suyo
igual.

Nuestros números siguen a la vista en la vista previa, y la emisión **compara** el
`importetotal` que devuelve Xubio contra el nuestro: si difieren, lo dice en el resultado. Ése
es ahora el control que avisa —el mismo día— que la deducción del producto o del IVA está mal;
sin él, el error se descubriría en el resumen de cuenta del cliente.

⚠️ Esto deja sin efecto dos conclusiones anteriores de esta doc, que salieron de leer facturas
reales en vez de la guía: que `montoExento` va en 0 (ahora directamente no se manda) y que el
IVA sale de la `tasaIva` del producto (sigue siendo cierto **conceptualmente** —de ahí depende
qué producto se elige, con IVA o «SIN IVA»— pero el número lo calcula Xubio).

### Lo que la guía cerró de las preguntas abiertas

- **`externalId` es único del lado de Xubio**: «No se puede repetir: si mandás uno ya usado, el
  alta se rechaza». Era algo marcado como «a probar, no a suponer», y queda confirmado. Nuestro
  índice UNIQUE sigue siendo la primera barrera, porque corta antes de salir a la red.
- **Rate limit**: hasta 50 llamados simultáneos con el mismo token, sin tope por minuto ni por
  día. Los catálogos se siguen recorriendo en serie igual, por simplicidad.
- **Campos obligatorios reales**: `cliente`, `puntoVenta`, `tipo`, `fecha`, `condicionDePago`
  (+ `fechaVto` si no es contado) y, por línea, `producto`, `cantidad`, `precio`. O sea **5 + 3**,
  no los «25 + 10» que declara el swagger. Una confirmación más de que su lista de `required`
  no es confiable.

### Cache de catálogos: 60 segundos, y es por consistencia

`traerCatalogo` cachea en memoria por un minuto. La velocidad es el motivo menor —medido,
`/xubio/mapeo` pasó de **15,7 s a 0,23 s**, y los 30 s de timeout de Playwright se agotaban al
correr la suite entera, con un síntoma («Request context disposed») que no se parece a la causa.

El motivo fuerte es otro: una sola emisión traía el catálogo de productos **dos veces** —una la
validación del portón y otra el armado del comprobante—, así que alguien que tocara un producto
en Xubio entre las dos hacía que el portón validara una cosa y se emitiera otra. Con el cache,
la validación y el payload miran el mismo catálogo. Se vacía al cambiar o borrar las
credenciales, porque ahí cambia la EMPRESA.

### El 401 de la emisión: `"vendedor": null` no es lo mismo que no mandar `vendedor`

El primer intento real de emitir devolvió **401 en `POST /comprobanteVentaBean`**, con todos
los ids del payload verificados contra los catálogos y **sin crear nada** (comprobado listando
el rango de fechas después).

Lo que lo destrabó fue mirar el **detalle** de un comprobante real
(`GET /comprobanteVentaBean/{transaccionid}`) y no el listado: el listado es una proyección y
esconde la mitad de los campos. En el detalle, un comprobante real **no trae la clave
`vendedor` en absoluto**. Nosotros mandábamos `"vendedor": null` — y el único recurso de toda
la API de Xubio que responde 401 es justamente `/vendedorBean`, con un stack trace de Java, o
sea un error funcional disfrazado de problema de auth.

La corrección es general y además es la higiene correcta: a una API que modela entidades se le
**omite** lo que no se tiene, no se le manda un hueco (`sinNulos()` en `armado.service.js`,
aplicado al comprobante y a cada línea). Lo cubre **M26.30**.

⚠️ Esto revisa una conclusión anterior de esta misma doc. Se había razonado que `vendedor` no
podía ser obligatorio «porque el comprobante real no lo trae ni como clave», mirando el
LISTADO. El dato es correcto —tampoco está en el detalle— pero el razonamiento era frágil: el
listado tampoco trae `transaccionProductoItems`, `cbuinformada` ni `cantComprobantesEmitidos`,
que sí van en el POST. «No viene en el GET» no prueba «no va en el POST».

### El status HTTP de Xubio MIENTE, y el motivo vive en `description`

Medido contra `GET /vendedorBean`, que responde **HTTP 401**:

```json
{ "error": "No se pudo completar la operación. - FunctionalException",
  "description": "El nombre o apellido no fue encontrado.",
  "codeResponse": "400",
  "stackTrace": [ … ] }
```

Tres cosas, y ninguna es obvia:

1. **El 401 no es un problema de autenticación.** El mismo token anda en todo lo demás. Es un
   error FUNCIONAL que Xubio devuelve con el código equivocado. El código que de verdad quiso
   mandar está en **`codeResponse`**, y es el que `ejecutar()` usa para el `statusCode` — hacer
   pasar por «revisá las credenciales» un dato mal mandado manda a buscar donde no es.
2. **El motivo está en `description`**, que no es ninguna de las claves habituales: `message`
   viene en `null` y `error` trae solo el nombre de la excepción.
3. **El `stackTrace` hay que tirarlo.** En la serialización de Java los frames van ANTES que
   `message`, así que cualquier recorte por largo se come justo lo que explica el fallo — y son
   2 KB de `org.glassfish.jersey…` que no dicen nada del payload. Se conserva el PRIMER frame,
   que sí sirve: dice en qué método de Xubio explotó.

Resultado: en vez de «Xubio respondió 401», el registro y la pantalla muestran

```
El nombre o apellido no fue encontrado. · No se pudo completar la operación. - FunctionalException
· codeResponse 400 · en app.nexivia.api.resources.argentina.vendedor.VendedorBeanResource.getVendedorBean:62
```

(El 401 de `POST /comprobanteVentaBean` es de esta misma familia: explota en
`ComprobanteVentaBeanResource.postFacturaVentaBean:167`.)

### Un error de Xubio sin su cuerpo es indiagnosticable

El manejo de errores buscaba `error_description`, `message` o `_crudo` y, si no estaba ninguna,
se quedaba con `null`. Así, el fallo de arriba quedó registrado como **«Xubio respondió 401»** y
nada más: imposible saber si el problema era el payload o los permisos. Ahora `detalleDeError()`
**nunca descarta un cuerpo**: si no reconoce la forma, guarda el JSON entero recortado. El
detalle viaja también al `motivo` que muestra la pantalla, que es donde se lee.

### Un id de Xubio puede ser NEGATIVO

Sus registros de sistema usan ids negativos, y no es un caso de borde: el **«Depósito
Universal» es el `-2`** y es el *único* depósito que tiene la empresa. La moneda «Pesos
Argentinos» también es `-2`.

Los validators pedían `isInt({ min: 1 })` —el reflejo de «un id es un entero positivo»— así
que el único valor válido del campo era inválido y la configuración global **no se podía
guardar**. El selector sí mostraba la opción (la normalización a `{id, nombre}` descarta con
`if (!id)`, y `-2` es truthy), o sea que el síntoma era elegir el depósito correcto y recibir
un 422.

La regla correcta es **entero distinto de cero** (`esIdXubio`), y el 0 se rechaza por un motivo
concreto: es lo que queda cuando no se pudo resolver la clave de id de una fila —cada recurso
de Xubio usa una clave distinta y sin patrón—, así que un 0 no es un id, es un parseo fallido.
Se aplicó a los cuatro campos del mapeo también: hoy ninguno de esos catálogos tiene ids
negativos, pero el de depósitos tampoco parecía tenerlos hasta que se miró. Lo cubre **M26.29**.



⚠️ **`/v2/clienteBean` envuelve el arreglo en `registros`**, no en `data` ni `items`:
`{ paginado: { registrosDevueltos, limitePorPagina, totalDeRegistros }, registros: [...] }`.
El helper que desenvuelve no conocía esa clave y caía en un `return [cuerpo]` «amable»: los
**114 clientes se contaban como 1**. Una respuesta exitosa, un número plausible y nada que
indicara el error. Ahora `filas()` **tira** si no reconoce la forma, nombrando las claves que
vinieron — fallar fuerte vale más que un dato silenciosamente mal.

La paginación usa `paginado.totalDeRegistros` y no la heurística de «página incompleta», que
falla cuando el total es múltiplo exacto del límite.

⚠️ **Cada recurso usa una CLAVE DE ID DISTINTA, y no hay patrón**: `cliente_id`,
`productoid`, `centroDeCosto_id`, `puntoVentaId`, `listaPrecioID`, `provincia_id`,
`moneda_id`, `circuitoContable_id`, `id`, `ID`. Cada catálogo declara la suya en
`CATALOGOS.idKey`, medida contra la API real.

**La normalización a `{id, nombre}` vive en el BACKEND**, no en la pantalla. Al principio
estaba en el store del frontend con una lista de claves escrita a mano, y las que faltaban
—centro de costo, punto de venta, lista de precios, monedas— producían `id = 0`, se filtraban
y **el selector salía VACÍO sin ningún error**. El zoológico de claves es un detalle de Xubio:
filtrarlo en un solo lugar hace que la pantalla y el MCP reciban lo mismo. Si una clave cambia,
hay un fallback (la primera clave que termine en `id`) y el catálogo reporta `sinId`.

⚠️ **`/vendedorBean` devuelve 401 con un stack trace de Java** (`FunctionalException` en
`VendedorBeanResource.getVendedorBean:62`). No es un problema de autenticación —el mismo token
funciona en todos los demás recursos— sino una excepción del lado de Xubio devuelta con el
código equivocado. **`vendedor` es obligatorio en el comprobante**, así que esto bloquea la
Fase 3 hasta que se resuelva con Xubio.

⚠️ **`ProductoVentaBean` devuelve 50 y no pagina.** Se verificó que 50 es el total real
(partiendo por alícuota de IVA: la suma da 50), no un tope. Si algún día pasan de 50 hay que
comprobar si aparece un límite.

⚠️ El filtro `nombre` de `/ProductoVentaBean` es por **coincidencia exacta**, no parcial.

## FASE 2: armar el comprobante sin emitirlo

`armado.service.js`. **No tiene endpoint ni pantalla propios**: la vista previa vive dentro del
modal de **Facturar** de abonos (`POST /abonos/facturar/preview` la devuelve en `xubio`),
porque facturar y emitir son una sola operación. Devuelve el payload exacto que viajaría, campo
por campo. **No escribe en Xubio ni acá.**

⚠️ La vista previa muestra **dos cosas distintas** y confundirlas es fácil: lo que se registra
en el sistema (una fila por ABONO, al precio en pesos **neto**) y lo que se le manda a Xubio
(una factura por **cliente + forma de facturación**, con IVA). Los totales no coinciden y está
bien; van etiquetados justamente para que nadie lea la diferencia como un descuadre.

Existe porque Xubio no tiene ambiente de pruebas y un comprobante mal emitido no se edita: hay
que hacer una nota de crédito y para entonces el número fiscal ya salió. Ésta es la única
instancia donde el error sale gratis, así que la pantalla muestra el **JSON completo** —
incluidos los campos que nadie mira, como el punto de venta o el centro de costo de cada
línea — en vez de un resumen tranquilizador.

Pasa PRIMERO por `exigirMapeoCompleto`, que lanza 409. No es redundante con la pantalla de
mapeo: una vista previa de algo que no se puede emitir invita a revisar números que nunca van a
salir, y peor, a creer que están bien.

⚠️ **El lote es obligatorio**, al revés que en `/validar-emision`. Armar los comprobantes de
«todo lo activo» sin que nadie lo haya pedido es el descuido que termina en una emisión masiva
por accidente. Lo cubre M26.22.

### De dónde sale cada campo

Todo verificado leyendo comprobantes REALES (`A-00002-00001360` con IVA, `A-00011-00000305` sin
IVA), no deducido del swagger — cuya lista de `required` incluye 25 de 43 campos.

| Campo | De dónde |
|---|---|
| `cliente` | `clientes.xubioClienteId` |
| `puntoVenta`, `condicionDePago` | la forma de facturación |
| `provincia` | **el cliente EN XUBIO** |
| `listaDePrecio`, `deposito`, `vendedor` | `xubio_config` |
| `producto` de la línea | se DEDUCE (servicio + monto USD + IVA) |
| `centroDeCosto` de la línea | el ÁREA del servicio |
| `precio` | el abono en pesos (`precioEnPesos` + `REDONDEO_ABONOS`) |
| `iva` | la `tasaIva` **del producto**, no un 21 % fijo |

`numeroDocumento` va **vacío**: lo asigna Xubio con el talonario del punto de venta, e
inventarle un número sería pisar su numeración fiscal.

### Los números

`precio` es NETO y el IVA se suma aparte (verificado: 158100 + 33201 = 191301). En una línea
exenta, `iva = 0` y `total = importe = precio`.

⚠️ **`montoExento` va en 0 incluso en las líneas exentas.** Es contraintuitivo —el nombre invita
a poner ahí el importe— pero es lo que tiene la factura real de monotributo, y adivinarlo habría
roto el total de casi la mitad de los comprobantes.

⚠️ **El IVA sale de la tasa del PRODUCTO.** Hardcodear 21 % habría cobrado IVA en las exentas.
`Iva Exento` ni siquiera trae la clave `porcentaje` en el catálogo, así que se cae a 0
explícitamente en vez de dar `NaN`.

⚠️ `precioEnPesos` se importa del módulo `abonos` con un **import diferido** (estático sería un
ciclo), igual que hace `formas-facturacion`. Copiar la fórmula habría dado dos totales distintos
para la misma empresa en dos pantallas: la regla redondea CADA abono al convertirlo y recién
después suma.

### La protección contra duplicados tiene que ser NUESTRA

`GET /comprobanteVentaBean` solo filtra por fechas, así que no se le puede preguntar «¿ya emití
esto?». Cada comprobante lleva un `externalId` determinista —`SI-<añomes>-C<cliente>-F<forma>`—
que es la clave para no emitir dos veces lo mismo. Que Xubio ADEMÁS rechace un `externalId`
repetido es algo **a probar**, no a suponer.

### Un bug de la pantalla que solo se ve en un navegador

`onIonViewWillEnter` corre **antes** de que el store `me` resuelva `GET /me`, así que gatear el
fetch con `me.can(...)` y salir temprano hacía que la lista de abonos no se pidiera nunca: la
pantalla quedaba vacía y **sin ningún error**, como si no hubiera abonos activos. Hay que
esperar a `me.loaded` y recién ahí decidir. No lo agarra `vue-tsc` ni un test de API.

## FASE 3: emitir

`services/emision.service.js`, modelo `XubioComprobante`, migración `0023`.

⚠️ **No hay un `POST /xubio/emitir`.** Emitir se dispara desde **`POST /abonos/facturar`**:
facturar y emitir son UNA operación. Un segundo camino a la escritura sería la separación que
esto vino a sacar —dos lugares desde donde mandar una factura, cada uno con sus propias
reglas— y el día que uno se olvide de registrar la facturación interna, nadie se entera hasta
que el parte del mes no cierre.

En la pantalla, el botón de facturar aparece **debajo** del comprobante armado, nunca antes.

### Si Xubio no puede emitir, no se factura

Decisión del negocio, y es la que hace que unificar sirva: si un comprobante lo rechaza Xubio,
ese abono queda **sin facturar** y se reintenta cuando se resuelva. La alternativa —registrar
igual y dejar la emisión pendiente— reintroduce exactamente los dos estados desalineados que
esto vino a sacar.

No lo decide el orquestador: lo garantiza este service, que registra la facturación interna
**solo de los comprobantes que efectivamente se emitieron**. Y si el portón está cerrado, el
botón de facturar está apagado y el cartel dice qué falta.

**La excepción es Xubio sin configurar.** Sin credenciales o sin el módulo montado se factura
solo en el sistema: el módulo `xubio` es pluggable y facturar no puede dejar de funcionar en
una instalación que no lo use. La respuesta lo dice y la vista previa lo avisa ANTES de
confirmar. `emitirEnXubio: false` fuerza ese camino, y **la pantalla nunca lo manda**: existe
para una instalación sin el ERP y para la suite e2e, que factura abonos de prueba y sin eso
intentaría crear facturas REALES en cada corrida.

### El orden de las operaciones no es casual

1. **El portón** (`exigirMapeoCompleto`): si falta mapear algo bloqueante, no se emite nada.
   Es la MISMA función de la vista previa, no una copia — si fueran dos, la pantalla podría
   decir «listo» mientras la emisión rechaza, o peor al revés.
2. **Armar** con el MISMO armador de la vista previa. Lo que se emite es lo que se mostró.
3. **Reservar la fila ANTES de llamar a Xubio.**
4. **POST**, de a uno y en serie.
5. **Registrar la facturación interna** de lo que salió bien.

### La protección contra duplicados es NUESTRA, y es un índice

`xubio_comprobantes.externalId` tiene un índice **UNIQUE** y la fila se crea *antes* del POST,
así que un segundo intento del mismo cliente + forma + período choca contra la base y **nunca
llega al ERP**. La restricción vive en el motor y no en un `if` del service porque dos personas
apretando el botón a la vez pasan los dos `if`.

⚠️ Tiene que ser nuestra porque a Xubio **no se le puede preguntar si ya emitimos algo**:
`GET /comprobanteVentaBean` solo filtra por fechas. Que Xubio además rechace un `externalId`
repetido sigue siendo algo **a probar**, no a suponer.

### Tres estados, y `enviando` no es un detalle de implementación

`enviando` → `emitido` | `error`.

| Qué pasó | Estado | Se puede reintentar |
|---|---|---|
| Xubio creó el comprobante | `emitido` | no: se omite y se informa el número |
| Xubio contestó un error (4xx/5xx) | `error` | **sí**: si contestó un error, no creó nada |
| Xubio **no contestó** (timeout, conexión cortada) | `enviando` | **no**: lo decide una persona |

⚠️ **Los dos últimos son el mismo fallo para el código y cosas opuestas para el negocio.** Si
no hubo respuesta, el pedido pudo haber llegado y haberse procesado igual: ahí no se sabe si el
comprobante existe, y reintentar a ciegas es la forma más rápida de emitirle dos facturas al
mismo cliente. Por eso `codigoXubio === 0` deja la fila en `enviando` y la pantalla dice **«sin
confirmar»**, que es la única palabra honesta.

Por la misma razón `escribir()` **no reintenta cuando el token vence**, aunque `llamar()` sí lo
haga: en una lectura reintentar es gratis, en una escritura es duplicar.

### Destrabar a mano

`PATCH /xubio/emisiones/:id/resolver` existe porque sin él una emisión interrumpida bloquea a
ese cliente y ese mes **para siempre**, y la única salida sería editar la base a mano. No
adivina: una persona abre Xubio, mira, y declara `emitido` o `error` con una **nota
obligatoria**. Queda marcado `resueltoAMano`, porque un comprobante que alguien dio por bueno a
ojo no se puede leer igual que uno que el sistema confirmó. Resolver como `error` libera el
`externalId` y habilita el reintento; un reintento posterior baja `resueltoAMano` (el desenlace
vuelve a ser del sistema) y conserva la nota, que es historia.

Solo se puede resolver una fila en `enviando`: reescribir un desenlace ya conocido convertiría
la bitácora en algo editable, que es justo lo que no puede ser (409).

### Por qué emitir también registra la facturación interna

Cada fila de `facturaciones` es, por diseño, **«lo que el ERP sabe»**: sobre eso se calcula
el listado de Facturaciones. Emitir sin registrar dejaría dos verdades sobre el mismo mes. El
vínculo es `facturaciones.xubioComprobanteId`, y es lo que muestra la columna **Xubio** de ese
listado: el número de comprobante y el CAE, o un guion si no se emitió.

Se registra **después** de emitir y de forma **no fatal**: si falla, la emisión ya ocurrió y
decir que falló sería mentir sobre lo más importante que pasó en la llamada. Se avisa en
`facturacion.aviso` y se arregla facturando el período desde Abonos.

⚠️ A `aplicarFacturacion` se le pasa un **operationId nuevo**, no el de la emisión. Su
idempotencia corta por operationId, así que reusar el de la corrida haría que un reintento con
la misma etiqueta encontrara filas previas y devolviera temprano, dejando sin registrar justo
el abono que ahora sí se emitió. No hace falta esa red: `aplicarFacturacion` ya rechequea
dentro de la transacción, con lock, que no haya una facturación vigente para ese abono y
período.

### Qué se guarda, y por qué entero

`payload` y `respuesta` van completos. Un comprobante emitido no se edita, así que cuando algo
sale distinto a lo esperado la pregunta es «¿qué le mandamos exactamente?», y reconstruirlo
después es imposible: el abono pudo cambiar de precio, el dólar se movió y el catálogo de Xubio
también. El listado **no** los devuelve (son dos JSON por fila); están en el detalle.

La tabla va con `paranoid: false`, contra la convención del proyecto: es una bitácora de actos
fiscales irreversibles, y un soft-delete escondería del listado un comprobante que en Xubio
sigue existiendo —además de dejar ocupado el `externalId` que protege del duplicado.

### En la pantalla: no se emite lo que no se miró

`previewVigente` compara el **conjunto** de abonos de la vista previa contra la selección
actual, y el período. Sin eso, alguien podía previsualizar un abono, tildar otros cinco y
emitir seis comprobantes que nunca vio. Se compara el conjunto y no la cantidad: destildar uno
y tildar otro deja el mismo número y un lote distinto. Cambiar el período invalida la vista
previa por la misma razón.

El modal de confirmación **nombra a los clientes uno por uno** en vez de contarlos: «4
comprobantes» no alcanza para darse cuenta de que uno no iba.

### Lo que NO está en el MCP, a propósito

`PATCH /xubio/emisiones/:id/resolver` está en las `EXCLUIDAS` del auditor de cobertura: se
resuelve **abriendo Xubio y mirando**, y ni el modelo ni el MCP pueden hacer eso; equivocarse
duplica una factura o esconde una emitida. El historial sí está (`xubio_emisiones`,
`xubio_emision_ver`), y facturar también (`abonos_facturar_preview` / `_aplicar`), con su
preview obligatorio, su token y la confirmación de una persona — su advertencia dice que emite
en el ERP real.

### Cómo se verificó sin tocar Xubio

Los tests **no pueden** llamar a `POST /abonos/facturar` sin `emitirEnXubio: false`: el fixture
`adminApi` tiene el comodín `*` y emitiría facturas reales a clientes reales en cada corrida.
Lo que se prueba es la vista previa, que no escribe nada.

El camino feliz se verificó aparte, con la API de Xubio reemplazada por un **stub local que
reenvía los GET a Xubio real e intercepta el POST**. Así se comprobaron los seis caminos:
emisión con dos abonos del mismo cliente agrupados en un comprobante y sus dos facturaciones
atadas; segunda corrida del mismo lote omitida **sin que el POST saliera**; rechazo de Xubio →
`error`; reintento de esa fila → `emitido`; sin respuesta → `enviando` + «sin confirmar»;
reintento de un `enviando` negado; y el ciclo completo de resolver a mano y reintentar.

## Qué falta

- **Probar una factura real** por un punto de venta de numeración automática (hoy, solo la
  forma **SRL**). Xubio no tiene ambiente de pruebas, así que la primera emisión es contra la
  empresa: conviene que sea **un solo comprobante de un cliente chico**, mirando antes el JSON.
- **Una factura de prueba por una forma que NO sea la SRL** (Sucursal o monotributo): es el
  único camino que todavía no se recorrió entero contra Xubio. La SRL ya salió —
  `A-00002-00001409` con CAE, facturación interna registrada y el total de Xubio coincidiendo
  con el nuestro—; falta confirmar que acepta el número que compone `numeracion.service.js`.
- **`listaPrecioId` y `depositoId`** siguen sin cargar en `xubio_config`. De las facturas
  reales: `20001` («Precio 1») y `-2` («Depósito Universal»). El vendedor va vacío — se
  verificó que un comprobante real **no trae `vendedor` ni como clave**.
- **Productos que faltan en Xubio**: las variantes por tier que todavía no existen (p. ej.
  «Abono Desarrollo Sitio web 50» con IVA). El portón las nombra una por una.
- **Provincia** de los 6 clientes que no la tienen cargada en Xubio. Hoy es advertencia;
  promoverla a bloqueante es cambiar una palabra en la pieza.
- **Nota de crédito**: no está. Si hay que anular algo emitido, se hace en Xubio.
