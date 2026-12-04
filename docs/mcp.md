# Servidor MCP del Sistema Interno

Expone la API del Sistema Interno como herramientas de Claude, de modo que se pueda consultar
y operar el sistema desde un chat. Vive en `mcp/`, es un paquete aparte (como `e2e/`) y no se
despliega: corre en la máquina de quien lo usa.

> **La regla que gobierna todo el diseño**: el MCP actúa como una PERSONA, con su cuenta y su
> rol. No existe una llave de servicio. La respuesta a «¿qué puede hacer este MCP?» es siempre
> «exactamente lo mismo que esa persona entrando por la pantalla».

## Permisos: dos capas que no son lo mismo

| Capa | Dónde | Qué hace | Qué pasa si falla |
|------|-------|----------|-------------------|
| **Visibilidad** | `mcp/src/permisos.js` | Decide qué herramientas EXISTEN en la sesión | Se ve una herramienta de más, que al usarse da 403 |
| **Autorización** | `requireCapability` del backend | Decide qué se puede ejecutar | Nada: es la que manda |

El pedido original era el de la primera capa: *«alguien que no tiene permisos para ver los
abonos no tiene que poder ni ver las funcionalidades de abonos»*. Está resuelto filtrando el
catálogo contra las `capabilities` que devuelve `GET /me`, con una copia literal de
`roleHasCapability` (`kernel/capability.js`).

⚠️ **Esa copia es deuda deliberada.** Si la regla del backend cambia —por ejemplo si algún día
se aceptan comodines por módulo (`abonos:*`)— hay que cambiarla en `permisos.js` en el mismo
commit, o las dos capas van a opinar distinto y van a aparecer herramientas que siempre dan 403.

Medido contra la base local: un rol con `*` ve **78** herramientas; uno con `tareas:read` +
`sitios:read` ve **12**, y ninguna es de abonos.

### Por qué igual se verifica dos veces

`herramientas.js` vuelve a chequear la capability antes de llamar a la API. No es desconfianza
del backend: es para dar un mensaje útil («te falta `abonos:read`, pedilo en Roles») en vez de
gastar un viaje para traer un 403 que el modelo no sabe interpretar.

### Revocar un permiso se nota en la sesión abierta

El servidor declara `tools.listChanged` y releé `GET /me` cada 60 segundos
(`SI_MCP_TTL_CONTEXTO_MS`) además de en cada `tools/list`. Cuando el set cambia manda
`notifications/tools/list_changed` y el cliente vuelve a pedir la lista.

Sin ese latido haría falta reiniciar Claude para que el recorte valga, porque un cliente que
ya tiene la lista cacheada no la vuelve a pedir solo. Un 403 también invalida el cache: el
backend acaba de desmentir lo que creíamos y la lista se corrige en el acto.

## Por qué stdio y no un endpoint HTTP en el backend

Se evaluaron las dos. Ganó stdio por tres motivos:

1. **No agrega superficie pública.** El sistema ya tiene dos frentes de autenticación (la app
   y el portal de clientes) y sumar un tercero, con su propio flujo OAuth, es exactamente el
   tipo de cosa que salió cara la última vez (ver `docs/modules/incidencias.md`).
2. **El access token dura 15 minutos.** Un header fijo en la configuración del cliente MCP no
   serviría: haría falta un flujo de renovación igual, pero del lado de afuera.
3. **Las credenciales no salen de la máquina del usuario.**

El costo es que no se puede usar desde claude.ai (web): un conector remoto necesita HTTP +
OAuth. Si algún día hace falta, el catálogo y el filtro se reusan tal cual; lo único nuevo
sería el transporte y la autenticación.

## Credenciales

`npm run login` pide usuario y contraseña (y el código MFA si la cuenta lo tiene), y guarda el
**refresh token** en `~/.config/sistema-interno-mcp/credenciales.json` con permisos `0600`.

- Se guarda el refresh y no el access porque el access nace venciéndose.
- ⚠️ `POST /auth/refresh` **ROTA** el refresh token. El servidor reescribe el archivo cada vez;
  si no lo hiciera, el guardado se volvería el de hace una semana y la sesión se cortaría sola
  sin que nadie entienda por qué.
- La contraseña no se guarda en ningún lado. La alternativa —ponerla en la config del cliente
  MCP— deja la credencial en un archivo que se sincroniza entre máquinas, aparece en capturas
  de pantalla y se commitea por accidente.

## Operaciones peligrosas: cómo se confirman

El catálogo es curado, no generado: de los **221 endpoints** con capability del sistema hay
**95 herramientas**. No es solo una cuestión de tamaño (ningún cliente MCP maneja 221 tools).

De esas, **14 están marcadas como PELIGROSAS**: SQL masivo y deploy de FullGlass, cambio de
rama, aprobación del canario, facturación mensual, actualización masiva de precios de abonos,
y actualización y aumentos programados de sueldos. Ninguna se ejecuta sin que **una persona**
lo confirme.

### Por qué un «confirmá» a secas no sirve

Si la confirmación fuera una herramienta más —llamar a `confirmar` y después a `ejecutar`—, el
modelo haría las dos seguidas y ninguna persona habría leído nada. Sería decoración. La
defensa real son tres piezas, y la del medio es la única que pone a un humano:

1. **Vista previa obligatoria.** No se inventa una advertencia genérica: se llama al preview
   **que el sistema ya tiene** (`/abonos/facturar/preview`, `/abonos/actualizar/preview`,
   `/sueldos/aumentos/preview`, `/mantenimiento/trabajos/analizar`). Es la misma información
   que la pantalla pone en su modal de dos pasos. Las que no tienen preview propio (aprobar el
   canario, cambiar de rama, deploy) leen el estado real antes de preguntar.
2. **Elicitación.** `server.elicitInput()` manda `elicitation/create` al cliente MCP, que se
   lo muestra a la persona. **El modelo no puede contestar por ella**: la respuesta viaja por
   otro canal. Hay que escribir `CONFIRMO`; cualquier otra cosa cancela.
3. **Token ligado al payload.** El preview emite un token atado al hash de los campos clave,
   con 10 minutos de vida y **un solo uso**. Cierra el hueco de «previsualizar algo inofensivo
   y ejecutar otra cosa».

```
abonos_facturar_preview({ids, anio, mes})
   → llama al preview real del sistema
   → "Período 11/2026 · 76 abonos · Total $4.812.000"
   → tokenConfirmacion=conf_… (atado a ids+anio+mes, 10 min, un solo uso)

abonos_facturar_aplicar({ids, anio, mes, tokenConfirmacion})
   → verifica el token contra el payload
   → elicitInput ─────► la PERSONA lee el resumen y escribe CONFIRMO
   → recién ahí llama a POST /abonos/facturar
```

Verificado contra la base local: cambiar el mes entre el preview y la ejecución lo rechaza
(«cambió alguno de ids, anio, mes»), usar el token de otra operación lo rechaza, inventarlo lo
rechaza, reusarlo después de ejecutar lo rechaza, y responder cualquier cosa que no sea
`CONFIRMO` —o cerrar el cuadro— cancela sin llamar a la API.

### Si el cliente no sabe elicitar

El servidor lo detecta en el handshake y lo dice en el log. Sin esa capacidad, las operaciones
peligrosas **se niegan**: preferimos que no anden a que anden sin que nadie haya confirmado.
`SI_MCP_SIN_ELICITACION=1` levanta esa restricción, y hay que entender qué deja: la
confirmación pasa a cumplirla el propio modelo, así que deja de ser una confirmación humana.

### El `operationId` lo genera el preview

Para facturación y actualización de precios el `operationId` —la clave de idempotencia del
backend— nace en el preview y viaja **dentro del token**. Dos consecuencias buenas: el modelo
no puede inventar uno distinto para forzar una segunda aplicación, y si la llamada se corta
por red, reintentar con el mismo token no duplica nada.

### El canario sigue siendo el canario

`fullglass_canario_aprobar` es el caso más delicado: aprobar es decidir que el SQL se aplique
a TODAS las bases restantes. Solo es aceptable exponerlo porque la elicitación le muestra a la
persona el resultado real del canario (base por base, con el error textual si lo hubo) antes
de pedirle que escriba `CONFIRMO`. **Si algún día se saca la elicitación, hay que sacar también
esta herramienta**: sin ella el canario se aprobaría solo, que es exactamente lo que vino a
evitar.

### Qué sigue afuera

Todos los `DELETE`, y la escritura de la grilla de planificación de sueldos. Borrar en masa
desde un chat, donde el alcance real de un filtro no se ve, es la forma más barata de perder
trabajo ajeno.

### Interruptores

| Variable | Qué apaga |
|----------|-----------|
| `SI_MCP_SIN_PELIGROSAS=1` | Las 14 peligrosas. Deja el resto de las escrituras (cargar una tarea, editar un cliente) |
| `SI_MCP_SOLO_LECTURA=1` | Las 41 que escriben, peligrosas incluidas |
| `SI_MCP_SIN_ELICITACION=1` | ⚠️ Al revés: **permite** las peligrosas sin confirmación humana |

Medido contra la base local, para el rol Administrador: 96 herramientas en total, 82 con
`SIN_PELIGROSAS`, 55 con `SOLO_LECTURA`.

## Los PUT son REEMPLAZO COMPLETO

`clientes`, `abonos`, `proyectos`, `tareas`, `empleados` y `sitios` definen su
`validateUpdate` reusando `validateCreate`, así que **el PUT valida como un alta**: los campos
obligatorios lo siguen siendo y lo que no se manda se pisa. El catálogo los marca como
requeridos y cada descripción dice que hay que leer primero y reenviar todo.

`abonos` era la excepción y **se arregló** (2026-12-04): `PUT /abonos/:id` aplicaba `data`
completo, `precio` incluido, así que cambiaba el monto sin dejar una fila en
`abono_actualizaciones` —la bitácora con la que se audita cuánto se le cobra a cada cliente—.
En la pantalla no se notaba porque el formulario reenviaba el precio sin tocarlo. Ahora el
validator de edición no declara `precio` (y `matchedData` lo filtra), `updateAbono` lo
descarta igual por las dudas, y el input del formulario quedó deshabilitado en edición para
que no finja. Lo cubre el test **M11.22**.

## Estructura

```
mcp/
├── package.json
└── src/
    ├── index.js          # servidor MCP (stdio) + modo --listar
    ├── login.js          # login interactivo, --estado, --salir
    ├── config.js         # API_URL, rutas, SOLO_LECTURA, log por stderr
    ├── credenciales.js   # archivo 0600 en el home
    ├── sesion.js         # tokens, refresh, GET /me y su cache
    ├── api.js            # fetch + envelope + detalle de los 422
    ├── permisos.js       # el filtro (espejo de kernel/capability.js)
    ├── confirmacion.js   # token ligado al payload + elicitación a la persona
    ├── herramientas.js   # catálogo → tools MCP + ejecución
    └── catalogo/
        ├── _tipos.js     # forma de una entrada + helpers de esquema
        ├── negocio.js    # clientes, abonos, proyectos, cobranzas, catálogos
        ├── trabajo.js    # tareas, documentación, incidencias
        ├── infraestructura.js  # servidores, sitios, panel, estadísticas
        ├── gente.js      # empleados, vacaciones, sueldos
        └── peligrosas.js # las 14 que exigen confirmación humana
```

⚠️ **stdout es del protocolo.** Un `console.log` suelto le mete basura al JSON-RPC y el cliente
corta con un error de parseo que no dice nada. Todo diagnóstico va por `log()` de `config.js`,
que escribe en stderr.

## Agregar una herramienta

Es declarativo: se agrega un objeto al archivo del grupo que corresponda. La ejecución (armar
la URL, mandar el token, desenvolver el envelope) ya está hecha.

```js
{
    nombre: 'abonos_resumen',          // modulo_accion, snake_case, único en todo el catálogo
    capability: 'abonos:read',         // string o array (se piden TODAS)
    escribe: false,                    // true → lo apaga SI_MCP_SOLO_LECTURA
    descripcion: '...',                // la lee el modelo: acá van las reglas no obvias
    metodo: 'GET',
    path: '/abonos/{id}/actualizaciones',  // los {marcadores} salen de la entrada
    entrada: { id: id('Id del abono.') },  // propiedades del JSON Schema
    requeridos: ['id']
}
```

La capability tiene que ser **la misma que declara la ruta** en su `requireCapability`. Para
verificarla:

```bash
grep -rn "requireCapability(" backend/src/modules/<x>/routes/
```

Los parámetros de ruta se sacan de la entrada; lo que sobra va al query string en los `GET` y
al body en el resto. El esquema lleva `additionalProperties: false` a propósito: sin eso, un
argumento mal escrito (`clientId` por `clienteId`) viaja como query, el backend lo descarta y
la herramienta «funciona» devolviendo el listado entero sin filtrar — peor que fallar.

### Agregar una operación peligrosa

Un par preview/aplicar. El preview declara `emiteTokenPara`, `camposClave` (los que quedan
congelados) y `resumir(data, args, ctx)` — la función que escribe lo que va a leer la persona,
así que tiene que decir **cuántos, cuáles y cuánto**, no devolver un JSON. El que aplica
declara `requiereToken`, los mismos `camposClave` y una `advertencia` que explique qué no se
puede deshacer.

Si la operación no tiene preview propio, va sola con `peligrosa: true` y un `contexto(args, api)`
que lea el estado real antes de preguntar (así hace `fullglass_canario_aprobar`).

## Verificación

```bash
cd mcp
npm run estado        # ¿hay sesión y es válida?
npm run herramientas  # qué herramientas ve ESTE usuario (auditar un rol sin abrir Claude)
```

`npm run herramientas` es la forma de contestar «¿qué va a ver Fulano?»: se corre con su
cuenta y se lee la lista.

## Qué queda afuera de esta primera tanda

Usuarios y roles, espacios de trabajo (ABM y matriz de accesos), webhooks, notificaciones
personales y configuración. Ninguno tiene impedimento de diseño: es catálogo por escribir,
siguiendo el patrón de arriba.
