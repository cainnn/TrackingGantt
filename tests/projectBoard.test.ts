import assert from 'node:assert/strict'
import test from 'node:test'
import { boardColumns, boardPaths, moveBoardColumn, sortBoard } from '../lib/projectBoard'

test('board paths stay within visible live ancestors and tolerate missing or cyclic parents', () => {
  const node = (id: string, parent_id: string | null, is_deleted = false) => ({id, name:id, parent_id, is_deleted})
  const paths = boardPaths([node('A',null), node('B','A'), node('C','B'), node('D','private'),
    node('E','X'), node('X',null,true), node('Y','Z'), node('Z','Y')])
  assert.equal(paths.get('A'),'')
  assert.equal(paths.get('C'),'A / B')
  assert.equal(paths.get('D'),'')
  assert.equal(paths.get('E'),'')
  assert.equal(paths.has('X'),false)
  assert.equal(paths.get('Y'),'Z')
})

test('board moves retain the unassigned lane, ignore stale names and keep new members', () => {
  const lanes = [['','未分配'],['a','甲'],['b','乙']]
  assert.deepEqual(moveBoardColumn(lanes, '', 'b'),['a','b',''])
  assert.deepEqual(moveBoardColumn(lanes, 'b', ''),['b','','a'])
  assert.deepEqual(moveBoardColumn(lanes, 'gone', 'a'),['','a','b'])
  assert.deepEqual(boardColumns(lanes,['gone','b','b','']).map(e=>e[0]),['b','','a'])
  assert.equal(lanes[0][0],'')
})

test('board sorting is stable, natural, reversible and does not reorder the schedule', () => {
  const task=(name:string,start_date:string,end_date:string)=>({name,start_date,end_date})
  const a = { task:task('设备10','2026-11-04','2026-11-08'), progress:30, priority:'high' as const }
  const b = { task:task('设备2','2026-11-03','2026-11-12'), progress:60, priority:'urgent' as const }
  const c = { task:task('设备1','',''), progress:30, priority:'normal' as const }
  const rows = [a,b,c]
  assert.deepEqual(sortBoard(rows,'name',false),[c,b,a])
  assert.deepEqual(sortBoard(rows,'start',false),[b,a,c])
  assert.deepEqual(sortBoard(rows,'end',true),[b,a,c])
  assert.deepEqual(sortBoard(rows,'progress',true),[b,a,c])
  assert.deepEqual(sortBoard(rows,'priority',false),[b,a,c])
  assert.deepEqual(sortBoard(rows,'order',true),[c,b,a])
  assert.deepEqual(rows,[a,b,c])
})
