<script setup lang="ts">
/**
 * Facturación mensual: vista previa → facturar. **Una sola operación que también emite en
 * Xubio.**
 *
 * Antes eran dos trabajos: facturar acá y después cargar todo a mano en el ERP, con una
 * pantalla aparte —«Cambios para el ERP»— cuyo único propósito era no perder el hilo entre los
 * dos. Esa pantalla desapareció porque el paso manual desapareció.
 *
 * Por eso la vista previa muestra **dos cosas distintas y no hay que confundirlas**:
 *  - lo que se registra acá: una fila por ABONO, al precio en pesos (neto);
 *  - lo que se le manda a Xubio: una factura por CLIENTE + FORMA, con IVA.
 *
 * Los totales no coinciden y está bien: el interno es neto y el de Xubio lleva el IVA. Se
 * muestran los dos con su etiqueta justamente para que nadie los lea como un descuadre.
 *
 * ⚠️ **Si Xubio no puede emitir, no se factura.** Es la decisión que hace que unificar sirva:
 * un abono rechazado queda sin facturar y se reintenta, en vez de dejar el sistema y el ERP
 * contando cosas distintas. El botón se apaga y el cartel dice qué falta.
 */
import { ref, computed, watch } from 'vue'
import { IonIcon } from '@ionic/vue'
import { closeOutline, receiptOutline } from 'ionicons/icons'
import { useAbonosStore, type XubioPreview } from '@/stores/abonos'
import { useToast } from '@/composables/useToast'
import { useEscapeToClose } from '@/composables/useEscapeToClose'
import { moneda as fmtMoneda, MESES } from '@/composables/useFormato'

const props = defineProps<{ open: boolean; ids: number[] }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'applied'): void }>()

const abonosStore = useAbonosStore()
const toast = useToast()
const isOpen = computed(() => props.open)
useEscapeToClose(isOpen, () => emit('close'))

interface Preview {
  rows: Array<Record<string, unknown>>
  total: number
  aFacturar: number
  yaFacturados: number
  xubio: XubioPreview
}

const hoy = new Date()
const anio = ref(hoy.getFullYear())
const mes = ref(hoy.getMonth() + 1)
const preview = ref<Preview | null>(null)
const busy = ref(false)
const error = ref('')
const verDetalle = ref<number | null>(null)
const resultado = ref<Record<string, unknown> | null>(null)

watch(() => props.open, (open) => {
  if (open) { preview.value = null; resultado.value = null; error.value = ''; void cargarPreview() }
})
watch([anio, mes], () => { if (props.open) void cargarPreview() })

const xubio = computed(() => preview.value?.xubio)
const comprobantes = computed(() => xubio.value?.comprobantes ?? [])

/** Se emite cuando Xubio está disponible y el portón abierto. Si no, se factura sin emitir. */
const vaAEmitir = computed(() => !!xubio.value?.disponible && xubio.value.puedeEmitir !== false)

/**
 * Si Xubio está disponible pero el portón está cerrado, facturar NO puede seguir: el abono
 * quedaría registrado acá y sin comprobante allá, que es justo lo que esto viene a evitar.
 */
const frenado = computed(() => !!xubio.value?.disponible && xubio.value.puedeEmitir === false)

const puedeFacturar = computed(() => !!preview.value?.aFacturar && !frenado.value && !busy.value)

async function cargarPreview(): Promise<void> {
  busy.value = true
  error.value = ''
  try {
    const res = await abonosStore.facturarPreview(props.ids, anio.value, mes.value)
    if (!res.success) { error.value = res.message; return }
    preview.value = res.data
  } catch (e: unknown) {
    error.value = (e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? 'Error al calcular'
  } finally {
    busy.value = false
  }
}

async function aplicar(): Promise<void> {
  if (!puedeFacturar.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await abonosStore.facturarAplicar(props.ids, anio.value, mes.value)
    if (!res.success) { error.value = res.message; return }
    resultado.value = res.data
    const emision = res.data.xubio
    if (emision?.emitido) {
      const r = emision.resumen
      toast.success(`Se facturaron ${res.data.facturados} abono(s) y se emitieron ${r.emitidos} comprobante(s) en Xubio.`)
    } else {
      // Que no se haya emitido NO es un éxito a secas: se dice, y se dice por qué.
      toast.warning(`Se facturaron ${res.data.facturados} abono(s), SIN emitir en Xubio: ${emision?.motivo ?? 'motivo desconocido'}`)
    }
    emit('applied')
  } catch (e: unknown) {
    error.value = (e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? 'Error al facturar'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Teleport defer to="ion-app">
    <div v-if="open" class="ds-modal-backdrop">
      <div class="ds-modal !max-w-3xl ds-enter" role="dialog" aria-modal="true" aria-label="Facturar abonos">
        <header class="flex items-center justify-between px-5 h-12 border-b border-line sticky top-0 bg-surface z-10">
          <div class="flex items-center gap-2">
            <IonIcon :icon="receiptOutline" class="text-[16px] text-accent-ink" />
            <h2 class="text-sm font-semibold text-ink">Facturar · {{ ids.length }} abono(s)</h2>
          </div>
          <button
            class="grid place-items-center w-7 h-7 rounded-md text-ink-faint hover:bg-surface-2 hover:text-ink"
            aria-label="Cerrar" @click="emit('close')"
          >
            <IonIcon :icon="closeOutline" class="text-[17px]" />
          </button>
        </header>

        <div class="p-5">
          <!-- ───────── Período ───────── -->
          <div class="flex gap-3 mb-4">
            <div>
              <label class="ds-label" for="fact-mes">Mes</label>
              <select id="fact-mes" v-model.number="mes" class="ds-input h-9 pr-9">
                <option v-for="(nombre, i) in MESES" :key="i" :value="i + 1">{{ nombre }}</option>
              </select>
            </div>
            <div>
              <label class="ds-label" for="fact-anio">Año</label>
              <input id="fact-anio" v-model.number="anio" class="ds-input h-9 w-24 font-mono" type="number" min="2000" max="2100" />
            </div>
          </div>

          <div v-if="!preview" class="ds-skeleton h-32 w-full"></div>

          <template v-else-if="!resultado">
            <!-- ───────── Lo que se le manda a Xubio ───────── -->
            <section v-if="comprobantes.length" class="mb-4">
              <h3 class="text-xs font-semibold text-ink-soft uppercase tracking-wide mb-2">
                Se emiten {{ comprobantes.length }} factura(s) en Xubio
              </h3>

              <div
                v-for="(c, i) in comprobantes" :key="`${c.clienteNombre}-${c.formaNombre}`"
                class="border border-line rounded-lg p-3 mb-2"
              >
                <div class="flex flex-wrap items-baseline justify-between gap-2">
                  <div class="min-w-0">
                    <p class="font-medium text-ink truncate">{{ c.clienteNombre }}</p>
                    <p class="text-2xs text-ink-faint">
                      {{ c.formaNombre }} · {{ c.puntoVentaNombre ?? '—' }} ·
                      <template v-if="c.numeroDocumento">
                        {{ c.numeroDocumento }} <span class="opacity-70">(letra por {{ c.numeroOrigen }})</span>
                      </template>
                      <template v-else-if="c.numeroFalta">sin número: {{ c.numeroFalta }}</template>
                      <template v-else>el número lo pone Xubio</template>
                      <template v-if="!c.pideCae"> · sin CAE</template>
                    </p>
                  </div>
                  <strong class="tnum text-ink">{{ fmtMoneda(c.totales.total) }}</strong>
                </div>

                <table class="ds-table mt-2">
                  <tbody>
                    <tr v-for="l in c.lineas" :key="l.abonoId">
                      <td class="truncate">
                        {{ l.descripcion }}
                        <span class="block text-2xs text-ink-faint">
                          {{ l.productoNombre }}
                          <template v-if="l.monedaOrigen === 'USD'"> · USD {{ l.precioOrigen }}</template>
                        </span>
                      </td>
                      <td class="tnum text-right whitespace-nowrap">{{ fmtMoneda(l.precio) }}</td>
                      <td class="tnum text-right whitespace-nowrap text-ink-faint">
                        {{ l.iva ? `+ ${fmtMoneda(l.iva)} IVA` : 'sin IVA' }}
                      </td>
                    </tr>
                  </tbody>
                </table>

                <button type="button" class="ds-btn-ghost mt-1 text-2xs" @click="verDetalle = verDetalle === i ? null : i">
                  {{ verDetalle === i ? 'Ocultar' : 'Ver' }} el JSON exacto que viaja a Xubio
                </button>
                <pre
                  v-if="verDetalle === i"
                  class="mt-1 p-2 rounded-md bg-surface-2 text-2xs overflow-x-auto"
                >{{ JSON.stringify(c.payload, null, 2) }}</pre>
              </div>

              <!-- Los dos totales, etiquetados: el interno es NETO y el de Xubio lleva IVA.
                   Sin la etiqueta, la diferencia se lee como un error de cálculo. -->
              <p class="ds-hint">
                Neto {{ fmtMoneda(xubio?.totales?.gravado ?? 0) }} +
                IVA {{ fmtMoneda(xubio?.totales?.impuestos ?? 0) }} =
                <strong class="text-ink">{{ fmtMoneda(xubio?.totales?.total ?? 0) }}</strong> a facturar en Xubio.
              </p>
            </section>

            <!-- ───────── El portón ───────── -->
            <section v-if="frenado" class="border-l-4 rounded-lg p-3 mb-4" style="border-left-color: rgb(var(--s-danger))">
              <p class="font-medium text-ink mb-1">No se puede facturar todavía</p>
              <p class="text-sm text-ink-soft">{{ xubio?.motivo }}</p>
              <ul v-if="xubio?.bloqueantes?.length" class="mt-2 text-sm text-ink-soft list-disc pl-5">
                <li v-for="b in xubio.bloqueantes" :key="b.pieza">
                  <strong>{{ b.pieza }}</strong>: {{ b.faltantes.slice(0, 4).join(' · ') }}
                  <template v-if="b.faltantes.length > 4"> y {{ b.faltantes.length - 4 }} más</template>
                </li>
              </ul>
              <p class="ds-hint mt-2">
                Si se facturara igual, el abono quedaría registrado acá y sin factura en Xubio.
              </p>
            </section>

            <!-- ───────── Nada para facturar ───────── -->
            <!-- Sin esto la pantalla queda muda: ni comprobantes, ni portón, ni motivo, y el
                 botón apagado sin explicar por qué. «Ya está todo facturado» es una respuesta,
                 y es la más frecuente cuando alguien reabre el modal para verificar. -->
            <p v-else-if="!preview.aFacturar" class="ds-hint mb-4">
              <strong class="text-ink">No hay nada para facturar en {{ MESES[mes - 1] }} {{ anio }}.</strong>
              <template v-if="preview.yaFacturados">
                Los {{ preview.yaFacturados }} abono(s) seleccionados ya están facturados en este período.
              </template>
            </p>

            <!-- ───────── Se factura sin emitir ───────── -->
            <p v-else-if="!vaAEmitir" class="ds-hint mb-4">
              <strong class="text-ink">Se factura sin emitir en Xubio.</strong> {{ xubio?.motivo }}
            </p>

            <!-- ───────── Lo que se registra acá ───────── -->
            <details class="mb-2">
              <summary class="text-xs text-ink-soft cursor-pointer">
                Detalle por abono ({{ preview.aFacturar }}) · {{ fmtMoneda(preview.total) }} neto
              </summary>
              <div class="border border-line rounded-lg overflow-x-auto mt-2">
                <table class="ds-table">
                  <thead><tr><th>Abono</th><th>Monto</th><th>Estado</th></tr></thead>
                  <tbody>
                    <tr v-for="r in preview.rows" :key="String(r.abonoId)" :class="{ 'opacity-45': r.yaFacturado }">
                      <td>
                        <p class="font-medium text-ink">{{ r.cliente }}</p>
                        <p class="text-2xs text-ink-faint">{{ r.servicio }}{{ r.descripcion ? ` · ${r.descripcion}` : '' }}</p>
                        <!-- Qué se está cobrando en los abonos que no son de precio fijo:
                             sin esto la fila muestra un monto que no se puede verificar
                             contra lo que el cliente tiene contratado. -->
                        <p v-if="r.detalle" class="text-2xs text-ink-soft">{{ r.detalle }}</p>
                      </td>
                      <td class="tnum">{{ fmtMoneda(Number(r.montoPesos)) }}</td>
                      <td>
                        <span v-if="r.yaFacturado" class="ds-badge-neutral">Ya facturado</span>
                        <span v-else class="ds-badge-ok">A facturar</span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </details>

            <p v-if="preview.yaFacturados > 0" class="ds-hint">
              {{ preview.yaFacturados }} abono(s) ya facturado(s) en este período se omiten (no se duplican).
            </p>
          </template>

          <!-- ───────── Resultado ───────── -->
          <section v-else class="border border-line rounded-lg p-3 mb-2">
            <p class="font-medium text-ink mb-2">
              Se facturaron {{ resultado.facturados }} abono(s) · {{ fmtMoneda(Number(resultado.total)) }}
            </p>
            <table v-if="(resultado.xubio as Record<string, unknown>)?.emitido" class="ds-table">
              <tbody>
                <tr v-for="r in ((resultado.xubio as Record<string, any>).resultados as Record<string, any>[])" :key="r.externalId">
                  <td class="truncate">{{ r.clienteNombre }}<span class="block text-2xs text-ink-faint">{{ r.formaNombre }}</span></td>
                  <td>
                    <span v-if="r.estado === 'emitido'" class="ds-badge-ok">{{ r.numeroDocumento ?? 'Emitido' }}</span>
                    <span v-else-if="r.estado === 'emitido_sin_cae'" class="ds-badge-warn">Emitido · sin CAE</span>
                    <span v-else-if="r.estado === 'omitido'" class="ds-badge-neutral">Omitido</span>
                    <span v-else class="ds-badge-danger">{{ r.estado === 'dudoso' ? 'Sin confirmar' : 'Error' }}</span>
                    <span v-if="r.motivo" class="block text-2xs text-ink-faint whitespace-normal">{{ r.motivo }}</span>
                  </td>
                  <td class="tnum text-right whitespace-nowrap">{{ fmtMoneda(Number(r.total)) }}</td>
                </tr>
              </tbody>
            </table>
            <p v-else class="ds-hint">
              No se emitió en Xubio: {{ (resultado.xubio as Record<string, unknown>)?.motivo }}
            </p>
          </section>

          <p v-if="error" class="ds-error" role="alert">{{ error }}</p>

          <footer class="flex justify-end gap-2 mt-5">
            <button type="button" class="ds-btn-secondary" @click="emit('close')">
              {{ resultado ? 'Cerrar' : 'Cancelar' }}
            </button>
            <button
              v-if="!resultado" type="button" class="ds-btn-primary"
              :disabled="!puedeFacturar" @click="aplicar"
            >
              {{ busy ? 'Facturando…' : (vaAEmitir ? `Facturar y emitir · ${MESES[mes - 1]} ${anio}` : `Facturar ${MESES[mes - 1]} ${anio}`) }}
            </button>
          </footer>
        </div>
      </div>
    </div>
  </Teleport>
</template>
