import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../types'
import { buildTaskOutline, parseTaskNumber } from '../lib/taskOutline'
import { buildDependencyTaskLookup, findDependencyTasks } from '../lib/dependencyTaskLookup'

function task(id: string, parent_id: string | null, order_index: number, is_deleted = false) {
  return { id, name: '阶段 ' + id, parent_id, order_index, is_deleted, task_code: 'MSP-' + id } as Task
}

test('outline follows sibling order at every depth without changing the imported codes', () => {
  const roots = Array.from({length:8}, (_, i) => task('root' + (i+1), null, i*10))
  const tasks = [task('grand','one',2), task('one','root7',10), task('leaf','grand',99),
    task('two','root7',30), task('removed','root7',20,true), ...roots.slice().reverse()]
  const before = structuredClone(tasks)
  const { numbers, rows } = buildTaskOutline(tasks)
  assert.deepEqual([...numbers.values()], ['1','2','3','4','5','6','7','7.1','7.1.1','7.1.1.1','7.2','8'])
  assert.deepEqual(rows.slice(6,11).map(r=>[r.task.id,r.level,r.hasChildren]), [
    ['root7',0,true],['one',1,true],['grand',2,true],['leaf',3,false],['two',1,false],
  ])
  assert.deepEqual(tasks,before)
  assert.equal(buildTaskOutline(tasks.map(t=>t.id==='two'?{...t,order_index:1}:t)).numbers.get('leaf'),'7.2.1.1')
  assert.equal(buildTaskOutline(tasks.map(t=>t.id==='one'?{...t,parent_id:'root8'}:t)).numbers.get('leaf'),'8.1.1.1')
})

test('dotted input matches the precise task and keeps a natural 1.9 → 1.10 order', () => {
  const tasks = [task('root',null,1), ...Array.from({length:12},(_,i)=>task('c'+(i+1),'root',i)).reverse(),task('next',null,2)]
  const {numbers} = buildTaskOutline(tasks)
  const lookup = buildDependencyTaskLookup(tasks,numbers)
  const search = (q: string, self = 'none') => findDependencyTasks(lookup,q,self,new Set()).options.map(o=>o.id)
  assert.deepEqual(search('1.1'),['c1'])
  for (const input of ['1.10','#1.10',' #001.010 ','＃１．１０']) assert.deepEqual(search(input),['c10'])
  assert.deepEqual(search('1.10','c10'),[])
  assert.deepEqual(search('1'),[])
  assert.deepEqual(search('2'),['next'])
  assert.deepEqual(search('').slice(8),['c9','c10','c11','c12','next'])
  for (const q of ['1..1','1.','-1','#','2b','1.2x']) assert.equal(parseTaskNumber(q),null)
})

test('outline handles self references, skips disconnected cycles and avoids deep recursion', () => {
  const tasks = [task('a','a',0),task('b','c',1),task('c','b',2)]
  for (let i=1; i<=5000; i++) tasks.push(task(String(i),i===1?'a':String(i-1),i))
  const {rows,numbers} = buildTaskOutline(tasks)
  assert.equal(rows.length,5001)
  assert.equal(numbers.get('5000'),'1'+'.1'.repeat(5000))
  assert.equal(numbers.has('b'),false)
})
