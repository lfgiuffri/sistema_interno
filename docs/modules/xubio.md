# Módulo `xubio` — integración con el ERP

Estado: **Fase 0 (solo lectura)**. Conecta, lee los catálogos de Xubio y los concilia contra
nuestros clientes y servicios. **No escribe nada en Xubio.**

El objetivo final es emitir la facturación mensual de abonos desde el Sistema Interno.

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
| `xubio:read` | Estado, catálogos y conciliación |
| `xubio:config` | Cargar o borrar las credenciales |

Son dos y no una porque son decisiones distintas: quien carga las credenciales elige **contra
qué empresa de Xubio** trabaja todo el sistema y, cuando exista la emisión, eso decide a quién
se le factura. No es lo mismo que leer un listado.

## Endpoints (fase 0)

```
GET    /xubio/estado                    ¿hay credenciales? ¿el token sale? ¿qué empresa es?
PUT    /xubio/credenciales              guardar Client ID + Secret ID        (xubio:config)
DELETE /xubio/credenciales              desconectar                          (xubio:config)
GET    /xubio/catalogos                 conteo de cada catálogo
GET    /xubio/catalogos/:nombre         el contenido de uno
GET    /xubio/conciliacion/clientes     nuestros clientes vs los de Xubio
GET    /xubio/conciliacion/servicios    nuestros servicios vs sus productos
GET    /xubio/preparacion               qué falta para poder emitir
```

`:nombre` es una **lista blanca** contra `CATALOGOS`, no un path libre: sin eso el endpoint
sería un proxy abierto a cualquier recurso de Xubio, eligiendo el path quien llama.

## La conciliación no adivina

Cruza por nombre normalizado (minúsculas, sin acentos, sin puntuación) y clasifica en tres:
**coincidencia única**, **ambigua** (más de uno matchea) y **sin coincidencia**.

No saca sufijos societarios («S.A.», «SRL») ni busca parecidos, a propósito. Equiparar «Acme
SA» con «Acme» es el tipo de acierto que un día factura al cliente equivocado. «Sin
coincidencia» no es un fracaso: es trabajo de una persona que mira dos nombres y decide.

## Qué falta

**Fase 1 — Mapeo.** `xubio_cliente_map` y `xubio_producto_map`; `puntoVenta` +
`condicionDePago` en `formas_facturacion`; centro de costo en servicios o áreas (**a
definir**); configuración global para lista de precios, vendedor, depósito y provincia.

**Fase 2 — Vista previa.** Armar los comprobantes agrupados de un período y mostrarlos sin
mandar nada, con el motivo de los que no se pueden emitir. Reemplaza el flujo manual de copiar
el monto y tachar (`/abonos/cambios` + `abono_erp_marcas`).

**Fase 3 — Emitir.** `POST /comprobanteVentaBean` por grupo, guardando el `transaccionid`.
Va con el mismo tratamiento que las operaciones peligrosas del MCP: preview → confirmación
humana → ejecutar. Una factura emitida solo se deshace con una nota de crédito.
