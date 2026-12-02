import { computed, ref, watch, type Ref } from 'vue'
import { defaultVisibleColumns, registryColumns } from './registryColumns'

interface ColumnSetting { key: string; visible: boolean; pinned: boolean }

const defaults = (): ColumnSetting[] => registryColumns.map(({ key }) => ({
  key, visible: defaultVisibleColumns.includes(key), pinned: key === 'registration_number',
}))

function restore(key: string, canViewIssue: boolean): ColumnSetting[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!Array.isArray(saved)) return defaults()
    const known = new Map(defaults().map(column => [column.key, column]))
    const restored: ColumnSetting[] = []
    for (const item of saved) {
      if (!item || !known.has(item.key) || typeof item.visible !== 'boolean' || typeof item.pinned !== 'boolean') continue
      restored.push({ key: item.key, visible: item.visible, pinned: item.pinned })
      known.delete(item.key)
    }
    const settings = [...restored, ...known.values()]
    return settings.some(column => column.visible && (column.key !== 'issued_on' || canViewIssue)) ? settings : defaults()
  } catch {
    return defaults()
  }
}

function restoreAutoWidth(key: string) {
  try { return localStorage.getItem(key) === 'true' } catch { return false }
}

export function useRegistryColumns(userId: Readonly<Ref<string>>, canViewIssue: Readonly<Ref<boolean>>) {
  const storageKey = computed(() => 'ais.expertises.columns.v1.' + userId.value)
  const widthKey = computed(() => 'ais.expertises.auto-width.v1.' + userId.value)
  const autoWidth = ref(restoreAutoWidth(widthKey.value))
  const settings = ref<ColumnSetting[]>(restore(storageKey.value, canViewIssue.value))
  const definitions = new Map(registryColumns.map(column => [column.key, column]))
  const available = computed(() => settings.value.filter(column => column.key !== 'issued_on' || canViewIssue.value)
    .map(column => ({ ...definitions.get(column.key)!, ...column })))
  const visible = computed(() => available.value.filter(column => column.visible))
  const fields = computed(() => {
    const keys = visible.value.map(column => column.key)
    if (keys.includes('registration_number') && !keys.includes('is_demo')) keys.push('is_demo')
    return keys.sort().join(',')
  })

  watch([storageKey, canViewIssue], ([key, allowed]) => { settings.value = restore(key, allowed) }, { flush: 'sync' })

  watch(widthKey, key => { autoWidth.value = restoreAutoWidth(key) }, { flush: 'sync' })

  function toggleAutoWidth() {
    autoWidth.value = !autoWidth.value
    try { localStorage.setItem(widthKey.value, String(autoWidth.value)) } catch {}
  }

  function persist(value: ColumnSetting[]) {
    settings.value = value
    try { localStorage.setItem(storageKey.value, JSON.stringify(value)) } catch {}
  }

  function show(key: string, shown: boolean) {
    if (!shown && visible.value.length === 1) return
    persist(settings.value.map(column => column.key === key ? { ...column, visible: shown } : column))
  }

  function pin(key: string) {
    persist(settings.value.map(column => column.key === key ? { ...column, pinned: !column.pinned } : column))
  }

  function reorder(key: string, targetKey: string, after: boolean) {
    if (key === targetKey) return
    const source = visible.value.find(column => column.key === key)
    const target = visible.value.find(column => column.key === targetKey)
    if (!source || !target) return
    const remaining = visible.value.filter(column => column.key !== key)
    const ordered = [...remaining.filter(column => column.pinned), ...remaining.filter(column => !column.pinned)]
    const destination = ordered.findIndex(column => column.key === targetKey) + Number(after)
    const previous = ordered[destination - 1]
    const following = ordered[destination]
    const pinned = previous?.pinned === false ? false : following?.pinned === true ? true : source.pinned
    const reordered: ColumnSetting[] = ordered.map(({ key, visible, pinned }) => ({ key, visible, pinned }))
    reordered.splice(destination, 0, { key, visible: true, pinned })
    const shownKeys = new Set(reordered.map(column => column.key))
    let index = 0
    persist(settings.value.map(column => shownKeys.has(column.key) ? reordered[index++]! : column))
  }

  return { available, visible, fields, autoWidth, toggleAutoWidth, show, pin, reorder, reset: () => persist(defaults()) }
}
