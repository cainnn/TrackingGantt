import test from 'node:test'
import assert from 'node:assert/strict'
import { customBarInk, layoutTaskLabel, dateBadges } from '../lib/ganttLabels'

const view = { left: 300, width: 400 }
test('today and the editable cutoff have distinct badges even on the same day at a screen edge', () => {
  for (const [a, b] of [[300, 300], [390, 379], [619, 691], [688, 699], [699, 699]]) {
    const { status, today } = dateBadges(a, b, view)
    assert.ok(status != null && today != null && status >= 300 && today >= 300)
    assert.ok(status + 66 <= 700 && today + 42 <= 700)
    assert.ok(status + 66 < today || today + 42 < status)
  }
  assert.deepEqual(dateBadges(undefined, 690, view), { status: undefined, today: 648 })
  assert.deepEqual(dateBadges(600, undefined, view), { status: 600, today: undefined })
})
test('timeline labels follow the visible portion of long tasks and groups', () => {
  assert.equal(layoutTaskLabel('不可见', 30, 200, view), null)
  assert.equal(layoutTaskLabel('不可见', 700, 100, view), null)
  assert.deepEqual(layoutTaskLabel('采购交付', 10, 1210, view, {progress: 75}), {
    x: 500, anchor: 'middle', text: '采购交付 · 75%', inside: true,
  })
  const group = layoutTaskLabel('采购', 50, 500, view, {summary:true, progress:0})
  assert.ok(group && group.x > view.left && group.text === '采购 · 0%')
})
test('short bars use the side with space, clear the slack and keep whole CJK characters', () => {
  const label = layoutTaskLabel('技术评审与立项', 300, 55, view, {slack:22})
  assert.ok(label && !label.inside && label.anchor === 'start' && label.x > 377)
  assert.equal(label.text, '技术评审与立项')
  const end = layoutTaskLabel('验收交付', 670, 30, view)
  assert.ok(end && end.anchor === 'end' && end.x < 670)
  const tiny = layoutTaskLabel('采购验收交付', 310, 32, {left:300,width:100})
  assert.ok(tiny?.text.endsWith('…'))
  assert.equal(layoutTaskLabel('验收', 300, 16, view, {milestone:true})?.anchor, 'start')
})
test('custom task colors use readable text for the base and darker progress fill', () => {
  assert.equal(customBarInk('#ffffff'), '#090f17')
  assert.equal(customBarInk('#112233'), '#fff')
  assert.equal(customBarInk('#888888', true), '#fff')
})
