import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeProjectViewPreferences, normalizeSavedView, readSavedViews, type SavedGanttView } from '../lib/clientViewState'
import { DEFAULT_GANTT_VIEW, GRID_SKINS, NAME_PLACEMENTS, VIEW_MODES, ganttRowSize, normalizeGanttView, readQuickView } from '../lib/ganttView'

function view(): SavedGanttView {
  return {
    id: 'weekly', name: '周例会', search: '采购', columns: [], colW: 0.1, critical: true,
    indicators: { deadlineDate: false, constraintDate: true },
    chart: {
      expanded: { parent: false }, filters: { assignee: ['张三', ''] }, sortCol: 'start', sortDir: 'desc',
      widths: { start: 172 }, nameWidth: 356, panelWidth: 1380, panelCollapsed: false, rightCollapsed: true,
      centerTime: new Date('2026-11-08T09:35:00').getTime(), scrollTop: 224,
    },
  }
}

test('Gantt appearance roundtrips independently from the saved plan, including all menu choices', () => {
  for (const skin of GRID_SKINS) for (const mode of VIEW_MODES) for (const taskName of NAME_PLACEMENTS) {
    const appearance = { taskName, mode, skin, today: false, daysOff: false, weekdays: false,
      avatars: true, advanced: false, strikeCompleted: true, fadeCompleted: true }
    const saved = { ...view(), appearance }
    const payload = { ...saved, appearance: { ...appearance, projectSettings: { autoSchedule: false }, draft: ['no'] } }
    assert.deepEqual(normalizeSavedView(payload), saved)
    const prefs = { revision: 33, currentView: saved, views: [saved] }
    assert.deepEqual(normalizeProjectViewPreferences(JSON.parse(JSON.stringify(prefs))), prefs)
  }
  assert.deepEqual(normalizeSavedView(view()), view())
})

test('whole chart zoom survives saved and quick layouts without replacing the timeline scale', () => {
  for (let chartZoom = 50; chartZoom <= 200; chartZoom += 10) {
    const appearance = { ...DEFAULT_GANTT_VIEW, chartZoom }
    const saved = { ...view(), colW: 56, appearance }
    assert.deepEqual(normalizeSavedView(saved), saved)
    assert.deepEqual(readQuickView(JSON.stringify({ revision: 4, appearance }), 4), appearance)
  }
  for (const chartZoom of [NaN, null, [], true, '120', 0, 40, 99, 125.5, 210, Infinity]) {
    assert.equal(normalizeSavedView({ ...view(), appearance: { ...DEFAULT_GANTT_VIEW, chartZoom } }), null)
  }
})

test('appearance validation rejects unrecognized values and never reuses stale quick changes', () => {
  const pref = { revision: 4, appearance: DEFAULT_GANTT_VIEW }
  assert.deepEqual(readQuickView(JSON.stringify(pref), 4), DEFAULT_GANTT_VIEW)
  assert.equal(readQuickView(JSON.stringify(pref), 5), null)
  for (const raw of ['invalid', null, '[]', '{"revision":4}']) assert.equal(readQuickView(raw, 4), null)
  for (const appearance of [null, [], {}, ...Object.keys(DEFAULT_GANTT_VIEW).map(k => ({ ...DEFAULT_GANTT_VIEW, [k]: 'false' }))]) {
    assert.equal(normalizeSavedView({ ...view(), appearance }), null)
    assert.equal(normalizeGanttView(appearance), null)
  }
})

test('row mode follows pointer size only in auto mode and keeps bars centered on whole pixels', () => {
  assert.equal(ganttRowSize('auto', false).row, 32)
  assert.equal(ganttRowSize('auto', true).row, 44)
  for (const coarse of [false, true]) {
    assert.equal(ganttRowSize('compact', coarse).row, 26)
    assert.equal(ganttRowSize('touch', coarse).row, 44)
    for (const mode of VIEW_MODES) {
      const { row, bar } = ganttRowSize(mode, coarse)
      assert.ok(row - bar >= 8 && (row - bar) % 2 === 0)
    }
  }
})

test('layout roundtrip retains hidden columns, order, filters, dimensions, collapse state and minute viewport', () => {
  for (const columns of [[], ['end', 'assignee', 'start']]) {
    const current = { ...view(), columns }
    const value = { revision: 3, currentView: current, views: [current] }
    assert.deepEqual(normalizeProjectViewPreferences(JSON.parse(JSON.stringify(value))), value)
  }
})

test('layout validation projects out tasks, draft history and unrelated nested data', () => {
  const original = view()
  const normalized = normalizeSavedView({ ...original, tasks: [{ name: 'do not save' }], draft: { steps: [1] },
    indicators: { ...original.indicators, statusDate: '2020-01-01' }, chart: { ...original.chart, dependencies: [1] } })
  assert.deepEqual(normalized, original)
  normalized!.chart.filters.assignee.push('李四')
  assert.deepEqual(original.chart.filters.assignee, ['张三', ''])
})

test('invalid layouts are rejected instead of partially overwriting saved preferences', () => {
  const original = view()
  for (const patch of [
    { critical: undefined }, { indicators: { deadlineDate: true } }, { id: '' }, { name: ' ' }, { name: 'x'.repeat(61) },
    { columns: [1] }, { colW: 0 }, { colW: Infinity }, { colW: 2881 },
    ...[{ expanded: [] }, { widths: { start: -1 } }, { filters: { start: [false] } }, { scrollTop: -1 },
      { centerTime: NaN }, { panelCollapsed: undefined }, { rightCollapsed: 'false' }, { sortDir: 'sideways' }, { sortCol: {} }]
      .map(chart => ({ chart: { ...original.chart, ...chart } })),
  ]) assert.equal(normalizeSavedView({ ...original, ...patch }), null, JSON.stringify(patch))
})

test('preference revisions, limits and duplicate IDs are checked while empty projects are valid', () => {
  assert.deepEqual(normalizeProjectViewPreferences({ revision: 0, currentView: null, views: [] }), { revision: 0, currentView: null, views: [] })
  for (const revision of [-1, 1.5, NaN, '1', undefined, Number.MAX_SAFE_INTEGER]) assert.equal(normalizeProjectViewPreferences({ revision, currentView: null, views: [] }), null)
  assert.equal(normalizeProjectViewPreferences({ revision: 1, currentView: {}, views: [] }), null)
  assert.equal(normalizeProjectViewPreferences({ revision: 1, currentView: null, views: [view(), view()] }), null)
  assert.equal(normalizeProjectViewPreferences({ revision: 1, currentView: null, views: Array.from({ length: 21 }, (_, i) => ({ ...view(), id: String(i) })) }), null)
})

test('browser layout migration retains valid entries when malformed or duplicate entries coexist', () => {
  const original = view()
  assert.deepEqual(readSavedViews(JSON.stringify([null, {}, original, original, { ...original, id: 'second' }])), [original, { ...original, id: 'second' }])
  for (const raw of [null, 'broken', '{}', 'null']) assert.deepEqual(readSavedViews(raw), [])
})

test('layouts retain relative week and custom date filters while older layouts remain valid', () => {
  for (const dateFilter of [null, { kind: 'week' }, { kind: 'custom', field: 'start', from: '2026-11-18', to: '2026-11-24' },
    { kind: 'custom', field: 'either', from: '2026-11-18', to: '2026-11-18' }]) {
    const current = { ...view(), dateFilter }
    assert.deepEqual(normalizeSavedView(JSON.parse(JSON.stringify(current))), current)
  }
  assert.deepEqual(normalizeSavedView(view()), view())
  for (const dateFilter of [{ kind: 'custom', field: 'end', from: '2026-11-24', to: '2026-11-18' }, { kind: 'week-ish' }, 'week']) {
    assert.equal(normalizeSavedView({ ...view(), dateFilter }), null)
  }
})
