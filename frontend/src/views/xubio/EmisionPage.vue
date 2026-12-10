<script setup lang="ts">
/**
 * Xubio — vista previa y EMISIÓN de la facturación mensual.
 *
 * Muestra, abono por abono, el comprobante exacto que se le mandaría a Xubio, y recién después
 * permite emitirlo. El orden es la protección: **no hay forma de emitir sin haber armado antes
 * la vista previa de ese mismo lote** (`previewVigente`), y cambiar la selección o el período
 * la invalida. Emitir lo que no se miró es exactamente el accidente que esta pantalla evita.
 *
 * Existe porque Xubio no tiene ambiente de pruebas y un comprobante mal emitido no se edita:
 * hay que hacer una nota de crédito, y para entonces el número fiscal ya salió. Ésta es la
 * única instancia donde el error sale gratis, así que muestra el payload COMPLETO —incluidos
 * los campos que nadie mira, como el punto de venta o el centro de costo de cada línea— en vez
 * de un resumen tranquilizador.
 *
 * Si falta mapear algo, el backend responde 409 y acá se ve como un cartel que se queda, no
 * como un toast: no poder facturar es el estado de la pantalla, no un aviso pasajero.
 */
import { computed, ref, watch } from 'vue'
import {
  IonPage, IonHeader, IonToolbar, IonTitle, IonContent, IonButtons, IonMenuButton,
  onIonViewWillEnter,
} from '@ionic/vue'
import { useXubioStore } from '@/stores/xubio'
import { useAbonosStore } from '@/stores/abonos'
import { useMeStore } from '@/stores/me'
import { useEscapeToClose } from '@/composables/useEscapeToClose'
import { useToast } from '@/composables/useToast'

const store = useXubioStore()
const abonos = useAbonosStore()
const me = useMeStore()

const hoy = new Date()
const anio = ref(hoy.getFullYear())
const mes = ref(hoy.getMonth() + 1)
const seleccion = ref<Set<number>>(new Set())
const filtroForma = ref<number | ''>('')
const abiertos = ref<Set<number>>(new Set())

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']

const confirmando = ref(false)
const toast = useToast()

const puedeVer = computed(() => me.can('xubio:read'))
/**
 * Emitir es una capability APARTE de leer: crea comprobantes fiscales en el ERP real y no se
 * puede deshacer. Quien prepara el mapeo no necesariamente es quien aprieta el botón.
 */
const puedeEmitir = computed(() => me.can('xubio:emitir'))

/**
 * ¿La vista previa que está en pantalla corresponde EXACTAMENTE a lo que está seleccionado?
 *
 * Sin esto, alguien podía previsualizar un abono, tildar otros cinco y emitir seis
 * comprobantes que nunca miró. Se compara el conjunto de abonos y el período, no la cantidad:
 * destildar uno y tildar otro deja el mismo número y un lote distinto.
 */
const previewVigente = computed(() => {
  const p = store.preview
  if (!p) return false
  if (p.periodo.anio !== anio.value || p.periodo.mes !== mes.value) return false
  const previstos = new Set(p.comprobantes.flatMap((c) => c.lineas.map((l) => l.abonoId)))
  return previstos.size === seleccion.value.size && [...seleccion.value].every((id) => previstos.has(id))
})

useEscapeToClose(confirmando, () => { confirmando.value = false })

/** Solo los ACTIVOS: un abono pausado no se factura. */
const activos = computed(() => abonos.rows.filter((a) => a.activo))

const visibles = computed(() => (filtroForma.value === ''
  ? activos.value
  : activos.value.filter((a) => a.formaFacturacionId === filtroForma.value)))

/** Las formas presentes en los abonos, para el filtro. Salen de los DATOS, no de una lista fija. */
const formas = computed(() => {
  const m = new Map<number, string>()
  for (const a of activos.value) {
    if (a.formaFacturacionId) m.set(a.formaFacturacionId, a.formaFacturacion?.nombre ?? `Forma ${a.formaFacturacionId}`)
  }
  return [...m.entries()].map(([id, nombre]) => ({ id, nombre }))
})

const moneda = (n: number): string =>
  n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2 })

function alternar(id: number): void {
  const s = new Set(seleccion.value)
  if (s.has(id)) s.delete(id); else s.add(id)
  seleccion.value = s
}

function todos(): void {
  seleccion.value = new Set(visibles.value.map((a) => a.id))
}

function ninguno(): void {
  seleccion.value = new Set()
}

function alternarComprobante(i: number): void {
  const s = new Set(abiertos.value)
  if (s.has(i)) s.delete(i); else s.add(i)
  abiertos.value = s
}

async function previsualizar(): Promise<void> {
  await store.cargarPreview([...seleccion.value], anio.value, mes.value)
}

/**
 * Emite de verdad. El modal de confirmación se cierra ANTES de la llamada: dejarlo abierto
 * invitaría a un segundo clic sobre una operación que ya salió.
 */
async function emitir(): Promise<void> {
  confirmando.value = false
  const ok = await store.emitir([...seleccion.value], anio.value, mes.value)
  if (!ok) { toast.error(store.errorEmision); return }
  const r = store.emision?.resumen
  if (r?.emitidos) toast.success(`Se emitieron ${r.emitidos} comprobante(s) en Xubio.`)
  // Lo emitido ya no se vuelve a emitir: la vista previa de ese lote dejó de tener sentido.
  seleccion.value = new Set()
}

// Cambiar el período invalida la vista previa que está en pantalla, igual que cambiar la
// selección: lo que se emite tiene que ser lo que se miró.
watch([anio, mes], () => { if (store.preview) store.preview = null })

/**
 * Carga los abonos activos.
 *
 * ⚠️ **No se puede gatear por `me.can()` acá y salir temprano.** `onIonViewWillEnter` corre
 * antes de que el store `me` termine de resolver `GET /me`, así que en una carga en frío la
 * capability todavía es `false`, el fetch no sale nunca y la pantalla queda con la lista vacía
 * y sin ningún error — parecía que no había abonos activos. Se espera a que el contexto esté
 * listo y recién ahí se decide.
 */
async function cargarAbonos(): Promise<void> {
  if (!me.loaded) await me.loadContext()
  if (!puedeVer.value) return
  await abonos.fetchAll({ activo: 'true' })
}

onIonViewWillEnter(cargarAbonos)
</script>

<template>
  <IonPage>
    <IonHeader>
      <IonToolbar>
        <IonButtons slot="start"><IonMenuButton /></IonButtons>
        <IonTitle>Emisión en Xubio</IonTitle>
      </IonToolbar>
    </IonHeader>

    <IonContent class="ion-padding">
      <div class="max-w-5xl mx-auto overflow-x-hidden">
        <div v-if="!puedeVer" class="ds-card p-4">
          <p class="text-ink">Te falta la capability <code>xubio:read</code> para ver esta pantalla.</p>
        </div>

        <template v-else>
          <p class="ds-hint mb-4">
            Primero armá el comprobante y revisalo; recién ahí se puede emitir. Un comprobante
            mal emitido <strong>no se edita</strong>: se corrige con una nota de crédito y para
            entonces el número fiscal ya salió.
          </p>

          <!-- ───────── Selección ───────── -->
          <section class="ds-card p-4 mb-4">
            <div class="flex flex-wrap items-end gap-3 mb-3">
              <label class="min-w-0">
                <span class="ds-label">Período</span>
                <div class="flex gap-2">
                  <select v-model.number="mes" class="ds-input">
                    <option v-for="(m, i) in MESES" :key="m" :value="i + 1">{{ m }}</option>
                  </select>
                  <input v-model.number="anio" type="number" class="ds-input w-24" min="2000" max="2100" />
                </div>
              </label>
              <label class="min-w-0">
                <span class="ds-label">Forma de facturación</span>
                <select v-model="filtroForma" class="ds-input">
                  <option value="">Todas</option>
                  <option v-for="f in formas" :key="f.id" :value="f.id">{{ f.nombre }}</option>
                </select>
              </label>
              <div class="flex gap-2 flex-wrap">
                <button type="button" class="ds-btn-secondary" @click="todos">Seleccionar todos</button>
                <button type="button" class="ds-btn-ghost" @click="ninguno">Ninguno</button>
              </div>
            </div>

            <div v-if="abonos.loading" class="ds-skeleton h-24" />
            <div v-else-if="!visibles.length" class="ds-hint">No hay abonos activos con ese filtro.</div>
            <div v-else class="ds-card overflow-x-auto max-h-80 overflow-y-auto">
              <table class="ds-table min-w-[620px]">
                <thead>
                  <tr>
                    <th class="w-10"></th>
                    <th class="whitespace-nowrap">Cliente</th>
                    <th class="whitespace-nowrap">Abono</th>
                    <th class="whitespace-nowrap">Forma</th>
                    <th class="whitespace-nowrap text-right">Precio</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="a in visibles" :key="a.id">
                    <td>
                      <input
                        type="checkbox" :checked="seleccion.has(a.id)"
                        :aria-label="`Incluir ${a.cliente?.nombre} ${a.descripcion}`"
                        @change="alternar(a.id)"
                      />
                    </td>
                    <td class="truncate">{{ a.cliente?.nombre }}</td>
                    <td class="truncate text-ink-soft">{{ a.descripcion || a.servicio?.nombre }}</td>
                    <td class="text-ink-soft whitespace-nowrap">{{ a.formaFacturacion?.nombre ?? '—' }}</td>
                    <td class="text-right tnum whitespace-nowrap">{{ a.moneda }} {{ a.precio }}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div class="flex flex-wrap items-center gap-3 mt-3">
              <button
                type="button" class="ds-btn-primary"
                :disabled="!seleccion.size || store.cargandoPreview"
                @click="previsualizar"
              >
                {{ store.cargandoPreview ? 'Armando…' : `Ver qué se mandaría (${seleccion.size})` }}
              </button>
              <span class="ds-hint">Esto no emite nada.</span>
            </div>
          </section>

          <!-- ───────── El portón ───────── -->
          <section v-if="store.errorPreview" class="ds-card p-4 mb-4 border-l-4" style="border-left-color: rgb(var(--s-danger))">
            <div class="flex items-center gap-2 mb-1">
              <span class="ds-badge-danger">No se puede facturar</span>
            </div>
            <p class="text-ink">{{ store.errorPreview }}</p>
          </section>

          <!-- ───────── El resultado ───────── -->
          <section v-if="store.preview" class="mb-4">
            <div class="ds-card p-4 mb-3">
              <div class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span><span class="ds-label">Comprobantes</span> <strong class="tnum">{{ store.preview.totales.comprobantes }}</strong></span>
                <span><span class="ds-label">Líneas</span> <strong class="tnum">{{ store.preview.totales.lineas }}</strong></span>
                <span><span class="ds-label">Neto</span> <strong class="tnum">{{ moneda(store.preview.totales.gravado) }}</strong></span>
                <span><span class="ds-label">IVA</span> <strong class="tnum">{{ moneda(store.preview.totales.impuestos) }}</strong></span>
                <span><span class="ds-label">Total</span> <strong class="tnum text-accent">{{ moneda(store.preview.totales.total) }}</strong></span>
              </div>
              <!-- Un monto convertido sin decir a qué cambio no se puede verificar. -->
              <p class="ds-hint mt-2">
                Los montos en dólares se convirtieron a ${{ store.preview.cotizacion }} y se redondearon
                al múltiplo de {{ store.preview.redondeo }}. Fecha del comprobante: {{ store.preview.fecha }}.
              </p>
            </div>

            <div v-for="(c, i) in store.preview.comprobantes" :key="`${c.clienteId}-${c.formaId}`" class="ds-card p-4 mb-3">
              <div class="flex flex-wrap items-baseline justify-between gap-2">
                <div class="min-w-0">
                  <h3 class="font-medium text-ink truncate">{{ c.clienteNombre }}</h3>
                  <p class="ds-hint">
                    {{ c.formaNombre }} · {{ c.lineas.length }} línea(s) ·
                    <code>{{ c.payload.externalId }}</code>
                  </p>
                  <!-- Cómo se va a emitir: el endpoint depende del modo de numeración del
                       punto de venta, y si no es electrónico la factura queda SIN CAE. -->
                  <p class="ds-hint">
                    Punto de venta <strong>{{ c.puntoVentaNombre ?? '—' }}</strong> ·
                    <template v-if="c.numeroDocumento">
                      número <strong>{{ c.numeroDocumento }}</strong>
                      <span class="opacity-70">(lo pone el sistema, letra por {{ c.numeroOrigen }}; se recalcula al emitir)</span>
                    </template>
                    <template v-else-if="c.numeroFalta">
                      <strong class="text-danger">sin número</strong>: {{ c.numeroFalta }}
                    </template>
                    <template v-else>el número lo asigna Xubio</template> ·
                    <template v-if="c.pideCae">se le pide el CAE a ARCA</template>
                    <!-- No es una alarma: estos puntos de venta no facturan electrónicamente
                         con Xubio, y así salen las 47 facturas que ya tienen cargadas. -->
                    <template v-else>este punto de venta no factura electrónicamente con Xubio</template>
                  </p>
                </div>
                <strong class="tnum">{{ moneda(c.totales.total) }}</strong>
              </div>

              <div class="ds-card overflow-x-auto mt-3">
                <table class="ds-table min-w-[720px]">
                  <thead>
                    <tr>
                      <th class="whitespace-nowrap">Descripción</th>
                      <th class="whitespace-nowrap">Producto en Xubio</th>
                      <th class="whitespace-nowrap">Centro de costo</th>
                      <th class="whitespace-nowrap text-right">Neto</th>
                      <th class="whitespace-nowrap text-right">IVA</th>
                      <th class="whitespace-nowrap text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="l in c.lineas" :key="l.abonoId">
                      <td class="truncate">
                        {{ l.descripcion }}
                        <span v-if="l.monedaOrigen === 'USD'" class="block ds-hint">USD {{ l.precioOrigen }}</span>
                      </td>
                      <td class="truncate">
                        {{ l.productoNombre }}
                        <!-- Cómo se eligió importa: «deducido» y «lo fijó alguien» se revisan distinto. -->
                        <span class="block ds-hint">
                          {{ l.via === 'override' ? 'fijado a mano' : 'deducido' }}<template v-if="l.sinIva"> · sin IVA</template>
                        </span>
                      </td>
                      <td class="text-ink-soft truncate">{{ l.centroDeCostoNombre ?? '—' }}</td>
                      <td class="text-right tnum whitespace-nowrap">{{ moneda(l.precio) }}</td>
                      <td class="text-right tnum whitespace-nowrap">{{ l.iva ? moneda(l.iva) : '—' }}</td>
                      <td class="text-right tnum whitespace-nowrap">{{ moneda(l.total) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <button type="button" class="ds-btn-ghost mt-2 text-xs" @click="alternarComprobante(i)">
                {{ abiertos.has(i) ? 'Ocultar' : 'Ver' }} el JSON exacto que viajaría
              </button>
              <pre
                v-if="abiertos.has(i)"
                class="mt-2 p-3 rounded-md bg-surface-2 text-xs overflow-x-auto"
              >{{ JSON.stringify(c.payload, null, 2) }}</pre>
            </div>

            <!-- ───────── Emitir de verdad ───────── -->
            <div class="ds-card p-4 border-l-4" style="border-left-color: rgb(var(--s-danger))">
              <p v-if="!puedeEmitir" class="text-ink">
                Te falta la capability <code>xubio:emitir</code> para emitir. Podés revisar la vista
                previa y pedirle a alguien que la tenga que la emita.
              </p>
              <template v-else-if="!previewVigente">
                <p class="text-ink">
                  La selección cambió desde que armaste esta vista previa. Volvé a armarla antes de
                  emitir: lo que sale tiene que ser lo que miraste.
                </p>
              </template>
              <template v-else>
                <p class="text-ink mb-3">
                  Se van a crear <strong>{{ store.preview.totales.comprobantes }}</strong> comprobante(s)
                  en Xubio por <strong class="tnum">{{ moneda(store.preview.totales.total) }}</strong>.
                  Esto <strong>no se puede deshacer</strong>.
                </p>
                <button
                  type="button" class="ds-btn-danger"
                  :disabled="store.emitiendo"
                  @click="confirmando = true"
                >
                  {{ store.emitiendo ? 'Emitiendo…' : 'Emitir en Xubio' }}
                </button>
              </template>
            </div>
          </section>

          <!-- ───────── Qué pasó con cada comprobante ───────── -->
          <section v-if="store.emision" class="ds-card p-4 mb-4">
            <h2 class="text-base font-semibold text-ink mb-2">Resultado de la emisión</h2>
            <div class="flex flex-wrap gap-x-6 gap-y-1 text-sm mb-3">
              <span><span class="ds-label">Emitidos</span> <strong class="tnum">{{ store.emision.resumen.emitidos }}</strong></span>
              <!-- Aparte de «emitidos» a propósito: la factura existe pero sin CAE no vale. -->
              <span v-if="store.emision.resumen.sinCae">
                <span class="ds-label">Sin CAE</span>
                <strong class="tnum">{{ store.emision.resumen.sinCae }}</strong>
              </span>
              <span><span class="ds-label">Omitidos</span> <strong class="tnum">{{ store.emision.resumen.omitidos }}</strong></span>
              <span><span class="ds-label">Errores</span> <strong class="tnum">{{ store.emision.resumen.errores }}</strong></span>
              <span v-if="store.emision.resumen.dudosos">
                <span class="ds-label">Sin confirmar</span>
                <strong class="tnum">{{ store.emision.resumen.dudosos }}</strong>
              </span>
              <span><span class="ds-label">Total</span> <strong class="tnum text-accent">{{ moneda(store.emision.resumen.total) }}</strong></span>
            </div>

            <!-- El aviso de la facturación interna va aparte: la emisión pudo salir bien y el
                 registro no, y confundirlos haría pensar que no se facturó. -->
            <p v-if="store.emision.facturacion.aviso" class="ds-hint mb-3">
              {{ store.emision.facturacion.aviso }}
            </p>

            <div class="ds-card overflow-x-auto">
              <table class="ds-table min-w-[680px]">
                <thead>
                  <tr>
                    <th class="whitespace-nowrap">Cliente</th>
                    <th class="whitespace-nowrap">Estado</th>
                    <th class="whitespace-nowrap">Comprobante</th>
                    <th class="whitespace-nowrap text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in store.emision.resultados" :key="r.externalId">
                    <td class="truncate">
                      {{ r.clienteNombre }}
                      <span class="block ds-hint">{{ r.formaNombre }}</span>
                    </td>
                    <td class="whitespace-nowrap">
                      <span v-if="r.estado === 'emitido'" class="ds-badge-success">Emitido</span>
                      <span v-else-if="r.estado === 'emitido_sin_cae'" class="ds-badge-warning">Emitido · SIN CAE</span>
                      <span v-else-if="r.estado === 'omitido'" class="ds-badge">Omitido</span>
                      <span v-else-if="r.estado === 'dudoso'" class="ds-badge-warning">Sin confirmar</span>
                      <span v-else class="ds-badge-danger">Error</span>
                      <span v-if="r.motivo" class="block ds-hint whitespace-normal max-w-md">{{ r.motivo }}</span>
                    </td>
                    <td class="whitespace-nowrap">
                      {{ r.numeroDocumento ?? '—' }}
                      <span v-if="r.cae" class="block ds-hint">CAE {{ r.cae }}</span>
                    </td>
                    <td class="text-right tnum whitespace-nowrap">{{ moneda(r.total) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>
      </div>
    </IonContent>

    <!-- Segundo paso deliberado. No cierra por el fondo (regla de la casa): se sale por
         «Cancelar» o con Escape. Nombra los clientes en vez de contarlos: «4 comprobantes»
         no alcanza para darse cuenta de que uno no iba. -->
    <Teleport defer to="ion-app">
      <div v-if="confirmando && store.preview" class="ds-modal-backdrop">
        <div class="ds-modal max-w-lg" role="dialog" aria-modal="true" aria-label="Confirmar emisión en Xubio">
          <h2 class="text-base font-semibold text-ink mb-1">Emitir en Xubio</h2>
          <p class="text-sm text-ink-soft mb-3">
            Se van a crear comprobantes en la empresa real de Xubio. <strong>No se pueden
            anular desde acá</strong>: un error se corrige con una nota de crédito.
          </p>

          <ul class="ds-card p-3 mb-3 max-h-56 overflow-y-auto text-sm">
            <li
              v-for="c in store.preview.comprobantes" :key="`${c.clienteId}-${c.formaId}`"
              class="flex justify-between gap-3 py-0.5 min-w-0"
            >
              <span class="truncate">{{ c.clienteNombre }} <span class="text-ink-soft">· {{ c.formaNombre }}</span></span>
              <span class="tnum whitespace-nowrap">{{ moneda(c.totales.total) }}</span>
            </li>
          </ul>

          <p class="text-sm text-ink mb-4">
            Total: <strong class="tnum">{{ moneda(store.preview.totales.total) }}</strong> ·
            Período {{ MESES[store.preview.periodo.mes - 1] }} {{ store.preview.periodo.anio }}
          </p>

          <footer class="flex justify-end gap-2">
            <button type="button" class="ds-btn-secondary" @click="confirmando = false">Cancelar</button>
            <button type="button" class="ds-btn-danger" @click="emitir">Sí, emitir</button>
          </footer>
        </div>
      </div>
    </Teleport>
  </IonPage>
</template>
