/**
 * Store de la integración con el ERP Xubio.
 *
 * Fase 1: conectar, ver los catálogos de Xubio y MAPEAR nuestras entidades contra las suyas.
 * Todavía no emite nada: no existe ninguna acción que escriba un comprobante.
 *
 * El mapeo se guarda en LOTE y no fila por fila. Dos motivos: el backend lo aplica en una
 * transacción (un mapeo a medias deja un conjunto que la preparación da por bueno en parte, y
 * nadie sabe cuál parte), y con 56 clientes un guardado por `change` serían 56 pedidos.
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api, { apiErrorMessage } from '@/services/api'

/** Lo que devuelve `GET /xubio/estado`. */
export interface EstadoXubio {
  api: string
  credencialesCargadas: boolean
  modo: string
  conectado: boolean
  motivo?: string
  empresa?: unknown
  aviso?: string
}


/** Una línea del comprobante que se le mandaría a Xubio. */
export interface LineaPreview {
  abonoId: number
  descripcion: string
  productoId: number
  productoNombre: string
  via: 'override' | 'tier' | 'base'
  sinIva: boolean
  porcentajeIva: number
  monedaOrigen: 'ARS' | 'USD'
  precioOrigen: number
  centroDeCostoId: number | null
  centroDeCostoNombre: string | null
  precio: number
  iva: number
  total: number
}

/** Un comprobante armado, con el payload exacto que viajaría. */
export interface ComprobantePreview {
  /** Endpoint con el que se va a crear, según el modo de numeración del punto de venta. */
  path: string | null
  puntoVentaNombre: string | null
  /** Si el punto de venta factura electrónicamente, después de crearla se le pide el CAE. */
  pideCae: boolean
  /** El número que le vamos a poner. `null` cuando lo asigna Xubio. */
  numeroDocumento: string | null
  /** De dónde salió la letra: el historial del cliente o su categoría fiscal. */
  numeroOrigen: string | null
  /** Por qué no se pudo numerar, si no se pudo. Ese comprobante no se va a emitir. */
  numeroFalta: string | null
  clienteId: number
  clienteNombre: string
  formaId: number
  formaNombre: string
  provinciaNombre: string | null
  lineas: LineaPreview[]
  totales: { gravado: number; impuestos: number; total: number }
  payload: Record<string, unknown>
}

/** La vista previa completa de una emisión. */
export interface PreviewEmision {
  periodo: { anio: number; mes: number }
  fecha: string
  cotizacion: number
  redondeo: number
  comprobantes: ComprobantePreview[]
  totales: { comprobantes: number; lineas: number; gravado: number; impuestos: number; total: number }
  abonosSinProducto: { abonoId: number; falta: string; buscado: string; motivo: string }[]
}

/** Cómo le fue a un comprobante en la emisión. */
export interface ResultadoEmision {
  id?: number
  clienteId: number
  clienteNombre: string
  formaNombre: string
  externalId: string
  total: number
  lineas: number
  /**
   * `dudoso` = Xubio no contestó: NO se sabe si el comprobante se creó.
   * `emitido_sin_cae` = la factura existe en Xubio pero sin CAE **no tiene validez fiscal**.
   */
  estado: 'emitido' | 'emitido_sin_cae' | 'omitido' | 'error' | 'dudoso'
  motivo?: string
  numeroDocumento?: string | null
  transaccionId?: string | null
  cae?: string | null
  /** El total que calculó Xubio. Si no coincide con el nuestro, el motivo lo dice. */
  totalXubio?: number | null
}

/** Lo que devuelve `POST /xubio/emitir`. */
export interface Emision {
  operationId: string
  periodo: { anio: number; mes: number }
  fecha: string
  cotizacion: number
  resultados: ResultadoEmision[]
  resumen: { emitidos: number; sinCae: number; omitidos: number; errores: number; dudosos: number; total: number }
  facturacion: { registradas: number; aviso: string | null }
}

/** Una pieza del mapeo en el informe de preparación. */
export interface PiezaPreparacion {
  pieza: string
  donde: string
  /** `bloqueante`: sin esto NO se factura. `advertencia`: el swagger lo pide, sin verificar. */
  nivel: 'bloqueante' | 'advertencia'
  total: number
  mapeados: number
  faltan: number
  listo: boolean
  /** Qué falta, POR NOMBRE: «faltan 3 clientes» obliga a ir a buscar cuáles. */
  faltantes: string[]
  nota?: string
}

export interface Preparacion {
  /** El veredicto. Si es false, no se factura. */
  puedeEmitir: boolean
  alcance: string
  motivo: string | null
  bloqueantes: { pieza: string; faltan: number; faltantes: string[] }[]
  advertencias: { pieza: string; nota?: string }[]
  listoParaEmitir: boolean
  piezas: PiezaPreparacion[]
  faltan: string[]
  sugerencias: { clientes: ResumenConciliacion; servicios: ResumenConciliacion } | null
  avisoSugerencias?: string
  camposAProbar: { campo: string; duda: string }[]
  nota: string
}

export interface ResumenConciliacion {
  nuestros: number
  enXubio: number
  coincidenciaUnica: number
  ambiguas: number
  sinCoincidencia: number
}

/** Una opción de un catálogo de Xubio, ya normalizada para pintar un `<select>`. */
export interface OpcionXubio { id: number; nombre: string }

export interface ConfigXubio {
  listaPrecioId: number | null
  vendedorId: number | null
  depositoId: number | null
  tipoComprobante: number
}

export interface FilaMapeo { id: number; nombre: string; [k: string]: unknown }

export interface EstadoMapeo {
  config: ConfigXubio
  nuestro: {
    clientes: FilaMapeo[]
    servicios: FilaMapeo[]
    areas: FilaMapeo[]
    formas: FilaMapeo[]
  }
  /** Opciones ya normalizadas por el servidor: `{ id, nombre }` listas para un `<select>`. */
  catalogos: Record<string, OpcionXubio[]>
  sugerencias: {
    clientes: { unicas: { id: number; xubio: OpcionXubio }[] }
    servicios: { unicas: { id: number; xubio: OpcionXubio }[] }
  }
  condicionesDePago: Record<string, string>
  erroresCatalogos?: Record<string, string>
}

/** Tipos de mapeo que acepta `PUT /xubio/mapeo/:tipo`. */
export type TipoMapeo = 'clientes' | 'servicios' | 'areas' | 'formas'

export const useXubioStore = defineStore('xubio', () => {
  const estado = ref<EstadoXubio | null>(null)
  const preparacion = ref<Preparacion | null>(null)
  const mapeo = ref<EstadoMapeo | null>(null)
  const cargando = ref(false)
  const guardando = ref(false)
  const error = ref('')
  const preview = ref<PreviewEmision | null>(null)
  const cargandoPreview = ref(false)
  // Aparte de `error`: un 409 del portón es un cartel que se queda, no un toast que se va.
  const errorPreview = ref('')
  const emision = ref<Emision | null>(null)
  const emitiendo = ref(false)
  const errorEmision = ref('')

  // El servidor ya manda `{id, nombre}`: cada recurso de Xubio usa una clave de id distinta
  // (`cliente_id`, `productoid`, `centroDeCosto_id`, `puntoVentaId`, `listaPrecioID`…) y
  // resolver eso acá era una lista que se desactualizaba en silencio — los selectores de
  // centro de costo y punto de venta salían vacíos sin ningún error.
  /** Opciones de un catálogo, listas para un `<select>`. */
  const opciones = computed(() => (catalogo: string): OpcionXubio[] =>
    mapeo.value?.catalogos?.[catalogo] ?? [])

  /**
   * Trae el estado de la conexión. Es lo primero: sin credenciales no tiene sentido pedir
   * el resto, que va a fallar contra Xubio.
   */
  async function cargarEstado(): Promise<void> {
    cargando.value = true
    error.value = ''
    try {
      const { data } = await api.get('/xubio/estado')
      estado.value = data.data
    } catch (e) {
      error.value = apiErrorMessage(e)
    } finally {
      cargando.value = false
    }
  }

  /** Trae el informe de preparación (funciona aunque Xubio esté sin credenciales). */
  async function cargarPreparacion(): Promise<void> {
    try {
      const { data } = await api.get('/xubio/preparacion')
      preparacion.value = data.data
    } catch (e) {
      error.value = apiErrorMessage(e)
    }
  }

  /** Trae el mapeo completo: lo nuestro, los catálogos de Xubio y las sugerencias. */
  async function cargarMapeo(): Promise<void> {
    cargando.value = true
    error.value = ''
    try {
      const { data } = await api.get('/xubio/mapeo')
      mapeo.value = data.data
    } catch (e) {
      error.value = apiErrorMessage(e)
    } finally {
      cargando.value = false
    }
  }

  /** Guarda las credenciales y devuelve el estado resultante (ya intenta conectarse). */
  async function guardarCredenciales(clientId: string, secretId: string): Promise<{ ok: boolean; message?: string }> {
    guardando.value = true
    try {
      const { data } = await api.put('/xubio/credenciales', { clientId, secretId })
      estado.value = data.data
      return { ok: true }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    } finally {
      guardando.value = false
    }
  }

  /** Desconecta la integración. */
  async function desconectar(): Promise<{ ok: boolean; message?: string }> {
    guardando.value = true
    try {
      await api.delete('/xubio/credenciales')
      await cargarEstado()
      return { ok: true }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    } finally {
      guardando.value = false
    }
  }

  /** Guarda la configuración global del comprobante. */
  async function guardarConfig(config: Partial<ConfigXubio>): Promise<{ ok: boolean; message?: string }> {
    guardando.value = true
    try {
      const { data } = await api.put('/xubio/config', config)
      if (mapeo.value) mapeo.value.config = data.data
      return { ok: true }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    } finally {
      guardando.value = false
    }
  }

  /**
   * Guarda un mapeo en lote.
   * @param tipo - Qué se mapea.
   * @param filas - `[{ id, <campo>: idDeXubio | null }]`. `null` DESMAPEA, que es una
   *   operación legítima (se apareó mal, o el producto se borró en Xubio).
   */
  async function guardarMapeo(tipo: TipoMapeo, filas: Record<string, unknown>[]): Promise<{ ok: boolean; message?: string }> {
    if (!filas.length) return { ok: true }
    guardando.value = true
    try {
      await api.put(`/xubio/mapeo/${tipo}`, { filas })

      // ⚠️ Hay que APLICAR lo guardado sobre las filas locales. La pantalla muestra el valor
      // pendiente si lo hay y si no el de la fila; al guardar limpia los pendientes, así que
      // sin esto los selects caían de vuelta al valor viejo y se veían todos en «sin mapear»
      // —aunque el guardado hubiera salido bien— hasta recargar la vista.
      //
      // Se parchea en memoria en vez de volver a pedir `/xubio/mapeo`: esa llamada trae de
      // nuevo los 8 catálogos de Xubio (en serie, porque su API no documenta rate limit) y
      // el servidor ya confirmó qué quedó guardado.
      const locales = mapeo.value?.nuestro?.[tipo]
      if (locales) {
        const porId = new Map(filas.map(f => [Number(f.id), f]))
        for (const local of locales) {
          const guardada = porId.get(Number(local.id))
          if (!guardada) continue
          for (const [campo, valor] of Object.entries(guardada)) {
            if (campo !== 'id') local[campo] = valor
          }
        }
      }

      // La preparación sí se recarga: lo que cambió es cuánto falta, y es una consulta local.
      await cargarPreparacion()
      return { ok: true }
    } catch (e) {
      return { ok: false, message: apiErrorMessage(e) }
    } finally {
      guardando.value = false
    }
  }

  /**
   * Arma la vista previa de la emisión de un lote. NO emite nada.
   *
   * El backend pasa primero por el portón y responde 409 si falta mapear algo, así que un
   * error acá no es un fallo de red: es «esto no se puede facturar todavía» y el mensaje dice
   * por qué. Se guarda en `errorPreview` aparte para poder mostrarlo como un cartel y no como
   * un toast que se va solo.
   */
  async function cargarPreview(abonoIds: number[], anio: number, mes: number): Promise<boolean> {
    cargandoPreview.value = true
    errorPreview.value = ''
    preview.value = null
    try {
      const { data } = await api.post('/xubio/preview-emision', { abonoIds, anio, mes })
      preview.value = data.data
      return true
    } catch (e) {
      errorPreview.value = apiErrorMessage(e)
      return false
    } finally {
      cargandoPreview.value = false
    }
  }

  /**
   * EMITE los comprobantes en Xubio. **Esto escribe en el ERP real y no se puede deshacer.**
   *
   * ⚠️ No hay reintento automático en ninguna capa, acá tampoco: si la respuesta no llega, el
   * comprobante pudo haberse creado igual, y un reintento a ciegas le manda dos facturas al
   * mismo cliente. La respuesta dice, comprobante por comprobante, qué pasó — incluido el
   * caso `dudoso`, que es el único honesto cuando Xubio no contestó.
   *
   * El `operationId` lo genera el navegador para etiquetar la corrida; la protección contra
   * duplicados NO es ésa, es el `externalId` único del backend.
   */
  async function emitir(abonoIds: number[], anio: number, mes: number): Promise<boolean> {
    emitiendo.value = true
    errorEmision.value = ''
    emision.value = null
    try {
      const { data } = await api.post('/xubio/emitir', {
        abonoIds, anio, mes, operationId: crypto.randomUUID(),
      })
      emision.value = data.data
      return true
    } catch (e) {
      errorEmision.value = apiErrorMessage(e)
      return false
    } finally {
      emitiendo.value = false
    }
  }

  /** Limpia el store (lo llama `reset.ts` al cerrar sesión). */
  function reset(): void {
    preview.value = null
    errorPreview.value = ''
    emision.value = null
    errorEmision.value = ''
    emitiendo.value = false
    estado.value = null
    preparacion.value = null
    mapeo.value = null
    cargando.value = false
    guardando.value = false
    error.value = ''
  }

  return {
    estado, preparacion, mapeo, cargando, guardando, error, opciones,
    preview, cargandoPreview, errorPreview,
    emision, emitiendo, errorEmision, emitir,
    cargarEstado, cargarPreparacion, cargarMapeo, cargarPreview,
    guardarCredenciales, desconectar, guardarConfig, guardarMapeo, reset,
  }
})
