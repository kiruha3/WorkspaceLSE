<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { FilterOption, RegistryColumn } from './registryColumns'

const props = defineProps<{
  id?: string
  column: RegistryColumn
  values: Record<string, string>
  options: Record<string, FilterOption[]>
  loadingOptions: boolean
  anchor?: HTMLElement
}>()
const emit = defineEmits<{ apply: [values: Record<string, string>]; close: [] }>()
const draft = reactive({ ...props.values })
const form = ref<HTMLFormElement | null>(null)
const position = ref({ left: '12px', top: '12px' })

function locate() {
  const box = props.anchor?.getBoundingClientRect()
  if (!box || !form.value) return
  const { offsetWidth: width, offsetHeight: height } = form.value
  const top = box.bottom + height + 12 <= window.innerHeight ? box.bottom + 5 : box.top - height - 5
  position.value = {
    left: Math.max(12, Math.min(box.left, window.innerWidth - width - 12)) + 'px',
    top: Math.max(12, top) + 'px',
  }
}

function dismissOutside(event: PointerEvent) {
  const target = event.target as Node
  if (!props.anchor?.contains(target) && !form.value?.contains(target)) emit('close')
}
function escape(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
    if (props.anchor?.isConnected) props.anchor.focus()
  }
}
function apply() {
  const values = Object.fromEntries(props.column.filters.map(({ name }) => [name, String(draft[name] ?? '').trim()]))
  if (values.issued_missing === 'true') {
    values.issued_from = ''
    values.issued_to = ''
  }
  emit('apply', values)
}

function reset() {
  for (const { name } of props.column.filters) draft[name] = ''
  emit('apply', {})
}

watch(() => props.values, (current, previous) => {
  for (const { name } of props.column.filters) {
    if (current[name] !== previous[name]) draft[name] = current[name] ?? ''
  }
})

onMounted(async () => {
  await nextTick()
  if (!form.value || !props.anchor) return
  locate()
  form.value.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), button')?.focus()
  document.addEventListener('pointerdown', dismissOutside)
  document.addEventListener('keydown', escape)
  window.addEventListener('resize', locate)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', dismissOutside)
  document.removeEventListener('keydown', escape)
  window.removeEventListener('resize', locate)
})
</script>

<template>
  <Teleport :to="anchor?.closest('.main-content') ?? 'body'" :disabled="!anchor">
    <form :id="id" ref="form" class="registry-filter-form" :class="anchor ? 'registry-popover' : 'inline-filter'"
      data-column-filter :style="anchor ? position : undefined" :role="anchor ? 'dialog' : undefined"
      :aria-label="'Фильтр — ' + column.label" @submit.prevent="apply">
      <strong v-if="anchor">{{ column.label }}</strong>
      <label v-for="field in column.filters" :key="field.name">
        <span :class="{ 'sr-only': anchor && field.label === column.label }">{{ field.label }}</span>
        <select v-if="field.type === 'select'" v-model="draft[field.name]" :name="field.name">
          <option value="">{{ field.source && loadingOptions ? 'Загрузка…' : 'Все значения' }}</option>
          <option v-for="item in field.options ?? options[field.source ?? ''] ?? []" :key="item.value" :value="item.value">{{ item.label }}</option>
        </select>
        <input v-else :value="draft[field.name] ?? ''" :name="field.name" :type="field.type"
          :disabled="draft.issued_missing === 'true' && (field.name === 'issued_from' || field.name === 'issued_to')"
          :step="field.type === 'number' ? field.step : undefined" :min="field.type === 'number' ? 0 : undefined"
          @input="draft[field.name] = ($event.target as HTMLInputElement).value" />
      </label>
      <div class="filter-actions">
        <button type="submit">Применить</button>
        <button type="button" class="secondary" @click="reset">Сбросить</button>
      </div>
    </form>
  </Teleport>
</template>

<style scoped>
.registry-filter-form { display: grid; gap: 8px; }
.registry-popover {
  position: fixed;
  z-index: 40;
  width: min(240px, calc(100vw - 24px));
  max-height: calc(100dvh - 24px);
  box-sizing: border-box;
  margin: 0;
  padding: 10px;
  gap: 7px;
  overflow: auto;
  overflow-wrap: anywhere;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 6px;
  box-shadow: 0 4px 14px #17231028;
}
.inline-filter { padding: 8px 10px 12px 25px; }
.registry-filter-form label { display: grid; gap: 4px; font-size: 13px; }
.filter-actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
