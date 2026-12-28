<script setup lang="ts">
/**
 * Editor de la TARIFA de un abono: el tipo de precio y su tabla.
 *
 * Lo usan el alta (embebido en el formulario) y el modal de «Cambiar tarifa». Es el mismo
 * componente en los dos lugares a propósito: son la misma decisión —cómo se calcula lo que se
 * le cobra al cliente— y dos editores distintos terminarían validando cosas distintas.
 *
 * ⚠️ **El precio no se calcula acá.** Cada cambio le pregunta al servidor
 * (`POST /abonos/tarifa/calcular`), que es donde vive la regla: escalonado PLANO (15 usuarios
 * con «hasta 20 → USD 8» pagan 15 × 8, no una suma por tramos), el mínimo como piso de
 * facturación y el redondeo grueso solo en pesos. Reimplementarlo en TypeScript es cómo la
 * pantalla terminaría mostrando un número y la base guardando otro.
 */
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { IonIcon } from '@ionic/vue'
import { addOutline, closeOutline } from 'ionicons/icons'
import { useAbonosStore, ETIQUETA_TIPO, type Tarifa, type TipoAbono, type AbonoTramo, type TarifaCalculada } from '@/stores/abonos'
import { moneda as fmtMoneda } from '@/composables/useFormato'

const props = defineProps<{
  modelValue: Tarifa
  moneda: 'ARS' | 'USD'
  /** Qué precio tiene hoy el abono, para mostrar la comparación. Omitir en el alta. */
  precioActual?: number | null
}>()
const emit = defineEmits<{
  (e: 'update:modelValue', v: Tarifa): void
  (e: 'calculada', v: TarifaCalculada | null): void
}>()

const abonosStore = useAbonosStore()
const calculada = ref<TarifaCalculada | null>(null)
const errorCalculo = ref('')
const calculando = ref(false)

const tipo = computed<TipoAbono>(() => props.modelValue.tipo)
const esPorUsuario = computed(() => tipo.value === 'por_usuario')
const esPlan = computed(() => tipo.value === 'plan')
const unidad = computed(() => (props.modelValue.etiquetaCantidad || 'usuarios').toLowerCase())

/** Aplica un parche al modelo sin mutarlo (v-model con objeto). */
function set(parche: Partial<Tarifa>): void {
  emit('update:modelValue', { ...props.modelValue, ...parche })
}

/**
 * Cambiar de tipo arranca la tabla de cero.
 *
 * Conservar las filas del tipo anterior dejaría variantes sin nombre o tramos con topes de
 * importe que ese tipo no mira: filas que se ven cargadas y el servidor rechaza o ignora.
 */
function cambiarTipo(nuevo: TipoAbono): void {
  if (nuevo === tipo.value) return
  const base: Tarifa = { ...props.modelValue, tipo: nuevo, tramos: [] }
  if (nuevo === 'por_usuario') {
    base.tramos = [{ hastaCantidad: null, precio: '' }]
  } else if (nuevo === 'plan') {
    base.tramos = [{ nombre: '', hastaCantidad: null, hastaImporte: null, precio: '', contratado: true }]
  }
  emit('update:modelValue', base)
}

function agregarFila(): void {
  const fila: AbonoTramo = esPlan.value
    ? { nombre: '', hastaCantidad: null, hastaImporte: null, precio: '', contratado: false }
    : { hastaCantidad: null, precio: '' }
  set({ tramos: [...props.modelValue.tramos, fila] })
}

function quitarFila(i: number): void {
  set({ tramos: props.modelValue.tramos.filter((_, idx) => idx !== i) })
}

function editarFila(i: number, parche: Partial<AbonoTramo>): void {
  set({ tramos: props.modelValue.tramos.map((t, idx) => (idx === i ? { ...t, ...parche } : t)) })
}

/** La variante contratada es UNA: marcar una desmarca las demás. */
function contratar(i: number): void {
  set({ tramos: props.modelValue.tramos.map((t, idx) => ({ ...t, contratado: idx === i })) })
}

/** Un input numérico vacío es `null` («sin tope», «sin cargar»), nunca 0. */
function numeroONull(v: string): number | null {
  return v === '' || v === null ? null : Number(v)
}

let temporizador: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(temporizador))

/**
 * Recalcula con un respiro: se dispara en cada tecla de la tabla y sin la espera serían
 * decenas de llamadas por fila cargada.
 */
watch(
  () => [props.modelValue, props.moneda] as const,
  () => {
    clearTimeout(temporizador)
    if (tipo.value === 'fijo') {
      calculada.value = null
      errorCalculo.value = ''
      emit('calculada', null)
      return
    }
    calculando.value = true
    temporizador = setTimeout(async () => {
      const r = await abonosStore.calcularTarifa(props.modelValue, props.moneda)
      calculando.value = false
      calculada.value = r.ok ? (r.data ?? null) : null
      errorCalculo.value = r.ok ? '' : r.message
      emit('calculada', calculada.value)
    }, 400)
  },
  { deep: true, immediate: true },
)

const diferencia = computed(() => {
  if (!calculada.value || props.precioActual == null) return null
  const delta = calculada.value.precio - props.precioActual
  if (delta === 0) return null
  return delta
})
</script>

<template>
  <div class="space-y-4">
    <div>
      <label class="ds-label" for="tf-tipo">Tipo de precio</label>
      <select
        id="tf-tipo" class="ds-input"
        :value="tipo"
        @change="cambiarTipo(($event.target as HTMLSelectElement).value as TipoAbono)"
      >
        <option v-for="(etiqueta, clave) in ETIQUETA_TIPO" :key="clave" :value="clave">{{ etiqueta }}</option>
      </select>
      <p class="ds-hint">
        <template v-if="tipo === 'fijo'">Un precio por mes, escrito a mano.</template>
        <template v-else-if="esPorUsuario">Un precio por unidad que depende de cuántas tenga el cliente.</template>
        <template v-else>Variantes negociadas con este cliente; el abono tiene una contratada.</template>
      </p>
    </div>

    <!-- ── Por usuario: cantidad, mínimo y etiqueta ── -->
    <div v-if="esPorUsuario" class="grid sm:grid-cols-3 gap-3">
      <div class="min-w-0">
        <label class="ds-label" for="tf-etiqueta">¿Qué se cuenta?</label>
        <input
          id="tf-etiqueta" class="ds-input" type="text" maxlength="40" placeholder="Usuarios"
          :value="modelValue.etiquetaCantidad ?? ''"
          @input="set({ etiquetaCantidad: ($event.target as HTMLInputElement).value || null })"
        />
        <p class="ds-hint">Usuarios, sitios, conexiones…</p>
      </div>
      <div class="min-w-0">
        <label class="ds-label" for="tf-cantidad">Cantidad contratada</label>
        <input
          id="tf-cantidad" class="ds-input font-mono" type="number" min="0" step="1"
          :value="modelValue.cantidad ?? ''"
          @input="set({ cantidad: numeroONull(($event.target as HTMLInputElement).value) })"
        />
      </div>
      <div class="min-w-0">
        <label class="ds-label" for="tf-minimo">Mínimo facturable</label>
        <input
          id="tf-minimo" class="ds-input font-mono" type="number" min="0" step="1" placeholder="sin mínimo"
          :value="modelValue.cantidadMinima ?? ''"
          @input="set({ cantidadMinima: numeroONull(($event.target as HTMLInputElement).value) })"
        />
        <p class="ds-hint">Se cobra por este número aunque el cliente tenga menos.</p>
      </div>
    </div>

    <!-- ── Plan: qué miden sus topes ── -->
    <div v-if="esPlan" class="grid sm:grid-cols-2 gap-3">
      <div class="min-w-0">
        <label class="ds-label" for="tf-etq-cant">La columna «cantidad» mide</label>
        <input
          id="tf-etq-cant" class="ds-input" type="text" maxlength="40" placeholder="Pedidos por mes"
          :value="modelValue.etiquetaCantidad ?? ''"
          @input="set({ etiquetaCantidad: ($event.target as HTMLInputElement).value || null })"
        />
      </div>
      <div class="min-w-0">
        <label class="ds-label" for="tf-etq-imp">La columna «importe» mide</label>
        <input
          id="tf-etq-imp" class="ds-input" type="text" maxlength="40" placeholder="Facturación mensual"
          :value="modelValue.etiquetaImporte ?? ''"
          @input="set({ etiquetaImporte: ($event.target as HTMLInputElement).value || null })"
        />
      </div>
    </div>

    <!-- ── La tabla de precios ── -->
    <div v-if="esPorUsuario || esPlan">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
        <span class="ds-label !mb-0">{{ esPlan ? 'Variantes del plan' : 'Precio por tramo' }}</span>
        <button type="button" class="ds-btn-ghost h-8" @click="agregarFila">
          <IonIcon :icon="addOutline" class="text-[14px]" />
          Agregar fila
        </button>
      </div>

      <!-- Encabezados solo en pantallas anchas: en el celular cada campo lleva su etiqueta. -->
      <div
        class="hidden sm:grid gap-2 px-1 pb-1 text-[11px] uppercase tracking-wide text-ink-soft"
        :class="esPlan ? 'grid-cols-[1.4fr_1fr_1.2fr_1fr_auto_auto]' : 'grid-cols-[1fr_1fr_auto]'"
      >
        <span v-if="esPlan">Variante</span>
        <span>{{ esPlan ? (modelValue.etiquetaCantidad || 'Cantidad') : `Hasta cuántos ${unidad}` }}</span>
        <span v-if="esPlan">{{ modelValue.etiquetaImporte || 'Importe' }}</span>
        <span>{{ esPlan ? 'Precio' : `Precio por ${unidad.replace(/s$/, '')}` }}</span>
        <span v-if="esPlan">Contratada</span>
        <span class="sr-only">Quitar</span>
      </div>

      <div class="space-y-2">
        <div
          v-for="(t, i) in modelValue.tramos" :key="i"
          class="grid gap-2 items-end rounded-md border border-line p-2 sm:p-0 sm:border-0"
          :class="esPlan ? 'sm:grid-cols-[1.4fr_1fr_1.2fr_1fr_auto_auto]' : 'sm:grid-cols-[1fr_1fr_auto]'"
        >
          <div v-if="esPlan" class="min-w-0">
            <span class="ds-label sm:hidden">Variante</span>
            <input
              class="ds-input" type="text" maxlength="60" placeholder="Básico"
              :aria-label="`Nombre de la variante ${i + 1}`"
              :value="t.nombre ?? ''" @input="editarFila(i, { nombre: ($event.target as HTMLInputElement).value })"
            />
          </div>

          <div class="min-w-0">
            <span class="ds-label sm:hidden">{{ esPlan ? (modelValue.etiquetaCantidad || 'Cantidad') : `Hasta cuántos ${unidad}` }}</span>
            <input
              class="ds-input font-mono" type="number" min="1" step="1" placeholder="sin tope"
              :aria-label="`Tope de cantidad de la fila ${i + 1}`"
              :value="t.hastaCantidad ?? ''"
              @input="editarFila(i, { hastaCantidad: numeroONull(($event.target as HTMLInputElement).value) })"
            />
          </div>

          <div v-if="esPlan" class="min-w-0">
            <span class="ds-label sm:hidden">{{ modelValue.etiquetaImporte || 'Importe' }}</span>
            <input
              class="ds-input font-mono" type="number" min="0" step="0.01" placeholder="sin tope"
              :aria-label="`Tope de importe de la fila ${i + 1}`"
              :value="t.hastaImporte ?? ''"
              @input="editarFila(i, { hastaImporte: numeroONull(($event.target as HTMLInputElement).value) })"
            />
          </div>

          <div class="min-w-0">
            <span class="ds-label sm:hidden">{{ esPlan ? 'Precio' : `Precio por ${unidad.replace(/s$/, '')}` }} ({{ moneda }})</span>
            <input
              class="ds-input font-mono" type="number" min="0" step="0.01"
              :aria-label="`Precio de la fila ${i + 1}`"
              :value="t.precio" @input="editarFila(i, { precio: ($event.target as HTMLInputElement).value })"
            />
          </div>

          <label v-if="esPlan" class="flex items-center gap-2 text-sm text-ink cursor-pointer select-none h-10 px-1">
            <input
              type="radio" name="tf-contratada" class="accent-[#0F7660]"
              :aria-label="`Marcar la variante ${i + 1} como contratada`"
              :checked="!!t.contratado" @change="contratar(i)"
            />
            <span class="sm:hidden">Es la contratada</span>
          </label>

          <button
            type="button" class="ds-btn-ghost h-10 w-full sm:w-10 justify-center shrink-0"
            :disabled="modelValue.tramos.length <= 1"
            :aria-label="`Quitar la fila ${i + 1}`"
            @click="quitarFila(i)"
          >
            <IonIcon :icon="closeOutline" class="text-[16px]" />
            <!-- En el celular las filas son tarjetas apiladas y una «×» suelta no dice a qué
                 pertenece; en escritorio la columna ya está rotulada por su encabezado. -->
            <span class="sm:hidden">Quitar fila</span>
          </button>
        </div>
      </div>

      <p v-if="!esPlan" class="ds-hint mt-2">
        Dejá el tope vacío en la última fila para que cubra cualquier cantidad por encima.
        El precio del tramo se aplica a <strong>todos</strong> los {{ unidad }}, no por escalones.
      </p>
    </div>

    <!-- ── Lo que va a salir ── -->
    <div v-if="esPorUsuario || esPlan" class="rounded-md border border-line bg-surface-2 px-3 py-2.5" data-testid="tarifa-resultado">
      <template v-if="errorCalculo">
        <p class="ds-error !mt-0" role="alert">{{ errorCalculo }}</p>
      </template>
      <template v-else-if="calculada">
        <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <span class="text-xs text-ink-soft">{{ calculada.detalle }}</span>
          <span class="tnum text-base font-semibold text-ink" :class="calculando && 'opacity-50'">
            {{ fmtMoneda(calculada.precio, calculada.moneda) }}
            <span v-if="calculada.moneda === 'USD'" class="text-xs font-normal text-ink-soft">
              ≈ {{ fmtMoneda(calculada.precioPesos) }}
            </span>
          </span>
        </div>
        <p v-if="diferencia !== null" class="mt-1 text-xs text-ink-soft">
          Hoy se factura {{ fmtMoneda(precioActual ?? 0, calculada.moneda) }} ·
          <span :class="diferencia > 0 ? 'text-warn' : 'text-accent'">
            {{ diferencia > 0 ? '+' : '' }}{{ fmtMoneda(diferencia, calculada.moneda) }}
          </span>
        </p>
      </template>
      <p v-else class="text-xs text-ink-soft">Completá la tabla para ver el precio.</p>
    </div>
  </div>
</template>
