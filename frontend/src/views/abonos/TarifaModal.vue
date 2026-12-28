<script setup lang="ts">
/**
 * Modal «Cambiar tarifa»: redefine el tipo de precio y la tabla de un abono existente.
 *
 * Es un camino aparte del formulario a propósito. La tarifa es lo que se negoció con el
 * cliente y moverla cambia lo que se le factura, así que pide `abonos:actualizar-precio`
 * —no `abonos:update`— y deja fila en el historial de precios, igual que «Actualizar precio».
 * Lo que sí se edita en el formulario es la CANTIDAD contratada, que cambia seguido.
 *
 * ⚠️ El guardado es un solo `PUT /abonos/:id/tarifa`: reemplaza la tabla entera, recalcula el
 * precio y escribe la bitácora en UNA transacción. Partirlo en «borrar filas» + «crear filas»
 * dejaría al abono sin tabla de precios si fallara el segundo paso, y un abono sin tabla no
 * se puede facturar.
 */
import { ref, computed, watch } from 'vue'
import { IonIcon } from '@ionic/vue'
import { closeOutline, pricetagsOutline } from 'ionicons/icons'
import { useAbonosStore, type Abono, type Tarifa, type TarifaCalculada } from '@/stores/abonos'
import { useToast } from '@/composables/useToast'
import { useEscapeToClose } from '@/composables/useEscapeToClose'
import { moneda as fmtMoneda } from '@/composables/useFormato'
import TarifaEditor from './TarifaEditor.vue'

const props = defineProps<{ open: boolean; abono: Abono }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'applied'): void }>()

const abonosStore = useAbonosStore()
const toast = useToast()

const isOpen = computed(() => props.open)
useEscapeToClose(isOpen, () => emit('close'))

const tarifa = ref<Tarifa>({ tipo: 'fijo', tramos: [] })
const precioFijo = ref('')
const calculada = ref<TarifaCalculada | null>(null)
const busy = ref(false)
const error = ref('')

/** Arranca siempre desde la tarifa que el abono tiene HOY, para que se vea qué se cambia. */
watch(() => props.open, (open) => {
  if (!open) return
  error.value = ''
  calculada.value = null
  precioFijo.value = String(props.abono.precio ?? '')
  tarifa.value = {
    tipo: props.abono.tipo ?? 'fijo',
    cantidad: props.abono.cantidad ?? null,
    cantidadMinima: props.abono.cantidadMinima ?? null,
    etiquetaCantidad: props.abono.etiquetaCantidad ?? null,
    etiquetaImporte: props.abono.etiquetaImporte ?? null,
    tramos: (props.abono.tramos ?? []).map(t => ({ ...t })),
  }
}, { immediate: true })

const precioAnterior = computed(() => Number(props.abono.precio))

/**
 * Pasar un abono a precio fijo es el único caso en que hace falta escribir el monto: en los
 * otros dos lo calcula la tabla.
 */
const esFijo = computed(() => tarifa.value.tipo === 'fijo')

const puedeGuardar = computed(() => {
  if (busy.value) return false
  if (esFijo.value) return precioFijo.value !== '' && Number(precioFijo.value) >= 0
  return !!calculada.value
})

async function guardar(): Promise<void> {
  busy.value = true
  error.value = ''
  const payload: Tarifa = esFijo.value
    ? { tipo: 'fijo', precio: Number(precioFijo.value), tramos: [] }
    : { ...tarifa.value }
  const r = await abonosStore.saveTarifa(props.abono.id, payload)
  busy.value = false
  if (!r.ok) { error.value = r.message; return }
  toast.success('Tarifa actualizada')
  emit('applied')
  emit('close')
}
</script>

<template>
  <Teleport defer to="ion-app">
    <div v-if="open" class="ds-modal-backdrop">
      <div class="ds-modal !max-w-2xl ds-enter" role="dialog" aria-modal="true" aria-label="Cambiar tarifa">
        <header class="flex items-center justify-between px-5 h-12 border-b border-line sticky top-0 bg-surface z-10">
          <div class="flex items-center gap-2 min-w-0">
            <IonIcon :icon="pricetagsOutline" class="text-[16px] text-accent-ink shrink-0" />
            <h2 class="text-sm font-semibold text-ink truncate">
              Cambiar tarifa · {{ abono.cliente?.nombre ?? `Abono ${abono.id}` }}
            </h2>
          </div>
          <button
            class="grid place-items-center w-7 h-7 rounded-md text-ink-faint hover:bg-surface-2 hover:text-ink shrink-0"
            aria-label="Cerrar" @click="emit('close')"
          >
            <IonIcon :icon="closeOutline" class="text-[17px]" />
          </button>
        </header>

        <div class="p-5">
          <p class="text-xs text-ink-soft mb-4">
            Redefinir la tarifa recalcula el precio, queda registrado en el historial y
            <strong>reinicia el período de actualización</strong>, porque es una revisión del precio.
          </p>

          <TarifaEditor
            v-model="tarifa"
            :moneda="abono.moneda"
            :precio-actual="precioAnterior"
            @calculada="calculada = $event"
          />

          <div v-if="esFijo" class="mt-4">
            <label class="ds-label" for="tm-precio">Precio ({{ abono.moneda }})</label>
            <input id="tm-precio" v-model="precioFijo" class="ds-input font-mono" type="number" min="0" step="0.01" />
            <p class="ds-hint">
              Hoy se factura {{ fmtMoneda(precioAnterior, abono.moneda) }}.
              Al pasar a precio fijo se borra la tabla de precios del abono.
            </p>
          </div>

          <p v-if="error" class="ds-error" role="alert">{{ error }}</p>

          <footer class="flex flex-wrap justify-end gap-2 mt-5">
            <button type="button" class="ds-btn-secondary" @click="emit('close')">Cancelar</button>
            <button type="button" class="ds-btn-primary" :disabled="!puedeGuardar" @click="guardar">
              {{ busy ? 'Guardando…' : 'Guardar tarifa' }}
            </button>
          </footer>
        </div>
      </div>
    </div>
  </Teleport>
</template>
