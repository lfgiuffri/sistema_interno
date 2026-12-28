# CLAUDE.md — Guía para IA (Sistema Interno)

> Contexto completo para que Claude (o cualquier IA) programe el Sistema Interno de forma
> autónoma. Leé este archivo primero. Para el detalle, ver `docs/`. El PRD del producto vive
> en `../PRD.md` y el análisis del sistema PHP legado en `../analisis_app_php/`.

## Qué es

**Sistema Interno de Positive Media**: app de administración de la empresa (clientes, abonos,
proyectos, empleados, sueldos, tareas). Arquitectura **SINGLE-TENANT**: una sola base de
datos, sin planes ni billing, sin signup público — los usuarios los crea un administrador.
Permisos por **capabilities granulares** (`modulo:accion`).

## Stack

| Componente | Tecnología | Puerto | Path |
|------------|-----------|--------|------|
| Backend | Node.js ESM · Express · Sequelize 6 · MariaDB/MySQL | 3010 | `backend/` |
| Frontend | Vue 3 · Ionic · Vite · Capacitor · Pinia · Tailwind | 8100 | `frontend/` |
| E2E | Playwright (api / ui / websocket) | — | `e2e/` |

## Comandos esenciales

```bash
# Backend
cd backend && npm run init_db   # provisión: crea DB + schema + seed (rol Administrador + admin)
cd backend && npm run dev       # dev (babel-node + nodemon) en :3010
cd backend && npm run build     # build a build/
cd backend && npm run migrar_legado -- --confirmar   # copia los DATOS del PHP legado (docs/migracion-legado.md)

# Frontend
cd frontend && npm run dev      # dev en :8100
cd frontend && npm run build    # vue-tsc + vite build (debe quedar VERDE)

# E2E (requiere backend + frontend corriendo)
cd e2e && npm test

# MCP (trabajar con el sistema desde Claude)
# No se instala nada: se conecta con la URL de Configuración → Conector de Claude.
cd backend && npm run auditar   # cruza las rutas del backend contra el catálogo (correr al agregar un endpoint)
```

Docs interactivas: `http://localhost:3010/api/docs` (Scalar) · spec: `/api/openapi.json`.
Login inicial: `admin` / `ADMINPASS` (default admin123).

---

## Arquitectura (single-tenant)

### Base de datos única
- `backend/src/database.js` — conexión única (env `DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASS`)
  y singleton de modelos (`getModels()`), inicializados al boot (`initDatabase()`).
- `backend/src/associations.js` — auto-discovery de modelos (factories `define<X>Model(db)`
  en carpetas `models/` de `kernel/`, `modules/` y `services/`). No hay registro central.
- `middlewares/dbContext.js` inyecta `req.db` / `req.models` en cada request (los services
  siguen recibiendo `models`: el contrato de los módulos no cambió al pasar a single-tenant).
- **NO existe** base maestra, tenants, planes, billing, signup, Auth0 ni passwordless.

### kernel/ (infra) vs modules/ (pluggable)
```
backend/src/
├── kernel/
│   ├── users/               # User, Role, RoleCapability, LoginAttempt + auth/roles/users
│   ├── auth/                # password (argon2id), mfa (TOTP), session (JWT), lockout
│   ├── registry/models/     # Config, ActionTracking, ErrorLog
│   ├── realtime/            # presence.js (presencia + broadcast, rooms user:<id> y 'app')
│   ├── config-registry/  vault/  mail/  migrations/
│   ├── capability.js  moduleLoader.js  handlerRegistry.js
│   └── index.js             # BARREL: superficie pública de infra para los módulos
├── modules/                 # PLUGGABLE — cada uno con module.manifest.js
│   ├── abonos/ areas/ clientes/ dashboard/ documentacion/ empleados/ espacios/
│   ├── mantenimiento/       # servidores (agente, métricas) + sitios web (uptime, dominio, TLS)
│   ├── xubio/               # integración con el ERP (fase 0: solo lectura)
│   ├── formas-facturacion/ proyectos/ servicios/ sueldos/ tareas/
│   └── settings/            # infra (montado explícito en routes.js)
├── services/                # storage, webhooks, embeddings, ai, scheduler, push, sandbox,
│                            # openapi, me, notifications, migrations runner
└── database.js  associations.js  app.js  routes.js  index.js
```

Regla de oro: **un módulo de `modules/` importa infra SOLO desde `kernel/index.js`** (el barrel).

### Flujo de request
```
helmet → json → globalRateLimit → req.io
  → dbContext → actionTracking
  → [auth: rate limit propio, público]
  → [resto: verifyAccessToken → requireCapability(por ruta)]
```

### Auth (`kernel/users/controllers/auth.controller.js`)
- `POST /api/auth/signin { username, password }` → `{ accessToken, refreshToken, expiresIn, user }`
  (o `{ mfaRequired, mfaToken }`). Acepta username o email.
- Password argon2id (back-compat bcrypt con rehash-on-login). MFA/TOTP opcional con backup codes.
- **Lockout** (`kernel/auth/lockout.service.js`): 5 fallos/15min por usuario+IP → 429
  `LOGIN_LOCKED`; 15 fallos por IP → bloquea la IP. El username solo nunca bloquea (anti-DoS).
  Un login exitoso limpia los fallos del usuario/IP.
- Tokens con payload mínimo `{ id, username, type }`: el rol y el estado activo se releen de
  la base en CADA verify → una baja o cambio de rol impacta de inmediato.
- `POST /auth/refresh` (x-refresh-token) · `POST /auth/change-password` (step-up, min 8)
  · `POST /auth/mfa/{enroll,activate,disable,login}` · `GET /auth/mfa/status`.
- Headers: `x-access-token` / `x-refresh-token`. No existen x-api-key ni x-master-key.

### Permisos: capabilities granulares
- Un rol = set de capabilities (`RoleCapability`). El rol **Administrador** (seed) es
  `isSystem` + capability `*`: no se edita ni se elimina, y el comodín NO es asignable a
  otros roles. Deny-by-default.
- Cada ruta declara su capability con `requireCapability('modulo:accion')`. Las declaran los
  módulos en su manifest, o `registerCapabilities([...])` en rutas de kernel/services.
- Catálogo por prefijo de módulo (`usuarios:read`, `usuarios:create`, `usuarios:update`,
  `usuarios:toggle`, `usuarios:delete`, `roles:*`, `webhooks:manage`, y las de cada módulo
  de negocio; `tareas:analisis` gatea la pantalla de Análisis de tareas aparte de
  `tareas:read`; `incidencias:estado` está separada de `incidencias:update` porque mover el
  estado es lo que le dispara el mail al cliente; `clientes:usuarios` reparte accesos al
  portal, que no es lo mismo que editar la ficha de un cliente). El catálogo completo es el del PRD §4 — todos los módulos están construidos.
- `GET /me` → `{ user, modules, capabilities, declaredCapabilities }`: el frontend arma el
  menú y gatea acciones con eso (store `me`: `can(cap)` / `canAny(modulo)`).
- ⚠️ **El buscador de usuarios no filtró NUNCA hasta 2026-12-10**, y es la tercera vez que pica
  el mismo patrón: el controller leía `search` de `matchedData(req)` —que devuelve SOLO los
  campos validados— y el validator no lo declaraba, así que el parámetro llegaba al servidor y
  se descartaba en silencio. La respuesta era un **200 con todos los usuarios**: plausible,
  sin error, imposible de notar leyendo el controller (donde el filtro está bien escrito).
  **El validator ES la lista blanca real** — mismo bug que el `precio` del abono y que los ids
  en null del mapeo de Xubio. De paso se fueron `name`, `username`, `roles` y `roleLabels`, que
  estaban declarados pero el controller no mira: prometían un filtro inexistente, y el MCP los
  ofrecía como entrada (un modelo que los usara se quedaba con el listado entero creyendo que
  había filtrado).
  ⚠️ **El test que lo cubría pasaba CON el bug**: solo pedía que el admin estuviera en la
  lista, y con la búsqueda rota venían todos. Lo que lo hacía fallar era otra cosa (con
  suficientes usuarios de prueba el admin se caía de la primera página), así que durante meses
  señaló un problema que no era y tapó el de verdad. Ahora M7.11 prueba el caso **negativo**:
  una búsqueda sin coincidencias tiene que dar CERO. Con el bug puesto daba 30 — verificado
  rompiéndolo a propósito.
- Protecciones de usuarios: nadie se desactiva/elimina/cambia el rol a sí mismo; el ÚLTIMO
  admin activo no se puede desactivar/eliminar/degradar; unicidad de username/email contra
  no-eliminados. `PUT /users/my-account` permite editar el perfil PROPIO sin capability
  (campos whitelisteados: nombre, apellido, email, avatar, password).

### Realtime (Socket.IO)
- Auth en el handshake: `io(url, { auth: { token } })`. Rooms: `user:<id>` (personal) +
  `app` (global). Presencia + broadcast en `kernel/realtime/presence.js`
  (`presence:list`, `broadcast:subscribe/send` → evento `broadcast:<channel>`).

### Scheduler
- `services/scheduler`: UN job repetible (BullMQ si hay Redis, setInterval si no), tick por
  minuto que ejecuta los handlers registrados: `handler = { name, run({ db, models, io }) }`.

### Envelope de respuesta
Siempre vía `responseManager`: `{ success, code, message, timestamp, data, meta }`.
Paginación en `meta` (helper `Paginate`). Validación: express-validator → 422.

### Migraciones
- Carpeta única `backend/src/migrations/*.js` (`export const up = async (sequelize, Sequelize)`),
  idempotentes (MariaDB hace COMMIT implícito en DDL). Corren al boot (`AUTO_MIGRATE!=false`).
  ⚠️ `showAllTables()` devuelve OBJETOS (`{ tableName, schema }`), no strings: normalizá con
  `String(t?.tableName ?? t)` o el guard de idempotencia nunca corta.
- Instalación nueva: `npm run init_db` (CREATE DATABASE + `sync()` + seeds condicionales).
- **Todo cambio de schema sobre una base con datos → migración**, nunca `sync({alter})`.

### ⚠️ El CONECTOR cambia los tipos que se leen (2026-12-15)

`DBDRIVER` no es solo cómo se conecta: **decide de qué TIPO vuelven las columnas**. Medido
contra la misma base, el mismo modelo y la misma consulta:

| | `DataTypes.JSON` | `DECIMAL` |
|---|---|---|
| `DBDRIVER=mariadb` | arreglo/objeto | `5` (number) |
| `DBDRIVER=mysql` | **`"[{…}]"` (string)** | **`"5.00"` (string)** |

En MariaDB `JSON` es un ALIAS de LONGTEXT (no hay tipo nativo), así que por el cable viaja
texto; el conector `mariadb` lo parsea porque sabe que el atributo del modelo es JSON, y
`mysql2` solo parsea el JSON NATIVO de MySQL. Sequelize no lo compensa, y **`raw: true` no es
la causa**: pasa también sobre una instancia.

Esto importa porque **desarrollo corre con `mariadb` y producción con `mysql`**
(`docs/deploy-vps-oracle.md`): el mismo código devuelve tipos distintos en las dos máquinas y
SIEMPRE anda en la que se prueba. No tira un error — devuelve otro tipo y el código sigue.
Costó cuatro bugs mudos, tres de ellos encontrados juntos el 2026-12-15:

- **La ficha del servidor no renderizaba.** `servidor_metricas.discos` llegaba como texto; un
  string tiene `.length`, así que el `v-if` daba true, el `v-for` iteraba CARACTERES y el
  `.toFixed()` tiraba sobre undefined. El listado andaba porque no pinta discos.
- **Los backup codes de MFA no servían para entrar.** `.indexOf(hash)` sobre el JSON crudo
  encuentra el hash igual (es subcadena), así que daba por VÁLIDO el código y explotaba en el
  `.filter()` siguiente: 500 que no nombraba a MFA.
- **Ningún webhook se disparaba.** `eventMatches` arranca con `Array.isArray(...)`: correcto
  en sí mismo, pero con un string ninguna suscripción matcheaba nunca. Sin error, sin entrega
  fallida, sin nada que mirar en el historial.
- **No se podía autorizar NINGÚN conector MCP** (encontrado el 2026-12-28). `redirectPermitido`
  leía `oauth_clients.redirectUris` —columna JSON— con el mismo `Array.isArray(...)`: con un
  string la lista blanca quedaba vacía y toda autorización moría con «el redirect_uri no
  coincide con el que registró el cliente», un mensaje que culpa al cliente. En producción no
  se ve porque ahí MySQL 8 tiene JSON NATIVO y `mysql2` sí lo parsea; se ve **corriendo el
  backend local con `DBDRIVER=mysql`**, que es justamente el chequeo que esta regla pide. Lo
  tapaba todo: con eso roto, M30 y M31 (12 tests) fallaban y no se podía verificar nada más
  con el conector de producción.

**La regla**: toda lectura de una columna JSON pasa por **`jsonColumna` / `jsonColumnaArray`**
(`libs/jsonColumna.js`, en el barrel). Son idempotentes, así que el mismo código sirve con los
dos conectores. Los `DECIMAL` que la API promete como número van con `Number()` — el listado de
servidores ya lo hacía y la ficha no, y por eso los dos endpoints del mismo recurso devolvían
tipos distintos. ⚠️ **Un test de esto no muerde con `DBDRIVER=mariadb`**: para verlo fallar hay
que levantar el backend con `DBDRIVER=mysql` (M20.9 se verificó así).
Los tres tienen cobertura desde el mismo día: **M20.9/M20.10** (servidores), **M28** (MFA:
enrolar, activar, login de dos pasos, backup code de un solo uso, step-up para desactivar) y
**M29** (webhooks: a quién le llega cada evento, entrega real contra un receptor HTTP local
con verificación de la firma HMAC, inactivas, log y receptor caído). Los tres se verificaron
rompiendo el arreglo a propósito **con `DBDRIVER=mysql`**, que es la única forma de que
muerdan. Antes de esto, MFA tenía UN test (`/auth/mfa/status` devolviendo false) y webhooks
ninguno — por eso los dos bugs llegaron a producción.

---

## Frontend (design system propio)

- **Dirección** (PRD §7.0): neutros zinc + UN acento esmeralda (`#0F7660`), estética sobria
  tipo Linear/Notion, bordes 1px, sombras casi nulas, densidad media (filas 44px), tipografía
  **Geist** (self-hosted vía @fontsource). Nada de índigo/púrpura genérico. Sin emojis en UI.
- **Tokens**: CSS vars `--s-*` (tripletas RGB) en `src/theme/global.css`, mapeadas en
  `tailwind.config.js` (`bg-surface`, `text-ink`, `border-line`, `bg-accent`, …). Tema claro
  default + oscuro con clase `.dark` (composable `useTheme`, persiste y sigue al sistema).
- **Clases compuestas del DS**: `ds-card`, `ds-btn-{primary,secondary,ghost,danger}`,
  `ds-input`, `ds-label`, `ds-error`, `ds-hint`, `ds-badge-*`, `ds-table`, `ds-skeleton`,
  `ds-modal(-backdrop)`, `ds-enter`. Usalas antes de inventar estilos nuevos.
- **Shell**: `views/AppShell.vue` — split-pane con menú lateral por grupos, filtrado por
  capabilities (`meStore.canAny('<modulo>')`). Agregar módulo nuevo = sumar la entrada al
  array `NAV` + la ruta lazy en `router/index.ts`.
- **Stores** (Pinia setup stores, feature-scoped): `auth` (login/MFA/logout), `me`
  (`loadContext()` → GET /me; `can`/`canAny`), `users`, `roles`, `mfa` y los de cada módulo +
  `reset.ts` (limpieza al logout — registrá ahí todo store nuevo).
- **Páginas**: root `<IonPage>`, datos en `onIonViewWillEnter`, acciones gateadas con
  `meStore.can(...)`, estados de carga (skeleton) + vacío + error SIEMPRE.
- **Los modales NO cierran al tocar el fondo oscurecido** (2026-09-22). Son casi todos
  formularios, y un click al costado —o un dedo que roza el borde en el celular— borraba lo
  cargado sin preguntar. Se sale por el botón «Cerrar»/«Cancelar» o con **Escape**, que son
  gestos deliberados. Son DOS familias y hay que respetar las dos: los modales propios llevan
  el div `.ds-modal-backdrop` **sin `@click.self`**, y las alertas de Ionic van con
  `backdropDismiss: false` en `alertController.create()`. Corolario: sin salida por el fondo,
  **un modal sin botón de cierre visible queda trabado** — es lo primero que hay que mirar al
  agregar uno (hoy los 31 modales y las 25 alertas tienen botón, se verificó uno por uno).
- **Responsive**: el sistema se usa desde el celular a diario. Reglas y auditoría en
  `docs/responsive.md` (`e2e/auditar-responsive.mjs` + `auditar-modales.mjs` MIDEN, no
  miran: texto que no entra en su caja). Lo clave: una tabla ancha **se recorre, no se
  comprime** (`min-width` + `overflow-x-auto` + primera columna `sticky` con fondo opaco);
  una fila `label`+`control` se APILA en celular (si no, el control con `flex-shrink: 0`
  deja la etiqueta en 0px y el texto sale una letra por renglón); un item de grid necesita
  `min-w-0` (su `min-width: auto` = min-content, así que un `truncate` largo lo ensancha y se
  sale); y toda fila de controles va con `flex-wrap`.
- **Cotización del dólar**: `components/shared/CotizacionDolar.vue` — se muestra y se edita
  desde el panel, abonos, cobranzas y la grilla (variantes `chip` y `texto`). Emite
  `actualizada` y CADA vista recarga: los montos en pesos dependen de ese número. Editar
  exige `configuracion:update`; sin permiso se ve el valor y el histórico.
- Español argentino. TypeScript estricto (`vue-tsc` debe quedar verde).

## Cómo agregar un MÓDULO feature (checklist)

> Copiá un módulo chico existente (`backend/src/modules/areas/`) como plantilla. Detalle en `docs/modules/README.md`.

- [ ] `modules/<x>/models/<X>.js` — factory `define<X>Model(db)` + `associate`, `paranoid: true`.
- [ ] `modules/<x>/services/<x>.service.js` — TODA la lógica + datos (sin `req`/`res`).
      ⚠️ Sistema Interno es COLABORATIVO: los datos de negocio son de la empresa, NO se
      filtran por `userId`. `userId` queda como autoría.
- [ ] `modules/<x>/controllers/<x>.controller.js` — finos: `matchedData` → service →
      `responseManager`. Emiten socket en mutaciones.
- [ ] `modules/<x>/validators/<x>.validator.js` — express-validator por endpoint.
- [ ] `modules/<x>/routes/<x>.routes.js` — `requireCapability('<x>:accion')` por ruta.
- [ ] `modules/<x>/module.manifest.js` — `{ key, name, version, basePath, models, capabilities, router }`.
- [ ] **No se toca `routes.js`**: el moduleLoader lo autodescubre y monta.
- [ ] Frontend: store + página + entrada en NAV + ruta. E2E: spec nuevo en `e2e/tests/api/`.

## Convenciones de código (innegociables)

- **ESM JS puro** (no TS en backend). **JSDoc obligatorio** en toda función + comentarios del *por qué*.
- **Controller fino / service con la lógica**. **Siempre `responseManager`**.
- **`paranoid: true`** — nunca `destroy({ force: true })` salvo bitácoras saldadas documentadas.
- **Nunca persistir un password en texto plano**: hashear ANTES de `create()`.
- **Validación**: express-validator + `matchedData(req)` (whitelist).
- Reglas de negocio del legado: preservarlas según `../analisis_app_php/` (montos congelados,
  historiales inmutables, protecciones de borrado, redondeos — ver PRD §6).

## Principios de conducta para la IA

1. **Pensar antes de codear.** No asumir; preguntar lo que confunde.
2. **Simplicity first.** Mínimo código que resuelve el problema.
3. **Cambios quirúrgicos.** Tocar solo lo necesario; mantener el estilo existente.
4. **Goal-driven.** Criterios de éxito verificables antes de empezar (ej. "e2e M7 verde").

## Regla de mantenimiento (SYNC RULE)

> **Al crear, modificar o eliminar cualquier endpoint, middleware, modelo (cambio de schema →
> migración), manifest, capability, evento de socket, servicio o config, actualizar en el
> mismo cambio:** 1) la doc relevante en `docs/`, 2) los tests e2e (`e2e/tests/`) + helpers,
> 3) el manifest / catálogo de capabilities si aplica, 4) el spec OpenAPI
> (`services/openapi/openapi.service.js`).

## Estado del proyecto (fases del PRD)

- ✅ **Fase 0** — base single-tenant: poda multi-tenant, auth (lockout + MFA), roles +
  capabilities, usuarios (protecciones), shell + design system, login, e2e verdes.
- ✅ **Fase 1** — catálogos: módulos `areas`/`clientes`/`servicios`/`formas-facturacion`
  (unicidad + reactivación de eliminados vía 409 EXISTE_ELIMINADO + PATCH restore,
  protecciones de borrado con guards por presencia de modelos futuros, conteos sin N+1),
  frontend genérico de catálogo (`useCatalogo` + `CatalogoPage.vue` — REUSALO para todo
  ABM chico nuevo), seeds de áreas y formas.
  **Formas de facturación con totales** (2026-10-02): además del conteo de abonos, cada fila
  trae `totalArs` y `totalUsd` — **cada moneda en la suya, sin convertir**: un abono es ARS o
  USD, sumarlas juntas daría un número que no es plata de ninguna parte, y convertir todo a
  pesos escondería la composición («esta forma factura US$ 2.190» es el dato que se quiere
  ver); el total convertido se saca de esos dos, al revés no. Los totales suman solo los
  abonos **ACTIVOS** (uno pausado no se factura), y por eso va también `abonosActivos`: sin
  ese número, una forma con 12 abonos y un total que cubre 11 parece un error de cálculo.
  Y un tercero, **`totalEnPesos`**, que SÍ junta las dos al cambio de hoy (la `cotizacion` usada
  viaja en `meta`: un número convertido sin decir a qué cambio no se puede verificar).
  ⚠️ Ese total **redondea CADA abono al convertirlo** (`REDONDEO_ABONOS`) y recién después
  suma, igual que `resumenAbonos` para el tile «total mensual» del listado: sumando primero y
  redondeando al final, la misma empresa daría dos números distintos en dos pantallas. Para
  no copiar esa regla, el service de formas hace un **import diferido** de `precioEnPesos` del
  módulo abonos (estático sería un ciclo: `abonos` ya declara `formas-facturacion` en su
  `dependsOn`), con el guard por `models.Abono` que el módulo ya tenía.
  El **listado de abonos filtra por forma** (`?formaFacturacionId=`): el backend ya lo
  soportaba, faltaba el selector. ⚠️ `params()` del store de abonos es una **lista blanca**:
  un filtro que no esté ahí se descarta en silencio y la pantalla parece ignorarlo.
  ⚠️ **`CatalogoPage` lleva `overflow-x-hidden` en su contenedor** desde ese mismo cambio: el
  ancho mínimo de la tabla (encabezados `whitespace-nowrap`) se filtraba hacia arriba y a
  390px **la página entera** se corría de costado —265px en formas, pero pasaba en TODOS los
  catálogos, Áreas y Servicios incluidos—, llevándose el encabezado y el buscador. La tabla
  se sigue recorriendo dentro de su `.ds-card.overflow-x-auto`, que es la regla de la casa.
  Se descartó `table-layout: fixed`, que también lo arreglaba pero cambia el ancho de columnas
  de TODAS las tablas del sistema.
- ✅ **Fase 2** — abonos: módulo completo (ARS/USD, `periodoMeses` = período de ACTUALIZACIÓN
  de precio, nace inactivo, estado vencido/próximo/al-día en SQL — **corte en `dias <= 0`**:
  el día que TOCA actualizar ya es vencido, no «próximo»; el PHP legado cortaba en `< 0` y
  escondía el abono en la cubeta equivocada justo el día que importaba. La regla vive en
  `estadoActualizacion()` + `SQL_DIAS_ACTUALIZACION` del service de abonos, y de ahí la toman
  el listado, el panel y los avisos diarios: estaba escrita en tres lugares y era cuestión de
  tiempo que se desalinearan. **El listado NO pagina** desde 2026-09-01: facturar y actualizar
  precios son operaciones MASIVAS y con páginas «seleccionar todos» marcaba solo la visible,
  así que había que repetir el trabajo página por página. `page`/`limit` se ignoran —se siguen
  respondiendo en `meta` para no romper el envelope— y lo único que achica el listado son los
  filtros), actualización de precios
  preview→aplicar IDEMPOTENTE (operationId), facturación mensual con montos congelados +
  anulación auditada re-facturable, `/app-config` (COTIZACION_DOLAR, REDONDEO_ABONOS —
  helpers `getAppConfigNumber` en el barrel), módulo `dashboard` (bloques calculados solo
  con capability). Frontend: AbonosPage con selección múltiple + modales de dos pasos,
  AbonoFormPage con historial, FacturacionesPage con anular, panel real.
  **La facturación mensual EMITE en Xubio** (2026-12-10): `POST /abonos/facturar` arma los
  comprobantes, los manda al ERP y recién ahí registra la facturación interna. Antes eran dos
  trabajos —facturar acá y después cargarlo a mano en Xubio— con una pantalla aparte, «Cambios
  para el ERP», cuyo único propósito era no perder el hilo entre los dos; **esa pantalla, sus
  endpoints (`/abonos/cambios*`), su cálculo y la tabla `abono_erp_marcas` se eliminaron**
  (migración `0024`) porque el paso manual desapareció. La vista previa de facturación muestra
  las DOS cosas y hay que no confundirlas: lo que se registra acá (una fila por abono, al precio
  en pesos **neto**) y lo que se manda a Xubio (una factura por **cliente + forma**, con IVA);
  los totales no coinciden y por eso van etiquetados. ⚠️ **Si Xubio no puede emitir, no se
  factura** — decisión del negocio, y es lo que hace que unificar sirva: registrar igual
  reintroduce los dos estados desalineados que esto vino a sacar. Lo garantiza
  `emision.service.js`, que registra la facturación interna solo de los comprobantes que
  efectivamente salieron. El listado de **Facturaciones** muestra el comprobante de cada una
  (número, CAE) o un guion si no se emitió. ⚠️ `emitirEnXubio: false` factura sin emitir y
  **la pantalla nunca lo manda**: existe para una instalación sin el ERP y para la suite e2e,
  que factura abonos de prueba y sin eso intentaría crear facturas REALES en cada corrida.
  **El precio de un abono NO se toca por el PUT** (2026-12-04): `PUT /abonos/:id` aplicaba
  `data` completo, `precio` incluido, así que cambiaba el monto SIN escribir en
  `abono_actualizaciones` —la bitácora con la que se audita cuánto se le cobra a cada cliente
  y la que alimenta el parte de cambios para el ERP—. No se notaba porque el formulario
  reenviaba el precio sin tocarlo, pero cualquier otro cliente de la API (el MCP, un script)
  podía pisarlo en silencio. Ahora el corte está en DOS lugares a propósito: el validator de
  edición no declara `precio` (y `matchedData` es la lista blanca real, así que no llega al
  controller) y `updateAbono` lo descarta igual, para que su contrato —que su JSDoc ya
  prometía— se sostenga solo si mañana la llama otro camino. **No es un 422**: mandar `precio`
  no rompe nada, se ignora, así cualquier cliente viejo que lo siga mandando sigue andando.
  En el frontend el input quedó **deshabilitado en edición**: un campo editable cuyo valor el
  servidor tira es peor que uno que no se puede tocar. El único camino al monto sigue siendo
  «Actualizar precio». Lo cubre **M11.22**, y M11.17/M11.19 pasaron a mover el precio por el
  flujo real en vez de por el PUT.
  **Los abonos tienen TIPO** (2026-12-28, migración `0029`, doc en `docs/modules/abonos.md`):
  `fijo` (lo que hubo siempre), `por_usuario` y `plan`. La clave del diseño es que **`tipo` dice
  cómo se LLEGA al precio y `abonos.precio` sigue siendo el precio**: todo lo que factura, suma
  o informa (listado, resumen, totales por forma, grilla, vista previa, payload de Xubio) lee esa
  columna y no sabe que esto existe. Los abonos que ya existían quedaron en `fijo`, así que la
  migración no mueve un solo monto. La tabla de precios (`abono_tramos`) es **de cada abono, no
  de un catálogo**: no hay planes fijos, cada uno se negocia con su cliente — y eso es lo que
  hace seguro reemplazar el conjunto entero al editarlo. Una sola tabla sirve para los dos tipos
  escalonados porque tienen la misma forma; cambia qué significa el precio de la fila (unitario
  en `por_usuario`, total del abono en `plan`).
  🔴 **El escalonado es PLANO, no progresivo**: con «hasta 10 → USD 10 · hasta 20 → USD 8», 15
  usuarios pagan 15 × 8 = **120**, no 10×10 + 5×8 = 140. Es la regla que cambia todos los números
  y la prueba **M11.23** afirmando los dos lados. Corolario que no es un error: el total puede
  BAJAR al sumar una unidad (20 usuarios = 160, 21 = 105); eso lo decide cómo se carguen los
  tramos, no el código. ⚠️ `cantidadMinima` es un **piso de FACTURACIÓN, no una validación**: con
  mínimo 5 y 3 usuarios se cobran 5 pero el abono guarda 3, porque la cantidad real es el dato
  cierto y un cliente que se achica tiene que poder seguir facturándose. ⚠️ Una cantidad que la
  tabla no cubre **bloquea**: no hay precio acordado para ella y elegir un tramo sería cobrar un
  número que nadie negoció.
  🔴 **Hay CUATRO caminos a un monto y los cuatro dejan fila en `abono_actualizaciones`**: la
  masiva, `PUT /abonos/:id/tarifa` (redefinir tipo + tabla, `abonos:actualizar-precio`), el
  cambio de **cantidad** por el PUT común, y el alta. ⚠️ **El cambio de cantidad NO corre
  `fechaUltimaActualizacion`** y la redefinición de tarifa **sí**: ese reloj marca el ciclo de
  REVISIÓN de precio, y si sumar un usuario lo reiniciara, el abono que más se mueve sería el que
  nunca aparece en «por actualizar». ⚠️ El PUT descarta `precio`/`tipo`/`cantidadMinima`/`tramos`
  en **dos capas que alcanzan solas** (validator + service): para ver fallar M11.27 hay que
  romper las dos. La `moneda` de un abono escalonado da **400** en vez de ignorarse —los precios
  de la tabla están en ella y el redondeo depende de cuál sea—, y se cambia por `/tarifa`.
  🔴 **La masiva escribe los precios NUEVOS de los tramos, no solo el total**: el total sale de
  la tabla, así que dejarla vieja haría que el próximo recálculo (un usuario más) deshiciera el
  aumento en silencio. Lo cubre M11.30, que suma un usuario después de aplicar el 10%.
  ⚠️ La regla vive en `calcularPrecio()` y por eso existe `POST /abonos/tarifa/calcular`
  (`abonos:read`): una calculadora pura, sin abono, que el formulario de alta llama en cada
  cambio. La alternativa era reimplementar en TypeScript el escalonado plano + el piso + el
  redondeo por moneda, que es cómo la pantalla termina prometiendo un número y la base guardando
  otro. Es un POST que no escribe → el catálogo del MCP lo declara `soloLectura: true`.
  ⚠️ `facturaciones` congela ahora `cantidad` y `detalle` («15 usuarios × USD 8»), porque
  `precio` solo dice cuánto salió y no por qué; ese mismo texto va en la **descripción de la
  línea** del comprobante de Xubio. 🔴 **La regla del producto de Xubio no cambió**: sigue
  buscando `«<base> <monto>»` por nombre exacto sobre el total calculado y **bloquea si no
  existe** — decisión del negocio, consistente con «sin mapeo completo no se factura»; el escape
  para los montos que no justifiquen un producto nuevo es `abonos.xubioProductoId`, que ya
  existía. Tests **M11.23-33** (los cinco centrales verificados rompiendo la regla a propósito) y
  **M11.U1-U4** de UI (verificados con el bug de leer el envelope un nivel de menos).
  🔴 **Un `DELETE` que no matchea nada toma un gap lock y deadlockea** (encontrado al correr la
  suite completa, no de a un test): `reemplazarTramos` hacía `DELETE … WHERE abonoId = X`
  también al CREAR, donde por definición no hay nada que borrar, y en InnoDB ese DELETE vacío
  toma un gap lock EXCLUSIVO sobre el **supremum** del índice —el hueco «desde el último
  abonoId hasta el infinito», justo donde caen todos los abonos nuevos—. Dos altas simultáneas
  lo toman las dos y después cada una necesita su *insert intention* ahí: deadlock. Medido: **9
  de 12 altas en paralelo daban 500**. Ahora se consulta primero y se borra **por clave
  primaria**, que toma locks de registro y no gaps del índice secundario. ⚠️ El `retry` por
  deadlock de Sequelize NO salva esto: la transacción ya viene abortada. ⚠️ Y el `catch` tapaba
  la causa — un `tx.rollback()` sobre una transacción que la base ya deshizo tira su propio
  error y REEMPLAZA al original, así que el deadlock llegaba como «Transaction cannot be rolled
  back…». Va con guard `if (!tx.finished)`. Lo cubre **M11.34**, que es **en paralelo a
  propósito**: de a una andaba perfecto y por eso los otros once tests pasaron la primera vez.
  🔴 **El mismo mecanismo estaba en la FACTURACIÓN**, que es la parte que mueve plata: el
  re-chequeo contra la doble facturación iba con `SELECT … FOR UPDATE` sobre `facturaciones`, y
  como lo normal es que el período todavía no esté facturado, no matcheaba nada y tomaba el gap
  del índice `(anio, mes)` — así que dos facturaciones simultáneas de abonos **sin relación** se
  trababan. Ahora el lock va sobre la fila del ABONO por clave primaria: serializa lo que hay
  que serializar y nada más. La protección no se debilitó (medido: sin lock aparece la
  facturación duplicada; con él, nunca). Lo cubre **M11.35**, que tuvo que MEDIRSE para servir:
  los pedidos van por `fetch` y no por `adminApi` —un `APIRequestContext` de Playwright
  **serializa** lo que sale de él, así que un `Promise.all` sobre él no es concurrencia— y la
  cantidad está calibrada (sin lock, 6 pedidos lo destapan en 2 de 6 vueltas y 12 en 4 de 6, así
  que van 4 vueltas de 12). La primera versión del test pasaba en verde con el lock sacado.
  ⚠️ **El mismo patrón está en otros cuatro lugares** y no se tocó acá: `empleado.service.js`
  (EmpleadoArea), `espacio.service.js` y `docEspacio.service.js` (las matrices de accesos) y
  `trabajo.service.js` (ServidorSitio, que lo escriben los agentes en paralelo).

- ✅ **Fase 3** — proyectos + cobranzas: módulo `proyectos` (5 estados + 5 fechas de ciclo de
  vida independientes — solo `fechaEstimadaEntrega` alimenta alertas, ventana 5 días; cerrados
  al final del listado), cuotas SIEMPRE en USD con tope = presupuesto→USD (0 = sin tope),
  cobrar ingresa el PESO REAL → cotización derivada `round(pesos/usd, 2)` + montos CONGELADOS,
  cuota cobrada NO se mueve/edita/elimina (primero descobrar), TODA mutación auditada en
  `cobranza_eventos` (bitácora append-only, mejora §10.3), proyecto con cobranzas cobradas no
  se elimina (409), grilla anual proyectos × 12 meses. Frontend: ProyectosPage (default
  abiertos), ProyectoFormPage, CobranzasPage (KPIs + selección múltiple para mover +
  auditoría), GrillaCobranzasPage con **drag & drop** de celdas pendientes, panel con tiles y
  entregas de proyectos.
  **Pendiente de cobrar en la grilla** (2026-10-13): debajo de «Total mes» va una fila con lo
  que falta cobrar (`pendientesMes` + `granPendiente`). Lo calcula el SERVIDOR en el mismo
  recorrido que arma las celdas y **no se obtiene restando «total menos cobrado» en la
  pantalla**: los montos de una cuota cobrada están CONGELADOS (el peso real del día) y los de
  una pendiente se convierten al dólar de hoy, así que esa resta daría un número que no es
  plata de ningún día. Cada cuota se suma con su propia regla (`cobranzaEnPesos`), que es la
  misma del total — por eso `pendiente ≤ total` siempre (lo verifica M12.9). ⚠️ La celda
  distingue TRES casos y no dos: monto pendiente, **«cobrado»** (hay cuotas y están todas
  cobradas) y «—» (no hay cuotas). Con un guion para los dos últimos, la fila que se lee
  justamente para saber qué falta quedaba ambigua.
  **Editar una cuota cambia período Y monto en el mismo modal** (2026-12-22): antes el monto
  se editaba en una alerta de Ionic y el mes solo se podía cambiar seleccionando la fila y
  usando «Mover de mes», que para UNA cuota es una vuelta larga.
  **`cobranzas:mover` se absorbió en `cobranzas:update`** (migración `0028`): eran dos permisos
  para la misma decisión —replanificar una cuota que todavía no se cobró— y separarlos obligaba
  a repartir dos cosas para que alguien pudiera hacer su trabajo. Lo que de verdad hay que
  proteger ya está aparte: `cobranzas:cobrar`/`:descobrar` tocan plata real y
  `cobranzas:delete` borra. ⚠️ La migración **concede `update` ANTES de borrar `mover`**, en
  ese orden: al revés, quien tenía `mover` y no `update` se quedaba sin poder mover y se nota
  recién el día que alguien va a replanificar.
  ⚠️ El modal es uno y el permiso también, pero por debajo siguen siendo **DOS endpoints**, a
  propósito: cada uno deja su propio evento en la bitácora (`monto_editado` y `movida`).
  **Unificar el permiso no es lo mismo que unificar el registro** — quién puede hacerlo y qué
  se hizo son preguntas distintas, y la segunda se responde en esta misma pantalla.
  ⚠️ Como son dos llamadas **no es atómico**:
  el monto va PRIMERO (es el que puede fallar por el tope del presupuesto) y si después falla
  el movimiento, el mensaje dice exactamente qué quedó aplicado — callarlo dejaría a la persona
  creyendo que no se guardó nada. Lo cubre **M12.U1**, que verifica los dos cambios Y que la
  auditoría conserve los dos eventos; verificado sacando el cambio de período a propósito. Dashboard extendido (bloque proyectos + facturación del mes combinada).
- ✅ **Fase 4** — tareas + espacios: módulo `espacios` (ABM protegido + reactivación,
  matriz de accesos de DOBLE EJE — espacio↔usuario, cada eje reemplaza solo lo suyo, los
  admins entran por rol y nunca se tocan, el creador queda con acceso total) y módulo
  `tareas` (dependsOn espacios — **permiso de 2 capas**: capability Y ver/editar del
  espacio, helpers `exigirEspacioVer/Editar` importados del módulo espacios). Listas con
  unicidad por espacio + 409 al eliminar con tareas. Tareas: 14 filtros por query string,
  orden del legado, historial append-only (no anota sin cambio), edición RÁPIDA que no toca
  descripción/estado (PATCH parcial real), estado inválido → 422, mover de lista/espacio
  (mejora §10.5, editar en ambos), `tareas:asignar` para asignar a otros. HTML saneado en
  servidor **al guardar y al servir** (`sanitizador.service.js`, sanitize-html con la lista
  blanca del legado + data-type para TipTap). Archivos en disco PRIVADO `storage/tareas`
  (firma binaria, nombre aleatorio `YYYYMM_<20hex>`, headers defensivos, adjuntos genéricos
  — mejora §10.4 — indexados en `tarea_archivos` para el GC futuro). Resumen por categorías
  con FUENTE ÚNICA de condiciones (número = listado). Frontend: TareasHome, ListasPage,
  TareasListaPage (filtros en query string compartibles), ResumenPage, EspaciosPage +
  matriz, editor **TipTap** (`DescripcionEditor.vue`) y `useArchivosProtegidos` (los
  archivos se sirven con auth → blobs cacheados). ⚠️ Tabla `espacios_trabajo` tiene
  `tableName` explícito (Sequelize pluralizaba mal).
  **Clonar** (2026-08-24, `tareas:create` — duplicar CREA, no edita): una tarea se clona con
  su descripción, prioridad, fechas, asignado y una **copia propia de cada adjunto**, pero
  el estado arranca en `abierta` (clonar una completada es para volver a hacerla) y no se
  copian historial ni comentarios. Clonar una **lista** arrastra todas sus tareas —es la
  operación «usar esto como plantilla»—, ahí conservan su nombre (poner «(copia)» a 40 tareas
  sería ruido) y también arrancan abiertas. El nombre se **numera** (`(copia 2)`, `(copia 3)`)
  en vez de fallar con un 409: clonar dos veces lo mismo es normal.
  **Orden manual + acciones en lote** (2026-09-01): la tabla de una lista se acomoda
  **arrastrando** (columna `tareas.orden` en múltiplos de 10, migración `0009`). El orden del
  listado pasa a ser: completadas al fondo → `orden` → el orden automático del legado como
  DESEMPATE. Como `orden` nace en 0 y ahí empatan todas, una lista que nadie tocó a mano se ve
  igual que siempre — no hizo falta sembrar nada. Las **completadas no se arrastran**: viven al
  fondo por su estado (`reordenarTareas` las descarta). El arrastre se apaga con un filtro
  puesto o con la tabla ordenada por una columna, y la manija dice por qué: si no, se estaría
  reordenando un subconjunto y las ocultas quedarían intercaladas de cualquier manera. La UI usa
  `composables/useArrastrarFilas.ts`, con **pointer events y no el DnD nativo de HTML5**, que
  en el celular no existe (`touch-action: none` en la manija para que el dedo mueva la fila en
  vez de scrollear). **Selección múltiple** con checkboxes y barra de acciones:
  `PATCH /tareas/lote/estado`, `PATCH /tareas/lote/mover`, `POST /tareas/lote/eliminar`
  (POST y no DELETE porque los ids van en el body). Cada una pide la MISMA capability que su
  versión de a una y pasa por las mismas reglas — permiso de espacio (una vez por espacio, no
  por tarea), bitácora solo de lo que cambió, y todo en UNA transacción. El aviso al asignado
  se AGRUPA: 20 tareas de la misma persona son una notificación, no 20 campanazos.
  El orden viaja con las COPIAS: `ordenDelListado()` es fuente única (la usan el listado y el
  clonado), así que **clonar una lista recorre las tareas en el orden que se ve** y las numera
  de nuevo en la copia — antes iba por id ascendente, que desde el orden manual ya no es lo
  que se ve. Clonar UNA tarea le hereda la posición al original, para que la copia caiga a su
  lado y no en el tope (de qué lado exacto no se garantiza: heredar empata y desempata
  `createdAt` DESC, que en DATETIME no tiene fracciones de segundo). **Mover** —de a una o en
  lote— resetea `orden` a 0: la posición era de la lista vieja y en la nueva no significa
  nada, así que la tarea llega SIN posición y ahí la ubica el orden automático (no queda
  «arriba de todo»: queda mezclada con las que nadie acomodó).
  **Crear en varias listas** vive colapsado detrás de un botón: un espacio con 60 listas
  llenaba media pantalla por una opción que casi no se usa. Abierto es una **lista de
  checkboxes** con `max-h` + scroll (2026-08-25): el `<select multiple>` que había antes se
  recortaba a la altura fija del `.ds-input` (`h-10`) y en el celular exigía Ctrl/⌘, que no
  existe. El **resumen** filtra por **espacio de trabajo** (múltiple) con la misma caja:
  `GET /tareas/resumen?e=1,4` en el query string (compartible por link), se INTERSECA con los
  espacios visibles (un id ajeno se descarta; si no queda ninguno válido, se ve todo) y entra
  también en los CONTEOS — si no, la solapa diría 12 y la tabla mostraría 3. La respuesta suma
  `espacios` (todos los visibles, para el selector) y `espaciosFiltro`.
- ✅ **Fase 5** — empleados + sueldos: módulo `empleados` (ficha completa, categorías —
  Freelance sin vacaciones —, áreas N:N reemplazo completo, **motor de vacaciones** exacto
  del legado en `vacaciones.service.js`: grants por año con override, vigencia año+1 y
  vencimiento a año+2, consumo del bucket más viejo primero, días corridos inclusive,
  `disponibleAl` con tomas previas; mejoras: validación de solapamiento y sobregiro
  recalculado siempre — no persistido; archivos privados `storage/empleados/<id>/` con
  whitelist + firma, attachment + nosniff, anti-traversal; 409 al eliminar con datos) y
  módulo `sueldos` (dependsOn empleados — **fuente unificada**: el vigente SIEMPRE sale de
  `salarioEnMesPuro` sobre el historial, comparado contra FIN de mes, desempate fecha DESC
  id DESC, extensión hacia atrás con el primer valor; `empleados.sueldo` = cache
  sincronizado; edición inline que registra contra el vigente — sin históricos espurios —,
  actualización por % con overrides por fila (preview→aplicar), **aumentos programados**
  multi-mes: % sobre mes base NO encadenados o fijo, reemplazo por mes calendario con
  PISADOS avisados en el preview, `sueldoAnterior` calculado DENTRO de la trx secuencial;
  **planificación** empleado × cuenta (default mes anterior, fechaPago conservada, monto 0
  borra, solo activos×activas); cuentas de pago con unicidad + 409 con pagos). Seeds de
  cuentas. Frontend: EmpleadosPage/Ficha/Form, SueldosPage (inline + % + historial),
  AumentosPage (líneas dinámicas + preview con aviso de pisados), PlanificacionPage
  (autoguardado con estado visible + semáforos), CuentasPage (CatalogoPage con `capPrefix`).
  **Aguinaldo (SAC)** (2026-12-17, migración `0026`): vive DENTRO de la planificación, no en una
  pantalla aparte. La clave es que el período de la planificación es el mes que se **devenga** y
  se abona al siguiente, así que el aguinaldo —que se cobra a mediados de junio y de diciembre—
  cae en los períodos de **mayo** y **noviembre**, que son justo los que se están pagando esos
  meses. Eso hace que la base y el pago queden en el MISMO período: no hay que cruzar meses, y
  `sueldoDelMes` de ese período ya es el sueldo del mes anterior al cobro. Sale de las mismas
  cuentas y del mismo «disponible», y por eso va en la misma tabla: separarlo obligaría a sumar
  dos pantallas de cabeza para saber si la plata alcanza, que es lo que esta pantalla resuelve.
  ⚠️ **La base es la MEJOR remuneración del semestre HASTA EL MES DEL PERÍODO** (LCT art. 121),
  o sea enero–mayo y julio–**noviembre**, no el semestre completo. Con aumentos todos los meses
  eso da la mitad del último sueldo —que es «la mitad del mes anterior al cobro», la regla que
  se usa de memoria— y además protege el caso que esa regla no cubre: si hubo un pico y después
  una baja, gana el pico. ⚠️ **Tomar el semestre ENTERO estaba mal y llegó a producción**
  (2026-12-17): los aumentos se cargan con anticipación, así que a mediados de diciembre —cuando
  se paga el aguinaldo— YA está cargado el sueldo de diciembre, que todavía no se devengó (se
  cobra en enero). Ese sueldo ganaba siempre y el aguinaldo salía **más que la mitad del último
  sueldo cobrado**: infló la base **1,86% para TODOS**, y se vio porque Leonel miró su propio
  número. Lo cubre **M16.14**, verificado volviendo a poner el semestre entero. La ventana de
  `desde`/`hasta` sigue siendo el semestre COMPLETO a propósito, porque responde otra pregunta
  —qué fracción trabajó el empleado— y recortarla le daría CERO a quien entró el 1/12.
  Se recorren esos meses con
  **`salarioEnMesPuro`**, la misma función que usa toda la app, en vez de mirar
  `sueldo_actualizaciones` a mano: sus reglas (último registro con fecha <= FIN de mes, desempate
  fecha DESC / id DESC, extensión hacia atrás con el primer valor) no son obvias y
  reimplementarlas daría un número distinto al de la pantalla de Sueldos para el mismo mes.
  Se **prorratea por días** cuando el `fechaIngreso` cae dentro del semestre (art. 123); sin
  fecha cargada se asume el semestre completo, que es lo que pasa con cualquiera que ya venía
  trabajando — prorratear a 0 por un dato que falta sería peor que de más.
  ⚠️ **Quién cobra es `empleados.generaAguinaldo`, NO la categoría.** La ley lo obliga por
  relación de dependencia, pero acá un socio puede cobrarlo igual y un monotributista puede no
  cobrarlo: es una decisión de la empresa y tiene que poder cambiarse sin tocar código. La
  migración lo enciende para los de **Relación de dependencia** (así la pantalla no arranca
  vacía) y el resto se marca a mano desde la ficha. ⚠️ Nace en **false**, y el PUT de empleados
  es REEMPLAZO: una edición por API que no mande el campo lo apaga. El formulario y el catálogo
  del MCP lo mandan siempre; el catálogo lo avisa en la descripción. De paso se tapó el mismo
  agujero que ya tenía `vacDiasAnuales`, que `empleados_editar` no declaraba y por lo tanto
  **reseteaba las vacaciones a 14** en cada edición por el MCP.
  ⚠️ **El monto es una REFERENCIA calculada, igual que `sueldoDelMes`** — no se persiste ni hay
  override. Lo que se guarda son las celdas por cuenta y el «falta» compara una cosa contra la
  otra: si hay que pagar otra cifra, la diferencia queda A LA VISTA en vez de esconderse en un
  número editado que nadie sabe por qué no coincide.
  ⚠️ **`sueldo_pagos.concepto`** (`sueldo` | `aguinaldo`) con la clave única ampliada a
  `(empleado, cuenta, año, mes, concepto)`: los dos se pagan de la MISMA cuenta en el mismo
  período, así que sin el discriminador uno pisaba al otro. Una celda sin concepto es `sueldo`,
  así que la PWA cacheada sigue guardando bien en vez de recibir un 422; una celda de aguinaldo
  en un período que no lo devenga se descarta. Tests **M16.9-14**, los cuatro centrales
  verificados rompiendo la regla a propósito (base, ventana, prorrateo y concepto), y la suite
  entera corrida también con `DBDRIVER=mysql`.
- ✅ **Fase 6** — dashboard completo + notificaciones + mejoras: `estadisticas.service.js`
  en el módulo dashboard (serie mensual abonos vs proyectos del año, por servicio top 7 +
  "Otros", por área con cubeta "Sin área" — cobrado CONGELADO, mismo año para los 3
  bloques, gating: cada gráfico exige ver TODAS sus fuentes; desde 2026-08-12 viven en
  `GET /dashboard/estadisticas` + pantalla propia, ver más abajo) + `equipoDashboard` en tareas
  (tarjetas del equipo, "qué está haciendo cada uno" con desde de la bitácora, tabla por
  usuario con tiempo promedio de trabajo — tramos en_progreso, cerradas, asignado actual —
  acotado a los espacios del que mira; desde 2026-08-25 ya NO se sirve en el panel: vive en
  la pantalla Análisis de tareas). **Notificaciones in-app**: `services/notificaciones`
  (modelo + rutas personales SIN capability, como /me; `crearNotificacion` en el barrel;
  socket `notificacion` a user:<id>) — emitidas en asignación de tarea, cambio de estado de
  tarea ajena, comentarios/menciones y el **scheduler de avisos diarios**
  (`services/avisos/avisos.handler.js`: abonos por actualizar ≤7d a quienes pueden
  actualizar precios + tareas vencidas/hoy a su asignado; marca diaria en Config).
  **Comentarios en tareas** (`tarea_comentarios`, menciones @username, borrar propio o
  admin). **Cotización histórica** (`cotizacion_dolar`, hook en PUT /app-config + GET
  /app-config/cotizaciones). Frontend: panel con Chart.js (`GraficoLinea.vue`, specs del
  legado + reconstrucción al cambiar tema), campana `NotificacionesBell` en el shell,
  comentarios en TareaModal, **vista Kanban** con drag & drop (persiste en localStorage),
  **export CSV** cliente (`useCsv.ts`: abonos, facturaciones, sueldos, planificación) y
  **PWA** (vite-plugin-pwa, sin cache de API).
- ✅ **Fase 7** — cierre: módulo de ejemplo `items` ELIMINADO (backend, frontend, e2e —
  el fixture de e2e ahora usa `areas:*` + `usuarios:read` y global-setup sincroniza sus
  capabilities si cambian), **GC diario de archivos huérfanos** de tareas
  (`services/avisos/gc.handler.js`: tareaId null > 48 h → binario + registro),
  docker-compose actualizado a single-tenant (vars `DB_*`, volúmenes persistentes de
  `/app/storage` y `/app/public/storage`), identidad Capacitor
  (`ar.com.positivemedia.sistemainterno`) y **runbook de producción en VPS de Oracle
  Cloud SIN Docker** (`docs/deploy-vps-oracle.md`: Node + MySQL del host —
  `DBDRIVER=mysql`—, backend compilado como servicio systemd, frontend estático servido
  por nginx + certbot — con WebSockets y client_max_body_size para los adjuntos —,
  Security List + iptables de OCI, backups y deploy.sh).
  Decisión 2026-08-11: se descartó Coolify y también Docker para este servidor (el
  compose queda como alternativa). El deploy real queda pendiente de ejecutar el runbook.

**PROYECTO COMPLETO** — las 7 fases del PRD entregadas; las 12 mejoras (§10) implementadas.

## Migración de datos del legado (2026-08-12)

`npm run migrar_legado` (`backend/src/exec/migrarLegado.js`, doc en `docs/migracion-legado.md`)
copia los datos reales del PHP a la base nueva **preservando los IDs**: 609 filas en 28 tablas,
transaccional, re-ejecutable, con los AUTO_INCREMENT repuestos. Puntos a recordar:
- Los permisos de grano grueso del legado (`rol_permisos.ver/editar` por sección) se expanden
  al catálogo granular de capabilities; `editar` implica `ver`; el rol `es_admin` se convierte
  en el rol de sistema (`administrador`, `isSystem`, `*`).
- Los usuarios conservan su contraseña (hash bcrypt `$2y$` → back-compat → rehash a argon2 en
  el primer login) y el **username se deriva del email**. La migración BORRA el usuario `admin`
  del seed → para correr los e2e hay que recrearlo con `npm run init_db` (idempotente).
- La conexión al legado usa la MISMA zona horaria que la app: sus fechas de alta son `TIMESTAMP`
  (dependen de la zona de sesión) y las del sistema nuevo son `DATETIME` (sin zona).

## Módulo `documentacion` (2026-08-13)

Base de conocimiento con la misma forma que tareas — **espacio → lista → documento** — pero
con espacios PROPIOS (`doc_espacios` + `usuario_doc_espacios`): la documentación puede tener
recortes distintos a los tableros y sus accesos se administran aparte. Doc completa en
`docs/modules/documentacion.md`. Puntos salientes:
- **Dos capas de permisos** igual que tareas (capability `documentacion:*` Y ver/editar del
  espacio), y capabilities separadas `doc-espacios:*` para el ABM y la matriz de accesos:
  repartir accesos no es lo mismo que escribir documentación.
- **Un documento es texto Y/O adjuntos** (no una cosa o la otra), con **historial de versiones
  append-only**: cada edición archiva el estado anterior y restaurar archiva el vigente. Se
  puede adjuntar TAMBIÉN al crear: el archivo se sube suelto y el alta lo liga con
  `archivoIds` filtrando por `documentoId: null` (mismo patrón que tareas); lo que quede
  huérfano lo barre el GC diario, que ahora cubre tareas y documentación.
- **Adjuntar imágenes**: el endpoint de subida recibe `destino` (`editor` | `adjunto`). El
  CONTENIDO decide las defensas (firma binaria, lista blanca, 5 MB imágenes / 15 MB adjuntos);
  la INTENCIÓN decide la clasificación, así que una imagen subida con «Adjuntar» queda como
  `tipo: 'archivo'` y aparece en la lista en vez de irse al cuerpo. Arrastrar y soltar en
  tareas y documentos con `components/shared/ZonaAdjuntos.vue`.
- **Identidad visual**: el logo es `frontend/public/vaso 300x300.png` y de ahí salen TODOS
  los iconos, con `frontend/scripts/generar-iconos.py` (correrlo si cambia el logo). Tres
  familias: `icon-*`/`favicon` con fondo TRANSPARENTE (van sobre la pestaña, clara u oscura);
  `pwa-*`/`apple-touch-icon` con fondo BLANCO (iOS pinta de negro lo transparente); y
  `pwa-512-maskable` que es el ÚNICO con margen (18%), porque Android recorta con máscara y
  la zona segura es el 80% central — usar el mismo archivo para los dos obliga a elegir entre
  verse chico en todos lados o que Android corte los bordes. ⚠️ El `favicon.svg` se genera
  con el PNG embebido: el navegador PREFIERE el SVG a los `<link>` PNG, así que uno viejo
  ahí gana y el logo nuevo no se ve nunca. Ojo con el margen: el vaso es ALTO y angosto, así
  que al centrarlo en un cuadrado manda la altura y cada punto de margen se nota el doble.
- **Notificaciones**: TRES canales que NO son intercambiables — campana in-app (socket),
  **Web Push** al navegador (`services/push/webpush.service.js` + `public/sw-push.js`, claves
  VAPID en el `.env`, sin terceros) y **FCM** a la app nativa (Firebase, solo APK). El push
  de Capacitor no hace NADA en una pestaña: por eso en Chrome hay que activar Web Push, que
  se registra **por navegador** (`/settings/push/suscripcion`). Las suscripciones muertas
  (410) se borran solas. Detalle en `docs/notificaciones.md`.
- **Instalar la PWA**: `composables/useInstalarApp.ts` guarda el evento `beforeinstallprompt`
  (se dispara UNA vez y muy temprano → se engancha en `main.ts`, antes de montar) para poder
  ofrecer la instalación desde Configuración → Acerca de cuando el usuario quiera. Si no hay
  evento (iOS, o el navegador ya no lo ofrece), muestra las instrucciones manuales.
- **Buscador** por título y contenido, acotado a los espacios visibles, y **orden manual**
  (drag & drop) de listas y documentos con `orden` en múltiplos de 10.
- **Lista blanca de adjuntos** (`archivoPrivado.service.js`, compartida con tareas):
  `png jpg jpeg gif webp · pdf doc docx xls xlsx · csv txt md properties · jks · zip`.
  ⚠️ `.jks` son **tres formatos** con el mismo nombre y se aceptan los tres: desde Java 9
  `keytool` genera **PKCS12 por defecto** aunque el archivo se llame `.jks`, así que validar
  solo `FE ED FE ED` rechazaría el keystore que usa Android hoy (JKS `FEEDFEED`, JCEKS
  `CECECECE`, PKCS12 DER `30 82`). `.properties` es texto plano → misma regla que `txt`.
  **Empleados tiene su PROPIA lista** (`archivoEmpleado.service.js`): ampliar una no amplía
  la otra.
- **Refactors para no duplicar**: las defensas de archivos subidos viven en
  `services/archivos/archivoPrivado.service.js` y el saneado de HTML en
  `services/html/sanitizador.service.js` (antes dentro de tareas) — UNA sola copia de cada
  cosa, compartida por los dos módulos. `DescripcionEditor.vue` recibe la subida por prop.
- **Menú**: Tareas y Documentación viven ahora en el grupo **Proyectos** (el grupo Tareas
  desapareció); «Espacios de documentación» está en Administración.

## Módulo `mantenimiento` — Servidores y Sitios web (2026-08-14)

Monitoreo de los VPS de la empresa. Doc completa en `docs/modules/mantenimiento.md`.
- **Agente push, no SSH**: un script + timer de systemd en cada VPS reporta CPU/RAM/disco por
  minuto con un token propio (guardado HASHEADO, mostrado una sola vez). La app no guarda
  credenciales de acceso a los servidores ni abre puertos en ellos.
- **El heartbeat es el reporte**: sin reporte por N minutos → `offline` (detecta el servidor
  colgado, que un ping no ve). Los de terceros (`monitorea = false`) se prueban por TCP.
- **`/agente/*` se monta FUERA de `verifyAccessToken`** (routes.js) porque quien llama es una
  máquina: autentica el token del servidor, con rate limit propio.
- **Anti-spam**: un incidente abierto por servidor y tipo; se avisa al abrir y al resolver.
  Destinatarios = quienes tengan `servidores:read`; canales campana + email + push (los que
  no estén configurados se saltean solos).
- **Qué alertas crea cada servidor** (2026-08-28): `alertaOffline/Cpu/Ram/Disco` en
  `servidores`, todas true por defecto (migración `0008`). El umbral corre la línea, esto
  APAGA el aviso — y apagar el aviso NO apaga el monitoreo (la métrica y el estado siguen).
  El corte vive en `abrirIncidente` (un solo lugar, lo respetan las tres formas de detectar),
  y apagar una alerta cierra en silencio su incidente abierto: si no, quedaría trabado para
  siempre en el servidor que vive alto a propósito.
- **Historial**: detalle por minuto 30 días + resumen diario permanente (rollup y purga en el
  scheduler). Umbrales globales en Configuración con override por servidor.
- **Chequeo externo de corroboración**: cuando un agente se calla, antes de abrir el incidente
  se prueba el puerto por TCP → el aviso distingue «el servidor está caído» de «el servidor
  responde pero el agente se detuvo».

**Sitios web** (`sitios:*`, chequeo cada 5 minutos en `sitios.handler.js`):
- **Tres estados, no dos**: `online` (2xx **y** el marcador `<div id="app-conn-id">` del
  footer), `sin_marcador` (contesta pero lo que sirve no es nuestro sitio) y `offline`. Los
  sitios de terceros van con `verificaMarcador = false` y ahí alcanza un 2xx — si no,
  quedarían en `sin_marcador` para siempre.
- **La alerta espera al 2º fallo seguido** (`MANTENIMIENTO_FALLOS_PARA_ALERTA`): un microcorte
  no despierta a nadie. La recuperación avisa enseguida.
- **Dominios por RDAP** (bootstrap de IANA, no rdap.org): `.com.ar` SÍ devuelve fecha
  (verificado contra `rdap.nic.ar`); los TLD sin RDAP (.io, .uy, .cl) se cargan a mano y esa
  fecha manual pone `dominioAuto = false` para que el refresco diario no la pise. Si RDAP
  falla, la fecha existente NUNCA se borra.
- **TLS** del mismo handshake del chequeo, con `rejectUnauthorized: false` a propósito: el
  certificado vencido es justamente el caso a avisar y con validación estricta ni se leería.
- El **estado** de los vencimientos (ok / por vencer / vencido) se DERIVA de la fecha en cada
  consulta; no se persiste.
- **Velocidad por hora** (2026-08-24): cuarta granularidad, que sale SIEMPRE del detalle (el
  rollup es diario, así que la hora no se puede reconstruir después de la purga). Ventana 48 h.
- **Vistas por sitio** (2026-08-21): un sitio tiene N URLs chequeables (`sitio_vistas`), cada
  una con su propio «lo administramos nosotros» y su override del id del marcador (el global
  es la config `MANTENIMIENTO_MARCADOR_ID`). Todo sitio nace con la vista `/` y la ÚLTIMA no
  se elimina (409): un sitio sin URLs dejaría de monitorearse en silencio. El **sitio resume**
  («2 de 3 vistas OK», estado = el peor) y la **alerta es por vista** (anti-spam por
  `sitio+vista+tipo`). Dominio y TLS siguen siendo del SITIO: son del host, no de la ruta.
- **Velocidad histórica**: `sitio_velocidad_dia` es un rollup **permanente** (una fila por
  vista y día) que la tarea diaria consolida **antes** de purgar el detalle de 30 días — el
  orden importa. El promedio ignora los chequeos que no respondieron (un timeout es una caída,
  no latencia), el mes/año ponderan por muestras, y el día de hoy sale del detalle porque
  todavía no está consolidado. `GET /mantenimiento/sitios/:id/velocidad?granularidad=dia|mes|anio`.
- **Filtros del listado** (8, en el cliente como el buscador): disponibilidad, vencimientos,
  servicio, servidor, activo/inactivo, propios/terceros, con incidentes abiertos y **rama**.
  Las opciones de rama salen de los DATOS, no de una lista fija: la rama la lee el
  agente de `config_site.php` y un cliente puede estar en una de prueba con cualquier nombre —
  con la lista fija ese sitio no se podría filtrar justo cuando importa. Suma dos opciones que
  no son una rama pero son lo que se busca cuando algo no cuadra: «sin rama informada» (usa
  FullGlass y no se sabe) y «no usa FullGlass».
- **Punto ciego resuelto**: el monitoreo vive dentro de este proceso, así que hay
  `GET /api/health` **público** (200 solo si la base responde) para un watchdog EXTERNO —
  runbook en `docs/deploy-vps-oracle.md` (§ Watchdog externo). El chequeo no debe apuntar a la
  raíz del dominio: nginx sirve el frontend aunque el backend esté muerto.

## FullGlass en servidores: SQL masivo y deploy (2026-10-06)

Reemplaza entrar por SSH a cada VPS. Dos funciones, la misma maquinaria: **actualizar las
bases de todos los clientes** de un servidor (lo que hacía el script PHP `update_databases.php`)
y **disparar el deploy** de FullGlass. Doc completa en `docs/modules/mantenimiento.md`.

Es lo más peligroso que tiene el sistema: un error acá tumba producción de los clientes. Lo
que sigue es por qué está hecho así.

- **El agente pasa de PUSH a PUSH + PULL.** La app sigue sin conectarse a ningún servidor ni
  guardar credenciales de acceso: es el agente el que PREGUNTA si tiene trabajo y lo ejecuta
  él. Esa propiedad —ningún puerto abierto, cero llaves en la app— es la razón de ser del
  módulo y no se negoció; la alternativa (SSH desde la app) habría convertido al servidor de
  la app en la llave de todos los VPS.
- **El worker está en PHP, no en bash** (`backend/agente/fullglass-worker.php`). Estos
  servidores tienen PHP por definición —es lo que corre FullGlass—, así que lee
  `config_site.php` con un `include` igual que el script que reemplaza y habla con MySQL por
  `mysqli`. Desde bash habría que parsear PHP y JSON a mano, que es donde esto se rompe.
- **Unidad de systemd APARTE, con menos blindaje que el agente de métricas.** El agente corre
  con `ProtectHome=true` y el filesystem en solo lectura, y tiene que seguir así: es lo que
  corre cada minuto en TODOS los servidores. El worker necesita lo contrario (leer `/home`,
  escribir para el deploy), así que esos permisos se le dan solo a él. **El instalador lo
  detecta solo**: le pregunta a la app (`GET /agente/config`) si el servidor está marcado como
  que aloja FullGlass — el `FULLGLASS=1` que hubo al principio fue un error de diseño, porque
  pedía acordarse de una variable para algo que la app ya sabe, y dejaba servidores marcados
  sin worker sin que nadie se enterara. ⚠️ Marcar un servidor DESPUÉS de instalar el agente
  obliga a volver a correr el instalador ahí. Timer cada **10 s**: lanzar algo se tiene que
  sentir inmediato, y sin trabajo es una sola petición que termina al instante.
- **Rama de cada cliente** (2026-10-07, migraciones `0016`/`0017`): ver si está en `main` o
  `development` y cambiarlo. ⚠️ La rama de pruebas se llama **`development`**, no `dev` (nombre
  real en los servidores): vive en `RAMA_ESTABLE`/`RAMA_PRUEBAS` de `SitiosPage.vue`, un solo
  lugar, porque el nombre se manda TAL CUAL al script y un literal viejo mandaría al cliente a
  una rama inexistente. La pastilla del listado pinta verde `main` y ámbar cualquier otra cosa:
  muestra lo reportado, sea lo que sea. **La rama no se guarda: la reporta el agente** leyéndola del
  `config_site.php` del cliente (clave configurable por servidor, `claveRama`, default
  `branch`) — guardarla haría que la pantalla mienta en cuanto alguien la cambie a mano. El
  script que toca los archivos lo deja el equipo en cada servidor y la app solo lo invoca:
  `comandoCambiarRama` con los marcadores `{sitio}` y `{rama}`, que se **entrecomillan** al
  resolver (corre como root). **El script lo DISTRIBUYE la app** (2026-10-08): vive en
  `backend/agente/cambiar-rama.sh`, se publica en `GET /agente/cambiar-rama.sh` y el worker lo
  deja en `/usr/local/bin/fullglass-cambiar-rama.sh` y lo refresca por hash, igual que su
  propia autoactualización — no hay que subir nada a ningún servidor. La RUTA la manda la app
  (`scriptRamaRuta`, constante `RUTA_SCRIPT_RAMA`), que es la misma con la que compone el
  comando por defecto: si cada lado tuviera la suya, el comando apuntaría a la nada. Por eso
  `comandoCambiarRama` pasó a ser un **override opcional** y ya no un requisito (antes el
  lanzamiento daba 400 sin él).
- **Detectar la rama de un cliente viejo** (2026-10-08): los clientes de antes no tienen la key
  `branch`, así que el agente no la puede leer y la columna queda vacía. En el listado ese «sin
  dato» es un BOTÓN que lanza el mismo script con `--detectar`: deduce la rama de a qué carpeta
  de FullGlass apuntan los tres archivos y deja la key declarada **como primera del arreglo**.
  **No mueve de rama** — por eso se puede ofrecer ahí. Si los tres archivos NO coinciden no
  escribe nada (un cliente a mitad de camino no tiene «una» rama); no exige que exista
  `FullGlassDev` (no mueve nada, y exigirla dejaría afuera justo a los clientes de servidores
  con solo la estable); y se niega si el servidor tiene `comandoCambiarRama` propio, que no
  entiende el flag. En el trabajo la columna `rama` queda NULL y el `comando` con `--detectar`
  dice qué se hizo. ⚠️ El listado expone **`rutaInventariada`** (¿el agente vio esa carpeta?):
  sin ese dato `rama: null` tiene dos causas y la pantalla adivinaba la que casi nunca pasa. ⚠️ Sus dos
  trampas: `backCustomTemplatesDir` también dice `FullGlass/adminFiles/templates/` y NO se
  cambia, y los dos PHP tienen un segundo `set_include_path` a `/../FullGlass` que tampoco —
  por eso cada reemplazo va anclado a la CLAVE / al `/POSITIVEMEDIA` final, nunca al texto
  «FullGlass». ⚠️ **La cantidad de `../` NO se ancla**: varía entre servidores (en los nuestros
  es `../../`) y el script acepta cualquier profundidad y conserva la del archivo — fijarla en
  tres hacía que no encontrara nada y fallara en todos los clientes. Por eso también el chequeo
  de que exista la carpeta destino LEE la ruta del `index.php` en vez de componerla. Son tres archivos: verifica todo (incluido que la carpeta destino exista)
  y escribe con respaldo y vuelta atrás, porque quedar a mitad de camino es el peor resultado. ⚠️ La rama destino va EXPLÍCITA, nunca se alterna: con la app y
  el servidor desfasados un instante, alternar manda al cliente a la rama contraria. Es un
  tercer tipo de trabajo (`rama`) y reusa `servidores:deploy-ejecutar`. En Sitios web,
  `usaFullglass` separa los que lo corren de los viejos que no, y `rutaFullglass` es el puente
  entre la URL monitoreada y la carpeta del disco — sin ese vínculo no hay forma de cruzarlos.
- **El worker se AUTOACTUALIZA** (2026-10-07): compara su sha256 contra el que publica
  `GET /agente/config` y si quedó viejo se baja el nuevo y corta la corrida. Con desplegar el
  backend alcanza; antes cada cambio obligaba a reinstalar en cada servidor. No agrega
  confianza nueva (la app ya puede hacerle correr comandos como root vía deploy), pero sí un
  modo de falla, así que: se exige que lo descargado coincida con el hash anunciado, se valida
  con `php -l` antes de reemplazar, se deja un `.bak` y el reemplazo es un `rename()` atómico.
  Ante cualquier duda NO reemplaza y sigue trabajando con el que tiene.
- **El agente de MÉTRICAS también se autoactualiza** (2026-10-07), con las mismas cuatro
  defensas (hash anunciado, `bash -n` en vez de `php -l`, `.bak`, `mv` atómico) y **sin pedido
  extra**: el hash viaja como `agenteHash` en la respuesta de `POST /agente/metricas`, que el
  agente ya hace cada minuto. Se actualiza **después** de reportar, así un cambio fallido nunca
  cuesta la métrica de esa corrida. ⚠️ Acá sí **cambia el modelo de amenaza**, a diferencia del
  worker: en un servidor SIN FullGlass la app no podía ejecutar nada (el agente solo lee /proc
  y hace un POST), y ahora puede reemplazarle su propio script. Por eso la unidad systemd
  conserva `ProtectSystem=strict` + `ProtectHome=true` y abre **un solo archivo** con
  `ReadWritePaths=/usr/local/bin/agente-sistema-interno.sh` — sin esa línea el agente no puede
  escribirse y lo dice en el log («¿falta reinstalar el agente?»), que es la pista de que ese
  servidor quedó con la unidad vieja. La PRIMERA instalación de los dos scripts sigue siendo
  el instalador.
- **Canario obligatorio en el SQL.** Corre primero en UNA base por servidor y **no sigue**
  hasta que una persona aprueba. Un `ALTER TABLE` no se puede deshacer (MySQL hace commit
  implícito en DDL), así que la única red real es romper una base en vez de doscientas. Una
  base por servidor y no una global: que un servidor tenga el esquema viejo es justo lo que
  rompe estas corridas. Si el canario falla, el trabajo queda en `error` y el resto no se toca.
- **Sentencias catastróficas** (`DROP`, `TRUNCATE`, `UPDATE`/`DELETE` sin `WHERE`, `GRANT`) se
  detectan y exigen escribir **CONFIRMO**. No se bloquean: el día que haga falta un DROP de
  verdad, bloquearlo obligaría a entrar al servidor a mano, que es lo que queremos dejar de
  hacer. No es una defensa de seguridad —quien escribe el SQL ya puede romper cosas—, es un
  freno contra el copiar/pegar equivocado.
- **CUATRO capabilities**: `servidores:bd-config`, `servidores:bd-ejecutar`,
  `servidores:deploy-config`, `servidores:deploy-ejecutar`. Configurar y ejecutar están
  separadas porque el comando de deploy **corre como root** en el VPS: quien lo edita puede
  hacer cualquier cosa ahí adentro, y eso no es lo mismo que apretar el botón. ⚠️ Los campos
  sensibles viven en endpoints PROPIOS (`/config-bd`, `/config-deploy`) y NO en el PUT del
  servidor: como `matchedData` whitelistea, alguien con `servidores:update` no puede setear un
  comando aunque lo mande en el body (test M24.7). Ninguna se otorga sola: hay que repartirlas
  a mano desde Roles.
- **`tieneFullglass` es el primer filtro**: sin esa marca, el servidor no muestra ni acepta
  nada de esto. No todos los VPS lo alojan y mandarle un deploy al equivocado es el error que
  más caro sale.
- **Un servidor sin contacto NO se encola**: su trabajo nace en `error`. Un deploy que se
  dispara solo tres días después, cuando ya nadie se acuerda de haberlo pedido, es peor que uno
  que no corrió.
- **El comando se COPIA al trabajo al lanzarlo**: si alguien lo edita mientras el agente lo
  está por tomar, corre el que se aprobó, no el nuevo.
- **Historial base por base** (`servidor_trabajo_resultados`), que es lo que el script PHP no
  tenía: anotaba la query en un `.txt` y si fallaba en el sitio 12 de 30 el registro decía
  igual que se había corrido. Ahora cada base deja su fila con filas afectadas o el error
  textual.
- **Las credenciales de los clientes NUNCA salen del servidor.** El agente lee
  `config_site.php`, conecta, y a la app le reporta solo el sitio, el nombre de la base y el
  resultado. El inventario que alimenta la vista previa (`servidor_sitios`) tampoco las tiene.
- **Trabajos huérfanos**: si el agente muere a mitad (reinicio del VPS, un kill), el trabajo
  quedaría en `canario`/`corriendo` para siempre. El worker tiene una red (`register_shutdown_function`)
  que reporta igual ante un fatal, y pasados **45 min** sin reportar se puede destrabar a mano
  — el registro dice explícitamente que lo cortó una persona y que puede haber quedado aplicado
  en el servidor, porque afirmar que «falló» sería inventar lo que pasó.
- Migración `0014`. Pantalla **Ejecuciones** (`/mantenimiento/ejecuciones`, en el menú bajo
  Mantenimiento) para el historial y la aprobación del canario; el lanzamiento sale de la ficha
  del servidor o de la selección múltiple del listado.

## Módulo `xubio` — integración con el ERP (2026-12-10, FASE 3)

Emite la facturación mensual de abonos desde el Sistema Interno. Doc completa en
`docs/modules/xubio.md`.

⚠️ **El módulo `xubio` NO tiene pantalla de emisión.** Tiene la de conexión y mapeo
(Administración → Xubio) y nada más: emitir se dispara desde **Facturar** en Abonos. Esa
unificación (2026-12-10) sacó dos trabajos separados —facturar acá, cargar a mano allá— y la
pantalla «Cambios para el ERP» que existía solo para coserlos.

- ⚠️ **La API de Xubio NO tiene abonos.** Buscando `abono`, `recurren`, `suscrip`, `plantilla`,
  `periodic` y `renov` en TODO su swagger: cero coincidencias. El abono que se ve en Xubio es
  una función de su interfaz. **Consecuencia**: el problema «N abonos nuestros = 1 abono de
  Xubio» no es un mapeo, es un AGRUPAMIENTO al emitir — y `POST /abonos/facturar` ya agrupa.
  Una factura por **cliente + forma de facturación**, con una línea por **abono** (verificado
  contra una factura real: sus 8 líneas llevan la descripción del abono — «Amayra», «Wilson»).
  ⚠️ La doc navegable de Xubio renderiza los recursos por JavaScript; el spec real está en
  `https://xubio.com/API/1.1/swagger.json` (OpenAPI 2.0, 63 endpoints).
- **Decisiones del negocio**: el sistema EMITE (no solo prepara); agrupa por cliente + forma de
  facturación; **todo se factura en ARS** (lo que está en USD se convierte con `precioEnPesos`
  + `REDONDEO_ABONOS`, la regla que ya existe); los **CUIT viven en Xubio** y no se replican
  acá; el **CAE queda en Xubio** porque hay clientes sin factura electrónica; el **centro de
  costo sale del ÁREA** del servicio.
- ⚠️ **Emitir exige 25 campos obligatorios en el comprobante y 10 por línea.** `puntoVenta` y
  `condicionDePago` van a vivir en `formas_facturacion` (hoy solo tiene `nombre`);
  `centroDeCosto` es **por LÍNEA** y falta definir si sale del servicio o del área;
  `listaDePrecio`, `vendedor` y `deposito` son configuración global; la **provincia NO** (sale del cliente).
  Tres campos (`numeroDocumento`, `cantComprobantesEmitidos`, `mailEstado`) el swagger los
  marca obligatorios y **no los documenta**: hay que probarlos, no deducirlos.
- **FASE 1 (2026-12-09): el mapeo.** Migración `0020`. Dónde vive cada pieza y por qué:
  `clientes.xubioClienteId`, `servicios.xubioProductoId`, **`areas.xubioCentroCostoId`** (el
  centro de costo va en cada LÍNEA y el servicio lo hereda de su área: con 8 servicios en 2
  áreas, mapear 2 cosas en vez de 8 es menos superficie para desincronizar),
  **`formas_facturacions.xubioPuntoVentaId` + `xubioCondicionDePago`** (cada forma es una
  IDENTIDAD FISCAL distinta —SRL, los dos monotributos, la sucursal— y factura con su propio
  punto de venta; es la misma razón por la que un comprobante agrupa por cliente + forma), y
  `xubio_config` (fila única) para lo global: lista de precios, vendedor y depósito.
  Pantalla **Administración → Xubio (ERP)**. Escribir el mapeo pide `xubio:config`, la misma
  que las credenciales: las dos son «configurar la integración», y una capability nueva nace
  sin que nadie la tenga.
- ⚠️ **El mapeo se guarda EN LOTE y en una transacción**: a medias deja un conjunto que
  `/xubio/preparacion` da por bueno en parte y nadie sabe cuál parte. `:tipo` es lista cerrada
  con columnas whitelisteadas — si no, lo que llega del navegador elige qué modelo se escribe.
  Un id en **`null` DESMAPEA** (se apareó mal, o se borró en Xubio).
  ⚠️ Para eso **`optional({ nullable: true })` NO sirve**: saltea la validación, el campo no
  entra en `matchedData`, el null se pierde y el endpoint devuelve **200 sin hacer nada** —
  la misma clase de bug que el input de precio del abono. Va `optional({ values: 'undefined' })`
  + un `custom` que acepte null. Lo cubre M26.11.
- 🔴 **EL PORTÓN: si falta mapear algo bloqueante, NO se factura** (`validacion.service.js`).
  Regla del negocio: un comprobante con un dato mal no se corrige editándolo, hay que hacer una
  nota de crédito y para entonces el número ya salió. Vive en el SERVIDOR y en UN lugar: la
  emisión de la Fase 3 va a llamar a `exigirMapeoCompleto` (que LANZA 409, no devuelve un
  booleano que se pueda ignorar) y `/xubio/preparacion` llama a la misma función — si fueran
  dos, la pantalla podría decir «listo» mientras la emisión rechaza.
  **Se ACOTA al lote** (`POST /xubio/validar-emision` con `abonoIds`): exigir los 56 clientes
  para facturarle a 10 sería un portón que nunca se abre. Y lo que falta se NOMBRA, no se
  cuenta. Tests M26.12-14.
- ⚠️ **Dos niveles, y la diferencia importa.** BLOQUEANTE: `cliente`, `producto`,
  `centroDeCosto`, `puntoVenta`, `condicionDePago` — sin eso no se arma el payload.
  ADVERTENCIA: `listaDePrecio`, `vendedor`, `deposito`, `provinciaCliente`. El swagger los marca
  `required`, pero **su lista no es confiable**: 25 de 43 campos, incluidos
  `cantComprobantesEmitidos` y `mailEstado` — generada del bean de Java, no curada. Y la
  empresa **factura hoy sin ningún vendedor cargado**, así que ése no puede ser obligatorio.
  Se resuelve con UNA factura de prueba (contra la empresa real: no hay sandbox), no
  discutiendo el swagger. Promover una pieza es cambiar una palabra en `PIEZAS_GLOBALES`.
  ⚠️ Un **servicio sin área** es su propio bloqueante (`servicioSinArea`): el centro de costo
  sale del área, así que el mensaje tiene que decir «asignale un área», no «mapeá el centro».
- 🔴 **El PRODUCTO de cada línea NO es un mapeo** (2026-12-09, migración `0021`, revisa la
  Fase 1): Xubio tiene un producto por servicio **+ monto en dólares**, y encima duplicado con y
  sin IVA («Abono Desarrollo Sitio web» / «… 80» / «… 100» / «… 150» / «… 200»…). Una factura
  real usa CINCO productos distintos y cuatro de sus líneas son del mismo servicio, así que
  `servicios.xubioProductoId` 1:1 habría mandado todo con el genérico. Ahora ese campo es el
  producto **BASE** —la raíz del nombre— y el final se deduce en `producto.service.js`: en USD
  se busca por nombre EXACTO `«<base> <monto>»`, en ARS va el base tal cual (es como factura la
  empresa hoy). ⚠️ **Exacto y no «contiene»**: «… 10» es prefijo de «… 100», y ahí un abono de
  USD 10 se factura como uno de USD 100. ⚠️ **Si no existe, BLOQUEA y no cae al base** — el
  genérico es otro precio; es un caso real (no existe «… 50», sí «50 SIN IVA»). Las variantes
  SIN IVA quedan fuera de la convención a propósito: hoy ningún dato dice qué abono va sin IVA,
  así que deducirlo sería inventarlo, y para eso está `abonos.xubioProductoId`, el override por
  abono que gana sobre todo. Medido contra la factura `A-00002-00001360`: acierta 7 de 7.
- 🔴 **El IVA sale de la FORMA de facturación** (2026-12-09, migración `0022`): si el punto de
  venta no es WEBSERVICES, el producto que va es el **«SIN IVA»**, que en Xubio es un producto
  distinto. No es un caso de borde — **30 de los 69 abonos activos** salen por una forma que no
  es la SRL. Es el paso 4 de la regla del producto: al nombre compuesto se le suma `« SIN IVA»`.
  ⚠️ La bandera vive en **`formas_facturacions.facturaConIva`** y NO se deduce comparando el
  nombre del punto de venta: ese nombre vive en Xubio y si alguien lo renombra, todas las
  facturas se dan vuelta en silencio; además la forma YA es la identidad fiscal, que es lo que
  determina el IVA. No admite null (un tercer estado habría que adivinarlo al emitir) y un abono
  SIN forma **bloquea** con ese mensaje en vez de asumir que lleva IVA.
  ⚠️ **El bug que escondió**: comparar `facturaConIva === false` no funciona — las consultas van
  con `raw: true` y ahí MariaDB devuelve el TINYINT(1) como **número** (`0`/`1`), así que
  `0 === false` es falso, el sufijo no se agregaba nunca y las 30 líneas sin IVA se habrían
  facturado CON IVA, sin un solo error a la vista. Se ve MIDIENDO («¿cuántas resolvieron sin
  IVA?» daba cero), no leyendo el código. Lo cubre M26.18, que compara con `!!` y dice por qué.
  ⚠️ No todos los tiers tienen variante SIN IVA (hay hasta 200; 300 y 500 no): eso es un
  producto a crear en Xubio, y el portón lo nombra.
- 🔴 **La provincia sale del CLIENTE y no se guarda** (migración `0022`): no es global —uno de
  Rosario factura «Santa Fe», uno de CABA «Ciudad Autónoma de Buenos Aires»— y el `clienteBean`
  de Xubio **ya la trae**, así que se lee de ahí al emitir, igual que los CUIT. `xubio_config.
  provinciaId` se ELIMINÓ junto con su selector: una configuración que se carga y el sistema
  ignora es peor que no tenerla. La capa profunda valida que el cliente la tenga ALLÁ (pieza
  `provinciaCliente`); medido, **6 de 56 no la tienen**. Es advertencia y no bloqueante porque
  entra en el tier de «no verificado» y es plausible que Xubio la complete sola desde el cliente.
- ⚠️ **La validación tiene DOS capas y la diferencia es el punto**: la local (`productoBase`)
  mira solo nuestras columnas y por eso `/xubio/preparacion` sigue andando sin credenciales; la
  profunda (`productoLinea`, `validarEmision(..., { profundo: true })`) resuelve el producto
  contra el catálogo de Xubio. `exigirMapeoCompleto` usa SIEMPRE la profunda. Medido en el lote
  de un cliente real: la superficial dice «todo listo» y la profunda encuentra el bloqueante.
  Los nombres distintos no son cosméticos — `producto: 3/3 OK` se leía como «no falta nada».
- ⚠️ **Verificado contra una factura real** (2026-12-09), que es lo que resolvió la pregunta de
  qué campos exige Xubio: el comprobante **no trae `vendedor` ni como clave** (así que su 401 ya
  no bloquea la Fase 3), y `listaDePrecio`, `deposito` y `provincia` SÍ vienen cargados con lo
  que parecen defaults de la cuenta (`20001` «Precio 1», `-2` «Depósito Universal», `43` CABA).
- ⚠️ **Guardar un mapeo NO valida contra Xubio** (sería una llamada por fila, inusable con 56
  clientes): un id borrado allá figura acá como mapeado hasta que falle la emisión.
- **`/xubio/preparacion` funciona SIN credenciales**: los conteos del mapeo son datos NUESTROS
  y salen aunque Xubio esté caído; solo las sugerencias por nombre degradan, con el motivo a
  la vista. Lo que más se mira —«¿cuánto falta mapear?»— no puede depender de un tercero.
- ⚠️ **Al guardar un mapeo, el store APLICA lo guardado sobre las filas locales.** La pantalla
  muestra el valor pendiente si lo hay y si no el de la fila; al guardar limpia los pendientes,
  así que sin ese parcheo los selects caían al valor viejo y se veían todos en «sin mapear»
  aunque el guardado hubiera salido bien. Se parchea en memoria en vez de repedir
  `/xubio/mapeo`, que trae de nuevo los 8 catálogos de Xubio en serie.
  ⚠️ Para reproducir ese bug hay que partir de un valor DISTINTO al que se elige: si coinciden,
  el síntoma no aparece y un test ingenuo pasa con el bug puesto.
- **Las sugerencias no se aplican solas**: solo las coincidencias ÚNICAS, y la pantalla las
  deja como cambio PENDIENTE para que una persona revise y guarde. Aceptar una ambigua
  automáticamente es cómo se termina facturando al cliente equivocado.
- **Los selects del mapeo son `components/shared/SelectBuscable.vue`**, no `<select>` nativos:
  con 114 clientes el nativo obliga a recorrerlos a ojo, porque su salto por teclado matchea el
  PRINCIPIO del texto y acá los nombres son razones sociales. Busca parcial, sin acentos y por
  palabras sueltas **en cualquier orden** («cortineria» encuentra «ALCIDES OSCAR VOLPI (La
  Cortinería)»); no acepta texto libre —un id mal tipeado termina en una factura al cliente
  equivocado— y tope de 50 filas diciendo cuántas quedaron afuera. Es genérico: sirve para
  cualquier lista larga.
  ⚠️ **Un solo input, no un botón que se cambia por un input al abrir.** Esa primera versión
  NO ABRÍA NUNCA: el botón se desmontaba al hacer clic, su `focusout` salía con `relatedTarget`
  en null y el handler cerraba en el mismo tick. Sin error en consola ni en `vue-tsc`, con el
  HTML idéntico antes y después — solo se ve manejando un navegador. El input escucha `focus`
  **y** `click` porque Escape no mueve el foco y el clic siguiente no dispara `focus`. Lo cubre
  **M26.U1**, el primer test de UI fuera de login.
- ⚠️ **Xubio NO tiene ambiente de pruebas** («los cambios impactarán sobre la empresa del
  token»). Por eso `llamar()` tiene un **guard explícito que rechaza todo lo que no sea GET**:
  lo que impide un accidente es que no haya camino, no que esté documentado que no lo hay.
- ⚠️ **No se puede buscar un comprobante por `externalId`** (`GET /comprobanteVentaBean` solo
  filtra por fechas). La protección contra duplicados tiene que ser NUESTRA: guardar el
  `transaccionid` que devuelve el POST. Que Xubio rechace un `externalId` repetido es **a
  probar**, no a suponer.
- ⚠️ **`expires_in` del token llega como STRING** («3600»): sin `Number()` la suma concatena y
  el token no se renueva nunca. Y **un token vencido NO da 401**: devuelve un cuerpo
  `{"error":"invalid_token"}`, así que se revisa el CUERPO y no el status. Renueva y reintenta
  UNA vez.
- Credenciales cifradas en el **vault** (`xubio_client_id`/`xubio_secret_id`). Nunca aparecen
  en un mensaje de error. ⚠️ `vaultDelete` es soft-delete (convención del proyecto): el
  secreto queda cifrado con `deletedAt`.
- **Dos capabilities**: `xubio:read` (estado, catálogos, conciliación) y `xubio:config`
  (credenciales) — quien carga las credenciales elige contra qué EMPRESA de Xubio trabaja todo
  el sistema, y eso no es lo mismo que leer un listado.
- **La conciliación aparea por VARIAS claves** (`clavesDe`): nombre normalizado, nombre **sin
  sufijo societario** y **texto entre paréntesis** (en Xubio suele ser el nombre comercial).
  ⚠️ Esto REVISA una decisión anterior: la primera versión comparaba solo por nombre exacto
  porque «equiparar Acme SA con Acme es el acierto que un día factura al cliente equivocado».
  Ese argumento vale para APLICAR, no para SUGERIR — y las sugerencias nunca se aplican solas.
  Medido contra los datos reales (56 nuestros, 114 en Xubio): exacto daba **3 de 56**, con las
  dos transformaciones da **37**. No se hace apareo por «contiene» (mediría 43) porque ahí el
  candidato ya no se verifica de un vistazo. Las ambiguas siempre quedan para una persona.
- ⚠️ **Cada recurso de Xubio usa una CLAVE DE ID distinta y sin patrón** (`cliente_id`,
  `productoid`, `centroDeCosto_id`, `puntoVentaId`, `listaPrecioID`, `provincia_id`,
  `moneda_id`, `id`, `ID`): cada catálogo declara la suya en `CATALOGOS.idKey`. La
  normalización a `{id, nombre}` vive en el BACKEND — estaba en el store del frontend con una
  lista a mano, y las claves que faltaban daban `id = 0`, se filtraban, y **el selector salía
  vacío sin ningún error**. Un detalle de Xubio se filtra en UN lugar: así la pantalla y el MCP
  reciben lo mismo. Hay fallback (primera clave que termine en `id`) y el catálogo informa
  `sinId` si algo no resolvió.
- ⚠️ **Trampas de la API, encontradas con datos reales** (2026-12-09): `/v2/clienteBean`
  envuelve el arreglo en **`registros`** (no `data`/`items`) junto a `paginado`; el helper no
  conocía esa clave y su `return [cuerpo]` «amable» contaba **114 clientes como 1** — éxito,
  número plausible, cero señal. Ahora `filas()` TIRA si no reconoce la forma. La paginación usa
  `paginado.totalDeRegistros`. **`/vendedorBean` da 401 con un stack trace de Java**
  (`FunctionalException`): no es auth —el mismo token anda en todo lo demás— sino un error de
  Xubio con el código equivocado, y `vendedor` es OBLIGATORIO en el comprobante → **bloquea la
  Fase 3**. `ProductoVentaBean` devuelve 50 sin paginar (verificado que es el total, partiendo
  por alícuota) y su filtro `nombre` es por coincidencia EXACTA.
- 🔴 **El punto de venta decide CON QUÉ ENDPOINT se crea la factura** (2026-12-10). Es la causa
  REAL del 401 de la primera emisión: «Este recurso sólo admite la creación de facturas con
  punto de venta editable-sugerido». Según la guía de Xubio, numeración **automática** →
  `POST /facturar` (el número lo pone Xubio, **no se manda**); numeración **manual
  (editable-sugerido)** → `POST /comprobanteVentaBean` (el número lo manda quien llama). Mandar
  todo por el segundo —lo que hacía la primera versión— fallaba **justo en el punto de venta
  electrónico**, que es el que emite las 53 de 53 facturas con CAE de la empresa. Hoy: SRL →
  WEBSERVICES (automático, electrónico); Sucursal/MT Leo/MT Santi → manuales y **sin CAE**
  (0 de 47 facturas reales lo tienen). ⚠️ El valor de `modoNumeracion` **no se adivina**: esta
  cuenta lo trae como `"1"`/`"2"` y la guía lo muestra como `"automatico"`; se reconocen las dos
  formas y **un valor desconocido NO se asume, bloquea** — equivocarse no da un error, da una
  factura creada por el camino que no era. Lo único que la pieza `puntoVentaEmitible`
  bloquea es un **modo que no se reconoce** (ahí no se sabe por dónde mandarla), y su mensaje NO
  manda a «completar el mapeo»: el punto de venta está mapeado y el problema es cómo está
  configurado en Xubio.
- 🔴 **El número de comprobante: Xubio en un endpoint, NOSOTROS en el otro**
  (`numeracion.service.js`). `/facturar` numera solo; `/comprobanteVentaBean` contesta **«Falta
  indicar el número de comprobante»** (probado contra la empresa real). Y no se puede esquivar
  cambiando la configuración: la ayuda de Xubio dice que **un punto de venta ya usado no se
  puede editar** («deberás eliminar todos los comprobantes de venta previamente cargados»), y
  esos tres tienen 47 facturas. Eso nos convierte en **la autoridad de numeración** de esas
  series, que es una responsabilidad fiscal: la letra sale del historial del cliente en ESE
  punto de venta y, si no tiene, de su categoría fiscal; el correlativo es el último de la serie
  **+1**. ⚠️ **Nunca arranca una serie en 1** — un correlativo arrancado donde no correspondía
  no se corrige con una nota de crédito — y **el lote no se frena por uno**: el que no se puede
  numerar se saltea con su motivo. ⚠️ Que `GET /comprobanteVentaBean` devuelva **100 filas tope
  y sin paginación** NO rompe esto: se verificó que el tope trae las MÁS RECIENTES (pidiendo el
  año, seis meses o solo diciembre, los máximos de cada serie dan idéntico). ⚠️ **La letra está
  MEDIDA, no deducida de la teoría**: contra las 100 facturas reales, `Consumidor Final → B` y
  todo lo demás → `A` (incluido Monotributista, que en la teoría no daría A). Se prefiere
  siempre el historial del cliente concreto por sobre la regla por categoría. Medido sobre los
  30 abonos de numeración manual: 25 por historial, **0 ambiguos**, 5 por categoría. Verificado
  de punta a punta sobre el padrón: 50 comprobantes, las 4 series continúan desde el último real
  y salen **consecutivas y sin repetir**. Lo cubren M26.33 y M26.34. El número se muestra en la
  vista previa **con el origen de la letra** («A» a secas no se puede auditar) y se recalcula al
  emitir.
- 🔴 **El CAE es un SEGUNDO llamado y sin él la factura no vale.** Lo que devuelve el alta
  «impacta en tu contabilidad, pero todavía no tiene validez fiscal» (Xubio). Va
  `POST /solicitarCAE` con `transaccionId` o `externalId`. Por eso el resultado distingue
  `emitido` de **`emitido_sin_cae`**, que se cuenta APARTE en el resumen: sumarlo a «emitidos»
  daría por cerrado algo que no lo está. Si el CAE falla, la fila queda con `nota` = «EMITIDA SIN
  CAE: …» y **reintentar la emisión pide el CAE en vez de saltear el comprobante** — si no, la
  única salida sería pedirlo a mano en Xubio y el módulo dejaría facturas a medio emitir.
- 🔴 **Los importes los calcula XUBIO**: la línea manda `producto`, `cantidad` y `precio`, nada
  más. Mandarle importe/IVA/total es pelearle el cálculo al que después emite el CAE, y si no
  coinciden gana el suyo igual. Nuestros números siguen en la vista previa y la emisión
  **compara** el `importetotal` que devuelve Xubio contra el nuestro: ése es ahora el control que
  avisa, el mismo día, que la deducción del producto o del IVA está mal — sin él el error se
  descubriría en el resumen de cuenta del cliente. ⚠️ Esto deja sin efecto dos conclusiones
  anteriores sacadas de leer facturas reales: `montoExento` ya no se manda, y el IVA sigue
  decidiendo QUÉ producto va (con IVA o «SIN IVA») pero el número lo calcula Xubio.
- ⚠️ **Lo que la guía de Xubio cerró**: `externalId` **sí** es único del lado de ellos («si
  mandás uno ya usado, el alta se rechaza») — era un «a probar, no a suponer», y nuestro índice
  UNIQUE sigue siendo la primera barrera porque corta antes de salir a la red; el **rate limit**
  es 50 llamados simultáneos por token, sin tope por minuto; y los campos obligatorios reales son
  **5 + 3 por línea** (`cliente`, `puntoVenta`, `tipo`, `fecha`, `condicionDePago` + `fechaVto`
  si no es contado · `producto`, `cantidad`, `precio`), no los «25 + 10» del swagger.
- ⚠️ **Los catálogos se cachean 60 s, y el motivo fuerte es CONSISTENCIA.** Una sola emisión
  traía el catálogo de productos DOS veces —el portón y el armado—, así que tocar un producto en
  Xubio entre las dos hacía que se validara una cosa y se emitiera otra. De paso, `/xubio/mapeo`
  pasó de **15,7 s a 0,23 s** (trae los 8 catálogos en serie), que era lo que hacía fallar M26.18
  de forma intermitente con un «Request context disposed» que no se parece a la causa. Se vacía
  al cambiar o borrar las credenciales, porque ahí cambia la EMPRESA.
- 🔴 **El 401 al emitir era `"vendedor": null`** (2026-12-10). El primer intento real devolvió
  401 en `POST /comprobanteVentaBean` con todos los ids verificados contra los catálogos y **sin
  crear nada**. Lo destrabó mirar el **DETALLE** de un comprobante real
  (`GET /comprobanteVentaBean/{transaccionid}`) y no el listado, que es una proyección y esconde
  la mitad de los campos: en el detalle, un comprobante real **no trae la clave `vendedor` en
  absoluto** — y el único recurso de toda la API que responde 401 es justamente `/vendedorBean`
  (con un stack trace de Java: un error funcional disfrazado de auth). La corrección es general
  y es la higiene correcta: a una API que modela entidades se le **omite** lo que no se tiene,
  no se le manda un hueco (`sinNulos()` en `armado.service.js`, comprobante y líneas). Lo cubre
  M26.30. ⚠️ Esto REVISA una conclusión anterior: se había razonado que `vendedor` no podía ser
  obligatorio «porque el comprobante real no lo trae ni como clave», mirando el LISTADO. El dato
  es correcto pero el razonamiento era frágil — el listado tampoco trae
  `transaccionProductoItems` ni `cbuinformada`, que sí van en el POST. **«No viene en el GET» no
  prueba «no va en el POST».**
- 🔴 **El status HTTP de Xubio MIENTE y el motivo vive en `description`** (2026-12-10). Medido
  contra `GET /vendedorBean`, que responde **401** con
  `{error: "No se pudo completar la operación. - FunctionalException", description: "El nombre o
  apellido no fue encontrado.", codeResponse: "400", stackTrace: […]}`. Tres cosas, ninguna
  obvia: **(1)** ese 401 NO es de autenticación —el mismo token anda en todo lo demás— sino un
  error funcional con el código equivocado, y el código real viene en **`codeResponse`**, que es
  el que ahora usa `ejecutar()` para el `statusCode` (hacer pasar por «revisá las credenciales»
  un dato mal mandado manda a buscar donde no es); **(2)** el motivo está en **`description`**,
  que no es ninguna de las claves habituales —`message` viene en null y `error` trae solo el
  nombre de la excepción—; **(3)** el **`stackTrace` hay que TIRARLO**, porque en la
  serialización de Java los frames van ANTES que `message` y cualquier recorte por largo se come
  justo lo que explica el fallo (se conserva el PRIMER frame, que dice en qué método de Xubio
  explotó). El 401 de `POST /comprobanteVentaBean` es de esta misma familia.
- ⚠️ **Un error de Xubio sin su cuerpo es indiagnosticable**: el manejo de errores buscaba
  `error_description`/`message`/`_crudo` y si no estaba ninguna se quedaba con `null`, así que
  el fallo de arriba quedó registrado como «Xubio respondió 401» y nada más. `detalleDeError()`
  ya **nunca descarta un cuerpo** (si no reconoce la forma guarda el JSON entero recortado), y
  el detalle viaja al `motivo` que muestra la pantalla, que es donde se lee.
- ⚠️ **Un id de Xubio puede ser NEGATIVO** (2026-12-10): sus registros de sistema los usan, y
  no es un caso de borde — el **«Depósito Universal» es el `-2`** y es el ÚNICO depósito que
  tiene la empresa (la moneda «Pesos Argentinos» también es -2). Los validators pedían
  `isInt({ min: 1 })`, el reflejo de «un id es un entero positivo», así que el único valor
  válido del campo era inválido y la configuración global **no se podía guardar**. El síntoma
  era elegir el depósito correcto y recibir un 422 — el selector SÍ lo mostraba, porque la
  normalización descarta con `if (!id)` y `-2` es truthy. La regla correcta es **entero
  distinto de cero** (`esIdXubio`), y el 0 se rechaza porque es lo que queda cuando no se pudo
  resolver la clave de id de una fila: un 0 no es un id, es un parseo fallido. Se aplicó también
  a los cuatro campos del mapeo: hoy ninguno de esos catálogos tiene ids negativos, pero el de
  depósitos tampoco parecía tenerlos hasta que se miró. Lo cubre M26.29.
- Los catálogos se recorren **en serie**: Xubio no documenta rate limit.
- ✅ **FASE 2: armar el comprobante sin emitirlo.** `armado.service.js`. **No tiene endpoint ni
  pantalla propios**: la vista previa vive dentro del modal de **Facturar** de abonos, porque
  facturar y emitir son una sola operación. No escribe en Xubio ni acá, y pasa primero por
  `exigirMapeoCompleto` (409): una vista previa de algo que no se puede emitir invita a revisar
  números que nunca van a salir y, peor, a creer que están bien. Muestra el **JSON completo** y
  no un resumen, porque ésta es la única instancia donde el error sale gratis.
  ⚠️ Todo el payload se verificó contra comprobantes REALES (`A-00002-00001360` con IVA y
  `A-00011-00000305` sin IVA), no contra el swagger, y de ahí salieron las reglas de `montoExento`
  y de la `tasaIva` que después revisó la guía de la API (ver más abajo). `numeroDocumento` va
  vacío donde Xubio numera solo.
  ⚠️ **La protección contra duplicados es NUESTRA**: cada comprobante lleva un `externalId`
  determinista `SI-<añomes>-C<cliente>-F<forma>`, porque `GET /comprobanteVentaBean` solo filtra
  por fechas y no se le puede preguntar «¿ya emití esto?».
  ⚠️ `precioEnPesos` entra por **import diferido** del módulo abonos (estático sería un ciclo),
  igual que en `formas-facturacion`: copiar la fórmula daría dos totales distintos para la misma
  empresa en dos pantallas.
  ⚠️ **Bug de pantalla que solo se ve en un navegador**: `onIonViewWillEnter` corre ANTES de que
  el store `me` resuelva `GET /me`, así que gatear el fetch con `me.can(...)` y salir temprano
  hacía que la lista de abonos no se pidiera nunca — pantalla vacía y **sin ningún error**, como
  si no hubiera abonos activos. Hay que esperar a `me.loaded`.
- ✅ **FASE 3 (2026-12-10): emitir de verdad.** Migración `0023`, modelo `XubioComprobante`,
  `emision.service.js`. ⚠️ **No hay un endpoint `POST /xubio/emitir`, y es a propósito**: emitir
  se dispara desde `POST /abonos/facturar`. Un segundo camino a la escritura sería la separación
  que se vino a sacar —dos lugares desde donde mandar una factura, cada uno con sus reglas— y el
  día que uno se olvide de registrar la facturación interna, nadie se entera hasta que el parte
  del mes no cierre. En el módulo `xubio` quedan el historial (lectura) y la salida de emergencia
  para una emisión en duda.
  🔴 **La escritura está encerrada en UNA función.** `llamar()` sigue rechazando por guard todo
  lo que no sea GET y apareció `escribir()`, que acepta **solo POST y solo contra una lista
  blanca de paths** (`/comprobanteVentaBean`). Un PUT o un DELETE modifican o borran algo que ya
  existe y nada acá tiene por qué hacer eso. Lo que impide un accidente es que no haya camino.
  🔴 **La protección contra duplicados es un índice UNIQUE, no un `if`**: la fila de
  `xubio_comprobantes` se reserva con su `externalId` **ANTES** del POST, así que un segundo
  intento del mismo cliente+forma+período choca contra la base y **nunca llega al ERP**. Vive en
  el motor porque dos personas apretando el botón a la vez pasan los dos `if`. ⚠️ Tiene que ser
  NUESTRA: a Xubio no se le puede preguntar si ya emitimos algo (`GET /comprobanteVentaBean`
  solo filtra por fechas).
  ⚠️ **Tres estados, y el tercero es el que importa**: `emitido`; `error` cuando Xubio contestó
  un error (entonces NO creó nada y reintentar es seguro); y **`enviando` cuando Xubio NO
  contestó** (timeout, conexión cortada) — ahí el pedido pudo haberse procesado igual y **no se
  sabe**. Para el código son el mismo fallo; para el negocio son opuestos, y tratarlos igual
  duplica la factura. Nunca se reintenta solo: la pantalla dice «sin confirmar» y lo destraba
  una persona con `PATCH /xubio/emisiones/:id/resolver`, que exige decir qué pasó **y una nota**,
  y deja `resueltoAMano` (un comprobante que alguien dio por bueno a ojo no se puede leer igual
  que uno que el sistema confirmó). Sin ese endpoint, una emisión interrumpida bloquearía a ese
  cliente y ese mes para siempre. Por la misma razón `escribir()` **no reintenta cuando el token
  vence**, aunque `llamar()` sí: en una lectura reintentar es gratis, en una escritura es
  duplicar.
  🔴 **Emitir TAMBIÉN registra la facturación interna** (`facturaciones.xubioComprobanteId`).
  Cada `Facturacion` es por diseño «lo que el ERP sabe» y sobre eso se calcula
  el listado de Facturaciones: emitir sin registrar dejaría dos verdades sobre el mismo mes. Se registra DESPUÉS y de forma
  **NO FATAL** — si falla, la emisión ya ocurrió y decir que falló sería mentir sobre lo más
  importante que pasó. ⚠️ A `aplicarFacturacion` se le pasa un **operationId NUEVO**, no el de
  la corrida: su idempotencia corta por operationId, y reusarlo haría que un reintento con la
  misma etiqueta devolviera temprano dejando sin registrar justo el abono que ahora sí se
  emitió. No hace falta esa red: ya rechequea dentro de la transacción, con lock.
  **Capability propia `xubio:emitir`**, que NO se otorga sola (al desplegar solo la tiene el
  comodín `*`): mismo criterio que separa `servidores:deploy-config` de `deploy-ejecutar`. El
  historial va con `xubio:read` —mirar qué se emitió es parte de preparar el mes siguiente—;
  resolver una trabada decide el desenlace de un acto fiscal y por eso es `xubio:emitir`.
  ⚠️ **En la pantalla, `previewVigente`**: compara el CONJUNTO de abonos de la vista previa
  contra la selección actual (y el período), no la cantidad — destildar uno y tildar otro deja
  el mismo número y un lote distinto. Sin eso se podía previsualizar un abono, tildar otros
  cinco y emitir seis comprobantes que nadie miró. El modal de confirmación **nombra a los
  clientes**: «4 comprobantes» no alcanza para darse cuenta de que uno no iba. Lo cubre M26.U3.
  `payload` y `respuesta` se guardan ENTEROS (reconstruir después qué se mandó es imposible: el
  abono, el dólar y el catálogo ya se movieron) y la tabla va `paranoid: false` contra la
  convención: es bitácora de actos irreversibles, y un soft-delete escondería un comprobante que
  en Xubio sigue existiendo además de dejar ocupado el `externalId`.
  ⚠️ **Resolver una emisión trabada NO está en el MCP**, a propósito (`EXCLUIDAS` del auditor):
  se hace **abriendo Xubio y mirando**, que ni el modelo ni el MCP pueden hacer, y equivocarse
  duplica una factura o esconde una emitida. Facturar sí está (`abonos_facturar_*`), con su
  preview obligatorio y confirmación humana, y su advertencia dice que emite en el ERP real.
- Tests **M26** (31 de API + 2 de UI; no tocan la API de Xubio: sin sandbox, y una suite que
  depende de un tercero falla por motivos que no son el código).
  ⚠️⚠️ **Ningún test puede llamar a `POST /abonos/facturar` sin `emitirEnXubio: false`**:
  `adminApi` tiene el comodín `*` y emitiría facturas REALES a clientes reales en cada corrida,
  y eso no se arregla con un `afterEach`. Lo que se prueba es la vista previa, que no escribe. El camino feliz se verificó aparte, con la API de Xubio reemplazada por un
  **stub local que reenvía los GET e intercepta el POST**: así se comprobaron los seis caminos
  (agrupado y facturado · segunda corrida omitida sin que el POST saliera · rechazo → `error` ·
  reintento → `emitido` · sin respuesta → `enviando` · reintento de un `enviando` negado).

## Pantalla «Análisis de tareas» (2026-08-25)

`GET /tareas/analisis` (**`tareas:analisis`** — capability PROPIA, no `tareas:read`) →
`views/tareas/AnalisisPage.vue`, en el grupo **Proyectos** del menú. Es la pantalla de estadísticas del módulo tareas y reúne SIETE bloques
en UNA sola llamada (cambiar el rango o el año recalcula todo: son agregados sobre columnas
indexadas y la pantalla se abre a mano, no autorefresca).

- **Capability separada de `tareas:read`**: ver el tablero y leer las métricas del EQUIPO
  (tiempo promedio por persona, quién cierra cuánto) son dos permisos distintos. **No hay
  migración que la otorgue**: al desplegar solo la tiene el rol Administrador (comodín `*`) y
  se reparte a mano desde Roles — decisión explícita, el objetivo era poder restringirla. Ojo
  con el efecto: quien veía el bloque del equipo en el Panel se queda sin él hasta que se la
  asignen. En el menú, el ítem se gatea con la capability EXACTA (`NavItem.cap` en
  `config/nav.ts`, que manda sobre `module`); entrar por URL sin permiso muestra un cartel que
  nombra la capability, no una pantalla en blanco.
- **Se llevó «Tareas del equipo» del Panel** (tarjetas, «qué está haciendo cada uno» y la tabla
  por persona con el tiempo promedio). Motivo: ese promedio lee la bitácora completa de las
  tareas asignadas y el Panel se refresca **cada minuto** para dejarlo en un monitor. El panel
  ya no devuelve `tareasEquipo`; `equipoDashboard()` sigue en `tarea.service.js` y ahora acepta
  el alcance y la ventana ya resueltos.
- **Fuente de las fechas de cierre**: la bitácora `tarea_cambios` (`campo='estado'`,
  `valorNuevo='completada'`), NUNCA `tareas.updatedAt` — una completada que después se renombra
  tendría `updatedAt` de hoy y contaría como «realizada hoy». Como la migración `0006` volcó
  ahí `tarea_estados`, el historial del PHP legado también cuenta.
- **Realizadas en un período**: `desde`/`hasta` (default **el mes actual completo**, calculado
  en el servidor para que sea el mismo mes que `CURDATE()`), con atajos. Una tarea cerrada,
  reabierta y vuelta a cerrar cuenta **una vez** y vale su ÚLTIMO cierre del rango. El
  cumplimiento compara el DÍA del cierre contra `fechaVencimiento`; **sin vencimiento va a su
  propia cubeta**, no a «a tiempo». Debajo, DOS agregados: **quién cerró** (por quién marcó
  completada — dato de la bitácora, no el asignado, que pudo cambiar después) y la **carga por
  lista** (`cargaPorLista`: pendientes de HOY + cerradas del período, `total` = la suma y el
  orden por defecto, reordenable desde los encabezados). Esa carga no cuesta una consulta
  extra: las pendientes salen de los conteos que ya trajo el bloque «por lista»
  (`total - completada`). Quedan afuera las listas con las dos columnas en cero. Ojo con el
  borde: una tarea cerrada en el período y REABIERTA después suma en las dos columnas y el
  total la cuenta dos veces — las dos cosas son ciertas. El detalle tarea por tarea se calcula pero **no se
  sirve**: la pantalla muestra agregados y devolver cientos de tareas que nadie pinta era peso
  al pedo — si hace falta, sale de `tareas` sin tocar las consultas.
- **Por lista / por espacio**: conteos por estado **incluyendo completadas** (el resumen del
  módulo solo mira pendientes). Se listan también las listas con 0 tareas; la UI las esconde
  por default.
- **Serie creadas vs. completadas** del año (`anio`), **antigüedad** de las pendientes en
  cubetas + **estancadas** (`estancadas` = días sin movimiento, default 14 — medidos con
  `tareas.updatedAt`: un comentario no es trabajo sobre la tarea) y **pendientes por prioridad**
  marcando las que no tienen responsable.
- **Filtro por espacio múltiple** (`e=1,4`) que recorta TODOS los bloques, y todo el estado en
  el query string (rango, año, espacios, días) para compartir una vista por link.
- **En vivo**: usa `useTareasEnVivo` como el resto de las vistas de tareas (socket ya abierto,
  eventos `tarea:*` / `lista:*`), pero con la ventana de agrupación en **1500 ms** en vez de
  400 — el composable la recibe por parámetro desde este cambio. Cada recarga son una decena
  de agregados y una estadística no necesita la frescura instantánea de un tablero. No
  parpadea (el esqueleto solo aparece sin datos) y conserva el orden de las tablas y los
  filtros; sin permiso no reintenta contra el 403.
- Helpers compartidos con el resumen en `tarea.service.js`: `alcanceEspacios()` (interseca el
  filtro contra lo visible; nunca amplía) y `catalogoEspacios()`.

## Incidencias + Portal de clientes (2026-09-17)

Los clientes cargan sus reclamos desde un **portal con URL y login aparte**, el equipo los ve en
Proyectos → Incidencias y con un botón los convierte en tareas. Doc completa en
`docs/modules/incidencias.md`. Lo que hay que saber antes de tocar nada:

- **Es la SEGUNDA superficie de autenticación del sistema.** `verifyAccessToken` hace
  `jwt.verify(token, JWT_SECRET)` → `User.findOne({ id: decoded.id })`: un token de cliente con
  `id: 1` sería el admin del seed. Tres cerrojos INDEPENDIENTES, cualquiera alcanza solo:
  **`JWT_PORTAL_SECRET` propio** (el backend NO arranca si falta, es corto o es IGUAL al
  interno), **`type: portal_access`** y **el id en `sub`, no en `id`**. El principal va en
  **`req.clienteUsuario`, nunca en `req.user`** — `requireCapability` cuelga de `req.user.roleId`
  y cachea por `caps:default:<roleId>`. Tabla de lockout propia (`portal_login_attempts`):
  compartirla dejaría que un login de portal exitoso le limpie el contador de fuerza bruta al
  login interno para esa IP. **Sin socket**, a propósito: la room `app` recibe los broadcasts de
  todos los clientes. Los tres tests negativos de aislamiento son M23.2.
- **Subdominio propio** (`clientes.positivemedia.com.ar`): sirve el MISMO build, así que no
  tiene deploy aparte. Necesita DOS cosas, no una: el `location = /` de nginx que manda la raíz
  a `/portal`, y **`VITE_PORTAL_HOST`** en el build. Sin la segunda anda la primera visita y
  después no: el **service worker** de la PWA resuelve las navegaciones con el `index.html`
  precacheado y la petición no llega a nginx, así que el router arranca en `/` y resuelve
  `/` → `/panel`. Con la env seteada el router mira el hostname y decide solo (raíz → `/portal`,
  toda ruta interna rebota). nginx cubre la primera visita; el router, las demás. Ojo al
  diagnosticar: `curl` muestra el 302 correcto porque no ejecuta service workers.
- **El portal NO tiene** auto-registro ni recuperación de contraseña (las cuentas las crea y
  resetea el equipo desde la ficha del cliente) ni HTML en la descripción (texto plano: es lo
  único que recibe contenido desde internet abierto). Se monta explícito en `routes.js` fuera de
  `verifyAccessToken`, mismo patrón que `/agente`, con rate limit propio y MÁS generoso que el de
  `/auth` porque los clientes salen todos por el NAT de su oficina.
- **Estados**: `nueva | en_progreso | en_revision | resuelta`, mapeados 5→4 desde la tarea en
  `estadoDesdeTarea()` (fuente única). `abierta → nueva`, no `en_progreso`: que exista una tarea
  no significa que alguien la empezó. **Invariante**: la incidencia es DERIVADA mientras tenga
  `tareaId`.
  **`en_revision` es la única excepción a «el kanban interno no se muestra»** (2026-10-08,
  migración `0019`): no es un paso nuestro, es el momento en que la pelota pasa al CLIENTE, y
  mostrarlo como «en progreso» dejaba esa espera invisible para las dos partes. El ciclo es
  listo → el cliente mira → nos confirma → se completa. No es terminal (si vuelve, se borra
  `resueltaAt`). Su aviso nace ENCENDIDO (`avisaEnRevision` default true, distinto de los otros
  pasos intermedios): es el único mail que le PIDE algo. El mail lleva frase propia —«pasó a en
  revisión» se lee como que la revisamos nosotros— y en el PORTAL la pastilla dice «Para tu
  revisión», mientras que adentro dice «En revisión». ⚠️ El frontend duplica la lista de avisos
  en `ClientePortalModal.vue` y `ClientesPage.vue` (el backend sí la deriva de
  `AVISOS_INCIDENCIA`): agregar un evento es tocar los dos.
  Hubo un cuarto estado, `cerrada`, que se **sacó** (2026-09-17, migración `0012`): se pisaba con
  `resuelta` — en el portal las dos iban al fondo y decían lo mismo, así que la única diferencia
  real era que alguien se acordara de cerrar, y si no se acordaba todo quedaba en `resuelta` para
  siempre. Con él se cayó el corte de propagación que tenía: **ningún estado es terminal**, así
  que reabrir la tarea reabre el reclamo — que es justo el caso en el que al cliente más le
  importa enterarse. `resueltaAt` (antes `cerradaAt`) se sella al resolver y se **limpia** al
  volver atrás. Con tarea vinculada la UI apaga TODAS las pastillas: un botón que el próximo
  movimiento de la tarea pisa sin explicación es peor que no tener botón.
  ⚠️ En la migración, los datos van **antes** que el `ALTER … ENUM`: cambiar el tipo con filas en
  `cerrada` las deja en cadena vacía sin avisar. Y el DROP de la columna se hizo con un ALTER a
  mano porque `queryInterface.removeColumn` rompe con el conector de MariaDB («Cannot delete
  property 'meta' of [object Array]», el mismo choque de la migración `0010`).
- **De incidencia a tarea se abre el MODAL COMPLETO de tareas** (2026-09-24), con el título y la
  descripción del cliente ya cargados y editables: en un paso se corrige el texto, se asigna, se
  pone prioridad y se adjunta. Antes era un modal de tres campos y todo lo demás exigía entrar
  después a la tarea. `TareaModal` **no conoce incidencias**: recibe `preset` y
  **`altaPersonalizada`** (una función que reemplaza el POST de tareas con el MISMO payload) —
  mismo criterio que `DescripcionEditor` con la subida de archivos. Sigue siendo UNA llamada a
  `POST /incidencias/:id/tarea`, que es lo que mantiene ATÓMICO crear + vincular; el endpoint
  acepta el alta completa con todos los campos **opcionales**, así que el contrato viejo sigue
  valiendo. El borrador lo compone el SERVIDOR (`descripcionPorDefecto` → `borradorTarea` en el
  detalle, solo hacia adentro y solo sin tarea): armarlo en el frontend duplicaría el texto y su
  escapado. El destino (espacio + lista) lo pide el modal, porque acá no hay tablero del que
  deducirlo. ⚠️ El validator importa `ESTADOS_TAREA`/`PRIORIDADES_TAREA` del módulo tareas, y por
  eso `tareas` entró en el `dependsOn` del manifest.
- **`fechaVencimiento` de la tarea → `fechaEstimada` de la incidencia**: para que el cliente sepa
  para cuándo lo estimamos. Se carga al crear la tarea (campo en el modal) y después la sigue,
  enganchada en `registrarCambios` —el mismo choque que el estado—, porque `fechaVencimiento` ya
  estaba en `CAMPOS_AUDITADOS`. No genera evento ni mail: correr una fecha interna no es un
  cambio de estado. Se guarda **copiada y no por el join**, y por eso la respuesta del portal
  **ya no incluye la `Tarea`**: nombre, espacio y lista son organización interna y no salen a
  internet. De regalo, borrar la tarea desliga la incidencia sin evaporar la fecha prometida.
- **El alta avisa al equipo** (campana + socket + push, todo con `crearNotificacion`) a quienes
  tengan `incidencias:read`, salvo al autor. Es **distinto** del mail al cliente: dos avisos, dos
  públicos. Los destinatarios salen de `usuariosConCapability()`, que se promovió a
  `kernel/capability.js` porque la misma consulta estaba copiada en los avisos diarios y en las
  alertas de mantenimiento.
- **La propagación se engancha en los DOS escritores de bitácora** de `tarea.service.js`
  (`registrarEstado` y `registrarCambios`), no en las siete funciones públicas que pueden
  cambiar un estado: parchearlas de a una garantiza que la octava se escape. Los dos
  soft-deletes se manejan aparte (no escriben estado) y **desvinculan** en vez de dejar la
  incidencia colgada de una tarea invisible. Índice UNIQUE en `incidencias.tareaId`.
- **Mails por OUTBOX**, no en línea: la fila de `incidencia_cambios` se escribe en la misma
  transacción con `notificadoAt: null` y un handler del scheduler la manda agrupando **por
  cliente**. Nada se manda si hay rollback, hay retry, y 20 tareas de un lote son un mail.
  **Qué avisa se configura por cliente** (`AVISOS_INCIDENCIA` en `models/Cliente.js`, fuente
  única): defaults = al crearse y al resolverse. El filtro se aplica en el outbox y
  NO al escribir la bitácora, que es auditoría; la fila se estampa igual con `notificado: false`
  para dejar registrado por qué no salió el mail.
- **Servicios elegibles**: derivados de abonos ACTIVOS + proyectos. Puede dar **vacío**
  legítimamente (los abonos nacen inactivos), por eso `servicioId` es nullable y siempre hay
  «Consulta general».
- 🔴 **El modal de «crear tarea» MUESTRA los adjuntos que va a copiar** (prop
  `adjuntosDeOrigen`, solo lectura). Antes decía **«Sin adjuntos todavía»** con la incidencia
  llena de archivos del cliente: el backend los copiaba igual, pero no había forma de saberlo y
  la conclusión razonable era que se perdían. Fue el bug reportado, y era enteramente de
  pantalla.
- 🔴 **Copiar un adjunto a la tarea ya no falla en silencio.** `copiarArchivoATarea` devolvía
  `null` cuando el binario no estaba en disco —fila presente, archivo ausente: pasa si lo
  borraron a mano o si se restauró la base SIN restaurar `storage/`— y el alta seguía como si
  nada. Era indistinguible de «la incidencia no tenía adjuntos». Ahora **lanza**, el alta
  captura **por archivo** y la respuesta trae `archivosNoCopiados: [{nombre, motivo}]`, que la
  pantalla muestra como advertencia con el nombre. ⚠️ El `try` va por archivo y no alrededor
  del bucle por una razón concreta: si la excepción se propagara, saltaría DESPUÉS de crear la
  tarea y ANTES de vincularla, dejando una tarea suelta y la incidencia sin tarea — el peor de
  los tres resultados. Lo cubre M22.16, que borra el binario de verdad y deja la fila.
- **Los adjuntos se ven y se bajan DESDE la incidencia** (2026-12-10). Antes eran pastillas de
  solo texto: para mirar de qué hablaba el reclamo había que pasarlo a tarea primero. ⚠️ No
  alcanza con poner un `<a href>`: el endpoint pide el `x-access-token` y contesta 401, así que
  van por `useArchivosProtegidos` —que baja el binario con axios y devuelve un object URL— como
  tareas y documentación. **`esArchivoProtegido` tiene que conocer los TRES módulos**;
  `incidencias` faltaba en esa expresión regular y ése era todo el motivo.
- ⚠️ **Convertir una incidencia a tarea acepta `listaIds`, no solo `listaId`.** El modal es el
  MISMO de un alta de tarea normal, así que ofrece «crear también en otras listas» — y usarlo
  desde una incidencia fallaba con un **422 «Error de validación»**: sin tarea y, de paso, sin
  adjuntos copiados. El validator ahora espeja el de tareas (`listaId` solo si no vino
  `listaIds`). Los adjuntos del cliente se copian a **todas** las tareas creadas, igual que
  `createTareaEnListas` hace con los sueltos —cada una vive por su cuenta—, pero la incidencia
  se vincula a **UNA**, la primera: su estado se deriva del de SU tarea y con dos no habría de
  cuál. Lo cubre M22.14.
- ⚠️ **`PUT /incidencias/:id` ligaba los `archivoIds`… no, no los ligaba.** El validator los
  aceptaba desde siempre y `updateIncidencia` los ignoraba: 200, archivo huérfano con
  `incidenciaId` en null —invisible en la incidencia y por lo tanto nunca copiado a la tarea— y
  a la semana lo borraba el GC. Es la misma clase de bug que el `search` de usuarios y el
  `precio` del abono: **lo que el validator acepta, el service lo tiene que usar**. Ligar es
  ADITIVO (suma, nunca desliga): reemplazar el conjunto desde una edición parcial borraría
  adjuntos del cliente sin que nadie lo pidiera. Lo cubre M22.15.
- **Archivos**: `IncidenciaArchivo` lleva **`clienteId` desnormalizado y NOT NULL** — el archivo
  se sube antes de que exista la incidencia y es lo único que dice de quién es; sin él, el
  patrón de ligado de tareas (ids secuenciales) dejaría que un cliente se quede con el adjunto en
  vuelo de otro. El servido va acotado por `clienteId` y lo ajeno da **404**. El GC de huérfanos
  pasó de 48 h a **una semana**: ahora quien adjunta puede ser un cliente que vuelve el lunes.

⚠️ **Deuda que se saldó para poder montar esto** (2026-09-17): `actionTracking.js` guardaba
`JSON.stringify(req.headers)` SIN tachar — había **38.553 filas con el `x-access-token` en texto
plano**. La redacción vive ahora en `libs/redaccion.js` (por patrón, no por lista cerrada) y la
usan `actionTracking` y `responseManager`; la migración `0010` limpió lo histórico. Y
`updateTareaCompleta` hacía `estado: data.estado || 'abierta'`: un PUT sin estado **reabría la
tarea en silencio**, que con incidencias cableadas habría reabierto reclamos y mandado mails por
un renombre.

## El MCP (2026-12-18 — UNO solo, remoto, con OAuth)

Expone la API como herramientas de Claude. Doc completa en `docs/mcp.md`.

⚠️ **Esto se reescribió entero el 2026-12-18.** Antes eran DOS: un paquete stdio descargable
(leía y escribía) y un conector remoto de solo lectura para la nube. Si tu modelo mental es
ése, está desactualizado: el paquete `mcp/`, su instalador, su autoactualización y la tabla
`mcp_tokens` **se eliminaron**.

- **El MCP actúa como una PERSONA, nunca como el sistema**: no hay llave de servicio, usa la
  cuenta y el rol de quien lo conecta. Lo que puede hacer es lo mismo que esa persona entrando
  por la pantalla.
- 🔴 **Por qué se unificó, y el bug que lo forzó**: el conector remoto llevaba el token en la
  URL, y Anthropic documenta que **en un plan Team un conector agregado a la organización
  queda disponible para TODOS sus miembros con la misma credencial**. La URL de un
  administrador le daba a todo el equipo acceso de lectura a sueldos, fichas de empleados,
  abonos y el ERP. **No era un error del filtro** —medido: un rol de Desarrollo ve 29 de 80
  herramientas de lectura y ninguna sensible— sino que nunca se aplicaba al rol correcto,
  porque todos llegaban como la misma persona. Es un choque de modelos de identidad, no un
  bug de código, y por eso no se arreglaba parcheando el filtro.
- **Dos capas que no son lo mismo**: la VISIBILIDAD (`permisos.js` filtra el catálogo contra
  las capabilities) y la AUTORIZACIÓN (`requireCapability` del backend, que es la que manda).
  Sin `sueldos:read` no existe ninguna herramienta de sueldos en la sesión.
- 🔴 **OAuth es la TERCERA superficie de autenticación** (la app, el portal, ésta), así que
  lleva los dos cerrojos del portal: **`type: 'mcp_access'`** y **el id en `sub`, NUNCA en
  `id`** — `verifyAccessToken` hace `findOne({ id: decoded.id })`, y el segundo cerrojo existe
  porque el primero se puede relajar sin que nadie note lo que destraba. Lo cuida M30.7.
- **PKCE obligatorio y solo S256**; registro dinámico (RFC 7591) para que conectar sea apretar
  un botón; refresh **rotado**, y el reuso de uno ya rotado revoca la **familia entera**: con
  dos copias dando vueltas no se sabe cuál es la legítima, y sin eso el ladrón y el dueño se
  turnarían rotando para siempre.
- 🔴 **Las 51 PELIGROSAS se confirman con `inputRequired`, no con un token de dos pasos.** El
  handler devuelve la pregunta, el cliente se la muestra a la PERSONA (la respuesta no pasa
  por el modelo) y **el handler se vuelve a ejecutar** con esa respuesta adentro. El token
  atado al hash que había antes curaba el hueco entre previsualizar y ejecutar; el protocolo
  nuevo no tiene ese hueco, así que el token sobraba. Lo que NO cambia: la vista previa sale
  del sistema real, y **sin elicitación la operación no se ejecuta**.
- ⚠️ **La elicitación solo existe en la revisión 2026-07-28.** Un cliente en la era 2025 cae
  en el camino sin capacidades y ahí toda peligrosa se niega. Por eso hubo que migrar de
  `@modelcontextprotocol/sdk` 1.x a **`@modelcontextprotocol/server` 2.x**: el 1.x llega hasta
  `2025-11-25`. ⚠️ Un test que no fije la era (`versionNegotiation: { mode: { pin: … } }`)
  prueba el camino degradado creyendo que prueba el bueno.
- ⚠️ **Las capacidades del cliente llegan en `ctx.mcpReq.envelope`, NO en `_meta`.** En el
  cable viajan dentro de `params._meta` —así lo documenta Anthropic— pero el SDK separa las
  claves reservadas del protocolo del `_meta` de usuario. Buscarlas en `_meta` devuelve
  `undefined` SIEMPRE, y el síntoma es que toda peligrosa se niegue aunque el cliente sepa
  confirmar: falla seguro, pero mudo e inútil. Costó media tarde encontrarlo.
- 🔴 **La garantía estructural se mudó de lugar.** Mientras el conector era de solo lectura, lo
  que impedía un accidente era que no hubiera camino (`method: 'GET'` literal). Al publicar
  escrituras eso ya no sirve, y «confiá en la etiqueta del catálogo» sería un retroceso: el
  catálogo es data escrita a mano. La reemplaza **`verificarCatalogo()`**, que corre al
  importar el módulo y exige que método y etiquetas sean coherentes — un `GET` marcado
  `escribe`, o un `DELETE` sin marcar, **no dejan levantar el backend**. La incoherencia se
  paga al arranque y no en producción. ⚠️ Hay UNA excepción legítima, declarada a mano:
  `soloLectura: true` para un POST que no escribe porque el filtro no entra en la query string
  (`xubio_validar_emision`). La excepción se declara; el olvido se castiga. En su estreno el
  verificador encontró dos entradas reales.
- **El cuadro de confirmación NOMBRA lo que se toca**: «se elimina "Diseño" (id 743)» y no «se
  elimina el id 743». Pedirle a una persona que apruebe un id es pedirle que apruebe algo que
  no puede verificar. ⚠️ Los ABM **generados** (`abmCatalogo`) no lo hacían —solo los escritos
  a mano— y lo encontró **M31.6**, no una lectura del código.
- **Catálogo CURADO: 231 herramientas**, 145 que escriben y 51 peligrosas, en
  `backend/src/services/mcp/catalogo/`. ⚠️ Se desactualiza EN SILENCIO y por eso hay un
  auditor: **`cd backend && npm run auditar`** cruza las rutas del backend contra el catálogo
  en las DOS direcciones. **Al agregar un endpoint, correrlo.**
- ⚠️ **`usuarios_listar` y `roles_listar` NO siguen el envelope del resto**: las filas vienen
  en `data.users` (+ `data.paginate`) y `data.roles`. Es herencia del kernel y está dicho en la
  descripción de cada herramienta, porque quien busque `data[0].id` concluye que no hay nada.
- ⚠️ **Los PUT son REEMPLAZO COMPLETO** en clientes, abonos, proyectos, tareas, empleados y
  sitios: su `validateUpdate` reusa `validateCreate`, así que lo que no se manda se pisa. El
  catálogo los marca requeridos y avisa que hay que leer primero. ⚠️ Mismo riesgo en
  `empleados_editar`, que **no declaraba `vacDiasAnuales`** y por lo tanto reseteaba las
  vacaciones a 14 en cada edición por el MCP (se arregló el 2026-12-17).
- **Al desplegar**: nginx tiene que mandar `/.well-known/` al backend (ahí hoy sirve el
  frontend, y Claude recibiría HTML donde espera JSON), y el servidor tiene que ser alcanzable
  por **HTTPS en el 443** — Anthropic no se conecta a otro puerto. Ninguna de las dos falla con
  un mensaje que las nombre. Ver `docs/deploy-vps-oracle.md`.
- 🔴 **No anunciar una capacidad que no se implementa.** La metadata del AS declaraba
  `client_id_metadata_document_supported: true` sin que CIMD estuviera implementado, y eso
  **rompió la primera reconexión real** (2026-12-21): Anthropic documenta que Claude PREFIERE
  ese camino si el servidor lo anuncia, así que Claude Code mandó
  `client_id=https://claude.ai/oauth/claude-code-client-metadata` —una URL, no un id—, **nunca
  llamó a `/register`**, y la autorización murió en «el cliente no está registrado» sin salida.
  Lo que se publica en esa metadata no es una sugerencia: es lo que el cliente VA A HACER. Sin
  la clave cae en registro dinámico, que sí está implementado. Lo cuida **M30.1**, que ahora
  afirma las dos mitades: que CIMD NO se anuncia y que lo que sí se anuncia (`registration_endpoint`)
  existe. ⚠️ Claude Code **cachea el registro**: después de arreglar el servidor hay que sacar
  y volver a agregar el conector, o repite la elección vieja.
- ⚠️ **La pantalla del conector leía la respuesta un nivel de más y llegó así a producción**
  (2026-12-21): axios entrega el cuerpo en `data`, y ese cuerpo es el **envelope** del sistema,
  así que el payload está en **`data.data`**. Con `data.accesos` el arreglo quedaba en
  `undefined`, el `.length` del template tiraba, y el render moría **después del encabezado**:
  se veía el título y el resto en blanco. Lo grave es qué NO lo agarró — `vue-tsc` verde (la
  respuesta de axios no está tipada), `npm run build` verde, la suite de API verde (el endpoint
  contestaba 200 y bien); el error solo salía por la consola del navegador. Lo cubre **M31.U1**,
  que afirma que el CONTENIDO está y no solo que no hay errores: un test que mirara la consola
  pasaría con media pantalla en blanco. Verificado volviendo a poner el bug.
- ⚠️ **`redirectUris` es una columna JSON y va por `jsonColumnaArray`** (2026-12-28). Leerla
  con `Array.isArray(...)` deja la lista blanca vacía con el conector `mysql` y **ninguna
  autorización se puede completar**; ver § El CONECTOR cambia los tipos que se leen. No se nota
  en producción (MySQL 8 tiene JSON nativo) ni en desarrollo (`mariadb` parsea): solo con el
  backend local en `DBDRIVER=mysql`.
- Tests **M30** (OAuth, 9), **M31** (el MCP, 8, hablando con un cliente MCP de verdad) y
  **M31.U1** (que la pantalla del conector renderiza).

## Panel vs Estadísticas (2026-08-12)

El módulo `dashboard` expone DOS superficies, cada una con su pantalla:
- `GET /dashboard` (`dashboard:read`) → **Panel** (`views/dashboard/HomePage.vue`, grupo
  Principal del menú): qué está pasando ahora — cotización, contadores y alertas de abonos,
  facturación del mes, proyectos e **infraestructura**. NO calcula series anuales NI el bloque
  de tareas del equipo (desde 2026-08-25 vive en **Análisis de tareas**, ver arriba).
  El bloque `mantenimiento` (`modules/mantenimiento/services/resumen.service.js`) es
  RESUMEN: solo conteos agregados y el pico de consumo (últimos 10 min, para no mostrar el
  valor congelado de un agente muerto); cada mitad exige `servidores:read` / `sitios:read`.
  El panel se **refresca solo cada minuto** (`composables/useAutoRefresh.ts` +
  `components/shared/IndicadorAutoRefresh.vue`) para poder dejarlo en un monitor: suspende
  con la pestaña oculta y al salir de la vista, refresca al volver a mirar, no encima
  pedidos y NO muestra toasts de error (los cuenta y lo dice el indicador del encabezado,
  que además pausa/reanuda y recuerda la preferencia). Las dos pantallas de **servidores**
  usan lo mismo, con el mismo minuto: es el ritmo al que reporta el agente, así que pedir
  más seguido traería lo mismo.
- `GET /dashboard/estadisticas?anio=` (**`estadisticas:read`**, capability propia desde
  2026-08-13 — migración `0002` se la dio a los roles que ya tenían `facturaciones:read`) →
  **Estadísticas** (`views/dashboard/EstadisticasPage.vue`, también en Principal): mensual
  abonos vs proyectos, abonos por servicio, facturación por área y **progreso de sueldos**,
  con el selector de año único. El gating fino por gráfico (facturaciones, cobranzas,
  servicios, áreas, sueldos) sigue dentro del service; si todos vienen null la pantalla lo
  explica.
  **Progreso de sueldos** (2026-11-03, `sueldosPorEmpleado` en `estadisticas.service.js`,
  exige `sueldos:read` + `empleados:read`): una línea por empleado **activo**. El valor de
  cada mes NO sale de una tabla: usa `salarioEnMesPuro` **importada del módulo sueldos** (por
  eso `dependsOn` ganó `empleados` y `sueldos`), porque esa función tiene reglas que no son
  obvias —vale el último registro con fecha ≤ FIN de mes, desempata fecha DESC e id DESC, y
  el primer registro se extiende hacia atrás— y reimplementarlas garantizaba que el gráfico
  dijera un número distinto al de la pantalla de Sueldos. ⚠️ Dos recortes a `null` (hueco, no
  cero): **antes del `fechaIngreso`** —la extensión hacia atrás es correcta para «qué sueldo
  tenía registrado» pero mentiría acá— y **los meses futuros** del año en curso, porque
  repetir el sueldo de hoy hasta diciembre es una proyección. Solo ACTIVOS: la ficha no tiene
  fecha de egreso, así que de uno dado de baja no se sabe cuándo dejó de cobrar y su línea
  quedaría plana todo el año afirmando un sueldo que no se pagó. Series ordenadas por sueldo
  actual DESC (con ocho líneas encimadas, que la leyenda siga ese orden es lo que la hace
  legible). `aniosDisponibles` suma los años de `sueldo_actualizaciones`: el mismo selector
  gobierna este gráfico y un año con sueldos pero sin facturación tiene que poder elegirse.
  ⚠️ `GraficoLinea` ganó dos cosas: la **paleta pasó de 8 a 12 colores** (los 8 primeros
  intactos, así que ningún gráfico existente cambia) porque con una línea por empleado dos
  personas compartían color, y una prop **`relleno`** para apagar el área bajo la línea —
  con ocho series de magnitudes muy distintas los tintes al 8% se apilan y lavan las líneas
  de abajo. `Serie.data` ahora es `(number | null)[]`.

En el menú, «Análisis de tareas» va junto a Tareas en el grupo **Proyectos**, pero se otorga
con su capability propia (`tareas:analisis`), no con «tener algo de tareas».

**Menú y landing** (`frontend/src/config/nav.ts`): el menú es FUENTE ÚNICA y lo consumen el
shell (para pintarlo) y el router (para decidir el destino inicial). El Panel se otorga con
`dashboard:read` como cualquier otra pantalla; quien no lo tenga entra a la PRIMERA opción del
menú que sí puede ver (antes caía en un panel vacío). Ir a `/panel` sin permiso redirige igual.
