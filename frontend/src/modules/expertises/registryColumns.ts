import type { ExpertiseRegistryRow } from '../../api/types'

export type RegistryValue = string | number | boolean | string[] | null
export type RegistryRow = Partial<Record<string, RegistryValue>> & { id: string }
export interface FilterOption { value: string; label: string }
export interface FilterField {
  name: string
  label: string
  type: 'text' | 'date' | 'number' | 'select'
  source?: 'departments' | 'specialties' | 'employees'
  options?: FilterOption[]
  step?: string
}
interface RegistryColumn {
  key: string
  label: string
  group: string
  width: number
  filters: FilterField[]
  labels?: Record<string, string>
}

const states = { in_progress: 'В производстве', suspended: 'Приостановлена', completed: 'Завершена', without_execution: 'Без исполнения' }
const natures = { primary: 'Первичная', repeated: 'Повторная', additional: 'Дополнительная' }
const origin = { native: 'Новый учёт', historical: 'Перенос журнала' }
const result = { expert_conclusion: 'Заключение эксперта', research_act: 'Акт экспертного исследования', sndz: 'СНДЗ' }
const flags = { true: 'Да', false: 'Нет', unknown: 'Не указано' }
const options = (values: Record<string, string>) => Object.entries(values).map(([value, label]) => ({ value, label }))
const date = (from: string, to: string): FilterField[] => [
  { name: from, label: 'С даты', type: 'date' },
  { name: to, label: 'По дату', type: 'date' },
]
const number = (min: string, max: string, step = '1'): FilterField[] => [
  { name: min, label: 'От', type: 'number', step },
  { name: max, label: 'До', type: 'number', step },
]
const choose = (name: string, label: string, values: Record<string, string>): FilterField[] => [
  { name, label, type: 'select', options: options(values) },
]
const reference = (name: string, label: string, source: FilterField['source']): FilterField[] => [
  { name, label, type: 'select', source },
]
const work = 'Экспертиза', caseGroup = 'Материалы дела', timing = 'Сроки и выдача', results = 'Результат'
const column = (key: string, label: string, group: string, width: number, filters: FilterField[] = [{ name: 'f_' + key, label: 'Содержит', type: 'text' }], labels?: Record<string, string>): RegistryColumn =>
  ({ key, label, group, width, filters, labels })
const dateColumn = (key: string, label: string, group: string) => column(key, label, group, 148, date('f_' + key + '_from', 'f_' + key + '_to'))
const numberColumn = (key: string, label: string, group: string, step?: string) =>
  column(key, label, group, 146, number('f_' + key + '_min', 'f_' + key + '_max', step))

export const registryColumns = [
  column('registration_number', 'Номер экспертизы', work, 162),
  column('material', 'Материал', work, 242),
  column('received_at', 'Поступление', work, 142, date('received_from', 'received_to')),
  column('department', 'Отдел', work, 160, reference('department_id', 'Отдел', 'departments')),
  column('specialty', 'Специальность', work, 205, reference('specialty_id', 'Специальность', 'specialties')),
  column('executors', 'Исполнители', work, 193, reference('employee_id', 'Исполнитель', 'employees')),
  column('appointment_nature', 'Характер назначения', work, 164, choose('f_appointment_nature', 'Характер назначения', natures), natures),
  column('state', 'Состояние', work, 157, choose('state', 'Состояние', states), states),
  column('historical_number', 'Исторический номер', work, 162),
  column('origin_kind', 'Источник записи', work, 160, choose('f_origin_kind', 'Источник записи', origin), origin),
  column('category_code', 'Категория номера', work, 145),
  column('is_commission', 'Комиссионная', work, 145, choose('f_is_commission', 'Комиссионная', flags), flags),
  column('complex_group', 'Комплексная группа', work, 177),
  column('is_demo', 'Учебная запись', work, 138, choose('f_is_demo', 'Учебная запись', { true: 'Да', false: 'Нет' }), flags),
  column('authority_type', 'Тип органа', caseGroup, 158),
  column('authority_name', 'Назначивший орган', caseGroup, 210),
  column('official', 'Должностное лицо', caseGroup, 190),
  column('contact', 'Контакт', caseGroup, 190),
  column('case_number', 'Номер дела', caseGroup, 170),
  column('case_description', 'Описание дела', caseGroup, 240),
  column('basis_text', 'Документ-основание', caseGroup, 220),
  column('inventory', 'Перечень материалов', caseGroup, 240),
  column('issued_on', 'Дата выдачи', timing, 148, [
    ...date('issued_from', 'issued_to'),
    ...choose('issued_missing', 'Наличие даты', { true: 'Дата выдачи не указана', false: 'Дата выдачи указана' }),
  ]),
  column('calendar_days', 'Календарные дни', timing, 155, number('calendar_days_min', 'calendar_days_max')),
  dateColumn('ended_on', 'Дата окончания', timing),
  numberColumn('suspension_count', 'Приостановки', timing),
  dateColumn('initial_due_on', 'Исходный срок', timing),
  dateColumn('requested_due_on', 'Запрошенный срок', timing),
  dateColumn('agreed_due_on', 'Согласованный срок', timing),
  column('delay_reason', 'Причина задержки', timing, 185),
  column('notification_sent', 'Уведомление отправлено', timing, 198, choose('f_notification_sent', 'Уведомление отправлено', flags), flags),
  dateColumn('notification_on', 'Дата уведомления', timing),
  column('extension_requested', 'Продление запрошено', timing, 183, choose('f_extension_requested', 'Продление запрошено', flags), flags),
  dateColumn('request_on', 'Дата запроса продления', timing),
  column('deadline_breached', 'Срок нарушен', timing, 148, choose('f_deadline_breached', 'Срок нарушен', flags), flags),
  column('result_kind', 'Вид результата', results, 180, choose('f_result_kind', 'Вид результата', result), result),
  numberColumn('complexity_level', 'Сложность', results),
  numberColumn('questions', 'Вопросы', results),
  numberColumn('categorical', 'Категорические', results),
  numberColumn('probable', 'Вероятностные', results),
  numberColumn('unresolved', 'Нерешённые', results),
  column('unresolved_reason', 'Причина нерешённых вопросов', results, 245),
  numberColumn('amount', 'Цена', results, '0.01'),
]

export type { RegistryColumn }

export const defaultVisibleColumns = registryColumns.slice(0, 8).map(item => item.key)
export const filterKeys = ['search', ...registryColumns.flatMap(item => item.filters.map(field => field.name))]

const missingLabels: Record<string, string> = {
  specialty: 'Специальность не уточнена',
  appointment_nature: 'Характер не уточнён',
}

export function displayValue(column: RegistryColumn, value: RegistryValue | undefined): string {
  if (value === null || value === undefined || value === '') return column.labels?.unknown ?? missingLabels[column.key] ?? '—'
  return column.labels?.[String(value)] ?? String(value)
}

export function normalizeRow(row: RegistryRow | ExpertiseRegistryRow): RegistryRow {
  if (!('receipt' in row) || !row.receipt || typeof row.receipt !== 'object') return row as RegistryRow
  const legacy = row as ExpertiseRegistryRow
  const { material, department, specialty } = legacy
  return {
    id: legacy.id, registration_number: legacy.registration_number, historical_number: legacy.historical_number,
    origin_kind: legacy.origin_kind, material: material.title, is_demo: !!material.is_demo,
    received_at: legacy.receipt.received_at, department: department.code + ' · ' + department.name,
    specialty: specialty ? specialty.code + ' · ' + specialty.name : null,
    executors: legacy.current_assignments.length ? legacy.current_assignments.map(item => item.employee.full_name)
      : legacy.historical?.current_participants.map(item => item.full_name) ?? [],
    appointment_nature: legacy.appointment_nature, is_commission: legacy.is_commission,
    complex_group: legacy.complex_group?.title ?? null, state: legacy.state,
  }
}
