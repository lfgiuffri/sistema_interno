# Sistema Interno — Servidor MCP

Trabajar con el Sistema Interno desde Claude: consultar clientes, abonos, proyectos, tareas,
documentación, incidencias, servidores, sitios, empleados y sueldos, y hacer las escrituras
cotidianas.

**Las herramientas que ves son las que tu rol permite.** Sin `abonos:read` no existe ninguna
herramienta de abonos en la sesión. El diseño y sus porqués están en
[`docs/mcp.md`](../docs/mcp.md).

## Dónde corre esto

**En tu computadora, no en el servidor.** Es la confusión más común y conviene sacarla de
entrada: el MCP es un programita que arranca Claude en tu máquina y que le habla a la API del
Sistema Interno por HTTPS, igual que el navegador cuando entrás al sistema.

Así que **no hace falta acceso al servidor para usarlo**:

| Necesitás | No necesitás |
|-----------|--------------|
| Una computadora con **Node.js 20.12 o posterior** | Acceso por SSH o consola al VPS |
| La carpeta `mcp/` (ver abajo cómo conseguirla) | La base de datos, ni levantar el backend |
| **Claude Code** o **Claude Desktop** | El resto del repositorio |
| Tu usuario y contraseña del Sistema Interno | Permisos de administrador |
| Llegar a `https://sys.positivemedia.com.ar` desde tu red | Que te instalen nada en el servidor |

Lo único que no se puede evitar es abrir **una terminal en tu propia máquina, una vez**, para
correr tres comandos. Un servidor MCP de tipo *stdio* es un programa que Claude ejecuta
localmente: no hay forma de darlo de alta desde la interfaz. (La alternativa que sí la
evitaría —un endpoint HTTP con OAuth en el backend— se evaluó y se descartó; el motivo está
en `docs/mcp.md`, dentro del repositorio.)

### Si sos del equipo y no tenés el repositorio

Necesitás la carpeta `mcp/`, nada más. Dos maneras:

**a) Clonando el repositorio**, si tenés acceso:

```bash
git clone <url-del-repo> sistema-interno
cd sistema-interno/mcp
```

**b) Pidiendo el paquete.** Quien tenga el repo corre:

```bash
cd mcp && npm pack
# genera sistema-interno-mcp-1.0.0.tgz (~55 KB)
```

y te pasa ese archivo. Vos lo descomprimís y entrás:

```bash
tar -xzf sistema-interno-mcp-1.0.0.tgz
cd package
```

En los dos casos seguís con los tres comandos de acá abajo.

### Cada uno entra con SU usuario

No compartas credenciales ni el archivo de sesión. El MCP **actúa como vos**: usa tu cuenta y
tu rol, y solo te muestra las herramientas que tus permisos habilitan. Si entrás con la cuenta
de otra persona, todo lo que hagas queda registrado a nombre de ella.

Si te falta una herramienta que esperabas, no es un problema del MCP: preguntale a `Claude` por
`sistema_contexto` y te va a decir exactamente qué capability te falta para pedirla.

## Puesta en marcha

Tres comandos, ninguna ruta, ninguna variable:

```bash
cd mcp
npm install
npm run login      # crea mcp/.env (te pregunta contra qué API) e inicia tu sesión
npm run conectar   # lo registra en Claude Code  (o: npm run conectar:desktop)
```

Y listo. Abrí o reiniciá Claude Code y escribí `/mcp` para verlo conectado.

`npm run login` pide usuario y contraseña (y el código MFA si tu cuenta lo tiene) y guarda un
refresh token en `~/.config/sistema-interno-mcp/credenciales.json` con permisos `0600`. La
contraseña no se guarda en ningún lado.

```bash
npm run estado        # ¿la sesión sigue válida? ¿con qué usuario y rol? ¿contra qué API?
npm run herramientas  # qué herramientas vas a ver en Claude
npm run salir         # borrar las credenciales
```

### Cambiar de API

Editá **una línea** de `mcp/.env`:

```bash
SI_API_URL=https://sys.positivemedia.com.ar/api
```

No hace falta volver a registrar nada en Claude: el servidor lee ese archivo al arrancar. Sí
hace falta `npm run login` de nuevo, porque la sesión es de la otra API.

### Si preferís registrarlo a mano

`npm run conectar` hace esto por vos (con la ruta ya resuelta):

```bash
claude mcp add sistema-interno --scope user -- node /ruta/a/sistema_interno/mcp/src/index.js
```

Dos detalles de ese comando:

- **No lleva `--env`.** Todo lo configurable vive en `mcp/.env`. Un parámetro que hay que
  repetir en cada registro es un parámetro que alguna vez se escribe mal.
- **`--scope user`**, no el `local` que viene por defecto: el MCP es una herramienta tuya, no
  de este repositorio, y con `local` solo aparecería trabajando dentro de esta carpeta.

El comando a ejecutar **sí o sí** hay que dárselo: es cómo `claude mcp add` sabe qué arrancar.
Lo que se puede evitar es que lo escriba una persona, y de eso se encarga `npm run conectar`.

### Claude Desktop

Si usás la app de escritorio en vez de Claude Code, el tercer comando es otro:

```bash
npm run conectar:desktop
```

Escribe `claude_desktop_config.json` por vos: respeta los servidores que ya tengas
configurados (agrega una clave, no reemplaza el archivo) y deja un `.bak` del anterior.
Después **cerrá y volvé a abrir Claude Desktop** — no alcanza con cerrar la ventana.

Si preferís editarlo a mano, es esto (también sin `env`):

```json
{
  "mcpServers": {
    "sistema-interno": {
      "command": "node",
      "args": ["/ruta/a/sistema_interno/mcp/src/index.js"]
    }
  }
}
```

## Configuración: `mcp/.env`

Lo crea `npm run login`. El modelo está en [`.env.example`](.env.example), con todas las
opciones comentadas. **Acá no van credenciales** — el token vive en el home.

| Variable | Default | Para qué |
|----------|---------|----------|
| `SI_API_URL` | `http://localhost:3010/api` | Base de la API. **Tiene que terminar en `/api`** |
| `SI_MCP_SOLO_LECTURA` | `0` | En `1`, no se publica ninguna herramienta que escriba |
| `SI_MCP_SIN_PELIGROSAS` | `0` | En `1`, apaga las 19 operaciones peligrosas y deja el resto de las escrituras |
| `SI_MCP_GRUPOS` | *(todos)* | Qué grupos cargar, separados por coma: `negocio,trabajo,infraestructura,gente,administracion,peligrosas` |
| `SI_MCP_SIN_ELICITACION` | `0` | ⚠️ En `1`, permite las peligrosas en clientes que no saben preguntarle a una persona. Leé abajo qué deja de valer |
| `SI_MCP_TTL_CONTEXTO_MS` | `60000` | Cada cuánto se relee `GET /me` para detectar cambios de permisos |
| `SI_MCP_TIMEOUT_MS` | `30000` | Timeout de cada llamada a la API |
| `SI_MCP_CONFIG_DIR` | `~/.config/sistema-interno-mcp` | Dónde viven las credenciales |

Lo que pongas en el entorno **pisa** al archivo, así que podés probar algo puntual sin tocarlo:

```bash
SI_MCP_SOLO_LECTURA=1 npm run herramientas
```

## Qué hay adentro

125 herramientas en seis grupos, de las cuales 56 escriben y 19 son peligrosas:

| Grupo | Cubre |
|-------|-------|
| `negocio` | clientes, abonos (listado, resumen, historial de precios, parte para el ERP), facturaciones, proyectos, cobranzas y grilla anual, áreas, servicios, formas de facturación |
| `trabajo` | tareas (listados con los 14 filtros, detalle, resumen, análisis, crear/editar/mover/clonar/comentar, lote), incidencias del portal, documentación con su buscador |
| `infraestructura` | servidores y métricas, sitios web con vistas y velocidad, chequeo manual, panel, estadísticas |
| `gente` | empleados y su ficha, vacaciones, sueldos e historial, planificación, cuentas |
| `administracion` | usuarios, roles y el catálogo de capabilities, espacios de trabajo y su matriz de accesos, webhooks, tu cuenta, tus notificaciones, configuración de negocio |
| `peligrosas` | SQL masivo y deploy de FullGlass, cambio de rama, aprobación del canario, facturación mensual, actualización masiva de precios y de sueldos, aumentos programados |

**Lo que sigue afuera**: todos los borrados y la escritura de la grilla de planificación de
sueldos.

> **Son muchas.** Varios clientes MCP empiezan a elegir mal pasadas las ~100 herramientas. Si
> usás el MCP para una cosa en particular, cargá solo lo que necesites:
> `SI_MCP_GRUPOS=trabajo,administracion` baja de 126 a 62.

### Las cuatro que no piden ninguna capability

`mi_cuenta_ver`, `mi_cuenta_editar`, `notificaciones_listar` y `notificaciones_marcar_leidas`
están siempre disponibles. Solo pueden tocar **lo tuyo**: el alcance es por `userId` en el
servidor, igual que `/me`, y los campos del perfil están whitelisteados (no hay forma de
cambiarse el rol por ahí).

## Las operaciones peligrosas

Las 19 marcadas con ⚠️ **no se ejecutan sin que una persona lo confirme**. Son las que mueven
plata, tocan producción de los clientes, o **cambian quién puede qué** (crear y editar
usuarios, crear y editar roles, crear un webhook). Van en dos pasos:

1. `..._preview` corre la vista previa **real** del sistema (la misma que la pantalla muestra
   en su modal) y devuelve un `tokenConfirmacion`.
2. `..._aplicar` exige ese token. Antes de llamar a la API, el servidor MCP te muestra un
   cuadro con la advertencia y el resumen, y tenés que escribir **CONFIRMO**.

El token queda atado a los valores que se previsualizaron: si cambia aunque sea un id, deja de
servir. Vale 10 minutos y es de un solo uso.

Las que no tienen vista previa propia (editar un rol, cambiar de rol a un usuario, aprobar el
canario) leen el estado real y te muestran **la diferencia**: `Capabilities: 4 → 2`, qué se
quita, qué se agrega y a cuántas personas afecta.

> **Por qué esto es una confirmación y no un trámite**: la pregunta viaja por el protocolo MCP
> hasta el cliente, que te la muestra a vos. El modelo no puede contestarla — la respuesta no
> pasa por él.

Si tu cliente MCP no sabe hacer esa pregunta, las peligrosas **se niegan** y el log lo dice al
arrancar. `SI_MCP_SIN_ELICITACION=1` las habilita igual, pero entonces la confirmación la
cumple el modelo llamando a las dos herramientas seguidas: deja de ser una confirmación
humana. Si no lo necesitás, mejor hacelas desde la pantalla.

Para apagarlas del todo sin apagar el resto de las escrituras: `SI_MCP_SIN_PELIGROSAS=1`.

## Problemas frecuentes

| Síntoma | Qué pasa |
|---------|----------|
| «No hay sesión guardada» | Falta `npm run login`, o `SI_MCP_CONFIG_DIR` apunta a otro lado |
| Apunta a la API equivocada | Mirá `npm run estado`: dice qué `.env` leyó y con qué URL quedó |
| «Falta `mcp/.env`» al conectar | Corré `npm run login` primero: es el que lo crea |
| «Node … es muy viejo» | Hace falta Node 20.12 o posterior. Actualizalo desde [nodejs.org](https://nodejs.org) |
| `npm run conectar` dice que no encuentra `claude` | No tenés Claude Code instalado. Si usás la app de escritorio, es `npm run conectar:desktop` |
| En Claude Desktop no aparece después de conectarlo | Hay que cerrar la app entera y volver a abrirla, no solo la ventana |
| «La sesión guardada venció» | Pasaron más de 7 días sin usarlo. `npm run login` otra vez |
| «La API devolvió algo que no es JSON» | `SI_API_URL` mal puesta (falta `/api`) o el backend está caído |
| No aparece una herramienta que esperabas | Usá `sistema_contexto` desde Claude: dice qué capability te falta |
| Error de parseo en el cliente MCP | Algo escribió en **stdout**, que es el canal del protocolo. Usá `log()` de `config.js` |
| «Este cliente MCP no sabe pedirle una confirmación a una persona» | El cliente no declara `elicitation`. Hacé esa operación desde la pantalla, o leé arriba qué implica `SI_MCP_SIN_ELICITACION=1` |
| «Lo que se quiere ejecutar NO es lo que se previsualizó» | Cambió algún valor entre el preview y la ejecución. Volvé a correr el preview con los valores definitivos |
| «El token de confirmación no existe» | Venció (10 min), ya se usó, o no se corrió el preview |
