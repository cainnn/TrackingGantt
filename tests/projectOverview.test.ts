import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ProjectOverview from '../components/ProjectOverview'
import type { Task } from '../types'

function task(id: string, overrides: Partial<Task> = {}): Task {
  return { id, project_id: 'project', parent_id: null, task_code: id, name: `任务 ${id}`,
    assignee: null, start_date: '2026-11-01T00:00:00', end_date: '2026-11-11T00:00:00',
    duration: 14400, duration_unit: 'minute', percent_done: 0, is_milestone: false,
    note: null, order_index: 0, is_deleted: false, deleted_at: null,
    created_at: '', updated_at: '', ...overrides }
}
const render = (tasks: Task[], statusDate: string | null, isMinute = false) => renderToStaticMarkup(createElement(ProjectOverview, { tasks, statusDate, isMinute, onLocate: () => {} }))

test('overview uses the chosen status date, ignores deleted tasks and does not double-count summaries', () => {
  const html = render([task('summary'), task('leaf', { parent_id: 'summary' }), task('deleted', { is_deleted: true, percent_done: 100 })], '2026-11-06T00:00:00')
  assert.match(html, /截至 2026-11-06/)
  assert.match(html, /<strong>50<small>%/)
  assert.match(html, /叶子任务<\/span><strong>1/)
  assert.match(html, /进行中<\/span><strong>1/)
  assert.doesNotMatch(html, /任务 summary|任务 deleted/)
})

test('minute overview retains minute precision and distinguishes in-progress from complete', () => {
  const tasks = [task('minute', { start_date: '2026-11-01T09:00:00', end_date: '2026-11-01T10:00:00', duration: 60 })]
  const before = render(tasks, '2026-11-01T09:15:00', true)
  assert.match(before, /截至 2026-11-01 09:15/)
  assert.match(before, /<strong>25<small>%/)
  const after = render(tasks, '2026-11-01T10:00:00', true)
  assert.match(after, /<strong>100<small>%/)
  assert.match(after, /已完成<\/span><strong>1/)
})

test('overview with no status date describes its stored-progress fallback', () => {
  const html = render([task('recorded', { percent_done: 35 })], null)
  assert.match(html, /尚未设置状态日期/)
  assert.match(html, /<strong>35<small>%/)
})

test('large-project overview bounds initial task rendering while retaining full-project metrics', () => {
  const html = render(Array.from({ length: 1001 }, (_, i) => task(String(i))), '2026-11-06')
  assert.match(html, /叶子任务<\/span><strong>1001/)
  assert.equal((html.match(/<tr>/g) ?? []).length, 51)
  assert.match(html, /1 \/ 21/)
  assert.match(html, /下一页/)
})
