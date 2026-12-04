import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ApiClient, apiKey } from '../../api/client'
import { json, page, sessionWith } from '../../test/fixtures'
import { department, expertise, specialty, testRouter } from '../../test/intakeFixtures'
import ExpertisesPage from './ExpertisesPage.vue'
import { useSessionStore } from '../../stores/session'

describe('expertise registry', () => {
  it('searches after typing settles, ignores the previous response and cancels pending search on leave',async()=>{
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
    let finishOld!:(response:Response)=>void
    const searches:string[]=[],signals:AbortSignal[]=[]
    const client=new ApiClient(async(input,init)=>{
      const path=String(input)
      if(path.includes('filter-options'))return json({employees:[]})
      if(path.includes('/references/'))return json(page([]))
      searches.push(new URL(path,'http://localhost').searchParams.get('search')??'')
      if(searches.length===1){signals.push(init!.signal!);return new Promise(done=>{finishOld=done})}
      return json({count:1,results:[{...expertise,id:'current',registration_number:'432/1-1-26'}]})
    })
    const router=await testRouter('/expertises?state=in_progress')
    const wrapper=mount(ExpertisesPage,{global:{plugins:[sessionWith('expertise.view'),router],provide:{[apiKey as symbol]:client}}})
    try{
      await flushPromises()
      await wrapper.get('[name="search"]').setValue('43')
      expect(signals[0]!.aborted).toBe(true)
      await vi.advanceTimersByTimeAsync(200)
      await wrapper.get('[name="search"]').setValue('432')
      await vi.advanceTimersByTimeAsync(299);expect(searches).toEqual([''])
      await vi.advanceTimersByTimeAsync(1);await flushPromises()
      expect(searches).toEqual(['','432'])
      expect(router.currentRoute.value.query).toMatchObject({search:'432',state:'in_progress'})
      finishOld(json({count:1,results:[{...expertise,id:'old',registration_number:'Устаревший ответ'}]}));await flushPromises()
      expect(wrapper.get('[data-open-expertise]').text()).toBe('432/1-1-26')
      await wrapper.get('[name="search"]').setValue('432a');await vi.advanceTimersByTimeAsync(100)
      await wrapper.get('[name="search"]').setValue('432');await vi.advanceTimersByTimeAsync(300);await flushPromises()
      expect(searches).toEqual(['','432','432'])
      await wrapper.get('[name="search"]').setValue('');await vi.advanceTimersByTimeAsync(300);await flushPromises()
      expect(searches).toEqual(['','432','432',''])
      await wrapper.get('[name="search"]').setValue('99');wrapper.unmount()
      await vi.advanceTimersByTimeAsync(300);expect(searches).toEqual(['','432','432',''])
    }finally{wrapper.unmount();vi.useRealTimers()}
  })
  it('renders the complete lightweight collection including rows beyond the old page boundary',async()=>{
    const records=Array.from({length:41},(_,index)=>({...expertise,id:`record-${index+1}`,registration_number:`${index+1}/4-1-26`}))
    const paths:string[]=[]
    const client=new ApiClient(async input=>{const path=String(input);paths.push(path);if(path.includes('/references/'))return json(page([]));if(path.includes('filter-options'))return json({employees:[]});return json({count:records.length,results:records})})
    const router=await testRouter('/expertises?page=2&page_size=1')
    const wrapper=mount(ExpertisesPage,{global:{plugins:[sessionWith('expertise.view'),router],provide:{[apiKey as symbol]:client}}})
    await flushPromises()
    expect(wrapper.findAll('[data-open-expertise]')).toHaveLength(41)
    expect(wrapper.findAll('[data-open-expertise]').at(-1)?.text()).toBe('41/4-1-26')
    expect(wrapper.get('[data-registry-count]').text()).toContain('41')
    expect(wrapper.find('.pagination').exists()).toBe(false)
    expect(paths.some(path=>path.startsWith('/api/v1/expertises/registry/')&&!path.includes('page='))).toBe(true)
    wrapper.unmount()
  })
  it('rejects a truncated collection and offers retry instead of showing it as the complete list',async()=>{
    let complete=false
    const client=new ApiClient(async input=>String(input).includes('/references/')?json(page([])):String(input).includes('filter-options')?json({employees:[]}):json({count:complete?1:2,results:[expertise]}))
    const router=await testRouter('/expertises')
    const wrapper=mount(ExpertisesPage,{global:{plugins:[sessionWith('expertise.view'),router],provide:{[apiKey as symbol]:client}}})
    await flushPromises()
    expect(wrapper.find('[data-open-expertise]').exists()).toBe(false)
    expect(wrapper.text()).toContain('неполный список')
    complete=true;await wrapper.get('[data-retry-registry]').trigger('click');await flushPromises()
    expect(wrapper.findAll('[data-open-expertise]')).toHaveLength(1)
    wrapper.unmount()
  })
  it('keeps the previous selection during a refresh and a timeout until a manual retry succeeds', async () => {
    let registryCalls = 0
    let finishRefresh!: (response: Response) => void
    const client = new ApiClient(async input => {
      if (!String(input).includes('/expertises/registry/')) return json(page([]))
      registryCalls++
      if (registryCalls === 2) return new Promise(resolve => { finishRefresh = resolve })
      return json(page(registryCalls === 1 ? [expertise] : [{ ...expertise, registration_number: '152/4-1-26' }]))
    })
    const router = await testRouter('/expertises')
    const wrapper = mount(ExpertisesPage, { global: { plugins: [sessionWith('expertise.view'), router], provide: { [apiKey as symbol]: client } } })
    try {
      await flushPromises()
      await router.replace({ path: '/expertises', query: { search: '152' } })
      await flushPromises()
      expect(wrapper.get('[data-open-expertise]').text()).toBe(expertise.registration_number)
      expect(wrapper.get('[role="status"]').text()).toContain('предыдущая выборка')

      finishRefresh(json({ message: 'Истекло время ожидания.' }, 504))
      await flushPromises()
      expect(wrapper.get('[data-open-expertise]').text()).toBe(expertise.registration_number)
      expect(wrapper.get('[role="status"]').text()).toContain('предыдущая выборка')
      expect(wrapper.get('[role="alert"]').text()).toContain('не успел вернуть список')
      expect(registryCalls).toBe(2)

      await wrapper.get('[data-retry-registry]').trigger('click')
      await flushPromises()
      expect(registryCalls).toBe(3)
      expect(wrapper.get('[data-open-expertise]').text()).toBe('152/4-1-26')
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })
  it.each([401, 403])('clears previously loaded rows when a refresh returns %i', async status => {
    const client = new ApiClient(async input => String(input).includes('search=152')
      ? json({ code: 'permission_denied', message: 'Нет доступа.' }, status)
      : json(page([expertise])))
    const router = await testRouter('/expertises')
    const wrapper = mount(ExpertisesPage, { global: { plugins: [sessionWith('expertise.view'), router], provide: { [apiKey as symbol]: client } } })
    try {
      await flushPromises()
      expect(wrapper.find('[data-open-expertise]').exists()).toBe(true)
      await router.replace({ path: '/expertises', query: { search: '152' } })
      await flushPromises()
      expect(wrapper.find('[data-open-expertise]').exists()).toBe(false)
      expect(wrapper.get('[role="alert"]').text()).toContain('Нет доступа.')
    } finally { wrapper.unmount() }
  })
  it('cycles server sorting without page parameters and preserves filters and return links',async()=>{
    const paths:string[]=[]
    const client=new ApiClient(async input=>{const path=String(input);paths.push(path);if(path.includes('filter-options'))return json({employees:[]});return json(page(path.includes('/references/')?[]:[expertise]))})
    const router=await testRouter('/expertises?page=2&state=in_progress')
    const wrapper=mount(ExpertisesPage,{global:{plugins:[sessionWith('expertise.view'),router],provide:{[apiKey as symbol]:client}}})
    await flushPromises()
    for(const expected of ['registration_number','-registration_number','']){
      await wrapper.get('[data-sort-column="registration_number"]').trigger('click');await flushPromises()
      expect(router.currentRoute.value.query.page).toBeUndefined()
      expect(router.currentRoute.value.query.ordering??'').toBe(expected)
      const query=new URL(paths.filter(path=>path.startsWith('/api/v1/expertises/registry/?')).at(-1)!,'http://localhost').searchParams
      expect(query.has('page')).toBe(false)
      expect(query.get('state')).toBe('in_progress');expect(query.get('ordering')??'').toBe(expected)
      expect(new URL(wrapper.get('[data-open-expertise]').attributes('href')!,'http://localhost').searchParams.get('return')).toBe(router.currentRoute.value.fullPath)
    }
    wrapper.unmount()
  })
  it('downloads all applied URL filters without pagination only after a click', async () => {
    const downloads: string[] = [], saved: string[] = []
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:expertises')
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download) })
    const client = new ApiClient(async input => {
      const path = String(input)
      if (path.includes('/export.xlsx')) {
        downloads.push(path)
        return new Response('xlsx', { headers: {
          'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition':'attachment; filename="expertises-2026-10-29.xlsx"',
        } })
      }
      if (path.includes('filter-options')) return json({ employees: [] })
      return json(page([]))
    })
    const router = await testRouter('/expertises?search=151&state=suspended&calendar_days_min=0&calendar_days_max=12&department_id=d-4&specialty_id=s-1&employee_id=e-1&received_from=2026-01-01&received_to=2026-12-31&ordering=-registration_number&page=2&page_size=1')
    const wrapper = mount(ExpertisesPage, { global: { plugins: [sessionWith('expertise.view','expertise.export'),router], provide: { [apiKey as symbol]:client } } })
    try {
      await flushPromises(); expect(downloads).toEqual([])
      await wrapper.get('[name="search"]').setValue('not-yet-applied')
      await wrapper.get('[data-export-expertises]').trigger('click'); await flushPromises()
      expect(downloads).toHaveLength(1)
      const query = new URL(downloads[0]!, 'http://localhost').searchParams
      expect(Object.fromEntries(query)).toEqual({ search:'151', state:'suspended', calendar_days_min:'0', calendar_days_max:'12', department_id:'d-4', specialty_id:'s-1', employee_id:'e-1', received_from:'2026-01-01', received_to:'2026-12-31',ordering:'-registration_number' })
      expect(saved).toEqual(['expertises-2026-10-29.xlsx'])
      expect(createUrl).toHaveBeenCalledOnce()
    } finally { wrapper.unmount(); vi.restoreAllMocks() }
  })
  it('hides Excel download without export access', async () => {
    const client = new ApiClient(async input => String(input).includes('filter-options') ? json({employees:[]}) : json(page([])))
    const router = await testRouter('/expertises')
    const wrapper = mount(ExpertisesPage,{global:{plugins:[sessionWith('expertise.view'),router],provide:{[apiKey as symbol]:client}}})
    await flushPromises()
    expect(wrapper.find('[data-export-expertises]').exists()).toBe(false)
    wrapper.unmount()
  })
  it('shows a denied export without starting a browser download', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unexpected')
    const client = new ApiClient(async input => String(input).includes('/export.xlsx')
      ? json({code:'permission_denied',message:'Нет права выгружать эту выборку.'},403)
      : String(input).includes('filter-options') ? json({employees:[]}) : json(page([])))
    const router = await testRouter('/expertises')
    const wrapper = mount(ExpertisesPage,{global:{plugins:[sessionWith('expertise.view','expertise.export'),router],provide:{[apiKey as symbol]:client}}})
    try {
      await flushPromises(); await wrapper.get('[data-export-expertises]').trigger('click'); await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('Нет права выгружать эту выборку.')
      expect(createUrl).not.toHaveBeenCalled()
      expect(wrapper.get('[data-export-expertises]').attributes('disabled')).toBeUndefined()
    } finally { wrapper.unmount(); vi.restoreAllMocks() }
  })
  it('offers Google and file sync directly and opens review without applying expertise changes', async () => {
    const writes: { path:string; body:unknown }[] = []
    const client = new ApiClient(async (input, init) => {
      const path=String(input)
      if(path.includes('/csrf/'))return json({csrf_token:'t'})
      if(path.includes('/google-source/'))return json({configured:true,spreadsheet_id:'source-123456789',gid:'0',sheet_name:'Лист1',label:'Журнал',url:'https://docs.google.com/spreadsheets/d/source-123456789/edit'})
      if(init?.method==='POST'){writes.push({path,body:JSON.parse(String(init.body))});return json({batch:{id:'fresh-batch'}},201)}
      return path.includes('filter-options')?json({employees:[]}):json(page([]))
    })
    const router=await testRouter('/expertises?state=in_progress&page=2')
    router.addRoute({path:'/imports/:id/review',component:{template:'<p>Перечень изменений</p>'}})
    router.addRoute({path:'/imports',component:{template:'<p>Источники</p>'}})
    const pinia=sessionWith('expertise.view','imports.results.view','imports.preview','imports.reconcile','imports.apply')
    useSessionStore(pinia).user!.supported_modules=['journal_import_preview','journal_application','journal_google_preview']
    const wrapper=mount(ExpertisesPage,{global:{plugins:[pinia,router],provide:{[apiKey as symbol]:client}}})
    await flushPromises()
    expect(wrapper.find('[data-read-journal-source]').exists()).toBe(true)
    expect(wrapper.find('[data-upload-journal-file]').exists()).toBe(true)
    await wrapper.get('[data-read-journal-source]').trigger('click');await flushPromises()
    expect(writes).toHaveLength(1)
    expect(writes[0]!.path).toBe('/api/v1/imports/google-preview/')
    expect(router.currentRoute.value.path).toBe('/imports/fresh-batch/review')
    expect(router.currentRoute.value.query.return).toBe('/expertises?state=in_progress&page=2')
    wrapper.unmount()
  })
  it('labels an explicitly training material without inferring from the title',async()=>{
    const client=new ApiClient(async input=>String(input).includes('/references/')?json(page([])):String(input).includes('filter-options')?json({employees:[]}):json(page([{...expertise,material:{...expertise.material,is_demo:true}}])))
    const router=await testRouter('/expertises')
    const wrapper=mount(ExpertisesPage,{global:{plugins:[sessionWith('expertise.view'),router],provide:{[apiKey as symbol]:client}}})
    await flushPromises();expect(wrapper.text()).toContain('Учебная запись');wrapper.unmount()
  })
  it('restores state and calendar day range from the URL, forwards zero and retains filters in the work return link', async () => {
    const paths: string[] = []
    const client = new ApiClient(async input => {
      const path = String(input); paths.push(path)
      if (path.includes('/references/')) return json(page(path.includes('departments') ? [department] : [specialty]))
      if (path.includes('filter-options')) return json({ employees: [] })
      return json(page([expertise]))
    })
    const router = await testRouter('/expertises?state=suspended&calendar_days_min=0&calendar_days_max=12&page=1')
    const wrapper = mount(ExpertisesPage, { global: { plugins: [sessionWith('expertise.view'), router], provide: { [apiKey as symbol]: client } } })
    await flushPromises()
    await wrapper.get('[data-filter-column="state"]').trigger('click')
    const stateSelect = document.querySelector('[name="state"]')
    expect(stateSelect).toHaveProperty('value', 'suspended')
    expect(stateSelect?.closest('label')?.querySelector('.sr-only')?.textContent).toBe('Состояние')
    await wrapper.get('[data-registered-filters]').trigger('click')
    expect(wrapper.find('[data-clear-filter="calendar_days"]').exists()).toBe(true)
    expect(paths.some(path => path.includes('state=suspended') && path.includes('calendar_days_min=0') && path.includes('calendar_days_max=12'))).toBe(true)
    const link = new URL(wrapper.get('[data-open-expertise]').attributes('href')!, 'http://localhost')
    expect(link.searchParams.get('return')).toBe('/expertises?state=suspended&calendar_days_min=0&calendar_days_max=12&page=1')
    await wrapper.get('[data-inline-filter="calendar_days"]').trigger('click')
    const inline = wrapper.get('#registry-filters-panel form[data-column-filter]')
    expect(inline.get('[name="calendar_days_min"]').element).toHaveProperty('value', '0')
    expect(inline.get('[name="calendar_days_max"]').element).toHaveProperty('value', '12')
    await inline.get('[name="calendar_days_min"]').setValue('3')
    await inline.trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ state: 'suspended', calendar_days_min: '3', calendar_days_max: '12' })
    wrapper.unmount()
  })
  it('uses URL filters and keeps them in the detail return link', async () => {
    const paths: string[] = []
    const client = new ApiClient(async input => {
      const path = String(input); paths.push(path)
      if (path.includes('/references/')) return json(page(path.includes('departments') ? [department] : [specialty]))
      return json(page([expertise]))
    })
    const router = await testRouter('/expertises?search=151&department_id=d-4&page=2')
    const wrapper = mount(ExpertisesPage, { global: { plugins: [sessionWith('expertise.view'), router], provide: { [apiKey as symbol]: client } } })
    await flushPromises()
    expect(paths.some(path => path.includes('/expertises/registry/?') && path.includes('search=151') && path.includes('department_id=d-4') && !path.includes('page='))).toBe(true)
    expect(wrapper.find('.pagination').exists()).toBe(false)
    expect(wrapper.get('[data-registry-count]').text()).toContain('1')
    const detail = new URL(wrapper.get('[data-open-expertise]').attributes('href')!, 'http://localhost')
    expect(detail.pathname).toBe('/expertises/work-1')
    expect(detail.searchParams.get('return')).toBe('/expertises?search=151&department_id=d-4&page=2')
    await wrapper.get('[name="search"]').setValue('152')
    await wrapper.get('form[role=search]').trigger('submit'); await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ search: '152', department_id: 'd-4' })
    wrapper.unmount()
  })
})

it('projects shown columns and keeps filters when a pinned column is hidden and the page reopens', async () => {
  const calls: URLSearchParams[] = []
  const client = new ApiClient(async input => {
    const path = String(input)
    if (path.includes('/references/')) return json(page([]))
    if (path.includes('filter-options')) return json({ employees: [] })
    const params = new URL(path, 'http://localhost').searchParams
    calls.push(params)
    const row = params.has('fields') ? { id: 'work-1', registration_number: '151/4-1-26', material: 'Материал' } : expertise
    return json({ count: 1, results: [row] })
  })
  const pinia = sessionWith('expertise.view')
  const router = await testRouter('/expertises')
  const open = () => mount(ExpertisesPage, { attachTo: document.body, global: {
    plugins: [pinia, router], provide: { [apiKey as symbol]: client },
  } })
  let wrapper = open()
  try {
    await flushPromises()
    expect(calls.at(-1)?.get('fields')?.split(',')).toContain('material')
    await wrapper.get('[data-filter-column="material"]').trigger('click')
    const form = document.body.querySelector<HTMLFormElement>('form[data-column-filter]')!
    const input = form.querySelector<HTMLInputElement>('[name="f_material"]')!
    input.value = 'Материал'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    expect(router.currentRoute.value.query.f_material).toBe('Материал')
    await wrapper.get('[data-registry-columns]').trigger('click')
    await wrapper.get('[data-pin-column="material"]').trigger('click')
    expect(wrapper.get('th[data-column="material"]').attributes('data-pinned')).toBe('true')
    await wrapper.get('[data-show-column="material"]').setValue(false)
    await flushPromises()
    expect(calls.at(-1)?.get('fields')?.split(',')).not.toContain('material')
    expect(calls.at(-1)?.get('f_material')).toBe('Материал')
    wrapper.unmount()
    wrapper = open()
    await flushPromises()
    expect(wrapper.find('th[data-column="material"]').exists()).toBe(false)
    await wrapper.get('[data-registry-columns]').trigger('click')
    const pin = wrapper.get('[data-pin-column="material"]')
    expect(pin.attributes('aria-pressed')).toBe('true')
    await pin.trigger('click')
    expect(pin.attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('th[data-column="material"]').exists()).toBe(false)
    await pin.trigger('click')
    expect(wrapper.find('th[data-column="material"]').exists()).toBe(false)
    await wrapper.get('[data-show-column="material"]').setValue(true)
    await flushPromises()
    expect(wrapper.get('th[data-column="material"]').attributes('data-pinned')).toBe('true')
    await wrapper.get('[data-show-column="material"]').setValue(false)
    await flushPromises()
    await wrapper.get('[data-registered-filters]').trigger('click')
    await wrapper.get('[data-clear-filter="material"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.f_material).toBeUndefined()
  } finally {
    wrapper.unmount()
    localStorage.clear()
  }
})

it('fills spare width and recalculates pinned offsets without reloading the registry', async () => {
  const size = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(2000)
  const fetchRegistry = vi.fn(async () => json(page([expertise])))
  const client = new ApiClient(fetchRegistry)
  const router = await testRouter('/expertises')
  const pinia = sessionWith('expertise.view')
  const open = () => mount(ExpertisesPage, { global: {
    plugins: [pinia, router], provide: { [apiKey as symbol]: client },
  } })
  let wrapper = open()
  try {
    await flushPromises()
    await wrapper.get('[data-registry-columns]').trigger('click')
    await wrapper.get('[data-pin-column="material"]').trigger('click')
    const table = () => wrapper.get('table').element as HTMLTableElement
    const pinnedOffset = () => (wrapper.get('th[data-column="material"]').element as HTMLElement).style.left
    expect(table().style.width).toBe('1425px')
    expect(pinnedOffset()).toBe('162px')
    await wrapper.get('[data-registry-auto-width]').trigger('click')
    expect(table().style.width).toBe('2000px')
    expect(pinnedOffset()).toBe('227px')
    expect(fetchRegistry).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    wrapper = open()
    await flushPromises()
    expect(wrapper.get('[data-registry-auto-width]').attributes('aria-pressed')).toBe('true')
    expect(table().style.width).toBe('2000px')
    await wrapper.get('[data-registry-auto-width]').trigger('click')
    expect(table().style.width).toBe('1425px')
  } finally {
    wrapper.unmount()
    size.mockRestore()
    localStorage.clear()
  }
})

it('reorders columns by dragging and preserves the pin at the boundary', async () => {
  const client = new ApiClient(async () => json(page([expertise])))
  const router = await testRouter('/expertises')
  const pinia = sessionWith('expertise.view')
  const open = () => mount(ExpertisesPage, { global: {
    plugins: [pinia, router], provide: { [apiKey as symbol]: client },
  } })
  let wrapper = open()
  try {
    await flushPromises()
    await wrapper.get('[data-registry-columns]').trigger('click')
    const dragMaterialAfter = async (target: string) => {
      const transfer = new DataTransfer()
      const row = wrapper.get('[data-column-setting="' + target + '"]')
      await wrapper.get('[data-drag-column="material"]').trigger('dragstart', { dataTransfer: transfer })
      await row.trigger('dragover', { dataTransfer: transfer, clientY: 1 })
      await row.trigger('drop', { dataTransfer: transfer })
    }
    await dragMaterialAfter('registration_number')
    expect(wrapper.get('th[data-column="material"]').attributes('data-pinned')).toBeUndefined()
    await dragMaterialAfter('received_at')
    const headings = () => wrapper.findAll('th').map(header => header.attributes('data-column'))
    expect(headings().slice(0, 3)).toEqual(['registration_number', 'received_at', 'material'])
    wrapper.unmount()
    wrapper = open()
    await flushPromises()
    expect(headings().slice(0, 3)).toEqual(['registration_number', 'received_at', 'material'])
  } finally {
    wrapper.unmount()
    localStorage.clear()
  }
})
