import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../types'
import { fullWeek, projectSettings } from '../lib/projectSettings'
import { dayNumber, validateTaskMeta, workload, combinedWorkload } from '../lib/projectWorkspace'
import { projectBudget, parseBudgetCents, MAX_BUDGET_CENTS } from '../lib/projectBudget'
import { listBudgetCents } from '../lib/projectTaskList'
import { estimateSpan } from '../lib/effort'
import type { VirtualAllocation } from '../lib/teamWorkspace'

const calendar = { ...fullWeek(), weekdays: [1,2,3,4,5], startHour:9, endHour:18, breakStart:12, breakEnd:13 }
const base = { ...projectSettings(), calendar }
const task = { id:'t', name:'测试', project_id:'p', start_date:'2026-12-11T00:00:00', end_date:'2026-12-15T00:00:00', duration:5760, assignee:'甲' } as Task
const start = dayNumber(task.start_date)!
const allocation = (name: string, kind: VirtualAllocation['kind'], rate: number, quantity: number): VirtualAllocation => ({
  name, id:name, kind, rate, quantity, task_id:'t', project_id:'p', capacity:6,
})
const allocations = [allocation('人力','labor',120,5), allocation('材料','material',2.35,3), allocation('固定','fixed',12,77.35)]
const meta = { t: { budgetCents: 4422, effortHours:10 } }
const resources = [{ name:'甲', hoursPerDay:8, workdays:[1,2,3,4,5,6] }]

test('manual money accepts exact fen and rejects negative, fractional, huge or malformed values', () => {
  assert.equal(parseBudgetCents('19.01'),1901)
  assert.equal(parseBudgetCents('０.１'),10)
  assert.equal(parseBudgetCents('0'),0)
  assert.equal(parseBudgetCents(''),null)
  assert.equal(parseBudgetCents('9999999999.99'),MAX_BUDGET_CENTS)
  for (const value of ['1e2','-1','0.001','1,22','10000000000.00','12元']) assert.throws(()=>parseBudgetCents(value))
  for (const budgetCents of [-1,0.2,'100',1e13,true]) assert.throws(()=>validateTaskMeta({budgetCents}))
  assert.deepEqual(validateTaskMeta({budgetCents:null}),{budgetCents:null})
})
test('switching auto budget preserves manual entries, rates and fixed costs across list and dashboard', () => {
  const totals = projectBudget([task],meta,base,allocations)
  assert.deepEqual(totals,{costs:{t:68440},labor:{t:5}})
  assert.equal(projectBudget([task],meta,{...base,autoBudget:false},allocations).costs.t,4422)
  assert.deepEqual(projectBudget([task],meta,base,allocations),totals)
  assert.deepEqual(projectBudget([{...task,is_deleted:true}],meta,base,allocations).costs,{})
  const fixed = {...base,workloadMode:'duration'} as const
  const computed = projectBudget([task],meta,fixed,allocations)
  assert.equal(computed.labor.t,12)
  assert.equal(computed.costs.t,152440)
  const directory={revision:1,catalog:[],resources:allocations,
    assignments:allocations.map(a=>({resource_id:a.id,task_id:'t',quantity:a.quantity}))}
  assert.equal(listBudgetCents(directory,[task],fixed).get('t'),computed.costs.t)
})
test('three workload modes calculate different totals and per-day allocations; resources may override weekdays', () => {
  const cells = (workloadMode: typeof base.workloadMode, resourceCalendar = false) =>
    workload([task],meta,resources,start,4,{...base, workloadMode, resourceCalendar})[0].cells
  assert.deepEqual(cells('duration').map(x=>x.hours),[8,0,0,8])
  assert.deepEqual(cells('both').map(x=>x.hours),[5,0,0,5])
  assert.deepEqual(cells('estimate').map(x=>x.hours),[8,0,0,2])
  assert.deepEqual(cells('estimate', true).map(x=>x.hours),[8,2,0,0])
  assert.equal(cells('estimate', true)[1].capacity,8)
  assert.equal(cells('both')[1].taskIds.length,0)
  assert.deepEqual(combinedWorkload([task],meta,{p:resources},start,4,{p:{...base,workloadMode:'duration'}})[0].cells,cells('duration'))
})
test('a part-day shift and fixed estimate calculate the same amount of work across a weekend', () => {
  const settings={...base,workloadMode:'estimate'} as const
  const span=estimateSpan(task,'2026-12-11T16:00:00',{settings,workspace:{taskMeta:meta,resources},isMinute:true})!
  assert.equal(span.end_date,'2026-12-14T18:00:00')
  const row=workload([{...task,...span}],meta,resources,start,4,settings)[0]
  assert.deepEqual(row.cells.map(x=>x.hours),[2,0,0,8])
  const shortage=workload([{...task,end_date:'2026-12-12T00:00:00'}],meta,resources,start,1,settings)[0].cells[0]
  assert.equal(shortage.hours,10)
  assert.ok(shortage.hours>shortage.capacity)
})
test('carried labor costs appear once in list and dashboard budgets, with no double-counted hours', () => {
  const staff={ t:{ ...meta.t,people:[
    {userId:'a',username:'甲',hours:4,convertedCostCents:15063},
    {userId:'b',username:'乙',hours:2,convertedCostCents:5030},
    {userId:'c',username:'丙',hours:8},
  ] } }
  const material=allocation('材料','material',2.35,3)
  const directory={revision:2,catalog:[],resources:[material],assignments:[{resource_id:material.id,task_id:task.id,quantity:3}]}
  const expected=15063+5030+705
  const automatic=projectBudget([task],staff,base,[material])
  assert.equal(automatic.costs.t,expected)
  assert.equal(automatic.labor.t,undefined)
  assert.equal(listBudgetCents(directory,[task],base,staff).get(task.id),expected)
  assert.equal(projectBudget([task],staff,{...base,autoBudget:false},[material]).costs.t,4422)
})
