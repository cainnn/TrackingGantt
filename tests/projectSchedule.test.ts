import test from 'node:test'
import assert from 'node:assert/strict'
import type { Dependency, Task } from '../types'
import { fullWeek, projectSettings } from '../lib/projectSettings'
import { projectScheduleProposal } from '../lib/projectSchedule'
import { defaultTaskSchedule, buildTaskScheduleEdit } from '../lib/clientTaskEdit'
import { runFullCascade } from '../lib/clientScheduling'
import { buildBulkEdit } from '../lib/clientBulkEdit'
import { applyGridPaste } from '../lib/clientGridEdit'
import { cascadeDragSuccessors } from '../lib/clientDragScheduling'
import { planDependencyRemoval } from '../lib/dependencyRemoval'
import { planTaskDeletion } from '../lib/taskDeletion'
import { planUnlinkedTaskStarts } from '../lib/unlinkedTaskSchedule'
import { findPlanScheduleConflicts } from '../lib/planScheduleValidation'
import { forecastFinish, scheduleStatusTasks } from '../lib/statusScheduling'
import { estimateSpan, moveToWork, type ScheduleOptions } from '../lib/effort'

const calendar = { ...fullWeek(), weekdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, breakStart: 12, breakEnd: 13 }
const settings = { ...projectSettings(), calendar }
const on = { isMinute: false, settings }
const off = { ...on, settings: { ...settings, autoSchedule: false } }
const date = (day: number) => '2026-12-' + String(day).padStart(2,'0') + 'T00:00:00'
const task = (id: string, day: number, days = 1, patch: Partial<Task> = {}) => ({
  id, name: id, project_id: 'p', task_code: id, start_date: date(day), end_date: date(day + days), duration: days * 1440,
  auto_schedule: true, order_index: 0, parent_id: null, percent_done: 0, ...patch,
}) as Task
const dep = (from: string, to: string, type = 2, lag = 0): Dependency => ({
  id: from + to, from_task_id: from, to_task_id: to, project_id: 'p', type, lag,
})
const a = task('a', 11), b = task('b', 10, 2), link = dep('a','b')

test('turning off project scheduling preserves dependencies and dates across edit, drag, deletion and save', () => {
  assert.deepEqual(runFullCascade([a,b], [link], off), [])
  assert.deepEqual(cascadeDragSuccessors([a,b], [link], {a}, ['b'], off), {a})
  assert.deepEqual(planDependencyRemoval([a,b], [link], ['ab'], { ...off, removalDate: date(1) }).updatedTasks, [])
  assert.deepEqual(planTaskDeletion([a,b], [link], ['a'], { ...off, operationId:'delete', deletionDate:date(15) }).updatedTasks, [])
  assert.deepEqual(planUnlinkedTaskStarts([a,b], [link], {...off, anchorDate: date(1)}).updatedTasks, [])
  assert.deepEqual(findPlanScheduleConflicts([a,b], [link], off.settings), [])
  assert.equal(findPlanScheduleConflicts([a,b], [link], settings).length, 1)
  assert.ok(findPlanScheduleConflicts([a,b], [link,dep('b','a')], off.settings).some(s => s.includes('循环')))
  assert.ok(findPlanScheduleConflicts([a,task('bad',11,-1)], [], off.settings).length)
  assert.equal(buildTaskScheduleEdit(b,[link],'start_date',date(9),false,off.settings).start_date,date(9))
  assert.deepEqual(buildTaskScheduleEdit(b,[link],'start_date',date(9),false,settings), {})
  const parent = task('p', 1)
  const [group] = runFullCascade([a, {...b,parent_id:'p'},parent], [link], off)
  assert.equal(group.id, 'p')
  assert.equal(group.start_date, b.start_date)
})

test('a paused project retains each task’s own schedule setting on bulk movement and paste', () => {
  const manual = { ...a, auto_schedule: false }
  const moved = buildBulkEdit([manual, b], [link], ['a','b'], {shiftMinutes:1440}, false,date(10),date(10),off)
  assert.deepEqual(moved.map(t=>[t.id, t.auto_schedule, t.start_date]), [['a',false,date(12)],['b',true,date(11)]])
  const pasted = applyGridPaste([manual,b],[link],['a','b'],['start'],{taskId:'b',col:'start'},'2026-12-09',false,null,off)
  assert.equal(pasted.tasks[1].start_date, date(9))
  assert.equal(pasted.tasks[1].auto_schedule,true)
  assert.deepEqual(pasted.dependencies,[link])
})

test('automatic links skip nights, weekends and lunch while respecting all four relation types', () => {
  const moved = (type: number, lag = 0) => runFullCascade([a, b],[dep('a','b', type, lag)],on)[0] ?? b
  assert.equal(moved(2).start_date, date(14))
  assert.equal(moved(2).end_date, date(16))
  assert.equal(moved(0).start_date, date(11))
  assert.equal(moved(0).end_date, date(15))
  assert.equal(moved(3).end_date, date(12))
  assert.equal(moved(1).end_date, date(11))
  assert.equal(moved(3, 1440).end_date, date(15))
  const hourly = (id:string,h:number) => task(id,11,1,{start_date:date(11).slice(0,11)+h+':00:00',end_date:date(11).slice(0,11)+(h+1)+':00:00',duration:60})
  assert.equal(runFullCascade([hourly('a',11),hourly('b',15)],[link],{...on,isMinute:true})[0].start_date,'2026-12-11T13:00:00')
  assert.equal(runFullCascade([a,{...b,auto_schedule:false}], [link],on).length,0)
  assert.deepEqual(defaultTaskSchedule(date(12),false,false,settings), { start_date: date(14), end_date: date(15), duration:1440 })
})
test('changing a calendar previews day-preserving edits without mutating saved or manual tasks', () => {
  const old = task('x',11,2), manual = task('y',12,1,{auto_schedule:false})
  const plan = projectScheduleProposal([old,manual],[],on)
  assert.equal(plan.updates.length,1)
  assert.equal(plan.updates[0].end_date,date(15))
  assert.equal(old.end_date,date(13))
  assert.deepEqual(projectScheduleProposal([old],[],{...on,settings:{ ...settings, autoBudget:false }},settings).updates,[])
  assert.deepEqual(projectScheduleProposal([old],[],off).updates,[])
  assert.equal(projectScheduleProposal([a,b],[link],on,off.settings).updates.find(t=>t.id==='b')!.start_date,date(14))
})
test('clipboard, grid editor and status date use the selected work week', () => {
  const week = { ...settings, durationStep: 'week' } as const
  const patch = buildTaskScheduleEdit(a, [], 'duration', '1', false, week)
  assert.equal(patch.end_date,date(18))
  assert.equal(patch.duration,7*1440)
  const paste = (value:string) => applyGridPaste([a,b],[link],['a','b'],['duration'],{taskId:'a',col:'duration'},value,false,null,{...off,settings:{...week,autoSchedule:false}}).tasks
  assert.equal(paste('1周')[0].end_date,date(18))
  assert.equal(paste('2天')[0].end_date,date(15))
  assert.equal(paste('16小时')[1].start_date,date(10))
  assert.equal(forecastFinish(date(11),2,false,calendar), date(15))
  const source = { plan: { tasks:[a,b],dependencies:[link],statusDate:null,projectSettings:off.settings,revision:'one' },
    stages:{},hourly:false,workspaceRevision:0,latestId:null }
  const result = scheduleStatusTasks(source,date(12),'auto',new Map([['a',{taskId:'a',completed:false,remaining:2}]]))
  assert.equal(result.byId.get('b')!.start_date,b.start_date)
  assert.equal(result.byId.get('a')!.end_date,date(16))
})
test('fixed estimation respects each person’s availability and rejects zero capacity', () => {
  const one = { userId:'u1',username:'甲',hours:16 }, two = { userId:'u2',username:'乙',hours:4 }
  const resources = [{name:'甲',workdays:[1,3],hoursPerDay:8},{name:'乙',workdays:[5],hoursPerDay:4}]
  const options:ScheduleOptions = { ...on, settings:{ ...settings, workloadMode:'estimate', resourceCalendar:true },
    workspace:{ taskMeta:{a:{people:[one,two]}},resources } }
  const span = estimateSpan(a,date(11),options)!
  assert.equal(span.start_date,date(11))
  assert.equal(span.end_date,date(17))
  assert.equal(estimateSpan(a,date(11),{...options,settings:{...options.settings!,resourceCalendar:false}})?.end_date,date(15))
  resources[0].hoursPerDay = 0
  const missing = projectScheduleProposal([a],[],options,settings)
  assert.equal(missing.updates.length,0)
  assert.match(missing.warnings[0],/每日容量/)
  resources[0].hoursPerDay = 8
  resources[0].workdays=[]
  assert.equal(estimateSpan(a,date(11),options),null)
  assert.equal(moveToWork(a,date(14),options),null)
  assert.deepEqual(runFullCascade([a,task('p',14)], [dep('p','a')],options), [])
  assert.deepEqual(planUnlinkedTaskStarts([a],[],{...options,anchorDate:date(1)}).updatedTasks,[])
  const noEstimate = { ...options, workspace:{taskMeta:{},resources} }
  assert.equal(moveToWork(a,date(14),noEstimate)?.end_date,date(15))
})
