import { check } from "express-validator";
import { validator } from "../../../middlewares/validator.js";

export const  validateId = [
  check("id").exists().isInt(),
  (req, res, next) => {
    validator(req, res, next);
  },
];

export const  validateCreateUpdate = [
  check("name").optional({ nullable: true }).isString(),
  check("lastName").optional({ nullable: true }).isString(),
  check("email").optional({ nullable: true }).isString(),
  check("username").exists().notEmpty().isString(),
  check("password").optional({ nullable: true }).isString(),
  check("phone").optional({ nullable: true }).isString(),
  check("avatar").optional({ nullable: true }).isString(),
  check("avatarColor").optional({ nullable: true }).isString(),
  check("active").optional({ nullable: true }),
  check("roleId").exists().isInt(),
  (req, res, next) => {
    validator(req, res, next);
  },
];

/**
 * Listado de usuarios.
 *
 * ⚠️ **`search` tiene que estar declarado acá o la búsqueda no existe.** El controller lo lee
 * de `matchedData(req)`, que devuelve SOLO los campos validados: sin esta línea el parámetro
 * llegaba al servidor, se descartaba en silencio y el listado contestaba 200 con todos los
 * usuarios. O sea que el buscador de la pantalla de Usuarios no filtró nunca, y no había forma
 * de notarlo mirando el controller —donde el filtro está bien escrito— ni leyendo la respuesta,
 * que es un 200 con datos plausibles. Es la misma clase de bug que el `precio` del abono y que
 * los ids en null del mapeo de Xubio: el validator ES la lista blanca real.
 *
 * Se fueron `name`, `username`, `roles` y `roleLabels`: estaban declarados pero el controller
 * no los mira, así que prometían un filtro que no existe. El MCP los ofrecía como entrada y un
 * modelo que los usara se habría quedado con el listado entero creyendo que filtró.
 */
export const  validateQuery = [
  check("search").optional({ nullable: true }).isString().trim().isLength({ max: 120 }),
  check("limit").optional({ nullable: true }).isNumeric(),
  check("page").optional({ nullable: true }).isNumeric(),
  check("order").optional({ nullable: true }).isString(),
  check("order_type").optional({ nullable: true }).isString(),
  (req, res, next) => {
    validator(req, res, next);
  },
];

export const validateMyAccount = [
  check("name").optional({ nullable: true }).isString().trim().notEmpty(),
  check("lastName").optional({ nullable: true }).isString().trim().notEmpty(),
  check("email").optional({ nullable: true }).isEmail().withMessage("El email no es válido"),
  check("avatar").optional({ nullable: true }).isString(),
  check("avatarColor").optional({ nullable: true }).isString(),
  // Vacía = no cambiar; si viene, mínimo 8 (regla del PRD).
  check("password").optional({ nullable: true, checkFalsy: true }).isString().isLength({ min: 8 })
    .withMessage("La nueva contraseña debe tener al menos 8 caracteres"),
  (req, res, next) => {
    validator(req, res, next);
  },
];
