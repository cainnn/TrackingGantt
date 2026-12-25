import test from 'node:test'
import assert from 'node:assert/strict'
import { projectSettings } from '../lib/projectSettings'
import { personalTaskSpan } from '../lib/personalTask'
import { emptyRules, planPersonalTask, readPersonalRules, type PersonalLink, type PersonalRules, type PersonalOptions } from '../lib/personalTaskConditions'
import { taskWorkMinutes } from '../lib/workCalendar'

const ids=['1','2','3','4'].map(n=>n.repeat(8)+'-2222-4333-8444-555555555555')
const when=(h:string)=>'2026-12-18T'+h+':00'
const options:PersonalOptions={
  tasks:[{id:ids[0],number:'15.5',name:'调度',code:'X',start:when('09'),end:when('16')},
    {id:ids[1],number:'17',name:'核对',code:null,start:'2026-12-21T15:00',end:'2026-12-21T18:00'}],
  edges:[],
}
const office={...projectSettings(),calendar:{weekdays:[1,2,3,4,5],startHour:9,endHour:18,breakStart:12,breakEnd:13,exceptions:[]}}
const pred=(type=2,lag=0):PersonalLink=>({direction:'pred',taskId:ids[0],type,lag})
const succ=(type=2,lag=0):PersonalLink=>({direction:'succ',taskId:ids[0],type,lag})
function calculate(rules:Partial<PersonalRules>,hours=2,settings=projectSettings(),context=options) {
  const start=personalTaskSpan(when('11'),hours,settings)!
  return planPersonalTask(start,hours,settings,context,readPersonalRules({...emptyRules(),...rules}),ids[3])
}

test('SS, SF, FS and FF anchor the right boundary for both directions, without altering existing work',()=>{
  const before=structuredClone(options)
  for(const [type,start] of ['09','07','16','14'].entries()) {
    const plan=calculate({links:[pred(type)]})
    assert.equal(plan.span.start_date,when(start)+':00')
    assert.equal(plan.autoSchedule,true)
  }
  for(const [type,start] of ['09','16','07','14'].entries()){
    const plan=calculate({links:[succ(type)]})
    assert.equal(plan.span.start_date,when(start)+':00')
    assert.equal(plan.autoSchedule,false)
  }
  assert.equal(calculate({links:[pred(2,-120)]}).span.start_date,when('14')+':00')
  assert.equal(calculate({links:[succ(2,120)]}).span.end_date,when('07')+':00')
  assert.equal(calculate({links:[pred()]},2,{...projectSettings(),autoSchedule:false}).autoSchedule,false)
  assert.deepEqual(options,before)
})

test('chooses a feasible working window across lunch and weekend, rejects impossible gaps and manual violations',()=>{
  const after={...succ(),taskId:ids[1]}
  const {span}=calculate({links:[pred(),after]},6,office)
  assert.deepEqual([span.start_date,span.end_date],[when('16')+':00','2026-12-21T14:00:00'])
  assert.equal(taskWorkMinutes(span,office.calendar),360)
  assert.throws(()=>calculate({links:[pred(),after]},8,office),/后续「17 核对」/)
  assert.throws(()=>calculate({links:[pred()],fit:false}),/前置「15.5 调度」/)
  const manual=calculate({links:[pred(0)],fit:false})
  assert.equal(manual.autoSchedule,false)
  assert.equal(manual.span.start_date,when('11')+':00')
  const resting=calculate({links:[pred(3,12*60)]},4,office)
  assert.equal(resting.span.end_date,'2026-12-21T10:00:00')
  assert.equal(calculate({links:[succ(0,-4*60)]},2,office).span.start_date,when('13')+':00')
  assert.equal(calculate({links:[succ(0,-3*60)]},2,office).span.start_date,when('11')+':00')
})

test('fixed, earliest and latest dates constrain only new work, missed deadlines remain advisory',()=>{
  for (const [constraintType,date,start] of [
    ['muststarton','15','15'],['mustfinishon','14','12'],['startnoearlierthan','16','16'],
    ['finishnoearlierthan','17','15'],['startnolaterthan','09','09'],['finishnolaterthan','10','08'],
  ]) {
    const plan=calculate({constraintType,constraintDate:when(date),deadline:when('09')})
    assert.equal(plan.span.start_date,when(start)+':00')
    assert.equal(plan.autoSchedule,true)
    assert.equal(plan.pastDeadline,true)
  }
  assert.equal(calculate({deadline:when('13')}).pastDeadline,false)
  assert.throws(()=>calculate({links:[pred()],constraintType:'muststarton',constraintDate:when('09')}),/日期限制/)
  assert.throws(()=>calculate({constraintType:'mustfinishon',constraintDate:when('13')},3,office),/日期限制/)
})

test('cycles through intermediate tasks, missing endpoints, self links and duplicates cannot be submitted',()=>{
  const links=[pred(),{...succ(),taskId:ids[1]}]
  assert.throws(()=>calculate({links},2,projectSettings(),{...options,edges:[[ids[1],ids[2]],[ids[2],ids[0]]]}),/循环依赖/)
  assert.throws(()=>calculate({links:[pred(),succ()]}),/只能关联一次/)
  assert.throws(()=>calculate({links:[{...pred(),taskId:ids[3]}]}),/自身/)
  assert.throws(()=>calculate({links:[{...pred(),taskId:ids[2]}]}),/当前项目/)
  assert.throws(()=>calculate({links:[pred()]},2,projectSettings(),{tasks:[{...options.tasks[0],end:null}],edges:[]}),/缺少有效/)
})

test('rules allow only direct links, recognised types, whole hours and real dates',()=>{
  assert.deepEqual(readPersonalRules(undefined),emptyRules())
  for(const patch of [{deadline:'2026-02-30T13:00'},{constraintDate:when('11')},{fit:1},{constraintType:'muststarton'},
    {constraintType:'wrong'},{constraintType:'muststarton',constraintDate:'2026-12-17T01:15'},
    {userId:ids[3]},{links:null},{links:['']},{links:[{...pred(),active:false}]}])
    assert.throws(()=>readPersonalRules({...emptyRules(),...patch}))
  for(const patch of [{lag:30},{lag:0.5},{lag:60*1e8},{type:4},{type:'0'},{direction:'other'},{taskId:'bad'}])
    assert.throws(()=>readPersonalRules({...emptyRules(),links:[{...pred(),...patch}]}))
})
