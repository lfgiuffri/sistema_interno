# El MCP del Sistema Interno

Expone la API como herramientas de Claude. Es **uno solo**, remoto, autenticado con OAuth, y
sirve lo mismo a Claude en la web, a Claude Code y a cualquier cliente que hable el protocolo.

> **Cambió por completo el 2026-12-18.** Antes eran DOS: un paquete stdio que cada persona se
> descargaba (leía y escribía) y un conector remoto de solo lectura para la nube. Si venís del
> modelo anterior, la sección «Por qué se unificó» explica qué pasó con cada pieza.

---

## Conectarlo

1. Entrá a **Configuración → Conector de Claude** y copiá la URL.
2. En Claude, agregala como **conector personalizado**.
3. Claude te va a mandar a iniciar sesión en el Sistema Interno y a autorizar el acceso.

No hay nada que instalar ni ningún token que guardar.

⚠️ **La URL no es un secreto**: es la misma para todo el equipo. Lo que identifica a cada
persona es la autorización que concede al conectarse, con su cuenta. Eso es exactamente lo que
el modelo anterior no podía garantizar (ver abajo).

Para cortar un acceso: la misma pantalla, botón **Revocar**. Vale en el acto.

---

## Qué puede hacer

Lo mismo que esa persona entrando por la pantalla, **ni más ni menos**. No hay llave de
servicio ni cuenta técnica: el MCP actúa como una persona.

Hay **dos capas que no son lo mismo**, y la distinción importa:

- **Visibilidad** (`permisos.js`): el catálogo se filtra contra las capabilities de la persona.
  Sin `sueldos:read` no existe ninguna herramienta de sueldos en la sesión. Lo que no se ve no
  se puede pedir, y el modelo no gasta intentos en 403.
- **Autorización** (`requireCapability` del backend): es la que manda. Cada llamada del MCP
  pasa por la API real, con los mismos validators y el mismo envelope.

Medido con los roles reales: un rol con `*` ve **231** herramientas; uno de Desarrollo, 29 de
las de lectura y ninguna de sueldos, empleados ni abonos.

---

## Las operaciones peligrosas

Las **51 peligrosas** (todos los borrados, crear o editar usuarios y roles, aprobar el canario
de un SQL masivo, facturar en el ERP) **no se ejecutan sin que una persona las confirme**.

Cómo funciona:

1. El handler, antes de hacer nada, arma una **vista previa del sistema real** —no una
   advertencia genérica— y devuelve `inputRequired`.
2. El cliente le muestra el formulario **a la persona**. La respuesta NO pasa por el modelo.
3. El handler **se vuelve a ejecutar** con esa respuesta adentro, y recién ahí llama a la API.

⚠️ **Si el cliente no sabe elicitar, la operación NO se ejecuta.** Se devuelve un resultado
que explica por qué. Degradar a «ejecuto igual» convertiría la salvaguarda en un cartel.

⚠️ La elicitación **solo existe en la revisión 2026-07-28** del protocolo. Un cliente en la
era 2025 cae en el camino sin capacidades y ahí toda peligrosa se niega. El SDK lo dice con
todas las letras: *«no client capabilities are available on this connection»*.

⚠️ **Las capacidades del cliente llegan en `ctx.mcpReq.envelope`, NO en `_meta`.** En el cable
viajan dentro de `params._meta` —que es como lo documenta Anthropic— pero el SDK separa las
claves reservadas del protocolo del `_meta` de usuario. Buscarlas en `_meta` devuelve
`undefined` siempre, y el síntoma es que toda peligrosa se niegue aunque el cliente sepa
confirmar: un fallo seguro, pero mudo y completamente inútil.

**El cuadro de confirmación nombra lo que se toca**, no el id. «Se elimina "Diseño" (id 743)»
y no «se elimina el id 743»: pedirle a una persona que apruebe un id es pedirle que apruebe
algo que no puede verificar.

---

## Por qué se unificó

El stdio tenía una propiedad real: no agregaba superficie pública y la credencial no salía de
la máquina. Pero cobraba dos catálogos que se desincronizaban, dos filtros de permisos que
había que tocar en el mismo commit, y un paso de instalación por persona.

Lo que lo decidió fue un problema concreto del conector remoto. Su token viajaba en la URL, y
Anthropic documenta que **en un plan Team un conector agregado a la organización queda
disponible para todos sus miembros con la misma credencial**. La URL de un administrador le
daba a todo el equipo acceso de lectura a sueldos, fichas de empleados, abonos y el ERP. No era
un error del filtro —medía bien— sino que nunca se aplicaba al rol correcto, porque todos
llegaban como la misma persona.

OAuth da lo que el aislamiento del stdio daba: credencial propia de cada quien, revocable de a
una, con el alcance de su rol. Y **no se puede compartir sin querer**.

### Qué pasó con cada pieza

| Antes | Ahora |
|---|---|
| Paquete `mcp/` descargable | Eliminado |
| `GET /mcp/instalar.sh`, `/version`, `/paquete.tgz` | Eliminados |
| Autoactualización del cliente | No aplica: no hay cliente que actualizar |
| Tabla `mcp_tokens` + token en la URL | OAuth (`oauth_clients`, `oauth_codes`, `oauth_refresh_tokens`) |
| Catálogo en `mcp/src/catalogo/` | `backend/src/services/mcp/catalogo/` |
| `cd mcp && npm run auditar` | `cd backend && npm run auditar` |
| Confirmación por token de dos pasos | `inputRequired` en la misma llamada |
| Tests M25 y M27 | **M30** (OAuth) y **M31** (el MCP) |

---

## El catálogo

**231 herramientas curadas**, 145 que escriben y 51 peligrosas. Seis grupos: `negocio`,
`trabajo`, `infraestructura`, `gente`, `administracion` y `peligrosas`.

Los ABM de catálogo (áreas, servicios, formas de facturación, cuentas de pago) se **generan**
con `abmCatalogo()` en `_tipos.js`: son el mismo ABM, y 24 entradas a mano garantizaban que
una quedara distinta.

### El auditor

> `cd backend && npm run auditar`

Un catálogo curado se desactualiza **en silencio**: se agrega un endpoint, nadie agrega la
herramienta, y el agujero aparece recién el día que alguien le pide a Claude algo que no puede
hacer. Pasó con `sitios_crear`, y al medirlo faltaban **116 rutas**, no una.

Cruza las rutas del backend contra el catálogo en las **dos direcciones**, porque fallan
distinto: rutas sin herramienta (funcionalidad que falta) y herramientas con un path
inexistente (un 404 que el modelo no sabe interpretar — y que ningún test agarra, porque el
catálogo es data y no código que se ejecute).

**Al agregar un endpoint, correrlo.**

### La coherencia del catálogo, verificada al arrancar

Mientras el conector remoto era de solo lectura, lo que impedía un accidente era que no
hubiera camino: el pedido se armaba con `method: 'GET'` **literal**. Al unificar, ese literal
ya no puede ser la garantía.

La reemplaza `verificarCatalogo()`, que corre **al importar el módulo** y exige que método y
etiquetas sean coherentes: un `GET` no puede estar marcado `escribe`, y un `DELETE` no puede
estar sin marcar. **Una entrada incoherente no deja levantar el backend.** Antes el camino no
existía; ahora existe pero no se puede abrir por accidente, porque la incoherencia se paga al
arranque y no en producción.

⚠️ Hay **una excepción legítima** y se declara a mano: un POST que no escribe, cuando el
filtro no entra en una query string (`xubio_validar_emision` manda una lista de ids). Se marca
**`soloLectura: true`**. La excepción se declara; el olvido se castiga.

---

## OAuth

Servidor de autorización propio, en `oauth.service.js`. Registro dinámico (RFC 7591), metadata
de recurso (9728) y de servidor (8414), PKCE **obligatorio y solo S256**, refresh rotado.

### Es la TERCERA superficie de autenticación del sistema

Ya hay dos (la app y el portal de clientes), así que vale el mismo cuidado que costó aprender
con el portal. **Dos cerrojos independientes**, cualquiera alcanza solo:

1. **`type: 'mcp_access'`** — `verifyAccessToken` corta con `decoded.type !== 'access'`.
2. **El id en `sub`, NUNCA en `id`** — `verifyAccessToken` hace `findOne({ id: decoded.id })`.
   Si mañana alguien afloja el chequeo de `type`, `decoded.id` sigue siendo `undefined`.

El segundo existe porque el primero se puede relajar sin que nadie note lo que destraba.

### Rotación del refresh, y por qué se guarda la cadena

Claude y Claude Code son clientes **públicos** (no pueden guardar un secreto), así que el
refresh se rota en cada uso. Si aparece uno ya rotado, hay dos copias dando vueltas y no hay
forma de saber cuál es la legítima: se revoca la **familia entera**. Sin eso, el ladrón y el
dueño se turnarían rotando el token para siempre y nadie se enteraría.

### Al desplegar

Dos cosas tienen que estar bien o Claude no se conecta, y el síntoma no nombra ninguna:

- **nginx tiene que mandar `/.well-known/` al backend.** Ahí hoy sirve el frontend, así que
  Claude recibe el `index.html` de la PWA donde espera JSON y abandona.
- **HTTPS en el 443**, sin excepción: Anthropic no se conecta a otro puerto.

Detalle y comprobaciones en `deploy-vps-oracle.md` § Conector MCP con OAuth.

---

## ⚠️ `redirectUris` es una columna JSON

`oauth_clients.redirectUris` es la **lista blanca** del flujo de autorización, y se lee con
`jsonColumnaArray` y no con `Array.isArray(...)`. En MariaDB `JSON` es un alias de LONGTEXT, así
que con el conector `mysql` llega como TEXTO: un `Array.isArray` la descarta entera, la lista
queda vacía y **ninguna autorización se puede completar**, con un mensaje que culpa al cliente
(«el redirect_uri no coincide con el que registró el cliente»).

No se nota en producción (MySQL 8 tiene JSON nativo y `mysql2` lo parsea) ni en desarrollo
(`mariadb` también lo parsea): aparece solo levantando el backend local con `DBDRIVER=mysql`,
que es el chequeo que pide `CLAUDE.md` § El CONECTOR cambia los tipos que se leen. Con eso roto,
M30 y M31 fallaban enteros (12 tests). Encontrado y corregido el 2026-12-28.

