<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, RouterLink, useRoute, useRouter } from 'vue-router'
import { ApiError, LatestRequest, useApi } from '../../api/client'
import type { ExpertiseRegistryRow, Reference } from '../../api/types'
import ApiMessage from '../../shared/ui/ApiMessage.vue'
import SortableTable from '../../shared/ui/SortableTable.vue'
import { orderingParams } from '../../shared/ui/tableSorting'
import { useLiveSearch } from '../../shared/ui/useLiveSearch'
import { useRouteTableSort } from '../../shared/ui/useRouteTableSort'
import { useSessionStore } from '../../stores/session'
import JournalSyncActions from '../imports/JournalSyncActions.vue'
import RegistryColumnFilter from './RegistryColumnFilter.vue'
import RegistrySidePanel from './RegistrySidePanel.vue'
import { displayValue, filterKeys, normalizeRow, type FilterOption, type RegistryColumn, type RegistryRow } from './registryColumns'
import { useRegistryColumns } from './useRegistryColumns'

const { ordering, sortTable } = useRouteTableSort({ paginated: false })
const api = useApi(), route = useRoute(), router = useRouter(), session = useSessionStore()
const requests = new LatestRequest(), optionRequests = new LatestRequest(), downloads = new LatestRequest()
const canExport = computed(() => session.can('expertise.view') && session.can('expertise.export'))
const canViewIssue = computed(() => session.can('issue.view'))
const registryAccess = computed(() => JSON.stringify([
  session.user?.id, session.user?.access['expertise.view'], session.user?.access['issue.view'],
]))
const { available, visible, fields, autoWidth, toggleAutoWidth, show, pin, reorder, reset } = useRegistryColumns(
  computed(() => session.user?.id ?? ''),
  canViewIssue,
)

const rows = ref<RegistryRow[]>([]), loading = ref(false), error = ref<unknown>(null)
const downloading = ref(false), downloadError = ref<unknown>(null)
const filterOptions = ref<Record<string, FilterOption[]>>({})
const optionsReady = ref(false), loadingOptions = ref(false), refsError = ref<unknown>(null)

const applied = computed<Record<string, string>>(() => Object.fromEntries(
  filterKeys.flatMap(key => typeof route.query[key] === 'string' && route.query[key] ? [[key, route.query[key] as string]] : []),
))
const search = ref(applied.value.search ?? '')
const liveSearch = useLiveSearch(() => applySearch(), () => requests.cancel())

const scrollArea = ref<HTMLElement | null>(null)
const scrollWidth = ref(0)
let resizeObserver: ResizeObserver | undefined
const tableColumns = computed(() => {
  const pinned = visible.value.filter(column => column.pinned)
  const unpinned = visible.value.filter(column => !column.pinned)
  const naturalWidth = visible.value.reduce((total, column) => total + column.width, 0)
  const scale = autoWidth.value && naturalWidth ? Math.max(scrollWidth.value / naturalWidth, 1) : 1
  const overflows = scrollWidth.value > 0 && naturalWidth > scrollWidth.value
  let baseEdge = 0
  let pinnedWidth = 0
  let fits = true
  return [...pinned, ...unpinned].map(column => {
    const start = Math.round(baseEdge * scale)
    baseEdge += column.width
    const width = Math.round(baseEdge * scale) - start
    if (!column.pinned) return { ...column, width, pinnedOffset: undefined }
    fits &&= !overflows || pinnedWidth + width <= scrollWidth.value - 104
    if (!fits) return { ...column, width, pinnedOffset: undefined }
    const pinnedOffset = pinnedWidth
    pinnedWidth += width
    return { ...column, width, pinnedOffset }
  })
})

const toolbarPanel = ref<'columns' | 'filters' | null>(null)
const columnPanelButton = ref<HTMLButtonElement | null>(null)
const filterPanelButton = ref<HTMLButtonElement | null>(null)
const columnSearch = ref('')
const columnGroups = computed(() => {
  const query = columnSearch.value.trim().toLocaleLowerCase('ru')
  const matches = (column: RegistryColumn) => column.label.toLocaleLowerCase('ru').includes(query)
  const groups = new Map<string, typeof available.value>()
  const shown = tableColumns.value.filter(matches)
  if (shown.length) groups.set('В таблице', shown)
  for (const column of available.value) {
    if (column.visible || !matches(column)) continue
    const group = groups.get(column.group) ?? []
    group.push(column)
    groups.set(column.group, group)
  }
  return groups
})

const draggedColumn = ref<string | null>(null)
const columnDrop = ref<{ key: string; after: boolean } | null>(null)

function startColumnDrag(key: string, event: DragEvent) {
  if (!event.dataTransfer) return
  draggedColumn.value = key
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', key)
}

function markColumnDrop(key: string, event: DragEvent) {
  if (!draggedColumn.value || draggedColumn.value === key) {
    columnDrop.value = null
    return
  }
  event.preventDefault()
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  columnDrop.value = { key, after: event.clientY >= box.top + box.height / 2 }
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
}

function leaveColumnDrop(key: string, event: DragEvent) {
  const row = event.currentTarget as HTMLElement
  if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return
  if (columnDrop.value?.key === key) columnDrop.value = null
}

function endColumnDrag() {
  draggedColumn.value = null
  columnDrop.value = null
}

function dropColumn(key: string, event: DragEvent) {
  if (!draggedColumn.value || columnDrop.value?.key !== key) return
  event.preventDefault()
  reorder(draggedColumn.value, key, columnDrop.value.after)
  endColumnDrag()
}

function moveVisibleColumn(key: string, direction: -1 | 1) {
  const columns = tableColumns.value
  const neighbour = columns[columns.findIndex(column => column.key === key) + direction]
  if (neighbour) reorder(key, neighbour.key, direction > 0)
}

const filterAnchor = ref<HTMLElement | null>(null)
const editingColumn = ref<RegistryColumn | null>(null)
const activeFilterKeys = computed(() => new Set(available.value
  .filter(column => column.filters.some(field => applied.value[field.name])).map(column => column.key)))
const expandedFilters = ref(new Set<string>())
const filterSearch = ref('')
const filterColumns = computed(() => {
  const query = filterSearch.value.trim().toLocaleLowerCase('ru')
  return available.value.filter(column => column.label.toLocaleLowerCase('ru').includes(query))
})
const issueFilterKeys = ['issued_from', 'issued_to', 'issued_missing']
const restrictedIssueFilter = computed(() => !canViewIssue.value && issueFilterKeys.some(key => applied.value[key]))
const filterCount = computed(() => activeFilterKeys.value.size + Number(restrictedIssueFilter.value))
const showsRegistration = computed(() => visible.value.some(column => column.key === 'registration_number'))
const expanded = ref<string | null>(null)

function togglePanel(panel: 'columns' | 'filters') {
  closeColumnFilter()
  toolbarPanel.value = toolbarPanel.value === panel ? null : panel
}

function dismissPanel() {
  const trigger = toolbarPanel.value === 'columns' ? columnPanelButton : filterPanelButton
  toolbarPanel.value = null
  closeColumnFilter()
  endColumnDrag()
  trigger.value?.focus()
}

function openColumnFilter(column: RegistryColumn, event: MouseEvent) {
  if (editingColumn.value?.key === column.key && filterAnchor.value === event.currentTarget) {
    closeColumnFilter()
    return
  }
  editingColumn.value = column
  filterAnchor.value = event.currentTarget as HTMLElement
  if (column.filters.some(field => field.source)) void loadOptions()
}

function toggleInlineFilter(column: RegistryColumn) {
  closeColumnFilter()
  if (expandedFilters.value.delete(column.key)) return
  expandedFilters.value.add(column.key)
  if (column.filters.some(field => field.source)) void loadOptions()
}

function closeColumnFilter(restoreFocus = false) {
  const anchor = filterAnchor.value
  editingColumn.value = null
  filterAnchor.value = null
  if (restoreFocus && anchor?.isConnected) anchor.focus()
}

function filterSummary(column: RegistryColumn) {
  return column.filters.flatMap(field => {
    const value = applied.value[field.name]
    if (!value) return []
    const choices = field.options ?? filterOptions.value[field.source ?? '']
    const label = choices?.find(item => item.value === value)?.label
    if (field.type === 'select') return [label ?? 'Выбрано значение']
    return [field.label + ' ' + value]
  }).join(' · ')
}

async function load() {
  liveSearch.cancel()
  loading.value = true
  error.value = null
  expanded.value = null
  const query = new URLSearchParams({ ...orderingParams(ordering.value), ...applied.value, fields: fields.value })
  try {
    await requests.run(signal => api.request<{ count: number; results: Array<RegistryRow | ExpertiseRegistryRow> }>(
      '/expertises/registry/?' + query, { signal },
    ), result => {
      if (!result || !Number.isInteger(result.count) || result.count < 0 ||
          !Array.isArray(result.results) || result.results.length !== result.count) {
        throw new ApiError(502, 'incomplete_registry', 'Сервер вернул неполный список экспертиз. Повторите загрузку.')
      }
      rows.value = result.results.map(normalizeRow)
      loading.value = false
    })
  } catch (cause) {
    if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) rows.value = []
    if (cause instanceof ApiError && (cause.status === 408 || cause.status === 504)) {
      error.value = new ApiError(cause.status, 'registry_timeout', 'Сервер не успел вернуть список экспертиз. Повторите загрузку.')
    } else if (cause instanceof TypeError) {
      error.value = new Error('Не удалось получить список экспертиз. Проверьте соединение и повторите загрузку.')
    } else {
      error.value = cause
    }
    loading.value = false
  }
}

async function navigate(filters: Record<string, string>) {
  liveSearch.cancel()
  const query = Object.fromEntries(Object.entries(filters).filter(([, value]) => value))
  const navigation = await router.replace({ path: '/expertises', query: { ...orderingParams(ordering.value), ...query } })
  if (isNavigationFailure(navigation, NavigationFailureType.duplicated)) void load()
}

function applySearch() {
  return navigate({ ...applied.value, search: search.value.trim() })
}

function applyColumn(column: RegistryColumn, draft: Record<string, string>) {
  closeColumnFilter(true)
  const updates = Object.fromEntries(column.filters.map(({ name }) => [name, draft[name] ?? '']))
  return navigate({ ...applied.value, ...updates, search: search.value.trim() })
}

function clearFilters() {
  closeColumnFilter()
  return navigate({ search: search.value.trim() })
}

async function download() {
  if (downloading.value || !canExport.value) return
  downloading.value = true
  downloadError.value = null
  const query = new URLSearchParams({ ...applied.value, ...orderingParams(ordering.value) })
  try {
    await downloads.run(signal => api.download('/expertises/export.xlsx?' + query, signal, 'expertises.xlsx'), file => {
      const url = URL.createObjectURL(file.blob)
      const link = document.createElement('a')
      link.href = url
      link.download = file.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      downloading.value = false
    })
  } catch (cause) {
    downloadError.value = cause
    downloading.value = false
  }
}

async function loadOptions() {
  if (optionsReady.value || loadingOptions.value) return
  loadingOptions.value = true
  refsError.value = null
  try {
    await optionRequests.run(async signal => {
      const [departments, specialties, options] = await Promise.all([
        api.allPages<Reference>('/references/departments/', signal),
        api.allPages<Reference>('/references/specialties/', signal),
        api.request<{ employees: { id: string; full_name: string }[] }>('/expertises/filter-options/', { signal }),
      ])
      const referenceOptions = (items: Reference[]) => items.map(item => ({ value: item.id, label: item.code + ' · ' + item.name }))
      return {
        departments: referenceOptions(departments), specialties: referenceOptions(specialties),
        employees: options.employees.map(item => ({ value: item.id, label: item.full_name })),
      }
    }, value => { filterOptions.value = value; optionsReady.value = true })
  } catch (cause) {
    refsError.value = cause
  } finally {
    loadingOptions.value = false
  }
}

function names(row: RegistryRow): string[] {
  return Array.isArray(row.executors) ? row.executors : []
}

watch(() => route.fullPath, () => {
  if (route.path !== '/expertises') return
  downloads.cancel()
  downloading.value = false
  downloadError.value = null
  search.value = applied.value.search ?? ''
  closeColumnFilter()
  if (available.value.some(column => activeFilterKeys.value.has(column.key) && column.filters.some(field => field.source))) void loadOptions()
  void load()
})
watch([fields, registryAccess], ([, access], [, previousAccess]) => {
  if (access !== previousAccess) {
    requests.cancel()
    rows.value = []
    loading.value = false
    error.value = null
  }
  if (route.path === '/expertises' && session.can('expertise.view')) void load()
})
watch(scrollArea, element => {
  resizeObserver?.disconnect()
  if (!element) return
  scrollWidth.value = element.clientWidth
  if (typeof ResizeObserver === 'undefined') return
  resizeObserver = new ResizeObserver(() => { scrollWidth.value = element.clientWidth })
  resizeObserver.observe(element)
})
onMounted(() => {
  void load()
  if (available.value.some(column => activeFilterKeys.value.has(column.key) && column.filters.some(field => field.source))) void loadOptions()
})
onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  requests.cancel()
  optionRequests.cancel()
  downloads.cancel()
})
</script>

<template>
  <div class="expertises-registry-page">
    <div class="page-heading">
      <div><h1>Реестр экспертиз</h1></div>
      <div v-if="canExport" class="export-actions"><button data-export-expertises :disabled="loading || downloading" @click="download">{{ downloading ? 'Подготовка Excel…' : 'Скачать Excel' }}</button></div>
    </div>
    <ApiMessage :error="downloadError" />
    <JournalSyncActions />
    <section class="card registry-card" :class="{ 'show-filters': toolbarPanel === 'filters', 'show-columns': toolbarPanel === 'columns' }">
      <div class="registry-toolbar">
        <button ref="filterPanelButton" type="button" class="registry-filter-button registry-toolbar-icon" data-registered-filters
          :aria-label="filterCount ? 'Фильтры (' + filterCount + ')' : 'Фильтры'" title="Фильтры"
          :aria-expanded="toolbarPanel === 'filters'" aria-controls="registry-filters-panel" @click="togglePanel('filters')">
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 3h12L9.5 8v4l-3 1V8z" /></svg>
          <span v-if="filterCount" class="registry-filter-badge" aria-hidden="true">{{ filterCount }}</span>
        </button>
        <form class="registry-search-form" role="search" @submit.prevent="applySearch">
          <label class="search-field"><span class="sr-only">Поиск по номеру или материалу</span>
            <input v-model="search" name="search" type="search" placeholder="Номер или материал"
              @input="liveSearch.schedule" @compositionend="liveSearch.schedule" />
          </label>
        </form>
        <span v-if="!loading && !error" class="registry-count muted" aria-live="polite" data-registry-count>Найдено экспертиз: <strong>{{ rows.length }}</strong></span>
        <div class="registry-toolbar-actions">
          <button type="button" class="secondary registry-toolbar-icon" data-registry-auto-width :aria-pressed="autoWidth"
            aria-label="Автоширина" title="Автоширина" @click="toggleAutoWidth">
            <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 3v10m12-10v10M5 8h6M7 6 5 8l2 2m2-4 2 2-2 2" />
            </svg>
          </button>
          <button ref="columnPanelButton" type="button" class="secondary" data-registry-columns
            :aria-expanded="toolbarPanel === 'columns'" aria-controls="registry-columns-panel" @click="togglePanel('columns')">Колонки</button>
        </div>
      </div>

      <ApiMessage :error="refsError" />
      <ApiMessage :error="error" />
      <div v-if="error || (loading && rows.length)" class="registry-refresh">
        <p v-if="rows.length" class="muted compact" role="status">{{ loading ? 'Обновляем список. Показана предыдущая выборка.' : 'Показана предыдущая выборка.' }}</p>
        <button v-if="error && !loading" data-retry-registry type="button" @click="load">Повторить загрузку списка</button>
      </div>
      <div class="registry-grid">
        <div class="registry-grid-side grid-filters">
          <RegistrySidePanel v-if="toolbarPanel === 'filters'" id="registry-filters-panel" title="Фильтрация" @close="dismissPanel">
            <div class="settings-head">
              <label>Найти фильтр<input v-model="filterSearch" type="search" placeholder="Название поля" /></label>
              <button v-if="filterCount" type="button" class="secondary" @click="clearFilters">Сбросить все</button>
            </div>
            <div v-if="restrictedIssueFilter" class="active-filter filter-row">
              <span>Дата выдачи · нет доступа</span>
              <button type="button" class="column-action" data-clear-filter="issued_on" aria-label="Снять фильтр по выдаче"
                @click="navigate(Object.fromEntries(Object.entries(applied).filter(([key]) => !issueFilterKeys.includes(key))))">×</button>
            </div>
            <p v-if="!filterColumns.length" class="muted filter-list">Фильтры не найдены.</p>
            <div v-else class="filter-list">
              <div v-for="column in filterColumns" :key="column.key" class="filter-item">
                <div class="filter-row" :class="{ 'active-filter': activeFilterKeys.has(column.key) }">
                  <button type="button" class="filter-name" :data-inline-filter="column.key"
                    :aria-expanded="expandedFilters.has(column.key)" :aria-controls="'registry-filter-' + column.key"
                    @click="toggleInlineFilter(column)">
                    <span class="filter-chevron" aria-hidden="true">{{ expandedFilters.has(column.key) ? '▾' : '▸' }}</span>
                    <span>{{ column.label }}<small v-if="activeFilterKeys.has(column.key)">{{ filterSummary(column) }}<span v-if="!column.visible"> (скрыта)</span></small></span>
                  </button>
                  <button v-if="activeFilterKeys.has(column.key)" type="button" class="column-action" :data-clear-filter="column.key"
                    :aria-label="'Снять фильтр ' + column.label" @click="applyColumn(column, {})">×</button>
                </div>
                <RegistryColumnFilter v-if="expandedFilters.has(column.key)" :id="'registry-filter-' + column.key"
                  :column="column" :values="applied" :options="filterOptions" :loading-options="loadingOptions"
                  @apply="applyColumn(column, $event)" />
              </div>
            </div>
          </RegistrySidePanel>
        </div>
        <div v-if="!error || rows.length" ref="scrollArea" class="table-scroll registry-scroll" tabindex="0" role="region"
          aria-label="Список экспертиз" :aria-busy="loading" @scroll="closeColumnFilter()">
          <SortableTable :rows="rows" :columns="tableColumns" :ordering="ordering" @update:ordering="sortTable">
            <template #header-after="{ column }">
              <button type="button" class="column-action filter-trigger" :data-filter-column="column.key"
                :class="{ active: activeFilterKeys.has(column.key) }"
                :aria-label="'Фильтр — ' + column.label" :aria-expanded="editingColumn?.key === column.key"
                @click="openColumnFilter(available.find(item => item.key === column.key)!, $event)">
                <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 3h12L9.5 8v4l-3 1V8z" /></svg>
              </button>
            </template>
            <template #default="{ rows: tableRows }">
              <tr v-for="item in tableRows" :key="item.id">
                <td v-for="(column, columnIndex) in tableColumns" :key="column.key" :data-column="column.key"
                  :data-pinned="column.pinnedOffset === undefined ? undefined : true"
                  :style="column.pinnedOffset === undefined ? undefined : { left: column.pinnedOffset + 'px' }">
                  <RouterLink v-if="!showsRegistration && columnIndex === 0" class="work-link" data-open-expertise
                    :to="{ path: '/expertises/' + item.id, query: { return: route.fullPath } }">Открыть экспертизу</RouterLink>
                  <template v-if="column.key === 'registration_number'">
                    <RouterLink data-open-expertise :to="{ path: '/expertises/' + item.id, query: { return: route.fullPath } }">
                      <strong>{{ item.registration_number }}</strong>
                    </RouterLink>
                    <small v-if="item.is_demo" class="badge badge-amber">Учебная запись</small>
                  </template>
                  <template v-else-if="column.key === 'executors'">
                    <span v-if="!names(item).length" class="muted">Не назначен</span>
                    <template v-else>
                      <span>{{ names(item)[0] }}</span>
                      <button v-if="names(item).length > 1" type="button" class="column-action more-names" :aria-expanded="expanded === item.id"
                        @click="expanded = expanded === item.id ? null : item.id">{{ expanded === item.id ? 'Свернуть' : 'Ещё ' + (names(item).length - 1) }}</button>
                      <ul v-if="expanded === item.id"><li v-for="(person, index) in names(item).slice(1)" :key="index">{{ person }}</li></ul>
                    </template>
                  </template>
                  <span v-else-if="column.key === 'state'" class="badge" :class="{ 'badge-green': item.state === 'in_progress' }">{{ displayValue(column, item.state) }}</span>
                  <span v-else class="cell-text" :title="displayValue(column, item[column.key])">{{ displayValue(column, item[column.key]) }}</span>
                </td>
              </tr>
              <tr v-if="loading && !tableRows.length"><td :colspan="tableColumns.length" class="state">Загрузка экспертиз…</td></tr>
              <tr v-else-if="!tableRows.length"><td :colspan="tableColumns.length" class="state">Экспертиз по этой выборке нет.</td></tr>
            </template>
          </SortableTable>
        </div>
        <div class="registry-grid-side grid-columns">
          <RegistrySidePanel v-if="toolbarPanel === 'columns'" id="registry-columns-panel" title="Колонки" @close="dismissPanel">
            <div class="settings-head">
              <label>Найти колонку<input v-model="columnSearch" type="search" placeholder="Название поля" /></label>
              <button type="button" class="secondary" @click="reset">Вернуть стандартный вид</button>
            </div>
            <p v-if="!columnGroups.size" class="muted">Колонки не найдены.</p>
            <div class="column-groups">
              <fieldset v-for="[group, columns] in columnGroups" :key="group">
                <legend>{{ group }}</legend>
                <div v-for="column in columns" :key="column.key" class="column-setting" :data-column-setting="column.key"
                  :class="{ 'drop-before': columnDrop?.key === column.key && !columnDrop.after, 'drop-after': columnDrop?.key === column.key && columnDrop.after }"
                  @dragover="column.visible && markColumnDrop(column.key, $event)" @dragleave="leaveColumnDrop(column.key, $event)" @drop="dropColumn(column.key, $event)">
                  <button v-if="column.visible" type="button" class="column-action column-grip" draggable="true"
                    :data-drag-column="column.key" :aria-label="'Переместить колонку «' + column.label + '»'"
                    title="Перетащить колонку" @dragstart="startColumnDrag(column.key, $event)" @dragend="endColumnDrag"
                    @keydown.up.prevent="moveVisibleColumn(column.key, -1)" @keydown.down.prevent="moveVisibleColumn(column.key, 1)">⠿</button>
                  <label :for="'registry-show-' + column.key">{{ column.label }}</label>
                  <button type="button" class="column-action column-pin" :data-pin-column="column.key" :aria-pressed="column.pinned"
                    :title="column.pinned ? 'Открепить слева' : 'Закрепить слева'"
                    :aria-label="(column.pinned ? 'Открепить ' : 'Закрепить ') + column.label" @click="pin(column.key)">⌖</button>
                  <input :id="'registry-show-' + column.key" type="checkbox" class="column-visibility"
                    :checked="column.visible" :data-show-column="column.key" :disabled="column.visible && visible.length === 1"
                    @change="show(column.key, ($event.target as HTMLInputElement).checked)" />
                </div>
              </fieldset>
            </div>
          </RegistrySidePanel>
        </div>
      </div>
    </section>
    <RegistryColumnFilter v-if="editingColumn && filterAnchor" :key="editingColumn.key" :column="editingColumn" :anchor="filterAnchor"
      :values="applied" :options="filterOptions" :loading-options="loadingOptions" @close="closeColumnFilter()"
      @apply="applyColumn(editingColumn!, $event)" />
  </div>
</template>

<style scoped>
.registry-toolbar {
  display: grid;
  align-items: center;
  grid-template: "filters search total actions" auto / max-content minmax(0, 1fr) max-content max-content;
  margin-bottom: 8px;
}
.registry-toolbar button, .registry-toolbar input { min-height: 36px; padding-block: 6px; }
.registry-refresh { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
.registry-toolbar .registry-toolbar-icon { position: relative; display: inline-grid; place-items: center; width: 36px; height: 36px; padding: 0; }
.registry-toolbar-icon svg { width: 16px; height: 16px; }
.registry-filter-button { grid-area: filters; justify-self: start; margin-inline-end: 8px; }
.registry-filter-badge { position: absolute; top: -4px; right: -4px; min-width: 15px; padding: 0 3px; border-radius: 9px; background: var(--green); color: #fff; font-size: 10px; line-height: 15px; }
.registry-search-form { grid-area: search; min-width: 0; padding: 0; margin: 0 8px 0 0; }
.registry-toolbar .search-field { width: min(285px, 100%); }
.registry-toolbar-actions { grid-area: actions; justify-self: end; display: flex; align-items: center; gap: 8px; }
.registry-count { grid-area: total; justify-self: end; margin-inline-end: 8px; font-size: 12px; white-space: nowrap; }
.registry-toolbar button[aria-pressed="true"], .registry-toolbar button[aria-expanded="true"] { background: #e4edda; color: #29532f; border-color: #9eb096; }
:global(.workspace:has(.expertises-registry-page)) { height: 100dvh; min-height: 100dvh; }
:global(.main-content:has(> .expertises-registry-page)) { display: flex; flex-direction: column; min-height: 0; padding-bottom: 18px; }
.expertises-registry-page { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.expertises-registry-page > :not(.registry-card) { flex-shrink: 0; }
.registry-card { --side-width: min(308px, 42%); flex: 1; display: flex; flex-direction: column; min-height: 230px; container: registry / inline-size; }
.registry-grid {
  position: relative;
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template: "filters table columns" minmax(0, 1fr) / var(--filter-width, 0px) minmax(0, 1fr) var(--column-width, 0px);
}
.registry-card.show-filters { --filter-width: var(--side-width); }
.registry-card.show-columns { --column-width: var(--side-width); }
.registry-grid-side { min-width: 0; min-height: 0; overflow: hidden; }
.grid-filters { grid-area: filters; }
.grid-columns { grid-area: columns; }
@container registry (max-width: 760px) {
  .registry-toolbar { grid-template: "filters search actions" auto "total total total" auto / max-content minmax(0, 1fr) max-content; row-gap: 6px; }
  .registry-count { margin-inline-end: 0; }
  .registry-grid { grid-template: "table" minmax(0, 1fr) / minmax(0, 1fr); }
  .registry-grid-side { grid-area: auto; position: absolute; z-index: 5; inset-block: 0; width: min(308px, 100%); pointer-events: none; }
  .grid-filters { left: 0; }
  .grid-columns { right: 0; }
  .registry-grid-side :deep(.registry-side-panel) { pointer-events: auto; }
}
@container registry (max-width: 388px) {
  .registry-toolbar { grid-template: "filters actions" auto "search search" auto "total total" auto / minmax(0, 1fr) max-content; }
  .registry-search-form { margin: 0; }
  .registry-toolbar .search-field { width: 100%; }
}
.settings-head, .filter-list { display: grid; gap: 8px; }
.settings-head label { display: grid; gap: 4px; }
.column-groups { display: grid; gap: 8px; margin-top: 12px; }
.column-groups fieldset { margin: 0; border: 1px solid var(--border); border-radius: 6px; padding: 6px; min-width: 0; }
.column-groups legend { font-weight: 600; }
.column-setting { display: grid; grid-template-columns: 27px minmax(0, 1fr) 27px 22px; align-items: center; gap: 3px; min-height: 30px; }
.column-setting label { grid-column: 2; grid-row: 1; display: block; cursor: pointer; overflow-wrap: anywhere; }
.column-setting .column-pin { grid-column: 3; grid-row: 1; }
.column-setting .column-visibility { grid-column: 4; grid-row: 1; justify-self: center; margin: 0; cursor: pointer; }
.column-action { display: inline-flex; align-items: center; justify-content: center; border: 0; padding: 2px 6px; min-width: 27px; min-height: 26px; border-radius: 4px; background: transparent; color: var(--muted); font: inherit; }
.column-action:hover, .column-action[aria-pressed="true"], .column-action.active { background: #e4edda; color: #29532f; }
.column-grip { grid-column: 1; grid-row: 1; cursor: grab; }
.column-grip:active { cursor: grabbing; }
.column-setting.drop-before { box-shadow: inset 0 2px #4e8250; }
.column-setting.drop-after { box-shadow: inset 0 -2px #4e8250; }
.filter-list { gap: 0; margin-top: 12px; }
.filter-item { border-top: 1px solid var(--border); }
.filter-row { display: flex; align-items: center; gap: 3px; }
.filter-row.active-filter { background: #f3f7ef; }
.filter-name { flex: 1; display: flex; align-items: baseline; gap: 8px; min-height: 34px; padding: 5px 8px; border: 0; border-radius: 0; background: transparent; text-align: left; overflow-wrap: anywhere; }
.filter-chevron { width: 10px; flex-shrink: 0; color: var(--muted); }
.filter-name small { display: block; font-weight: 400; }
.registry-scroll { grid-area: table; min-width: 0; min-height: 0; max-height: 100%; overflow: auto; scrollbar-gutter: stable; }
.registry-scroll :deep(.sized-table) { min-width: 0; }
.registry-scroll :deep(thead) { position: sticky; top: 0; z-index: 3; background: #f5f7f1; }
.registry-scroll :deep(th) { vertical-align: middle; }
.registry-scroll :deep(th[data-pinned]) { background: #f5f7f1; box-shadow: 1px 0 var(--border); }
.registry-scroll :deep(.table-sort-button) { max-width: calc(100% - 27px); vertical-align: middle; }
.filter-trigger { vertical-align: middle; }
.registry-scroll td[data-pinned] { position: sticky; z-index: 2; background: var(--surface, #fff); box-shadow: 1px 0 var(--border); }
.registry-scroll td { overflow-wrap: anywhere; }
.work-link { display: block; margin-bottom: 4px; font-size: 12px; }
.registry-scroll td small { display: block; width: fit-content; margin-top: 4px; }
.cell-text { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.more-names { color: #29532f; font-size: 12px; }
.registry-scroll ul { margin: 4px 0 0; padding-left: 1em; }
</style>
