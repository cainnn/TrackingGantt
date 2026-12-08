// Uses only disposable projects and deletes them in finally.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { makeCurrentPlanBaseline, makePlanBaseline, compareBaselineTasks } = require('../.test-dist/lib/planBaseline.js');
const { toDateTimeStr } = require('../.test-dist/lib/clientTime.js');
const base = process.argv[2] || 'http://127.0.0.1:3147';
const projects = [];
let token;
async function request(route, method = 'GET', body, expected = 200, revision) {
  const response = await fetch(`${base}/api${route}`, { method, signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', 'x-gantt-confirmed-save': '1', ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(revision ? { 'x-gantt-plan-revision': revision } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json();
  if (expected != null) assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(data)}`);
  return { status: response.status, value: data.value, revision: response.headers.get('x-gantt-plan-revision') };
}
const api = async (...args) => (await request(...args)).value;
const state = id => api(`/tasks/${id}?save_state=1`);
const pin = source => makeCurrentPlanBaseline(source.tasks, source.revision, randomUUID(), '验收：固定任务日期与工期', toDateTimeStr(new Date()));
async function run(precision) {
  const project = await api('/projects', 'POST', { name: `任务基线验收-${precision}-${randomUUID().slice(0, 8)}`, time_granularity: precision,
    planning_status: 'draft', use_template: false, status_date: '2030-01-01T00:00:00' }, 201);
  projects.push(project.id);
  const unit = precision === 'day' ? 1440 : 60;
  const at = n => new Date(Date.UTC(2030, 0, 1) + n * unit * 60000).toISOString().slice(0, 19);
  const id = randomUUID();
  await api(`/tasks/${project.id}`, 'POST', [{ id, task_code: '1', name: '原计划任务', parent_id: null, order_index: 0,
    start_date: at(0), end_date: at(1), duration: unit, duration_unit: 'minute', auto_schedule: false }], 201);
  assert.equal((await api(`/versions/${project.id}?list=1`)).length, 0);
  const initial = await state(project.id), baseline = pin(initial);
  await request(`/projects/${project.id}`, 'PUT', { plan_baseline: baseline }, 428);
  await request(`/projects/${project.id}`, 'PUT', { plan_baseline: { ...baseline, sourceKind: 'invalid' } }, 400, initial.revision);
  await request(`/projects/${project.id}`, 'PUT', { plan_baseline: baseline }, 200, initial.revision);
  const saved = await state(project.id);
  assert.deepEqual(saved.planBaseline, baseline);
  assert.deepEqual(saved.tasks, initial.tasks);
  assert.equal((await api(`/projects/${project.id}/baseline-history`)).length, 1);
  // Same selection can be retried even though the source revision is now old.
  await request(`/projects/${project.id}`, 'PUT', { plan_baseline: baseline }, 200, saved.revision);
  assert.equal((await api(`/projects/${project.id}/baseline-history`)).length, 1);
  await api(`/tasks/${project.id}`, 'PUT', [{ id, start_date: at(1), end_date: at(3), duration: 2 * unit }]);
  const changed = await state(project.id);
  assert.deepEqual(changed.planBaseline, baseline, 'Normal task saves must never move the baseline');
  const row = compareBaselineTasks(changed.tasks, baseline).find(t => t.id === id);
  assert.deepEqual(row.variance, { start: unit, finish: 2 * unit, duration: unit });
  await request(`/projects/${project.id}`, 'PUT', { plan_baseline: { ...baseline, id: randomUUID() } }, 409, changed.revision);
  const tampered = pin(changed); tampered.tasks[0].duration += 1;
  await request(`/projects/${project.id}`, 'PUT', { plan_baseline: tampered }, 409, changed.revision);
  const race = await Promise.all([pin(changed), pin(changed)].map(b => request(`/projects/${project.id}`, 'PUT', { plan_baseline: b }, null, changed.revision)));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal((await api(`/projects/${project.id}/baseline-history`)).length, 2);
  // Legacy history-version selection still uses the same endpoint and audit.
  await api(`/projects/${project.id}`, 'PUT', { planning_status: 'stable' });
  const version = await api(`/versions/${project.id}`, 'POST', { status_date: at(0), use_database_snapshot: true, include_snapshot: true }, 201);
  const fromVersion = makePlanBaseline(version, randomUUID(), '从批准版本更换基线');
  const latest = await state(project.id);
  await request(`/projects/${project.id}`, 'PUT', { plan_baseline: fromVersion }, 200, latest.revision);
  assert.deepEqual((await state(project.id)).planBaseline, fromVersion);
  assert.equal((await api(`/projects/${project.id}/baseline-history`)).length, 3);
  // Saving another status version and replacing it on the same date retain the fixed baseline.
  await api(`/tasks/${project.id}`, 'PUT', [{ id, end_date: at(4), duration: 3 * unit }]);
  for (let i = 0; i < 2; i++) {
    const snapshot = await api(`/versions/${project.id}`, 'POST', { status_date: at(1), use_database_snapshot: true, include_snapshot: true }, 201);
    assert.deepEqual(snapshot.snapshot.plan_baseline, fromVersion);
    const stable = await state(project.id);
    assert.deepEqual(stable.planBaseline, fromVersion);
    assert.deepEqual(compareBaselineTasks(stable.tasks, stable.planBaseline).find(t => t.id === id).variance,
      { start: 0, finish: unit, duration: unit });
  }
  const other = await api('/projects', 'POST', { name: `基线隔离验收-${randomUUID().slice(0, 8)}`, use_template: false }, 201);
  projects.push(other.id);
  await request(`/projects/${other.id}`, 'PUT', { plan_baseline: pin(changed) }, 409, (await state(other.id)).revision);
  assert.equal((await state(other.id)).planBaseline, null);
  console.log(`PASS ${precision}: no-version baseline, immutable dates/duration, persistence, retry, tampering, stale sources, concurrent writes, version compatibility, project isolation`);
}
(async () => {
  token = (await api('/auth/login', 'POST', { login: process.env.SAVE_TEST_ROOT || 'admin', password: process.env.SAVE_TEST_PASSWORD || 'admin123' })).token;
  await run('day'); await run('minute');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  for (const id of projects.reverse()) {
    try { await api(`/projects/${id}`, 'DELETE'); }
    catch (error) { console.error(`Cleanup failed for test project ${id}: ${error.message}`); process.exitCode = 1; }
  }
});
