# Sistema Interno — Servidor MCP

Trabajar con el Sistema Interno desde Claude.

**Las herramientas que ves son las que tu rol permite.**

## Dónde corre esto

**En tu computadora, no en el servidor.** Es la confusión más común y conviene sacarla de
entrada: el MCP es un programita que arranca Claude en tu máquina y que le habla a la API del
Sistema Interno por HTTPS, igual que el navegador cuando entrás al sistema.

Así que **no hace falta acceso al servidor para usarlo**:

| Necesitás | No necesitás |
|-----------|--------------|
| Una computadora con **Node.js 20.12 o posterior** | Acceso por SSH o consola al VPS |
| Llegar a la URL del sistema | La base de datos, ni levantar el backend |
| **Claude Code** o **Claude Desktop** | El resto del repositorio |
| Tu usuario y contraseña del Sistema Interno | Permisos de administrador |
| Nada más: el cliente lo reparte la app | Que te instalen nada en el servidor |

Lo único que no se puede evitar es abrir **una terminal en tu propia máquina, una vez**. Un
servidor MCP de tipo *stdio* es un programa que Claude ejecuta localmente: no hay forma de
darlo de alta desde la interfaz. (La alternativa que sí la
evitaría —un endpoint HTTP con OAuth en el backend— se evaluó y se descartó; el motivo está
en `docs/mcp.md`, dentro del repositorio.)

### Instalación en un comando

**La app reparte su propio cliente**, así que no hace falta el repositorio ni que nadie te
mande nada:

```bash
curl -fsSL https://sys.positivemedia.com.ar/api/mcp/instalar.sh -o instalar.sh
bash instalar.sh
```

Te pide tu usuario y contraseña del Sistema Interno (y el código MFA si lo tenés) y hace todo
el resto: descarga el cliente, verifica que llegó entero, instala, deja la configuración
apuntando a la API correcta, guarda tu sesión y lo registra en Claude. Es idempotente —
correrlo de nuevo actualiza la instalación sin perder nada.

Por defecto instala en `~/sistema-interno-mcp`. Para otro lado: `bash instalar.sh /otra/ruta`.

> Se descarga primero y se corre después, en vez de `curl … | bash`, para que puedas leer el
> script antes de ejecutarlo. Son 130 líneas.

### Si tenés el repositorio

```bash
cd sistema-interno/mcp
npm install
npm run login
npm run conectar
```

### Cada uno entra con SU usuario

No compartas credenciales ni el archivo de sesión. El MCP **actúa como vos**: usa tu cuenta y
tu rol, y solo te muestra las herramientas que tus permisos habilitan. Si entrás con la cuenta
de otra persona, todo lo que hagas queda registrado a nombre de ella.

Si te falta una herramienta que esperabas, no es un problema del MCP: preguntale a `Claude` por
`sistema_contexto` y te va a decir exactamente qué capability te falta para pedirla.

## Comandos del día a día

```bash
npm run estado        # ¿la sesión sigue válida? ¿con qué usuario y rol? ¿contra qué API?
npm run herramientas  # qué herramientas vas a ver en Claude
npm run salir         # borrar las credenciales
npm run login         # volver a iniciar sesión
npm run actualizar    # traer la última versión del cliente
npm run auditar       # ¿el catálogo cubre todo lo que hace la app?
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

## Actualizarlo

El catálogo de herramientas vive en el cliente, así que una copia vieja no conoce las
herramientas nuevas ni los cambios de reglas. El MCP **se da cuenta solo y avisa**:

- al arrancar, en el log;
- en `npm run estado`;
- y dentro de `sistema_contexto`, así que si le preguntás a Claude te lo va a decir.

Actualizar es un comando, y **no vuelve a pedirte la contraseña**:

```bash
cd ~/sistema-interno-mcp
npm run actualizar
```

Tu `.env` y tu sesión quedan como estaban: el paquete no los contiene, así que no los toca.
Después reiniciá Claude para que tome las herramientas nuevas.

> Si instalaste clonando el repositorio, se actualiza con `git pull` y el comando te lo dice.

### Por qué no se actualiza solo

El agente de monitoreo sí lo hace, y ahí está bien: corre en un VPS de la empresa que la app
ya puede comandar. Este corre en **tu computadora**. Dejar que el servidor reemplace código
ahí convierte un servidor comprometido en ejecución de código en las máquinas de todo el
equipo — llaves SSH, archivos personales, credenciales de otras cosas. Es un salto de alcance
que no compensa ahorrarse un comando.

## Configuración: `mcp/.env`

Lo crea `npm run login`. El modelo está en [`.env.example`](.env.example), con todas las
opciones comentadas. **Acá no van credenciales** — el token vive en el home.

| Variable | Default | Para qué |
|----------|---------|----------|
| `SI_API_URL` | `http://localhost:3010/api` | Base de la API. **Tiene que terminar en `/api`** |
| `SI_MCP_SOLO_LECTURA` | `0` | En `1`, no se publica ninguna herramienta que escriba |
| `SI_MCP_SIN_PELIGROSAS` | `0` | En `1`, apaga las 52 operaciones peligrosas (incluidos TODOS los borrados) y deja el resto de las escrituras |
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

**228 herramientas en seis grupos**, de las cuales 143 escriben y 52 son peligrosas. Cubren el
**100 % de lo que la aplicación puede hacer**, salvo 13 rutas excluidas con motivo (ver abajo).

| Grupo | Cubre | Herramientas |
|-------|-------|--------------|
| `negocio` | clientes y sus accesos al portal, abonos, facturaciones, proyectos, cobranzas, áreas, servicios, formas de facturación | 59 |
| `trabajo` | tareas y sus listas, incidencias del portal, documentación y sus espacios propios | 62 |
| `infraestructura` | servidores, sitios web y sus vistas, panel, estadísticas | 24 |
| `gente` | empleados, vacaciones, sueldos, planificación, cuentas de pago | 21 |
| `administracion` | usuarios, roles, espacios de trabajo y su matriz, webhooks, tu cuenta, tus notificaciones, configuración, Xubio | 43 |
| `peligrosas` | SQL masivo y deploy de FullGlass, facturación mensual, aumentos masivos | 20 |

### Lo que NO está, y por qué

Solo 13 rutas, todas con una razón concreta (la lista vive en `auditar-cobertura.mjs`):

- **12 de archivos** — subir un adjunto es `multipart/form-data` y bajarlo devuelve binario. Una
  herramienta MCP intercambia JSON: no es una decisión de política, es que no entra por ahí.
- **Cargar las credenciales de Xubio** — un Client Secret escrito en un chat queda en la
  conversación. Eso se hace desde la pantalla. Desconectar sí está.

### Auditoría

```bash
npm run auditar
```

Cruza **todas** las rutas del backend contra el catálogo, en las dos direcciones: rutas sin
herramienta (funcionalidad que falta) y herramientas apuntando a un path inexistente (un typo
que daría un 404 raro). Sale con código distinto de 0 si hay algo no previsto, así que sirve
como chequeo en CI.

Existe porque el catálogo es curado a mano y eso se desactualiza en silencio: cuando se escribió
este auditor faltaban **116 rutas** y nada lo decía.

> **¿228 herramientas no son demasiadas?** Claude Code las carga de forma diferida (las busca
> cuando las necesita), así que el número pesa mucho menos de lo que parece. Si tu cliente no
> hace eso, o simplemente querés foco, `SI_MCP_GRUPOS=trabajo,negocio` carga solo esos grupos.

## Las operaciones peligrosas

Las 52 marcadas con ⚠️ **no se ejecutan sin que una persona lo confirme**. Son las que mueven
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
| Falta una herramienta que te dijeron que existe | Tu copia quedó vieja: `npm run actualizar` |
