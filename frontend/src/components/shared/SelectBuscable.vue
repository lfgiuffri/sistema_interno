<script setup lang="ts">
/**
 * Selector con buscador, para listas largas donde un `<select>` nativo deja de servir.
 *
 * Nació para el mapeo con Xubio: 114 clientes en un desplegable nativo obligan a recorrerlos
 * a ojo, porque el salto por teclado del navegador solo matchea el PRINCIPIO del texto — y
 * acá los nombres de Xubio son razones sociales («ACTO MEDICO SA»), así que buscar «acto»
 * funciona pero buscar «medico» no encuentra nada.
 *
 * Decisiones:
 *  - **Coincidencia PARCIAL y por palabras sueltas**, sin acentos ni mayúsculas: escribir
 *    «cortineria» encuentra «ALCIDES OSCAR VOLPI (La Cortinería)». Que el orden de las
 *    palabras no importe es lo que hace útil buscar por el nombre comercial cuando el
 *    registro está a nombre de una persona.
 *  - **No se inventa un valor**: solo se puede elegir de la lista. El input es un filtro, no
 *    un campo de texto libre — un id mal tipeado acá termina en una factura al cliente
 *    equivocado.
 *  - **Se muestran como mucho `TOPE` resultados**: pintar 114 filas en cada tecla hace que
 *    se note en el celular, y una búsqueda que devuelve 114 no sirvió de nada igual.
 *
 * ⚠️ **Hay UN input siempre, no un botón que se cambia por un input al abrir.** La primera
 * versión intercambiaba los dos elementos con `v-if` y no abría nunca: al hacer clic, el botón
 * se desmontaba, su `focusout` salía con `relatedTarget` en null y el handler cerraba el
 * desplegable en el mismo tick en que se había abierto. Con un solo input el problema no
 * existe — y de paso es lo que esperan el lector de pantalla y el teclado del celular.
 */
import { computed, ref, watch } from 'vue'
import { IonIcon } from '@ionic/vue'
import { chevronDownOutline, closeOutline, searchOutline } from 'ionicons/icons'

/** Una opción: id de la entidad y qué se muestra. */
export interface Opcion { id: number; nombre: string }

const props = withDefaults(defineProps<{
  modelValue: number | null
  opciones: Opcion[]
  placeholder?: string
  disabled?: boolean
  /** Texto de la opción vacía. */
  etiquetaVacia?: string
}>(), {
  placeholder: 'Buscá por nombre…',
  disabled: false,
  etiquetaVacia: '— sin mapear —',
})

const emit = defineEmits<{ (e: 'update:modelValue', v: number | null): void }>()

/** Cuántos resultados se pintan como mucho. */
const TOPE = 50

const abierto = ref(false)
const filtro = ref('')
const indiceActivo = ref(0)
const caja = ref<HTMLElement | null>(null)

/** Normaliza para comparar: sin acentos, sin mayúsculas, sin puntuación. */
const norm = (s: string): string => s
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

const seleccionada = computed(() => props.opciones.find((o) => o.id === props.modelValue) ?? null)

/** Lo que se ve en el input: el filtro mientras está abierto, el nombre elegido si no. */
const textoVisible = computed(() => (abierto.value ? filtro.value : (seleccionada.value?.nombre ?? '')))

/** Las opciones que matchean: TODAS las palabras del filtro, en cualquier orden. */
const filtradas = computed(() => {
  const palabras = norm(filtro.value).split(' ').filter(Boolean)
  if (!palabras.length) return props.opciones.slice(0, TOPE)
  return props.opciones
    .filter((o) => {
      const n = norm(o.nombre)
      return palabras.every((p) => n.includes(p))
    })
    .slice(0, TOPE)
})

const hayMas = computed(() => {
  const palabras = norm(filtro.value).split(' ').filter(Boolean)
  const total = palabras.length
    ? props.opciones.filter((o) => palabras.every((p) => norm(o.nombre).includes(p))).length
    : props.opciones.length
  return total > filtradas.value.length ? total - filtradas.value.length : 0
})

watch(filtradas, () => { indiceActivo.value = 0 })

/**
 * Abre y deja el filtro limpio.
 * ⚠️ El `if (abierto)` no es defensivo: el input escucha `focus` Y `click`, porque después de
 * elegir una opción el foco SIGUE en el input, así que un segundo clic no dispara `focus` y
 * sin el `click` el desplegable no volvía a abrirse nunca. Con los dos enganchados, volver a
 * entrar borraría lo tipeado a mitad de una búsqueda.
 */
function abrir(): void {
  if (props.disabled || abierto.value) return
  abierto.value = true
  filtro.value = ''
}

function cerrar(): void {
  abierto.value = false
  filtro.value = ''
}

function elegir(o: Opcion | null): void {
  emit('update:modelValue', o ? o.id : null)
  cerrar()
}

/** Flechas, Enter y Escape: la lista tiene que ser usable sin mouse. */
function tecla(e: KeyboardEvent): void {
  if (e.key === 'Escape') { e.preventDefault(); cerrar(); return }
  if (e.key === 'ArrowDown') { e.preventDefault(); indiceActivo.value = Math.min(indiceActivo.value + 1, filtradas.value.length - 1); return }
  if (e.key === 'ArrowUp') { e.preventDefault(); indiceActivo.value = Math.max(indiceActivo.value - 1, 0); return }
  if (e.key === 'Enter') {
    e.preventDefault()
    const o = filtradas.value[indiceActivo.value]
    if (o) elegir(o)
  }
}

/**
 * Cierra al perder el foco, pero NO si el foco se fue a un hijo (la lista).
 * Sin ese chequeo, hacer clic en una opción cierra antes de que llegue el click.
 */
function alSalirElFoco(e: FocusEvent): void {
  const destino = e.relatedTarget as Node | null
  if (destino && caja.value?.contains(destino)) return
  cerrar()
}
</script>

<template>
  <div ref="caja" class="relative min-w-0" @focusout="alSalirElFoco">
    <div class="relative">
      <IonIcon
        v-if="abierto" :icon="searchOutline"
        class="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-soft pointer-events-none"
      />
      <input
        class="ds-input pr-14" :class="[abierto && 'pl-8', disabled && 'opacity-60 cursor-not-allowed']"
        type="text" role="combobox" :aria-expanded="abierto" aria-autocomplete="list"
        :disabled="disabled"
        :value="textoVisible"
        :placeholder="abierto ? placeholder : etiquetaVacia"
        @focus="abrir"
        @click="abrir"
        @input="filtro = ($event.target as HTMLInputElement).value"
        @keydown="tecla"
      />
      <span class="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
        <!-- Botón de verdad (no un icono suelto): así el foco queda DENTRO de la caja y el
             handler de focusout no cierra antes de que llegue el click. -->
        <button
          v-if="seleccionada && !disabled" type="button" aria-label="Quitar"
          class="text-ink-soft hover:text-ink flex items-center"
          @click="elegir(null)"
        >
          <IonIcon :icon="closeOutline" />
        </button>
        <IonIcon :icon="chevronDownOutline" class="text-ink-soft pointer-events-none" />
      </span>
    </div>

    <ul
      v-if="abierto"
      class="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded-md border border-line bg-surface shadow-lg"
      role="listbox"
    >
      <li>
        <button
          type="button" class="w-full px-3 py-2 text-left text-sm text-ink-soft hover:bg-surface-2"
          @click="elegir(null)"
        >
          {{ etiquetaVacia }}
        </button>
      </li>
      <li v-for="(o, i) in filtradas" :key="o.id">
        <button
          type="button"
          class="w-full px-3 py-2 text-left text-sm truncate hover:bg-surface-2"
          :class="[i === indiceActivo && 'bg-surface-2', o.id === modelValue && 'font-medium text-accent']"
          role="option" :aria-selected="o.id === modelValue"
          @click="elegir(o)"
        >
          {{ o.nombre }}
        </button>
      </li>
      <li v-if="!filtradas.length" class="px-3 py-2 text-sm text-ink-soft">
        Sin resultados para «{{ filtro }}»
      </li>
      <!-- Decirlo es importante: si no, parece que el que falta no existe. -->
      <li v-if="hayMas" class="px-3 py-2 text-xs text-ink-soft border-t border-line">
        y {{ hayMas }} más — afiná la búsqueda
      </li>
    </ul>
  </div>
</template>
