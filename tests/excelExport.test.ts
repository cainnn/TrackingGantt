import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as XLSX from 'xlsx'
import * as workCalendar from '../lib/workCalendar'
import * as excelCustomFields from '../lib/client/excelCustomFields'
import { projectSettings, type ProjectSettings } from '../lib/projectSettings'
import * as clientTime from '../lib/clientTime'
import * as taskStatus from '../lib/taskStatus'
import * as taskOutline from '../lib/taskOutline'
import * as planBaseline from '../lib/planBaseline'
import * as taskCustomFields from '../lib/taskCustomFields'
import * as taskAttributeTransfer from '../lib/taskAttributeTransfer'
import { parseExcelFile } from '../lib/client/excelImport'
import type { Task, Dependency, TaskCustomField, PlanBaseline } from '../types'

// 执行真实导出、状态计算和 ExcelJS，仅替换浏览器下载。
function loadExporter() {
  const saved: Blob[] = []
  const source = readFileSync(resolve(__dirname, '../../lib/client/excelExport.ts'), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText
  const output: { exportToExcel?: (
    tasks: Task[], deps: Dependency[], name: string, statusDate?: string | null,
    lines?: [], options?: { settings?:ProjectSettings; isMinute?: boolean; customFields?: TaskCustomField[]; planBaseline?: PlanBaseline | null; taskNumbers?: ReadonlyMap<string, string> },
  ) => Promise<void> } = {}
  const requireActual = createRequire(__filename)
  runInNewContext(compiled, {
    exports: output,
    Blob,
    require: (name: string) => {
      if (name === 'file-saver') return { saveAs: (blob: Blob) => saved.push(blob) }
      if (name === '../clientTime') return clientTime
      if (name === '../workCalendar') return workCalendar
      if (name === './excelCustomFields') return excelCustomFields
      if (name === '../taskCustomFields') return taskCustomFields
      if (name === '../taskAttributeTransfer') return taskAttributeTransfer
      if (name === '../taskStatus') return taskStatus
      if (name === '../taskOutline') return taskOutline
      if (name === '../planBaseline') return planBaseline
      return requireActual(name)
    },
  })
  assert.ok(output.exportToExcel)
  return { exportToExcel: output.exportToExcel, saved }
}

function task(id: string, duration: number, parentId: string | null = null): Task {
  return {
    id, project_id: 'excel-test', task_code: id, name: `任务${id}`, parent_id: parentId,
    assignee: '张三', start_date: '2026-06-01T00:00:00', end_date: '2026-06-04T00:00:00',
    duration, duration_unit: 'minute', percent_done: 0, is_milestone: duration === 0,
    note: null, order_index: Number(id), is_deleted: false, deleted_at: null,
    created_at: '2026-06-01T00:00:00', updated_at: '2026-06-01T00:00:00',
  }
}

test('exports days by default on main and assignee sheets and imports without changing durations', async () => {
  const { exportToExcel, saved } = loadExporter()
  const tasks = [task('1', 4320), task('2', 2880, '1'), task('3', 0, '1')]
  const deps: Dependency[] = [{
    id: 'dep', project_id: 'excel-test', from_task_id: '2', to_task_id: '3', type: 2, lag: 1440,
  }]

  for (const options of [undefined, { isMinute: false }]) {
    await exportToExcel(tasks, deps, '天级项目', undefined, undefined, options)
    const blob = saved[saved.length - 1]
    const wb = XLSX.read(await blob.arrayBuffer())
    assert.deepEqual(wb.SheetNames, ['任务', '张三', taskAttributeTransfer.TASK_FIELDS_SHEET])
    assert.equal(wb.Workbook?.Sheets?.find(s => s.name === taskAttributeTransfer.TASK_FIELDS_SHEET)?.Hidden, 1)
    for (const name of ['任务', '张三']) {
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[name])
      assert.deepEqual(rows.map(row => row['工期(天)']), [3, 2, 0])
      assert.equal(rows[0]['工期(分钟)'], undefined)
      assert.equal(rows[2]['延迟'], 1)
    }
    const parsed = await parseExcelFile(new File([blob], 'days.xlsx'), options)
    assert.deepEqual(parsed.tasks.map(t => t.duration), tasks.map(t => t.duration))
    assert.equal(parsed.dependencies[0].lag, 1440)
    assert.equal(parsed.tasks[1].parent_task_code, '1')
    assert.equal(parsed.tasks[2].is_milestone, true)
  }
  assert.deepEqual(tasks.map(t => t.duration), [4320, 2880, 0])
})

test('work-week exports add numeric working duration but import the original date span without a custom attribute', async () => {
  const { exportToExcel, saved } = loadExporter()
  const initial = projectSettings()
  const settings: ProjectSettings = { ...initial, calendar:{ ...initial.calendar, weekdays:[1,2,3,4,5] }, durationStep:'week' }
  const fri = { ...task('1', 5760), start_date:'2026-12-11T00:00:00', end_date:'2026-12-15T00:00:00' }
  await exportToExcel([fri], [], '现场施工', undefined, undefined, { settings })
  const wb = XLSX.read(await saved[0].arrayBuffer())
  for (const sheet of ['任务','张三']) {
    const [row] = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheet])
    assert.equal(row['工期(天)'],4)
    assert.equal(row['工期(周，按工作日历)'],0.4)
  }
  const parsed = await parseExcelFile(new File([saved[0]], '现场施工.xlsx'))
  assert.equal(parsed.tasks[0].duration,5760)
  assert.equal(parsed.tasks[0].end_date?.slice(0,10),'2026-12-15')
  assert.equal(parsed.customFields?.length ?? 0,0)
})

test('exports hourly projects with exact legacy durations and keeps subsequent day exports in days', async () => {
  const { exportToExcel, saved } = loadExporter()
  const tasks = [task('1', 75), task('2', 30), task('3', 0)]
  const deps: Dependency[] = [{
    id: 'dep', project_id: 'excel-test', from_task_id: '1', to_task_id: '2', type: 2, lag: 15,
  }]
  await exportToExcel(tasks, deps, '分钟级项目', '2026-06-01T09:30:00', undefined, { isMinute: true })
  const blob = saved[0]
  const wb = XLSX.read(await blob.arrayBuffer())
  for (const name of ['任务', '张三']) {
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[name])
    assert.deepEqual(rows.map(row => row['工期(小时)']), [1.25, 0.5, 0])
    assert.equal(rows[0]['工期(天)'], undefined)
    assert.equal(rows[1]['延迟'], 0.25)
  }
  const parsed = await parseExcelFile(new File([blob], 'minutes.xlsx'), { isMinute: true })
  assert.deepEqual(parsed.tasks.map(t => t.duration), [75, 30, 0])
  assert.equal(parsed.dependencies[0].lag, 15)
  assert.equal(parsed.statusDate, '2026-06-01T09:30:00')
  const defaultParsed = await parseExcelFile(new File([blob], 'minutes.xlsx'))
  assert.equal(defaultParsed.dependencies[0].lag, 15)

  await exportToExcel([task('1', 1440)], [], '天级项目')
  const dayWorkbook = XLSX.read(await saved[1].arrayBuffer())
  const dayRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(dayWorkbook.Sheets['任务'])
  assert.equal(dayRows[0]['工期(天)'], 1)
  assert.equal(dayRows[0]['工期(分钟)'], undefined)
})

test('exports actual custom columns as exact text and reimports their definitions and values', async () => {
  const { exportToExcel, saved } = loadExporter()
  const money: TaskCustomField = { id: '00000000-0000-4000-8000-000000000001', name: '支出金额', type: 'money', unit: '元' }
  const choice: TaskCustomField = { id: '00000000-0000-4000-8000-000000000002', name: '付款状态', type: 'select', options: ['未付款', '已付款'] }
  const items = [
    { ...task('1', 1440), custom_values: { [money.id]: '999999999999999999.99', [choice.id]: '已付款' } },
    { ...task('2', 1440), custom_values: { [money.id]: '0.00', [choice.id]: '' } },
    { ...task('3', 1440), custom_values: {} },
  ]
  await exportToExcel(items, [], '自定义属性', null, undefined, { customFields: [money, choice] })
  const workbook = XLSX.read(await saved[0].arrayBuffer())
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets['任务'])
  assert.equal(rows[0]['属性：支出金额（元）'], '999999999999999999.99')
  assert.equal(rows[1]['属性：支出金额（元）'], '0.00')
  assert.equal(workbook.Workbook?.Sheets?.find(s => s.name === taskCustomFields.CUSTOM_FIELDS_SHEET)?.Hidden, 1)
  const parsed = await parseExcelFile(new File([saved[0]], '属性.xlsx'))
  assert.deepEqual(parsed.customFields, [money, choice])
  assert.deepEqual(parsed.tasks[0].custom_values, items[0].custom_values)
  assert.deepEqual(parsed.tasks[1].custom_values, items[1].custom_values)
  assert.deepEqual(parsed.tasks[2].custom_values, {})
  assert.deepEqual(parsed.tasks[2].custom_fields, [], 'attributes on other tasks must not attach to an empty task')
})

test('Excel task-owned attributes roundtrip independently, including same names of different types and external edits', async () => {
  const { exportToExcel, saved } = loadExporter()
  const a: TaskCustomField = { id: '00000000-0000-4000-8000-000000000001', name: '自定值', type: 'money' }
  const b: TaskCustomField = { id: '00000000-0000-4000-8000-000000000002', name: '自定值', type: 'text' }
  const items = [
    { ...task('1', 1440), custom_fields: [a], custom_values: { [a.id]: '' } },
    { ...task('2', 1440), custom_fields: [b], custom_values: { [b.id]: '000123' } },
    { ...task('3', 1440), custom_fields: [], custom_values: {} },
  ]
  await exportToExcel(items, [], '独立属性')
  const parsed = await parseExcelFile(new File([saved[0]], '独立.xlsx'))
  parsed.tasks.forEach((t, i) => {
    assert.deepEqual(t.custom_fields, items[i].custom_fields)
    assert.deepEqual(t.custom_values, items[i].custom_values)
  })
  const workbook = XLSX.read(await saved[0].arrayBuffer())
  const sheet = workbook.Sheets['任务']
  const headers = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 })[0]
  const moneyColumn = headers.indexOf('属性：自定值')
  assert.ok(moneyColumn >= 0)
  sheet[XLSX.utils.encode_cell({ r: 1, c: moneyColumn })] = { t: 's', v: '234.56' }
  const edited = await parseExcelFile(new File([XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })], '修改.xlsx'))
  assert.equal(edited.tasks[0].custom_values?.[a.id], '234.56')
  assert.deepEqual(edited.tasks[1].custom_fields, [b])
  assert.deepEqual(edited.tasks[2].custom_fields, [])
})

test('large task attribute schemas span metadata cells without Excel truncation', async () => {
  const { exportToExcel, saved } = loadExporter()
  const fields: TaskCustomField[] = Array.from({ length: 6 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `自定义选项${i}`, type: 'select',
    options: Array.from({ length: 100 }, (_, j) => `${j}${'描述'.repeat(35)}`),
  }))
  await exportToExcel([{ ...task('1', 1440), custom_fields: fields, custom_values: {} }], [], '大属性配置')
  const workbook = XLSX.read(await saved[0].arrayBuffer())
  const parts = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[taskAttributeTransfer.TASK_FIELDS_SHEET])
  assert.ok(parts.length > 1)
  assert.ok(parts.every(part => String(part['归属']).length <= 20_000))
  const parsed = await parseExcelFile(new File([saved[0]], '大配置.xlsx'))
  assert.deepEqual(parsed.tasks[0].custom_fields, fields)
})


test('filtered Excel refers to the original outline in delay reasons while keeping task codes for import', async () => {
  const { exportToExcel, saved } = loadExporter()
  const original = [task('10',4320),task('49',4320),task('50',4320,'49'),task('60',4320,'49'),task('61',4320,'49')]
  const baseline = planBaseline.makeCurrentPlanBaseline(original, 'a'.repeat(64), 'b', '批准', '2026-06-01T00:00:00')
  const { numbers } = taskOutline.buildTaskOutline(original)
  const visible = original.slice(3).map(t => ({ ...t, parent_id:null, end_date:'2026-06-05T00:00:00',duration:5760 }))
  const dep = { id:'link', project_id:'excel-test', from_task_id:'60', to_task_id:'61', type:2, lag:0 } as Dependency
  await exportToExcel(visible, [dep], '当前图表', '2026-06-02', [], { planBaseline:baseline, taskNumbers:numbers })
  const wb = XLSX.read(await saved[0].arrayBuffer())
  for (const name of ['任务','张三']) {
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[name])
    assert.deepEqual(rows.map(row=>String(row['任务编码'])), ['60','61'])
    assert.equal(rows[1]['前置依赖'], '60FS')
    assert.match(String(rows[1]['状态']), /上游「2\.2 任务60」/)
  }
})

test('Excel status and three schedule variances use the fixed baseline, never legacy last-edit dates', async () => {
  const { exportToExcel, saved } = loadExporter()
  const original = task('1', 4320)
  const baseline = planBaseline.makeCurrentPlanBaseline([original], 'a'.repeat(64), 'b', '批准', '2026-06-01T00:00:00')
  const current = { ...original, start_date: '2026-06-02T00:00:00', end_date: '2026-06-06T00:00:00', duration: 5760, baseline_end_date: '2026-06-06T00:00:00' }
  await exportToExcel([current], [], '基线', '2026-06-03', [], { planBaseline: baseline })
  const workbook = XLSX.read(await saved[0].arrayBuffer())
  for (const name of ['任务', '张三']) {
    const row = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[name])[0]
    assert.equal(row['基线开始'], '2026-06-01 00:00')
    assert.equal(row['基线结束'], '2026-06-04 00:00')
    assert.equal(row['基线工期'], '3天')
    assert.equal(row['基线开始偏差'], '+1天')
    assert.equal(row['基线完成偏差'], '+2天')
    assert.equal(row['基线工期偏差'], '+1天')
    assert.match(String(row['状态']), /延期 \+2天/)
  }
  await exportToExcel([current], [], '无基线', '2026-06-03')
  const missing = XLSX.utils.sheet_to_json<Record<string, unknown>>(XLSX.read(await saved[1].arrayBuffer()).Sheets['任务'])[0]
  assert.equal(missing['基线结束'], '')
  assert.equal(missing['基线完成偏差'], '—')
  assert.match(String(missing['状态']), /尚未设置固定基线/)
})
