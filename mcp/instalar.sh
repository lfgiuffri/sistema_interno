#!/usr/bin/env bash
#
# Instalador del cliente MCP del Sistema Interno.
#
# Uso (en TU computadora, no en el servidor):
#   curl -fsSL {{API_URL}}/mcp/instalar.sh -o instalar.sh
#   bash instalar.sh
#
# Deja el cliente en ~/sistema-interno-mcp, con tu sesión iniciada y registrado en Claude.
# Es idempotente: correrlo de nuevo actualiza la instalación sin perder nada.
#
# La URL de la API la inyecta el servidor al servir este archivo, así que no hay nada que
# configurar. Se puede pisar con SI_API_URL=... y el destino con el primer argumento.
#
# ⚠️ La contraseña se usa UNA vez para pedir la sesión y no se guarda en ningún lado: lo que
# queda en disco es el refresh token, en ~/.config con permisos 600.
#
set -euo pipefail

API="${SI_API_URL:-{{API_URL}}}"
DESTINO="${1:-$HOME/sistema-interno-mcp}"
CRED_DIR="${SI_MCP_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sistema-interno-mcp}"

echo "Cliente MCP del Sistema Interno"
echo "  API:     $API"
echo "  destino: $DESTINO"
echo

# ── Requisitos ───────────────────────────────────────────────────────────────
for cmd in curl tar node npm; do
    command -v "$cmd" >/dev/null || { echo "Falta '$cmd'. Instalalo y volvé a intentar."; exit 1; }
done

# `process.loadEnvFile` existe desde Node 20.12: con una anterior el .env se ignoraría en
# silencio y el MCP apuntaría a localhost. Mejor frenar acá que diagnosticarlo después.
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if(a<20||(a===20&&b<12)){console.error("Node "+process.versions.node+" es muy viejo: hace falta 20.12 o posterior (https://nodejs.org)");process.exit(1)}'

# ── Sesión ───────────────────────────────────────────────────────────────────
echo "Entrá con tu usuario del Sistema Interno (el mismo con el que usás la app)."
read -rp "Usuario o email: " SI_USUARIO
read -rsp "Contraseña: " SI_PASSWORD
echo
export SI_USUARIO SI_PASSWORD

# El cuerpo se arma con node y viaja por stdin: pasarlo como argumento dejaría la contraseña
# visible en `ps` para cualquier otro proceso de la máquina.
RESPUESTA=$(node -e 'process.stdout.write(JSON.stringify({username:process.env.SI_USUARIO,password:process.env.SI_PASSWORD}))' \
    | curl -fsS -X POST "$API/auth/signin" -H 'Content-Type: application/json' --data-binary @- 2>/dev/null) || {
    echo; echo "No se pudo iniciar sesión. Revisá el usuario y la contraseña, y que llegues a $API"; exit 1
}
unset SI_PASSWORD

# Segundo factor, si la cuenta lo tiene.
if node -e 'process.exit(JSON.parse(process.argv[1]).data?.mfaRequired?0:1)' "$RESPUESTA" 2>/dev/null; then
    MFA_TOKEN=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).data.mfaToken)' "$RESPUESTA")
    read -rp "Código de 6 dígitos (o uno de respaldo): " SI_CODIGO
    export SI_CODIGO MFA_TOKEN
    RESPUESTA=$(node -e 'process.stdout.write(JSON.stringify({mfaToken:process.env.MFA_TOKEN,token:process.env.SI_CODIGO}))' \
        | curl -fsS -X POST "$API/auth/mfa/login" -H 'Content-Type: application/json' --data-binary @- 2>/dev/null) || {
        echo "El código no fue aceptado."; exit 1
    }
    unset SI_CODIGO MFA_TOKEN
fi

ACCESS=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).data.accessToken||"")' "$RESPUESTA")
REFRESH=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).data.refreshToken||"")' "$RESPUESTA")
QUIEN=$(node -e 'const u=JSON.parse(process.argv[1]).data.user||{};process.stdout.write(u.username||"")' "$RESPUESTA")
[ -n "$ACCESS" ] && [ -n "$REFRESH" ] || { echo "La API no devolvió una sesión válida."; exit 1; }
echo "Sesión iniciada como $QUIEN."
echo

# ── Descarga ─────────────────────────────────────────────────────────────────
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
echo "Descargando el cliente…"
curl -fsS "$API/mcp/paquete.tgz" -H "x-access-token: $ACCESS" -o "$TMP/mcp.tgz"

# Verificación de integridad: detecta una descarga cortada, que es la falla que de verdad
# pasa. NO protege contra un servidor comprometido — el hash sale del mismo lugar.
ESPERADO=$(curl -fsS "$API/mcp/version" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.parse(d).data.sha256||""))')
OBTENIDO=$(command -v sha256sum >/dev/null && sha256sum "$TMP/mcp.tgz" | cut -d' ' -f1 || shasum -a 256 "$TMP/mcp.tgz" | cut -d' ' -f1)
if [ -n "$ESPERADO" ] && [ "$ESPERADO" != "$OBTENIDO" ]; then
    echo "El paquete descargado no coincide con el que anuncia el servidor. No instalo nada."; exit 1
fi

# ── Instalación ──────────────────────────────────────────────────────────────
mkdir -p "$DESTINO"
tar -xzf "$TMP/mcp.tgz" -C "$DESTINO" --strip-components=1
cd "$DESTINO"
echo "Instalando dependencias…"
# Callado si sale bien, pero el error completo a la vista si falla: con `--silent` y `set -e`
# el script se cortaba sin decir una palabra y no había forma de saber por qué.
npm install --omit=dev >/dev/null 2>"$TMP/npm.log" || {
    echo "Falló la instalación de dependencias:"; cat "$TMP/npm.log"; exit 1
}

# El .env es la configuración del cliente. Se reescribe la URL y se respeta el resto si ya
# existía (alguien pudo haber puesto SI_MCP_GRUPOS o el modo solo lectura).
if [ -f .env ]; then
    node -e '
      const fs=require("fs"); const url=process.argv[1];
      let t=fs.readFileSync(".env","utf8");
      t = /^SI_API_URL=/m.test(t) ? t.replace(/^SI_API_URL=.*$/m,"SI_API_URL="+url) : t+"\nSI_API_URL="+url+"\n";
      fs.writeFileSync(".env",t);' "$API"
else
    cp .env.example .env 2>/dev/null || true
    node -e '
      const fs=require("fs"); const url=process.argv[1];
      let t=fs.existsSync(".env")?fs.readFileSync(".env","utf8"):"";
      t = /^SI_API_URL=/m.test(t) ? t.replace(/^SI_API_URL=.*$/m,"SI_API_URL="+url) : t+"SI_API_URL="+url+"\n";
      fs.writeFileSync(".env",t);' "$API"
fi

# De qué paquete salió esta instalación. Es lo que después permite avisar que quedó vieja
# (`npm run actualizar`) y distinguirla de una copia sacada del repositorio, que se actualiza
# con git y no bajándole el .tgz encima.
export OBTENIDO ESPERADO
node -e '
  const fs=require("fs");
  const v=JSON.parse(fs.readFileSync("package.json","utf8")).version;
  fs.writeFileSync(".instalado.json", JSON.stringify({version:v,sha256:process.env.ESPERADO||process.env.OBTENIDO,instaladoAt:new Date().toISOString()},null,2)+"\n");'

# ── Credenciales ─────────────────────────────────────────────────────────────
mkdir -p "$CRED_DIR"; chmod 700 "$CRED_DIR"
export REFRESH API QUIEN CRED_DIR
node -e '
  const fs=require("fs"), path=require("path");
  const f=path.join(process.env.CRED_DIR,"credenciales.json");
  fs.writeFileSync(f, JSON.stringify({refreshToken:process.env.REFRESH,apiUrl:process.env.API,usuario:process.env.QUIEN,guardadoAt:new Date().toISOString()},null,2)+"\n",{mode:0o600});
  fs.chmodSync(f,0o600);'
unset REFRESH
echo "Sesión guardada en $CRED_DIR/credenciales.json"
echo

# ── Registro en Claude ───────────────────────────────────────────────────────
if command -v claude >/dev/null; then
    npm run conectar --silent
else
    echo "No encontré el comando \`claude\`, así que no lo registré solo."
    echo "Si usás Claude Code:     cd $DESTINO && npm run conectar"
    echo "Si usás Claude Desktop:  cd $DESTINO && npm run conectar:desktop"
fi

echo
echo "Listo. Para ver qué herramientas tenés:  cd $DESTINO && npm run herramientas"
