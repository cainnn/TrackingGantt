import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../types'
import { matchesTaskSearch, taskLocations, taskSearchTerms } from '../lib/taskNavigation'

function task(id: string, name: string, parent_id: string | null, order_index: number) {
  return {id,name,parent_id,order_index,task_code:String(order_index+390),assignee:'原分配人'} as Task
}

test('similar tasks can be distinguished by their whole path, owner, outline or original code', () => {
  const tasks = [
    task('a','桂林',null,0),task('b','柳州',null,1),task('sub','设备搬迁','b',2),
    task('one','配套采购及到货','a',3),task('two','配套采购及到货','sub',4),
    {...task('old','已删除','b',0),is_deleted:true},
  ]
  const map=taskLocations(tasks,{
    two:{people:[{userId:'abc',displayName:'杨振',username:'yangzhen',hours:4}],virtualNames:['现场监理']},
    one:{people:[]},
  })
  assert.equal(map.has('old'),false)
  assert.deepEqual(map.get('two'),{outline:'2.1.1',path:'柳州 › 设备搬迁',assignee:'杨振、现场监理'})
  const find=(q:string)=>tasks.filter(t=>map.has(t.id)&&matchesTaskSearch(t,map.get(t.id),taskSearchTerms(q),'CDN十三期')).map(t=>t.id)
  assert.deepEqual(find('配套采购'),['one','two'])
  assert.deepEqual(find('柳州'),['b'])
  assert.deepEqual(find(' 柳州　 配套采购及到货 '),['two'])
  assert.deepEqual(find('监理  采购  杨振'),['two'])
  assert.deepEqual(find('采购 原分配人'),[])
  assert.deepEqual(find('设备 采购'),['two'])
  assert.deepEqual(find('cdn  ＃０２．１．１'),['two'])
  assert.deepEqual(find('2.1'),['sub'])
  assert.deepEqual(find('#2.1.10'),[])
  assert.deepEqual(find('393'),['one'])
  assert.deepEqual(find('%_'),[])
  assert.deepEqual(find(''),['a','b','sub','one','two'])
})

test('only visible parent names appear in the navigation index', () => {
  const visible = [task('a','配套采购',null,0),task('b','接入','a',1)]
  const map=taskLocations(visible,{})
  assert.deepEqual(map.get('a'),{outline:'1',path:'',assignee:'原分配人'})
  assert.equal(matchesTaskSearch(visible[1],map.get('b'),taskSearchTerms('隐藏项目 接入')),false)
  assert.equal(matchesTaskSearch(visible[1],map.get('b'),taskSearchTerms('#1.1')),true)
})
