import test from 'node:test'
import assert from 'node:assert/strict'
import type {Task} from '../types'
import type {PersonAllocation,TaskMeta} from '../lib/projectWorkspace'
import type {VirtualAllocation} from '../lib/teamWorkspace'
import {projectSettings} from '../lib/projectSettings'
import {dayNumber} from '../lib/workloadDays'
import {combinedWorkload,overCapacity,periodTotal,taskPeriod,resourceWorkload,workloadPeriods,type LoadProject} from '../lib/resourceWorkload'

const start=dayNumber('2026-12-14')!
const person=(hours:number,userId='p1',username='甲'):PersonAllocation=>({userId,username,hours})
const project=(id:string,task_meta:Record<string,TaskMeta>):LoadProject=>({id,name:id+'项目',task_meta})
const task=(id:string,project_id:string,overrides:Partial<Task>={}):Task=>({
  id,project_id,name:id,assignee:'旧责任人',start_date:'2026-12-14T00:00:00',end_date:'2026-12-15T00:00:00',duration:1440,...overrides,
} as Task)
const labor=(id:string,project_id:string,task_id:string,quantity:number):VirtualAllocation=>({
  id,project_id,task_id,quantity,kind:'labor',rate:10,capacity:8,name:'甲',
})
const make=(projects:LoadProject[],tasks:Task[],allocations:VirtualAllocation[]=[],offset=0,days=7)=>
  resourceWorkload({projects,tasks,allocations,start:start+offset,days,scope:'workspace'})
const A=project('A',{x:{people:[person(5)]}}),B=project('B',{y:{people:[person(6,'p1','甲旧名')]}})
const x=task('x','A'),y=task('y','B')
const monday={from:0,to:1},week={from:0,to:7}

test('two projects share a single member ID and capacity even after a rename',()=>{
  const rows=make([A,B],[x,y])
  assert.equal(rows.length,1)
  const [member]=rows
  assert.equal(member.key,'member:p1')
  assert.deepEqual(member.projects.map(p=>[p.name,p.cells[0].hours]),[['A项目',5],['B项目',6]])
  assert.deepEqual(member.cells[0],{taskIds:['x','y'],hours:11,capacity:8,missingEstimates:0})
  assert.ok(overCapacity(member.cells[0]))
  assert.equal(periodTotal(member.cells,monday).hours/member.cells[0].capacity,1.375)
  const total=periodTotal(member.cells,week)
  assert.equal(total.hours,11)
  assert.equal(total.capacity,40)
  assert.deepEqual(total.overDays,[0],'underbooked week still has a Monday clash')
  const onlyA=make([A],[x,y])[0]
  assert.equal(onlyA.cells[0].hours,5)
  assert.ok(!overCapacity(onlyA.cells[0]))
})
test('distinct real, virtual and text-only identities with equal labels remain separate',()=>{
  const c=project('C',{z:{people:[person(2,'p2')]}})
  const legacy=task('l','D',{assignee:'甲'})
  const rows=make([A,c,project('D',{l:{effortHours:3}}),project('E',{})],[x,task('z','C'),legacy,task('n','E',{assignee:'甲'})],
    [labor('v1','A','x',3),labor('v1','C','z',4),labor('v2','D','l',5)])
  assert.equal(rows.length,6)
  assert.ok(rows.every(r=>r.name==='甲'))
  assert.deepEqual(Object.fromEntries(rows.map(r=>[r.key,r.cells[0].hours])),{
    'member:p1':5,'member:p2':2,'virtual:v1':7,'virtual:v2':5,'legacy:D:甲':3,'legacy:E:甲':0,
  })
  assert.equal(combinedWorkload([x,task('z','C')],{...A.task_meta,...c.task_meta},{},start,2).length,2)
})
test('the workspace calendar applies once and never multiplies with a project filter',()=>{
  const members=[{id:'p1',username:'甲',calendar:{hoursPerDay:6.5,workdays:[2,3,4,5]}}]
  const p={...A,members},q={...B,members}
  for(const projects of [[p],[p,q],[q,p]]) {
    const [row]=make(projects,[x,y])
    assert.equal(row.name,'甲')
    assert.deepEqual(row.cells.map(c=>c.capacity),[0,6.5,6.5,6.5,6.5,0,0])
    assert.equal(row.cells[0].hours,projects.length===1?5:11)
    assert.deepEqual(periodTotal(row.cells,week).overDays,[0])
  }
})

test('manual days survive clipping in both real and virtual rows and collapse to one task per week',()=>{
  const dailyHours={'2026-12-14':2.25,'2026-12-16':7.75}
  const a=project('A',{x:{people:[{...person(10),dailyHours}]}})
  const tasks=[{...x,end_date:'2026-12-17'}]
  const allocations=[{...labor('v1','A','x',10),dailyHours,teamCapacity:6}]
  for(const row of make([a],tasks,allocations)){
    assert.deepEqual(row.cells.map(c=>c.hours),[2.25,0,7.75,0,0,0,0])
    assert.equal(periodTotal(row.cells,week).taskIds.length,1)
    assert.equal(taskPeriod(row.projects[0].tasks[0],week,40).hours,10)
    assert.equal(row.cells[0].capacity,row.kind==='virtual'?6:8)
    assert.ok(row.projects[0].tasks[0].manual)
  }
  for(const row of make([a],tasks,allocations,1,2))assert.deepEqual(row.cells.map(c=>c.hours),[0,7.75])
  const moved=make([a],[{...x,start_date:'2026-12-15',end_date:'2026-12-17'}])[0]
  assert.deepEqual(moved.cells.slice(0,3).map(c=>c.hours),[0,5,5])
  assert.ok(moved.projects[0].tasks[0].stale,'new task dates must not hide hours from the summary')
})
test('automatic work is allocated across the entire task, including fixed quantity and duration modes',()=>{
  const t={...x,end_date:'2026-12-17'}
  for(const mode of ['both','duration','estimate'] as const){
    const settings={...projectSettings(),workloadMode:mode}
    const a={...project('A',{x:{people:[person(15)]}}),project_settings:settings}
    const expected={both:[5,5,5],duration:[8,8,8],estimate:[8,7,0]}[mode]
    assert.deepEqual(make([a],[t],[],0,3)[0].cells.map(c=>c.hours),expected)
    assert.deepEqual(make([a],[t],[],1,1)[0].cells.map(c=>c.hours),[expected[1]])
  }
})
test('weeks start on Monday and count a multi-day task with no estimate only once',()=>{
  assert.deepEqual(workloadPeriods(start+5,10,true),[{from:0,to:2},{from:2,to:9},{from:9,to:10}])
  const [row]=make([project('A',{})],[{...x,end_date:'2026-12-17'}])
  const total=periodTotal(row.cells,week)
  assert.equal(total.missingEstimates,1)
  assert.deepEqual(total.taskIds,['x'])
  assert.ok(!overCapacity({hours:0.1+0.2,capacity:0.3}))
})
test('summary, inactive, deleted, material and fixed costs do not create extra labor or ghost unassigned rows',()=>{
  const tasks=[task('group','A'),task('x','A',{parent_id:'group',assignee:null}),
    task('gone','A',{is_deleted:true}),task('inactive','A',{inactive:true})]
  const a=project('A',{group:{people:[person(12)]},gone:{people:[person(5)]},inactive:{people:[person(4)]}})
  const v=labor('v','A','x',4)
  const rows=make([a],tasks,[v,{...v,id:'material',kind:'material'},{...v,id:'fixed',kind:'fixed'}])
  assert.deepEqual(rows.map(row=>[row.key,row.cells[0].hours]),[['virtual:v',4]])
})

test('week export includes each visible project, task and actual overload day with a single capacity',async()=>{
  const {workloadReport}=await import('../lib/workloadReport.js')
  const rows=make([A,B],[x,y])
  const {columns,data}=workloadReport(rows,start,[week],'hours')
  assert.equal(columns.at(-1),'2026-12-14 至 2026-12-20')
  assert.deepEqual(data.map(row=>row.at(-1)),[11,5,5,6,6])
  assert.deepEqual(data.map(row=>row[6]),[40,'','','',''])
  assert.equal(data[0][7],'2026-12-14')
  assert.equal(data[4][3],'B项目')
  assert.equal(data[4][4],'y')
  const percent=workloadReport(rows,start,[monday],'percent')
  assert.deepEqual(percent.data.map(row=>row.at(-1)),['137.5%','62.5%','62.5%','75%','75%'])
})
test('changing automatic hours to daily editing preserves the total at two decimal places',async()=>{
  const {automaticSplit}=await import('../lib/resourceWorkload.js')
  assert.deepEqual(automaticSplit({...x,end_date:'2026-12-17'},{name:'甲',hoursPerDay:8},1),{
    '2026-12-14':0.33,'2026-12-15':0.34,'2026-12-16':0.33,
  })
})

test('a retained assignment resolves the same availability even when it precedes the current membership',()=>{
  const present={...B,members:[{id:'p1',username:'甲现名',calendar:{hoursPerDay:6,workdays:[1,2,3,4]}}]}
  for(const list of [[A,present],[present,A]]) {
    const [row]=make(list,[x,y])
    assert.equal(row.name,'甲现名')
    assert.deepEqual(row.cells.map(c=>c.capacity),[6,6,6,6,0,0,0])
    assert.equal(row.cells[0].hours,11)
  }
})
test('a project-specific limit does not change global availability or create extra capacity',()=>{
  const member={id:'p1',username:'甲',calendar:{hoursPerDay:6.25,workdays:[1,2,3,4,5,6]}}
  const a={...A,members:[member],resources:[{name:'甲',hoursPerDay:4,workdays:[1,2]}]}
  const q={...B,members:[member]}
  const [single]=resourceWorkload({projects:[a],tasks:[x],start,days:7,scope:'project'})
  assert.deepEqual(single.cells.map(c=>c.capacity),[4,4,0,0,0,0,0])
  const [workspace]=make([a,q],[x,y])
  assert.deepEqual(workspace.cells.map(c=>c.capacity),[6.25,6.25,6.25,6.25,6.25,6.25,0])
  assert.equal(periodTotal(workspace.cells,week).capacity,37.5)
  assert.deepEqual(workspace.projects.map(g=>g.cells[0].capacity),[4,6.25])
})
test('estimates inherit the working calendar only for identified members and respect a project override',async()=>{
  const {taskEfforts,estimatedHours}=await import('../lib/effort.js')
  const members=[{id:'p1',username:'甲',calendar:{hoursPerDay:6.25,workdays:[1,3]}}]
  const assigned={people:[person(12,'p1','旧名')]}
  const settings={...projectSettings(),workloadMode:'duration' as const}
  const [work]=taskEfforts(x,assigned,[],members)
  assert.deepEqual(work,{name:'甲',hours:12,hoursPerDay:6.25,workdays:[1,3]})
  assert.equal(estimatedHours(x,settings,work),6.25)
  assert.equal(estimatedHours(x,settings,taskEfforts(x,assigned,[{name:'甲',hoursPerDay:4}],members)[0]),4)
  assert.equal(taskEfforts({...x,assignee:'甲'},undefined,[],members)[0].hoursPerDay,8)
})
test('navigation outside the displayed period follows explicit assignment days, including sparse manual plans',()=>{
  const plan=project('A',{x:{people:[{...person(6),dailyHours:{'2027-01-12':6}}]}})
  const [row]=make([plan],[{...x,end_date:'2027-01-19'}])
  assert.equal(row.nearest,dayNumber('2027-01-12'))
  assert.deepEqual(row.projects[0].tasks,[])
  assert.equal(periodTotal(row.cells,week).hours,0)
})
