/**
 * Sistema Interno — Lectura defensiva de columnas `DataTypes.JSON`.
 *
 * ⚠️ **Una columna JSON NO siempre vuelve parseada: depende del CONECTOR.** Medido contra la
 * misma base, el mismo modelo y la misma consulta:
 *
 * ```
 * mariadb  · raw:true → ARRAY    · instancia → ARRAY
 * mysql    · raw:true → STRING   · instancia → STRING
 * ```
 *
 * El motivo es que en MariaDB `JSON` es un ALIAS de `LONGTEXT` (no hay tipo nativo), así que
 * por el cable viaja un texto. El conector `mariadb` lo parsea porque sabe que el atributo del
 * modelo es JSON; `mysql2` solo parsea cuando el tipo del campo es el JSON NATIVO de MySQL, y
 * ante un `LONGTEXT` devuelve el string tal cual. Sequelize no lo compensa.
 *
 * Eso importa porque el `.env` de desarrollo usa `DBDRIVER=mariadb` y el de producción usa
 * `DBDRIVER=mysql` (ver `docs/deploy-vps-oracle.md`): el mismo código devuelve tipos distintos
 * en las dos máquinas, y SIEMPRE anda en la que se prueba. Tres consecuencias reales, todas
 * silenciosas, que es como se encontró esto:
 *
 * - `servidor_metricas.discos` llegaba como string a la ficha del servidor, que itera el
 *   arreglo: Vue iteraba los CARACTERES y la pantalla entera no renderizaba.
 * - `users.mfaBackupCodes` llegaba como string a `consumeBackupCode`, donde `.indexOf()` sobre
 *   un string encuentra el hash igual (es subcadena del JSON) y el `.filter()` siguiente tira
 *   TypeError: los backup codes de MFA no servían para entrar.
 * - `webhook_subscriptions.events` llegaba como string a `eventMatches`, que arranca con
 *   `Array.isArray(...)`: ningún webhook se disparaba nunca.
 *
 * La regla es entonces: **toda lectura de una columna JSON pasa por acá**. No alcanza con
 * arreglar el caso que se vio — es el conector el que cambia, no la columna.
 */

/**
 * Devuelve el valor de una columna JSON ya parseado, venga parseado o como texto.
 *
 * Es idempotente a propósito: con el conector `mariadb` el valor ya es un objeto y se devuelve
 * tal cual, así que el mismo código sirve en las dos máquinas. Si el texto no es JSON válido
 * se devuelve `respaldo` en vez de tirar: esto se usa en caminos de lectura (una ficha, un
 * listado) donde un dato corrupto no tiene por qué tumbar la respuesta entera.
 * @param {*} valor - Lo que devolvió la consulta para la columna.
 * @param {*} [respaldo] - Qué devolver si el valor falta o no parsea (default `null`).
 * @returns {*} El valor parseado, el valor original si ya venía parseado, o `respaldo`.
 */
export const jsonColumna = (valor, respaldo = null) => {
    if (valor == null) return respaldo;
    if (typeof valor !== 'string') return valor;
    try {
        const parseado = JSON.parse(valor);
        return parseado ?? respaldo;
    } catch {
        return respaldo;
    }
};

/**
 * Igual que `jsonColumna` pero garantizando un ARREGLO.
 *
 * Es el caso más común (listas de discos, de eventos, de backup codes) y el que más daño hace
 * cuando falla, porque `.filter()` / `.includes()` / un `v-for` se comportan distinto —y sin
 * error— sobre un string. Un valor que parsea pero no es arreglo se descarta: si lo que hay
 * guardado no es una lista, tratarlo como lista de un elemento sería inventar un dato.
 * @param {*} valor - Lo que devolvió la consulta para la columna.
 * @returns {Array} El arreglo parseado, o `[]`.
 */
export const jsonColumnaArray = (valor) => {
    const parseado = jsonColumna(valor, []);
    return Array.isArray(parseado) ? parseado : [];
};
