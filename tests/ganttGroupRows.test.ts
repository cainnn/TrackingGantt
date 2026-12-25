import test from 'node:test'
import assert from 'node:assert/strict'
import { ganttDropTarget, ganttRowLayout, nextChildOrder } from '../lib/ganttGroupRows'
import { rangeIndices, viewportRange } from '../lib/ganttViewport'

function row(id: string, level: number, hasChildren = false, expanded = true) {
  return { task: { id, is_milestone: false }, level, hasChildren, expanded }
}
const nested = [
  row('A', 0, true), row('a1', 1), row('B', 1, true), row('b1', 2),
  row('C', 0, true, false), row('D', 0, true), row('d1', 1),
]

test('expanded branches end with one action each, including consecutive nested ends and the final group', () => {
  const { slots, taskPositions, addPositions } = ganttRowLayout(nested, true)
  assert.deepEqual(slots.map(s => (s.kind === 'add' ? '+' : '') + s.row.task.id),
    ['A', 'a1', 'B', 'b1', '+B', '+A', 'C', 'D', 'd1', '+D'])
  assert.deepEqual([...addPositions], [['B', 4], ['A', 5], ['D', 9]])
  assert.deepEqual(nested.map(r => taskPositions[r.task.id]), [0, 1, 2, 3, 6, 7, 8])
  assert.deepEqual(slots.filter(s => s.kind === 'task').map(s => s.taskIndex), [0, 1, 2, 3, 4, 5, 6])
  const visible = rangeIndices(viewportRange(slots.length, 32, 128, 96, 0), [addPositions.get('D')!])
  assert.deepEqual(visible.map(i => slots[i].row.task.id), ['B', 'A', 'C', 'D'])
})

test('read-only, filtered, folded, empty and milestone branches have no add rows', () => {
  assert.deepEqual(ganttRowLayout(nested, false).slots.map(s => s.row), nested)
  const milestone = row('M', 0, true)
  milestone.task.is_milestone = true
  const rows = [milestone, row('child', 1), row('empty', 0, true), row('A', 0, true), row('B', 1, true, false)]
  assert.deepEqual([...ganttRowLayout(rows, true).addPositions], [['A', 5]])
  assert.deepEqual(ganttRowLayout([], true).slots, [])
})

test('hiding advanced buttons preserves only the active group editor until it closes', () => {
  const { addPositions, taskPositions } = ganttRowLayout(nested, false, 'B')
  assert.deepEqual([...addPositions], [['B', 4]])
  assert.equal(taskPositions.C, 5)
  assert.equal(ganttRowLayout(nested, false).taskPositions.C, 4)
  assert.equal(ganttRowLayout(nested, false, 'C').addPositions.size, 0)
})

test('drops above and below nested add rows resolve to real siblings at the correct depth', () => {
  const { slots } = ganttRowLayout(nested, true)
  assert.equal(ganttDropTarget(slots,2.5)?.position,'inside')
  assert.equal(ganttDropTarget(slots,6.5)?.target.id,'C')
  assert.equal(ganttDropTarget(slots,6.5)?.position,'inside')
  assert.equal(ganttDropTarget(slots,2.1)?.position,'before')
  assert.equal(ganttDropTarget(slots,3.55)?.position,'after')
  for (const [i, id, position] of [[0, 'A', 'before'], [4, 'b1', 'after'], [5, 'B', 'after'],
    [6, 'C', 'before'], [9, 'd1', 'after'], [10, 'D', 'after']] as const) {
    const drop = ganttDropTarget(slots, i)
    assert.equal(drop?.target.id, id)
    assert.equal(drop?.position, position)
  }
  assert.equal(ganttDropTarget(slots, null), null)
  assert.equal(ganttDropTarget([], 0), null)
})

test('appending uses the maximum live direct sibling order, including sparse imported positions', () => {
  const child = (parent_id: string | null, order_index: number, is_deleted = false) => ({ parent_id, order_index, is_deleted })
  const tasks = [child('A', 40), child('B', 90), child('A', 3), child('A', 99, true), child(null, 6), child(null, 9, true)]
  assert.equal(nextChildOrder(tasks, 'A'), 41)
  assert.equal(nextChildOrder(tasks, 'empty'), 0)
  assert.equal(nextChildOrder(tasks, null), 7)
  assert.equal(nextChildOrder([], null), 0)
})
