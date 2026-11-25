# Deploy en AWS EC2 — Sistema Interno (sin Docker)

> Runbook completo **de cero**: instancia nueva, Node + MySQL en la misma máquina, backend
> como servicio de **systemd**, frontend estático y **nginx** con HTTPS de Let's Encrypt.
> Sin contenedores.
>
> Reemplaza a [`deploy-vps-oracle.md`](deploy-vps-oracle.md), que quedó como histórico
> después de que Oracle diera de baja la VM el 25/11/2026.

## Arquitectura resultante

```
Internet ──► Security Group (22 / 80 / 443)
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

### 0.1 Qué instancia

| | Recomendado | Mínimo | Cómodo |
|---|---|---|---|
| Tipo | **t4g.small** (ARM/Graviton, 2 vCPU, 2 GB) | t4g.small | t4g.medium (4 GB) |
| AMI | **Ubuntu Server 24.04 LTS (arm64)** | — | — |
| Disco | **gp3, 30 GB** | 20 GB | 50 GB |

**Por qué ARM (Graviton)**: sale ~20% menos y el stack no tiene nada que lo impida — la
única dependencia nativa es `@node-rs/argon2`, que publica binario `linux-arm64-gnu`. Si
por lo que sea `npm ci` falla pidiendo compilar, pasate a **t3.small** (x86) y seguí igual.

⚠️ **2 GB es ajustado y el build del frontend es lo que primero se queda sin memoria**
(`vue-tsc` + vite). Por eso el paso 4 crea **swap obligatoriamente**. Si aun así muere con
`Killed` o `JavaScript heap out of memory`, hay dos salidas en el paso 7.

### 0.2 Por qué MySQL en la misma máquina y no RDS

RDS tiene backups automáticos y *point-in-time recovery* — justo lo que faltó el 25/11.
Pero cuesta aparte (de ~USD 15/mes para arriba), suma una red más que configurar, y el
esquema de backups a S3 del paso 11 cubre el mismo riesgo por centavos.

**Queda local.** Si en algún momento el dato vale más que la diferencia de precio, mover a
RDS es cambiar cuatro variables del `.env` (`DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME`) y
restaurar el dump allá: la app no sabe dónde vive la base.

### 0.3 Qué motor de base

**MySQL 8**, que es lo que corría el servidor viejo — y por eso el `.env` va con
`DBDRIVER=mysql`. El dump del paquete de restauración salió de MariaDB pero es portable
(todo `utf8mb4_general_ci`, sin tipos ni sintaxis exclusivos), así que carga en cualquiera
de los dos.

> ⚠️ Si elegís MariaDB, el `.env` va con `DBDRIVER=mariadb`. Cruzarlos da un error que
> **no aparece al arrancar sino días después** — está explicado en Diagnóstico.

---

## 1. Crear la instancia EC2

Consola → **EC2 → Launch instance**:

| Campo | Valor |
|---|---|
| Name | `sistema-interno` |
| AMI | Ubuntu Server 24.04 LTS (arm64) |
| Instance type | `t4g.small` |
| Key pair | Crear uno nuevo y **guardar el `.pem`** (sin eso no entrás) |
| Network | VPC default, subnet pública, **Auto-assign public IP: Enable** |
| Security group | El del paso 2 |
| Storage | 30 GiB **gp3** |

**Antes de lanzar**, en *Advanced → Storage*, desmarcá **Delete on termination** del volumen
raíz.

> Que el disco sobreviva a la terminación de la instancia no es un backup —  es un plazo.
> Lo que de verdad cubre es el paso 11. Pero cuesta un click y es exactamente la red que no
> hubo la vez pasada.

## 2. Security Group

**EC2 → Security Groups → Create**, nombre `sistema-interno-sg`. Reglas de **entrada**:

| Tipo | Puerto | Origen | Para |
|---|---|---|---|
| SSH | 22 | **Tu IP** (`Mi IP` en la consola) | Administración |
| HTTP | 80 | `0.0.0.0/0` | Redirige a HTTPS + desafío de certbot |
| HTTPS | 443 | `0.0.0.0/0` | La app, el portal y los agentes de mantenimiento |

Salida: dejá la default (todo permitido). Los agentes de los VPS **entran** por 443; no hay
que abrirles nada más.

**No abrir 3010 ni 3306.** El backend escucha en localhost detrás de nginx y MySQL no se
expone.

> A diferencia de la imagen de Ubuntu de Oracle, la de AWS **no trae iptables restrictivo**:
> el Security Group es todo el firewall y no hay que tocar nada dentro de la VM. No
> habilites `ufw` sin agregar antes el 22 — es la forma más común de quedarse afuera.

## 3. Elastic IP + DNS

Sin Elastic IP, la IP pública **cambia cada vez que parás y arrancás la instancia**, y el
DNS queda apuntando a la nada.

```
EC2 → Elastic IPs → Allocate → Associate → (la instancia)
```

Después, dos registros **A** apuntando a esa IP:

| Nombre | Tipo | Valor |
|---|---|---|
| `sys.positivemedia.com.ar` | A | Elastic IP |
| `clientes.positivemedia.com.ar` | A | Elastic IP |

Verificá que resuelvan **antes** del paso 8: sin DNS propagado, certbot falla el desafío
HTTP-01 y deja el vhost a medio convertir.

```bash
dig +short sys.positivemedia.com.ar
dig +short clientes.positivemedia.com.ar
```

## 4. Sistema base

```bash
ssh -i sistema-interno.pem ubuntu@<Elastic IP>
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
sudo mysql_secure_installation   # password de root, quitar usuarios anónimos y la base test
mysql --version                  # 8.0.x
```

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

## 6. Backend

```bash
sudo mkdir -p /opt/sistema-interno && sudo chown ubuntu:ubuntu /opt/sistema-interno
git clone <URL del repo> /opt/sistema-interno
cd /opt/sistema-interno/backend
npm ci                           # incluye devDependencies: Babel compila el build
```

> 📁 **`/opt/sistema-interno` aparece en CUATRO lugares.** Si instalás en otra ruta hay que
> cambiarla en el `root` de nginx, el `WorkingDirectory`/`ExecStart` del servicio systemd,
> `backup.sh` y `deploy.sh`, o el deploy queda a medias.
> Para verificar: `grep -rn "/opt/sistema-interno" /etc/nginx/sites-available/ /etc/systemd/system/sistema-interno.service`

**`/opt/sistema-interno/backend/.env`**:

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
sudo systemctl enable sistema-interno     # sin --now: arranca después de restaurar
```

## 7. Frontend

Las variables `VITE_*` se hornean en **build time**, así que un cambio exige recompilar.

```bash
cd /opt/sistema-interno/frontend
npm ci
VITE_API_URL=https://sys.positivemedia.com.ar/api \
VITE_SOCKET_URL=https://sys.positivemedia.com.ar \
VITE_PORTAL_HOST=clientes.positivemedia.com.ar \
npm run build                    # genera dist/ (SPA + service worker de la PWA)
```

**Si el build muere por memoria** (`Killed`, `JavaScript heap out of memory`), dos salidas:

```bash
# A) Limitar el heap de Node y dejar que la swap haga el resto (lento pero funciona)
NODE_OPTIONS=--max-old-space-size=1536 npm run build

# B) Compilar en tu máquina y subir solo el resultado (más rápido y no toca el server)
#    — desde tu PC, en frontend/:
rsync -avz --delete dist/ ubuntu@<Elastic IP>:/opt/sistema-interno/frontend/dist/
```

## 8. nginx + certbot

### 8.1 Vhost de la app

**`/etc/nginx/sites-available/sistema-interno`**:

```nginx
server {
    listen 80;
    server_name sys.positivemedia.com.ar;

    # ── Frontend: SPA estática + PWA ──
    root /opt/sistema-interno/frontend/dist;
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

    root /opt/sistema-interno/frontend/dist;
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

Si el repo quedó con permisos restrictivos, dale lectura a `www-data`:

```bash
sudo chmod o+X /opt /opt/sistema-interno /opt/sistema-interno/frontend
sudo chmod -R o+rX /opt/sistema-interno/frontend/dist
```

## 9. Restaurar los datos

Desde tu PC, subí el paquete de restauración:

```bash
scp -i sistema-interno.pem \
    /home/leonel/Documentos/positivemedia/restauracion-produccion-20261125/db.sql.gz \
    /home/leonel/Documentos/positivemedia/restauracion-produccion-20261125/storage.tar.gz \
    ubuntu@<Elastic IP>:/tmp/
```

En el servidor:

```bash
# Base (la del paso 5, vacía). NO correr initDb: el dump trae schema y datos.
zcat /tmp/db.sql.gz | mysql -u sistema -p sistema_interno

# Adjuntos
tar xzf /tmp/storage.tar.gz -C /opt/sistema-interno/backend
chown -R ubuntu:ubuntu /opt/sistema-interno/backend/storage \
                       /opt/sistema-interno/backend/public/storage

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

Lo que faltó la vez pasada. En AWS esto sale mejor que con rclone, porque la instancia puede
escribir en S3 **con un rol IAM y sin credenciales en disco**.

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

### 11.2 El rol IAM (sin DeleteObject)

**IAM → Roles → Create role** → *AWS service* → *EC2*, nombre `sistema-interno-backup`, con
esta política inline:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:ListBucket", "s3:GetObject"],
      "Resource": [
        "arn:aws:s3:::positivemedia-sistema-interno-backups",
        "arn:aws:s3:::positivemedia-sistema-interno-backups/*"
      ]
    }
  ]
}
```

> **`s3:DeleteObject` no está, y es deliberado.** Si alguien entra al servidor, puede romper
> la base — pero **no puede borrar los backups**. Por eso la retención la hace el lifecycle
> del bucket y no un `rm` del script. Un backup que el servidor comprometido puede destruir
> no protege contra el escenario en que más se lo necesita.

Asociar el rol: **EC2 → la instancia → Actions → Security → Modify IAM role**.

```bash
sudo snap install aws-cli --classic
aws sts get-caller-identity       # tiene que responder con el rol, sin configurar claves
```

### 11.3 `backup.sh`

**`/opt/sistema-interno/backup.sh`**:

```bash
#!/bin/bash
# Backup diario: base + adjuntos + .env → local (14 días) y S3 (OBLIGATORIO).
# set -euo pipefail: si la subida a S3 falla, el script falla. Un backup que quedó solo
# en esta instancia no cuenta como backup hecho — es exactamente lo que pasó el 25/11/2026.
set -euo pipefail

DIR=/opt/backups/sistema-interno
BUCKET=s3://positivemedia-sistema-interno-backups
FECHA=$(date +%F)
mkdir -p "$DIR"

# Credenciales en ~/.my.cnf del usuario del cron ([mysqldump] user/password), no en el comando.
mysqldump --single-transaction --routines --triggers \
          --default-character-set=utf8mb4 sistema_interno | gzip > "$DIR/db-$FECHA.sql.gz"
tar czf "$DIR/storage-$FECHA.tar.gz" -C /opt/sistema-interno/backend storage public/storage
cp /opt/sistema-interno/backend/.env "$DIR/env-$FECHA.txt"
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
chmod +x /opt/sistema-interno/backup.sh
sudo mkdir -p /opt/backups && sudo chown ubuntu:ubuntu /opt/backups

# Credenciales del dump, fuera del comando
cat > ~/.my.cnf <<'EOF'
[mysqldump]
user=sistema
password=<password del paso 5>
EOF
chmod 600 ~/.my.cnf

/opt/sistema-interno/backup.sh           # correrlo A MANO una vez antes de confiar en el cron

# MAILTO hace que cron mande el log si el script falla. Sin eso, falla en silencio.
( crontab -l 2>/dev/null; echo 'MAILTO=soporte@positivemedia.com.ar'; \
  echo '0 4 * * * /opt/sistema-interno/backup.sh >> /var/log/sistema-backup.log 2>&1' ) | crontab -
```

### 11.4 Snapshots del disco (segunda capa)

Los backups de arriba cubren los datos. Un snapshot cubre **la máquina entera**, y es lo que
convierte "rehacer el servidor" en un rato en vez de un día.

**AWS Backup → Create backup plan** → regla diaria, retención 7 días, recurso = la instancia.
Cuesta centavos y no requiere tocar nada adentro de la VM.

### 11.5 Probar la restauración

> Un backup que nunca restauraste es una hipótesis, no un respaldo.

Una vez por trimestre, en cualquier máquina con MySQL (alcanza la de desarrollo):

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

**`/opt/sistema-interno/deploy.sh`**:

```bash
#!/bin/bash
# Actualiza a la última versión del repo: backend recompilado + frontend rebuildeado.
set -euo pipefail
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
VITE_PORTAL_HOST=clientes.positivemedia.com.ar \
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

### Si la app da 403 / 404 en el navegador

`sudo tail -20 /var/log/nginx/error.log` dice cuál de los casos es:

| Línea en el error.log | Causa y arreglo |
|---|---|
| `directory index of ".../dist/" is forbidden` | La carpeta existe pero **no tiene `index.html`**: falta compilar el frontend (paso 7) o el build falló. |
| `Permission denied` / `open() ... failed (13)` | nginx (`www-data`) no puede leer el `dist/`. Necesita **`x` en todo el camino** y `r` en los archivos (paso 8.3). |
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

Faltó la Elastic IP (paso 3), o se desasoció. Mientras tanto el DNS apunta a la nada y
certbot no va a poder renovar.
