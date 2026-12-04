# Sistema Interno — Servidor MCP

Trabajar con el Sistema Interno desde Claude: consultar clientes, abonos, proyectos, tareas,
documentación, incidencias, servidores, sitios, empleados y sueldos, y hacer las escrituras
cotidianas.

**Las herramientas que ves son las que tu rol permite.** Sin `abonos:read` no existe ninguna
herramienta de abonos en la sesión. El diseño y sus porqués están en
[`docs/mcp.md`](../docs/mcp.md).

## Instalación

```bash
cd mcp
npm install
```

## Iniciar sesión (una sola vez)

Apuntá a la API que corresponda y logueate con **tu** cuenta del sistema:

```bash
# Desarrollo (backend local en :3000)
SI_API_URL=http://localhost:3000/api npm run login

# Producción
SI_API_URL=https://sys.positivemedia.com.ar/api npm run login
```

Pide usuario y contraseña, y el código de 6 dígitos si tenés MFA. Guarda un refresh token en
`~/.config/sistema-interno-mcp/credenciales.json` con permisos `0600`. La contraseña no se
guarda en ningún lado.

```bash
npm run estado        # ¿la sesión sigue válida? ¿con qué usuario y rol?
npm run herramientas  # qué herramientas vas a ver en Claude
npm run salir         # borrar las credenciales
```

## Conectarlo a Claude Code

```bash
claude mcp add sistema-interno \
  --env SI_API_URL=https://sys.positivemedia.com.ar/api \
  -- node /home/leonel/Documentos/positivemedia/sistema_interno/mcp/src/index.js
```

Para Claude Desktop, en `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "sistema-interno": {
      "command": "node",
      "args": ["/home/leonel/Documentos/positivemedia/sistema_interno/mcp/src/index.js"],
      "env": { "SI_API_URL": "https://sys.positivemedia.com.ar/api" }
    }
  }
}
```

> La ruta tiene que ser **absoluta** en los dos casos.

## Variables de entorno

| Variable | Default | Para qué |
|----------|---------|----------|
| `SI_API_URL` | `http://localhost:3010/api` | Base de la API. **Tiene que terminar en `/api`** |
| `SI_MCP_SOLO_LECTURA` | `0` | En `1`, no se publica ninguna herramienta que escriba |
| `SI_MCP_SIN_PELIGROSAS` | `0` | En `1`, apaga las 14 operaciones peligrosas y deja el resto de las escrituras |
| `SI_MCP_SIN_ELICITACION` | `0` | ⚠️ En `1`, permite las peligrosas en clientes que no saben preguntarle a una persona. Leé abajo qué deja de valer |
| `SI_MCP_TTL_CONTEXTO_MS` | `60000` | Cada cuánto se relee `GET /me` para detectar cambios de permisos |
| `SI_MCP_TIMEOUT_MS` | `30000` | Timeout de cada llamada a la API |
| `SI_MCP_CONFIG_DIR` | `~/.config/sistema-interno-mcp` | Dónde viven las credenciales |

Apuntarlo a producción en modo lectura es una combinación razonable para consultar sin riesgo:

```bash
SI_API_URL=https://sys.positivemedia.com.ar/api SI_MCP_SOLO_LECTURA=1
```

## Qué hay adentro

95 herramientas en cinco grupos, de las cuales 41 escriben y 14 son peligrosas:

| Grupo | Cubre |
|-------|-------|
| Negocio | clientes, abonos (listado, resumen, historial de precios, parte para el ERP), facturaciones, proyectos, cobranzas y grilla anual, áreas, servicios, formas de facturación |
| Trabajo | tareas (listados con los 14 filtros, detalle, resumen, análisis, crear/editar/mover/clonar/comentar, lote), incidencias del portal, documentación con su buscador |
| Infraestructura | servidores y métricas, sitios web con vistas y velocidad, chequeo manual, panel, estadísticas, cotización |
| Gente | empleados y su ficha, vacaciones, sueldos e historial, planificación, cuentas |
| **Peligrosas** | SQL masivo y deploy de FullGlass, cambio de rama, aprobación del canario, facturación mensual, actualización masiva de precios y de sueldos, aumentos programados |

**Lo que sigue afuera**: todos los borrados y la escritura de la grilla de planificación de
sueldos.

## Las operaciones peligrosas

Las 14 marcadas con ⚠️ **no se ejecutan sin que una persona lo confirme**. Van en dos pasos:

1. `..._preview` corre la vista previa **real** del sistema (la misma que la pantalla muestra
   en su modal) y devuelve un `tokenConfirmacion`.
2. `..._aplicar` exige ese token. Antes de llamar a la API, el servidor MCP te muestra un
   cuadro con la advertencia y el resumen, y tenés que escribir **CONFIRMO**.

El token queda atado a los valores que se previsualizaron: si cambia aunque sea un id, deja de
servir. Vale 10 minutos y es de un solo uso.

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
| «La sesión guardada venció» | Pasaron más de 7 días sin usarlo. `npm run login` otra vez |
| «La API devolvió algo que no es JSON» | `SI_API_URL` mal puesta (falta `/api`) o el backend está caído |
| No aparece una herramienta que esperabas | Usá `sistema_contexto` desde Claude: dice qué capability te falta |
| Error de parseo en el cliente MCP | Algo escribió en **stdout**, que es el canal del protocolo. Usá `log()` de `config.js` |
| «Este cliente MCP no sabe pedirle una confirmación a una persona» | El cliente no declara `elicitation`. Hacé esa operación desde la pantalla, o leé arriba qué implica `SI_MCP_SIN_ELICITACION=1` |
| «Lo que se quiere ejecutar NO es lo que se previsualizó» | Cambió algún valor entre el preview y la ejecución. Volvé a correr el preview con los valores definitivos |
| «El token de confirmación no existe» | Venció (10 min), ya se usó, o no se corrió el preview |
