# Servidor MCP del Sistema Interno

Expone la API del Sistema Interno como herramientas de Claude, de modo que se pueda consultar
y operar el sistema desde un chat. Vive en `mcp/`, es un paquete aparte (como `e2e/`) y no se
despliega: corre en la máquina de quien lo usa.

> **La regla que gobierna todo el diseño**: el MCP actúa como una PERSONA, con su cuenta y su
> rol. No existe una llave de servicio. La respuesta a «¿qué puede hacer este MCP?» es siempre
> «exactamente lo mismo que esa persona entrando por la pantalla».

## Dónde corre y quién puede instalarlo

**En la máquina de cada persona, no en el servidor.** El MCP es un proceso local que Claude
arranca y que le habla a la API por HTTPS, igual que el navegador. De ahí que **no haga falta
acceso al VPS para usarlo**: alcanza con Node 20.12+, la carpeta `mcp/`, un cliente (Claude
Code o Desktop) y una cuenta del sistema.

Eso es deliberado y es consecuencia del diseño: el MCP **actúa como una persona**, con su
cuenta y su rol. Si fuera un servicio central habría UNA identidad para todos y el filtro por
capability no tendría sentido. Como es local y por usuario, cada quien ve exactamente lo que
vería entrando por la pantalla.

### La app reparte su propio cliente

`mcp/` es **autocontenido**: solo usa módulos nativos de Node y el SDK de MCP. No importa nada
del backend ni del frontend. Eso permitió lo mismo que ya se hace con el agente de monitoreo
(`/api/agente/*`): que la app distribuya su propio cliente y nadie tenga que subir nada a mano.

```
GET /api/mcp/instalar.sh   público    el instalador, con la URL de la API ya inyectada
GET /api/mcp/version       público    versión, tamaño y sha256 del paquete
GET /api/mcp/paquete.tgz   con sesión el cliente empaquetado (~57 KB)
```

Quien lo necesita corre dos líneas y queda andando — el instalador pide usuario y contraseña,
descarga, verifica, instala, escribe el `.env`, guarda la sesión y registra el MCP en Claude.

**Por qué ese corte de permisos.** El instalador es público porque quien lo corre todavía no
tiene token: *el script mismo es el que se lo va a pedir*, así que exigirlo sería circular. Y
no lleva secretos, es lógica y una URL — idéntico razonamiento al del instalador del agente.
El paquete sí exige sesión (cualquier usuario, **sin capability**, como `/me`): no es que el
código sea secreto, es que el catálogo describe en detalle cómo opera la empresa —qué es un
canario, cómo se factura, qué toca FullGlass— y eso no tiene por qué estar abierto a internet.

**El `.tgz` se arma a demanda y se cachea**, en vez de generarlo en el deploy. Un paso de
deploy que alguien se puede olvidar deja el paquete viejo sin que nadie se entere, que es el
peor modo de falla; así se rehace solo cuando cambia el fuente (se compara la fecha de
modificación). Usa el `tar` del sistema y no una librería: está en cualquier Linux y evita una
dependencia nueva en el backend para algo que corre una vez cada muchos días.

⚠️ **El prefijo `package/` no es cosmético.** `npm pack` lo pone y el instalador extrae con
`--strip-components=1`, que es la convención. Sin el prefijo, ese `--strip` se come el
`package.json` y deja una instalación que no arranca — pasó al construirlo. Por eso el servicio
**verifica el resultado** (`tar -tzf` tiene que contener `package/package.json`) antes de
servirlo: un `tar` sin soporte de `--transform`, como el de macOS, devuelve 0 igual y arma el
archivo mal. Mejor fallar en el servidor, donde se entiende, que en la máquina de quien instala.

⚠️ **`files` del `package.json` acota qué entra**: `src/`, `.env.example`, el README y el
instalador. Sin `node_modules` y, sobre todo, **sin el `.env` ni las credenciales de nadie**.
Lo verifica el test **M25.5**.

⚠️ **El servidor necesita el repo COMPLETO**, no solo `backend/`: `ubicarPaquete()` busca
`mcp/package.json` probando varias rutas relativas (en producción el backend corre compilado
desde `build/`, así que la distancia hasta la raíz no es la misma que en desarrollo). Si no la
encuentra, las tres rutas responden 503 diciendo exactamente eso.

### Actualizar: avisa, no se autoactualiza

El catálogo vive en el cliente, así que una copia instalada hace meses no conoce las
herramientas nuevas. `actualizacion.js` compara el **sha256** del paquete que el servidor
anuncia (`/api/mcp/version`) contra el que quedó anotado en `.instalado.json` al instalar.

Se compara el hash y **no el número de versión**: el paquete se arma del fuente desplegado,
así que cambia aunque nadie se acuerde de tocar el `version` del `package.json`. Un paso
manual que alguien olvida es un aviso que nunca aparece. ⚠️ Corolario: el número casi nunca
cambia, así que el mensaje dice «misma versión pero el código cambió» en vez de
«1.0.0 → 1.0.0», que se lee como un bug.

El aviso sale por los tres lugares donde alguien mira: el log de arranque, `npm run estado` y
—el que importa— **`sistema_contexto`**, que es el único canal que el MODELO lee y por lo tanto
el único que llega al usuario sin que vaya a buscarlo.

`npm run actualizar` descarga, **verifica el hash anunciado y la forma del tarball antes de
tocar un solo archivo**, extrae y corre `npm install`. No vuelve a pedir la contraseña: usa el
refresh token que ya está. `.env`, `node_modules` y las credenciales no viajan en el paquete,
así que la configuración y la sesión sobreviven.

⚠️ **Por qué NO se autoactualiza, a diferencia del agente.** El agente de monitoreo sí lo hace
y ahí está bien: corre en un VPS de la empresa que la app ya puede comandar vía deploy, así
que —como dice su propia doc— «no agrega confianza nueva». Acá sí la agrega, y mucha: el MCP
corre en la computadora **personal** de cada persona. Dejar que el servidor reemplace código
ahí convierte un servidor comprometido en ejecución de código en todas las máquinas del
equipo, con llaves SSH y credenciales de otras cosas al alcance. El ahorro —un comando— no
paga ese salto de alcance.

⚠️ Una copia del repositorio (sin `.instalado.json`) reporta `estado: 'repositorio'` y manda a
`git pull`: bajarle el `.tgz` encima le pisaría archivos versionados.

### Lo que no se puede evitar

Una terminal en la máquina propia, una vez. Un servidor MCP *stdio* es un programa que el
cliente ejecuta localmente y no hay forma de darlo de alta desde la interfaz. Lo que sí se
sacó del medio es tener que escribir rutas o variables (`npm run conectar`) y, para Claude
Desktop, tener que editar JSON a mano (`npm run conectar:desktop`, que respeta los otros
servidores y deja un `.bak`).

⚠️ **`process.loadEnvFile` existe desde Node 20.12**, no desde la 20.0. En una versión anterior
el `.env` se ignoraría EN SILENCIO y el MCP apuntaría al default (`localhost:3010`) con el
archivo bien puesto al lado — una hora de diagnóstico equivocado. Por eso `config.js` corta con
un mensaje explícito si la función no existe, y `engines` dice `>=20.12`.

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

## Configuración y credenciales: dos archivos, dos lugares

Están separados a propósito, porque tienen vidas distintas.

**`mcp/.env`** (en el repo, gitignoreado) — contra qué API habla y qué deja hacer. Lo crea
`npm run login` preguntando la URL; el modelo con todo comentado es `.env.example`. Lo carga
`config.js` con `process.loadEnvFile()`, nativo de Node, sin dependencias.

Que exista es lo que hace que registrar el MCP en Claude sea `-- node .../src/index.js` a
secas, sin arrastrar un `--env SI_API_URL=...`: la URL no cambia de una corrida a otra, así
que es configuración del paquete y no un argumento de invocación. Un parámetro que hay que
repetir en cada registro es un parámetro que alguna vez se escribe mal.

⚠️ `loadEnvFile` **no pisa** lo que ya está en el entorno, y eso es deliberado: el archivo es
el default y una variable puesta a mano manda. Así `SI_MCP_SOLO_LECTURA=1 npm run herramientas`
funciona sin tocar nada.

**`~/.config/sistema-interno-mcp/credenciales.json`** (modo `0600`) — el refresh token.

- Se guarda el refresh y no el access porque el access dura 15 minutos: nace venciéndose.
- ⚠️ `POST /auth/refresh` **ROTA** el refresh token. El servidor reescribe el archivo cada vez;
  si no lo hiciera, el guardado se volvería el de hace una semana y la sesión se cortaría sola
  sin que nadie entienda por qué.
- La contraseña no se guarda en ningún lado, y el token **no va en el `.env`**: ese archivo
  está en el árbol del repo, y un token ahí adentro es una sesión de 7 días a un `git add -A`
  de distancia.

### Registrarlo en Claude

`npm run conectar` (`src/conectar.js`) resuelve la ruta absoluta desde `import.meta.url` y
corre el CLI por vos. Dos decisiones:

- **`--scope user`**, no el `local` que viene por defecto: el MCP es una herramienta del
  usuario, no de este repositorio. Con `local` solo aparecería trabajando dentro de esta
  carpeta, que es justo lo contrario de lo que se quiere.
- **Re-registrar es idempotente**: si ya estaba, lo quita y lo vuelve a agregar. `claude mcp
  add` falla sobre un nombre existente, y dejar al usuario adivinando que tiene que borrarlo
  primero es la fricción que el script viene a sacar. No se pierde nada: la sesión vive en el
  home, no en el registro.

`claude mcp add` **exige** el comando a ejecutar — es cómo el CLI sabe qué arrancar y no hay
forma de registrar un stdio sin decírselo. Lo que sí se puede es que no lo escriba una persona.

⚠️ El servidor se arranca desde cualquier directorio, así que **todo path se resuelve contra
`import.meta.url`, nunca contra el cwd**. `DIR_PAQUETE` en `config.js` es la raíz de esa
resolución; romperlo haría que el `.env` deje de encontrarse según desde dónde se lance.

## Operaciones peligrosas: cómo se confirman

El catálogo es curado, no generado: de los **221 endpoints** con capability del sistema hay
**228 herramientas** repartidas en seis grupos. No es solo una cuestión de tamaño (ningún cliente MCP maneja 221 tools).

De esas, **52 están marcadas como PELIGROSAS**: SQL masivo y deploy de FullGlass, cambio de
rama, aprobación del canario, facturación mensual, actualización masiva de precios de abonos,
actualización y aumentos programados de sueldos, y **las cinco que cambian quién puede qué**
(crear y editar usuarios, crear y editar roles, crear un webhook). Ninguna se ejecuta sin que
**una persona** lo confirme.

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

### Interruptores

| Variable | Qué apaga |
|----------|-----------|
| `SI_MCP_SIN_PELIGROSAS=1` | Las 52 peligrosas (todos los borrados incluidos). Deja el resto de las escrituras (cargar una tarea, editar un cliente) |
| `SI_MCP_SOLO_LECTURA=1` | Las 143 que escriben, peligrosas incluidas |
| `SI_MCP_GRUPOS=trabajo,negocio` | Todo lo que no sea de esos grupos. Vacío = todos |
| `SI_MCP_SIN_ELICITACION=1` | ⚠️ Al revés: **permite** las peligrosas sin confirmación humana |

Medido contra la base local, para el rol Administrador: **126** herramientas en total
(negocio 25, trabajo 30, infraestructura 10, gente 11, administración 31, peligrosas 18, más
`sistema_contexto`). Un usuario con 4 capabilities ve **22**.

⚠️ **126 es mucho**: varios clientes MCP empiezan a elegir mal pasadas las ~100 herramientas.
Para eso está `SI_MCP_GRUPOS`: quien abre el MCP a seguir tareas no tiene por qué cargar
también sueldos, facturación e infraestructura. No es una medida de seguridad —el filtro por
capability y la confirmación humana siguen igual—, es de foco.

## Administración: las rutas sin capability y la escalada de privilegios

El grupo `administracion` (usuarios, roles, espacios de trabajo, webhooks, notificaciones
personales y configuración) tiene tres particularidades que no aparecen en los demás.

### Rutas sin capability

`mi_cuenta_ver`, `mi_cuenta_editar`, `notificaciones_listar` y `notificaciones_marcar_leidas`
llevan `sinCapability: true` y se publican **siempre**. No es un agujero: el alcance es duro
por `userId` en el service, igual que `/me`, y no existe forma de pedir las de otro. Los campos
de `PUT /users/my-account` están whitelisteados en el servidor, así que por ahí no se puede
cambiar el rol propio.

Verificado: un usuario con 4 capabilities (ninguna de `usuarios:*`) ve esas cuatro herramientas
y le funcionan, mientras `usuarios_listar` le responde «te falta `usuarios:read`».

### Las cuatro operaciones que cambian quién puede qué

`usuarios_crear`, `usuarios_editar`, `roles_crear` y `roles_editar` son **las únicas del
sistema que modifican permisos**, así que van marcadas `peligrosa` y exigen confirmación
humana. No alcanza con una advertencia genérica: cada una lee el estado real y arma un resumen
que dice lo que importa.

- `roles_editar` muestra el **diff**: `Capabilities: 4 → 2`, qué se quita, qué se agrega y
  **a cuántos usuarios afecta**. Una lista plana de las 2 que quedan escondería que se están
  revocando 3. ⚠️ El `usersCount` solo lo trae el LISTADO de roles, no el detalle, así que el
  contexto hace esa segunda llamada a propósito.
- `usuarios_editar` compara contra el usuario actual y marca en rojo las dos escaladas:
  «🔴 CAMBIA DE ROL: X → Administrador», «🔴 El rol destino tiene el comodín `*`» y
  «🔴 SE LE RESETEA LA CONTRASEÑA».
- `usuarios_crear` resuelve el nombre del rol destino —«rol 7» no le dice nada a nadie— y
  avisa si tiene el comodín.

`usuarios_activar` **no** pide confirmación: es reversible con la misma llamada, y el backend
ya protege lo importante (nadie se desactiva a sí mismo, el último admin activo no se puede
dar de baja).

`webhooks_crear` también es peligrosa, por otro motivo: manda datos de la empresa a una URL de
afuera y, **sin `events`, la suscripción queda en `["*"]`** — todos los eventos del sistema. El
resumen lo dice en rojo. Listar, ver, probar y mirar el log de entregas no piden nada.

### La matriz de accesos es de DOBLE EJE

Hay cuatro herramientas y conviene entender por qué no son dos:

| Eje | Ver | Escribir |
|-----|-----|----------|
| Espacio → usuarios | `espacios_accesos_ver` | `espacios_accesos_set` |
| Usuario → espacios | `espacios_de_usuario_ver` | `espacios_de_usuario_set` |

**Cada eje reemplaza solo lo suyo.** Mandar la lista de usuarios de un espacio no toca los
accesos de esos usuarios a otros espacios, y viceversa. Las dos escrituras son reemplazos
completos: hay que leer primero y mandar la lista entera, porque quien no esté pierde el
acceso. Los administradores entran por su rol y nunca aparecen en la matriz.

Ojo con el efecto, porque el permiso de tareas es de **dos capas**: sacar a alguien de un
espacio lo deja sin ver esas tareas aunque conserve `tareas:read`.

### Formas de respuesta que no siguen la convención

`usuarios_listar` devuelve las filas en `data.users` y la paginación en `data.paginate`;
`roles_listar` las devuelve en `data.roles`. No usan el `data` + `meta` del resto del sistema
—es herencia del kernel— y está dicho en la descripción de cada herramienta, porque un modelo
que busque `data[0].id` no encuentra nada y concluye que no hay usuarios.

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
        ├── administracion.js # usuarios, roles, espacios, webhooks, notificaciones, config
        └── peligrosas.js # SQL/deploy de FullGlass, facturación, aumentos masivos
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

## Cobertura: 100 %, y cómo se mantiene

El catálogo cubre **todas** las rutas del backend salvo 13, cada una con su motivo.

⚠️ **Esto se perdió una vez y hay que entender por qué.** El catálogo es CURADO a mano, y eso
se desactualiza en silencio: se agrega un endpoint, nadie agrega la herramienta, y el agujero
recién aparece el día que alguien le pide a Claude algo que no puede hacer. Pasó con
`sitios_crear` (2026-12-09) — y al medirlo faltaban **116 rutas**, no una.

La respuesta no fue agregar esa herramienta: fue escribir **`mcp/auditar-cobertura.mjs`**
(`npm run auditar`), que cruza las rutas contra el catálogo en las **dos** direcciones, porque
fallan distinto:

- **rutas sin herramienta** → funcionalidad que el MCP no puede hacer;
- **herramientas con un path inexistente** → un 404 que el modelo no sabe interpretar. Un typo
  en el catálogo no lo detecta ningún test: el catálogo es *data*, no código que se ejecute.
  Encontró uno real al estrenarse (`sueldos_cuentas_ver`: el módulo sueldos no tiene `GET
  /cuentas/:id`, y el generador de ABM lo había asumido).

Sale con código distinto de 0 si hay algo no previsto, así que sirve como chequeo en CI.

### Las 13 excluidas

| Qué | Por qué |
|-----|---------|
| 12 rutas de archivos (subir, bajar, borrar adjuntos) | Subir es `multipart/form-data` y bajar devuelve binario. Una herramienta MCP intercambia JSON: no es política, no entra por ahí |
| `PUT /xubio/credenciales` | Un Client Secret escrito en un chat queda en la conversación. Se carga desde la pantalla; desconectar sí está |

La lista vive en `EXCLUIDAS` dentro del auditor, con el motivo al lado. Que estén ahí es la
diferencia entre «falta» y «se decidió» — sin eso serían ruido permanente y la auditoría
dejaría de mirarse, que es como un chequeo se vuelve inútil.

### Los ABM de catálogo se generan

Áreas, servicios, formas de facturación y cuentas de pago son el MISMO ABM (misma unicidad,
misma reactivación por 409 EXISTE_ELIMINADO + restore, mismas protecciones de borrado), así que
`abmCatalogo()` en `_tipos.js` genera sus 5-6 herramientas. Escribir 24 entradas a mano
garantizaba que una quedara distinta de las otras. ⚠️ No todas tienen `GET /{base}/{id}`:
`sinVer: true` lo omite, que es el bug que encontró el auditor.

### ¿228 herramientas no son demasiadas?

Claude Code las carga de forma **diferida** —las busca cuando las necesita— así que el número
pesa mucho menos de lo que parecía cuando el catálogo tenía 125. Para clientes que no lo hagan,
o simplemente para enfocar, está `SI_MCP_GRUPOS`.

## Conector REMOTO para Claude Duet (solo lectura)

> Agregado el 2026-12-14. **No reemplaza al MCP local**: lo complementa, y hace mucho menos.

### Por qué existe, si el stdio era una decisión

El MCP corre en la máquina de cada persona y eso no cambió: no agrega superficie pública y las
credenciales no salen de ahí. **Claude Duet corre en la nube** —tiene su propia computadora y
su propio navegador allá— así que un proceso local le resulta inalcanzable. La única forma de
que vea estas herramientas es una URL. Esto es esa excepción, y está acotada a propósito.

| | MCP local (stdio) | Conector remoto |
|---|---|---|
| Dónde corre | la computadora de cada uno | el servidor de la app |
| Clientes | Claude Code, Claude Desktop | Claude Duet, o cualquier cliente de conectores |
| Herramientas | **232** (lee y escribe) | **las de lectura** del rol de quien lo creó |
| Operaciones peligrosas | sí, con confirmación humana | **ninguna** |
| Credencial | refresh token en `~/.config`, rota sola | token personal en la URL del conector |

### Solo lectura, garantizado por TRES puertas

No alcanza con filtrar por la etiqueta `escribe` del catálogo: ese catálogo es data escrita a
mano, y una entrada mal marcada publicaría una herramienta que borra. Entonces:

1. **El filtro del catálogo** descarta `escribe`, `peligrosa` y `soloContexto`.
2. **El verbo**: `ejecutar()` arma el pedido con `method: 'GET'` **literal**. Una entrada mal
   marcada como de lectura pero con `metodo: 'DELETE'` no tiene por dónde salir.
3. **El backend**: la llamada pasa por `requireCapability` como cualquier otra.

Es el mismo criterio que la puerta de escritura de Xubio: lo que impide un accidente es que no
haya camino, no que esté documentado que no lo hay. Lo prueba **M27.3**, que nombra
`clientes_crear` a mano —una herramienta que ni siquiera está publicada— y verifica que el
cliente no se crea.

### El catálogo NO se duplica

Se importa del paquete `mcp/`, que es su única fuente y la que audita `npm run auditar`. Con
una copia en el backend, agregar una herramienta allá dejaría el conector desactualizado en
silencio, que es exactamente el problema que el auditor existe para evitar. El paquete se
ubica con `ubicarPaquete()`, igual que para servir el `.tgz`; si no está, el endpoint contesta
503 diciéndolo en vez de publicar una lista vacía.

⚠️ Se importan **solo** `catalogo/` y `permisos.js`, que son data y lógica pura. `config.js`
del paquete carga su propio `.env` y sale con `process.exit` si Node es viejo: importarlo desde
el backend sería meterle a ese proceso la configuración de otro.

### Un token POR PERSONA, hasheado, revocable

Tabla `mcp_tokens` (migración `0025`). La propiedad central del MCP es que **actúa como una
persona**: un token compartido rompería las dos cosas que se derivan de eso —que cada quien vea
solo lo que su rol permite, y que lo consultado tenga dueño—. Por eso la fila cuelga de
`userId`, el filtro de capabilities es el del dueño, y revocar uno no afecta a los demás.

- Se guarda **sha256**; el valor en claro se muestra **una sola vez**. Mismo trato que los
  tokens del agente de monitoreo.
- El usuario se **relee en cada pedido**: una baja o un cambio de rol vale al instante, no
  cuando al conector se le ocurra reconectar (**M27.5**).
- **Tope de 5 activos por persona**: una lista de credenciales de larga vida que crece sola es
  una lista que nadie revisa (**M27.9**).
- Se administran desde **Configuración → Conector de Claude**, sin capability: el alcance es
  duro por `userId`, como `/me`. Pedir una obligaría a repartir un permiso nuevo para que cada
  uno pueda conectar su propio Claude (**M27.6**).

### ⚠️ El token viaja en la URL

No es lo ideal, y no es por comodidad: un conector de Claude acepta servidores **sin auth o con
OAuth**, no headers a medida. Entonces el token va en el path (`/mcp/remoto/<token>`).

Lo que se hace al respecto:

- **`redactarUrl()`** lo tacha antes de que `actionTracking` y `errorLogs` lo persistan. Es la
  misma fuga que ya costó 38.553 filas con el `x-access-token` en claro, con la credencial en
  otro lugar; ahora la redacción es **por patrón** (cualquier hexadecimal de 32+ en una URL) y
  no por ruta, así que el próximo endpoint que reciba un secreto por URL ya está cubierto. Lo
  prueba **M27.8**, que busca el token en la base y falla si aparece.
- **Al desplegar**: conviene que nginx NO loguee el path de `/api/mcp/remoto/`.
- Es por persona y revocable de a uno, así que el radio de un token filtrado es «lo que esa
  persona puede leer», y se corta en un clic.

### Sin estado

`sessionIdGenerator: undefined`: cada pedido arma su servidor y su transporte y los cierra al
terminar. Para un conector de lectura no hay nada que recordar entre llamadas, y sin sesiones
no hay nada que expirar, limpiar ni filtrar entre usuarios — dos personas distintas no pueden
compartir estado porque no hay estado. El `GET` y el `DELETE` del protocolo contestan 405.

### Lo que NO está en el auditor de cobertura

`npm run auditar` cruza las rutas **con capability** de los módulos de negocio. Las de
`services/mcp/` quedan afuera por construcción, y está bien que así sea: administrar los
conectores es personal (sin capability) y el endpoint del conector **nunca** debería ser una
herramienta MCP — sería darle al modelo la capacidad de acuñarse credenciales.

### Cómo se conecta

1. Configuración → **Conector de Claude** → Crear conector.
2. Copiar la URL (se muestra una sola vez).
3. En Claude Duet: Ajustes → Conectores → agregar uno nuevo con esa URL.

⚠️ `PUBLIC_API_URL` tiene que estar seteada en el backend: de ahí sale la URL que se le entrega
a la persona. Sin eso arma una de `localhost`, que desde la nube no resuelve.
