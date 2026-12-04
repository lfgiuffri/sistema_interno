# Deploy en AWS Lightsail — Sistema Interno (sin Docker)

> Runbook completo **de cero**: instancia nueva, Node + MySQL en la misma máquina, backend
> como servicio de **systemd**, frontend estático y **nginx** con HTTPS de Let's Encrypt.
> Sin contenedores.
>
> Es **Lightsail**, no EC2. La diferencia que más pesa está en los backups: una instancia de
> Lightsail **no puede llevar un rol IAM**, así que el acceso a S3 va con claves de un usuario
> IAM dedicado (§11.2). Lo demás que cambia es de consola: firewall propio, IP estática propia
> y snapshots automáticos incluidos.
>
> Reemplaza a [`deploy-vps-oracle.md`](deploy-vps-oracle.md), que quedó como histórico
> después de que Oracle diera de baja la VM el 25/11/2026.

## Arquitectura resultante

```
Internet ──► Firewall de Lightsail (22 / 80 / 443)
               │
             nginx (:80/:443, TLS de Let's Encrypt via certbot)
               ├── sys.positivemedia.com.ar
               │     ├── /            → dist/ del frontend (SPA + PWA)
               │     ├── /api/*       → 127.0.0.1:3010 (backend Node, systemd)
               │     └── /socket.io/* → 127.0.0.1:3010 (WebSockets)
               └── clientes.positivemedia.com.ar  → el MISMO dist/, raíz → /portal

MySQL 8 (local, 127.0.0.1) · adjuntos en backend/storage/ · backups diarios → S3
```

Un solo origen para la app (`/api`), así que no hay CORS entre subdominios y un
certificado por dominio alcanza.

---

## 0. Decisiones previas

### 0.1 Qué plan (bundle)

Lightsail vende **planes cerrados**: vCPU, RAM, disco y transferencia vienen juntos.

| | Mínimo | **Recomendado** |
|---|---|---|
| Plan (uso general) | 2 GB RAM / 2 vCPU / 60 GB SSD | **4 GB RAM / 2 vCPU / 80 GB SSD** |
| Blueprint | **OS Only → Ubuntu 24.04 LTS** | igual |

Los planes son **x86**: Lightsail no ofrece bundles ARM/Graviton, así que no hay nada que
decidir ahí. (Verificá el precio del día en la consola — AWS movió la grilla de planes
varias veces en 2025–2026.)

⚠️ **Con 2 GB el build del frontend es lo primero que se queda sin memoria** (`vue-tsc` +
vite, con MySQL ya ocupando su parte). Por eso el paso 4 crea **swap obligatoriamente**, y
el paso 7 tiene dos salidas si aun así muere con `Killed` o `JavaScript heap out of memory`.
Si podés gastar la diferencia, el plan de 4 GB evita todo ese capítulo.

### 0.2 Por qué MySQL en la misma máquina y no una base administrada

Lightsail vende **bases administradas** (MySQL/PostgreSQL) con backups automáticos y
restauración a un punto en el tiempo — justo lo que faltó el 25/11. Pero cuesta aparte, y el
esquema de backups a S3 del paso 11 cubre el mismo riesgo por centavos.

**Queda local.** Si algún día el dato vale más que esa diferencia, mudarla es cambiar cuatro
variables del `.env` (`DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME`) y restaurar el dump allá:
la app no sabe dónde vive la base.

### 0.3 Qué motor de base

**MySQL 8**, que es lo que corría el servidor viejo — y por eso el `.env` va con
`DBDRIVER=mysql`. El dump del paquete de restauración salió de MariaDB pero es portable
(todo `utf8mb4_general_ci`, sin tipos ni sintaxis exclusivos), así que carga en cualquiera
de los dos.

> ⚠️ Si elegís MariaDB, el `.env` va con `DBDRIVER=mariadb`. Cruzarlos da un error que
> **no aparece al arrancar sino días después** — está explicado en Diagnóstico.

---

## 1. Crear la instancia

Consola de **Lightsail → Instances → Create instance**:

| Campo | Valor |
|---|---|
| Región | La que elijas (anotala: el bucket del paso 11 va en **otra**) |
| Platform | Linux/Unix |
| Blueprint | **OS Only → Ubuntu 24.04 LTS** |
| Plan | 4 GB / 2 vCPU / 80 GB (o 2 GB si vas al mínimo — ver §0.1) |
| Name | `sistema-interno` |
| SSH key | La default de la región, o subí la tuya. **Descargá el `.pem`** |

> ⚠️ La instancia **no aparece en la consola de EC2**. Lightsail es un servicio aparte con su
> propia consola, su propio firewall y su propia IP estática. Todo lo que diga "EC2 →" en un
> tutorial no aplica acá.

**Apenas creada**, activá los snapshots automáticos: *la instancia → Snapshots → Automatic
snapshots → Enable*, con el horario en la madrugada.

> Activarlos es gratis (se paga solo el almacenamiento) y guarda **7 diarios**, reemplazando
> el más viejo. No reemplaza al backup del paso 11 —un snapshot es la máquina entera, no un
> dump que puedas abrir y revisar— pero convierte "rehacer el servidor" en un rato. Es la red
> que no hubo la vez pasada y cuesta dos clicks.

## 2. Firewall

*La instancia → **Networking** → IPv4 Firewall*. Tienen que quedar estas tres reglas:

| Aplicación | Protocolo | Puerto | Restringido a |
|---|---|---|---|
| SSH | TCP | 22 | **Tu IP** |
| HTTP | TCP | 80 | Cualquiera | 
| HTTPS | TCP | 443 | Cualquiera |

El 80 y el 443 van abiertos (el 80 lo necesita el desafío de certbot y para redirigir). El
**22 se restringe a tu IP** con *Restrict to IP address*: Lightsail lo deja abierto al mundo
por default.

**No abrir 3010 ni 3306.** El backend escucha en localhost detrás de nginx y MySQL no se
expone. Los agentes de los VPS de mantenimiento **entran por 443**; no hay que abrirles nada.

> La imagen de Ubuntu de Lightsail **no trae iptables restrictivo** (a diferencia de la de
> Oracle): el firewall de la consola es todo el filtro y no hay que tocar nada adentro de la
> VM. No habilites `ufw` sin abrir antes el 22 — es la forma más común de quedarse afuera.

## 3. IP estática + DNS

⚠️ **Sin IP estática, parar la instancia le suelta la IP pública** y al arrancarla vuelve con
otra: el DNS queda apuntando a la nada y certbot no puede renovar.

```
Lightsail → Networking → Create static IP → attach a la instancia
```

Es gratis mientras esté asociada a una instancia (hay 5 por cuenta). Después, dos registros
**A** apuntando a esa IP:

| Nombre | Tipo | Valor |
|---|---|---|
| `sys.positivemedia.com.ar` | A | La IP estática |
| `clientes.positivemedia.com.ar` | A | La IP estática |

Verificá que resuelvan **antes** del paso 8: sin DNS propagado, certbot falla el desafío
HTTP-01 y deja el vhost a medio convertir.

```bash
dig +short sys.positivemedia.com.ar
dig +short clientes.positivemedia.com.ar
```

## 4. Sistema base

```bash
ssh -i <tu-clave>.pem ubuntu@<IP estática>
```

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl nginx certbot python3-certbot-nginx

# ── Zona horaria: NO es cosmético ──
# La app guarda DATETIME sin zona y el vencimiento de abonos y tareas se compara contra
# CURDATE() del server. Con la VM en UTC, entre las 21 y las 24 hora argentina el servidor
# ya está en el día siguiente y un abono vence un día antes de lo que dice la pantalla.
sudo timedatectl set-timezone America/Argentina/Buenos_Aires
timedatectl                      # confirmar: Time zone: America/Argentina/Buenos_Aires -03

# ── Swap: obligatorio en 2 GB ──
# MySQL + Node + el build del frontend no entran juntos en 2 GB. Sin swap el OOM killer
# mata el proceso más grande, que suele ser justo el que estás esperando.
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h                          # confirmar los 2 GB de swap

# ── Node 22 LTS ──
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v                          # v22.x
```

## 5. MySQL 8

```bash
sudo apt install -y mysql-server
sudo mysql_secure_installation
mysql --version                  # 8.0.x
```

Qué contestar en `mysql_secure_installation`, que no es obvio:

| Pregunta | Respuesta | Por qué |
|---|---|---|
| *Setup VALIDATE PASSWORD component?* | `y` → política **`1` (MEDIUM)** | Obliga a ≥8 caracteres con número, mayúscula, minúscula y símbolo. Ojo: ese prompt espera **`0`, `1` o `2`**, no una contraseña. |
| *Remove anonymous users?* | `y` | |
| *Disallow root login remotely?* | `y` | |
| *Remove test database?* | `y` | |
| *Reload privilege tables?* | `y` | |

⚠️ **No pide contraseña de root y está bien**: en Ubuntu el root de MySQL usa `auth_socket`, o
sea que te autentica ser root en la máquina. Se entra con **`sudo mysql`**, sin contraseña, y
no hay ninguna credencial de root que guardar. El script lo dice al pasar
(*"Skipping password set for root as authentication with auth_socket is used by default"*).

⚠️ Con VALIDATE PASSWORD en MEDIUM, un `CREATE USER` con contraseña floja falla con
`ERROR 1819 (HY000): Your password does not satisfy the current policy requirements`. Para
aflojarla: `SET GLOBAL validate_password.policy = LOW;`

⚠️ **El usuario va creado para `127.0.0.1` y para `localhost`.** Para MySQL son hosts
DISTINTOS: `localhost` matchea el socket unix y el driver de Node **siempre conecta por TCP
a 127.0.0.1**. Si existe solo uno, el arranque falla con
`Host '127.0.0.1' is not allowed to connect to this MySQL server`.

```sql
-- sudo mysql
CREATE DATABASE IF NOT EXISTS sistema_interno
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'sistema'@'127.0.0.1' IDENTIFIED BY '<password fuerte>';
CREATE USER IF NOT EXISTS 'sistema'@'localhost' IDENTIFIED BY '<password fuerte>';
GRANT ALL PRIVILEGES ON sistema_interno.* TO 'sistema'@'127.0.0.1';
GRANT ALL PRIVILEGES ON sistema_interno.* TO 'sistema'@'localhost';
FLUSH PRIVILEGES;

-- Verificación: tienen que aparecer las dos filas.
SELECT user, host FROM mysql.user WHERE user = 'sistema';
```

Nunca `'sistema'@'%'`: abriría el usuario a cualquier origen. El 3306 igual no está expuesto,
pero el grant es la última línea de defensa.

```bash
# Control: tiene que conectar por TCP, que es como lo hace el backend.
mysql -u sistema -p -h 127.0.0.1 sistema_interno -e "SELECT 1;"
```

> Esta contraseña se usa en DOS lugares: `DB_PASS` del `.env` (paso 6) y el `~/.my.cnf` del
> backup (paso 11.3). Al elegirla evitá `$`, `#`, comillas y `\`: el `#` abre un comentario
> en el `.env` y el `$` puede interpolarse en los scripts.

## 6. Backend

```bash
git clone <URL del repo> ~/sistema-interno
cd ~/sistema-interno/backend
npm ci                           # incluye devDependencies: Babel compila el build
```

> ⚠️ **Cloná el repo COMPLETO, no solo `backend/`.** La app reparte el cliente MCP desde
> `/api/mcp/*` y para eso necesita la carpeta `mcp/` del repositorio (ver `docs/mcp.md`). Si
> falta, esas rutas responden 503 explicándolo; el resto del sistema anda igual. También hace
> falta `tar` de GNU, que viene de fábrica en Ubuntu.


Todo vive en el home del usuario `ubuntu` (`/home/ubuntu/sistema-interno`), que es el mismo
usuario que corre el servicio: no hace falta `sudo` para clonar, ni `chown` después, ni andar
peleando permisos en cada deploy.

> ⚠️ **Eso tiene UNA contrapartida y hay que resolverla ahora, no cuando nginx tire 403.**
> En Ubuntu el home se crea con permisos `750`: el dueño entra, el resto **no**. Pero nginx
> corre como `www-data` y necesita atravesar `/home/ubuntu` para llegar al `dist/`. Sin eso,
> toda la app da **403** y el `error.log` dice `Permission denied`.
>
> ```bash
> ls -ld /home/ubuntu          # si dice drwxr-x--- hay que abrirlo
> sudo chmod o+x /home/ubuntu  # solo ATRAVESAR, no listar: www-data no puede hacer ls acá
> ```
>
> El bit `x` sin `r` deja pasar por el directorio pero no leer su contenido, así que no se
> expone el home: lo que se sirve es lo que nginx tiene configurado explícitamente, y nada más.
> El paso 8.3 completa los permisos del `dist/`.

> 📁 **La ruta aparece en CUATRO lugares.** Si instalás en otra, cambiala en el `root` de
> nginx, el `WorkingDirectory`/`ExecStart` del servicio systemd, `backup.sh` y `deploy.sh`, o
> el deploy queda a medias. Para verificar:
> `grep -rn "sistema-interno" /etc/nginx/sites-available/ /etc/systemd/system/sistema-interno.service`

**`/home/ubuntu/sistema-interno/backend/.env`**:

```env
NODE_ENV=production
PORT=3010

# Base de datos (DBDRIVER=mysql porque el server es MySQL 8, no MariaDB)
DBDRIVER=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=sistema_interno
DB_USER=sistema
DB_PASS=<password del paso 5>

# Redis: opcional. Sin Redis el scheduler usa un intervalo interno y el cache cae a
# memoria; todo funciona igual. En una instancia de 2 GB, mejor sin.
# REDIS_HOST=127.0.0.1
# REDIS_PORT=6379

# Seguridad (OBLIGATORIO: el backend no arranca sin estos dos en producción)
JWT_SECRET=<openssl rand -hex 48>
# El del portal DEBE ser distinto del interno: es la segunda superficie de autenticación
# y compartir el secreto dejaría que un token de cliente valga adentro del sistema.
JWT_PORTAL_SECRET=<openssl rand -hex 48>

# Admin inicial (solo se usa si la base arranca vacía — con el dump restaurado no hace falta)
ADMINUSER=admin
ADMINPASS=<contraseña inicial fuerte>
ADMIN_EMAIL=santiago@positivemedia.com.ar
APP_NAME=Sistema Interno

# URLs públicas
CORS_ORIGIN=https://sys.positivemedia.com.ar,https://clientes.positivemedia.com.ar
PUBLIC_API_URL=https://sys.positivemedia.com.ar/api
FRONTEND_URL=https://sys.positivemedia.com.ar
AUTO_MIGRATE=true

# Correo (sin SMTP los mails se loguean por consola: el portal no avisa nada a los clientes)
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
MAIL_FROM=

# Web Push. Generar UNA vez con `npx web-push generate-vapid-keys` y guardarlas:
# cambiarlas mata todas las suscripciones y cada uno tiene que reactivarlas.
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:soporte@positivemedia.com.ar

# Observabilidad opcional (GlitchTip/Sentry) — vacío = no-op
SENTRY_DSN=
```

El listado completo está en `backend/.env.example`. **Este archivo entero va al backup**
(paso 11): no se reconstruye de memoria.

> ⚠️ **AWS bloquea el puerto 25 saliente** en instancias nuevas. No afecta a `SMTP_PORT=587`
> contra un proveedor externo, que es lo normal. Si alguna vez hace falta el 25, hay que
> pedirle a AWS que lo destrabe.

```bash
npm run build
```

**No corras `initDb` todavía**: el paso 9 restaura el dump, que ya trae schema y datos.

### Servicio systemd

**`/etc/systemd/system/sistema-interno.service`**:

```ini
[Unit]
Description=Sistema Interno - Positive Media (backend)
After=network.target mysql.service
Wants=mysql.service

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/home/ubuntu/sistema-interno/backend
ExecStart=/usr/bin/env node --import ./instrument.mjs build/index.js
Restart=always
RestartSec=5
# El .env lo lee la app desde el WorkingDirectory (dotenv).
# ⚠️ NO agregar ProtectHome=true acá: la app vive en /home/ubuntu y el servicio
# dejaría de ver su propio código. (El agente de mantenimiento SÍ lo lleva, pero
# porque corre desde /usr/local/bin — son dos casos distintos.)

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable sistema-interno     # sin --now: arranca después de restaurar
```

## 7. Frontend

Las variables `VITE_*` se hornean en **build time**, así que un cambio exige recompilar.

⚠️ **`frontend/.env.production` está en `.gitignore`: al clonar el repo NO existe.** Hay que
crearlo, y es el primer paso del build, no un detalle:

```bash
cd /home/ubuntu/sistema-interno/frontend
npm ci

cat > .env.production <<'EOF'
VITE_API_URL=https://sys.positivemedia.com.ar/api
VITE_SOCKET_URL=https://sys.positivemedia.com.ar
VITE_PORTAL_HOST=clientes.positivemedia.com.ar
EOF

npm run build                    # genera dist/ (SPA + service worker de la PWA)
```

> ⚠️ **Sin ese archivo el build NO falla: sale "bien" y queda roto.** El código tiene
> fallback de desarrollo (`import.meta.env.VITE_API_URL || 'http://localhost:3010/api'`), así
> que la app compila contra `localhost:3010` y recién lo descubrís en el navegador, con
> `net::ERR_CONNECTION_REFUSED` **y un preflight** en cada llamada — el preflight es la pista:
> aparece porque `localhost:3010` es cross-origin respecto del dominio, cuando la configuración
> correcta es mismo origen y no genera ninguno.
>
> Va en un ARCHIVO y no como variables en la línea de comandos para que cualquier
> `npm run build` futuro —a mano, desde `deploy.sh`, de quien sea— tome lo correcto sin que
> nadie tenga que acordarse.

Control de que quedó horneado lo que corresponde:

```bash
grep -o "https\?://[a-zA-Z0-9.:/-]*" dist/assets/index-*.js | sort -u | head
# tiene que salir https://sys.positivemedia.com.ar/api — y NINGÚN localhost:3010
```

> Después de recompilar, verificá en una ventana de **incógnito**: el service worker de la PWA
> tiene cacheado el bundle viejo y, aunque con `autoUpdate` se reemplaza solo, puede tardar una
> recarga y hace creer que el arreglo no funcionó.

**Si el build muere por memoria** (`Killed`, `JavaScript heap out of memory`), dos salidas:

```bash
# A) Limitar el heap de Node y dejar que la swap haga el resto (lento pero funciona)
NODE_OPTIONS=--max-old-space-size=1536 npm run build

# B) Compilar en tu máquina y subir solo el resultado (más rápido y no toca el server)
#    — desde tu PC, en frontend/:
rsync -avz --delete dist/ ubuntu@<IP estática>:/home/ubuntu/sistema-interno/frontend/dist/
```

## 8. nginx + certbot

### 8.1 Vhost de la app

**`/etc/nginx/sites-available/sistema-interno`**:

```nginx
server {
    listen 80;
    server_name sys.positivemedia.com.ar;

    # ── Frontend: SPA estática + PWA ──
    root /home/ubuntu/sistema-interno/frontend/dist;
    index index.html;

    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;
    gzip_min_length 1024;

    # SPA: cualquier ruta desconocida cae al index (lo resuelve el router de Vue).
    location / {
        try_files $uri $uri/ /index.html;
    }

    # El service worker y el index NUNCA se cachean, o la PWA no se actualiza nunca.
    location = /sw.js      { add_header Cache-Control "no-cache"; }
    location = /index.html { add_header Cache-Control "no-cache"; }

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

        # Adjuntos de hasta 15 MB: el default de 1 MB rompería los uploads.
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

### 8.2 Vhost del portal de clientes

Sirve el **mismo `dist/`**: el portal son las rutas `/portal/*` de la misma SPA, así que no
tiene deploy propio — cada `npm run build` actualiza los dos. Lo único que cambia es el vhost.

**`/etc/nginx/sites-available/portal-clientes`**:

```nginx
server {
    listen 80;
    server_name clientes.positivemedia.com.ar;

    root /home/ubuntu/sistema-interno/frontend/dist;
    index index.html;

    # Los 302 salen RELATIVOS (Location: /portal). Sin esto nginx arma la URL con el
    # esquema y el puerto que tiene configurados, y puede mandar a http:// justo después
    # de que certbot pase el bloque a 443.
    absolute_redirect off;

    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;

    # La raíz de ESTE host va al portal. Cubre la PRIMERA visita, cuando todavía no hay
    # service worker; de ahí en adelante lo resuelve el router con VITE_PORTAL_HOST.
    location = / { return 302 /portal; }

    location / {
        try_files $uri $uri/ /index.html;
    }

    location = /sw.js      { add_header Cache-Control "no-cache"; }
    location = /index.html { add_header Cache-Control "no-cache"; }
    location /assets/      { add_header Cache-Control "public, max-age=31536000, immutable"; }

    # Acá NO se proxea /api ni /socket.io — a propósito, ver abajo.
}
```

Tres decisiones que conviene no "corregir" por parecer omisiones:

- **No proxea `/api`.** El frontend llama a una URL **absoluta** (`VITE_API_URL`, horneada en
  el build) porque ese mismo build es el de la APK, donde una ruta relativa no tiene origen
  contra el cual resolverse. Proxearlo acá sería config muerta. A cambio este origen es
  **cross-origin**: `CORS_ORIGIN` del backend tiene que aceptarlo (ya está en el `.env` del
  paso 6).
- **No proxea `/socket.io`.** El portal no usa sockets a propósito: la room `app` recibe los
  broadcasts de todos los clientes de la empresa. El backend ya rechaza el token de portal en
  el handshake; no exponer la ruta es la segunda cerradura.
- **`absolute_redirect off`**, por lo explicado en el comentario.

> ⚠️ **nginx solo no alcanza: hace falta también `VITE_PORTAL_HOST`** (paso 7). El
> `location = /` manda la raíz a `/portal`, pero el **service worker** de la PWA atiende las
> navegaciones con el `index.html` precacheado, así que de la segunda visita en adelante la
> petición **no llega a nginx** y su 302 no corre nunca: el router arranca en `/`, resuelve
> `/` → `/panel` y el cliente termina en el login del sistema interno. El síntoma
> desconcierta porque `curl` muestra el 302 correcto — curl no ejecuta service workers.
>
> Para verificar en el momento, una ventana de incógnito no tiene service worker.

### 8.3 Activar y emitir los certificados

```bash
sudo ln -s /etc/nginx/sites-available/sistema-interno /etc/nginx/sites-enabled/
sudo ln -s /etc/nginx/sites-available/portal-clientes /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

# HTTPS: certbot reescribe cada bloque a 443, agrega el redirect desde el 80 y renueva solo.
sudo certbot --nginx -d sys.positivemedia.com.ar
sudo certbot --nginx -d clientes.positivemedia.com.ar
sudo systemctl status certbot.timer     # la renovación automática queda activa
```

Los vhosts se escriben primero en **HTTP plano** a propósito: poner a mano las líneas
`ssl_certificate` apuntando a un certificado que todavía no existe hace que nginx no levante.

nginx corre como `www-data` y necesita **`x` en todo el camino** hasta el `dist/` y **`r`**
en los archivos:

```bash
sudo chmod o+x /home/ubuntu                      # el del paso 6, por si quedó pendiente
sudo chmod o+X /home/ubuntu/sistema-interno /home/ubuntu/sistema-interno/frontend
sudo chmod -R o+rX /home/ubuntu/sistema-interno/frontend/dist
```

(`o+X` en mayúscula agrega el `x` solo a los directorios, no a los archivos sueltos.)

## 9. Restaurar los datos

Desde tu PC, subí el paquete de restauración:

```bash
scp -i <tu-clave>.pem \
    /home/leonel/Documentos/positivemedia/restauracion-produccion-20261125/db.sql.gz \
    /home/leonel/Documentos/positivemedia/restauracion-produccion-20261125/storage.tar.gz \
    ubuntu@<IP estática>:/tmp/
```

En el servidor:

```bash
# Base (la del paso 5, vacía). NO correr initDb: el dump trae schema y datos.
zcat /tmp/db.sql.gz | mysql -u sistema -p sistema_interno

# Adjuntos (sin sudo: extrae el mismo usuario que corre el servicio, así que
# los archivos quedan con el dueño correcto solos)
tar xzf /tmp/storage.tar.gz -C /home/ubuntu/sistema-interno/backend
ls -l /home/ubuntu/sistema-interno/backend/storage/documentacion | head -3

# Arrancar: AUTO_MIGRATE completa al boot las migraciones que al dump le falten
sudo systemctl start sistema-interno
journalctl -u sistema-interno -f          # "🚀 Sistema Interno corriendo en puerto 3010"
```

```bash
# Control rápido de que entraron los datos
mysql -u sistema -p sistema_interno -e "
  SELECT (SELECT COUNT(*) FROM clientes) clientes,
         (SELECT COUNT(*) FROM abonos) abonos,
         (SELECT COUNT(*) FROM listas) listas,
         (SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1) ultima_migracion;"
```

Tienen que dar **56 / 76 / 62** y la última migración `0019-incidencia-en-revision.js` o
posterior. El detalle de qué trae el dump está en el `LEEME.md` del paquete.

> Si en cambio arrancás con la base **vacía** (sin restaurar), ahí sí:
> `node build/exec/initDb.js` crea schema, siembra el rol Administrador y el usuario de
> `ADMINUSER`/`ADMINPASS`.

## 10. Verificación

```bash
curl https://sys.positivemedia.com.ar/api          # → { "success": true, ... }
curl https://sys.positivemedia.com.ar/api/health   # → { "ok": true, "baseMs": 2, ... }
```

- **App**: `https://sys.positivemedia.com.ar` → login con tu usuario del dump.
- **Portal**: `https://clientes.positivemedia.com.ar` → tiene que **redirigir a `/portal`** y
  mostrar el login de clientes. Si aparece el login interno, falta el `location = /` o el
  `VITE_PORTAL_HOST` del build. Probá también una ruta interna a mano (`/abonos`): debe
  rebotar al portal.
- **Docs API**: `https://sys.positivemedia.com.ar/api/docs`.
- **PWA**: desde el navegador, "Instalar app".
- **Realtime**: la campana de notificaciones conecta (consola sin errores de socket).

## 11. Backups a S3

Lo que faltó la vez pasada.

⚠️ **Acá Lightsail obliga a un diseño distinto al de EC2.** Una instancia de Lightsail **no
admite un rol IAM** (los *instance profiles* son de EC2), así que no hay forma de que escriba
en S3 sin credenciales. Las dos opciones reales:

| | Bucket de **Lightsail** (adjuntando la instancia) | **S3** con usuario IAM *(lo que usa este runbook)* |
|---|---|---|
| Credenciales en disco | No | Sí, una clave de acceso |
| Región | **Obligatoriamente la misma** que la instancia | Cualquiera → se usa **otra** |
| Permiso que recibe la instancia | **Acceso total** al bucket: puede borrar los backups | Solo escribir: no puede borrarlos **ni leerlos** |

Se elige **S3**. La clave en disco parece el punto débil, pero una clave que *solo puede
escribir* en un bucket privado no sirve para casi nada si se filtra, mientras que el acceso
total del bucket de Lightsail deja que quien entre al servidor borre los backups — que es
exactamente el escenario en el que más se los necesita. De paso, S3 permite poner el bucket
en otra región.

### 11.1 El bucket

Consola → **S3 → Create bucket**:

| Opción | Valor | Por qué |
|---|---|---|
| Nombre | `positivemedia-sistema-interno-backups` | Global y único |
| Región | **Distinta de la de la instancia** (ej. `us-east-1` si la VM está en `sa-east-1`) | Que un incidente regional no se lleve las dos cosas |
| Block all public access | **ON** | Hay secretos adentro (`.env`) |
| Bucket Versioning | **Enable** | Un objeto pisado se puede recuperar |

Después, **Management → Lifecycle rule** (`retencion`, aplica a todo el bucket):

- Expirar versiones **actuales** a los **365 días**.
- Borrar versiones **no actuales** a los **90 días**.

El lifecycle es el que hace la limpieza, no el script. Eso es a propósito — ver 11.2.

### 11.2 El usuario IAM (solo escritura)

**IAM → Users → Create user**, nombre `sistema-interno-backup`, **sin** acceso a la consola.
Política inline:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:ListBucket"],
      "Resource": [
        "arn:aws:s3:::positivemedia-sistema-interno-backups",
        "arn:aws:s3:::positivemedia-sistema-interno-backups/*"
      ]
    }
  ]
}
```

> **Lo que NO está es tan importante como lo que está.**
>
> - Sin **`s3:DeleteObject`**: si alguien entra al servidor puede romper la base, pero **no
>   puede borrar los backups**. Por eso la retención la hace el lifecycle del bucket y no un
>   `rm` del script.
> - Sin **`s3:GetObject`**: los backups incluyen el `.env` con TODOS los secretos (JWT, VAPID,
>   SMTP, la contraseña de MySQL). Si el servidor pudiera leer el bucket, una clave filtrada
>   serviría para bajárselos. **Restaurar se hace desde tu máquina**, con tus credenciales de
>   administrador, no desde la instancia.
>
> El resultado es una clave que solo puede empujar archivos a un bucket privado: el peor caso
> si se filtra es que alguien te suba basura ahí.

Creá una **access key** para ese usuario (*Security credentials → Create access key → Other*)
y configurala en la instancia:

```bash
sudo snap install aws-cli --classic
aws configure                     # Access Key, Secret, región del BUCKET, output: json
chmod 600 ~/.aws/credentials

# Control: tiene que poder listar y subir, y FALLAR al bajar.
aws s3 ls s3://positivemedia-sistema-interno-backups/
echo hola > /tmp/prueba.txt && aws s3 cp /tmp/prueba.txt s3://positivemedia-sistema-interno-backups/
aws s3 cp s3://positivemedia-sistema-interno-backups/prueba.txt /tmp/x   # debe dar AccessDenied
```

Ese `AccessDenied` del último comando **es el resultado correcto**: confirma que la clave del
servidor no puede leer los backups.

### 11.3 `backup.sh`

**`/home/ubuntu/sistema-interno/backup.sh`**:

```bash
#!/bin/bash
# Backup diario: base + adjuntos + .env → local (14 días) y S3 (OBLIGATORIO).
# set -euo pipefail: si la subida a S3 falla, el script falla. Un backup que quedó solo
# en esta instancia no cuenta como backup hecho — es exactamente lo que pasó el 25/11/2026.
set -euo pipefail

DIR=/home/ubuntu/backups/sistema-interno
BUCKET=s3://positivemedia-sistema-interno-backups
FECHA=$(date +%F)
mkdir -p "$DIR"

# Credenciales en ~/.my.cnf del usuario del cron ([mysqldump] user/password), no en el comando.
mysqldump --single-transaction --routines --triggers \
          --default-character-set=utf8mb4 sistema_interno | gzip > "$DIR/db-$FECHA.sql.gz"
tar czf "$DIR/storage-$FECHA.tar.gz" -C /home/ubuntu/sistema-interno/backend storage public/storage
cp /home/ubuntu/sistema-interno/backend/.env "$DIR/env-$FECHA.txt"
chmod 600 "$DIR/env-$FECHA.txt"          # lleva secretos

# Verificación mínima: un dump truncado abre igual pero no descomprime entero.
gzip -t "$DIR/db-$FECHA.sql.gz"
test "$(stat -c%s "$DIR/db-$FECHA.sql.gz")" -gt 10000 || { echo "dump sospechosamente chico"; exit 1; }

# ── A S3. Si esto falla, el backup del día NO está hecho y el script sale con error. ──
aws s3 cp "$DIR/db-$FECHA.sql.gz"      "$BUCKET/" --only-show-errors
aws s3 cp "$DIR/storage-$FECHA.tar.gz" "$BUCKET/" --only-show-errors
aws s3 cp "$DIR/env-$FECHA.txt"        "$BUCKET/" --only-show-errors

find "$DIR" -mtime +14 -delete           # local 14 días; en S3 limpia el lifecycle
echo "✅ Backup $FECHA OK (local + $BUCKET)"
```

```bash
chmod +x /home/ubuntu/sistema-interno/backup.sh
mkdir -p /home/ubuntu/backups

# Credenciales del dump, fuera del comando
cat > ~/.my.cnf <<'EOF'
[mysqldump]
user=sistema
password=<password del paso 5>
EOF
chmod 600 ~/.my.cnf

/home/ubuntu/sistema-interno/backup.sh           # correrlo A MANO una vez antes de confiar en el cron

# El cron corre como `ubuntu`, que NO puede escribir en /var/log: el log va al home.
# MAILTO hace que cron mande la salida si el script falla. Sin eso, falla en silencio.
( crontab -l 2>/dev/null; echo 'MAILTO=soporte@positivemedia.com.ar'; \
  echo '0 4 * * * /home/ubuntu/sistema-interno/backup.sh >> /home/ubuntu/backups/backup.log 2>&1' ) | crontab -
```

### 11.4 Snapshots (segunda capa)

Ya quedaron activados en el paso 1. Los backups de arriba cubren **los datos**; el snapshot
cubre **la máquina entera** —sistema, nginx, systemd, certificados— y es lo que convierte
"rehacer el servidor" en un rato en vez de un día.

Las dos capas no se reemplazan: del snapshot no podés sacar la base de anteayer para mirar
una fila, y del dump no sale un servidor andando.

```bash
# Verificar que estén corriendo (o activarlos si te los salteaste)
Lightsail → la instancia → Snapshots → Automatic snapshots
```

⚠️ Guarda **7 diarios** y pisa el más viejo. Si alguna vez querés conservar uno —antes de una
migración grande, por ejemplo— copialo a **snapshot manual**, que no caduca.

⚠️ Restaurar un snapshot crea una **instancia nueva**: hay que **reasignarle la IP estática** y
revisar el DNS. No se restaura "sobre" la instancia existente.

### 11.5 Probar la restauración

> Un backup que nunca restauraste es una hipótesis, no un respaldo.

Una vez por trimestre, **desde tu máquina** (con tus credenciales de administrador: la clave
del servidor no puede bajar nada, por 11.2):

```bash
aws s3 cp s3://positivemedia-sistema-interno-backups/db-<FECHA>.sql.gz /tmp/
mysql -e "DROP DATABASE IF EXISTS prueba_restore; CREATE DATABASE prueba_restore;"
zcat /tmp/db-<FECHA>.sql.gz | mysql prueba_restore
mysql prueba_restore -e "SELECT COUNT(*) FROM clientes; SELECT COUNT(*) FROM abonos;
                         SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1;"
mysql -e "DROP DATABASE prueba_restore;"
```

Si los conteos son razonables y la última migración es la del código desplegado, sirve.

## 12. Watchdog externo

El módulo de Mantenimiento vigila los servidores y los sitios **desde adentro** de esta app.
Falta lo obvio: **quién vigila a esta app**. Si la instancia se cae, se cae el monitoreo con
ella y nadie avisa.

Para eso está el endpoint público de salud, que responde **200** solo si el backend y su base
están vivos, y **503** si la base no responde:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://sys.positivemedia.com.ar/api/health
```

**Un servicio de uptime ajeno** (UptimeRobot, BetterStack; plan gratis): monitor HTTP cada 5
minutos contra `/api/health`, alerta por mail o Telegram cuando el status no sea 200. Es
infraestructura de un tercero: sigue avisando aunque se caiga todo lo nuestro.

⚠️ **El chequeo apunta a `/api/health`, nunca a la raíz del dominio**: nginx sirve el frontend
aunque el backend esté muerto, así que la raíz daría 200 con el sistema caído.

## 13. Actualizaciones

**`/home/ubuntu/sistema-interno/deploy.sh`**:

```bash
#!/bin/bash
# Actualiza a la última versión del repo: backend recompilado + frontend rebuildeado.
set -euo pipefail
cd /home/ubuntu/sistema-interno
git pull

cd backend
npm ci
npm run build
sudo systemctl restart sistema-interno   # las migraciones corren solas al boot (AUTO_MIGRATE)

cd ../frontend
npm ci
# Las VITE_* salen de frontend/.env.production (paso 7), que NO está en el repo.
test -f .env.production || { echo "FALTA frontend/.env.production: el build saldría apuntando a localhost"; exit 1; }
npm run build

echo "✅ Deploy OK — $(git rev-parse --short HEAD)"
```

Rollback: `git checkout <commit anterior>` + `./deploy.sh` (sin el `git pull`).

## 14. Después de levantar: lo que el dump no resuelve

1. **Reinstalar el agente en cada VPS de mantenimiento.** El token vive **hasheado** en
   `servidores.tokenHash` y no se puede recuperar: hay que emitir uno nuevo por servidor y
   correr el instalador allá. Ver [`modules/mantenimiento.md`](modules/mantenimiento.md).
2. **Avisar que hay que reactivar las notificaciones push.** Las claves VAPID son nuevas, así
   que todas las suscripciones viejas están muertas. Se reactiva por navegador desde
   Configuración.
3. **Ajustar la cotización del dólar**: el dump trae el último valor cargado en desarrollo.
4. **Cargar de nuevo los servidores y los sitios web** monitoreados: no estaban en la copia
   local (ver el `LEEME.md` del paquete de restauración).
5. **Cambiar la contraseña** de los usuarios si alguno quedó con una provisoria.

---

## Diagnóstico

### Si el backend no arranca

`journalctl -u sistema-interno -n 50`

| Síntoma | Causa y arreglo |
|---|---|
| `no: 1130 ... Host '127.0.0.1' is not allowed to connect` | El usuario MySQL existe solo para otro host. Crear el grant para `127.0.0.1` (paso 5). Diagnóstico: `sudo mysql -e "SELECT user,host FROM mysql.user WHERE user='sistema'"`. |
| `no: 1045 ... Access denied for user 'sistema'@'127.0.0.1'` | El host está permitido pero la contraseña no coincide: `ALTER USER 'sistema'@'127.0.0.1' IDENTIFIED BY '<password>'` y revisar `DB_PASS`. |
| `no: 1049 ... Unknown database` | Falta crear la base (paso 5) o `DB_NAME` no coincide. |
| `ECONNREFUSED 127.0.0.1:3306` | MySQL no corre (`systemctl status mysql`) o escucha en otra interfaz (`bind-address` en `/etc/mysql/mysql.conf.d/mysqld.cnf` debe incluir `127.0.0.1`). |
| `no: 45044 ... RSA public key is not available client side` | El `.env` quedó con `DBDRIVER=mariadb` pero el server es **MySQL 8**, que autentica con `caching_sha2_password`: el conector de MariaDB no pide la clave RSA y aborta. ⚠️ **No falla al arrancar** — mientras MySQL tenga al usuario en cache anda por el camino rápido y explota más tarde (al reiniciar MySQL, con `FLUSH PRIVILEGES` o al cambiar la contraseña), así que parece un problema nuevo. Arreglo: `DBDRIVER=mysql` + restart. El backend avisa el cruce al boot con `⚠️ [DB] DBDRIVER=...`. |
| `JWT_SECRET` / `JWT_PORTAL_SECRET` | En producción el backend **no arranca** sin los dos, y tienen que ser distintos entre sí. |

Después de tocar grants: `FLUSH PRIVILEGES` y `sudo systemctl restart sistema-interno`.

### Si la consola del navegador da `ERR_CONNECTION_REFUSED`

Mirá si la llamada fallida tiene además un **preflight**. Si lo tiene, el frontend está
pidiendo a un origen distinto del dominio: casi siempre se compiló **sin
`frontend/.env.production`** (paso 7) y quedó apuntando a `http://localhost:3010/api`, que es
el fallback de desarrollo del código. No falla el build ni el backend: falla el bundle.

```bash
grep -o "https\?://[a-zA-Z0-9.:/-]*" ~/sistema-interno/frontend/dist/assets/index-*.js | sort -u | head
```

Si ahí aparece `localhost:3010`, creá el `.env.production` y recompilá. Si en cambio la URL es
la correcta y igual no conecta, entonces sí mirá el backend (`systemctl status
sistema-interno`) y nginx.

### Si la app da 403 / 404 en el navegador

`sudo tail -20 /var/log/nginx/error.log` dice cuál de los casos es:

| Línea en el error.log | Causa y arreglo |
|---|---|
| `directory index of ".../dist/" is forbidden` | La carpeta existe pero **no tiene `index.html`**: falta compilar el frontend (paso 7) o el build falló. |
| `Permission denied` / `open() ... failed (13)` | nginx (`www-data`) no puede atravesar el camino hasta el `dist/`. **El sospechoso número uno es `/home/ubuntu`**, que Ubuntu crea con `750`: `ls -ld /home/ubuntu` y, si falta, `sudo chmod o+x /home/ubuntu`. Después, el resto de los permisos del paso 8.3. |
| `No such file or directory` (404 en vez de 403) | El `root` del server block no apunta a la carpeta real del build. |

Ojo con el ORDEN: nginx (paso 8) asume que el frontend ya está compilado (paso 7). Si se
configura nginx antes, la raíz da 403.

### Si algo se murió "sin razón"

En una instancia de 2 GB, lo primero a mirar es el OOM killer:

```bash
dmesg -T | grep -i "killed process"
free -h                    # ¿hay swap activa? (paso 4)
```

### Si la IP pública cambió

Falta la IP estática (paso 3), o se desasoció al parar la instancia. Mientras tanto el DNS apunta a la nada y
certbot no va a poder renovar.
