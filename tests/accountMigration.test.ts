import test from 'node:test'
import assert from 'node:assert/strict'
import type {Task} from '../types'
import {inspectAllocations,memberAfterMerge,transferAllocation,type Membership} from '../lib/accountMigration'
import type {PersonAllocation,TaskMeta} from '../lib/projectWorkspace'

const task=(id:string,fields:Partial<Task>={})=>({id,name:'任务 '+id,start_date:'2026-12-14T09:00:00',
  end_date:'2026-12-16T00:00:00',percent_done:10,is_deleted:false,...fields}) as Task
const a={id:'a',username:'共用'},b={id:'b',username:'成员乙'}
const from:PersonAllocation={userId:a.id,username:a.username,hours:3.3,
  dailyHours:{'2026-12-14':1.1,'2026-12-15':2.2},convertedCostCents:99}
const to:PersonAllocation={userId:b.id,username:b.username,hours:0.3,
  dailyHours:{'2026-12-14':0.2,'2026-12-15':0.1},convertedCostCents:21}
const bound={people:[from]}
test('migration uses account IDs, excludes summaries, inactive branches, completed and deleted tasks',()=>{
  const plan=[task('root'),task('todo',{parent_id:'root'}),task('offline',{inactive:true}),task('child',{parent_id:'offline'}),
    task('deleted',{is_deleted:true}),task('done',{percent_done:100}),task('typed',{assignee:'共用'}),task('namesake')]
  const meta:Record<string,TaskMeta>=Object.fromEntries(plan.map(t=>[t.id,bound]))
  delete meta.typed
  meta.namesake={people:[{...from,userId:'other'}]}
  const result=inspectAllocations(a.id,plan,meta,{progress_mode:'manual',status_date:'2030-01-01'})
  assert.deepEqual(result,{assigned:5,unlinked:1,taskCount:7,transferable:[{id:'todo',name:'任务 todo',hours:3.3}],hours:3.3})
})
test('automatic completion keeps dependency gates, project date and hour precision',()=>{
  const assigned=[task('t',{end_date:'2026-12-15T18:00:00',percent_done:100})]
  const project={progress_mode:'auto',status_date:'2026-12-15T14:00:00'} as const
  assert.equal(inspectAllocations(a.id,assigned,{t:bound},project).transferable.length,0)
  assert.equal(inspectAllocations(a.id,assigned,{t:bound},{...project,time_granularity:'hour'}).transferable.length,1)
  assert.equal(inspectAllocations(a.id,assigned,{t:bound},project,new Set(['t'])).transferable.length,1)
})
test('handover of one allocation preserves exact time split and costs and does not mutate history',()=>{
  const other={userId:'c',username:'共用',hours:6}
  const list=[from,other]
  const moved=transferAllocation(task('t'),list,a,b,[],null)
  assert.deepEqual(moved,[{...from,userId:'b',username:'成员乙'},other])
  assert.equal(list[0].userId,'a')
  assert.throws(()=>transferAllocation(task('t'),[from,from],a,b,[],null),/重复/)
  assert.throws(()=>transferAllocation(task('t'),list,a,a,[],null))
})
test('overlap consolidates costs and hundredths, rejecting invalid hours instead of dropping them',()=>{
  assert.deepEqual(transferAllocation(task('t'),[from,to],a,b,[],null),[
    {...to,hours:3.6,convertedCostCents:120,dailyHours:{'2026-12-14':1.3,'2026-12-15':2.3}}])
  const over={...from,hours:24,dailyHours:{'2026-12-14':24}}
  assert.throws(()=>transferAllocation(task('t'),[over,to],a,b,[],null),/24/)
  assert.throws(()=>transferAllocation(task('t'),[{...from,hours:100000},to],a,b,[],null),/上限/)
  const combined=transferAllocation(task('t'),[{...from,hours:2,dailyHours:undefined},to],a,b,[],null)
  assert.deepEqual(combined[0].dailyHours,{'2026-12-14':1.2,'2026-12-15':1.1})
})
test('an existing limited grant is never promoted by merging an editor into it',()=>{
  const editor:Membership={mode:'edit',right:'editor',manager:false}
  const limited:Membership={mode:'view',right:'limited',manager:false}
  assert.deepEqual(memberAfterMerge(false,editor,limited),limited)
  assert.deepEqual(memberAfterMerge(false,limited,null),limited)
  assert.deepEqual(memberAfterMerge(true,editor,limited),{mode:'edit',right:'admin',manager:false})
  assert.equal(memberAfterMerge(false,null,null),null)
})
