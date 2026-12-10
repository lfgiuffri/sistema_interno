import { DataTypes } from 'sequelize';

/**
 * Modelo FormaFacturacion: formas de facturación de los abonos (SRL, Monotributo, etc.).
 * @param {import('sequelize').Sequelize} db - Conexión única de la app.
 * @returns {import('sequelize').ModelStatic<any>} El modelo FormaFacturacion.
 */
export const defineFormaFacturacionModel = (db) => {
    const FormaFacturacion = db.define('formas_facturacion', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        nombre: { type: DataTypes.STRING(120), allowNull: false },
        activo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        // Mapeo con el ERP. Cada forma es una identidad fiscal distinta (SRL, monotributos,
        // sucursal) y factura con su PROPIO punto de venta: por eso vive acá y no en el
        // cliente, y por eso una factura agrupa por cliente + forma.
        xubioPuntoVentaId: { type: DataTypes.INTEGER, allowNull: true },
        // 1 = cuenta corriente · 2 = contado (códigos de Xubio).
        xubioCondicionDePago: { type: DataTypes.TINYINT, allowNull: true },
        // ¿Las facturas de esta forma llevan IVA? Decide CUÁL producto de Xubio va en cada
        // línea: el catálogo tiene cada abono duplicado («… 100» y «… 100 SIN IVA»). La SRL
        // lleva, los monotributos y la sucursal no.
        //
        // Vive acá y no se deduce comparando el nombre del punto de venta contra «WEBSERVICES»:
        // ese nombre vive en Xubio y si alguien lo renombra, todas las facturas se darían
        // vuelta en silencio. La forma de facturación ya ES la identidad fiscal.
        facturaConIva: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }
    }, {
        timestamps: true,
        paranoid: true,
        indexes: [{ fields: ['nombre'] }]
    });

    FormaFacturacion.associate = (models) => {
        if (models.Abono) FormaFacturacion.hasMany(models.Abono, { foreignKey: 'formaFacturacionId' });
    };

    return FormaFacturacion;
};
