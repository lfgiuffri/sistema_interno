<script setup lang="ts">
/**
 * Conector de Claude — tokens personales para el MCP remoto (solo lectura).
 *
 * El MCP del sistema corre en la máquina de cada uno (ver `docs/mcp.md`), y eso no se cambia:
 * no agrega superficie pública y las credenciales no salen de ahí. Esta pantalla existe por
 * una excepción concreta: **Claude Duet corre en la nube** y no puede alcanzar un proceso
 * local, así que para que lo vea hace falta una URL.
 *
 * Lo que se reparte acá es de **solo lectura**: ninguna herramienta que escriba se publica por
 * ese camino. Y es **por persona**: el conector ve exactamente lo que el rol de su dueño
 * permite ver, ni más ni menos.
 *
 * ⚠️ El token se muestra UNA sola vez. En la base vive hasheado, igual que los del agente de
 * monitoreo, así que no hay forma de recuperarlo: si se pierde, se revoca y se crea otro.
 */
import { ref, onMounted } from 'vue'
import { IonIcon, alertController } from '@ionic/vue'
import { copyOutline, trashOutline, addOutline, linkOutline } from 'ionicons/icons'
import api from '@/services/api'
import { useToast } from '@/composables/useToast'
import { fecha as fmtFecha } from '@/composables/useFormato'

interface Conector {
  id: number
  nombre: string
  ultimoUsoAt: string | null
  revocadoAt: string | null
  createdAt: string
}

const toast = useToast()
const conectores = ref<Conector[]>([])
const cargando = ref(false)
const creando = ref(false)
const nombre = ref('')
/** La URL recién creada. Se muestra hasta que la persona cierre el aviso: no se puede volver a ver. */
const urlNueva = ref('')

async function cargar(): Promise<void> {
  cargando.value = true
  try {
    const { data } = await api.get('/mcp/conector')
    conectores.value = data.data.conectores
  } catch {
    toast.error('No se pudieron cargar los conectores')
  } finally {
    cargando.value = false
  }
}

async function crear(): Promise<void> {
  if (creando.value) return
  creando.value = true
  try {
    const { data } = await api.post('/mcp/conector', { nombre: nombre.value.trim() || 'Claude' })
    urlNueva.value = data.data.url
    nombre.value = ''
    await cargar()
  } catch (e: unknown) {
    toast.error((e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? 'No se pudo crear')
  } finally {
    creando.value = false
  }
}

async function copiar(): Promise<void> {
  await navigator.clipboard.writeText(urlNueva.value)
  toast.success('URL copiada')
}

async function revocar(c: Conector): Promise<void> {
  const alert = await alertController.create({
    backdropDismiss: false,
    header: 'Revocar conector',
    message: `«${c.nombre}» deja de funcionar al instante y no se puede volver a activar. `
      + 'Si lo estabas usando en Claude, vas a tener que crear otro y cambiar la URL allá.',
    buttons: [
      { text: 'Cancelar', role: 'cancel' },
      {
        text: 'Revocar',
        role: 'destructive',
        handler: async () => {
          try {
            await api.delete(`/mcp/conector/${c.id}`)
            toast.success('Conector revocado')
            await cargar()
          } catch { toast.error('No se pudo revocar') }
        },
      },
    ],
  })
  await alert.present()
}

onMounted(cargar)
</script>

<template>
  <section>
    <h2 class="text-base font-semibold text-ink mb-1">Conector de Claude</h2>
    <p class="ds-hint mb-4">
      Para usar el Sistema Interno desde <strong>Claude Duet</strong>, que corre en la nube.
      Es de <strong>solo lectura</strong>: puede consultar, nunca modificar. Y ve exactamente lo
      que tu rol te permite ver.
      <br />
      Si usás Claude Code o Claude Desktop en tu computadora, no necesitás esto: ahí va el MCP
      local, que sí puede operar.
    </p>

    <!-- La URL recién creada: se muestra una vez y punto. -->
    <div v-if="urlNueva" class="ds-card p-4 mb-4 border-l-4" style="border-left-color: rgb(var(--s-accent))">
      <p class="font-medium text-ink mb-1">Copiá esta URL ahora</p>
      <p class="ds-hint mb-2">
        No se puede volver a ver. Pegala en Claude Duet → Ajustes → Conectores. Si la perdés,
        revocá este conector y creá otro.
      </p>
      <div class="flex gap-2 items-center">
        <code class="flex-1 text-2xs bg-surface-2 rounded-md px-2 py-1.5 overflow-x-auto whitespace-nowrap">{{ urlNueva }}</code>
        <button type="button" class="ds-btn-secondary shrink-0" @click="copiar">
          <IonIcon :icon="copyOutline" class="text-[14px]" /> Copiar
        </button>
      </div>
      <button type="button" class="ds-btn-ghost mt-2 text-xs" @click="urlNueva = ''">Ya la guardé</button>
    </div>

    <!-- Alta -->
    <div class="flex flex-wrap gap-2 items-end mb-4">
      <label class="min-w-0">
        <span class="ds-label">Nombre</span>
        <input
          v-model="nombre" class="ds-input h-9" maxlength="80"
          placeholder="Duet" @keyup.enter="crear"
        />
      </label>
      <button type="button" class="ds-btn-primary h-9" :disabled="creando" @click="crear">
        <IonIcon :icon="addOutline" class="text-[14px]" />
        {{ creando ? 'Creando…' : 'Crear conector' }}
      </button>
    </div>

    <!-- Listado -->
    <div v-if="cargando" class="ds-skeleton h-20"></div>
    <p v-else-if="!conectores.length" class="ds-hint">Todavía no creaste ninguno.</p>
    <div v-else class="ds-card divide-y divide-line-soft">
      <div v-for="c in conectores" :key="c.id" class="flex items-center gap-3 px-3 h-12">
        <IonIcon :icon="linkOutline" class="text-[15px] text-ink-faint shrink-0" />
        <div class="flex-1 min-w-0">
          <p class="text-sm text-ink truncate">{{ c.nombre }}</p>
          <p class="text-2xs text-ink-faint">
            Creado {{ fmtFecha(c.createdAt) }} ·
            <!-- «¿esto todavía se usa?» es la pregunta justo antes de revocar algo viejo. -->
            {{ c.ultimoUsoAt ? `último uso ${fmtFecha(c.ultimoUsoAt)}` : 'nunca se usó' }}
          </p>
        </div>
        <span v-if="c.revocadoAt" class="ds-badge-neutral shrink-0">Revocado</span>
        <button
          v-else type="button" class="row-action hover:!text-danger shrink-0"
          title="Revocar" :aria-label="`Revocar ${c.nombre}`" @click="revocar(c)"
        >
          <IonIcon :icon="trashOutline" class="text-[15px]" />
        </button>
      </div>
    </div>
  </section>
</template>
