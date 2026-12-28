<script setup lang="ts">
/**
 * Alta/edición de abono — página aparte (ABM grande, convención del legado).
 *
 * El precio tiene TRES caminos y ninguno es el guardado común del formulario:
 *  - «Actualizar precio» (el aumento por % o la revisión de la cotización),
 *  - «Cambiar tarifa» (redefinir el tipo de precio y su tabla),
 *  - y, en los abonos por usuario, la CANTIDAD contratada, que sí se edita acá porque cambia
 *    seguido. Al guardarla el servidor recalcula el precio y deja fila en el historial.
 *
 * En el ALTA la tarifa se carga embebida: el abono todavía no existe, así que no hay contra
 * qué previsualizar y el precio se muestra preguntándoselo al servidor en cada cambio.
 */
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  IonPage, IonContent, IonHeader, IonToolbar, IonButtons, IonMenuButton, IonIcon,
} from '@ionic/vue'
import { chevronBackOutline, trendingUpOutline, pricetagsOutline } from 'ionicons/icons'
import api from '@/services/api'
import { useAbonosStore, ETIQUETA_TIPO, type Abono, type Tarifa, type TarifaCalculada } from '@/stores/abonos'
import { useMeStore } from '@/stores/me'
import { useToast } from '@/composables/useToast'
import { moneda as fmtMoneda, fecha as fmtFecha, porcentaje as fmtPct } from '@/composables/useFormato'
import ActualizarPreciosModal from './ActualizarPreciosModal.vue'
import TarifaEditor from './TarifaEditor.vue'
import TarifaModal from './TarifaModal.vue'

interface Opcion { value: number; label: string }
interface HistItem {
  id: number
  fecha: string
  tipo: 'porcentaje' | 'cotizacion' | 'cantidad' | 'tarifa'
  moneda: 'ARS' | 'USD'
  precioAnterior: string
  precioNuevo: string
  porcentaje?: string | null
  cotizacion?: string | null
  precioPesos?: string | null
  cantidadAnterior?: number | null
  cantidadNueva?: number | null
  detalle?: string | null
  user?: { name: string; lastName: string } | null
}

/** Cómo se titula cada tipo de fila del historial. */
const TITULO_HIST: Record<HistItem['tipo'], string> = {
  porcentaje: 'Porcentaje',
  cotizacion: 'Cotización USD',
  cantidad: 'Cantidad',
  tarifa: 'Tarifa',
}

const route = useRoute()
const router = useRouter()
const abonosStore = useAbonosStore()
const meStore = useMeStore()
const toast = useToast()

const id = computed(() => Number(route.params.id) || 0)
const isEdit = computed(() => id.value > 0)

const form = ref({
  clienteId: 0, servicioId: 0, descripcion: '', moneda: 'USD' as 'ARS' | 'USD',
  precio: '', fechaInicio: new Date().toISOString().slice(0, 10), periodoMeses: 12,
  formaFacturacionId: 0, observaciones: '', activo: false,
  cantidad: null as number | null,
})
/** La tarifa del ALTA (en edición se cambia por el modal). */
const tarifa = ref<Tarifa>({ tipo: 'fijo', tramos: [] })
const calculada = ref<TarifaCalculada | null>(null)

const abono = ref<Abono | null>(null)
const historial = ref<HistItem[]>([])
const clientes = ref<Opcion[]>([])
const servicios = ref<Opcion[]>([])
const formas = ref<Opcion[]>([])
const formError = ref('')
const modalActualizar = ref(false)
const modalTarifa = ref(false)

const tipoActual = computed(() => (isEdit.value ? (abono.value?.tipo ?? 'fijo') : tarifa.value.tipo))
const esFijo = computed(() => tipoActual.value === 'fijo')
const esPorUsuario = computed(() => tipoActual.value === 'por_usuario')
const unidad = computed(() => (abono.value?.etiquetaCantidad || 'usuarios').toLowerCase())
const puedeTocarPrecio = computed(() => meStore.can('abonos:actualizar-precio'))

/**
 * Qué mostrar en el campo «Precio».
 *
 * En un abono escalonado el monto lo calcula la tabla, así que el campo va deshabilitado; si
 * además quedara vacío, la pantalla no diría en ningún lado cuánto se va a cobrar hasta que
 * uno baje al recuadro de la tarifa. Se muestra el valor que devolvió el servidor.
 */
const precioMostrado = computed(() => {
  if (isEdit.value || esFijo.value) return form.value.precio
  return calculada.value ? String(calculada.value.precio) : ''
})

const canSave = computed(() => {
  const base = form.value.clienteId > 0 && form.value.servicioId > 0
    && !!form.value.fechaInicio && form.value.periodoMeses >= 1
  if (!base) return false
  if (isEdit.value) return true
  // En el alta, un abono de precio fijo necesita su precio y uno escalonado, una tabla que
  // el servidor haya podido resolver: sin eso el POST fallaría igual, con el error abajo.
  return esFijo.value
    ? form.value.precio !== '' && Number(form.value.precio) >= 0
    : !!calculada.value
})

/** Carga los selects. Incluye TODO (los inactivos marcados): el valor actual no se pierde. */
async function loadOpciones(): Promise<void> {
  const [c, s, f] = await Promise.all([
    api.get('/clientes', { params: { limit: 200 } }),
    api.get('/servicios', { params: { limit: 200 } }),
    api.get('/formas-facturacion', { params: { limit: 200 } }),
  ])
  const mark = (r: { id: number; nombre: string; activo: boolean }) => ({ value: r.id, label: r.activo ? r.nombre : `${r.nombre} (inactivo)` })
  if (c.data.success) clientes.value = c.data.data.map(mark)
  if (s.data.success) servicios.value = s.data.data.map(mark)
  if (f.data.success) formas.value = f.data.data.map(mark)
}

async function loadAbono(): Promise<void> {
  if (!isEdit.value) return
  const res = await abonosStore.fetchOne(id.value)
  if (!res) { toast.error('Abono no encontrado'); router.replace('/abonos'); return }
  abono.value = res.abono
  historial.value = res.historial as HistItem[]
  form.value = {
    clienteId: res.abono.clienteId,
    servicioId: res.abono.servicioId,
    descripcion: res.abono.descripcion ?? '',
    moneda: res.abono.moneda,
    precio: String(res.abono.precio),
    fechaInicio: res.abono.fechaInicio,
    periodoMeses: res.abono.periodoMeses,
    formaFacturacionId: res.abono.formaFacturacionId ?? 0,
    observaciones: res.abono.observaciones ?? '',
    activo: res.abono.activo,
    cantidad: res.abono.cantidad ?? null,
  }
}

async function save(): Promise<void> {
  if (!canSave.value || abonosStore.saving) return
  const payload: Record<string, unknown> = {
    ...form.value,
    formaFacturacionId: form.value.formaFacturacionId || 0,
    descripcion: form.value.descripcion.trim() || undefined,
    observaciones: form.value.observaciones.trim() || undefined,
  }

  if (isEdit.value) {
    // El precio y la tarifa no viajan: el PUT ya no los acepta (se cambian por «Actualizar
    // precio» y «Cambiar tarifa», que dejan historial). Mandarlos igual sería ruido para
    // quien lea el tráfico. La CANTIDAD sí, y es lo único de acá que mueve el monto.
    delete payload.precio
    if (!esPorUsuario.value) delete payload.cantidad
  } else {
    Object.assign(payload, {
      tipo: tarifa.value.tipo,
      cantidad: tarifa.value.cantidad ?? null,
      cantidadMinima: tarifa.value.cantidadMinima ?? null,
      etiquetaCantidad: tarifa.value.etiquetaCantidad ?? null,
      etiquetaImporte: tarifa.value.etiquetaImporte ?? null,
      tramos: tarifa.value.tramos,
    })
    // En los escalonados el precio lo calcula la tabla: mandarlo sería un dato que el
    // servidor descarta y que en pantalla parecería la fuente del monto.
    if (esFijo.value) payload.precio = Number(form.value.precio)
    else delete payload.precio
  }

  const r = await abonosStore.save(payload, isEdit.value ? id.value : undefined)
  if (!r.ok) { formError.value = r.message; return }
  toast.success(isEdit.value ? 'Abono actualizado' : 'Abono creado')
  router.replace('/abonos')
}

/** Detalle legible de una fila del historial. */
function detalleHist(h: HistItem): string {
  if (h.tipo === 'cantidad') {
    const salto = `${h.cantidadAnterior ?? '—'} → ${h.cantidadNueva ?? '—'}`
    return h.detalle ? `${salto} · ${h.detalle}` : salto
  }
  if (h.tipo === 'tarifa') return h.detalle || 'Se redefinió la tabla de precios'
  const base = h.tipo === 'porcentaje'
    ? `+${fmtPct(h.porcentaje ?? 0)}%`
    : `Cotiz. ${fmtMoneda(h.cotizacion ?? 0)}${h.precioPesos ? ` · ≈ ${fmtMoneda(h.precioPesos)}` : ''}`
  return h.detalle ? `${base} · ${h.detalle}` : base
}

/** Texto de una fila de la tabla de precios, para el resumen de solo lectura. */
function filaTexto(t: { nombre?: string | null; hastaCantidad?: number | null; hastaImporte?: number | string | null; precio: number | string }): string {
  if (!esFijo.value && tipoActual.value === 'plan') {
    const topes = [
      t.hastaCantidad != null ? `${t.hastaCantidad} ${(abono?.value?.etiquetaCantidad || 'de cantidad').toLowerCase()}` : null,
      t.hastaImporte != null ? `${fmtMoneda(t.hastaImporte)} de ${(abono?.value?.etiquetaImporte || 'importe').toLowerCase()}` : null,
    ].filter(Boolean)
    return topes.length ? `hasta ${topes.join(' y ')}` : 'sin topes'
  }
  return t.hastaCantidad != null ? `hasta ${t.hastaCantidad} ${unidad.value}` : `más de los anteriores`
}

onMounted(async () => {
  await Promise.all([loadOpciones(), loadAbono()])
})
</script>

<template>
  <IonPage>
    <IonHeader class="ion-no-border">
      <IonToolbar class="app-toolbar">
        <IonButtons slot="start" class="lg:hidden"><IonMenuButton /></IonButtons>
      </IonToolbar>
    </IonHeader>
    <IonContent class="page-content">
      <div class="max-w-3xl mx-auto px-5 lg:px-8 py-6 ds-enter overflow-x-hidden">

        <button class="ds-btn-ghost h-8 -ml-2 mb-3" @click="router.back()">
          <IonIcon :icon="chevronBackOutline" class="text-[14px]" />
          Abonos
        </button>

        <header class="flex flex-wrap items-center justify-between gap-3 pb-5">
          <div class="min-w-0">
            <h1 class="text-xl font-semibold tracking-tight text-ink">
              {{ isEdit ? `Editar abono · ${abono?.cliente?.nombre ?? ''}` : 'Nuevo abono' }}
            </h1>
            <p class="mt-0.5 text-sm text-ink-soft">
              El abono se activa cuando el proyecto está terminado. Los inactivos no se facturan ni cuentan en los totales.
            </p>
          </div>
          <button
            v-if="isEdit && abono?.activo && puedeTocarPrecio"
            class="ds-btn-secondary"
            @click="modalActualizar = true"
          >
            <IonIcon :icon="trendingUpOutline" class="text-[15px]" />
            Actualizar precio
          </button>
        </header>

        <form class="ds-card p-5 space-y-4" @submit.prevent="save">
          <div class="grid sm:grid-cols-2 gap-3">
            <div class="min-w-0">
              <label class="ds-label" for="ab-cliente">Cliente</label>
              <select id="ab-cliente" v-model.number="form.clienteId" class="ds-input" required>
                <option :value="0" disabled>Elegí un cliente…</option>
                <option v-for="o in clientes" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </div>
            <div class="min-w-0">
              <label class="ds-label" for="ab-servicio">Servicio</label>
              <select id="ab-servicio" v-model.number="form.servicioId" class="ds-input" required>
                <option :value="0" disabled>Elegí un servicio…</option>
                <option v-for="o in servicios" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </div>
          </div>

          <div>
            <label class="ds-label" for="ab-desc">Descripción / referencia</label>
            <input id="ab-desc" v-model="form.descripcion" class="ds-input" type="text" placeholder="Ej: E-commerce principal" />
            <p class="ds-hint">Para distinguir dos abonos del mismo servicio.</p>
          </div>

          <div class="grid sm:grid-cols-3 gap-3">
            <div class="min-w-0">
              <label class="ds-label" for="ab-moneda">Moneda</label>
              <select
                id="ab-moneda" v-model="form.moneda" class="ds-input"
                :disabled="isEdit && !esFijo" :class="isEdit && !esFijo && 'opacity-60 cursor-not-allowed'"
              >
                <option value="USD">Dólares (USD)</option>
                <option value="ARS">Pesos (ARS)</option>
              </select>
              <p v-if="isEdit && !esFijo" class="ds-hint">
                Los precios de la tabla están en esta moneda: se cambia desde «Cambiar tarifa».
              </p>
            </div>
            <div class="min-w-0">
              <label class="ds-label" for="ab-precio">Precio</label>
              <input
                id="ab-precio" class="ds-input font-mono" type="number"
                :value="precioMostrado" @input="form.precio = ($event.target as HTMLInputElement).value"
                min="0" step="0.01" :required="esFijo && !isEdit" :disabled="isEdit || !esFijo"
                :class="(isEdit || !esFijo) && 'opacity-60 cursor-not-allowed'"
              />
              <p v-if="!esFijo" class="ds-hint">Lo calcula la tabla de precios.</p>
              <p v-else-if="isEdit" class="ds-hint">
                Se cambia con «Actualizar precio», que lo deja en el historial.
              </p>
            </div>
            <div class="min-w-0">
              <label class="ds-label" for="ab-periodo">Actualizar cada (meses)</label>
              <input id="ab-periodo" v-model.number="form.periodoMeses" class="ds-input font-mono" type="number" min="1" required />
            </div>
          </div>

          <!-- ── Tarifa: editable en el alta, resumen + modal en la edición ── -->
          <section class="rounded-lg border border-line p-4">
            <template v-if="!isEdit">
              <TarifaEditor v-model="tarifa" :moneda="form.moneda" @calculada="calculada = $event" />
            </template>

            <template v-else>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2 min-w-0">
                  <span class="ds-badge-neutral">{{ ETIQUETA_TIPO[abono?.tipo ?? 'fijo'] }}</span>
                  <span class="tnum text-sm font-medium text-ink">{{ fmtMoneda(abono?.precio ?? 0, form.moneda) }}</span>
                </div>
                <button
                  v-if="puedeTocarPrecio" type="button" class="ds-btn-ghost h-8"
                  @click="modalTarifa = true"
                >
                  <IonIcon :icon="pricetagsOutline" class="text-[14px]" />
                  Cambiar tarifa
                </button>
              </div>

              <!-- Cantidad: lo ÚNICO del formulario que mueve el monto. -->
              <div v-if="esPorUsuario" class="mt-3 sm:max-w-xs">
                <label class="ds-label" for="ab-cantidad">
                  {{ abono?.etiquetaCantidad || 'Usuarios' }} contratados
                </label>
                <input
                  id="ab-cantidad" v-model.number="form.cantidad" class="ds-input font-mono"
                  type="number" min="0" step="1"
                />
                <p class="ds-hint">
                  Al guardar se recalcula el precio y queda registrado en el historial.
                  <template v-if="abono?.cantidadMinima">
                    Mínimo facturable: {{ abono.cantidadMinima }}.
                  </template>
                </p>
              </div>

              <ul v-if="abono?.tramos?.length" class="mt-3 space-y-1">
                <li
                  v-for="t in abono.tramos" :key="t.id"
                  class="flex flex-wrap items-baseline justify-between gap-x-3 text-xs"
                  :class="t.contratado ? 'text-ink font-medium' : 'text-ink-soft'"
                >
                  <span class="min-w-0">
                    <template v-if="t.nombre">{{ t.nombre }} · </template>{{ filaTexto(t) }}
                    <span v-if="t.contratado" class="ds-badge-ok ml-1">contratada</span>
                  </span>
                  <span class="tnum shrink-0">
                    {{ fmtMoneda(t.precio, form.moneda) }}<template v-if="esPorUsuario"> c/u</template>
                  </span>
                </li>
              </ul>
            </template>
          </section>

          <div class="grid sm:grid-cols-2 gap-3">
            <div class="min-w-0">
              <label class="ds-label" for="ab-inicio">Fecha de inicio</label>
              <input id="ab-inicio" v-model="form.fechaInicio" class="ds-input" type="date" required />
            </div>
            <div class="min-w-0">
              <label class="ds-label" for="ab-forma">Forma de facturación</label>
              <select id="ab-forma" v-model.number="form.formaFacturacionId" class="ds-input">
                <option :value="0">— Sin especificar —</option>
                <option v-for="o in formas" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </div>
          </div>

          <div>
            <label class="ds-label" for="ab-obs">Observaciones</label>
            <textarea id="ab-obs" v-model="form.observaciones" class="ds-input !h-auto min-h-[64px] py-2" rows="2"></textarea>
          </div>

          <label class="flex items-center gap-2 text-sm text-ink cursor-pointer select-none">
            <input v-model="form.activo" type="checkbox" class="accent-[#0F7660]" />
            Abono activo (se factura y cuenta en los totales)
          </label>

          <p v-if="formError" class="ds-error" role="alert">{{ formError }}</p>

          <footer class="flex flex-wrap justify-end gap-2 pt-1">
            <button type="button" class="ds-btn-secondary" @click="router.back()">Cancelar</button>
            <button type="submit" class="ds-btn-primary" :disabled="!canSave || abonosStore.saving">
              {{ abonosStore.saving ? 'Guardando…' : (isEdit ? 'Guardar cambios' : 'Crear abono') }}
            </button>
          </footer>
        </form>

        <!-- Historial de actualizaciones -->
        <section v-if="isEdit && historial.length" class="mt-6">
          <h2 class="text-sm font-semibold text-ink mb-2">Historial de actualizaciones</h2>
          <div class="ds-card overflow-x-auto">
            <table class="ds-table">
              <thead>
                <tr><th>Fecha</th><th>Tipo</th><th>Anterior</th><th>Nuevo</th><th>Detalle</th><th>Usuario</th></tr>
              </thead>
              <tbody>
                <tr v-for="h in historial" :key="h.id">
                  <td class="tnum text-ink-soft">{{ fmtFecha(h.fecha) }}</td>
                  <td><span class="ds-badge-neutral">{{ TITULO_HIST[h.tipo] }}</span></td>
                  <td class="tnum text-ink-soft">{{ fmtMoneda(h.precioAnterior, h.moneda) }}</td>
                  <td class="tnum font-medium text-ink">{{ fmtMoneda(h.precioNuevo, h.moneda) }}</td>
                  <td class="text-ink-soft text-xs">{{ detalleHist(h) }}</td>
                  <td class="text-ink-soft text-xs">{{ h.user ? `${h.user.name} ${h.user.lastName}` : '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <ActualizarPreciosModal
        v-if="abono"
        :open="modalActualizar"
        :ids="[abono.id]"
        :hay-ars="abono.moneda === 'ARS'"
        :hay-usd="abono.moneda === 'USD'"
        @close="modalActualizar = false"
        @applied="loadAbono()"
      />
      <TarifaModal
        v-if="abono"
        :open="modalTarifa"
        :abono="abono"
        @close="modalTarifa = false"
        @applied="loadAbono()"
      />
    </IonContent>
  </IonPage>
</template>

<style scoped>
.page-content { --background: rgb(var(--s-canvas)); }
.app-toolbar { --background: rgb(var(--s-canvas)); --border-width: 0; --min-height: 44px; }
</style>
