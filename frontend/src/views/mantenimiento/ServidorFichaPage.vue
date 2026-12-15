<script setup lang="ts">
/**
 * Ficha de un servidor: estado actual, evolución de CPU/RAM/disco y bitácora de incidentes.
 *
 * Dos ventanas de tiempo: el detalle fino (últimas horas, una muestra por minuto) y la
 * tendencia diaria (promedio y máximo por día), que sobrevive a la purga de los 30 días.
 */
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  onIonViewWillEnter, onIonViewWillLeave, IonPage, IonContent, IonHeader, IonToolbar,
  IonButtons, IonMenuButton, IonIcon,
} from '@ionic/vue'
import {
  arrowBackOutline, serverOutline, alertCircleOutline, checkmarkCircleOutline,
  layersOutline, rocketOutline,
} from 'ionicons/icons'
import GraficoLinea, { type Serie } from '@/components/dashboard/GraficoLinea.vue'
import IndicadorAutoRefresh from '@/components/shared/IndicadorAutoRefresh.vue'
import { useAutoRefresh } from '@/composables/useAutoRefresh'
import { useMantenimientoStore, type ServidorDetalle } from '@/stores/mantenimiento'
import { useMeStore } from '@/stores/me'
import { useToast } from '@/composables/useToast'
import { fechaHora, fecha as fmtFecha } from '@/composables/useFormato'
import FullglassLanzarModal from '@/components/mantenimiento/FullglassLanzarModal.vue'

const store = useMantenimientoStore()
const meStore = useMeStore()
const toast = useToast()
const route = useRoute()
const router = useRouter()

const id = Number(route.params.id)
const servidor = ref<ServidorDetalle | null>(null)
const cargando = ref(false)
const vista = ref<'fino' | 'diario'>('fino')

/**
 * Trae la ficha.
 * @param silencioso - Refresco automático: sin skeleton, porque la pantalla ya tiene datos.
 */
async function cargar(silencioso = false): Promise<void> {
  if (!silencioso) cargando.value = true
  try {
    const datos = await store.fetchServidor(id)
    // Solo se pisa si vino algo: un error de red no puede vaciar la pantalla.
    if (datos) servidor.value = datos
    else if (silencioso) throw new Error('sin respuesta')
  } finally {
    if (!silencioso) cargando.value = false
  }
}

// Refresco automático al ritmo del agente: reporta una vez por minuto (timer de systemd),
// que es cada cuánto aparece una muestra nueva en el gráfico fino.
const auto = useAutoRefresh(() => cargar(true), {
  intervaloMs: 60_000,
  clave: 'servidorFichaAutoRefresh',
})

/** Etiquetas del eje X según la vista elegida. */
const etiquetas = computed<string[]>(() => {
  if (!servidor.value) return []
  return vista.value === 'fino'
    ? servidor.value.serie.map(p => new Date(p.t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }))
    : servidor.value.serieDiaria.map(p => fmtFecha(p.fecha))
})

const series = computed<Serie[]>(() => {
  if (!servidor.value) return []
  const fuente = vista.value === 'fino' ? servidor.value.serie : servidor.value.serieDiaria
  return [
    { label: 'CPU', data: fuente.map(p => p.cpu) },
    { label: 'RAM', data: fuente.map(p => p.ram) },
    { label: 'Disco', data: fuente.map(p => p.disco) },
  ]
})

const hayDatos = computed(() => (vista.value === 'fino' ? servidor.value?.serie.length : servidor.value?.serieDiaria.length))

/** Etiqueta legible de un tipo de incidente. */
const ETIQUETA_TIPO: Record<string, string> = {
  offline: 'Sin respuesta',
  cpu: 'CPU alta',
  ram: 'Memoria alta',
  disco: 'Disco casi lleno',
}

/** Duración de un incidente ya resuelto. */
function duracion(desde: string, hasta: string | null): string {
  const fin = hasta ? new Date(hasta).getTime() : Date.now()
  const min = Math.max(1, Math.round((fin - new Date(desde).getTime()) / 60000))
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`
}

/**
 * Espacio libre de un montaje, tolerando que el dato no venga.
 * El agente no siempre informa `libreGb` (un montaje pseudo-filesystem como
 * /sys/firmware/efi/efivars reporta 0 o nada), y un `.toFixed()` sobre undefined tira y se
 * lleva puesta la ficha entera. Un guion dice «no hay dato», que es la verdad.
 */
function libreGb(d: { libreGb?: number | null }): string {
  return typeof d.libreGb === 'number' ? `${d.libreGb.toFixed(1)} GB libres` : '—'
}

let loadedOnce = false
onMounted(async () => {
  loadedOnce = true
  await cargar()
  auto.marcarCargado()   // la carga inicial cuenta como actualización
  auto.arrancar()
})
onIonViewWillEnter(() => { if (loadedOnce) { void auto.refrescarAhora(); auto.arrancar() } })
onIonViewWillLeave(() => auto.parar())

/* ── FullGlass: configuración y lanzamiento ───────────────────────────────────────────
 *
 * Configurar y ejecutar son capabilities distintas a propósito: el comando de deploy corre
 * COMO ROOT en el VPS, así que quien lo escribe puede hacer cualquier cosa ahí adentro, y eso
 * no tiene por qué ser lo mismo que apretar el botón.
 */
const modalLanzar = ref(false)
const tipoLanzar = ref<'sql' | 'deploy'>('sql')
const editandoConfig = ref(false)
const guardandoConfig = ref(false)
const form = ref({
  rutaSitios: '/home', claveRama: 'branch',
  comandoDeployProd: '', comandoDeployDev: '', comandoCambiarRama: '',
})

const puedeConfigBd = computed(() => meStore.can('servidores:bd-config'))
const puedeConfigDeploy = computed(() => meStore.can('servidores:deploy-config'))
const puedeSql = computed(() => meStore.can('servidores:bd-ejecutar'))
const puedeDeploy = computed(() => meStore.can('servidores:deploy-ejecutar'))

function abrirConfig(): void {
  if (!servidor.value) return
  form.value = {
    rutaSitios: servidor.value.rutaSitios || '/home',
    claveRama: servidor.value.claveRama || 'branch',
    comandoDeployProd: servidor.value.comandoDeployProd ?? '',
    comandoDeployDev: servidor.value.comandoDeployDev ?? '',
    comandoCambiarRama: servidor.value.comandoCambiarRama ?? '',
  }
  editandoConfig.value = true
}

/**
 * Guarda la configuración. Son DOS llamadas porque son dos capabilities: quien solo tiene una
 * de las dos guarda lo suyo y el resto ni se le muestra.
 */
async function guardarConfig(): Promise<void> {
  if (!servidor.value) return
  guardandoConfig.value = true
  const errores: string[] = []

  if (puedeConfigBd.value) {
    const r = await store.guardarConfigBd(servidor.value.id, form.value.rutaSitios, form.value.claveRama)
    if (!r.ok) errores.push(r.message)
  }
  if (puedeConfigDeploy.value) {
    const r = await store.guardarConfigDeploy(servidor.value.id, {
      // Vacío = borrar el comando. Un deploy que no se puede desconfigurar sería una puerta
      // abierta para siempre.
      comandoDeployProd: form.value.comandoDeployProd.trim() || null,
      comandoDeployDev: form.value.comandoDeployDev.trim() || null,
      comandoCambiarRama: form.value.comandoCambiarRama.trim() || null,
    })
    if (!r.ok) errores.push(r.message)
  }

  guardandoConfig.value = false
  if (errores.length) { toast.error(errores[0]); return }
  toast.success('Configuración guardada')
  editandoConfig.value = false
  await cargar()
}

function lanzar(tipo: 'sql' | 'deploy'): void {
  tipoLanzar.value = tipo
  modalLanzar.value = true
}

</script>
<template>
  <IonPage>
    <IonHeader class="ion-no-border">
      <IonToolbar class="app-toolbar">
        <IonButtons slot="start" class="lg:hidden"><IonMenuButton /></IonButtons>
      </IonToolbar>
    </IonHeader>
    <IonContent class="page-content">
      <div class="max-w-6xl mx-auto px-5 lg:px-8 py-6 ds-enter">

        <button class="flex items-center gap-1.5 text-xs text-ink-faint hover:text-ink transition-colors mb-3" @click="router.push('/mantenimiento/servidores')">
          <IonIcon :icon="arrowBackOutline" class="text-[14px]" /> Servidores
        </button>

        <div v-if="cargando && !servidor" class="space-y-3">
          <div class="ds-skeleton h-20"></div>
          <div class="ds-skeleton h-64"></div>
        </div>

        <template v-if="servidor">
          <header class="flex flex-wrap items-start justify-between gap-3 pb-5">
            <div>
              <h1 class="text-xl font-semibold tracking-tight text-ink flex items-center gap-2">
                <span
                  class="w-2.5 h-2.5 rounded-full"
                  :class="servidor.estado === 'online' ? 'bg-ok' : servidor.estado === 'offline' ? 'bg-danger' : 'bg-ink-faint'"
                ></span>
                {{ servidor.nombre }}
              </h1>
              <p class="mt-0.5 text-sm text-ink-soft font-mono">
                {{ servidor.ip }}<span v-if="servidor.so"> · {{ servidor.so }}</span>
              </p>
            </div>
            <div class="flex items-center gap-2">
              <p class="text-2xs text-ink-faint tnum">
                Último contacto: {{ servidor.ultimoContactoAt ? fechaHora(servidor.ultimoContactoAt) : 'nunca' }}
              </p>
              <IndicadorAutoRefresh :auto="auto" />
            </div>
          </header>
          <!-- ── FullGlass ────────────────────────────────────────────────────────────
               Va ARRIBA de las métricas a propósito: cuando se entra a la ficha de un
               servidor con FullGlass casi siempre es para actualizar las bases o desplegar;
               las estadísticas se miran cuando algo anda mal, que es menos seguido.

               Solo aparece si el servidor está marcado como que lo aloja: en los demás estas
               acciones no existen (y la API también las rechaza). -->
          <section v-if="servidor.tieneFullglass" class="ds-card p-4 mb-5">
            <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
              <div class="min-w-0">
                <h2 class="text-sm font-semibold text-ink">FullGlass</h2>
                <p class="text-2xs text-ink-faint">
                  Las bases de los clientes de este servidor y el despliegue de la aplicación.
                </p>
              </div>
              <button
                v-if="puedeConfigBd || puedeConfigDeploy"
                class="ds-btn-ghost h-8 px-3 text-xs shrink-0" @click="abrirConfig"
              >Configurar</button>
            </div>

            <!-- Las dos acciones del bloque, al tamaño de un botón principal: son el motivo
                 por el que se entra acá. `flex-1` + `min-w` para que en el celular se apilen
                 enteros en vez de quedar dos botones espachurrados. -->
            <div v-if="puedeSql || puedeDeploy" class="flex flex-wrap gap-2 mb-3">
              <button
                v-if="puedeSql"
                class="ds-btn-primary flex-1 min-w-[190px] justify-center"
                @click="lanzar('sql')"
              >
                <IonIcon :icon="layersOutline" class="text-[17px]" />
                Actualizar bases de datos
              </button>
              <button
                v-if="puedeDeploy"
                class="ds-btn-primary flex-1 min-w-[190px] justify-center"
                @click="lanzar('deploy')"
              >
                <IonIcon :icon="rocketOutline" class="text-[17px]" />
                Deploy de FullGlass
              </button>
            </div>

          <div v-if="!editandoConfig" class="space-y-2 text-sm border-t border-line-soft pt-3">
            <p><span class="text-ink-faint">Carpeta que recorre el agente:</span>
              <code class="ml-1 text-ink">{{ servidor.rutaSitios }}</code></p>
            <p v-if="puedeConfigDeploy || puedeDeploy">
              <span class="text-ink-faint">Deploy de producción:</span>
              <code v-if="servidor.comandoDeployProd" class="ml-1 text-ink break-all">{{ servidor.comandoDeployProd }}</code>
              <span v-else class="ml-1 text-ink-faint">sin configurar</span>
            </p>
            <p v-if="puedeConfigDeploy || puedeDeploy">
              <span class="text-ink-faint">Deploy de desarrollo:</span>
              <code v-if="servidor.comandoDeployDev" class="ml-1 text-ink break-all">{{ servidor.comandoDeployDev }}</code>
              <span v-else class="ml-1 text-ink-faint">sin configurar</span>
            </p>
            <p v-if="puedeConfigDeploy || puedeDeploy">
              <span class="text-ink-faint">Cambio de rama:</span>
              <code v-if="servidor.comandoCambiarRama" class="ml-1 text-ink break-all">{{ servidor.comandoCambiarRama }}</code>
              <!-- Vacío es el caso NORMAL, no un pendiente: el script lo distribuye el sistema.
                   Decir «sin configurar» mandaría a configurar algo que no hace falta. -->
              <span v-else class="ml-1 text-ink-faint">script del sistema</span>
            </p>
          </div>

          <form v-else class="space-y-3 border-t border-line-soft pt-3" @submit.prevent="guardarConfig">
            <div v-if="puedeConfigBd">
              <label class="ds-label" for="fg-ruta">Carpeta que recorre el agente</label>
              <input id="fg-ruta" v-model="form.rutaSitios" class="ds-input" placeholder="/home" />
              <p class="ds-hint">
                Una subcarpeta por cliente, cada una con <code>configs/config_site.php</code>.
              </p>
            </div>
            <div v-if="puedeConfigBd">
              <label class="ds-label" for="fg-clave">Clave que indica la rama</label>
              <input id="fg-clave" v-model="form.claveRama" class="ds-input font-mono w-48" placeholder="branch" />
              <p class="ds-hint">
                Dentro del <code>$arrayConfig</code> de cada cliente. De ahí lee el agente si
                está en main o en development.
              </p>
            </div>
            <template v-if="puedeConfigDeploy">
              <div>
                <label class="ds-label" for="fg-prod">Comando de deploy — producción</label>
                <textarea id="fg-prod" v-model="form.comandoDeployProd" rows="2"
                          class="ds-input !h-auto py-2 font-mono text-xs"></textarea>
              </div>
              <div>
                <label class="ds-label" for="fg-dev">Comando de deploy — desarrollo</label>
                <textarea id="fg-dev" v-model="form.comandoDeployDev" rows="2"
                          class="ds-input !h-auto py-2 font-mono text-xs"></textarea>
                <p class="ds-hint">
                  Corren como root en este servidor. Dejalos en blanco para desconfigurarlos.
                </p>
              </div>
              <div>
                <label class="ds-label" for="fg-rama">
                  Comando para cambiar de rama <span class="text-ink-faint font-normal">(opcional)</span>
                </label>
                <textarea id="fg-rama" v-model="form.comandoCambiarRama" rows="2"
                          class="ds-input !h-auto py-2 font-mono text-xs"
                          placeholder="dejalo vacío para usar el script del sistema"></textarea>
                <p class="ds-hint">
                  <strong class="text-ink">Vacío es lo normal:</strong> el agente baja el script
                  del sistema y lo mantiene al día solo, no hay que subir nada al servidor.
                  Completalo solo si este servidor necesita un script propio.
                  <code>{sitio}</code> se reemplaza por la carpeta del cliente y
                  <code>{rama}</code> por <code>main</code> o <code>development</code>; los dos
                  van entrecomillados al ejecutar.
                </p>
              </div>
            </template>
            <footer class="flex justify-end gap-2">
              <button type="button" class="ds-btn-secondary" @click="editandoConfig = false">Cancelar</button>
              <button type="submit" class="ds-btn-primary" :disabled="guardandoConfig">
                {{ guardandoConfig ? 'Guardando…' : 'Guardar' }}
              </button>
            </footer>
          </form>
        </section>


          <!-- Métricas actuales -->
          <section class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
            <div v-for="m in [
              { k: 'cpu', label: 'CPU', valor: servidor.ultima?.cpu, umbral: servidor.umbrales.cpu },
              { k: 'ram', label: 'Memoria', valor: servidor.ultima?.ram, umbral: servidor.umbrales.ram },
              { k: 'disco', label: 'Disco', valor: servidor.ultima?.disco, umbral: servidor.umbrales.disco },
            ]" :key="m.k" class="ds-card px-4 py-3">
              <p class="text-2xs uppercase tracking-wide text-ink-faint">{{ m.label }}</p>
              <p
                class="mt-1 text-lg font-semibold tnum"
                :class="m.valor !== undefined && Number(m.valor) >= m.umbral ? 'text-danger' : 'text-ink'"
              >
                {{ m.valor !== undefined ? `${Number(m.valor).toFixed(1)}%` : '—' }}
              </p>
              <p class="text-2xs text-ink-faint">alerta a partir de {{ m.umbral }}%</p>
            </div>
            <div class="ds-card px-4 py-3">
              <p class="text-2xs uppercase tracking-wide text-ink-faint">Monitoreo</p>
              <p class="mt-1 text-sm font-medium text-ink">{{ servidor.monitorea ? 'Con agente' : 'Solo disponibilidad' }}</p>
              <p class="text-2xs text-ink-faint">
                {{ servidor.monitorea ? 'reporta cada minuto' : `chequeo TCP al puerto ${servidor.puertoChequeo}` }}
              </p>
            </div>
          </section>

          <!-- Detalle de discos -->
          <!--
            `Array.isArray` y no `?.length`: `discos` es una columna JSON y el backend llegó a
            servirla como TEXTO (ver backend/src/libs/jsonColumna.js). Un string tiene `.length`,
            así que la condición daba true, el v-for iteraba CARACTERES y el `.toFixed()` de
            abajo tiraba sobre undefined: la ficha entera dejaba de renderizar por el bloque de
            discos. El arreglo de fondo está en el backend; esto es para que un dato raro se
            lleve puesto como mucho esta tarjeta.
          -->
          <section v-if="Array.isArray(servidor.ultima?.discos) && servidor.ultima.discos.length" class="ds-card p-4 mb-5">
            <h2 class="text-xs font-semibold text-ink mb-2">Discos</h2>
            <div class="space-y-2">
              <div v-for="d in servidor.ultima.discos" :key="d.montaje" class="flex items-center gap-3">
                <span class="font-mono text-2xs text-ink-soft w-32 truncate">{{ d.montaje }}</span>
                <div class="flex-1 h-2 rounded-full bg-surface-2 overflow-hidden">
                  <div
                    class="h-full rounded-full transition-all"
                    :class="d.uso >= servidor.umbrales.disco ? 'bg-danger' : 'bg-accent'"
                    :style="{ width: `${Math.min(100, d.uso)}%` }"
                  ></div>
                </div>
                <span class="tnum text-xs text-ink w-12 text-right">{{ d.uso }}%</span>
                <span class="tnum text-2xs text-ink-faint w-24 text-right">{{ libreGb(d) }}</span>
              </div>
            </div>
          </section>

          <!-- Evolución -->
          <section class="ds-card p-4 mb-5">
            <div class="flex items-center justify-between mb-2">
              <h2 class="text-xs font-semibold text-ink">Evolución</h2>
              <div class="flex gap-1">
                <button
                  v-for="v in [{ k: 'fino', label: 'Últimas horas' }, { k: 'diario', label: 'Por día' }]"
                  :key="v.k"
                  class="px-2.5 h-7 rounded-md text-xs transition-colors"
                  :class="vista === v.k ? 'bg-accent-soft text-accent-ink font-medium' : 'text-ink-soft hover:bg-surface-2'"
                  @click="vista = v.k as 'fino' | 'diario'"
                >
                  {{ v.label }}
                </button>
              </div>
            </div>
            <GraficoLinea v-if="hayDatos" :series="series" :labels="etiquetas" :alto="220" formato="porcentaje" />
            <p v-else class="text-xs text-ink-faint py-10 text-center">
              {{ vista === 'fino' ? 'Todavía no hay métricas: instalá el agente para empezar a medir.' : 'El resumen por día aparece a partir de mañana.' }}
            </p>
          </section>

          <!-- Incidentes -->
          <section>
            <h2 class="text-sm font-semibold text-ink mb-2">Incidentes</h2>
            <div v-if="servidor.incidentes.length" class="ds-card divide-y divide-line-soft">
              <div v-for="i in servidor.incidentes" :key="i.id" class="flex items-center gap-3 px-4 py-2.5">
                <IonIcon
                  :icon="i.resueltoAt ? checkmarkCircleOutline : alertCircleOutline"
                  class="text-[16px] shrink-0"
                  :class="i.resueltoAt ? 'text-ok' : 'text-danger'"
                />
                <div class="min-w-0 flex-1">
                  <p class="text-sm text-ink">
                    {{ ETIQUETA_TIPO[i.tipo] ?? i.tipo }}
                    <span v-if="i.valor" class="text-ink-soft tnum">— {{ i.valor }}% (umbral {{ i.umbral }}%)</span>
                  </p>
                  <p class="text-2xs text-ink-faint">
                    {{ fechaHora(i.createdAt) }} · duró {{ duracion(i.createdAt, i.resueltoAt) }}
                    <span v-if="i.detalle"> · {{ i.detalle }}</span>
                  </p>
                </div>
                <span :class="i.resueltoAt ? 'ds-badge-ok' : 'ds-badge-danger'">
                  {{ i.resueltoAt ? 'Resuelto' : 'Abierto' }}
                </span>
              </div>
            </div>
            <div v-else class="ds-card flex flex-col items-center py-10 text-center">
              <IonIcon :icon="serverOutline" class="text-[18px] text-ink-faint mb-2" />
              <p class="text-sm text-ink">Sin incidentes registrados</p>
            </div>
          </section>

        </template>

        <FullglassLanzarModal
          :open="modalLanzar"
          :servidores="servidor ? [servidor] : []"
          :tipo="tipoLanzar"
          @close="modalLanzar = false"
          @lanzado="router.push('/mantenimiento/ejecuciones')"
        />
      </div>
    </IonContent>
  </IonPage>
</template>

<style scoped>
.page-content { --background: rgb(var(--s-canvas)); }
.app-toolbar { --background: rgb(var(--s-canvas)); --border-width: 0; --min-height: 44px; }
</style>
