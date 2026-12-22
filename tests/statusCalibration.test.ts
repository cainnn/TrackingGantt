import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task, Dependency } from '../types'
import { cascadeTaskEdits, runFullCascade } from '../lib/clientScheduling'
import { cascadeDragSuccessors } from '../lib/clientDragScheduling'
import { applyGridPaste } from '../lib/clientGridEdit'
import { buildBulkEdit } from '../lib/clientBulkEdit'
import { calibrationEdits, draftCalibrationLinks, retainedSchedule, retainSuccessorDates } from '../lib/statusCalibration'
import { findPlanScheduleConflicts, getPlanScheduleIssues } from '../lib/planScheduleValidation'

const day = (n: number) => '2026-12-' + String(n).padStart(2, '0') + 'T00:00:00'
const task = (id: string, a: number, b: number, parent_id: string | null = null) => ({
  id, name:id, parent_id, start_date:day(a), end_date:day(b), duration:(b-a)*1440,
  auto_schedule:true, is_deleted:false, is_milestone:false, constraint_type:'asap',
} as Task)
const dependency = (from: string, to: string): Dependency => ({
  id:from+'-'+to, project_id:'project', from_task_id:from, to_task_id:to, type:2, lag:0,
})
const source = task('a',1,4,'parent'), next = task('b',4,7), last = task('c',7,9)
const plan = [task('parent',1,4),source,next,last,task('other',1,3),task('child',10,12,'other')]
const links = [dependency('a','b'),dependency('b','c')]
const options = {statusDate:'2026-12-04',isMinute:false}

test('calibrating earlier and later changes just the leaf and its summary for cell edits, drag, bulk and paste',()=>{
  const original = structuredClone(plan)
  for(const end of [2,8]) {
    const edit = task('a',1,end,'parent')
    const after = plan.map(t=>t===source?edit:t)
    const cascade = cascadeTaskEdits(plan,after,links,options)
    assert.deepEqual(cascade,[task('parent',1,end)])
    const drag = cascadeDragSuccessors(plan,links,{a:edit},['b','c'],options)
    assert.deepEqual(drag,{a:edit,parent:task('parent',1,end)})
    const bulk = buildBulkEdit(plan,links,['a'],{shiftMinutes:(end-4)*1440},false,day(1),day(1),options)
    assert.deepEqual(bulk.map(t=>t.id),['a','parent'])
    const pasted = applyGridPaste(plan,links,['a'],['duration'],{taskId:'a',col:'duration'},String(end-1),false,null,options)
    assert.equal(pasted.tasks[1].end_date,day(end))
    assert.deepEqual(pasted.tasks.slice(2),plan.slice(2))
    assert.deepEqual(plan,original)
  }
})

test('hourly cutoff is exact, day cutoff is inclusive and future or ordinary edits still cascade',()=>{
  const start = {...source,end_date:'2026-12-04T15:00:00'}
  const edit = {...start,end_date:day(6)}
  assert.ok(calibrationEdits([start],[edit],options.statusDate))
  assert.ok(calibrationEdits([start],[edit],start.end_date))
  assert.equal(calibrationEdits([start],[edit],'2026-12-04T14:00:00'),null)
  const after = plan.map(t=>t===source?task('a',1,6,'parent'):t)
  for (const statusDate of [null,'2026-12-03']) {
    const scheduled = cascadeTaskEdits(plan,after,links,{...options,statusDate})
    assert.equal(scheduled.find(t=>t.id==='b')?.start_date,day(6))
    assert.equal(scheduled.find(t=>t.id==='c')?.start_date,day(9))
  }
})

test('only the exact reviewed overlap is a warning, unrelated or changed dependencies and constraints still block',()=>{
  const before = [source,next,last]
  const after = [task('a',1,6,'parent'),next,last]
  const reviewed = retainSuccessorDates(before,after,links)
  assert.ok(retainedSchedule(reviewed[0],after[0],next))
  assert.equal(reviewed[1],links[1])
  assert.equal(links[0].retained_schedule,undefined)
  assert.deepEqual(runFullCascade(after,reviewed),[])
  assert.deepEqual(findPlanScheduleConflicts(after,reviewed),[])
  const issues = getPlanScheduleIssues(after,reviewed,{includeAlignment:false})
  assert.equal(issues[0].severity,'warning')
  assert.match(issues[0].detail,/保留后续任务原排期/)
  assert.equal(findPlanScheduleConflicts(after,links).length,1)
  for(const change of [{lag:1440},{from_task_id:'c'},{to_task_id:'c'},{type:3},{active:false}]) {
    assert.equal(retainedSchedule({...reviewed[0],...change},after[0],next),false)
  }
  const revised = [{...reviewed[0],lag:1440},links[1]]
  assert.equal(findPlanScheduleConflicts(after,revised).length,1)
  assert.equal(runFullCascade(after,revised).find(t=>t.id==='b')?.start_date,day(7))
  assert.equal(findPlanScheduleConflicts([after[0],task('b',3,7),last],reviewed).length,1)
  assert.equal(findPlanScheduleConflicts([after[0],{...next,constraint_type:'muststarton',constraint_date:day(5)},last],reviewed).length,1)
  const editedBoth = retainSuccessorDates(before,[after[0],task('b',5,7)],links)
  assert.equal(editedBoth[0].retained_schedule,undefined)
})

test('a calibrated gap is preserved even when an unrelated edit triggers automatic scheduling',()=>{
  const after = [task('a',1,2,'parent'),next,last]
  const reviewed = retainSuccessorDates([source,next,last],after,links)
  assert.deepEqual(runFullCascade(after,reviewed),[])
  assert.equal(runFullCascade(after,links).find(t=>t.id==='b')?.start_date,day(2))
})

test('notes, names and progress never collapse intentional gaps further down a corrected chain', () => {
  const after = [task('a',1,2,'parent'),next,task('c',12,14)]
  const reviewed = retainSuccessorDates([source,...after.slice(1)],after,links)
  assert.equal(runFullCascade(after,reviewed).find(t=>t.id==='c')?.start_date,day(7))
  for (const patch of [{note:'复核'}, {name:'修改名称'}, {percent_done:75}]) {
    const edited = after.map(t=>t.id==='a'?{...t,...patch}:t)
    assert.deepEqual(cascadeTaskEdits(after,edited,reviewed,options),[])
  }
  const paste = applyGridPaste(after,reviewed,['a'],['name'],{taskId:'a',col:'name'},'复核',false,null,options)
  assert.equal(paste.tasks[0].name,'复核')
  assert.deepEqual(paste.tasks.slice(1),after.slice(1))
})

test('one retained predecessor does not disable the other incoming links', () => {
  const other = task('second', 1, 3)
  const after = [task('a',1,2,'parent'), next, last, other]
  for (const graph of [[...links,dependency('second','b')], [dependency('second','b'),...links]]) {
    const reviewed = retainSuccessorDates([source,next,last,other],after,graph)
    assert.deepEqual(runFullCascade(after,reviewed),[])
    const later = after.map(t => t.id==='second' ? task('second',1,6) : t)
    const updates = runFullCascade(later,reviewed)
    assert.equal(updates.find(t=>t.id==='b')?.start_date,day(6))
    assert.equal(updates.find(t=>t.id==='c')?.start_date,day(9))
    assert.equal(updates.find(t=>t.id==='b')?.duration,next.duration)
  }
})

test('only existing edges whose controlling date was corrected are retained', () => {
  const graph = [0,1,2,3].map(type => ({...links[0], id:String(type),type}))
  const before = {tasks:[source,next,last],dependencies:graph}
  for (const [start,end,expected] of [[1,6,[2,3]], [2,4,[0,1]]] as const) {
    const after = {...before,tasks:[task('a',start,end,'parent'),next,last]}
    const held = draftCalibrationLinks(before,after,['a'],options.statusDate)
    assert.deepEqual(held.filter(d=>retainedSchedule(d, after.tasks[0],next)).map(d=>d.type),expected)
    assert.equal(draftCalibrationLinks(before,after,['b'],options.statusDate),graph)
    for (const patch of [{lag:60}, {active:false}, {from_task_id:'c'}, {to_task_id:'c'}, {type:1}, {id:'new'}]) {
      const changed = [{...graph[0],...patch},...graph.slice(1)]
      assert.equal(draftCalibrationLinks(before,{...after,dependencies:changed},['a'],options.statusDate),changed)
    }
  }
})

test('a save containing separate edits can protect only originally due tasks and their own summaries', () => {
  const edits = [task('a',1,9,'parent'),task('child',10,13,'other')]
  assert.equal(calibrationEdits(plan,edits,options.statusDate),null)
  assert.deepEqual(calibrationEdits(plan,edits,options.statusDate,'save'),
    {corrected:new Set(['a']),ancestors:new Set(['parent'])})
  assert.equal(calibrationEdits(plan,edits,null,'save'),null)
})
