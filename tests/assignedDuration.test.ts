import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task, Dependency } from '../types'
import { canAdjustAssignedDuration, type ProjectRight } from '../lib/projectRights'
import { durationBasis, reviewAssignedDuration } from '../lib/assignedDuration'
import { projectSettings } from '../lib/projectSettings'
import type { SaveBaseline } from '../lib/clientSave'

const task = {id:'mine',name:'设备到货',start_date:'2026-12-10T00:00:00',end_date:'2026-12-12T00:00:00',
  duration:2880,is_milestone:false,percent_done:15,auto_schedule:true,parent_id:null} as Task
const plan:SaveBaseline = {tasks:[task],dependencies:[],statusDate:'2026-12-12',progressMode:'auto'}
const review = (tasks:Task[],value:unknown,extra:Partial<SaveBaseline>={}) =>
  reviewAssignedDuration({...plan,tasks,...extra},task.id,false,value)
const dep = {id:'link',from_task_id:task.id,to_task_id:'next',type:2,lag:0} as Dependency
const weekdays = {...projectSettings(),calendar:{...projectSettings().calendar,weekdays:[1,2,3,4,5],startHour:9,endHour:18,breakStart:12,breakEnd:13}}

test('a named assignment and a writing project role are both necessary for duration reporting',()=>{
  for (const r of ['admin','editor','advanced','limited','commenter'] as ProjectRight[]) {
    assert.equal(canAdjustAssignedDuration({project_right:r},false),false)
    assert.equal(canAdjustAssignedDuration({project_right:r},true),r!=='commenter')
  }
  assert.equal(canAdjustAssignedDuration({project_access:'view'},true),false)
  assert.equal(canAdjustAssignedDuration({project_access:'edit'},false),false)
  assert.equal(canAdjustAssignedDuration({project_access:'edit'},true),true)
})

test('a completed assignment may be extended across the unchanged cutoff, keeping manual reports intact',()=>{
  const {updates,review:r}=review([task],'96')
  assert.deepEqual(r,{start:task.start_date,end:'2026-12-14T00:00:00',value:'96',percent:50,waiting:false,pastDeadline:false})
  assert.equal(updates[0].duration,4*1440)
  assert.equal(updates[0].percent_done,15)
  assert.equal(review(updates,'48').review.percent,100)
  assert.equal(task.duration,2880)
  assert.notEqual(durationBasis(task,null,false,plan.statusDate),durationBasis(task,null,false,'2026-12-13'))
})

test('working days and hours preserve exclusive ends, weekends, breaks and hourly progress',()=>{
  const span=review([task],'24',{projectSettings:weekdays})
  assert.equal(span.updates[0].duration,5*1440)
  assert.equal(span.review.end,'2026-12-15T00:00:00')
  assert.equal(span.review.value,'24')
  const hours=reviewAssignedDuration({...plan,projectSettings:{...weekdays,durationStep:'hour'},
    statusDate:'2026-12-10T12:00:00',tasks:[{...task,start_date:'2026-12-10T10:00:00'}]},task.id,true,'4')
  assert.equal(hours.review.end,'2026-12-10T15:00:00')
  assert.equal(hours.review.percent,50)
  assert.equal(hours.review.value,'4')
  assert.equal(hours.updates[0].duration,300)
})

test('a day-scale plan accepts partial workdays in hours without changing its cutoff or calendar',()=>{
  const settings = {...weekdays, durationStep:'week' as const}
  const result = review([task],'4',{projectSettings:settings})
  assert.equal(result.review.start, task.start_date)
  assert.equal(result.review.end,'2026-12-10T14:00:00')
  assert.equal(result.review.value,'4')
  assert.equal(result.review.percent,100)
  assert.equal(settings.durationStep,'week')
  assert.deepEqual(JSON.parse(durationBasis(task,settings,false,plan.statusDate)).slice(-3),['hour','16','2026-12-12'])
  assert.equal(review([task],'1').updates[0].duration,60)
})

test('only the assignment and derived ancestors change, leaving unrelated stale dates alone',()=>{
  const child={...task,parent_id:'group'}
  const parent={...task,id:'group',parent_id:'root'}
  const root={...task,id:'root'}
  const other={...task,id:'sibling',parent_id:'group',start_date:'2026-12-09T00:00:00'}
  const change=review([child,parent,root,other,{...task,id:'not-related'}],'120')
  assert.deepEqual(change.updates.map(t=>t.id),['mine','group','root'])
  assert.equal(change.updates[2].start_date,other.start_date)
  assert.equal(change.updates[2].duration,6*1440)
  assert.equal(change.updates[2].end_date,change.review.end)
})

test('due calibration can shorten or extend a task without changing any successor, including a summary link',()=>{
  const child={...task,parent_id:'group'}
  const parent={...task,id:'group'}
  const other={...task,id:'next',name:'后续施工',start_date:task.end_date,end_date:'2026-12-14T00:00:00'}
  const last={...other,id:'last',start_date:other.end_date,end_date:'2026-12-16T00:00:00'}
  const tasks=[parent,child,other,last]
  const original=structuredClone(tasks)
  for (const from_task_id of ['group','mine']) {
    const dependencies=[{...dep,from_task_id},{...dep,id:'chain',from_task_id:other.id,to_task_id:last.id}]
    for (const [value,end,count] of [['24','11',0],['120','15',1]] as const) {
      const result=review(tasks,value,{dependencies})
      assert.deepEqual(result.updates.map(t=>t.id),['mine','group'])
      assert.ok(result.updates.every(t=>t.end_date==='2026-12-'+end+'T00:00:00'))
      assert.equal(result.review.successorConflicts??0,count)
      assert.deepEqual(tasks,original)
    }
  }
})

test('the original cutoff decides eligibility and incoming constraints still apply',()=>{
  const other={...task,id:'next',name:'HIDDEN',start_date:task.end_date,end_date:'2026-12-14T00:00:00'}
  for (const statusDate of ['2026-12-11',null])
    assert.throws(()=>review([task,other],'120',{statusDate,dependencies:[dep]}),err=>err instanceof Error&&err.message.includes('依赖')&&!err.message.includes('HIDDEN'))
  const hourly={...plan,tasks:[task,other],projectSettings:{...projectSettings(),durationStep:'hour' as const},dependencies:[dep]}
  assert.throws(()=>reviewAssignedDuration({...hourly,statusDate:'2026-12-11T23:00:00'},task.id,true,'50'),/依赖/)
  assert.equal(reviewAssignedDuration(hourly,task.id,true,'50').review.successorConflicts,1)
  const earlier={...task,id:'prior',start_date:'2026-12-08T00:00:00',end_date:task.start_date}
  const locked={...task,constraint_type:'mustfinishon',constraint_date:task.end_date}
  assert.throws(()=>review([locked,earlier],'96',{dependencies:[{...dep,from_task_id:earlier.id,to_task_id:task.id}]}),/依赖/)
  const linked=review([task,{...other,end_date:task.end_date}],'72',{dependencies:[{...dep,from_task_id:'next',to_task_id:'mine',type:3}]})
  assert.equal(linked.review.end,task.end_date)
  assert.equal(linked.review.start,'2026-12-09T00:00:00')
  const blocked=review([task,other],'72',{dependencies:[{...dep,from_task_id:'next',to_task_id:'mine'}]})
  assert.equal(blocked.review.waiting,true)
  assert.equal(blocked.review.percent,0)
  assert.ok(!JSON.stringify(blocked.review).includes('HIDDEN'))
})

test('manual mode, summaries, disabled tasks, bad amounts and hard date constraints do not change the plan',()=>{
  for (const v of [0,3,null,'','0','-1','1.5','NaN','1e2',' 3','9999999999','48']) assert.throws(()=>review([task],v))
  assert.throws(()=>review([task],'3',{progressMode:'manual'}),/状态日期/)
  for (const change of [{is_milestone:true},{inactive:true},{is_deleted:true},{start_date:null},{end_date:null}])
    assert.throws(()=>review([{...task,...change}],'3'))
  assert.throws(()=>review([task,{...task,parent_id:task.id,id:'child'}],'3'))
  assert.throws(()=>review([{...task,constraint_type:'finishnolaterthan',constraint_date:task.end_date}],'96'),/日期限制/)
  assert.equal(review([{...task,deadline:task.end_date}],'96').review.pastDeadline,true)
})
