<script setup lang="ts">
import { onMounted, ref } from 'vue'

defineProps<{ id: string; title: string }>()
const emit = defineEmits<{ close: [] }>()
const panel = ref<HTMLElement | null>(null)

onMounted(() => panel.value?.querySelector<HTMLElement>('input[type="search"]')?.focus({ preventScroll: true }))
</script>

<template>
  <aside :id="id" ref="panel" class="registry-side-panel"
    :aria-labelledby="id + '-title'" @keydown.esc.stop.prevent="emit('close')">
    <header>
      <h2 :id="id + '-title'">{{ title }}</h2>
      <button type="button" class="panel-close" :aria-label="'Закрыть панель «' + title + '»'" @click="emit('close')">×</button>
    </header>
    <div class="panel-content"><slot /></div>
  </aside>
</template>

<style scoped>
.registry-side-panel { height: 100%; display: flex; flex-direction: column; min-width: 0; min-height: 0; border: 1px solid var(--border); background: #fff; }
header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--border); background: #f5f7f1; }
h2 { margin: 0; font-size: 15px; }
.panel-close { min-width: 28px; min-height: 28px; padding: 2px 6px; border: 0; background: transparent; color: var(--ink); font-size: 19px; line-height: 1; }
.panel-close:hover { background: #e4edda; color: #29532f; }
.panel-content { min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 10px 12px; }
</style>
