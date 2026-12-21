<script setup lang="ts">
/**
 * Configuración → Conector de Claude.
 *
 * ⚠️ Esto cambió de naturaleza al pasar a OAuth (2026-12-18) y conviene no leerlo con el
 * modelo mental anterior. Antes acá se CREABAN conectores: cada uno traía un token dentro de
 * una URL que había que copiar en el momento porque no se podía volver a ver.
 *
 * Ahora la URL es **pública y la misma para todos** — no hay nada que guardar con cuidado.
 * Lo que identifica a cada persona es la autorización que concede al conectarse, con su
 * cuenta, y lo que esta pantalla administra es **qué autorizaciones siguen vivas**.
 *
 * El cambio no es cosmético: con el token en la URL, un conector agregado a una organización
 * de Claude quedaba disponible para TODOS sus miembros con la credencial de quien lo generó.
 */
import { ref, onMounted } from 'vue'
import { IonIcon } from '@ionic/vue'
import { copyOutline, checkmarkOutline, trashOutline } from 'ionicons/icons'
import api from '@/services/api'
import { useToast } from '@/composables/useToast'
import { fecha as fmtFecha } from '@/composables/useFormato'

interface Acceso {
  id: number
  nombre: string
  desde: string
  ultimoUsoAt: string
  expiraAt: string
}

const toast = useToast()
const url = ref('')
const accesos = ref<Acceso[]>([])
const cargando = ref(true)
const copiado = ref(false)

async function cargar(): Promise<void> {
  cargando.value = true
  try {
    // ⚠️ DOS niveles: axios entrega el cuerpo en `data`, y ese cuerpo es el envelope del
    // sistema (`{ success, code, message, data }`), así que el payload está en `data.data`.
    // Leer `data.accesos` da `undefined`, y un `undefined.length` en el template mata el
    // render DESPUÉS del encabezado: se ve el título y el resto en blanco, sin que la
    // pantalla diga nada. `vue-tsc` no lo agarra porque la respuesta de axios no está tipada.
    const { data } = await api.get('/oauth/conector')
    url.value = data.data?.url ?? ''
    // El `?? []` no es paranoia: lo que decide si esta pantalla se ve es que nunca llegue un
    // `undefined` a `.length`.
    accesos.value = data.data?.accesos ?? []
  } catch {
    toast.error('No se pudo cargar el conector')
  } finally {
    cargando.value = false
  }
}

async function copiar(): Promise<void> {
  try {
    await navigator.clipboard.writeText(url.value)
    copiado.value = true
    setTimeout(() => { copiado.value = false }, 1800)
  } catch {
    toast.error('No se pudo copiar')
  }
}

async function revocar(a: Acceso): Promise<void> {
  try {
    await api.delete(`/oauth/conector/${a.id}`)
    toast.success('Acceso revocado')
    await cargar()
  } catch {
    toast.error('No se pudo revocar')
  }
}

onMounted(cargar)
</script>

<template>
  <section class="space-y-5">
    <div>
      <h2 class="text-sm font-semibold text-ink">Conector de Claude</h2>
      <p class="mt-1 text-sm text-ink-soft">
        Conectá Claude al Sistema Interno. Vas a entrar con tu cuenta y Claude va a poder hacer
        exactamente lo que vos podés hacer: ni más, ni menos que lo que permite tu rol.
      </p>
    </div>

    <div v-if="cargando" class="ds-skeleton h-24"></div>

    <template v-else>
      <div class="ds-card p-4">
        <span class="ds-label">URL del conector</span>
        <div class="flex items-center gap-2 mt-1">
          <input :value="url" readonly class="ds-input font-mono text-xs flex-1 min-w-0" @focus="($event.target as HTMLInputElement).select()" />
          <button class="ds-btn-secondary h-10 shrink-0" @click="copiar">
            <IonIcon :icon="copiado ? checkmarkOutline : copyOutline" class="text-[14px] mr-1" />
            {{ copiado ? 'Copiada' : 'Copiar' }}
          </button>
        </div>
        <p class="ds-hint mt-2">
          Pegala en Claude como <strong>conector personalizado</strong>. Te va a pedir que inicies
          sesión acá y que autorices el acceso. No es un secreto: es la misma para todo el equipo,
          y lo que te identifica es tu autorización.
        </p>
      </div>

      <div>
        <h3 class="text-sm font-medium text-ink mb-2">Accesos autorizados</h3>

        <div v-if="!accesos.length" class="ds-card px-5 py-8 text-center">
          <p class="text-sm text-ink-soft">Todavía no autorizaste ningún cliente.</p>
          <p class="text-xs text-ink-faint mt-1">Cuando conectes Claude con la URL de arriba, va a aparecer acá.</p>
        </div>

        <div v-else class="ds-card divide-y divide-line-soft">
          <div v-for="a in accesos" :key="a.id" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div class="min-w-0">
              <p class="text-sm font-medium text-ink truncate">{{ a.nombre }}</p>
              <p class="text-2xs text-ink-faint">
                Autorizado el {{ fmtFecha(a.desde) }} · última renovación {{ fmtFecha(a.ultimoUsoAt) }}
              </p>
            </div>
            <button class="ds-btn-danger h-8 shrink-0" @click="revocar(a)">
              <IonIcon :icon="trashOutline" class="text-[13px] mr-1" /> Revocar
            </button>
          </div>
        </div>

        <p class="ds-hint mt-2">
          Revocar corta el acceso en el acto. Si volvés a conectar desde Claude, se crea uno nuevo.
          Lo mismo pasa si te cambian el rol: el acceso cambia con él, sin tener que reconectar.
        </p>
      </div>
    </template>
  </section>
</template>
