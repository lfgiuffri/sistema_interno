<script setup lang="ts">
/**
 * Configuración → Xubio: conectar la integración con el ERP y MAPEAR nuestras entidades
 * contra las suyas.
 *
 * Fase 1: no emite nada. Lo que se hace acá es dejar listo el puente — para emitir UNA
 * factura Xubio exige 25 campos obligatorios en el comprobante y 10 en cada línea, y casi
 * todos son referencias a catálogos suyos.
 *
 * El mapeo se guarda POR SECCIÓN y no por fila: el backend lo aplica en una transacción, y
 * con 56 clientes un guardado por cada cambio serían 56 pedidos. El botón de cada sección se
 * habilita solo si hay algo pendiente de guardar.
 */
import { ref, computed } from 'vue'
import {
  onIonViewWillEnter, IonPage, IonContent, IonHeader, IonToolbar,
  IonButtons, IonMenuButton, IonIcon, alertController,
} from '@ionic/vue'
import {
  linkOutline, checkmarkCircleOutline, alertCircleOutline, refreshOutline,
  unlinkOutline, saveOutline, sparklesOutline,
} from 'ionicons/icons'
import SelectBuscable from '@/components/shared/SelectBuscable.vue'
import { useXubioStore, type TipoMapeo, type OpcionXubio, type FilaMapeo } from '@/stores/xubio'
import { useMeStore } from '@/stores/me'
import { useToast } from '@/composables/useToast'

const store = useXubioStore()
const meStore = useMeStore()
const toast = useToast()

const clientId = ref('')
const secretId = ref('')

/** Cambios pendientes por sección: `{ clientes: { <id>: { campo: valor } } }`. */
const pendientes = ref<Record<TipoMapeo, Record<number, Record<string, unknown>>>>({
  clientes: {}, servicios: {}, areas: {}, formas: {},
})

const puedeConfigurar = computed(() => meStore.can('xubio:config'))
const conectado = computed(() => store.estado?.conectado === true)

onIonViewWillEnter(async () => {
  await store.cargarEstado()
  await store.cargarPreparacion()
  if (conectado.value) await store.cargarMapeo()
})

/** Marca un cambio como pendiente de guardar en su sección. */
/** Los campos que NO son ids de Xubio y por lo tanto no se convierten a número. */
const CAMPOS_BOOLEANOS = ['facturaConIva']

function marcar(tipo: TipoMapeo, id: number, campo: string, valor: unknown): void {
  // Llega number|null del SelectBuscable, o string del <select> de condición de pago.
  // ⚠️ `facturaConIva` va aparte: con el `Number()` de los ids, 'false' daría NaN y 'true'
  // también, y el campo se guardaría como null — o sea, el IVA quedaría sin definir justo
  // cuando alguien lo acaba de elegir.
  const v = CAMPOS_BOOLEANOS.includes(campo)
    ? valor === true || valor === 'true'
    : (valor === '' || valor === null || valor === undefined ? null : Number(valor))
  pendientes.value[tipo][id] = { ...(pendientes.value[tipo][id] ?? {}), [campo]: v }
}

/**
 * Valor del selector de IVA de una forma: el pendiente si lo hay, si no el guardado.
 *
 * ⚠️ La API devuelve el booleano de MariaDB como 0/1, así que se normaliza acá en vez de
 * comparar contra `true`.
 */
function valorFormaIva(fila: Record<string, unknown>): boolean {
  const p = pendientes.value.formas[fila.id as number]?.facturaConIva
  return p !== undefined ? !!p : !!fila.facturaConIva
}

/** Cuántos cambios sin guardar tiene una sección. */
function cuantos(tipo: TipoMapeo): number {
  return Object.keys(pendientes.value[tipo]).length
}

/** Guarda los cambios pendientes de una sección. */
async function guardar(tipo: TipoMapeo): Promise<void> {
  const filas = Object.entries(pendientes.value[tipo]).map(([id, campos]) => ({ id: Number(id), ...campos }))
  const r = await store.guardarMapeo(tipo, filas)
  if (!r.ok) { toast.error(r.message ?? 'No se pudo guardar'); return }
  pendientes.value[tipo] = {}
  toast.success(`${filas.length} ${filas.length === 1 ? 'fila guardada' : 'filas guardadas'}`)
}

/**
 * Aplica las coincidencias ÚNICAS que sugirió el servidor.
 *
 * Solo las únicas: las ambiguas (más de un candidato con el mismo nombre normalizado) las
 * resuelve una persona. Aceptar una ambigua automáticamente es cómo se termina facturando al
 * cliente equivocado. Queda como pendiente, no se guarda solo: la persona revisa y confirma.
 */
function aplicarSugerencias(tipo: 'clientes' | 'servicios'): void {
  const campo = tipo === 'clientes' ? 'xubioClienteId' : 'xubioProductoId'
  const unicas = store.mapeo?.sugerencias?.[tipo]?.unicas ?? []
  for (const s of unicas) marcar(tipo, s.id, campo, s.xubio.id)
  toast.success(`${unicas.length} sugerencia(s) aplicadas. Revisalas y guardá.`)
}

/** Valor a mostrar: el pendiente si lo hay, si no el guardado. */
function valorDe(tipo: TipoMapeo, fila: Record<string, unknown>, campo: string): number | null {
  const p = pendientes.value[tipo][fila.id as number]?.[campo]
  const v = p !== undefined ? p : fila[campo]
  return v == null ? null : Number(v)
}

async function conectar(): Promise<void> {
  const r = await store.guardarCredenciales(clientId.value.trim(), secretId.value.trim())
  if (!r.ok) { toast.error(r.message ?? 'No se pudo guardar'); return }
  clientId.value = ''
  secretId.value = ''
  if (store.estado?.conectado) {
    toast.success('Conectado con Xubio')
    await store.cargarMapeo()
    await store.cargarPreparacion()
  } else {
    toast.error(store.estado?.motivo ?? 'Las credenciales no funcionaron')
  }
}

async function desconectar(): Promise<void> {
  const alerta = await alertController.create({
    header: 'Desconectar Xubio',
    message: 'Se borran las credenciales y la integración deja de funcionar para todo el sistema. El mapeo que ya hiciste se conserva.',
    backdropDismiss: false,
    buttons: [
      { text: 'Cancelar', role: 'cancel' },
      { text: 'Desconectar', role: 'destructive' },
    ],
  })
  await alerta.present()
  const { role } = await alerta.onDidDismiss()
  if (role !== 'destructive') return
  const r = await store.desconectar()
  toast[r.ok ? 'success' : 'error'](r.ok ? 'Desconectado' : (r.message ?? 'No se pudo'))
}

async function guardarGlobal(campo: string, valor: number | null): Promise<void> {
  const r = await store.guardarConfig({ [campo]: valor })
  if (!r.ok) { toast.error(r.message ?? 'No se pudo guardar'); return }
  await store.cargarPreparacion()
}

/**
 * Nombre legible de cada pieza del portón.
 *
 * El backend las nombra con la clave del campo del comprobante de Xubio, que es lo correcto
 * para el que lee el JSON y no para el que mira la pantalla. `productoBase` y `productoLinea`
 * son dos cosas distintas sobre el mismo concepto y es justo lo que hay que distinguir: la
 * primera es un mapeo que se completa acá, la segunda se deduce y puede fallar aunque la
 * primera esté lista.
 */
const ETIQUETA_PIEZA: Record<string, string> = {
  cliente: 'Cliente',
  productoBase: 'Producto base (del servicio)',
  productoLinea: 'Producto de cada línea (deducido)',
  centroDeCosto: 'Centro de costo',
  puntoVenta: 'Punto de venta',
  condicionDePago: 'Condición de pago',
  servicioSinArea: 'Servicio sin área',
  listaDePrecio: 'Lista de precio',
  vendedor: 'Vendedor',
  deposito: 'Depósito',
  provinciaCliente: 'Provincia (sale del cliente en Xubio)',
}

/** Secciones de mapeo uno-a-uno, para no repetir la misma tabla cuatro veces. */
const SECCIONES: { tipo: TipoMapeo; titulo: string; ayuda: string; campo: string; catalogo: string }[] = [
  { tipo: 'clientes', titulo: 'Clientes', campo: 'xubioClienteId', catalogo: 'clientes',
    ayuda: 'El `cliente` del comprobante.' },
  { tipo: 'servicios', titulo: 'Servicios → producto BASE', campo: 'xubioProductoId', catalogo: 'productos',
    ayuda: 'Es la RAÍZ del nombre, no el producto final. Xubio tiene un producto por servicio y monto '
      + '(«Abono Desarrollo Sitio web 100»), así que al emitir se le suma el monto en dólares del abono. '
      + 'Elegí acá el genérico, sin número: es además el que se usa tal cual para los abonos en pesos.' },
  { tipo: 'areas', titulo: 'Áreas → centros de costo', campo: 'xubioCentroCostoId', catalogo: 'centros-costo',
    ayuda: 'El centro de costo va en cada LÍNEA; el servicio lo hereda de su área.' },
]

function opcionesDe(catalogo: string): OpcionXubio[] {
  return store.opciones(catalogo)
}

/** Las filas nuestras de una sección. Accesor tipado para no castear en la plantilla. */
function filasDe(tipo: TipoMapeo): FilaMapeo[] {
  return store.mapeo?.nuestro?.[tipo] ?? []
}

/**
 * Las coincidencias ÚNICAS que sugirió el servidor para una sección.
 *
 * Solo clientes y servicios tienen sugerencias: áreas y formas no se pueden aparear por
 * nombre contra un catálogo de Xubio que se llama distinto.
 */
function sugerenciasDe(tipo: TipoMapeo): { id: number; xubio: OpcionXubio }[] {
  if (tipo !== 'clientes' && tipo !== 'servicios') return []
  return store.mapeo?.sugerencias?.[tipo]?.unicas ?? []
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
      <div class="max-w-6xl mx-auto px-5 lg:px-8 py-6 ds-enter overflow-x-hidden">

        <header class="flex flex-wrap items-center justify-between gap-3 pb-5">
          <div>
            <h1 class="text-xl font-semibold tracking-tight text-ink">Xubio</h1>
            <p class="mt-0.5 text-sm text-ink-soft">
              Integración con el ERP. Todavía no emite facturas: acá se deja listo el mapeo.
            </p>
          </div>
          <button class="ds-btn-secondary" :disabled="store.cargando" @click="store.cargarEstado(); store.cargarPreparacion()">
            <IonIcon :icon="refreshOutline" class="mr-1.5" />Actualizar
          </button>
        </header>

        <!-- Conexión -->
        <section class="ds-card p-5 mb-5">
          <h2 class="text-sm font-semibold text-ink mb-3 flex items-center gap-2">
            <IonIcon :icon="linkOutline" />Conexión
          </h2>

          <div v-if="store.estado" class="flex flex-wrap items-center gap-3 text-sm">
            <span :class="conectado ? 'ds-badge-ok' : 'ds-badge-warn'">
              <IonIcon :icon="conectado ? checkmarkCircleOutline : alertCircleOutline" class="mr-1" />
              {{ conectado ? 'Conectado' : 'Sin conexión' }}
            </span>
            <span class="text-ink-soft font-mono text-xs">{{ store.estado.api }}</span>
            <span class="text-ink-soft">{{ store.estado.modo }}</span>
          </div>
          <p v-if="store.estado?.motivo" class="ds-hint mt-2">{{ store.estado.motivo }}</p>
          <p v-if="store.estado?.aviso" class="ds-error mt-2">{{ store.estado.aviso }}</p>

          <div v-if="puedeConfigurar && !store.estado?.credencialesCargadas" class="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <label class="ds-label" for="xb-cid">Client ID</label>
              <input id="xb-cid" v-model="clientId" class="ds-input font-mono" autocomplete="off" />
            </div>
            <div>
              <label class="ds-label" for="xb-sid">Secret ID</label>
              <input id="xb-sid" v-model="secretId" type="password" class="ds-input font-mono" autocomplete="off" />
            </div>
            <div class="sm:col-span-2 flex items-center gap-3">
              <button class="ds-btn-primary" :disabled="!clientId || !secretId || store.guardando" @click="conectar">
                Conectar
              </button>
              <p class="ds-hint">Se generan en Xubio, en «API de Xubio». Se guardan cifradas.</p>
            </div>
          </div>

          <div v-else-if="puedeConfigurar" class="mt-4">
            <button class="ds-btn-danger" :disabled="store.guardando" @click="desconectar">
              <IonIcon :icon="unlinkOutline" class="mr-1.5" />Desconectar
            </button>
          </div>
        </section>

        <!-- Qué falta para emitir -->
        <section v-if="store.preparacion" class="ds-card p-5 mb-5">
          <div class="flex flex-wrap items-center justify-between gap-3 mb-1">
            <h2 class="text-sm font-semibold text-ink">Qué falta para poder emitir</h2>
            <span :class="store.preparacion.puedeEmitir ? 'ds-badge-ok' : 'ds-badge-danger'">
              <IonIcon :icon="store.preparacion.puedeEmitir ? checkmarkCircleOutline : alertCircleOutline" class="mr-1" />
              {{ store.preparacion.puedeEmitir ? 'Se puede facturar' : 'NO se puede facturar' }}
            </span>
          </div>
          <p v-if="store.preparacion.motivo" class="ds-error mb-2">{{ store.preparacion.motivo }}</p>
          <p class="ds-hint mb-3">{{ store.preparacion.nota }}</p>

          <div class="overflow-x-auto">
            <table class="ds-table min-w-[560px]">
              <thead>
                <tr>
                  <th class="whitespace-nowrap">Pieza</th>
                  <th class="whitespace-nowrap">Dónde va</th>
                  <th class="whitespace-nowrap text-right">Mapeado</th>
                  <th class="whitespace-nowrap">Estado</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in store.preparacion.piezas" :key="p.pieza">
                  <td class="font-mono text-xs">
                    {{ ETIQUETA_PIEZA[p.pieza] ?? p.pieza }}
                    <span v-if="p.nota" class="block ds-hint">{{ p.nota }}</span>
                    <!-- Los nombres de lo que falta: «faltan 3 clientes» obliga a ir a buscar cuáles. -->
                    <span v-if="!p.listo && p.faltantes.length" class="block ds-hint">
                      {{ p.faltantes.slice(0, 5).join(', ') }}{{ p.faltantes.length > 5 ? ` y ${p.faltantes.length - 5} más` : '' }}
                    </span>
                  </td>
                  <td class="text-ink-soft">{{ p.donde }}</td>
                  <td class="text-right tnum">{{ p.mapeados }} / {{ p.total }}</td>
                  <td>
                    <span v-if="p.listo" class="ds-badge-ok">listo</span>
                    <span v-else-if="p.nivel === 'bloqueante'" class="ds-badge-danger">
                      bloquea · faltan {{ p.faltan }}
                    </span>
                    <span v-else class="ds-badge-warn">sin verificar</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p v-if="store.preparacion.avisoSugerencias" class="ds-hint mt-3">
            {{ store.preparacion.avisoSugerencias }}
          </p>

          <details v-if="store.preparacion.advertencias.length" class="mt-3">
            <summary class="text-sm text-ink-soft cursor-pointer">
              ¿Por qué {{ store.preparacion.advertencias.length }} campo(s) dicen «sin verificar»?
            </summary>
            <p class="ds-hint mt-2">
              El swagger de Xubio los marca obligatorios, pero su lista no es confiable: incluye
              25 de 43 campos, varios sin sentido. Y esta empresa factura hoy desde Xubio sin
              ningún vendedor cargado, así que al menos ése no puede ser obligatorio de verdad.
              Se resuelve con UNA factura de prueba, no discutiendo el swagger — y como Xubio no
              tiene ambiente de pruebas, hay que hacerla a propósito antes de la primera emisión.
              Si resulta que sí los exige, pasan a bloquear.
            </p>
          </details>

          <details class="mt-4">
            <summary class="text-sm text-ink-soft cursor-pointer">
              {{ store.preparacion.camposAProbar.length }} campos obligatorios que Xubio no documenta
            </summary>
            <ul class="mt-2 text-sm text-ink-soft space-y-1">
              <li v-for="c in store.preparacion.camposAProbar" :key="c.campo">
                <span class="font-mono text-xs">{{ c.campo }}</span> — {{ c.duda }}
              </li>
            </ul>
            <p class="ds-hint mt-2">
              Hay que resolverlos contra la API antes de la primera emisión real. Xubio no tiene
              ambiente de pruebas.
            </p>
          </details>
        </section>

        <template v-if="conectado && store.mapeo">
          <!-- Configuración global -->
          <section class="ds-card p-5 mb-5">
            <h2 class="text-sm font-semibold text-ink mb-1">Configuración global del comprobante</h2>
            <p class="ds-hint mb-3">Lo que es igual para todas las facturas. Se guarda al elegir.</p>
            <div class="grid gap-3 sm:grid-cols-2">
              <div v-for="g in [
                { campo: 'listaPrecioId', label: 'Lista de precios', cat: 'listas-precio' },
                { campo: 'vendedorId', label: 'Vendedor', cat: 'vendedores' },
                { campo: 'depositoId', label: 'Depósito', cat: 'depositos' },
              ]" :key="g.campo" class="min-w-0">
                <label class="ds-label" :for="`xb-${g.campo}`">{{ g.label }}</label>
                <SelectBuscable
                  :model-value="(store.mapeo.config[g.campo as keyof typeof store.mapeo.config] as number | null) ?? null"
                  :opciones="opcionesDe(g.cat)"
                  :disabled="!puedeConfigurar"
                  etiqueta-vacia="— sin elegir —"
                  @update:model-value="guardarGlobal(g.campo, $event)"
                />
              </div>
            </div>
          </section>

          <!-- Mapeos uno a uno -->
          <section v-for="s in SECCIONES" :key="s.tipo" class="ds-card p-5 mb-5">
            <div class="flex flex-wrap items-center justify-between gap-3 mb-1">
              <h2 class="text-sm font-semibold text-ink">{{ s.titulo }}</h2>
              <div class="flex flex-wrap items-center gap-2">
                <button
                  v-if="sugerenciasDe(s.tipo).length"
                  class="ds-btn-ghost text-xs" :disabled="!puedeConfigurar"
                  @click="aplicarSugerencias(s.tipo as 'clientes' | 'servicios')"
                >
                  <IonIcon :icon="sparklesOutline" class="mr-1" />
                  Aplicar {{ sugerenciasDe(s.tipo).length }} coincidencia(s) por nombre
                </button>
                <button
                  class="ds-btn-primary text-xs" :disabled="!cuantos(s.tipo) || store.guardando || !puedeConfigurar"
                  @click="guardar(s.tipo)"
                >
                  <IonIcon :icon="saveOutline" class="mr-1" />
                  Guardar{{ cuantos(s.tipo) ? ` (${cuantos(s.tipo)})` : '' }}
                </button>
              </div>
            </div>
            <p class="ds-hint mb-3">{{ s.ayuda }}</p>

            <div class="ds-card overflow-x-auto">
              <table class="ds-table min-w-[520px]">
                <thead>
                  <tr>
                    <th class="whitespace-nowrap sticky left-0 bg-surface">Nuestro</th>
                    <th class="whitespace-nowrap">En Xubio</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="fila in filasDe(s.tipo)" :key="fila.id">
                    <td class="sticky left-0 bg-surface">{{ fila.nombre }}</td>
                    <td class="min-w-0">
                      <SelectBuscable
                        :model-value="valorDe(s.tipo, fila, s.campo)"
                        :opciones="opcionesDe(s.catalogo)"
                        :disabled="!puedeConfigurar"
                        @update:model-value="marcar(s.tipo, fila.id, s.campo, $event)"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <!-- Formas de facturación: dos campos -->
          <section class="ds-card p-5 mb-5">
            <div class="flex flex-wrap items-center justify-between gap-3 mb-1">
              <h2 class="text-sm font-semibold text-ink">Formas de facturación</h2>
              <button
                class="ds-btn-primary text-xs" :disabled="!cuantos('formas') || store.guardando || !puedeConfigurar"
                @click="guardar('formas')"
              >
                <IonIcon :icon="saveOutline" class="mr-1" />
                Guardar{{ cuantos('formas') ? ` (${cuantos('formas')})` : '' }}
              </button>
            </div>
            <p class="ds-hint mb-3">
              Cada forma es una identidad fiscal distinta y factura con su propio punto de venta.
              Por eso una factura agrupa por cliente + forma. El IVA también sale de acá: las
              formas que no llevan IVA facturan con el producto «SIN IVA» de Xubio, que es un
              producto distinto.
            </p>

            <div class="ds-card overflow-x-auto">
              <table class="ds-table min-w-[680px]">
                <thead>
                  <tr>
                    <th class="whitespace-nowrap sticky left-0 bg-surface">Forma</th>
                    <th class="whitespace-nowrap">Punto de venta</th>
                    <th class="whitespace-nowrap">Condición de pago</th>
                    <th class="whitespace-nowrap">IVA</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="fila in store.mapeo.nuestro.formas" :key="fila.id">
                    <td class="sticky left-0 bg-surface">{{ fila.nombre }}</td>
                    <td class="min-w-0">
                      <SelectBuscable
                        :model-value="valorDe('formas', fila, 'xubioPuntoVentaId')"
                        :opciones="opcionesDe('puntos-venta')"
                        :disabled="!puedeConfigurar"
                        @update:model-value="marcar('formas', fila.id, 'xubioPuntoVentaId', $event)"
                      />
                    </td>
                    <td class="min-w-0">
                      <select
                        class="ds-input" :disabled="!puedeConfigurar"
                        :value="valorDe('formas', fila, 'xubioCondicionDePago') ?? ''"
                        @change="marcar('formas', fila.id, 'xubioCondicionDePago', ($event.target as HTMLSelectElement).value)"
                      >
                        <option value="">— sin elegir —</option>
                        <option v-for="(label, codigo) in store.mapeo.condicionesDePago" :key="codigo" :value="codigo">
                          {{ label }}
                        </option>
                      </select>
                    </td>
                    <td class="min-w-0">
                      <!-- Es un select de dos opciones y no una casilla: una casilla sin marcar
                           se lee igual que «todavía no lo miré», y acá eso cambia el producto
                           que se factura. -->
                      <select
                        class="ds-input" :disabled="!puedeConfigurar"
                        :value="String(valorFormaIva(fila))"
                        @change="marcar('formas', fila.id, 'facturaConIva', ($event.target as HTMLSelectElement).value)"
                      >
                        <option value="true">Con IVA</option>
                        <option value="false">Sin IVA</option>
                      </select>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>

        <div v-else-if="store.cargando" class="ds-card p-5"><div class="ds-skeleton h-24" /></div>
        <p v-else-if="!conectado" class="ds-card p-5 text-sm text-ink-soft">
          Conectá la integración para poder mapear clientes, servicios, áreas y formas de facturación.
        </p>

        <p v-if="store.error" class="ds-error mt-3">{{ store.error }}</p>
      </div>
    </IonContent>
  </IonPage>
</template>
