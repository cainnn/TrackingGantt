import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../types'
import { canMovePersonalTask, canUseParent, personalSummaries, planInsertion, PlacementError, readPlacement } from '../lib/personalTaskPlacement'

const row = (id:string, parent_id:string|null, order_index:number, patch:Partial<Task>={}):Task => ({
  id, parent_id, order_index, project_id:'p', task_code:id, name:id, assignee:null, note:null, percent_done:0,
  start_date:'2026-03-07T09:00:00',end_date:'2026-03-07T12:00:00',duration:180,duration_unit:'minute',
  is_deleted:false, is_milestone:false, deleted_at:null, created_at:'', updated_at:'', ...patch,
})
const parent={id:'group',name:'工程勘察',number:'6.2',summary:true}
const group=[parent]

test('placement normalizes IDs, defaults to top level and rejects arbitrary write fields or incomplete anchors',()=>{
  const uuid='AA9DD7B8-7616-4491-9529-CD65B96AD480'
  const root={parentId:null,anchorId:null,side:'after'}
  assert.deepEqual(readPlacement(undefined),root)
  assert.deepEqual(readPlacement({...root,parentId:uuid}),{...root,parentId:uuid.toLowerCase()})
  for(const input of [null,{},[],{...root,side:'before'},{...root,anchorId:'unknown'},{...root,order_index:2}])
    assert.throws(()=>readPlacement(input),PlacementError)
})

test('inserting after 6.2.2 shifts only the contiguous siblings and never fills another branch',()=>{
  const rows=[row('x','other',3),row('a','group',0),row('b','group',2),row('c','group',3),
    row('d','group',4),row('deleted','group',5,{is_deleted:true}),row('e','group',7)]
  const placement={parentId:'group',anchorId:'b',side:'after' as const}
  const result=planInsertion(rows,placement,group,'new')
  assert.deepEqual([result.order,result.number],[3,'6.2.3'])
  assert.deepEqual(result.shifts,[{...rows[3],order_index:4},{...rows[4],order_index:5}])
  assert.equal(rows[3].order_index,3)
  assert.deepEqual(planInsertion(rows,{...placement,anchorId:null},group,'new'),{number:'6.2.6',order:8,shifts:[]})
  for(const anchorId of ['x','deleted','unknown'])
    assert.throws(()=>planInsertion(rows,{...placement,anchorId},group,'new'),/参照任务/)
  assert.throws(()=>planInsertion(rows,placement,[],'new'),/父任务/)
  assert.throws(()=>planInsertion(rows,placement,group,'group'),/父任务/)
})

test('insertion handles tied indices and detects integer overflow before writing',()=>{
  const rows=[row('a','group',1),row('b','group',1),row('c','group',1)]
  const before={parentId:'group',anchorId:'b',side:'before' as const}
  const result=planInsertion(rows,before,group,'new')
  assert.deepEqual([result.order,result.number],[2,'6.2.2'])
  assert.deepEqual(result.shifts.map(t=>[t.id,t.order_index]),[['b',3],['c',4]])
  assert.throws(()=>planInsertion([row('b','group',2147483647)],before,group,'new'),/超出范围/)
})

test('explicit identity gates personal moves and the conversion of an ordinary task into a parent',()=>{
  const task=row('a',null,0,{assignee:'同名'})
  const me={userId:'me',username:'同名',hours:3}, other={...me,userId:'other'}
  const mine={people:[me]}
  assert.equal(canMovePersonalTask(task,false,mine,'me'),true)
  assert.equal(canMovePersonalTask(task,true,mine,'me'),false)
  assert.equal(canMovePersonalTask(task,false,{people:[other]},'me'),false)
  assert.equal(canMovePersonalTask({...task,inactive:true},false,mine,'me'),false)
  assert.equal(canUseParent(task,false,false,mine,'me'),true)
  assert.equal(canUseParent(task,false,true,mine,'me'),false)
  assert.equal(canUseParent({...task,is_milestone:true},false,false,mine,'me'),false)
  for(const meta of [undefined,{people:[other]}, {people:[me,other]}, {...mine,virtualNames:['占位人']}])
    assert.equal(canUseParent(task,false,false,meta,'me'),false)
  assert.equal(canUseParent(task,true,false,{people:[other]},'me'),true)
})

test('old and new branches roll up to their common ancestor once, using local civil hours across DST',()=>{
  const rows=[row('root',null,0),row('left','root',0),row('right','root',1),row('keep','left',0),
    row('moved','right',0,{start_date:'2026-03-08T09:00:00',end_date:'2026-03-08T12:00:00'}),
    row('removed','right',1,{is_deleted:true,end_date:'2027-01-01T09:00:00'}),row('unrelated',null,1)]
  const updates=personalSummaries(rows,['left','right','right',null])
  assert.deepEqual(updates.map(t=>[t.id,t.duration]),[['right',180],['root',27*60]])
  assert.equal(updates[1].end_date,'2026-03-08T12:00:00')
  assert.equal(rows[0].duration,180)
  assert.deepEqual(personalSummaries(rows,['keep']),[])
  assert.throws(()=>personalSummaries(rows,['missing']),/层级异常/)
  assert.throws(()=>personalSummaries([row('a','b',0),row('b','a',0)],['b']),/层级异常/)
})
