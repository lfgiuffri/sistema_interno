/**
 * Store del módulo Abonos: listado con filtros, resumen, ABM, flujos de dos pasos
 * (actualizar precios / facturar, con operationId idempotente) y facturaciones.
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import api, { apiErrorMessage } from '@/services/api'
import type { PaginationMeta } from '@/types'

/** Cómo se llega al precio de un abono. `fijo` es lo que hubo siempre. */
export type TipoAbono = 'fijo' | 'por_usuario' | 'plan'

export const ETIQUETA_TIPO: Record<TipoAbono, string> = {
  fijo: 'Precio fijo',
  por_usuario: 'Por usuario',
  plan: 'Plan',
}

/**
 * Una fila de la tabla de precios de un abono.
 *
 * `hastaCantidad` / `hastaImporte` en null significan SIN TOPE (la fila «más de X»), no cero.
 * En «por usuario» el `precio` es UNITARIO y se multiplica por la cantidad; en «plan» es el
 * total del abono.
 */
export interface AbonoTramo {
  id?: number
  orden?: number
  nombre?: string | null
  hastaCantidad?: number | null
  hastaImporte?: number | string | null
  precio: number | string
  contratado?: boolean
}

/** Lo que define la tarifa de un abono: el tipo de precio y su tabla. */
export interface Tarifa {
  tipo: TipoAbono
  precio?: number | string
  cantidad?: number | null
  cantidadMinima?: number | null
  etiquetaCantidad?: string | null
  etiquetaImporte?: string | null
  tramos: AbonoTramo[]
}

/** Resultado de calcular una tarifa (el servidor es la única fuente de la regla). */
export interface TarifaCalculada {
  tipo: TipoAbono
  moneda: 'ARS' | 'USD'
  precio: number
  precioPesos: number
  detalle: string | null
  cotizacion: number
  /** Solo en la previsualización contra un abono existente. */
  precioAnterior?: number
  cantidadAnterior?: number | null
  cantidadNueva?: number | null
}

export interface Abono {
  id: number
  clienteId: number
  servicioId: number
  descripcion?: string | null
  moneda: 'ARS' | 'USD'
  precio: number | string
  tipo: TipoAbono
  cantidad?: number | null
  cantidadMinima?: number | null
  etiquetaCantidad?: string | null
  etiquetaImporte?: string | null
  tramos?: AbonoTramo[]
  fechaInicio: string
  periodoMeses: number
  fechaUltimaActualizacion?: string | null
  formaFacturacionId?: number | null
  observaciones?: string | null
  activo: boolean
  diasParaActualizar?: number | null
  proximaActualizacion?: string | null
  cliente?: { id: number; nombre: string }
  servicio?: { id: number; nombre: string }
  formaFacturacion?: { id: number; nombre: string } | null
}

export interface ResumenAbonos {
  activos: number
  totalPesos: number
  proximos: number
  vencidos: number
  cotizacion: number
}

export interface AbonoFiltros {
  clienteId?: number
  formaFacturacionId?: number | string
  moneda?: string
  tipo?: string
  estado?: string
  activo?: string
  search?: string
  /** Orden pedido al servidor (columna del catálogo del backend) — ver `ordenSeguro`. */
  orden?: string
  dir?: string
}

/** Una línea del comprobante que se le mandaría a Xubio. */
export interface LineaComprobante {
  abonoId: number
  descripcion: string
  productoNombre: string
  centroDeCostoNombre: string | null
  monedaOrigen: 'ARS' | 'USD'
  precioOrigen: number
  precio: number
  iva: number
  total: number
}

/** Un comprobante armado: lo que va a ser UNA factura en Xubio. */
export interface ComprobanteFactura {
  clienteNombre: string
  formaNombre: string
  puntoVentaNombre: string | null
  numeroDocumento: string | null
  numeroOrigen: string | null
  numeroFalta: string | null
  pideCae: boolean
  lineas: LineaComprobante[]
  totales: { gravado: number; impuestos: number; total: number }
  payload: Record<string, unknown>
}

/**
 * La parte de Xubio del preview de facturación.
 *
 * `disponible: false` NO es un error: puede ser que la integración no esté instalada o sin
 * credenciales, y en ese caso se factura igual, solo que sin emitir. El modal lo avisa ANTES
 * de confirmar — descubrir después que no se emitió es el peor momento para enterarse.
 */
export interface XubioPreview {
  disponible: boolean
  puedeEmitir?: boolean
  motivo?: string | null
  bloqueantes?: { pieza: string; faltan: number; faltantes: string[] }[]
  comprobantes?: ComprobanteFactura[]
  totales?: { comprobantes: number; lineas: number; gravado: number; impuestos: number; total: number }
  cotizacion?: number
  redondeo?: number
}

export const useAbonosStore = defineStore('abonos', () => {
  const rows = ref<Abono[]>([])
  const meta = ref<PaginationMeta | null>(null)
  const resumen = ref<ResumenAbonos | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')

  /** Serializa filtros a params (omite vacíos). */
  // Sin `page`/`limit`: el listado de abonos NO pagina (la facturación masiva necesita poder
  // seleccionar TODO lo que matchea el filtro, no la página visible).
  const params = (filtros: AbonoFiltros) => ({
    clienteId: filtros.clienteId || undefined,
    // ⚠️ Esta lista es BLANCA: un filtro que no esté acá se descarta en silencio y la pantalla
    // parece ignorarlo (pasó al sumar el de forma de facturación).
    formaFacturacionId: filtros.formaFacturacionId || undefined,
    moneda: filtros.moneda || undefined,
    tipo: filtros.tipo || undefined,
    estado: filtros.estado || undefined,
    activo: filtros.activo || undefined,
    search: filtros.search || undefined,
    orden: filtros.orden || undefined,
    dir: filtros.dir || undefined,
  })

  /** Carga listado + resumen en paralelo (mismos filtros). Trae TODOS los abonos del filtro. */
  async function fetchAll(filtros: AbonoFiltros = {}): Promise<void> {
    loading.value = true
    error.value = ''
    try {
      const [listRes, resRes] = await Promise.all([
        api.get('/abonos', { params: params(filtros) }),
        api.get('/abonos/resumen', { params: params(filtros) }),
      ])
      if (listRes.data.success) {
        rows.value = listRes.data.data
        meta.value = listRes.data.meta ?? null
      }
      if (resRes.data.success) resumen.value = resRes.data.data
    } catch (e) {
      error.value = apiErrorMessage(e)
    } finally {
      loading.value = false
    }
  }

  /** Un abono con historial de actualizaciones. */
  async function fetchOne(id: number): Promise<{ abono: Abono; historial: unknown[] } | null> {
    try {
      const [a, h] = await Promise.all([
        api.get(`/abonos/${id}`),
        api.get(`/abonos/${id}/actualizaciones`),
      ])
      if (!a.data.success) return null
      return { abono: a.data.data, historial: h.data.success ? h.data.data : [] }
    } catch {
      return null
    }
  }

  /** Alta / edición. */
  async function save(input: Record<string, unknown>, id?: number): Promise<{ ok: boolean; message: string }> {
    saving.value = true
    try {
      const { data } = id ? await api.put(`/abonos/${id}`, input) : await api.post('/abonos', input)
      return { ok: !!data.success, message: data.message }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    } finally {
      saving.value = false
    }
  }

  /**
   * Qué precio da una tarifa. Lo calcula el SERVIDOR aunque el abono todavía no exista: la
   * regla (escalonado plano, piso del mínimo, redondeo según la moneda) vive en un solo lugar
   * y una copia en TypeScript terminaría prometiendo en pantalla un número distinto al que se
   * guarda.
   */
  async function calcularTarifa(tarifa: Tarifa, moneda: 'ARS' | 'USD'): Promise<{ ok: boolean; data?: TarifaCalculada; message: string }> {
    try {
      const { data } = await api.post('/abonos/tarifa/calcular', { ...tarifa, moneda })
      return { ok: !!data.success, data: data.data, message: data.message }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    }
  }

  /** Previsualiza el cambio de tarifa de un abono existente (precio anterior → nuevo). */
  async function previewTarifa(id: number, tarifa: Tarifa): Promise<{ ok: boolean; data?: TarifaCalculada; message: string }> {
    try {
      const { data } = await api.post(`/abonos/${id}/tarifa/preview`, tarifa)
      return { ok: !!data.success, data: data.data, message: data.message }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    }
  }

  /** Aplica la tarifa: reemplaza la tabla, recalcula el precio y deja fila en el historial. */
  async function saveTarifa(id: number, tarifa: Tarifa): Promise<{ ok: boolean; message: string }> {
    saving.value = true
    try {
      const { data } = await api.put(`/abonos/${id}/tarifa`, tarifa)
      return { ok: !!data.success, message: data.message }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    } finally {
      saving.value = false
    }
  }

  async function toggleActive(id: number): Promise<{ ok: boolean; message: string; abono?: Abono }> {
    try {
      const { data } = await api.patch(`/abonos/${id}/active`)
      return { ok: !!data.success, message: data.message, abono: data.data }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    }
  }

  async function remove(id: number): Promise<{ ok: boolean; message: string }> {
    try {
      const { data } = await api.delete(`/abonos/${id}`)
      return { ok: !!data.success, message: data.message }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    }
  }

  // ── Flujos de dos pasos ──

  async function actualizarPreview(ids: number[], input: Record<string, unknown>) {
    const { data } = await api.post('/abonos/actualizar/preview', { ids, ...input })
    return data
  }

  async function actualizarAplicar(ids: number[], input: Record<string, unknown>) {
    const { data } = await api.post('/abonos/actualizar', { ids, ...input, operationId: crypto.randomUUID() })
    return data
  }

  async function facturarPreview(ids: number[], anio: number, mes: number) {
    const { data } = await api.post('/abonos/facturar/preview', { ids, anio, mes })
    return data
  }

  async function facturarAplicar(ids: number[], anio: number, mes: number) {
    const { data } = await api.post('/abonos/facturar', { ids, anio, mes, operationId: crypto.randomUUID() })
    return data
  }

  // ── Facturaciones ──

  async function fetchFacturaciones(filtros: Record<string, unknown> = {}, page = 1) {
    const { data } = await api.get('/abonos/facturaciones', { params: { ...filtros, page, limit: 50 } })
    return data
  }

  async function anularFacturacion(id: number, motivo: string): Promise<{ ok: boolean; message: string }> {
    try {
      const { data } = await api.post(`/abonos/facturaciones/${id}/anular`, { motivo })
      return { ok: !!data.success, message: data.message }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    }
  }

  function reset(): void {
    rows.value = []
    meta.value = null
    resumen.value = null
    error.value = ''
  }

  return {
    rows, meta, resumen, loading, saving, error,
    fetchAll, fetchOne, save, calcularTarifa, previewTarifa, saveTarifa, toggleActive, remove,
    actualizarPreview, actualizarAplicar, facturarPreview, facturarAplicar,
    fetchFacturaciones, anularFacturacion, reset,
  }
})
