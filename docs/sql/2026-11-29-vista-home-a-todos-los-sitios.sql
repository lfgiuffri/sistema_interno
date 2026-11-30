-- =====================================================================================
--  Sistema Interno — Vista `/` para los sitios que no tienen ninguna · 29/11/2026
-- =====================================================================================
--
--    mysqldump -u sistema -p sistema_interno > backup-antes-vista-home.sql
--    mysql -u sistema -p < 2026-11-29-vista-home-a-todos-los-sitios.sql
--
--  ES RE-EJECUTABLE.
--
-- Agrega la vista `/` (la home) a todos los sitios que hoy no tienen ninguna.
--
-- CUÁNDO SIRVE: después de cargar sitios por fuera del alta de la app (import SQL,
-- restauración parcial). El alta de la app SIEMPRE crea la vista `/`, así que un sitio
-- sin vistas es un sitio que entró por otro camino — y **un sitio sin vistas no se
-- chequea**: el monitoreo recorre `sitio_vistas`, no `sitios_web`. Deja de vigilarse en
-- silencio, que es el peor modo de falla posible para esta tabla.
--
-- Es IDEMPOTENTE: se puede correr las veces que haga falta.
-- =====================================================================================

-- El script elige la base por su cuenta, así que corre igual con `mysql -u sistema -p`,
-- con `sudo mysql` o pegado en una sesión ya abierta. Si tu base se llama distinto,
-- cambiá esta línea (sin ella, da «ERROR 1046 (3D000): No database selected»).
USE `sistema_interno`;

-- ── 1. Qué va a pasar (correr primero, no modifica nada) ──────────────────────────────
SELECT COUNT(*) AS 'sitios que van a recibir la vista /'
FROM `sitios_web` s
WHERE s.deletedAt IS NULL
  AND NOT EXISTS (SELECT 1 FROM `sitio_vistas` v WHERE v.sitioId = s.id AND v.deletedAt IS NULL);

-- El detalle, para revisarlo antes:
SELECT s.id, s.nombre, s.url, s.verificaMarcador AS 'es nuestro', s.estado
FROM `sitios_web` s
WHERE s.deletedAt IS NULL
  AND NOT EXISTS (SELECT 1 FROM `sitio_vistas` v WHERE v.sitioId = s.id AND v.deletedAt IS NULL)
ORDER BY s.nombre;

-- ── 2. El alta ────────────────────────────────────────────────────────────────────────
INSERT INTO `sitio_vistas`
  (`sitioId`, `ruta`, `nombre`, `verificaMarcador`, `marcadorId`, `estado`, `ultimoChequeoAt`,
   `ultimoCodigo`, `tiempoMs`, `fallosSeguidos`, `activo`, `orden`, `createdAt`, `updatedAt`)
SELECT
    s.id,
    '/',
    NULL,                 -- sin nombre: la UI muestra la ruta, que para la home alcanza
    -- ⚠️ HEREDA el «lo administramos nosotros» DEL SITIO, no un 1 fijo. A un sitio de un
    -- tercero no le podemos exigir el marcador del footer: quedaría en `sin_marcador`
    -- para siempre y alertando, que es exactamente el falso positivo que más molesta.
    s.verificaMarcador,
    NULL,                 -- marcadorId NULL = usa el global (config MANTENIMIENTO_MARCADOR_ID)
    -- Se arrastra el estado que ya tenía el sitio en vez de empezar en 'desconocido': si el
    -- sitio ya venía chequeado, la pantalla no miente durante los primeros 5 minutos.
    s.estado,
    s.ultimoChequeoAt,
    s.ultimoCodigo,
    s.tiempoMs,
    s.fallosSeguidos,
    1,                    -- activo
    10,                   -- orden: el mismo valor que usa el alta de la app
    NOW(),
    NOW()
FROM `sitios_web` s
WHERE s.deletedAt IS NULL
  -- El guard de idempotencia Y la regla de negocio a la vez: solo los sitios SIN NINGUNA
  -- vista viva. Un sitio que tiene `/tienda` pero no `/` es alguien que borró la home a
  -- propósito (la app no deja borrar la última), y volver a agregársela sería deshacer
  -- una decisión. Si querés justamente eso, ver la variante del final.
  AND NOT EXISTS (SELECT 1 FROM `sitio_vistas` v WHERE v.sitioId = s.id AND v.deletedAt IS NULL);

-- ── 3. Verificación (tiene que dar 0) ─────────────────────────────────────────────────
SELECT COUNT(*) AS 'sitios que SIGUEN sin vista (debe ser 0)'
FROM `sitios_web` s
WHERE s.deletedAt IS NULL
  AND NOT EXISTS (SELECT 1 FROM `sitio_vistas` v WHERE v.sitioId = s.id AND v.deletedAt IS NULL);

SELECT COUNT(*) AS 'vistas / totales' FROM `sitio_vistas` WHERE ruta = '/' AND deletedAt IS NULL;


-- =====================================================================================
-- VARIANTE: agregar `/` a TODO sitio al que le falte, aunque ya tenga otras vistas.
-- Úsala solo si sabés que querés reponer homes borradas a mano. Es el mismo INSERT
-- cambiando únicamente el WHERE del NOT EXISTS por este:
--
--   AND NOT EXISTS (SELECT 1 FROM `sitio_vistas` v
--                   WHERE v.sitioId = s.id AND v.ruta = '/' AND v.deletedAt IS NULL);
--
-- Para ver a cuántos afectaría antes de decidir:
--
--   SELECT s.id, s.nombre, s.url
--   FROM `sitios_web` s
--   WHERE s.deletedAt IS NULL
--     AND EXISTS     (SELECT 1 FROM `sitio_vistas` v WHERE v.sitioId=s.id AND v.deletedAt IS NULL)
--     AND NOT EXISTS (SELECT 1 FROM `sitio_vistas` v WHERE v.sitioId=s.id AND v.ruta='/' AND v.deletedAt IS NULL);
-- =====================================================================================
