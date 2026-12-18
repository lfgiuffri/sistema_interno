# Deploy en VPS de Oracle Cloud — Sistema Interno (sin Docker)

> ⚠️ **HISTÓRICO.** El 25/11/2026 Oracle dio de baja la VM sin aviso y se perdió la base
> entera. La producción pasó a **AWS Lightsail**: el runbook vigente es
> [`deploy-aws.md`](deploy-aws.md).
>
> Este documento se conserva porque lo específico de OCI (Security List + iptables de la
> imagen de Ubuntu de Oracle) no está en el otro y haría falta si alguna vez se vuelve. Todo
> lo demás —nginx, systemd, MySQL, el vhost del portal, los backups— vive actualizado allá.

> Runbook para correr el sistema **directo en el servidor** (bare metal): Node + MySQL
> ya instalados en la VM, backend como servicio de **systemd**, frontend estático y
> **nginx** como servidor web con HTTPS de Let's Encrypt (certbot). Sin contenedores.

## Arquitectura resultante

```
Internet ──► nginx (:80/:443, TLS de Let's Encrypt via certbot)
               sys.positivemedia.com.ar
                 ├── /            → dist/ del frontend (estático, SPA + PWA)
                 ├── /api/*       → 127.0.0.1:3010 (backend Node, systemd)
                 └── /socket.io/* → 127.0.0.1:3010 (WebSockets)
MySQL (local) · Redis (opcional) · adjuntos en backend/storage/
```

Un solo dominio: el frontend y la API comparten origen (`/api`), así que no hay CORS
entre subdominios y un solo certificado alcanza.

## 0. Requisitos

- **Node 20+** (recomendado 22) y **MySQL** — ya instalados según lo conversado.
- **Git**, **nginx** y **certbot** (se instalan en el paso 3).
- **Redis: opcional.** Sin Redis todo funciona igual (el scheduler usa un intervalo
  interno y el cache cae a memoria). Si está, se usa solo. `sudo apt install redis-server`
  si lo querés.

## 1. Firewall de Oracle Cloud (dos capas)

En OCI el firewall tiene DOS capas: la **Security List de la VCN** (consola) y el
**iptables local** de la imagen de Ubuntu de Oracle (viene restrictivo).

**Consola**: *Networking → VCN → Subnet → Security List* → Ingress Rules:

| Source | Protocolo | Puerto | Para |
|---|---|---|---|
| 0.0.0.0/0 | TCP | 80 | HTTP (redirige a HTTPS) |
| 0.0.0.0/0 | TCP | 443 | HTTPS |

**En la VM** (el 22/SSH ya está):

```bash
sudo iptables -I INPUT 5 -p tcp --dport 80  -m state --state NEW -j ACCEPT
sudo iptables -I INPUT 5 -p tcp --dport 443 -m state --state NEW -j ACCEPT
sudo netfilter-persistent save        # (apt install iptables-persistent si falta)
```

No abrir 3010 ni 3306: el backend queda en localhost detrás de nginx y MySQL no se expone.

## 2. DNS

Un registro **A**: `sys.positivemedia.com.ar` → IP pública de la VM.
(Debe propagar antes del paso 7: certbot lo necesita para emitir el certificado.)

## 3. nginx + certbot

```bash
sudo apt update
sudo apt install -y nginx certbot python3-certbot-nginx
```

> 📁 **La ruta `/opt/sistema-interno` de este runbook es un EJEMPLO.** Si instalás en otro
> lado (ej. `/srv/miapp/sistema_interno`), hay que cambiarla en los CUATRO lugares que la
> referencian, o el deploy queda a medias: el `root` del server block de nginx, el
> `WorkingDirectory`/`ExecStart` del servicio systemd, `backup.sh` y `deploy.sh`.
> Para verificarlo: `grep -rn "/opt/sistema-interno" /etc/nginx/sites-available/ /etc/systemd/system/sistema-interno.service`.

## 4. MySQL: base y usuario dedicado

⚠️ **El usuario va creado para `127.0.0.1`, no solo para `localhost`.** Para MySQL son hosts
DISTINTOS: `localhost` matchea conexiones por socket unix (o por TCP si el server resuelve el
nombre), y el driver de Node **siempre conecta por TCP a 127.0.0.1**. Si solo existe
`'sistema'@'localhost'`, el arranque falla con:

```
Error inicializando la base de datos: (conn:-1, no: 1130, SQLState: HY000)
Host '127.0.0.1' is not allowed to connect to this MySQL server
```

Se crea para los dos hosts y listo (el de socket sirve para entrar con el cliente `mysql`):

```sql
-- sudo mysql
CREATE DATABASE IF NOT EXISTS sistema_interno CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'sistema'@'127.0.0.1' IDENTIFIED BY '<password fuerte>';
CREATE USER IF NOT EXISTS 'sistema'@'localhost' IDENTIFIED BY '<password fuerte>';
GRANT ALL PRIVILEGES ON sistema_interno.* TO 'sistema'@'127.0.0.1';
GRANT ALL PRIVILEGES ON sistema_interno.* TO 'sistema'@'localhost';
FLUSH PRIVILEGES;

-- Verificación: tienen que aparecer las dos filas.
SELECT user, host FROM mysql.user WHERE user = 'sistema';
```

Nunca `'sistema'@'%'`: abriría el usuario a cualquier origen. El puerto 3306 igual no se
expone (ver Security List), pero el grant es la última línea de defensa.

## 5. Backend

```bash
sudo mkdir -p /opt/sistema-interno && sudo chown $USER /opt/sistema-interno
git clone <URL del repo> /opt/sistema-interno
cd /opt/sistema-interno/backend
npm ci                       # incluye devDependencies (Babel compila el build)
```

**`/opt/sistema-interno/backend/.env`**:

```env
NODE_ENV=production
PORT=3010

# Base de datos.
# ⚠️ DBDRIVER tiene que coincidir con el MOTOR REAL del servidor: 'mysql' si es MySQL,
# 'mariadb' si es MariaDB. No es solo cómo se conecta — decide de qué TIPO vuelven las
# columnas (una JSON parseada o como texto, un DECIMAL como número o como "5.00"), y la
# combinación cruzada arranca igual y lee distinto sin tirar un error. El backend avisa al
# boot: buscá "⚠️ [DB] DBDRIVER=" en journalctl.
DBDRIVER=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=sistema_interno
DB_USER=sistema
DB_PASS=<password del usuario sistema>

# Redis (opcional — comentar si no hay; el sistema funciona igual)
# REDIS_HOST=127.0.0.1
# REDIS_PORT=6379

# Seguridad (OBLIGATORIO: el backend no arranca sin estos dos en producción)
JWT_SECRET=<openssl rand -hex 48>
# El del portal de clientes DEBE ser distinto del interno: es la segunda superficie de
# autenticación y compartir el secreto dejaría que un token de cliente valga adentro.
JWT_PORTAL_SECRET=<openssl rand -hex 48>

# Admin inicial (cambiar la contraseña al primer login)
ADMINUSER=admin
ADMINPASS=<contraseña inicial fuerte>
ADMIN_EMAIL=santiago@positivemedia.com.ar
APP_NAME=Sistema Interno

# URLs públicas (mismo origen: el frontend y la API viven en sys.positivemedia.com.ar)
CORS_ORIGIN=https://sys.positivemedia.com.ar
PUBLIC_API_URL=https://sys.positivemedia.com.ar/api
FRONTEND_URL=https://sys.positivemedia.com.ar
AUTO_MIGRATE=true

# Correo (sin SMTP los mails se loguean por consola: el portal de clientes no avisa nada)
SMTP_HOST=
SMTP_PORT=
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
MAIL_FROM=

# Web Push (sin claves VAPID no hay notificaciones al navegador). Generarlas UNA vez con
# `npx web-push generate-vapid-keys` y guardarlas: cambiarlas mata las suscripciones.
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:soporte@positivemedia.com.ar

# Observabilidad opcional (GlitchTip/Sentry) — vacío = no-op
SENTRY_DSN=
```

> El listado completo de variables está en `backend/.env.example`. Este `.env` entero va
> al backup (§9): no se puede reconstruir de memoria.

Compilar, inicializar la base (idempotente: schema + seeds la primera vez) y probar:

```bash
npm run build
node build/exec/initDb.js    # "🏁 Provisión completa"
npm start                    # prueba manual: "🚀 Sistema Interno corriendo en puerto 3010" → Ctrl+C
```

### Servicio systemd

**`/etc/systemd/system/sistema-interno.service`**:

```ini
[Unit]
Description=Sistema Interno - Positive Media (backend)
After=network.target mysql.service
Wants=mysql.service

[Service]
Type=simple
User=<tu usuario>
WorkingDirectory=/opt/sistema-interno/backend
ExecStart=/usr/bin/env node --import ./instrument.mjs build/index.js
Restart=always
RestartSec=5
# El .env lo lee la app desde el WorkingDirectory (dotenv).

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sistema-interno
systemctl status sistema-interno            # activo y sin errores
journalctl -u sistema-interno -f            # logs en vivo
```

> Los adjuntos (tareas y fichas de empleados) viven en
> `/opt/sistema-interno/backend/storage/` y `public/storage/` — se crean solos, el
> usuario del servicio debe poder escribir ahí. Entran al esquema de backups (paso 8).

## 6. Frontend

Las variables `VITE_*` se inyectan en **build time**:

```bash
cd /opt/sistema-interno/frontend
npm ci
VITE_API_URL=https://sys.positivemedia.com.ar/api \
VITE_SOCKET_URL=https://sys.positivemedia.com.ar \
npm run build                # genera dist/ (SPA + service worker de la PWA)
```

## 7. nginx

**`/etc/nginx/sites-available/sistema-interno`** — un solo server block: la SPA en la
raíz, la API en `/api` y los WebSockets en `/socket.io`:

```nginx
server {
    listen 80;
    server_name sys.positivemedia.com.ar;

    # ── Frontend: SPA estática + PWA ──
    root /opt/sistema-interno/frontend/dist;
    index index.html;

    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;

    # SPA: cualquier ruta desconocida cae al index (el router del frontend resuelve).
    location / {
        try_files $uri $uri/ /index.html;
    }

    # El service worker y el index NUNCA se cachean (si no, la PWA no se actualiza).
    location = /sw.js {
        add_header Cache-Control "no-cache";
    }
    location = /index.html {
        add_header Cache-Control "no-cache";
    }

    # Assets con hash en el nombre: cache largo.
    location /assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    # ── Backend: API ──
    # El backend ya sirve sus rutas bajo /api, así que se pasa la URI tal cual
    # (proxy_pass SIN path para no reescribir).
    location /api {
        proxy_pass http://127.0.0.1:3010;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Adjuntos de hasta 15 MB (tareas y fichas): el default de 1 MB rompería los uploads.
        client_max_body_size 20m;
    }

    # ── WebSockets (Socket.IO: notificaciones en vivo) ──
    location /socket.io {
        proxy_pass http://127.0.0.1:3010;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Conexiones de socket largas: que nginx no las corte a los 60s.
        proxy_read_timeout 300s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/sistema-interno /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

# HTTPS: certbot configura el server block a 443 + redirección y renueva solo
# (systemd timer incluido).
sudo certbot --nginx -d sys.positivemedia.com.ar
```

Dar permiso de lectura del `dist/` al usuario `www-data` si el repo quedó con permisos
restrictivos (`chmod -R o+rX /opt/sistema-interno/frontend/dist` y `o+x` en los
directorios del camino).

### Subdominio del portal de clientes

`clientes.positivemedia.com.ar` sirve el **mismo `dist/`**: el portal son las rutas `/portal/*`
de la misma SPA, así que no tiene deploy propio — cada `npm run build` actualiza los dos. Lo
único que cambia es el vhost. El bloque completo y comentado está en `sistema_interno` (la copia
versionada de la config).

1. **DNS**: un registro `A` de `clientes` al IP del VPS. Verificar con `dig +short` **antes** de
   llamar a certbot: sin DNS resuelto el desafío HTTP-01 falla y deja el vhost a medio convertir.
2. **Vhost en HTTP**: pegar el server block en `/etc/nginx/sites-available/sistema_interno`
   (o un archivo propio + symlink), `sudo nginx -t`, `sudo systemctl reload nginx`.
3. **HTTPS**: `sudo certbot --nginx -d clientes.positivemedia.com.ar`. Certbot reescribe ESE
   bloque a 443 y agrega el redirect desde el 80. Por eso el vhost se escribe primero en HTTP
   plano: escribir a mano las líneas `ssl_certificate` apuntando a un certificado que todavía no
   existe hace que nginx no levante.
4. **`VITE_PORTAL_HOST=clientes.positivemedia.com.ar` en `frontend/.env.production`, y
   rebuildear.** Sin esto el subdominio funciona la primera vez y **deja de funcionar después**:
   ver abajo.

> ⚠️ **nginx solo no alcanza: hace falta también `VITE_PORTAL_HOST`.** El `location = /` manda
> la raíz a `/portal`, pero el **service worker** de la PWA atiende las navegaciones con el
> `index.html` precacheado (`navigateFallback` de workbox), así que a partir de la segunda visita
> la petición **no llega a nginx** y su 302 no corre nunca: el router arranca en `/`, resuelve
> `/` → `/panel` y el cliente termina en el login del sistema interno. El síntoma es
> desconcertante porque `curl` muestra el 302 correcto — curl no ejecuta service workers.
>
> Con `VITE_PORTAL_HOST` seteado, el router mira `window.location.hostname` y decide por sí
> mismo: la raíz va a `/portal` y toda ruta interna rebota al portal. Las dos mitades hacen
> falta — nginx cubre la PRIMERA visita, cuando todavía no hay service worker; el router cubre
> todas las demás.
>
> Al desplegar el arreglo, el service worker viejo todavía vive en el navegador de quien ya
> entró: con `registerType: 'autoUpdate'` se reemplaza solo, pero puede hacer falta una recarga.
> Para verificar en el momento, una ventana de incógnito no tiene service worker.

Tres decisiones del vhost que conviene no revertir por parecer omisiones:

- **No proxea `/api`.** El frontend llama a una URL **absoluta** (`VITE_API_URL`, horneada en el
  build) porque ese mismo build es el de la APK, donde una ruta relativa no tiene origen contra
  el cual resolverse. Las llamadas del portal salen hacia el backend de siempre; proxearlas acá
  sería config muerta. A cambio, el origen nuevo es **cross-origin**: `CORS_ORIGIN` del backend
  tiene que aceptarlo (con `*` ya está; si está restringido, sumar el subdominio).
- **No proxea `/socket.io`.** El portal no usa sockets a propósito: la room `app` recibe los
  broadcasts de todos los clientes de la empresa. El backend ya rechaza el token de portal en el
  handshake; no exponer la ruta es la segunda cerradura.
- **`absolute_redirect off`** para que los 302 salgan relativos (`Location: /portal`). Si no,
  nginx arma la URL con el esquema y el puerto que tiene configurados y el redirect puede
  mandar a `http://` justo después de que certbot pase el bloque a 443.

> ⚠️ **Antes de desplegar este código, `JWT_PORTAL_SECRET` tiene que estar en el `.env` del
> backend.** No es opcional: si falta, es igual a `JWT_SECRET` o está vacío, el proceso hace
> `process.exit(1)` al arrancar — o sea que **no se cae solo el portal, no arranca el sistema
> entero**. Generarlo con `openssl rand -base64 48`, distinto del interno.

## 8. Verificación

```bash
curl https://sys.positivemedia.com.ar/api          # → { "success": true, ... }
curl https://sys.positivemedia.com.ar/api/health   # → { "ok": true, "baseMs": 2, ... }
```

- Portal: `https://clientes.positivemedia.com.ar` → tiene que **redirigir a `/portal`** y
  mostrar el login de clientes. Si aparece el login del sistema interno, falta el
  `location = / { return 302 /portal; }` y el router de la SPA está resolviendo `/` → `/panel`.
  Probar también una ruta interna a mano (`/abonos`): debe volver al portal.
- App: `https://sys.positivemedia.com.ar` → login con `ADMINUSER`/`ADMINPASS` →
  **cambiar la contraseña** → crear usuarios y roles reales.
- Docs API: `https://sys.positivemedia.com.ar/api/docs`.
- PWA: desde el browser, "Instalar app".
- Realtime: la campana de notificaciones conecta (consola del browser sin errores de socket).

### Si el backend no arranca

| Síntoma en `journalctl -u sistema-interno -n 50` | Causa y arreglo |
|---|---|
| `no: 1130 ... Host '127.0.0.1' is not allowed to connect` | El usuario MySQL existe solo para otro host (típicamente `'sistema'@'localhost'`). Crear el grant para `127.0.0.1` (paso 4). Diagnóstico: `sudo mysql -e "SELECT user,host FROM mysql.user WHERE user='sistema'"`. |
| `no: 1045 ... Access denied for user 'sistema'@'127.0.0.1'` | El host SÍ está permitido pero la contraseña no coincide: `ALTER USER 'sistema'@'127.0.0.1' IDENTIFIED BY '<password>'` y revisar `DB_PASS` del `.env`. |
| `no: 1049 ... Unknown database` | Falta crear la base (paso 4) o `DB_NAME` no coincide. |
| `ECONNREFUSED 127.0.0.1:3306` | MySQL no está corriendo (`systemctl status mysql`) o escucha en otra interfaz (`bind-address` en `/etc/mysql/mysql.conf.d/mysqld.cnf` debe incluir `127.0.0.1`). |
| La ficha de un servidor no abre (el listado sí) · los backup codes de MFA dan 500 · no se dispara ningún webhook | **`DBDRIVER` no coincide con el motor que hay del otro lado.** El conector no solo cambia cómo se conecta: cambia de qué TIPO vuelven las columnas (`JSON` como texto, `DECIMAL` como `"5.00"`), y eso no tira error, devuelve otro tipo. Verificalo con `journalctl -u sistema-interno \| grep '\[DB\]'`: si aparece `⚠️ [DB] DBDRIVER=... pero el servidor es ...`, poné en el `.env` el que diga el aviso y reiniciá. El código está blindado desde 2026-12-15 (`backend/src/libs/jsonColumna.js`), pero el `.env` igual tiene que quedar derecho. Detalle en `CLAUDE.md` § El CONECTOR cambia los tipos que se leen. |
| `no: 45044 ... RSA public key is not available client side` (`ER_CANNOT_RETRIEVE_RSA_KEY`) | El `.env` quedó con `DBDRIVER=mariadb` (el default de `.env.example`) pero **el servidor es MySQL 8**, que autentica con `caching_sha2_password`; el conector de MariaDB no pide la clave RSA y aborta. Ojo: **no falla al arrancar** — mientras MySQL tenga al usuario en cache anda por el camino rápido, y explota más tarde (al reiniciar MySQL, con `FLUSH PRIVILEGES` o al cambiar la contraseña), así que parece un problema nuevo. Arreglo: `DBDRIVER=mysql` en el `.env` + `sudo systemctl restart sistema-interno`. El backend avisa el cruce al boot con `⚠️ [DB] DBDRIVER=...`. |
| `JWT_SECRET` | En producción el backend NO arranca sin `JWT_SECRET` en el `.env`. |

Después de tocar grants: `FLUSH PRIVILEGES` y `sudo systemctl restart sistema-interno`.

### Si la app da 403 / 404 en el navegador

El log de nginx dice exactamente cuál de los dos casos es:
`sudo tail -20 /var/log/nginx/error.log`.

| Línea en el error.log | Causa y arreglo |
|---|---|
| `directory index of "/opt/sistema-interno/frontend/dist/" is forbidden` | La carpeta existe pero **no tiene `index.html`**: falta compilar el frontend (paso 6) o el build falló. `ls /opt/sistema-interno/frontend/dist/index.html` y re-correr el build. |
| `Permission denied` / `open() ... failed (13)` | nginx (usuario `www-data`) no puede leer el `dist/`. Necesita **`x` en todo el camino** y `r` en los archivos: `sudo chmod o+X /opt /opt/sistema-interno /opt/sistema-interno/frontend /opt/sistema-interno/frontend/dist && sudo chmod -R o+rX /opt/sistema-interno/frontend/dist`. |
| `No such file or directory` (404 en vez de 403) | El `root` del server block no apunta a la carpeta real del build. |

Ojo con el ORDEN del runbook: nginx (paso 7) asume que el frontend ya está compilado
(paso 6). Si se configura nginx antes de compilar, la raíz da 403.

## Conector MCP con OAuth (2026-12-18)

El conector remoto se autentica con **OAuth**, no con un token en la URL. Dos cosas del
servidor tienen que estar bien o Claude no se conecta, y el síntoma no nombra ninguna.

### nginx: el descubrimiento vive en la RAÍZ

El RFC 9728 arma la URL de la metadata insertando `/.well-known/...` **antes** del path del
recurso, así que Claude pide `https://sys.positivemedia.com.ar/.well-known/oauth-protected-resource/api/mcp/sse`.
Ahí nginx sirve el **frontend**, que contesta el `index.html` de la PWA: Claude recibe HTML
donde espera JSON y abandona sin decir por qué.

```nginx
# ANTES del location / que sirve el frontend.
location /.well-known/ {
    proxy_pass http://127.0.0.1:3010;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Para comprobarlo, desde afuera del servidor:

```bash
curl -s https://sys.positivemedia.com.ar/.well-known/oauth-protected-resource | jq .
curl -s https://sys.positivemedia.com.ar/.well-known/oauth-authorization-server | jq .
```

Las dos tienen que devolver **JSON**. Si vuelve `<!doctype html>`, falta la regla.

### Las dos variables

| Variable | Para qué | Si falta |
|---|---|---|
| `PUBLIC_API_URL` | Es el `resource` que se publica y **tiene que coincidir exacto** con la URL que la persona pega en Claude, path incluido. | Claude compara, no coincide, y abandona el flujo. |
| `PUBLIC_APP_URL` | Adónde se manda la pantalla de consentimiento. En producción es el dominio pelado. | Cae al origen de la API; si algún día el frontend se sirve de otro lado, la persona llega a un 404 en vez del login. |

⚠️ **HTTPS en el 443, sin excepción.** Anthropic documenta que Claude no se conecta a una URL
con otro puerto. Un conector en `:8443` no falla con un mensaje claro: no conecta y nada más.

⚠️ El token de acceso del conector lleva `type: 'mcp_access'` y el id del usuario en `sub`.
Son los dos cerrojos que impiden que sirva como sesión de la app, los mismos del portal de
clientes. Si alguna vez se toca `verifyAccessToken`, M30.7 es el test que lo cuida.

## Watchdog externo

El módulo de Mantenimiento vigila los servidores y los sitios **desde adentro** de esta app. Falta lo obvio: **quién vigila a esta app**. Si el VPS se cae, se cae el monitoreo con él y nadie avisa.

Para eso está el endpoint público de salud, que responde **200** solo si el backend y su base están vivos, y **503** si la base no responde:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://sys.positivemedia.com.ar/api/health
```

Elegí **una** de estas dos opciones (no hacen falta las dos):

**A. Servicio de uptime (recomendado).** UptimeRobot, BetterStack o similar, plan gratis: monitor HTTP cada 5 minutos contra `/api/health`, alerta por mail y/o Telegram cuando el status no sea 200. Es **infraestructura ajena**: sigue avisando aunque se caiga todo lo nuestro, incluida la conexión del VPS. Cinco minutos de configuración y cero mantenimiento.

**B. Cron en otra máquina** (otro VPS, una PC de la oficina que quede prendida). Sirve si preferís no depender de un tercero, pero **la máquina que corre el cron pasa a ser el punto ciego**:

```bash
#!/bin/bash
# /usr/local/bin/watchdog-sistema-interno.sh — cron: */5 * * * *
URL="https://sys.positivemedia.com.ar/api/health"
MARCA="/tmp/.watchdog-sistema-interno"

codigo=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$URL")
if [ "$codigo" = "200" ]; then
  # Se recuperó: avisar una sola vez y limpiar la marca.
  [ -f "$MARCA" ] && echo "Sistema Interno volvió a responder" | mail -s "OK: Sistema Interno" vos@positivemedia.com.ar
  rm -f "$MARCA"
else
  # Anti-spam: se avisa al detectarlo, no en cada corrida.
  [ -f "$MARCA" ] || echo "Sistema Interno no responde (HTTP $codigo)" | mail -s "ALERTA: Sistema Interno caído" vos@positivemedia.com.ar
  touch "$MARCA"
fi
```

> El chequeo **no** debe apuntar a `https://sys.positivemedia.com.ar/` a secas: eso es el frontend estático, que nginx sigue sirviendo aunque el backend esté muerto. Un 200 ahí no prueba nada.

## 9. Backups

> ⚠️ **Lección del 25/11/2026.** Este runbook dejaba el backup en `/opt/backups`, en el
> mismo disco de la VM, y la copia afuera como un «idealmente» al pie. Oracle dio de baja
> la instancia sin aviso y se perdió todo: la base y los backups juntos.
> **Un backup en el mismo disco no es un backup.** Cubre el borrado accidental de una
> tabla; no cubre perder el servidor, que es el caso que de verdad duele. La copia a un
> destino externo **no es opcional** y el script falla si no la puede hacer.

### 9.1 Qué hay que respaldar

| Qué | Dónde vive | ¿Se recupera de otro lado? |
|---|---|---|
| Base de datos | MySQL `sistema_interno` | **No.** Es lo único irreemplazable. |
| Adjuntos | `backend/storage/`, `backend/public/storage/` | **No.** Los registros están en la base, los binarios no. |
| `.env` | `/opt/sistema-interno/backend/.env` | Se regenera, pero con costo (ver 9.2). |
| Código | GitHub | Sí, ya está afuera de la VM. |

### 9.2 Qué cuesta perder el `.env`

No es catastrófico, pero tampoco gratis — por eso va en el backup:

| Variable | Si se regenera |
|---|---|
| `JWT_SECRET` / `JWT_PORTAL_SECRET` | Se cierran todas las sesiones, internas y del portal. Molesto, no grave. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | **Mueren todas las suscripciones push.** Cada usuario tiene que volver a activarlas, navegador por navegador. |
| `SMTP_*` | Hay que recuperar la credencial del proveedor de correo. |

Lo que **no** está en el `.env` son los tokens de los agentes de mantenimiento: viven
hasheados en `servidores.tokenHash`, así que los cubre el dump. Perder la base implica
**reinstalar el agente en cada VPS**, porque el token no se puede recuperar de un hash.

### 9.3 `backup.sh`

**`/opt/sistema-interno/backup.sh`**:

```bash
#!/bin/bash
# Backup diario: base + adjuntos + .env. Copia local (14 días) y copia OBLIGATORIA afuera.
# set -e + pipefail: si la copia externa falla, el script falla. Un backup que solo quedó
# en esta VM no cuenta como backup hecho.
set -euo pipefail

DIR=/opt/backups/sistema-interno
REMOTO=oci:sistema-interno-backups     # remote de rclone — ver 9.4
FECHA=$(date +%F)
mkdir -p "$DIR"

# Credenciales en ~/.my.cnf del usuario del cron ([mysqldump] user/password) — no en el comando.
mysqldump --single-transaction --routines --triggers \
          --default-character-set=utf8mb4 sistema_interno | gzip > "$DIR/db-$FECHA.sql.gz"
tar czf "$DIR/storage-$FECHA.tar.gz" -C /opt/sistema-interno/backend storage public/storage
cp /opt/sistema-interno/backend/.env "$DIR/env-$FECHA.txt"
chmod 600 "$DIR/env-$FECHA.txt"        # lleva secretos: no queda legible por otros

# Verificación mínima: un dump truncado abre igual pero no descomprime entero.
gzip -t "$DIR/db-$FECHA.sql.gz"
test "$(stat -c%s "$DIR/db-$FECHA.sql.gz")" -gt 10000 || { echo "dump sospechosamente chico"; exit 1; }

# ── Copia afuera de la VM. Si esto falla, el backup del día NO está hecho. ──
rclone copy "$DIR/db-$FECHA.sql.gz"      "$REMOTO/" --retries 3
rclone copy "$DIR/storage-$FECHA.tar.gz" "$REMOTO/" --retries 3
rclone copy "$DIR/env-$FECHA.txt"        "$REMOTO/" --retries 3

find "$DIR" -mtime +14 -delete                              # local: 14 días
rclone delete "$REMOTO/" --min-age 90d                      # afuera: 90 días
echo "✅ Backup $FECHA OK (local + $REMOTO)"
```

```bash
chmod +x /opt/sistema-interno/backup.sh
# MAILTO hace que cron mande el log si el script falla: sin eso, falla en silencio.
( crontab -l 2>/dev/null; echo 'MAILTO=soporte@positivemedia.com.ar'; \
  echo '0 4 * * * /opt/sistema-interno/backup.sh >> /var/log/sistema-backup.log 2>&1' ) | crontab -
```

### 9.4 Configurar el destino externo (rclone)

Una vez, en la VM. El bucket va en una **región o cuenta distinta** de la VM — si el
destino muere con el mismo incidente que el servidor, no sirvió de nada.

```bash
sudo apt install rclone
rclone config          # new remote → "oci" → Object Storage (o S3 compatible)
rclone mkdir oci:sistema-interno-backups
rclone ls   oci:sistema-interno-backups    # tiene que responder sin error
```

> Cualquier destino sirve (OCI Object Storage, S3, Backblaze B2, un NAS por SFTP). Lo que
> no sirve es otro disco de la misma VM ni un bucket de la misma cuenta que se da de baja.

### 9.5 Restaurar en un servidor nuevo

Lo que faltaba documentar. Pasos, después de completar las secciones 0 a 7:

```bash
# 1. Traer el backup del destino externo
rclone copy oci:sistema-interno-backups/db-<FECHA>.sql.gz      /tmp/
rclone copy oci:sistema-interno-backups/storage-<FECHA>.tar.gz /tmp/

# 2. Base vacía (la del paso 4) — NO correr initDb: el dump ya trae schema y datos
mysql -u root -p -e "DROP DATABASE IF EXISTS sistema_interno; \
  CREATE DATABASE sistema_interno CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
zcat /tmp/db-<FECHA>.sql.gz | mysql -u sistema -p sistema_interno

# 3. Adjuntos
tar xzf /tmp/storage-<FECHA>.tar.gz -C /opt/sistema-interno/backend
chown -R sistema:sistema /opt/sistema-interno/backend/storage \
                         /opt/sistema-interno/backend/public/storage

# 4. .env: restaurar el del backup. Si se perdió, generar secretos nuevos y asumir 9.2.
#    AUTO_MIGRATE=true al arrancar completa las migraciones que le falten al dump.
systemctl start sistema-interno
```

Después de levantar, dos cosas que el dump **no** resuelve solo:

1. **Reinstalar el agente en cada VPS** (sección del módulo mantenimiento): el token se
   guarda hasheado y hay que emitir uno nuevo por servidor.
2. **Avisar que hay que reactivar las notificaciones push** si el `.env` es nuevo.

### 9.6 Probar la restauración

> Un backup que nunca restauraste es una hipótesis, no un respaldo.

Una vez por trimestre, en cualquier máquina con MySQL (alcanza la de desarrollo):

```bash
rclone copy oci:sistema-interno-backups/db-<FECHA>.sql.gz /tmp/
mysql -e "DROP DATABASE IF EXISTS prueba_restore; CREATE DATABASE prueba_restore;"
zcat /tmp/db-<FECHA>.sql.gz | mysql prueba_restore
mysql prueba_restore -e "SELECT COUNT(*) FROM clientes; SELECT COUNT(*) FROM abonos; \
                         SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1;"
mysql -e "DROP DATABASE prueba_restore;"
```

Si los conteos son razonables y la última migración es la que corresponde al código
desplegado, el backup sirve.

## 10. Actualizaciones

**`/opt/sistema-interno/deploy.sh`**:

```bash
#!/bin/bash
# Actualiza a la última versión del repo: backend recompilado + frontend rebuildeado.
set -e
cd /opt/sistema-interno
git pull

cd backend
npm ci
npm run build
sudo systemctl restart sistema-interno   # las migraciones corren solas al boot (AUTO_MIGRATE)

cd ../frontend
npm ci
VITE_API_URL=https://sys.positivemedia.com.ar/api \
VITE_SOCKET_URL=https://sys.positivemedia.com.ar \
npm run build

echo "✅ Deploy OK — $(git rev-parse --short HEAD)"
```

Rollback: `git checkout <commit anterior>` + `./deploy.sh` (sin el `git pull`).

## Build móvil (Capacitor)

La SPA ya es instalable como **PWA**. Para el APK/AAB nativo Android (en una máquina
con Android Studio, no en el VPS):

```bash
cd frontend
VITE_API_URL=https://sys.positivemedia.com.ar/api \
VITE_SOCKET_URL=https://sys.positivemedia.com.ar npm run build
npx cap add android      # una sola vez (genera android/)
npx cap sync android
npx cap open android     # Android Studio → Build APK/AAB
```

`appId`: `ar.com.positivemedia.sistemainterno`.

## Notas

- El scheduler (avisos diarios + GC de archivos huérfanos) corre dentro del proceso del
  backend: no hace falta cron para la app.
- Rate limits, lockout de login, helmet y saneado de HTML vienen activos por defecto;
  `JWT_SECRET` es fail-fast en producción.
- En shapes chicos conviene swap: `sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile` (+ fstab).
- Endurecer SSH (opcional pero recomendado): `PasswordAuthentication no` + fail2ban.
- Docker sigue disponible como alternativa (`docker compose up -d --build`, ver
  [deployment.md](deployment.md)) pero NO es el camino elegido para este servidor.
