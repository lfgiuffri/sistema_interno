<script setup lang="ts">
/**
 * Pantalla de consentimiento del conector MCP (OAuth).
 *
 * Llega acá un redirect de Claude. La persona ya está logueada (lo exige el guard) y lo
 * único que decide es si le concede a ese cliente el acceso de SU cuenta.
 *
 * ⚠️ Lo que se muestra es lo que importa para decidir, y nada más: QUIÉN pide, ADÓNDE va el
 * acceso (el host del redirect) y CON QUÉ cuenta se va a conceder. El alcance real no lo fija
 * esta pantalla ni el scope: lo fija el ROL de la persona, y por eso se dice explícitamente
 * en vez de listar permisos que darían una idea equivocada de estar eligiendo algo.
 *
 * ⚠️ El `pedido` es un JWT firmado por el backend y se reenvía TAL CUAL. Acá no se puede
 * alterar el cliente ni el redirect: si se tocara, la firma deja de validar y el backend lo
 * rechaza. Por eso la pantalla puede ser tonta sin ser insegura.
 */
import { ref, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { IonPage, IonContent } from '@ionic/vue'
import api from '@/services/api'

interface Pedido {
  clientName: string
  scope: string
  destino: string
  usuario: { username: string; nombre: string }
}

const route = useRoute()
const pedido = ref<Pedido | null>(null)
const ticket = String(route.query.pedido || '')
const cargando = ref(true)
const error = ref('')
const enviando = ref<'' | 'acepta' | 'rechaza'>('')

onMounted(async () => {
  if (!ticket) {
    error.value = 'Falta el pedido de autorización. Volvé a conectar el conector desde Claude.'
    cargando.value = false
    return
  }
  try {
    const { data } = await api.get('/oauth/pedido', { params: { pedido: ticket } })
    pedido.value = data
  } catch (e: unknown) {
    const r = e as { response?: { data?: { error_description?: string } } }
    error.value = r.response?.data?.error_description
      || 'No se pudo leer el pedido. Volvé a conectar el conector desde Claude.'
  } finally {
    cargando.value = false
  }
})

/**
 * Manda la decisión y sale hacia donde diga el backend.
 * @param acepta Si concede el acceso.
 */
async function decidir(acepta: boolean): Promise<void> {
  if (enviando.value) return
  enviando.value = acepta ? 'acepta' : 'rechaza'
  try {
    const { data } = await api.post('/oauth/authorize/decidir', { pedido: ticket, acepta })
    // Salida del SPA hacia el redirect del cliente: es un dominio ajeno (claude.ai o el
    // loopback de Claude Code), así que va por `location` y no por el router.
    window.location.href = data.redirect
  } catch (e: unknown) {
    const r = e as { response?: { data?: { error_description?: string } } }
    error.value = r.response?.data?.error_description || 'No se pudo completar la autorización.'
    enviando.value = ''
  }
}
</script>

<template>
  <IonPage>
    <IonContent class="page-content">
      <div class="min-h-full flex items-center justify-center px-5 py-10">
        <div class="w-full max-w-md">

          <div v-if="cargando" class="ds-card p-6">
            <div class="ds-skeleton h-5 w-2/3 mb-3"></div>
            <div class="ds-skeleton h-4 w-full mb-2"></div>
            <div class="ds-skeleton h-4 w-1/2"></div>
          </div>

          <div v-else-if="error" class="ds-card p-6">
            <h1 class="text-base font-semibold text-ink">No se pudo autorizar</h1>
            <p class="mt-2 text-sm text-ink-soft">{{ error }}</p>
            <router-link to="/panel" class="ds-btn-secondary mt-5 inline-flex">Ir al sistema</router-link>
          </div>

          <div v-else-if="pedido" class="ds-card p-6">
            <h1 class="text-base font-semibold text-ink">Autorizar el acceso de Claude</h1>
            <p class="mt-1.5 text-sm text-ink-soft">
              <strong class="text-ink">{{ pedido.clientName }}</strong> quiere leer y operar el
              Sistema Interno en tu nombre.
            </p>

            <dl class="mt-5 space-y-3 text-sm">
              <div class="flex justify-between gap-4">
                <dt class="text-ink-faint">Tu cuenta</dt>
                <dd class="text-ink font-medium text-right">{{ pedido.usuario.nombre }}</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-ink-faint">El acceso va a</dt>
                <dd class="text-ink font-mono text-xs text-right break-all">{{ pedido.destino }}</dd>
              </div>
            </dl>

            <p class="mt-5 text-xs text-ink-faint leading-relaxed">
              Claude va a ver exactamente lo que ves vos: ni más ni menos que lo que permite tu rol.
              Si mañana te cambian los permisos, el acceso cambia con ellos. Podés cortarlo cuando
              quieras desde Configuración → Conector de Claude.
            </p>

            <div class="mt-6 flex flex-wrap gap-2">
              <button class="ds-btn-primary flex-1" :disabled="!!enviando" @click="decidir(true)">
                {{ enviando === 'acepta' ? 'Autorizando…' : 'Autorizar' }}
              </button>
              <button class="ds-btn-secondary flex-1" :disabled="!!enviando" @click="decidir(false)">
                Cancelar
              </button>
            </div>
          </div>

        </div>
      </div>
    </IonContent>
  </IonPage>
</template>

<style scoped>
.page-content { --background: rgb(var(--s-canvas)); }
</style>
