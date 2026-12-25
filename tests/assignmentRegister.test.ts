import test from 'node:test'
import assert from 'node:assert/strict'
import {computeProjectProgressPercent,waitingTaskIds} from '../lib/projectProgress'
import type {Task} from '../types'
import {emptyFilters,matchesWorkspaceFilters,normalizeWorkspaceFilters,workspaceFilterCount} from '../lib/workspaceFilters'
import { assignmentRows, arrangeAssignments, type RegisterProject } from '../lib/assignmentRegister'

const project:RegisterProject={id:'A',name:'交付',progress_mode:'auto',status_date:'2026-12-12',project_right:'limited'}
const task={id:'one',project_id:'A',name:'设备上架',assignee:'相同姓名',duration:2*1440,percent_done:27,
  start_date:'2026-12-09T00:00:00',end_date:'2026-12-11T00:00:00'} as Task
const people=[{userId:'me',username:'甲',hours:4}]
const now='2026-12-15T13:00:00'

test('the register separates an assignment, a matching legacy name and a virtual namesake',()=>{
  const entries=[task,{...task,id:'virtual'},{...task,id:'legacy'},{...task,id:'split'},{...task,id:'milestone',is_milestone:true}]
  const meta={one:{people},virtual:{people:[],virtualNames:['甲']},split:{people:[{userId:'other',username:'甲',hours:3}]},milestone:{people}}
  const rows=assignmentRows(entries,[project],meta,'me',true,now)
  assert.deepEqual(rows.filter(r=>r.adjustable).map(r=>r.t.id),['one'])
  assert.deepEqual(rows.map(r=>r.assignee),['甲','甲','相同姓名','甲','甲'])
  assert.equal(rows[0].progress,100)
  assert.equal(rows[0].duration,'48 小时')
  assert.equal(assignmentRows([task],[project],meta,'me',false,now)[0].adjustable,false)
  assert.equal(assignmentRows([task],[{...project,project_right:'commenter'}],meta,'me',true,now)[0].adjustable,false)
})

test('masked predecessor gates control completion and overdue in the register, manual mode uses reports',()=>{
  const blocked=assignmentRows([task],[project],{one:{people,waitingFor:['前置任务']}},'me',true,now)[0]
  assert.equal(blocked.label,'等待前置')
  assert.equal(blocked.progress,0)
  assert.equal(blocked.finished,false)
  assert.ok(blocked.overdue)
  const manual=assignmentRows([task],[{...project,progress_mode:'manual'}],{one:{people}},'me',true,now)[0]
  assert.equal(manual.progress,27)
  assert.equal(manual.adjustable,false)
  assert.equal(manual.overdue,true)
  assert.equal(manual.finished,false)
})

test('the register preserves project identity, sorts dotted paths numerically and displays midnight in hourly projects',()=>{
  const rows=assignmentRows([{...task,outline:'2.10'},{...task,id:'two',outline:'2.1'},{...task,id:'three',project_id:'B',outline:'1'}],
    [project,{...project,id:'B',time_granularity:'hour'}],{},'me',true,now)
  const ordered=arrangeAssignments(rows,'wbs','name',false)
  assert.deepEqual(ordered.map(r=>r.t.id),['two','one','three'])
  assert.deepEqual(ordered.map(r=>r.groupCount),[2,2,1])
  assert.equal(ordered[2].end,'2026-12-11 00:00')
  assert.equal(ordered[2].duration,'48 小时')
  assert.equal(arrangeAssignments(rows,'flat','name',false)[0].groupCount,3)
})

test('the personal filter follows account identity after a rename and across saved layouts',()=>{
  const filters={...emptyFilters(),onlyMine:true}
  assert.deepEqual(normalizeWorkspaceFilters(filters),filters)
  assert.equal(normalizeWorkspaceFilters({...filters,onlyMine:'yes'}),null)
  assert.equal(workspaceFilterCount(filters),1)
  const matches=(who?:string)=>matchesWorkspaceFilters(task,filters,{one:{people,virtualNames:['甲']}},null,'auto',undefined,null,undefined,who)
  assert.ok(matches('me'))
  assert.equal(matches('甲'),false)
  assert.equal(matches('other'),false)
  assert.equal(matches(),false)
})

test('live project progress and the register both count waiting work once, manual reports stay independent',()=>{
  const rows=[task,{...task,id:'another'}]
  const waiting=waitingTaskIds({one:{waitingFor:['前置任务']},another:{}})
  assert.equal(computeProjectProgressPercent(rows,project.status_date,'auto',null,waiting),50)
  assert.equal(computeProjectProgressPercent(rows,project.status_date,'manual',null,waiting),27)
  assert.equal(computeProjectProgressPercent(rows,project.status_date,'auto',null),100)
})
