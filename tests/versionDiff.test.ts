import test from 'node:test'
import assert from 'node:assert/strict'
import { projectSettings } from '../lib/projectSettings'
import { diffSnapshots, type SnapshotTask } from '../lib/versionDiff'

function task(partial: Partial<SnapshotTask> & Pick<SnapshotTask, 'task_code'>): SnapshotTask {
  return {
    id: partial.id ?? partial.task_code,
    task_code: partial.task_code,
    name: partial.name ?? `任务${partial.task_code}`,
    start_date: partial.start_date ?? '2026-06-01',
    end_date: partial.end_date ?? '2026-06-02',
    duration: partial.duration ?? 1,
    assignee: partial.assignee ?? null,
    percent_done: partial.percent_done ?? 0,
    is_milestone: partial.is_milestone ?? false,
    auto_schedule: partial.auto_schedule ?? true,
    note: partial.note ?? null,
    parent_id: partial.parent_id ?? null,
    order_index: partial.order_index ?? 0,
  }
}

test('review compares working duration and does not mark a unit-only settings change on every task', () => {
  const previousSettings = projectSettings()
  const settings = { ...previousSettings, calendar: { ...previousSettings.calendar, weekdays:[1,2,3,4,5] } }
  const fri = task({ task_code:'1', start_date:'2026-12-11', end_date:'2026-12-13', duration:2880 })
  const moved = { ...fri, end_date:'2026-12-15', duration:5760 }
  const week = { ...settings, durationStep: 'week' } as const
  assert.deepEqual(diffSnapshots([fri],[moved],{previousSettings, settings})[0].changes,
    [{ field:'结束日期',old:'2026-12-13',new:'2026-12-15' }])
  assert.deepEqual(diffSnapshots([fri],[moved],{previousSettings,settings:week})[0].changes?.at(-1),
    { field:'工期',old:'2天',new:'0.4周' })
  assert.deepEqual(diffSnapshots([fri],[{...fri,end_date:'2026-12-13T00:00:00'}],{previousSettings,settings:week}),[])
})

test('a day-axis review preserves same-day hour changes and the working duration unit', () => {
  const old = task({task_code:'1', start_date:'2026-12-11T09:00:00',end_date:'2026-12-11T12:00:00',duration:180})
  const next = {...old,end_date:'2026-12-11T14:00:00',duration:300}
  assert.deepEqual(diffSnapshots([old],[next],{isMinute:false})[0].changes,[
    {field:'结束日期',old:'2026-12-11 12:00',new:'2026-12-11 14:00'},
    {field:'工期',old:'3小时',new:'5小时'},
  ])
  const later = {...old,start_date:'2026-12-11T10:00:00',end_date:'2026-12-11T13:00:00'}
  assert.deepEqual(diffSnapshots([old],[later])[0].changes?.map(c=>c.field),['开始日期','结束日期'])
})

test('hour-specific bounds survive the day-axis change review', () => {
  const old = {...task({task_code:'3'}), constraint_date:'2026-12-17T09:00:00', deadline:'2026-12-17T13:00:00'}
  const next = {...old, constraint_date:'2026-12-17T10:00:00', deadline:'2026-12-17T14:00:00'}
  assert.deepEqual(diffSnapshots([old],[next],{isMinute:false})[0].changes,[
    {field:'限制日期',old:'2026-12-17 09:00',new:'2026-12-17 10:00'},
    {field:'截止日期',old:'2026-12-17 13:00',new:'2026-12-17 14:00'},
  ])
})

test('day-level diff ignores sub-day date and duration unit noise', () => {
  const oldTasks = [
    task({ task_code: '1', start_date: '2026-06-01', end_date: '2026-06-12', duration: 11 }),
  ]
  const newTasks = [
    task({ task_code: '1', start_date: '2026-06-01T00:39:00', end_date: '2026-06-12T00:39:00', duration: 15840 }),
  ]

  assert.deepEqual(diffSnapshots(oldTasks, newTasks, { isMinute: false }), [])
})

test('a note-only edit appears in the change review and preserves its full text', () => {
  const oldTask = task({ task_code: '55' })
  const note = '2026-10-15 设备到货延期\n安装顺延至下周'
  const changes = diffSnapshots([oldTask], [{ ...oldTask, note }])
  assert.deepEqual(changes[0].changes, [{ field: '备注', old: '(空)', new: note }])
  assert.deepEqual(diffSnapshots([{ ...oldTask, note }], [{ ...oldTask, note }]), [])
  assert.deepEqual(diffSnapshots([oldTask], [{ ...oldTask, note: '' }]), [])
})

test('parent-only changes appear in review even when dates and sibling order stay unchanged', () => {
  const a = task({ task_code: '1', name: '原父任务' })
  const b = task({ task_code: '2', name: '新父任务' })
  const child = task({ task_code: '3', parent_id: a.id })
  for (const [parent_id, label] of [[b.id, b.name], [null, '顶级任务']] as const) {
    const diff = diffSnapshots([a, b, child], [a, b, { ...child, parent_id }])
    assert.equal(diff.length, 1)
    assert.equal(diff[0].task_code, child.task_code)
    assert.deepEqual(diff[0].changes, [{ field: '父任务', old: a.name, new: label }])
  }
  assert.deepEqual(diffSnapshots([a, child], [{ ...a, name: '父任务改名' }, child]).map(d => d.task_code), [a.task_code])
})

test('reports task type changes between auto and manual', () => {
  const diffs = diffSnapshots(
    [task({ task_code: '1', auto_schedule: true })],
    [task({ task_code: '1', auto_schedule: false })],
    { isMinute: false },
  )

  assert.equal(diffs.length, 1)
  assert.deepEqual(diffs[0].changes, [
    { field: '任务类型', old: '自动', new: '手动' },
  ])
})

test('moving a task away from a lunch break reports the extra hour even at the same elapsed duration', () => {
  const old = task({ task_code:'1', start_date:'2026-12-11T11:00:00', end_date:'2026-12-11T14:00:00', duration:180 })
  const next = { ...old, start_date:'2026-12-11T14:00:00', end_date:'2026-12-11T17:00:00' }
  const base = projectSettings(null, true)
  const settings = { ...base, calendar: { ...base.calendar, startHour:9, endHour:18, breakStart:12, breakEnd:13 } }
  const [diff] = diffSnapshots([old],[next],{isMinute:true, previousSettings:settings, settings})
  assert.deepEqual(diff.changes?.find(c=>c.field==='工期'),{field:'工期',old:'2小时',new:'3小时'})
})

test('day-level diff reports whole-day schedule changes', () => {
  const diffs = diffSnapshots(
    [task({ task_code: '33', start_date: '2026-06-03', end_date: '2026-06-06', duration: 3 })],
    [task({ task_code: '33', start_date: '2026-06-12T00:39:00', end_date: '2026-06-15T00:39:00', duration: 4320 })],
    { isMinute: false },
  )

  assert.equal(diffs.length, 1)
  assert.deepEqual(diffs[0].changes, [
    { field: '开始日期', old: '2026-06-03', new: '2026-06-12' },
    { field: '结束日期', old: '2026-06-06', new: '2026-06-15' },
  ])
})

test('minute-level diff keeps minute changes visible', () => {
  const diffs = diffSnapshots(
    [task({ task_code: '1', start_date: '2026-06-01T00:00:00', end_date: '2026-06-02T00:00:00', duration: 1440 })],
    [task({ task_code: '1', start_date: '2026-06-01T00:39:00', end_date: '2026-06-02T00:39:00', duration: 1440 })],
    { isMinute: true },
  )

  assert.equal(diffs.length, 1)
  assert.deepEqual(diffs[0].changes, [
    { field: '开始日期', old: '2026-06-01 00:00', new: '2026-06-01 00:39' },
    { field: '结束日期', old: '2026-06-02 00:00', new: '2026-06-02 00:39' },
  ])
})

test('change tracking follows immutable IDs across renames and renumbering', () => {
  const original = task({ id: 'stable-id', task_code: '1', name: '安装' })
  const diffs = diffSnapshots([original], [{ ...original, task_code: '17', name: '设备安装' }])
  assert.equal(diffs.length, 1)
  assert.equal(diffs[0].task_id, 'stable-id')
  assert.equal(diffs[0].type, 'changed')
  assert.deepEqual(diffs[0].changes, [{ field: '编号', old: '1', new: '17' }, { field: '任务名称', old: '安装', new: '设备安装' }])
  const replaced = diffSnapshots([original], [{ ...original, id: 'different-id' }])
  assert.deepEqual(replaced.map(d => [d.task_id, d.type]), [['different-id', 'added'], ['stable-id', 'removed']])
})

test('change review includes constraints and cleared dates', () => {
  const original = { ...task({ task_code: '1' }), constraint_type: 'muststarton', constraint_date: '2030-01-01T09:00:00' }
  const diffs = diffSnapshots([original], [{ ...original, constraint_type: 'asap', constraint_date: null }], { isMinute: true })
  assert.deepEqual(diffs[0].changes, [{ field: '限制类型', old: 'muststarton', new: 'asap' }, { field: '限制日期', old: '2030-01-01 09:00', new: '(空)' }])
})
